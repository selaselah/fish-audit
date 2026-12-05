"""Employee claims, immutable submissions and finance decisions in the same company."""

import json
import re
import shutil
import uuid
from datetime import date
from decimal import Decimal
from io import BytesIO
from pathlib import PurePosixPath

from flask import g, jsonify, request, send_file

from capacity import storage_bytes
from company_roles import FINANCE, actor_for, local_finance_role
from config import CaseError, MAX_CASE_BYTES, MAX_FILES
from original_preview import PREVIEW_TYPES, parse_region, read_page
from documents import digest
from original_files import save_original, text_field, verified_download, verified_stream
from payment_request import amount
from storage import authorize_write, encode, source_hashes, stamp
from workbench import page_info, page_number
import workbook_original
import package_original
import reimbursement_office
import reimbursement_followup
import claim_sources
import peer_payment_returns


def install(db):
    db.execute("""CREATE TABLE IF NOT EXISTS reimbursements(
        id TEXT PRIMARY KEY, workspace TEXT NOT NULL, owner TEXT NOT NULL, applicant TEXT NOT NULL,
        created TEXT NOT NULL, updated TEXT NOT NULL, version INTEGER NOT NULL, stage TEXT NOT NULL
        CHECK(stage IN ('submitted','returned','approved','paid')))""")
    db.execute("CREATE INDEX IF NOT EXISTS reimbursement_company ON reimbursements(workspace,stage,updated)")
    db.execute("CREATE INDEX IF NOT EXISTS reimbursement_owner ON reimbursements(workspace,owner,updated)")
    db.execute("""CREATE TABLE IF NOT EXISTS reimbursement_versions(
        claim TEXT NOT NULL REFERENCES reimbursements(id), version INTEGER NOT NULL, batch TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL, department TEXT NOT NULL, lines TEXT NOT NULL, total TEXT NOT NULL, submitted TEXT NOT NULL,
        PRIMARY KEY(claim,version))""")
    if 'previous_lines' not in {r['name'] for r in db.execute('PRAGMA table_info(reimbursement_versions)')}:
        db.execute('ALTER TABLE reimbursement_versions ADD COLUMN previous_lines TEXT')
    db.execute("""CREATE TABLE IF NOT EXISTS reimbursement_files(
        batch TEXT NOT NULL REFERENCES reimbursement_versions(batch), id TEXT NOT NULL, name TEXT NOT NULL,
        ext TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, PRIMARY KEY(batch,id))""")
    db.execute("CREATE INDEX IF NOT EXISTS reimbursement_file_digest ON reimbursement_files(sha256)")
    db.execute("""CREATE TABLE IF NOT EXISTS reimbursement_page_proofs(
        batch TEXT NOT NULL, doc TEXT NOT NULL, part TEXT NOT NULL, page INTEGER NOT NULL,
        sha256 TEXT NOT NULL, original_sha256 TEXT NOT NULL, pages INTEGER NOT NULL, jpeg BLOB NOT NULL, office_layout TEXT,
        PRIMARY KEY(batch,doc,part,page,sha256), FOREIGN KEY(batch,doc) REFERENCES reimbursement_files(batch,id))""")
    if "office_layout" not in {r["name"] for r in db.execute("PRAGMA table_info(reimbursement_page_proofs)")}:
        db.execute("ALTER TABLE reimbursement_page_proofs ADD COLUMN office_layout TEXT")
    db.execute("""CREATE TABLE IF NOT EXISTS reimbursement_events(
        seq INTEGER PRIMARY KEY, claim TEXT NOT NULL REFERENCES reimbursements(id), version INTEGER NOT NULL,
        action TEXT NOT NULL, actor TEXT NOT NULL, person TEXT NOT NULL, role TEXT NOT NULL, note TEXT NOT NULL,
        at TEXT NOT NULL, workspace TEXT NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
        UNIQUE(workspace,actor,request_key))""")
    db.execute("CREATE INDEX IF NOT EXISTS reimbursement_event_version ON reimbursement_events(claim,version,action)")
    columns = {r["name"] for r in db.execute("PRAGMA table_info(reimbursement_events)")}
    if "line_no" not in columns:
        db.execute("ALTER TABLE reimbursement_events ADD COLUMN line_no INTEGER")
    if "checks" not in columns:
        db.execute("ALTER TABLE reimbursement_events ADD COLUMN checks TEXT")
    if "rule_snapshot" not in columns:
        db.execute("ALTER TABLE reimbursement_events ADD COLUMN rule_snapshot TEXT")
    if "source_snapshot" not in columns:
        db.execute("ALTER TABLE reimbursement_events ADD COLUMN source_snapshot TEXT")


