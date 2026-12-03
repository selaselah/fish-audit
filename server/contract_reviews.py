"""Human contract reviews. Originals and signed opinions live outside the payment job queue."""

import json
import math
import re
import shutil
import uuid
from io import BytesIO

import pypdfium2 as pdfium
from flask import Response, g, jsonify, request

from capacity import storage_bytes
from company_roles import PEOPLE
from config import CaseError, MAX_CASE_BYTES, MAX_FILES
from documents import digest
from original_files import save_original, text_field, verified_download, verified_stream
from pdf_execution import PDFIUM_LOCK
from storage import authorize_write, encode, stamp
from workbench import page_info, page_number


PREVIEW_TYPES = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg",
                 ".jpeg": "image/jpeg", ".webp": "image/webp"}
DEFAULT_POLICY = "contract-registration-pass/v1"


def install(db):
    db.execute("""CREATE TABLE IF NOT EXISTS contract_reviews (
        id TEXT PRIMARY KEY, workspace TEXT NOT NULL, created_by TEXT NOT NULL, submitter TEXT NOT NULL,
        title TEXT NOT NULL, counterparty TEXT NOT NULL, reference TEXT NOT NULL, created TEXT NOT NULL,
        request_key TEXT NOT NULL, fingerprint TEXT NOT NULL, decision TEXT CHECK(decision IN ('approve','return')),
        reviewer TEXT, reviewer_id TEXT, signed_at TEXT, note TEXT, basis TEXT,
        UNIQUE(workspace,created_by,request_key))""")
    db.execute("""CREATE INDEX IF NOT EXISTS contracts_workspace ON contract_reviews(workspace,created,id)""")
    if "registration_policy" not in {r["name"] for r in db.execute("PRAGMA table_info(contract_reviews)")}:
        db.execute("ALTER TABLE contract_reviews ADD COLUMN registration_policy TEXT")
    db.execute("""CREATE TABLE IF NOT EXISTS contract_files (
        contract_id TEXT NOT NULL REFERENCES contract_reviews(id), id TEXT NOT NULL, name TEXT NOT NULL,
        ext TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, PRIMARY KEY(contract_id,id))""")


def owned_contract(db, workspace, contract_id, employee=None):
    sql = "SELECT * FROM contract_reviews WHERE workspace=? AND id=?"
    args = [workspace, contract_id]
    if employee is not None:
        sql += " AND created_by=?"
        args.append(employee)
    row = db.execute(sql, args).fetchone()
    if not row:
        raise CaseError("找不到这份合同审核。", 404)
    return row