SUMMARY = """SELECT c.id,c.applicant,c.created,c.updated,c.stage,c.version,v.title,v.department,v.total
             FROM reimbursements c JOIN reimbursement_versions v ON c.id=v.claim AND c.version=v.version"""
ACTIONS = {"return": ("submitted", "returned"), "approve": ("submitted", "approved"), "pay": ("approved", "paid")}


def principal(portal):
    if portal == "mine":
        return actor_for({"employee"}, "employee")
    if portal == "review":
        return actor_for(FINANCE, local_finance_role())
    raise CaseError("找不到该报销入口。", 404)


OWN_SUPPLEMENT = """SELECT 1 FROM case_supplements f JOIN cases child ON child.id=f.child
                    WHERE f.parent=c.id AND f.parent_rev=c.rev
                    AND child.workspace=c.workspace AND child.submitter=c.submitter"""


def signed_return_summary(store, db, row):
    result = dict(row)
    try:
        raw, signed = store.signed_version(db, row["id"], row["rev"])
    except CaseError as exc:
        if exc.status != 409:
            raise
        return {**result, "unavailable": True}
    items = peer_payment_returns.signed_items(json.loads(raw), signed)
    target = signed.get("return_target") or {}
    if not items and target.get("expense"):
        items = [target]
    groups = {}
    for item in items:
        key = item["expense"]
        if key not in groups:
            groups[key] = {k: item[k] for k in ("expense", "expense_line", "description", "payee", "amount") if k in item}
            groups[key]["requirement_count"] = 0
        groups[key]["requirement_count"] += 1
    basis, signature = source_hashes(raw, signed)
    result.update(note=signed["note"], basis=basis, signoff=signature, requirement_count=len(items),
                  allocation_count=len(groups), allocations=list(groups.values())[:2])
    return result


def payment_page(db, fields, source, args, order, requested):
    total = db.execute("SELECT count(*)" + source, args).fetchone()[0]
    page = page_info(total, requested, 3)
    rows = db.execute("SELECT " + fields + source + order + " LIMIT ? OFFSET ?",
                      (*args, page["page_size"], (page["page"] - 1) * page["page_size"]))
    return {**page, "items": [dict(r) for r in rows]}


def returned_payments(store, db, workspace, owner, requested):
    source=""" FROM cases c JOIN signoffs s ON s.case_id=c.id AND s.rev=c.rev
               WHERE c.workspace=? AND c.submitter=? AND c.payment_request IS NOT NULL
               AND c.status='closed' AND s.decision='return'
               AND NOT EXISTS (""" + OWN_SUPPLEMENT + ")"
    page = payment_page(db, "c.id,c.title,c.rev,s.time", source, (workspace,owner), " ORDER BY s.time DESC,c.id", requested)
    page["items"] = [signed_return_summary(store, db, row) for row in page["items"]]
    return page


def submitted_payments(store, db, workspace, owner, requested):
    source = """ FROM case_supplements f JOIN cases c ON c.id=f.child
                 JOIN cases p ON p.id=f.parent AND p.workspace=c.workspace AND p.submitter=c.submitter
                 WHERE c.workspace=? AND c.submitter=? AND c.payment_request IS NOT NULL
                 AND NOT EXISTS (""" + OWN_SUPPLEMENT + ")"
    page = payment_page(db, """c.id,c.title,c.updated,c.rev,c.status,c.progress,
                               p.id AS parent,f.parent_rev,f.parent_hash,f.signoff_hash""", source, (workspace,owner),
                        " ORDER BY c.updated DESC,c.id", requested)
    for item in page["items"]:
        if item["status"] == "closed":
            try:
                raw, signed = store.signed_version(db, item["id"], item["rev"])
                item["decision"] = signed["decision"]
                if signed["decision"] == "return":
                    item["basis"], item["signoff"] = source_hashes(raw, signed)
            except CaseError as exc:
                if exc.status != 409:
                    raise
                item["unavailable"] = True
    return page


def lookup(db, claim, portal, who):
    sql = SUMMARY + " WHERE c.workspace=? AND c.id=?"
    args = [g.workspace, claim]
    if portal == "mine":
        sql += " AND c.owner=?"
        args.append(who)
    row = db.execute(sql, args).fetchone()
    if not row:
        raise CaseError("找不到这笔报销单。", 404)
    return dict(row)


def request_key():
    value = request.headers.get("Idempotency-Key") or uuid.uuid4().hex
    if not re.fullmatch(r"[A-Za-z0-9_-]{12,100}", value):
        raise CaseError("提交编号无效。", 400)
    return value


def repeat(db, actor, key, fingerprint):
    saved = db.execute("SELECT claim,fingerprint FROM reimbursement_events WHERE workspace=? AND actor=? AND request_key=?",
                       (g.workspace, actor, key)).fetchone()
    if saved and saved["fingerprint"] != fingerprint:
        raise CaseError("该提交编号已用于其他内容，请刷新后重试。", 409)
    return saved and saved["claim"]


def log(db, claim, version, action, actor, note, now, key, fingerprint, line_no=None, checks=None, rule=None, source=None):
    db.execute("""INSERT INTO reimbursement_events(claim,version,action,actor,person,role,note,at,workspace,request_key,
                  fingerprint,line_no,checks,rule_snapshot,source_snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
               (claim,version,action,*actor,note,now,g.workspace,key,fingerprint,line_no,
                encode(checks) if checks else None,encode(rule) if rule else None,encode(source) if source else None))


def normalized_lines(raw):
    try:
        rows = json.loads(raw or "")
        if not isinstance(rows, list) or not 1 <= len(rows) <= 100:
            raise ValueError
        lines = []
        for row in rows:
            if not isinstance(row, dict) or set(row) != {"description","spent_on","amount","evidence"}:
                raise ValueError
            label = text_field(row["description"], "费用项目", 120)
            when = row["spent_on"]
            if not isinstance(when, str) or date.fromisoformat(when).isoformat() != when:
                raise ValueError
            sources = row["evidence"]
            if (not isinstance(sources, list) or not 1 <= len(sources) <= MAX_FILES or
                    any(not isinstance(s,str) or not re.fullmatch(r"(?:new|[a-f0-9]{32})/d[0-9]{2}",s) for s in sources)
                    or len(set(sources)) != len(sources)):
                raise ValueError
            lines.append({"description":label,"spent_on":when,"amount":amount(row["amount"]),"evidence":sources})
        return lines
    except (ValueError, TypeError, RecursionError):
        raise CaseError("请逐行填写费用项目、有效日期和正数金额，并关联所据凭证。", 400) from None


def documents(db, claim, version):
    return [dict(row, ref=row["batch"]+"/"+row["id"], preview=package_original.file_kind(row["ext"])!="file",
                 workbook=row["ext"] in workbook_original.FORMATS, package=row["ext"] in package_original.FORMATS) for row in db.execute(
        """SELECT f.*,v.version FROM reimbursement_versions v JOIN reimbursement_files f ON f.batch=v.batch
           WHERE v.claim=? AND v.version<=? ORDER BY v.version,f.id""", (claim,version))]


def evidence_checks(db, workspace, claim, lines, docs, now):
    by_ref = {doc["ref"]:doc for doc in docs}
    groups = {}
    for index,line in enumerate(lines,1):
        for ref in line["evidence"]:
            doc = by_ref[ref]
            group = groups.setdefault(doc["sha256"],{"sha256":doc["sha256"],"document":ref,"name":doc["name"],
                                                     "refs":[],"lines":[],"prior_count":0,"prior":[]})
            if ref not in group["refs"]:
                group["refs"].append(ref)
            if index not in group["lines"]:
                group["lines"].append(index)
    matches = db.execute("""WITH matching AS (
            SELECT f.sha256,c.id,v.version,v.title,min(printf('%03d',CAST(line.key AS INTEGER)+1)||':'||ref.value) AS source
            FROM reimbursement_files f
            JOIN reimbursement_versions upload ON upload.batch=f.batch JOIN reimbursements c ON c.id=upload.claim
            JOIN reimbursement_versions v ON v.claim=c.id AND v.version=c.version
            JOIN json_each(v.lines) line JOIN json_each(line.value,'$.evidence') ref ON ref.value=f.batch||'/'||f.id
            WHERE f.sha256 IN (SELECT value FROM json_each(?)) AND c.workspace=? AND c.id<>? AND c.stage IN ('approved','paid')
            GROUP BY f.sha256,c.id,v.version,v.title
        ), ranked AS (SELECT *,row_number() OVER (PARTITION BY sha256 ORDER BY id) AS n,
                      count(*) OVER (PARTITION BY sha256) AS total FROM matching)
        SELECT * FROM ranked WHERE n<=5 ORDER BY sha256,n""",(encode(list(groups)),workspace,claim))
    for match in matches:
        group = groups[match["sha256"]]
        group["prior_count"] = match["total"]
        line,document = match["source"].split(":",1)
        group["prior"].append({"id":match["id"],"version":match["version"],"title":match["title"],
                               "line":int(line),"document":document})
    results = {"line_count":len(lines),"original_count":len(groups),
               "matches":[g for g in groups.values() if len(g["lines"])>1 or len(g["refs"])>1 or g["prior_count"]]}
    return {**results,"signature":digest(encode(results).encode()),"at":now}


def register_reimbursements(business, store, json_body):
    with store.connect(write=True) as db:
        install(db)
    root = store.root / "reimbursements"

    @business.get("/reimbursements/<portal>")
    def reimbursement_list(portal):
        who, name, role = principal(portal)
        status = request.args.get("stage", "all")
        if status not in ("all","submitted","returned","approved","paid"):
            raise CaseError("报销状态无效。",400)
        where, args = ["c.workspace=?"], [g.workspace]
        if portal == "mine":
            where.append("c.owner=?")
            args.append(who)
        query = request.args.get("q","").strip()
        if len(query)>100:
            raise CaseError("搜索内容过长。",400)
        if query:
            where.append("instr(lower(v.title||' '||c.applicant||' '||v.department||' '||c.id),lower(?))>0")
            args.append(query)
        source = SUMMARY + " WHERE " + " AND ".join(where)
        with store.connect() as db:
            db.execute("BEGIN")
            counts = dict(db.execute("SELECT stage,count(*) FROM ("+source+") GROUP BY stage",args))
            if status != "all":
                source += " AND c.stage=?"
                args.append(status)
            total = sum(counts.values()) if status=="all" else counts.get(status,0)
            page = page_info(total,page_number(request.args),15)
            rows = db.execute(source+" ORDER BY c.updated DESC,c.id LIMIT ? OFFSET ?",
                              [*args,page["page_size"],(page["page"]-1)*page["page_size"]])
            response=dict(claims=[dict(r) for r in rows],counts=counts,actor={"name":name,"role":role},**page)
            if portal=="mine":
                returned = {c['id']:c for c in response['claims'] if c['stage']=='returned'}
                if returned:
                    placeholders = ','.join('?' for _ in returned)
                    feedback = db.execute(f"""SELECT e.claim,e.line_no,e.note,
                        CASE WHEN e.line_no>=1 THEN json_extract(v.lines,'$['||(e.line_no-1)||'].description') END AS expense
                        FROM reimbursement_events e JOIN reimbursements c ON c.id=e.claim AND c.version=e.version
                        JOIN reimbursement_versions v ON v.claim=c.id AND v.version=c.version
                        WHERE c.workspace=? AND c.owner=? AND e.action='return' AND c.id IN ({placeholders})""",
                        (g.workspace,who,*returned))
                    for entry in feedback:
                        returned[entry['claim']]['current_return'] = {k:entry[k] for k in ('line_no','expense','note')}
            if portal=="mine" and status=="all" and not query and page["page"]==1:
                requested=page_number({"page":request.args.get("return_page","1")})
                response["payment_returns"]=returned_payments(store,db,g.workspace,who,requested)
                requested=page_number({"page":request.args.get("supplement_page","1")})
                response["payment_supplements"]=submitted_payments(store,db,g.workspace,who,requested)
            return jsonify(response)

    @business.get("/reimbursements/<portal>/<claim>")
    def reimbursement_detail(portal,claim):
        who, name, role = principal(portal)
        with store.connect() as db:
            db.execute("BEGIN")
            data = lookup(db,claim,portal,who)
            try:
                version = int(request.args.get("v",data["version"]))
            except ValueError:
                raise CaseError("版本无效。",400) from None
            snapshot = db.execute("SELECT * FROM reimbursement_versions WHERE claim=? AND version=?", (claim,version)).fetchone()
            if not snapshot:
                raise CaseError("找不到这次提交。",404)
            docs = documents(db,claim,version)
            previous, submission = reimbursement_followup.verified_versions(
                db,claim,version,docs,require_return=version<data['version'] or data['stage']=='returned')
            data.update({k:snapshot[k] for k in ("title","department","total","submitted")},view_version=version,
                        lines=submission.lines,documents=docs,
                        actor={"name":name,"role":role})
            owner = db.execute("SELECT owner FROM reimbursements WHERE id=?", (claim,)).fetchone()[0]
            data["can_decide"] = portal=="review" and who!=owner and version==data["version"]
            data["history"] = [dict(row) for row in db.execute(
                "SELECT version,action,person,role,note,at,line_no,rule_snapshot,source_snapshot FROM reimbursement_events WHERE claim=? ORDER BY seq",(claim,))]
            stage_after = {"submit":"submitted","resubmit":"submitted",**{k:v[1] for k,v in ACTIONS.items()}}
            for entry in data["history"]:
                for label in ("rule","source"):
                    stored = entry.pop(label+"_snapshot")
                    if stored:
                        entry[label] = json.loads(stored)
                if entry["version"]==version:
                    data["view_stage"] = stage_after[entry["action"]]
            if previous:
                data['followup']=reimbursement_followup.compare(previous,submission,docs,data['history'])
            if portal=="review":
                if data["can_decide"] and data["stage"]=="submitted":
                    data["available_rules"] = [dict(r) for r in db.execute(
                        "SELECT id,name,basis,revision FROM workspace_rules WHERE workspace=? AND id LIKE 'manual-%' ORDER BY name,id",
                        (g.workspace,))]
                signed = db.execute("""SELECT checks FROM reimbursement_events WHERE claim=? AND version=?
                                       AND action IN ('approve','return')""",(claim,version)).fetchone()
                if signed:
                    data["checks"] = json.loads(signed["checks"]) if signed["checks"] else None
                else:
                    data["checks"] = evidence_checks(db,g.workspace,claim,data["lines"],data["documents"],stamp())
                data["checks_signed"] = bool(signed)
            return jsonify(data)

    def original(portal,claim,batch,doc):
        who, _, _ = principal(portal)
        with store.connect() as db:
            lookup(db,claim,portal,who)
            source = db.execute("""SELECT f.* FROM reimbursement_files f JOIN reimbursement_versions v ON f.batch=v.batch
                                   WHERE v.claim=? AND f.batch=? AND f.id=?""",(claim,batch,doc)).fetchone()
        if not source:
            raise CaseError("找不到本单所选凭证。",404)
        return source, root/batch/doc/("original"+source["ext"])

    @business.get("/reimbursements/<portal>/<claim>/documents/<batch>/<doc>/pages/<int:number>")
    @business.get("/reimbursements/<portal>/<claim>/documents/<batch>/<doc>/members/<part>/pages/<int:number>")
    def reimbursement_page(portal,claim,batch,doc,number,part=None):
        source,path = original(portal,claim,batch,doc)
        original_hash=source["sha256"]
        expected=request.args.get("basis")
        if any(len(request.args.getlist(k))!=1 for k in request.args):
            raise CaseError("原页定位参数重复。",400)
        if expected is not None and not re.fullmatch(r"[a-f0-9]{64}",expected):
            raise CaseError("页图摘要无效。",400)
        region=parse_region(request.args["region"]) if "region" in request.args else None
        crop=request.args.get("crop")
        if crop is not None and (crop!="1" or not region or not expected):
            raise CaseError("下载票据选区需要页图摘要和边界。",400)
        text_map=request.args.get("text")
        if text_map is not None and (text_map!="1" or not expected or crop):
            raise CaseError("查看排版文字需要选定原页的摘要。",400)
        receipt=request.args.get("receipt")
        if receipt is not None or "row" in request.args:
            if (not expected or not re.fullmatch(r"[1-9][0-9]{0,6}",receipt or "")
                    or not re.fullmatch(r"[1-9][0-9]?|100",request.args.get("row",""))):
                raise CaseError("签收凭证需要原提交版次和费用行。",400)
            with store.connect() as db:
                signed=db.execute("""SELECT source_snapshot FROM reimbursement_events
                    WHERE claim=? AND version=? AND line_no=? AND action='return'""",
                    (claim,int(receipt),int(request.args["row"]))).fetchone()
            recorded=json.loads(signed[0]) if signed and signed[0] else {}
            if (recorded.get("document"),recorded.get("part"),recorded.get("page"),recorded.get("page_sha256"),recorded.get("region"))!=(
                    batch+"/"+doc,part,number,expected,region):
                raise CaseError("这条费用的退回记录未引用所选原页或票据区域。",404)
            if (recorded.get("sha256"),recorded.get("name"))!=(original_hash,source["name"]):
                raise CaseError("原件与退回时留存的文件记录不一致。",409)
        if part is not None:
            item = package_original.resolve(source,path,part)
            if receipt:
                trail=recorded.get("members")
                if (not isinstance(trail,list) or len(trail)!=len(item.chain) or any(not isinstance(old,dict)
                        or (old.get("part"),old.get("sha256"))!=(entry["part"],entry["sha256"]) for old,entry in zip(trail,item.chain))):
                    raise CaseError("所引附件与签收时的逐级摘要不一致。",409)
            source,stream=item.meta,BytesIO(item.raw)
        else:
            stream=verified_stream(path,source["sha256"])
        with stream:
            saved=None
            if expected:
                with store.connect() as db:
                    saved=claim_sources.archived_page(db,batch,doc,part,number,expected,original_hash)
            if receipt and not saved:
                raise CaseError("缺少签收时留存的凭证页图。",409)
            visual=saved or read_page(stream,source["ext"],number)
            visual.check(expected)
            if receipt and visual.proof(region)!=recorded.get("visual"):
                raise CaseError("所选区域的像素与财务签收凭证不符。",409)
            if crop:
                return visual.download_region(region,number,source["sha256"])
            if text_map:
                if not visual.office:
                    raise CaseError("此原页没有 Office 排版文字。",400)
                response=jsonify(original_sha256=source["sha256"],page_sha256=visual.sha256,
                                 office=visual.office_reference,lines=visual.office["lines"])
                response.headers["Cache-Control"]="private, no-store"
                return response
            return visual.response(source["sha256"])

    @business.get("/reimbursements/<portal>/<claim>/documents/<batch>/<doc>/workbook")
    @business.get("/reimbursements/<portal>/<claim>/documents/<batch>/<doc>/members/<part>/workbook")
    def reimbursement_workbook(portal,claim,batch,doc,part=None):
        source,path = original(portal,claim,batch,doc)
        sheet = request.args.get("sheet", "1")
        if not re.fullmatch(r"[1-9][0-9]{0,3}", sheet):
            raise CaseError("工作表编号无效。",400)
        address = request.args.get("cell","A1")
        if part is not None:
            item = package_original.resolve(source,path,part)
            return jsonify(workbook_original.read_workbook(item.meta,int(sheet),address,input=item.raw))
        result = workbook_original.read_original(source,path,int(sheet),address)
        return jsonify(result)

    @business.get("/reimbursements/<portal>/<claim>/documents/<batch>/<doc>/package")
    def reimbursement_package(portal,claim,batch,doc):
        source,path = original(portal,claim,batch,doc)
        line = request.args.get("line","1")
        if not re.fullmatch(r"[1-9][0-9]{0,4}",line):
            raise CaseError("正文行号无效。",400)
        item = package_original.resolve(source,path,request.args.get("part",""))
        return jsonify(package_original.describe(item,source["sha256"],int(line)))

    @business.get("/reimbursements/<portal>/<claim>/documents/<batch>/<doc>")
    @business.get("/reimbursements/<portal>/<claim>/documents/<batch>/<doc>/members/<part>")
    def reimbursement_original(portal,claim,batch,doc,part=None):
        source,path = original(portal,claim,batch,doc)
        if part is not None:
            item = package_original.resolve(source,path,part)
            mime = PREVIEW_TYPES.get(item.meta["ext"]) if request.args.get("view")=="1" else None
            name = PurePosixPath(item.meta["name"].replace("\\","/")).name
            if not item.meta["named"]:
                name += item.meta["ext"]
            response = send_file(BytesIO(item.raw),download_name=name or "附件",mimetype=mime or "application/octet-stream",
                                 as_attachment=not mime,etag=item.meta["sha256"])
            response.headers.update({"X-Original-SHA256":item.meta["sha256"],"X-Container-SHA256":source["sha256"]})
            return response
        mime = PREVIEW_TYPES.get(source["ext"]) if request.args.get("view")=="1" else None
        return verified_download(path,source["sha256"],source["name"],
                                 mime or "application/octet-stream",attachment=not mime)

    @business.post("/reimbursements/mine")
    @business.post("/reimbursements/mine/<claim>/resubmit")
    def reimbursement_submit(claim=None):
        actor = principal("mine")
        key = request_key()
        if request.mimetype!="multipart/form-data":
            raise CaseError("请以表单提交费用和原件。",415)
        allowed = {"title","department","lines"} | ({"version","note","previous_lines"} if claim else set())
        if set(request.form)-allowed or set(request.files)-{"files"} or any(len(request.form.getlist(k))!=1 for k in request.form):
            raise CaseError("报销表单字段无效。",400)
        title = text_field(request.form.get("title"),"报销事由",120)
        dept = text_field(request.form.get("department"),"提单部门",80)
        lines = normalized_lines(request.form.get("lines"))
        note = text_field(request.form["note"],"补充说明",1500) if request.form.get("note") else ""
        base = request.form.get("version","")
        total = format(sum(Decimal(line["amount"]) for line in lines),".2f")
        files = request.files.getlist("files")
        if len(files)>MAX_FILES or not (claim or files):
            raise CaseError(f"请上传 1 至 {MAX_FILES} 份凭证。",400)
        batch = uuid.uuid4().hex
        folder = root/batch
        folder.mkdir(mode=0o700,parents=True)
        kept = False
        try:
            docs, size = [], 0
            for i,file in enumerate(files,1):
                doc = save_original(folder,f"d{i:02}",file.filename,file.stream,MAX_CASE_BYTES-size,
                                    extra_formats=workbook_original.FORMATS | package_original.FORMATS | reimbursement_office.SLIDES)
                docs.append(doc)
                size += doc["size"]
            origins=reimbursement_followup.line_origins(request.form.get('previous_lines'),len(lines),100)
            fingerprint=reimbursement_followup.submission_hash(claim,base,title,dept,lines,note,docs,origins)
            with store.connect(write=True) as db:
                if g.workspace!="local" and authorize_write(db,g.workspace,actor[0])!="employee":
                    raise CaseError("请以员工身份提交。",403)
                previous = repeat(db,actor[0],key,fingerprint)
                if previous:
                    return jsonify(id=previous),200
                now = stamp()
                known = set()
                if claim:
                    old = lookup(db,claim,"mine",actor[0])
                    if old["stage"]!="returned" or base!=str(old["version"]):
                        raise CaseError("这笔单据状态已更新，请刷新后补件。",409)
                    version = old["version"]+1
                    prior_docs = documents(db,claim,version-1)
                    _, prior = reimbursement_followup.verified_versions(db,claim,version-1,prior_docs,require_return=True)
                    if origins is not None and any(n is not None and n>len(prior.lines) for n in origins):
                        raise CaseError('所选费用行不属于上次提交。',400)
                    known = {d["ref"] for d in prior_docs}
                else:
                    claim, version = uuid.uuid4().hex, 1
                known.update("new/"+d["id"] for d in docs)
                for line in lines:
                    if not known.issuperset(line["evidence"]):
                        raise CaseError("费用行引用了本单以外的凭证。",400)
                    line["evidence"] = [ref.replace("new/",batch+"/",1) if ref.startswith("new/") else ref for ref in line["evidence"]]
                if g.workspace!="local" and storage_bytes(db,g.workspace)+size>store.limits["storage_mib"]*1024**2:
                    raise CaseError("企业凭证存储空间不足。",429)
                if version==1:
                    db.execute("INSERT INTO reimbursements VALUES(?,?,?,?,?,?,?,'submitted')",
                               (claim,g.workspace,actor[0],actor[1],now,now,version))
                else:
                    db.execute("UPDATE reimbursements SET stage='submitted',version=?,updated=? WHERE id=?",(version,now,claim))
                db.execute("""INSERT INTO reimbursement_versions(claim,version,batch,title,department,lines,total,submitted,previous_lines)
                              VALUES(?,?,?,?,?,?,?,?,?)""",(claim,version,batch,title,dept,encode(lines),total,now,
                                                           encode(origins) if origins is not None else None))
                db.executemany("INSERT INTO reimbursement_files VALUES(?,?,?,?,?,?)",[
                    (batch,d["id"],d["name"],d["ext"],d["size"],d["sha256"]) for d in docs])
                log(db,claim,version,"submit" if version==1 else "resubmit",actor,note,now,key,fingerprint)
            kept = True
            return jsonify(id=claim),201
        finally:
            if not kept or not files:
                shutil.rmtree(folder,ignore_errors=True)

    @business.post("/reimbursements/review/<claim>/decision")
    def reimbursement_decide(claim):
        actor = principal("review")
        key, data = request_key(),json_body()
        action, version = data.get("action"),data.get("version")
        if (not isinstance(action,str) or action not in ACTIONS or type(version) is not int or version<1
                or set(data)-{"action","version","note","line","check_signature","rule","source"}):
            raise CaseError("请选择有效的报销操作和提交版本。",400)
        line_no,signature = data.get("line"),data.get("check_signature")
        if line_no is not None and (action!="return" or type(line_no) is not int or line_no<1):
            raise CaseError("请选择退回意见对应的费用行。",400)
        if signature is not None and (not isinstance(signature,str) or not re.fullmatch(r"[a-f0-9]{64}",signature)):
            raise CaseError("凭证比对摘要无效。",400)
        source = data.get("source")
        if source is not None:
            if action!="return" or not line_no:
                raise CaseError("请选择退回意见对应的费用行及原件。",400)
            claim_sources.validate(source)
        rule = data.get("rule")
        if rule is not None and (action=="pay" or not isinstance(rule,dict) or set(rule)!={"id","revision"}
                or not isinstance(rule.get("id"),str) or not re.fullmatch(r"manual-[a-f0-9]{32}",rule["id"])
                or type(rule["revision"]) is not int or not 1<=rule["revision"]<2**53):
            raise CaseError("请选择企业人工规则及其版本。",400)
        note = data.get("note","")
        if note or action in ("return","pay"):
            note = text_field(note,"退回原因" if action=="return" else "付款凭据号或备注" if action=="pay" else "审核意见",1500)
        elif not isinstance(note,str):
            raise CaseError("审核意见格式无效。",400)
        identity = [claim,version,action,note]
        if line_no is not None or signature is not None:
            identity.extend([line_no,signature])
        if rule is not None:
            identity.append(rule)
        if source is not None:
            identity.append(source)
        fingerprint = digest(encode(identity).encode())
        source_snapshot,visual = None,None
        if source is not None:
            # Read cited originals outside the writer lock, then verify the bytes again when signing.
            with store.connect() as db:
                db.execute("BEGIN")
                row = lookup(db,claim,"review",actor[0])
                if repeat(db,actor[0],key,fingerprint):
                    if g.workspace!="local":
                        authorize_write(db,g.workspace,actor[0],review=True)
                    return jsonify(id=claim)
                if row["version"]!=version or row["stage"]!="submitted":
                    raise CaseError("报销状态或版本已更新，请刷新核对。",409)
                doc = db.execute("""SELECT f.* FROM reimbursement_versions v JOIN json_each(v.lines,?) ref
                    JOIN reimbursement_files f ON f.batch=? AND f.id=?
                    WHERE v.claim=? AND v.version=? AND ref.value=?""",
                    (f"$[{line_no-1}].evidence",*source["document"].split("/"),claim,version,source["document"])).fetchone()
                if not doc:
                    raise CaseError("所选原件未关联这条费用行。",400)
            source_path = root/doc["batch"]/doc["id"]/("original"+doc["ext"])
            source_snapshot,visual = claim_sources.resolve(doc,source_path,source,signing=True)
        with store.connect(write=True) as db:
            if g.workspace!="local":
                authorize_write(db,g.workspace,actor[0],review=True)
            row = lookup(db,claim,"review",actor[0])
            if db.execute("SELECT owner FROM reimbursements WHERE id=?",(claim,)).fetchone()[0]==actor[0]:
                raise CaseError("请由另一位财务人员处理本人提交的报销。",403)
            if repeat(db,actor[0],key,fingerprint):
                return jsonify(id=claim)
            expected, stage = ACTIONS[action]
            if row["stage"]!=expected or row["version"]!=version:
                raise CaseError("报销状态或版本已更新，请刷新核对。",409)
            now,checks,rule_snapshot = stamp(),None,None
            if rule is not None:
                saved = db.execute("SELECT id,revision,name,basis FROM workspace_rules WHERE workspace=? AND id=? AND revision=?",
                                   (g.workspace,rule["id"],rule["revision"])).fetchone()
                if not saved:
                    raise CaseError("所选企业规则已变更，请刷新并核对适用版本。",409)
                rule_snapshot = dict(saved)
            docs = documents(db,claim,version)
            _, submission = reimbursement_followup.verified_versions(db,claim,version,docs)
            lines = submission.lines
            if action in ("approve","return"):
                if line_no and line_no>len(lines):
                    raise CaseError("本次提交没有这条费用行。",400)
                checks = evidence_checks(db,g.workspace,claim,lines,docs,now)
                if signature and signature!=checks["signature"]:
                    raise CaseError("其他报销单的审核状态已变化，请刷新凭证比对后再处理。",409)
                if source_snapshot:
                    with verified_stream(source_path,source_snapshot["sha256"]):
                        pass
                    if visual:
                        page_key=(*source["document"].split("/"),source.get("part",""),source["page"],visual.sha256)
                        saved=claim_sources.archived_page(db,*page_key,source_snapshot["sha256"])
                        if saved and (saved.count!=visual.count or saved.office!=visual.office):
                            raise CaseError("已归档的原件排版与本次核对不符。",409)
                        if not saved:
                            db.execute("""INSERT INTO reimbursement_page_proofs(batch,doc,part,page,sha256,original_sha256,pages,jpeg,office_layout)
                                VALUES(?,?,?,?,?,?,?,?,?)""",(*page_key,source_snapshot["sha256"],visual.count,visual.data,
                                                              encode(visual.office) if visual.office else None))
            if action=="approve":
                selected = {ref for line in lines for ref in line["evidence"]}
                for doc in docs:
                    if doc["ref"] in selected:
                        with verified_stream(root/doc["batch"]/doc["id"]/("original"+doc["ext"]),doc["sha256"]):
                            pass
            db.execute("UPDATE reimbursements SET stage=?,updated=? WHERE id=?",(stage,now,claim))
            log(db,claim,version,action,actor,note,now,key,fingerprint,line_no,checks,rule_snapshot,source_snapshot)
        return jsonify(id=claim)