def register_contract_reviews(business, store, json_body, signer):
    with store.connect(write=True) as db:
        install(db)
    root = store.root / "contracts"

    def employee():
        return g.actor["id"] if g.role == "employee" else None

    @business.get("/contract-reviews")
    def contracts_list():
        status = request.args.get("status", "all")
        query = request.args.get("q", "").strip()
        states = {"all": "1", "pending": "decision IS NULL", "approve": "decision='approve'", "return": "decision='return'"}
        if status not in states or len(query) > 100:
            raise CaseError("合同台账筛选条件无效。", 400)
        conditions, args = ["workspace=?"], [g.workspace]
        if employee():
            conditions.append("created_by=?")
            args.append(employee())
        if query:
            conditions.append("instr(lower(title||' '||counterparty||' '||reference),lower(?))>0")
            args.append(query)
        source = " FROM contract_reviews WHERE " + " AND ".join([*conditions, states[status]])
        with store.connect() as db:
            db.execute("BEGIN")
            total = db.execute("SELECT count(*)"+source, args).fetchone()[0]
            page = page_info(total, page_number(request.args), 12)
            rows = db.execute("SELECT id,title,counterparty,reference,submitter,created,decision,signed_at"+source+
                              " ORDER BY created DESC,id LIMIT ? OFFSET ?", [*args, page["page_size"], (page["page"]-1)*page["page_size"]])
            return jsonify(contracts=[dict(row) for row in rows], **page)

    @business.post("/contract-reviews")
    def contract_create():
        if request.mimetype != "multipart/form-data":
            raise CaseError("请用表单上传合同原件。", 415)
        allowed = {"title","counterparty","reference","submitter_name"}
        if set(request.form)-allowed or set(request.files)-{"files"} or any(len(request.form.getlist(k)) != 1 for k in request.form):
            raise CaseError("合同登记字段无效。", 400)
        title = text_field(request.form.get("title"), "合同名称", 100)
        counterparty = text_field(request.form["counterparty"], "相对方", 120) if request.form.get("counterparty") else ""
        reference = text_field(request.form["reference"], "合同编号", 100) if request.form.get("reference") else ""
        actor = g.actor["id"] if g.actor else ""
        submitter = g.actor["name"] if g.actor else text_field(request.form.get("submitter_name",PEOPLE["legal"]), "登记人", 50)
        if g.actor and request.form.get("submitter_name", submitter) != submitter:
            raise CaseError("登记人须与当前账号一致。", 400)
        files = request.files.getlist("files")
        if not 1 <= len(files) <= MAX_FILES:
            raise CaseError(f"请上传 1 至 {MAX_FILES} 份合同原件或附件。", 400)
        key = request.headers.get("Idempotency-Key") or uuid.uuid4().hex
        if not re.fullmatch(r"[a-zA-Z0-9_-]{12,100}", key):
            raise CaseError("登记编号无效。", 400)
        cid = uuid.uuid4().hex
        folder = root / cid
        folder.mkdir(parents=True, mode=0o700)
        kept = False
        try:
            docs, size = [], 0
            for i, file in enumerate(files, 1):
                doc = save_original(folder, f"d{i:02}", file.filename, file.stream, MAX_CASE_BYTES-size)
                docs.append(doc)
                size += doc["size"]
            fingerprint = digest(encode([title,counterparty,reference,submitter,docs]).encode())
            with store.connect(write=True) as db:
                authorize_write(db,g.workspace,actor)
                older = db.execute("SELECT id,fingerprint FROM contract_reviews WHERE workspace=? AND created_by=? AND request_key=?",
                                   (g.workspace,actor,key)).fetchone()
                if older:
                    if older["fingerprint"] != fingerprint:
                        raise CaseError("此登记编号已对应其他合同资料。", 409)
                    return jsonify(id=older["id"]), 200
                if g.workspace != "local" and storage_bytes(db,g.workspace)+size > store.limits["storage_mib"]*1024**2:
                    raise CaseError("企业原件存储空间不足。", 429)
                now = stamp()
                db.execute("""INSERT INTO contract_reviews(id,workspace,created_by,submitter,title,counterparty,reference,created,
                              request_key,fingerprint,decision,reviewer,reviewer_id,signed_at,note,registration_policy)
                              VALUES(?,?,?,?,?,?,?,?,?,?,'approve','系统','system:contract-policy',?,'登记时按公司流程默认通过。',?)""",
                           (cid,g.workspace,actor,submitter,title,counterparty,reference,now,key,fingerprint,now,DEFAULT_POLICY))
                db.executemany("INSERT INTO contract_files VALUES(?,?,?,?,?,?)",
                               [(cid,d["id"],d["name"],d["ext"],d["size"],d["sha256"]) for d in docs])
            kept = True
            return jsonify(id=cid), 201
        finally:
            if not kept:
                shutil.rmtree(folder, ignore_errors=True)

    @business.get("/contract-reviews/<contract_id>")
    def contract_detail(contract_id):
        with store.connect() as db:
            db.execute("BEGIN")
            row = owned_contract(db,g.workspace,contract_id,employee())
            result = {k:row[k] for k in ("id","title","counterparty","reference","submitter","created","decision","reviewer","signed_at","note")}
            result["basis"] = json.loads(row["basis"]) if row["basis"] else None
            result["registration_policy"] = row["registration_policy"]
            result["automatic"] = row["reviewer_id"]=="system:contract-policy"
            result["can_review"] = (g.workspace=="local" or g.role=="legal") and (row["decision"] is None or result["automatic"])
            result["documents"] = [dict(doc,preview=doc["ext"] in PREVIEW_TYPES) for doc in db.execute(
                "SELECT id,name,ext,size,sha256 FROM contract_files WHERE contract_id=? ORDER BY id",(contract_id,))]
            return jsonify(result)

    def document(contract_id,doc_id):
        with store.connect() as db:
            owned_contract(db,g.workspace,contract_id,employee())
            doc = db.execute("SELECT * FROM contract_files WHERE contract_id=? AND id=?", (contract_id,doc_id)).fetchone()
        if not doc:
            raise CaseError("找不到所选合同原件。", 404)
        return doc, root/contract_id/doc_id/("original"+doc["ext"])

    @business.get("/contract-reviews/<contract_id>/documents/<doc_id>")
    def contract_original(contract_id, doc_id):
        doc, path = document(contract_id,doc_id)
        mime = PREVIEW_TYPES.get(doc["ext"]) if request.args.get("view") == "1" else None
        return verified_download(path,doc["sha256"],doc["name"],mime or "application/octet-stream",attachment=not mime)

    @business.get("/contract-reviews/<contract_id>/documents/<doc_id>/pages/<int:number>")
    def contract_page(contract_id,doc_id,number):
        doc,path = document(contract_id,doc_id)
        if doc["ext"] != ".pdf":
            raise CaseError("请选择 PDF 原件页。",400)
        with verified_stream(path,doc["sha256"]) as stream:
            try:
                with PDFIUM_LOCK, pdfium.PdfDocument(stream) as pdf:
                    count = len(pdf)
                    if not 1 <= number <= count:
                        raise CaseError("原件没有这一页。",404)
                    page = pdf[number-1]
                    try:
                        width,height = page.get_size()
                        if not all(math.isfinite(v) and v>0 for v in (width,height)):
                            raise CaseError("原页尺寸无效，请下载原件核对。")
                        bitmap = page.render(scale=min(2,1500/max(width,height)))
                        try:
                            output = BytesIO()
                            bitmap.to_pil().convert("RGB").save(output,"JPEG",quality=86)
                        finally:
                            bitmap.close()
                    finally:
                        page.close()
            except (pdfium.PdfiumError,OSError,ValueError,OverflowError) as error:
                raise CaseError("无法显示此页，可下载原件核对。") from error
        return Response(output.getvalue(), mimetype="image/jpeg", headers={
            "X-Document-Pages":str(count), "X-Original-SHA256":doc["sha256"]})

    @business.post("/contract-reviews/<contract_id>/decision")
    def contract_decide(contract_id):
        data = json_body()
        if set(data)-{"decision","reviewer","document","sha256","note","location"}:
            raise CaseError("合同签收字段无效。", 400)
        person = signer(data)
        actor = g.actor["id"] if g.actor else ""
        if data.get("decision") not in ("approve","return"):
            raise CaseError("请选择合同审核结论。", 400)
        note = text_field(data.get("note"), "合同审核意见", 2000)
        location = text_field(data["location"], "条款位置", 180) if data.get("location") else ""
        doc_id = data.get("document")
        if not isinstance(doc_id,str) or not re.fullmatch(r"d[0-9]{2}",doc_id):
            raise CaseError("请选择本次意见所据的原件。", 400)
        with store.connect(write=True) as db:
            if g.workspace!="local" and authorize_write(db,g.workspace,actor)!="legal":
                raise CaseError("请由法务人员签收合同。",403)
            row = owned_contract(db,g.workspace,contract_id)
            doc = db.execute("SELECT * FROM contract_files WHERE contract_id=? AND id=?", (contract_id,doc_id)).fetchone()
            if not doc or data.get("sha256") != doc["sha256"]:
                raise CaseError("请选择本合同的原件，并核对其摘要。", 409)
            basis = encode({"document":doc_id,"sha256":doc["sha256"],"location":location})
            values = (data["decision"],person,actor,note,basis)
            if row["decision"] and row["reviewer_id"]!="system:contract-policy":
                if tuple(row[k] for k in ("decision","reviewer","reviewer_id","note","basis")) == values:
                    return jsonify(id=contract_id, decision=row["decision"], signed_at=row["signed_at"])
                raise CaseError("这份合同已有签收意见，请刷新查看。", 409)
            with verified_stream(root/contract_id/doc_id/("original"+doc["ext"]),doc["sha256"]):
                signed = stamp()
                db.execute("""UPDATE contract_reviews SET decision=?,reviewer=?,reviewer_id=?,note=?,basis=?,signed_at=?
                              WHERE id=?""", (*values,signed,contract_id))
        return jsonify(id=contract_id, decision=data["decision"], signed_at=signed)
