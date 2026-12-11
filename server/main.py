import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import uuid
from contextlib import ExitStack, closing
from io import BytesIO
from pathlib import Path
from urllib.parse import urlencode, urlsplit


if __name__ == "__main__":
    local_env = Path(__file__).resolve().parent / ".venv"
    local_python = local_env / "bin" / "python"
    if local_python.is_file() and Path(sys.prefix).resolve() != local_env:
        os.execv(str(local_python), [str(local_python), *sys.argv])

from flask import Blueprint, Flask, g, jsonify, redirect, request, send_file, send_from_directory, url_for
from PIL import Image
from waitress import serve
from werkzeug.exceptions import HTTPException

from config import (AUDITOR_MODEL, CaseError, DATA, FRONTEND, MAX_CASE_BYTES,
                    MAX_FILES, MAX_PAGES, MODEL, PAYMENT_EXTRA_FORMATS, PROFILE, PROFILES)
from accounts_api import configure_access
from avatars import register_avatars
from company_roles import FINANCE, actor_for, local_finance_role
from reimbursements import register_reimbursements
from controls import CATALOG, VERSION
from contract_reviews import register_contract_reviews
from payment_chat import register_payment_chat
import payment_mail_files as mail_files
import payment_mail_citations as mail_citations
import payment_review_log
import payment_receipt_marks
from original_preview import VisualPage
import payment_inspection_report
import payment_field_history
import payment_page_citations
import payment_attachment_citations
import payment_transcript
import payment_signed_report
import payment_supplement_review
import payment_invoice_review
import payment_review_sources
import peer_payment_returns
from original_files import text_field, verified_download, verified_stream
from documents import digest
from evidence import export_bundle
from graph import compact
import payment_request
import payment_rows
import payment_categories
from jobs import Worker
from invoice_history import InvoiceHistoryChanged, LegacyMaskedInvoice
from field_sources import PaymentSourceError
from payment_index import LegacyPartialTransfer
from model import FIELDS
from review import review_text
from report_comparison import compare as compare_reports
import signature_purposes
from rule_replay import RulesUnavailable, replay_from_git
from storage import Store, authorize_write, encode, source_hashes, stamp
from supplements import observations
from walkthrough import EXPENSE_ID, EXPENSE_RULE, PREVIEW_REF, append_reply, list_notes, save_note
from workbench import inbox, search_evidence


def payment_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("付款申请内含重复字段，请逐项确认付款主体、总额及收款明细。")
        result[key] = value
    return result


def upload(store, workspace, user, parent=None):
    title = text_field(request.form.get("title"), "任务名称", 100)
    intake = {}
    for key, label, limit in (("submitter_name","提单人",50),("submitter_department","提单部门",80)):
        if key in request.form:
            value = text_field(request.form[key], label, limit)
            if not value.isprintable() or len(request.form.getlist(key)) != 1:
                raise CaseError(f"请填写一项有效的{label}。", 400)
            if key == "submitter_name" and user:
                if value != user["name"]:
                    raise CaseError("提单人须与当前登录账号一致。", 400)
            else:
                intake[key] = value
    profile = request.form.get("profile", PROFILE)
    inherited, supplement = [], None
    prior_instruction, uses_supplied = None, False
    if "point_replies" in request.form and (not parent or len(request.form.getlist("point_replies"))!=1):
        raise CaseError("逐项回复须由已退回的单据提交。",400)
    if parent:
        revision = request.form.get("rev", "")
        if not re.fullmatch(r"[1-9][0-9]{0,8}", revision):
            raise CaseError("请选择有效的退回底稿版本。", 400)
        profile, previous, prior_instruction = store.supplement_input(
            parent, int(revision), workspace, user and user["id"], with_request=True)
        if request.form.get("profile", profile) != profile:
            raise CaseError("补件须沿用前案的审计范围。", 400)
        keep_ids = request.form.getlist("retain")
        inherited = [doc for doc in previous if doc["id"] in keep_ids]
        if len(inherited) != len(keep_ids):
            raise CaseError("沿用清单中存在重复或不属于前案的原件编号。", 400)
        note = request.form.get("note", "").strip()
        supplement = {"parent": parent, "rev": int(revision), "retained": [],
                      "note": text_field(note, "补件说明", 2000) if note else ""}
        if "point_replies" in request.form:
            try:
                replies=json.loads(request.form["point_replies"],object_pairs_hook=payment_object)
                if not isinstance(replies,list):
                    raise ValueError
                encode(replies).encode("utf-8")
                supplement["point_replies"]=replies
            except (ValueError,RecursionError) as error:
                raise CaseError("逐项补件说明格式无效。",400) from error
    if profile not in PROFILES:
        raise CaseError("请选择支持的审计范围。", 400)
    instruction = None
    if profile==payment_request.PROFILE or request.path.endswith("/payment-requests") or "payment_request" in request.form:
        try:
            if len(request.form.getlist("payment_request"))!=1:
                raise ValueError("请提交一笔完整的付款申请。")
            raw=json.loads(request.form["payment_request"],object_pairs_hook=payment_object)
            uses_supplied=isinstance(raw,dict) and "attachment_uses" in raw
            instruction=payment_request.normalize(raw)
        except (ValueError, RecursionError) as error:
            raise CaseError(str(error) if not isinstance(error,(json.JSONDecodeError,RecursionError)) else "付款申请格式无效。", 400) from error
        if parent and profile!=payment_request.PROFILE:
            raise CaseError("历史资料补件沿用原底稿范围。新建付款申请可审核本次支付。",409)
        if not intake.get("submitter_department") or not user and not intake.get("submitter_name"):
            raise CaseError("请填写提单人和提单部门。",400)
        profile=payment_request.PROFILE
    files = request.files.getlist("files")
    if not 1 <= len(files) + len(inherited) <= MAX_FILES:
        raise CaseError(f"每案可提交 1 至 {MAX_FILES} 份资料（含沿用原件）。", 400)
    key = request.headers.get("Idempotency-Key") or uuid.uuid4().hex
    if not re.fullmatch(r"[a-zA-Z0-9_-]{12,100}", key):
        raise CaseError("提交编号无效。", 400)
    if user:
        key = f"{workspace}:{user['id']}:{key}"
    case_id = uuid.uuid4().hex
    folder = store.files / case_id
    folder.mkdir(mode=0o700)
    keep = False
    try:
        intake_files = mail_files.Intake(folder, MAX_CASE_BYTES,
                                         extra_formats=PAYMENT_EXTRA_FORMATS if profile == payment_request.PROFILE else ())
        with ExitStack() as streams:
            inputs = []
            for doc in inherited:
                path = store.files / parent / doc["id"] / ("original" + doc["ext"])
                try:
                    inputs.append((doc["name"], streams.enter_context(path.open("rb")), doc))
                except FileNotFoundError as exc:
                    raise CaseError("所选前案原件缺失，请检查归档资料。", 409) from exc
            inputs.extend((item.filename, item.stream, None) for item in files)
            for name, stream, previous in inputs:
                if not previous and profile == payment_request.PROFILE and Path(name or "").suffix.lower() == ".eml":
                    intake_files.add_mail(name, stream)
                    continue
                source = previous.get("mail_source") if previous else None
                if source and source["sha256"] not in intake_files.saved:
                    intake_files.envelope(source["sha256"], mail_files.read_saved(store.files / parent, source["sha256"]))
                doc = intake_files.leaf(name, stream, source)
                if previous:
                    if any(doc[k] != previous[k] for k in ("size", "sha256")):
                        raise CaseError("前案原件与签收时保存的摘要不符。", 409)
                    supplement["retained"].append({"parent_doc": previous["id"], "doc": doc["id"]})
        docs = intake_files.docs
        if instruction and supplement and not uses_supplied:
            uses=payment_request.retained_attachment_uses(prior_instruction, instruction, supplement["retained"])
            if uses:
                instruction["attachment_uses"]=uses
        try:
            payment_request.check_attachment_uses(instruction, docs)
        except ValueError as error:
            raise CaseError(str(error), 400) from error
        if intake_files.saved:
            mail_files.manifest(docs, lambda sha:mail_files.read_saved(folder,sha))
        identity = [title, docs] if profile == PROFILE else [title, docs, profile]
        if supplement:
            identity.append(supplement)
        if intake:
            identity.append(intake)
        if instruction:
            identity.append(instruction)
        fingerprint = digest(encode(identity).encode())
        accepted = store.create(case_id, title, docs, key, fingerprint, profile, workspace, user, supplement,
                                payment_request=instruction, **intake)
        keep = accepted == case_id
        return accepted
    finally:
        if not keep:
            shutil.rmtree(folder, ignore_errors=True)


def json_body(*, optional=False):
    if request.content_length and request.content_length > 64 * 1024:
        raise CaseError("请求过大。", 413)
    if optional and not request.get_data(cache=True):
        return {}
    data = request.get_json()
    if not isinstance(data, dict):
        raise CaseError("请求必须为 JSON 对象。", 400)
    return data


def create_app(store, worker):
    app = Flask(__name__, static_folder=None)
    # Each retained or new file counts as one part. A local payment supplement has eight metadata fields.
    app.config.update(MAX_CONTENT_LENGTH=MAX_CASE_BYTES + 256*1024, MAX_FORM_PARTS=MAX_FILES+8,
                      TRUSTED_HOSTS=["127.0.0.1", "localhost", "[::1]"])
    app.json.ensure_ascii = False

    directory = configure_access(app, store, json_body)
    register_avatars(app, store, json_body)
    business = Blueprint("business", __name__)

    @business.url_value_preprocessor
    def select_workspace(endpoint, values):
        g.workspace = values.pop("wid", None) if values else None

    @business.before_request
    def authorize_business():
        action = request.endpoint.rsplit(".", 1)[-1]
        if g.workspace is None:
            if app.config["AUDIT_MODE"] != "local":
                raise CaseError("请从企业工作区访问任务。", 404)
            g.workspace, g.role, g.actor = "local", local_finance_role(), None
            if request.blueprint == "employee_cases":
                if action not in {"cases","ledger","submit","detail","original","page_image","payment_mail_preview","payment_mail_source"}:
                    raise CaseError("员工付款入口仅可提交和查看本人的资料。",403)
                owner,name,g.role=actor_for({"employee"},"employee")
                g.actor={"id":owner,"name":name}
        else:
            if not g.user:
                raise CaseError("请先登录企业工作区。", 401)
            g.role = directory.member(g.user["id"], g.workspace)
            g.actor = g.user
        contract_actions = {"contracts_list","contract_create","contract_detail","contract_original","contract_page","contract_decide"}
        feedback_actions = {"walkthrough_notes","walkthrough_reply"}
        if g.role == "legal" and action not in contract_actions | feedback_actions:
            raise CaseError("法务账号可进入合同系统。", 403)
        if g.workspace != "local" and g.role in FINANCE and action == "contract_decide":
            raise CaseError("请由法务人员签收合同。", 403)
        case_id = (request.view_args or {}).get("case_id")
        if case_id:
            owner = g.actor["id"] if g.role == "employee" else None
            store.require_case(case_id, g.workspace, owner)
        if g.role == "employee" and action not in {"cases","ledger","submit","detail","original","page_image","payment_mail_preview","payment_mail_source","walkthrough_notes","walkthrough_reply",
                "contracts_list","contract_create","contract_detail","contract_original","contract_page",
                "reimbursement_list","reimbursement_detail","reimbursement_original","reimbursement_page","reimbursement_workbook","reimbursement_package","reimbursement_submit"}:
            raise CaseError("此操作需要财务或财务负责人权限。", 403)

    @business.route("/walkthrough", methods=["GET", "POST"])
    def walkthrough_notes():
        author = g.actor["id"] if g.actor else "local"
        if request.method == "POST":
            body = json_body()
            ctx = body.get("context")
            owner = None
            if g.workspace=="local" and isinstance(ctx,dict) and (ctx.get("my_payments")=="1" or
                    ctx.get("screen")=="reimbursements" and ctx.get("portal")=="mine"):
                owner = actor_for({"employee"},"employee")[0]
            note, status = save_note(store, g.workspace, author, g.role, body, local_employee_owner=owner)
            return jsonify(note=note), status
        return jsonify(notes=list_notes(store, g.workspace, author))

    @business.post("/walkthrough/<ident>/replies")
    def walkthrough_reply(ident):
        author = g.actor["id"] if g.actor else "local"
        note, status = append_reply(store, g.workspace, author, ident, json_body())
        return jsonify(note=note), status

    def signer(data):
        return g.actor["name"] if g.actor else text_field(data.get("reviewer"), "审计人员姓名", 50)

    register_contract_reviews(business, store, json_body, signer)
    register_reimbursements(business, store, json_body)
    register_payment_chat(business, store, json_body)

    def verify_revision_source(case_id, node_id, checksum):
        revisions = request.args.getlist("rev")
        if "run_event" in request.args:
            if g.role not in FINANCE:
                raise CaseError("质检执行记录需要财务审核身份。",403)
            sequence=request.args.get("run_event")
            if (set(request.args)!={"run_event"} or len(request.args.getlist("run_event"))!=1
                    or not re.fullmatch(r"[1-9][0-9]{0,15}",sequence)):
                raise CaseError("请选择一条付款质检执行记录。",400)
            with store.connect() as db:
                row=db.execute("""SELECT e.run_snapshot,d.sha256 FROM events e JOIN docs d
                    ON d.case_id=e.case_id AND d.id=json_extract(e.run_snapshot,'$.doc')
                    WHERE e.case_id=? AND e.seq=?""",(case_id,sequence)).fetchone()
            snapshot=json.loads(row["run_snapshot"]) if row else {}
            doc=snapshot.get("doc")
            if node_id==doc:
                expected=snapshot.get("document_sha256")
            elif doc and node_id==f"{doc}/p{snapshot['page']}":
                expected=snapshot.get("page_sha256")
            else:
                expected=None
            if not expected:
                raise CaseError("这条执行记录没有留存所选原件或页图的摘要。",404)
            if expected!=checksum or row["sha256"]!=snapshot["document_sha256"]:
                raise CaseError("当前原件或页图的摘要与质检执行时不符。",409)
            return
        if request.args.keys() & {"return_item", "return_expense", "return_ref"}:
            args=request.args
            scoped = set(args) == {"return_rev", "return_item", "return_expense", "return_ref"}
            legacy = set(args) == {"return_rev","return_line","return_item"}
            if (not (scoped or legacy) or any(len(args.getlist(k)) != 1 for k in args)
                    or not payment_review_sources.FINDING.fullmatch(args["return_item"])
                    or not re.fullmatch(r"[1-9][0-9]{0,8}",args["return_rev"])
                    or scoped and (not payment_review_sources.EXPENSE.fullmatch(args["return_expense"])
                                   or not payment_review_sources.REF.fullmatch(args["return_ref"]))
                    or legacy and not re.fullmatch(r"[1-9][0-9]{0,8}",args["return_line"])):
                raise CaseError("请选择复核退回时指定的费用和原文位置。",400)
            with store.connect() as db:
                db.execute("BEGIN")
                raw,signed=store.signed_version(db,case_id,int(args["return_rev"]))
                report=json.loads(raw)
                items=peer_payment_returns.signed_items(report,signed)
                selected=[s for item in items if item["finding"] == args["return_item"]
                          and (item["rule"] == "I02" and item["expense"] == args["return_expense"] if scoped else item["rule"] != "I02")
                          for s in item["sources"] if f"{s['doc']}/p{s['page']}" == node_id and s["page_sha256"] == checksum
                          and (s["ref"] == args["return_ref"] if scoped else s.get("line") == int(args["return_line"]))]
                if not selected:
                    raise CaseError("该签收补件事项没有引用这处原文。",404)
                payment_review_sources.verify_files(db,store.files/case_id,case_id,report["graph"],selected)
            return
        if request.args.keys() & {"return_rev","return_line","return_mark"}:
            if (set(request.args) not in ({"return_rev","return_line"},{"return_rev","return_mark"},{"return_rev","return_mark","download"},{"return_rev","return_mark","crop"}) or
                    request.args.get("download","1")!="1" or request.args.get("crop","1")!="1" or
                    not all(len(request.args.getlist(k))==1 and re.fullmatch(r"[1-9][0-9]{0,15}",request.args[k]) for k in request.args)):
                raise CaseError("请选择已退回费用所引的原页。",400)
            with store.connect() as db:
                db.execute("BEGIN")
                _,signed=store.signed_version(db,case_id,int(request.args["return_rev"]))
            target=signed.get("return_target") or {}
            if "return_mark" in request.args:
                mark=next((o["visual"] for o in observations(target) if o["seq"]==int(request.args["return_mark"])),{})
                if (f"{mark.get('doc')}/p{mark.get('page')}"!=node_id
                        or mark.get("page_sha256")!=checksum):
                    raise CaseError("退回意见未引用此处验收选区。",404)
                return mark
            proofs=target.get("sources",[])
            if not any(s.get("doc") and f"{s['doc']}/p{s['page']}"==node_id and s["page_sha256"]==checksum
                       and s["line"]==int(request.args["return_line"]) for s in proofs):
                raise CaseError("退回意见未引用此处原文。",404)
            return
        if not revisions:
            return
        if g.role == "employee":
            raise CaseError("查看底稿版本需要财务或财务负责人权限。", 403)
        if len(revisions) != 1 or not re.fullmatch(r"[1-9][0-9]{0,8}", revisions[0]):
            raise CaseError("底稿版本无效。", 400)
        graph = store.report(case_id, int(revisions[0]))["report"]["graph"]
        node = next((n for n in graph["nodes"] if n["id"] == node_id and n["type"] in {"document","page"}), None)
        if not node:
            raise CaseError("该底稿版本中没有此原件或页图。", 404)
        if node["sha256"] != checksum:
            raise CaseError("资料记录与所选底稿中的来源摘要不符。", 409)

    @app.after_request
    def headers(response):
        response.headers.update({"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
                                 "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
                                 "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"})
        return response

    @app.errorhandler(CaseError)
    def known_error(error):
        if isinstance(error,PaymentSourceError):
            return jsonify(error=str(error),payment_source=error.source),error.status
        if isinstance(error,InvoiceHistoryChanged):
            return jsonify(error=str(error),invoice_history={"count":len(error.differences),"changes":error.differences[:8]}),error.status
        if isinstance(error,(LegacyMaskedInvoice,LegacyPartialTransfer)):
            return jsonify(error=str(error),incomplete_numbers={"case_id":error.case_id,"rev":error.revision,
                           "count":len(error.fields),"facts":error.fields[:8]}),error.status
        return jsonify(error=str(error)), error.status

    @app.errorhandler(HTTPException)
    def http_error(error):
        messages = {400: "请求格式无效。", 404: "资源不存在。", 413: "上传超出限制。",
                    415: "请求格式不支持。", 405: "请求方法不支持。"}
        return jsonify(error=messages.get(error.code, "请求失败。")), error.code

    PORTALS = {
        "finance": ("Fish Audit · 财务审核端", "desk"),
        "employee": ("Fish Audit · 员工申请端", "reimbursements"),
        "legal": ("Fish Audit · 法务合同端", "contracts"),
    }

    def render_portal(portal):
        title = PORTALS[portal][0]
        html = (FRONTEND / "index.html").read_text(encoding="utf-8")
        html = html.replace('<html lang="zh-CN" data-type="software">',
                            f'<html lang="zh-CN" data-type="software" data-portal="{portal}">', 1)
        html = html.replace("<title>审核工作台</title>", f"<title>{title}</title>", 1)
        return html, 200, {"Content-Type": "text/html; charset=utf-8"}

    @app.get("/")
    def product_home():
        page = FRONTEND / "landing.html"
        workspace = request.args.get("workspace", "")
        if re.fullmatch(r"[a-f0-9]{32}", workspace):
            # Opening a workspace link in a new tab must work before the landing scripts have loaded.
            text = page.read_text(encoding="utf-8")
            text = re.sub(r'href="/app#(desk|contracts|reimbursements)"', rf'href="/app#w/{workspace}/\1"', text)
            for portal, (_, default_page) in PORTALS.items():
                text = text.replace(f'href="/{portal}"', f'href="/{portal}#w/{workspace}/{default_page}"')
            return text
        return send_file(page)

    @app.get("/finance")
    @app.get("/finance/")
    def finance_portal():
        return render_portal("finance")

    @app.get("/employee")
    @app.get("/employee/")
    def employee_portal():
        return render_portal("employee")

    @app.get("/legal")
    @app.get("/legal/")
    def legal_portal():
        return render_portal("legal")

    @app.get("/app")
    def workspace():
        return send_file(FRONTEND / "index.html")

    @app.get("/workpaper/<case_id>")
    @app.get("/w/<wid>/workpaper/<case_id>")
    def workpaper(case_id, wid=None):
        if (not re.fullmatch(r"[a-f0-9]{32}", case_id) or (wid and not re.fullmatch(r"[a-f0-9]{32}", wid))
                or (wid is None and app.config["AUDIT_MODE"] != "local")):
            raise CaseError("未找到该底稿入口。",404)
        route = ("w/"+wid+"/" if wid else "")+"case/"+case_id
        if request.args.keys() & payment_supplement_review.LOCATION_FIELDS:
            if any(len(request.args.getlist(k))!=1 for k in request.args) or not payment_supplement_review.valid_link(request.args):
                raise CaseError("请选择本版补件复核中的退回要求或异常检查及其分配。",400)
            return redirect("/app#"+route+"?"+urlencode(request.args.to_dict()))
        if request.args.keys() & {"return_rev","return_basis","return_expense","return_signoff"}:
            required = {"return_rev", "return_basis", "return_signoff"}
            if (set(request.args) not in (required, required | {"return_expense"})
                    or any(len(request.args.getlist(k)) != 1 for k in request.args)
                    or not re.fullmatch(r"[1-9][0-9]{0,8}", request.args["return_rev"])
                    or any(not re.fullmatch(r"[a-f0-9]{64}", request.args[key]) for key in ("return_basis","return_signoff"))
                    or "return_expense" in request.args and not EXPENSE_ID.fullmatch(request.args["return_expense"])):
                raise CaseError("请选择已签收退回版本中的费用分配。",400)
            return redirect("/app#" + (route if wid else "employee/"+route) + "?" + urlencode(request.args.to_dict()))
        if request.args.keys() & {"run","run_fee","run_event"}:
            row=request.args.get("payrow")
            fee=EXPENSE_ID.fullmatch(request.args.get("run_fee",""))
            if (set(request.args)-{"run","payrow","run_fee","run_event","expense_line"} or any(len(request.args.getlist(k))!=1 for k in request.args)
                    or not re.fullmatch(r"[1-9][0-9]{0,8}",request.args.get("run",""))
                    or "expense_line" in request.args and (not re.fullmatch(r"(?:[1-9][0-9]?|100)",request.args["expense_line"])
                                                          or request.args.keys() & {"payrow","run_fee","run_event"})
                    or "run_event" in request.args and not re.fullmatch(r"[1-9][0-9]{0,15}",request.args["run_event"])
                    or row is not None and not re.fullmatch(r"(?:[1-9][0-9]?|100)",row)
                    or "run_fee" in request.args and (not fee or fee[1]!=row)):
                raise CaseError("请选择同一次付款质检及其收款行、费用。",400)
            return redirect("/app#"+route+"?"+urlencode(request.args.to_dict()))
        args = {}
        if "rev" in request.args:
            version = request.args["rev"]
            if not re.fullmatch(r"[1-9][0-9]{0,8}",version):
                raise CaseError("底稿版本无效。",400)
            args["rev"] = version
        if {"mail_finding","mail_ref"} & request.args.keys():
            if (set(request.args)!={"rev","mail_finding","mail_ref"} or any(len(request.args.getlist(k))!=1 for k in request.args)
                    or not re.fullmatch(r"F15-[1-9][0-9]{0,7}",request.args["mail_finding"])
                    or not mail_citations.REF.fullmatch(request.args["mail_ref"])):
                raise CaseError("请选择本版付款检查所引的邮件正文行。",400)
            args.update(request.args.to_dict())
        if "source_mail" in request.args:
            if (set(request.args) != {"rev","source_mail"} or any(len(request.args.getlist(k)) != 1 for k in request.args)
                    or not re.fullmatch(r"[a-f0-9]{64}",request.args["source_mail"])):
                raise CaseError("请选择底稿版本和原始付款邮件。",400)
            args["source_mail"] = request.args["source_mail"]
        if "payrow" in request.args:
            row = request.args["payrow"]
            if len(request.args.getlist("rev"))!=1 or len(request.args.getlist("payrow"))!=1 or not re.fullmatch(payment_rows.ROW_KEY,row):
                raise CaseError("请选择有效的底稿版次和付款行。",400)
            args["payrow"] = row
        if request.args.keys() & {"receipt_mark","receipt_fee","receipt_finding","receipt_basis"}:
            fee=EXPENSE_ID.fullmatch(request.args.get("receipt_fee",""))
            if (set(request.args)!={"rev","payrow","receipt_mark","receipt_fee","receipt_finding","receipt_basis"}
                    or any(len(request.args.getlist(k))!=1 for k in request.args) or not fee or fee[1]!=args.get("payrow")
                    or not re.fullmatch(r"F14-[1-9][0-9]{0,7}",request.args["receipt_finding"])
                    or not re.fullmatch(r"[a-f0-9]{64}",request.args["receipt_basis"]) or not re.fullmatch(r"[1-9][0-9]{0,15}",request.args["receipt_mark"])):
                raise CaseError("请选择同一版费用验收的核图记录。",400)
            args.update(request.args.to_dict())
        transcript_link=bool(payment_transcript.LINK_FIELDS.keys() & request.args.keys())
        if "expense_line" in request.args:
            if ("rev" not in args or set(request.args)-{"rev","expense_line","quality_tab","walktab","preview"}
                    or any(len(request.args.getlist(k))!=1 for k in request.args)
                    or not re.fullmatch(r"(?:[1-9][0-9]?|100)",request.args["expense_line"])
                    or request.args.get("walktab","report")!="report"):
                raise CaseError("请选择该版付款单上的费用行。",400)
            args["expense_line"]=request.args["expense_line"]
        if {"quality_tab","quality_fee"}.intersection(request.args) and not transcript_link:
            fee=EXPENSE_ID.fullmatch(request.args.get("quality_fee",""))
            preview_keys={"preview","walktab"} if "preview" in request.args and ("quality_fee" in request.args or "expense_line" in args) else set()
            if (set(request.args)-{"rev","payrow","quality_tab","quality_fee","expense_line"}-preview_keys or "rev" not in args
                    or request.args.get("quality_tab") not in ("attention","rules","guidance")
                    or any(len(request.args.getlist(k))!=1 for k in request.args)
                    or "quality_fee" in request.args and (not fee or fee[1]!=args.get("payrow"))):
                raise CaseError("请选择同一版付款底稿的质检范围。",400)
            args.update(request.args.to_dict())
        if {"quality_report","report_section","report_signoff","report_check"}.intersection(request.args):
            if ("rev" not in args or not re.fullmatch(r"[a-f0-9]{64}",request.args.get("quality_report",""))
                    or "report_section" in request.args and request.args["report_section"] not in payment_inspection_report.SECTIONS
                    or "report_signoff" in request.args and not re.fullmatch(r"[a-f0-9]{64}",request.args["report_signoff"])
                    or "report_check" in request.args and ("report_signoff" not in request.args or
                        request.args.get("report_section","report-rules")!="report-rules" or not payment_review_sources.FINDING.fullmatch(request.args["report_check"]))
                    or set(request.args)-{"rev","quality_report","report_section","report_signoff","report_check"}
                    or any(len(request.args.getlist(k))!=1 for k in request.args)):
                raise CaseError("请选择固定底稿的付款审核报告与章节。",400)
            args.update(request.args.to_dict())
        if transcript_link:
            if ("rev" not in args or set(request.args)-{"rev",*payment_transcript.LINK_FIELDS,*payment_transcript.RETURN_FIELDS}
                    or any(len(request.args.getlist(k))!=1 for k in request.args) or not payment_transcript.valid_link(request.args)):
                raise CaseError("请选择同一版本的付款附件文字稿及原页。",400)
            args.update(request.args.to_dict())
        if {"field_history","history_basis","history_scope"}.intersection(request.args):
            if (set(request.args)-{"history_scope"}!={"rev","field_history","history_basis"} or any(len(request.args.getlist(k))!=1 for k in request.args)
                    or not payment_field_history.FACT.fullmatch(request.args["field_history"])
                    or "history_scope" in request.args and not payment_field_history.SCOPE.fullmatch(request.args["history_scope"])
                    or not payment_field_history.DIGEST.fullmatch(request.args["history_basis"])):
                raise CaseError("请选择同一版底稿的字段更正记录。",400)
            args.update(request.args.to_dict())
        if payment_invoice_review.LINK_FIELDS.keys() & request.args.keys():
            if set(request.args) != {"rev",*payment_invoice_review.LINK_FIELDS} or any(len(request.args.getlist(k))!=1 for k in request.args):
                raise CaseError("请选择具体版次的费用票号原行。",400)
            payment_invoice_review.link_params(request.args)
            args.update(request.args.to_dict())
        if "review_ref" in request.args or "review_finding" in request.args:
            if (set(request.args)-{"payrow"}!={"rev","review_finding","review_ref"} or any(len(request.args.getlist(k))!=1 for k in request.args)
                    or not payment_review_sources.FINDING.fullmatch(request.args["review_finding"])
                    or not payment_review_sources.PAGE_OR_FIELD.fullmatch(request.args["review_ref"])):
                raise CaseError("请选择固定底稿的检查和原文位置。",400)
            args.update(request.args.to_dict())
        if "period_finding" in request.args:
            keys={"rev","payrow","period_finding","walktab","walkdoc","walkpage","walkline"}
            valid={"payrow":r"(?:[1-9][0-9]?|100)","period_finding":r"F1[01]-[1-9][0-9]{0,7}","walkdoc":r"d[0-9]{2,8}",
                   "walkpage":r"[1-9][0-9]{0,7}","walkline":r"[1-9][0-9]{0,7}"}
            if (set(request.args)!=keys or request.args.get("walktab")!="report"
                    or any(len(request.args.getlist(k))!=1 for k in keys)
                    or any(not re.fullmatch(pattern,request.args[k]) for k,pattern in valid.items())):
                raise CaseError("请选择该版日期检查所引的原件页和行。",400)
            args.update(request.args.to_dict())
        if {"expense","expense_rule"}.intersection(request.args) or request.args.get("walkraw","").startswith(("expense-item/","delivery-scope/","fee-acceptance/","payment-roster/")):
            fee = EXPENSE_ID.fullmatch(request.args.get("expense",""))
            raw = re.fullmatch(r"(?:expense-item|delivery-scope|fee-acceptance|payment-roster)/(d[0-9]{2,8})/p([1-9][0-9]{0,7})/l([1-9][0-9]{0,7})",request.args.get("walkraw",""))
            keys = {"rev","payrow","expense","walkdoc","walkpage","walkline","walkraw"}
            if (not fee or fee[1]!=args.get("payrow") or not raw or not keys.issubset(request.args)
                    or set(request.args)-keys-{"walktab","expense_rule"} or request.args.get("walktab","report")!="report"
                    or any(len(request.args.getlist(k))!=1 for k in request.args)
                    or raw.groups()!=tuple(request.args[k] for k in ("walkdoc","walkpage","walkline"))
                    or request.args.get("walkraw","").startswith("delivery-scope/")!=request.args.get("expense_rule","").startswith("F13-")
                    or request.args.get("walkraw","").startswith("payment-roster/")!=request.args.get("expense_rule","").startswith("F17-")
                    or request.args.get("walkraw","").startswith("fee-acceptance/")!=request.args.get("expense_rule","").startswith("F14-")
                    or "expense_rule" in request.args and not EXPENSE_RULE.fullmatch(request.args["expense_rule"])):
                raise CaseError("请选择同版付款费用所引的发票页和行。",400)
            args.update(request.args.to_dict())
        if "preview" in request.args:
            preview=request.args["preview"]
            ref=PREVIEW_REF.fullmatch(preview)
            tab=request.args.get("walktab","evidence")
            extra_keys={"quality_fee","quality_tab"} if "quality_fee" in args or "expense_line" in args else set()
            if ("rev" not in args or not ref or set(request.args)-{"rev","payrow","preview","walktab","expense_line"}-extra_keys
                    or tab not in {"report","evidence","graph","activity","reviewlog"} or ref[3] and tab not in {"report","evidence"}
                    or any(len(request.args.getlist(k))!=1 for k in request.args)):
                raise CaseError("请选择底稿版本和附件预览位置。",400)
            args.update(walktab=tab,preview=preview)
        if "fact" in request.args:
            ref = request.args["fact"]
            if not re.fullmatch(r"d[0-9]{2}/p[1-9][0-9]*/(?:[ft][1-9][0-9]*|h[a-f0-9]{12})",ref) or "rev" not in args:
                raise CaseError("请选择有效的版本和证据编号。",400)
            args["fact"] = ref
        if "finding" in request.args:
            ref = request.args["finding"]
            if not payment_review_sources.FINDING.fullmatch(ref) or "rev" not in args or "fact" in args:
                raise CaseError("请选择有效的底稿版本和程序发现。", 400)
            args["finding"] = ref
            if request.args.get("walktab") == "report":
                if len(request.args.getlist("walktab")) != 1:
                    raise CaseError("请选择一项付款审核视图。", 400)
                args["walktab"] = "report"
        if "view" in request.args:
            view = request.args["view"]
            if view not in ("replay", "execution", "revision-comparison", "board-decision", "warranty-register", "warranty-certificate", "addendum-signing", "reinspection", "inspection", "entities", "trial", "contract-pages", "signatures", "contract-signing-form", "calendar", "suppliers", "acceptance-comments", "contract-comments", "acceptance-limits", "payment-acceptance", "signer-timing", "payment-proof", "payment-release", "contract-checks", "acceptance-checks", "payment-checks") or set(args)!={"rev"}:
                raise CaseError("请选择有效的底稿视图及版本。",400)
            args["view"] = view
        if args.get("view")=="contract-signing-form" and (set(request.args)!={"rev","view"} or
                any(len(request.args.getlist(k))!=1 for k in request.args)):
            raise CaseError("请选择一版合同签署底稿。",400)
        if args.get("view") == "board-decision" or "filing" in request.args or "part" in request.args:
            if (args.get("view") != "board-decision" or set(request.args)-{"rev","view","filing","part"}
                    or any(len(request.args.getlist(k)) != 1 for k in request.args)):
                raise CaseError("请选择一版底稿所据的董事会审批单。",400)
            if "filing" in request.args:
                unit = request.args["filing"]
                if not re.fullmatch(r"(?:d[0-9]{2,8}|unit/d[0-9]{2,8}/p[1-9][0-9]{0,7})",unit):
                    raise CaseError("审批原件位置无效。",400)
                args["filing"] = unit
            if "part" in request.args:
                part = request.args["part"]
                if part not in ("decision","signing","payments"):
                    raise CaseError("请选择决议原文、签发版本或关联期款。",400)
                args["part"] = part
        if args.get("view") == "revision-comparison" or "prior" in request.args or "entry" in request.args:
            prior = request.args.get("prior", "")
            if (args.get("view") != "revision-comparison" or not re.fullmatch(r"[1-9][0-9]{0,8}",prior)
                    or int(prior) >= int(args["rev"]) or any(len(request.args.getlist(k)) != 1 for k in ("rev","view","prior"))):
                raise CaseError("请选择同一案件中较早的底稿版本。",400)
            args["prior"] = prior
            if "entry" in request.args:
                entry = request.args["entry"]
                if len(request.args.getlist("entry")) != 1 or not re.fullmatch(r"(?:old|new)-H0[1-7]-[1-9][0-9]{0,7}",entry):
                    raise CaseError("履约版本对照位置无效。",400)
                args["entry"] = entry
        if args.get("view") == "addendum-signing" and any(len(request.args.getlist(k)) != 1 for k in ("rev","view")):
            raise CaseError("请选择一版底稿的补充协议签署凭证。",400)
        if "agreement" in request.args:
            unit = request.args["agreement"]
            if (args.get("view") != "addendum-signing" or len(request.args.getlist("agreement")) != 1
                    or not re.fullmatch(r"(?:d[0-9]{2}|unit/d[0-9]{2}/p[1-9][0-9]{0,7})",unit)):
                raise CaseError("请选择本版补充协议原件或合册页。",400)
            args["agreement"] = unit
        if "acceptance" in request.args:
            unit = request.args["acceptance"]
            if (args.get("view") != "acceptance-checks" or any(len(request.args.getlist(k)) != 1 for k in ("rev","view","acceptance"))
                    or not re.fullmatch(r"(?:d[0-9]{2}|unit/d[0-9]{2}/p[1-9][0-9]{0,7})",unit)):
                raise CaseError("请选择本版验收签认原件或合册页。",400)
            args["acceptance"] = unit
        if "call" in request.args:
            calls = request.args.getlist("call")
            if (args.get("view") != "execution" or any(len(request.args.getlist(k)) != 1 for k in ("rev","view","call"))
                    or not re.fullmatch(r"expert|d[0-9]{2,8}/p[1-9][0-9]{0,7}/(?:initial|check)", calls[0])):
                raise CaseError("请选择固定底稿中的模型调用。", 400)
            args["call"] = calls[0]
        if "ticket" in request.args:
            tickets = request.args.getlist("ticket")
            if (args.get("view") != "warranty-register" or any(len(request.args.getlist(k)) != 1 for k in ("rev", "view", "ticket"))
                    or not re.fullmatch(r"d[0-9]{2,8}", tickets[0])):
                raise CaseError("请选择固定底稿中的质保工单。", 400)
            args["ticket"] = tickets[0]
        if "stage" in request.args:
            stages = request.args.getlist("stage")
            view = args.get("view")
            pattern = r"H0[3456]-[1-9][0-9]{0,7}" if view == "payment-checks" else r"H0[45]-[1-9][0-9]{0,7}"
            if view not in ("payment-checks","payment-release","warranty-certificate") or len(stages) != 1 or not re.fullmatch(pattern, stages[0]):
                raise CaseError("请选择本版对应的分期付款检查项。", 400)
            args["stage"] = stages[0]
        if args.get("view")=="payment-release" and any(len(request.args.getlist(k))!=1 for k in ("rev","view","stage")):
            raise CaseError("请选择固定底稿中的放行单和期次。",400)
        if args.get("view")=="warranty-certificate" and any(len(request.args.getlist(k))!=1 for k in ("rev","view","stage")):
            raise CaseError("请选择固定底稿中的质保金期次。",400)
        if "instrument" in request.args:
            unit = request.args["instrument"]
            if (args.get("view") != "payment-release" or len(request.args.getlist("instrument")) != 1
                    or not re.fullmatch(r"(?:d[0-9]{2,8}|unit/d[0-9]{2,8}/p[1-9][0-9]{0,7})",unit)):
                raise CaseError("请选择本版期款所据的放行单。",400)
            args["instrument"] = unit
        if "receipt" in request.args:
            receipt = request.args["receipt"]
            if args.get("view") not in ("payment-acceptance","signer-timing","payment-proof") or not re.fullmatch(r"H05-[1-9][0-9]{0,7}", receipt):
                raise CaseError("请选择本版的回单核对记录。",400)
            args["receipt"] = receipt
        return redirect("/app#"+route+("?" + urlencode(args) if args else ""))

    @app.get("/assets/<filename>")
    def public_asset(filename):
        # Keep the published R7 URL while serving the archived JPEG page.
        mime = "image/jpeg" if filename == "showcase-acceptance-page.png" else None
        return send_from_directory(FRONTEND / "assets", filename, mimetype=mime)

    @app.get("/showcase/<filename>")
    def showcase_document(filename):
        if re.fullmatch(r"release-[0-9a-f]{14}\.(?:pdf|docx|jpg)",filename):
            return send_from_directory(FRONTEND / "showcase", filename, as_attachment=filename.endswith(".docx"))
        if filename in {"signing-text.docx", "acceptance-review.docx", "contract-payment-review.docx",
                        "addendum-original-printed.docx", "addendum-original-commented.docx",
                        "acceptance-original-clean.docx", "acceptance-original-hot.docx", "acceptance-original-retest.docx"}:
            return send_file(FRONTEND / "showcase" / filename, as_attachment=True,
                             mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        if filename not in {"contract.pdf", "acceptance.pdf", "transfer.pdf", "signing-contract.pdf",
                            "inspection-contract.pdf", "inspection-acceptance.pdf", "payment-folios.pdf", "calendar-contract.pdf",
                            "signature-typeset.pdf", "signature-current.pdf", "signature-earlier.pdf",
                            "supplier-contract.pdf", "supplier-acceptance.pdf", "acceptance-review-contract.pdf", "acceptance-review-transfer.pdf",
                            "contract-payment-transfer.pdf","named-inspection-contract.pdf","named-inspection-acceptance.pdf",
                            "batch-bank-1.pdf","batch-bank-2.pdf","batch-acceptance-1.pdf","batch-acceptance-2.pdf","batch-payment-contract.pdf",
                            "batch-version-contract.pdf","batch-version-addendum.pdf","batch-version-first.pdf","batch-version-second.pdf",
                            "guarantee-period-contract.pdf","guarantee-period-guarantee.pdf","guarantee-period-receipt.pdf","guarantee-period-bank.pdf",
                            "warranty-register-contract.pdf","warranty-register-certificate.pdf","warranty-register-open.pdf",
                            "warranty-register-closed.pdf","warranty-register-bank.pdf",
                            "addendum-signing-current.pdf","addendum-signing-earlier.pdf",
                            "addendum-invoice-agreement.pdf","addendum-invoice-bank.pdf",
                            "joint-signing-contract.pdf","joint-signing-acceptance.pdf","joint-signing-transfer.pdf",
                            "acceptance-roster-contract.pdf","acceptance-roster-receipt.pdf",
                            "signer-clock-contract.pdf","signer-clock-acceptance.pdf","signer-clock-transfer.pdf","payment-execution-notice.pdf"}:
            raise CaseError("没有这份演练原件。", 404)
        return send_file(FRONTEND / "showcase" / filename, mimetype="application/pdf")

    @app.get("/<filename>")
    def asset(filename):
        if filename not in {"app.js", "team.js", "desk.js", "evidence-compare.js", "provenance.js", "supplements.js", "checkpoints.js", "peer-review.js",
                            "style.css", "brand.css", "landing.css", "landing.js"}:
            raise CaseError("资源不存在。", 404)
        return send_file(FRONTEND / filename)

    @app.get("/api/health")
    def health():
        return jsonify(status="ok", mode="ollama" if os.getenv("OLLAMA_MODEL") else "demo",
                       audit={"provider": "openai", "configured": bool(os.getenv("OPENAI_API_KEY", "").strip()), "model": MODEL,
                              "auditor_model": AUDITOR_MODEL, "profile": PROFILE, "profiles": PROFILES, "max_pages": MAX_PAGES})

    @app.get("/api/ready")
    def ready():
        if worker.thread is None or not worker.thread.is_alive():
            return jsonify(status="unavailable",component="worker"),503
        if store.waiting_for_write.is_set():
            return jsonify(status="unavailable",component="database_write"),503
        try:
            with closing(sqlite3.connect(store.path.resolve().as_uri()+"?mode=ro",uri=True,timeout=1)) as db:
                db.execute("SELECT id,rev FROM cases LIMIT 0")
        except sqlite3.Error:
            return jsonify(status="unavailable",component="database"),503
        return jsonify(status="ready",mode=app.config["AUDIT_MODE"])

    @app.post("/api/reviews")
    def legacy():
        if app.config["AUDIT_MODE"] != "local":
            raise CaseError("资源不存在。", 404)
        text = text_field(json_body().get("text"), "待审核文本", 5000)
        try:
            return jsonify(review_text(text, os.getenv("OLLAMA_MODEL"), os.getenv("OLLAMA_URL", "http://127.0.0.1:11434")))
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            raise CaseError("模型暂不可用或返回格式无效，请人工复核。", 502)

    @app.get("/api/controls")
    def controls():
        return jsonify(**VERSION, profiles=PROFILES, fields=FIELDS, rules=[
            {"id": key, "name": name, "basis": basis} for key, (name, basis) in CATALOG.items()
        ])

    @business.get("/rules")
    def workspace_rules():
        with store.connect() as db:
            rows = db.execute(
                "SELECT id,name,basis,revision FROM workspace_rules WHERE workspace=? ORDER BY name,id", (g.workspace,)
            ).fetchall()
            category_policy = payment_categories.published(db,g.workspace)
        saved = {row["id"]: dict(row) for row in rows}
        rules = [{**saved.pop(key, {"id": key, "name": name, "basis": basis, "revision": 0}), "manual": False}
                 for key, (name, basis) in CATALOG.items()]
        rules.extend({**row, "manual": True} for row in saved.values())
        return jsonify(rules=rules, can_manage=g.role == "admin", expense_categories=category_policy)

    @business.put("/rules/expense-categories")
    def publish_expense_categories():
        if g.role != "admin":
            raise CaseError("只有财务负责人可以发布费用归类表。",403)
        body = json_body()
        actor, name, _ = actor_for({"admin"}, "admin")
        publisher = {"id":actor,"name":name}
        with store.connect(True) as db:
            if authorize_write(db,g.workspace,actor) != "admin":
                raise CaseError("只有财务负责人可以发布费用归类表。",403)
            policy = payment_categories.publish(db,g.workspace,body.get("revision"),body.get("entries"),publisher,stamp())
        return jsonify(expense_categories=policy)

    @business.post("/rules")
    @business.route("/rules/<rule_id>", methods=["PUT", "DELETE"])
    def change_workspace_rule(rule_id=None):
        if g.role != "admin":
            raise CaseError("只有财务负责人可以维护审核规则。", 403)
        body = json_body()
        creating = request.method == "POST"
        deleting = request.method == "DELETE"
        built_in = rule_id in CATALOG
        if not creating:
            if not built_in and not re.fullmatch(r"manual-[a-f0-9]{32}", rule_id):
                raise CaseError("未找到此规则。", 404)
            if built_in and deleting:
                raise CaseError("系统规则可以编辑说明。", 409)
            revision = body.get("revision")
            if type(revision) is not int or not (0 if built_in else 1) <= revision < 2**53 - 1:
                raise CaseError("请重新打开规则后再操作。", 400)
        if not deleting:
            fields = {}
            for key, label, limit in (("name", "规则名称", 100), ("basis", "检查要求", 5000)):
                value = body.get(key)
                if not isinstance(value, str):
                    raise CaseError(f"请填写{label}。", 400)
                fields[key] = text_field(value, label, limit)
        actor = g.actor["id"] if g.actor else None
        with store.connect(True) as db:
            if authorize_write(db, g.workspace, actor) != "admin":
                raise CaseError("只有财务负责人可以维护审核规则。", 403)
            if creating:
                rule_id = "manual-" + uuid.uuid4().hex
                revision = 1
                db.execute("INSERT INTO workspace_rules(workspace,id,name,basis,revision) VALUES (?,?,?,?,?)",
                           (g.workspace, rule_id, fields["name"], fields["basis"], revision))
            else:
                key = (g.workspace, rule_id)
                current = db.execute("SELECT revision FROM workspace_rules WHERE workspace=? AND id=?", key).fetchone()
                if current is None and not built_in:
                    raise CaseError("未找到此规则。", 404)
                if (current["revision"] if current else 0) != revision:
                    raise CaseError("规则已更新，请刷新后再操作。", 409)
                if deleting:
                    db.execute("DELETE FROM workspace_rules WHERE workspace=? AND id=?", key)
                    return jsonify(id=rule_id)
                revision += 1
                db.execute("""INSERT INTO workspace_rules(workspace,id,name,basis,revision) VALUES (?,?,?,?,?)
                              ON CONFLICT(workspace,id) DO UPDATE SET name=excluded.name,basis=excluded.basis,
                              revision=excluded.revision""", (*key, fields["name"], fields["basis"], revision))
        return jsonify(rule={"id": rule_id, **fields, "revision": revision, "manual": not built_in}), 201 if creating else 200

    @business.get("/cases")
    def cases():
        return jsonify(cases=store.summary(g.workspace, g.actor["id"] if g.role == "employee" else None))

    @business.get("/inbox")
    def ledger():
        return jsonify(inbox(store, g.workspace, g.actor["id"] if g.role == "employee" else None, request.args))

    @business.get("/evidence")
    def library():
        return jsonify(search_evidence(store, g.workspace, request.args))

    @business.post("/payment-mails/preview")
    def payment_mail_preview():
        files = request.files.getlist("file")
        if len(files) != 1 or set(request.files) != {"file"}:
            raise CaseError("请选择一封原始邮件。", 400)
        item = files[0]
        message, _, _ = mail_files.inspect_mail(item.filename, mail_files.read_upload(item.stream))
        return jsonify(message)

    @business.get("/cases/<case_id>/payment-mails/<sha>")
    def payment_mail_source(case_id, sha):
        args = request.args
        if set(args) - {"part","line","download","rev","attachment"} or any(len(args.getlist(k)) != 1 for k in args):
            raise CaseError("邮件定位参数无效。", 400)
        docs = store.documents(case_id)
        if "rev" in args:
            if not re.fullmatch(r"[1-9][0-9]{0,8}", args["rev"]):
                raise CaseError("底稿版本无效。", 400)
            paper = store.report(case_id, int(args["rev"]))["report"]
            if paper["graph"]["documents"] != docs:
                raise CaseError("邮件附件目录与所选底稿版本不符。", 409)
        group = mail_files.groups(docs).get(sha)
        if group is None:
            raise CaseError("本案没有这封邮件。", 404)
        meta, selected = group
        part, line = args.get("part"), args.get("line","1")
        if (part is not None and not re.fullmatch(r"[1-9][0-9]{0,2}",part)
                or not re.fullmatch(r"[1-9][0-9]{0,4}",line) or "line" in args and not part
                or "download" in args and (args["download"] != "1" or part is not None)):
            raise CaseError("请选择有效的邮件正文位置。", 400)
        attachment = args.get("attachment")
        if attachment is not None and (not re.fullmatch(r"[1-9][0-9]{0,2}",attachment) or set(args)-{"attachment","rev"}):
            raise CaseError("请选择一份已提交的邮件附件。",400)
        path = mail_files.mail_path(store.files/case_id,sha)
        raw = mail_files.read_saved(store.files/case_id,sha)
        message, _, passage = mail_files.inspect_mail(meta["name"],raw,selected,body_part=part,line=int(line))
        if message["size"] != meta["size"] or "rev" in args and message not in paper["graph"].get("payment_mail",{}).get("messages",[]):
            raise CaseError("邮件原件与此案留存的来源记录不一致。",409)
        if attachment is not None:
            doc = selected.get(attachment)
            if doc is None:
                raise CaseError("本次付款未提交这份邮件附件。",404)
            original = store.files/case_id/doc["id"]/("original"+doc["ext"])
            return verified_download(original,doc["sha256"],doc["name"],"application/octet-stream",attachment=True)
        if "download" in args:
            return verified_download(path,sha,meta["name"],"application/octet-stream",attachment=True)
        return jsonify({**message, **({"passage":passage} if passage is not None else {})})

    @business.post("/payment-requests")
    @business.post("/cases")
    @business.post("/cases/<case_id>/supplements")
    def submit(case_id=None):
        if request.mimetype != "multipart/form-data":
            raise CaseError("请以 multipart/form-data 上传资料。", 415)
        if not os.getenv("OPENAI_API_KEY"):
            raise CaseError("请配置 server/.env 中的 OPENAI_API_KEY 并重启服务。", 503)
        case_id = upload(store, g.workspace, g.actor, case_id)
        worker.wakeup.set()
        return jsonify(id=case_id), 202

    @business.get("/cases/<case_id>")
    def detail(case_id):
        data = store.detail(case_id, g.actor["id"] if g.role == "employee" else None, with_progress=True,
                            with_return_questions=True, with_run_events=g.role!="employee")
        if g.role == "employee":
            data["revisions"] = []
            data.pop("referrals", None)
        data["can_review"] = g.role != "employee"
        return jsonify(data)

    @business.get("/cases/<case_id>/reports/<int:rev>/signed-decision")
    def signed_decision(case_id, rev):
        if (set(request.args) != {"basis", "signoff"} or
                any(len(request.args.getlist(k)) != 1 or not re.fullmatch(r"[a-f0-9]{64}", request.args[k]) for k in request.args)):
            raise CaseError("查看前案意见需要该版底稿和人工签收的摘要。", 400)
        with store.connect() as db:
            db.execute("BEGIN")
            content, decision = store.signed_version(db, case_id, rev)
        basis, signed = source_hashes(content, decision)
        if decision["workspace"] != g.workspace or (basis, signed) != (request.args["basis"], request.args["signoff"]):
            raise CaseError("所引的前案底稿或签收意见与这版记录不符。", 409)
        params = {"wid": g.workspace} if g.workspace != "local" else {}
        if json.loads(content)["graph"].get("payment_request"):
            params.update(quality_report=basis, report_signoff=signed, report_section="report-outcome")
        else:
            params["walktab"] = "report"
        response = redirect(url_for("workpaper", case_id=case_id, rev=rev, **params))
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @business.get("/cases/<case_id>/reports/<int:rev>")
    def report(case_id, rev):
        bundle = store.report(case_id, rev)
        if bundle["report"]["graph"].get("payment_request"):
            with store.connect() as db:
                db.execute("BEGIN")
                signed=payment_signed_report.signature(db,store,bundle)
                if signed:
                    record,digest=signed
                    bundle["payment_signoff"]={"sha256":digest,"decision":record["decision"],"sealed_reviews":bool(record.get("review_log_hash"))}
                if not signed or signed[0].get("review_log_hash"):
                    bundle["finance_rule_citations"]=payment_signed_report.cited_rules(db,bundle,g.workspace)
                version,basis=payment_review_log.source(bundle)
                bundle["review_log"]=payment_review_log.snapshot(db,case_id,version,basis)
                follow=(bundle["report"].get("supplement") or {}).get("expense_followup") or {}
                points=observations(follow.get("target"))
                if points and follow["state"]=="matched":
                    rows=db.execute("SELECT "+payment_review_log.PUBLIC+" FROM payment_review_entries WHERE case_id=? AND rev=? AND report_hash=? AND finding=? AND visual_receipt IS NOT NULL ORDER BY seq DESC LIMIT 3",
                                    (case_id,version,basis,follow["finding"])).fetchall()
                    bundle["receipt_followup_marks"]=payment_review_log.public_entries(db,case_id,rows)
                    latest=db.execute("SELECT "+payment_review_log.PUBLIC+" FROM payment_review_entries WHERE seq IN ("
                        "SELECT max(seq) FROM payment_review_entries WHERE case_id=? AND rev=? AND report_hash=? AND finding=? "
                        "AND CASE WHEN json_valid(visual_receipt) THEN json_type(visual_receipt,'$.return_entry') END='integer' "
                        "GROUP BY json_extract(visual_receipt,'$.return_entry'))",(case_id,version,basis,follow["finding"])).fetchall()
                    selected={p["seq"] for p in points}
                    bundle["receipt_point_marks"]={str(e["visual"]["return_entry"]):e for e in payment_review_log.public_entries(db,case_id,latest)
                                                   if e["visual"]["return_entry"] in selected}
        rows=payment_rows.locations(bundle["report"])
        originals=payment_review_sources.Originals(bundle["report"],rows)
        delivery={f["id"]:originals.expense(f["delivery_scope"]["expense"],f) for f in bundle["report"]["findings"] if f["rule"]=="F13"}
        acceptance={f["id"]:originals.expense(f["fee_acceptance"]["expense"],f) for f in bundle["report"]["findings"] if f["rule"]=="F14"}
        roster={f["id"]:originals.expense(f["roster"]["expense"],f) for f in bundle["report"]["findings"] if f["rule"]=="F17"}
        return jsonify(**bundle,payment_rows=rows,expense_review=originals.expense_review,delivery_sources=delivery,
                       acceptance_sources=acceptance,roster_sources=roster)

    @business.get("/cases/<case_id>/reports/<int:rev>/inspection-report")
    def inspection_report(case_id,rev):
        return payment_inspection_report.response(store,case_id,rev)

    @business.get("/cases/<case_id>/reports/<int:rev>/documents/<doc>/page-citations")
    def attachment_page_citations(case_id, rev, doc):
        args = request.args
        if (set(args) != {"basis", "page"} or any(len(args.getlist(k)) != 1 for k in args)
                or not re.fullmatch(r"d[0-9]{2,8}", doc) or not re.fullmatch(r"[1-9][0-9]{0,7}", args["page"])
                or not re.fullmatch(r"[a-f0-9]{64}", args["basis"])):
            raise CaseError("请选择付款底稿的版本摘要、附件和物理页。", 400)
        return jsonify(payment_page_citations.page_citations(store, case_id, rev, doc, int(args["page"]), args["basis"]))

    @business.get("/cases/<case_id>/reports/<int:rev>/declared-citations")
    def declared_citations(case_id, rev):
        args = request.args
        number = r"(?:[1-9][0-9]?|100)"
        line, expense, row = args.get("expense_line"), args.get("expense"), args.get("payrow")
        if (set(args) - {"basis", "expense_line", "expense", "payrow"} or any(len(args.getlist(k)) != 1 for k in args)
                or not re.fullmatch(r"[a-f0-9]{64}", args.get("basis", ""))
                or line is not None and not re.fullmatch(number, line)
                or row is not None and (line is not None or not re.fullmatch(number, row))
                or expense is not None and (line is None or not re.fullmatch(f"payment/expense/{number}/{number}", expense))):
            raise CaseError("请选择该版底稿的整单、费用或收款分配。", 400)
        return jsonify(payment_attachment_citations.declared_citations(
            store, case_id, rev, args["basis"], line_number=int(line) if line else None, expense=expense, payrow=row))

    @business.get("/cases/<case_id>/reports/<int:rev>/documents/<doc>/transcript")
    def attachment_transcript(case_id,rev,doc):
        args=request.args
        if (not re.fullmatch(r"d[0-9]{2,8}",doc) or set(args)-{"basis","page","format","download"}
                or any(len(args.getlist(k))!=1 for k in args) or not re.fullmatch(r"[a-f0-9]{64}",args.get("basis",""))
                or "page" in args and not re.fullmatch(r"[1-9][0-9]{0,7}",args["page"])
                or args.get("format","json") not in {"json","markdown"} or args.get("download","1")!="1"
                or "page" not in args and "download" not in args):
            raise CaseError("请指定付款底稿摘要、物理页或整份下载。",400)
        page=int(args["page"]) if "page" in args else None
        data=payment_transcript.transcript(store,case_id,rev,doc,args["basis"],page)
        if "download" in args or args.get("format")=="markdown":
            body=payment_transcript.markdown(data).encode()
            suffix=f"-第{page}页" if page else ""
            return send_file(BytesIO(body),mimetype="text/markdown",as_attachment="download" in args,
                             download_name=f'{Path(data["name"]).stem}-R{rev}{suffix}-文字稿.md')
        return jsonify(data)

    @business.get("/cases/<case_id>/reports/<int:rev>/field-history")
    def payment_field_versions(case_id,rev):
        args=request.args
        if (set(args)-{"scope"}!={"fact","basis"} or any(len(args.getlist(k))!=1 for k in args)
                or not payment_field_history.FACT.fullmatch(args["fact"]) or not payment_field_history.DIGEST.fullmatch(args["basis"])):
            raise CaseError("请选择同版付款底稿的字段和摘要。",400)
        return jsonify(payment_field_history.history(store,case_id,rev,args["fact"],args["basis"],args.get("scope")))

    @business.get("/cases/<case_id>/reports/<int:rev>/invoice-number-review")
    def invoice_number_review(case_id,rev):
        if any(len(request.args.getlist(k)) != 1 for k in request.args):
            raise CaseError("每次只能核对一项费用的一版原票。", 400)
        result,_=payment_invoice_review.resolve(store,case_id,rev,request.args.to_dict())
        return jsonify(result)

    def source_finding(case_id,bundle):
        finding=request.args.get("finding","")
        if len(request.args.getlist("finding"))!=1 or not payment_review_sources.FINDING.fullmatch(finding):
            raise CaseError("请选择具体的付款检查。",400)
        source_rev,digest=payment_review_log.source(bundle)
        if source_rev!=bundle["rev"]:
            bundle=store.report(case_id,source_rev)
            if bundle["sha256"]!=digest:
                raise CaseError("转交复核所据底稿的摘要不一致。",409)
        item=next((f for f in bundle["report"]["findings"] if f["id"]==finding),None)
        if not item or not bundle["report"]["graph"].get("payment_request"):
            raise CaseError("该版付款底稿没有这项检查。",404)
        return bundle,item

    @business.route("/cases/<case_id>/reports/<int:rev>/review-log", methods=["GET","POST"])
    def payment_review_entries(case_id,rev):
        receipt=None
        code=200
        if request.method=="POST":
            data=json_body()
            saved,code=payment_review_log.save(store,case_id,rev,data,signer(data),g.actor and g.actor["id"])
            receipt=saved.get("receipt_entry")
        bundle=store.report(case_id,rev)
        if not bundle["report"]["graph"].get("payment_request"):
            raise CaseError("这份底稿没有付款申请。",400)
        before=request.args.get("before") if request.method=="GET" else None
        if before is not None and not re.fullmatch(r"[1-9][0-9]{0,17}",before):
            raise CaseError("无效的记录位置。",400)
        finding=None
        if request.method=="GET" and "finding" in request.args:
            bundle,item=source_finding(case_id,bundle)
            finding=item["id"]
        with store.connect() as db:
            db.execute("BEGIN")
            result=payment_review_log.snapshot(db,case_id,*payment_review_log.source(bundle),before=int(before) if before else None,finding=finding)
            if not before and not finding:
                signed=payment_signed_report.signature(db,store,bundle)
                result["finance_rule_citations"]=(payment_signed_report.cited_rules(db,bundle,g.workspace)
                                                  if not signed or signed[0].get("review_log_hash") else {})
            if receipt is not None:
                result["receipt_entry"]=receipt
            return jsonify(result),code

    @business.get("/cases/<case_id>/reports/<int:rev>/review-sources")
    def review_sources(case_id,rev):
        bundle,item=source_finding(case_id,store.report(case_id,rev))
        if "mail_ref" in request.args:
            if (set(request.args)!={"finding","mail_ref","basis"} or any(len(request.args.getlist(k))!=1 for k in request.args)
                    or not mail_citations.REF.fullmatch(request.args["mail_ref"])):
                raise CaseError("请选择需核对的邮件正文行及版本。",400)
            if request.args["basis"]!=bundle["sha256"] or rev!=bundle["rev"]:
                raise CaseError("邮件引证与所选底稿版本不符。",409)
            reader=mail_citations.Reader(bundle["report"]["graph"],lambda sha:mail_files.read_saved(store.files/case_id,sha))
            sources=[reader.resolve(item,request.args["mail_ref"])]
            mail_citations.check_attachments(store.files/case_id,bundle["report"]["graph"],sources)
        else:
            sources=list(payment_review_sources.Originals(bundle["report"]).choices(item).values())
        return jsonify(rev=bundle["rev"],sha256=bundle["sha256"],finding=item["id"],sources=sources,limit=payment_review_sources.MAX_SELECTED)

    @business.get("/cases/<case_id>/reports/<int:rev>/receipt-marks",defaults={"seq":None})
    @business.get("/cases/<case_id>/reports/<int:rev>/receipt-marks/<int:seq>")
    def receipt_marks(case_id,rev,seq):
        args=request.args
        fields={"basis","finding","expense"}
        if (set(args) not in (fields,fields|{"download"},fields|{"crop"}) or any(args[k]!="1" or seq is None for k in ("download","crop") if k in args)
                or any(len(args.getlist(k))!=1 for k in args) or seq is not None and not 0<seq<10**16):
            raise CaseError("请指定验收检查、费用行和底稿摘要。",400)
        bundle,item=source_finding(case_id,store.report(case_id,rev))
        if bundle["rev"]!=rev or args["basis"]!=bundle["sha256"]:
            raise CaseError("验收选区与所选底稿版本不符。",409)
        base={"rev":rev,"basis":bundle["sha256"],"finding":item["id"],"expense":args["expense"]}
        if seq is None:
            return jsonify(**base,pages=payment_receipt_marks.pages(bundle["report"],item,args["expense"]))
        with store.connect() as db:
            db.execute("BEGIN")
            entry=payment_review_log.saved_mark(db,store.files/case_id,bundle,item,args["expense"],seq,g.workspace)
        if "download" in args or "crop" in args:
            return receipt_crop(case_id,entry["visual"],inline="crop" in args)
        return jsonify(**base,entry=entry)

    def receipt_crop(case_id,mark,*,inline=False):
        path=store.files/case_id/mark["doc"]/f"{mark['page']}.jpg"
        with verified_stream(path,mark["page_sha256"]) as stream:
            image=VisualPage(stream.read(),1)
        result=image.download_region(mark["region"],mark["page"],mark["source_sha256"])
        if result.headers["X-Region-RGB-SHA256"]!=mark["region_rgb_sha256"]:
            result.close()
            raise CaseError("原页像素与财务引用的选区不一致。",409)
        if inline:
            result.headers["Content-Disposition"]="inline"
        return result

    @business.get("/cases/<case_id>/reports/<int:rev>/comparison/<int:prior>")
    def compare_revisions(case_id, rev, prior):
        if not 0 < prior < rev <= 999999999:
            raise CaseError("请选择先后出具的两版底稿。",400)
        return jsonify(compare_reports(case_id, store.report(case_id, prior), store.report(case_id, rev)))

    @business.post("/cases/<case_id>/reports/<int:rev>/replay")
    def replay(case_id, rev):
        if request.args or ((request.is_json or request.content_length) and json_body()):
            raise CaseError("复算使用所选底稿及服务端发布的规则版本。",400)
        version = store.report(case_id,rev)
        paper = version["report"]
        try:
            signature_purposes.verify(paper,lambda doc:(store.files/case_id/doc["id"]/("original"+doc["ext"])).read_bytes())
        except OSError:
            checked = {"state":"unavailable","message":"无法读取签名原因所据的 PDF 原件，请恢复本版所用文件后复算。"}
        except (ValueError,KeyError,TypeError) as error:
            checked = {"state":"mismatch","message":str(error) if isinstance(error,ValueError) else "签名原因与归档资料结构不一致。"}
        else:
            try:
                checked = replay_from_git(paper)
            except RulesUnavailable as error:
                checked = {"state":"unavailable","message":str(error)}
        return jsonify(**checked,format="fish-audit-rule-replay/v1",case_id=case_id,rev=rev,report_sha256=version["sha256"],checked_at=stamp(),
                       rule_version=paper["policy"]["version"])

    @business.get("/cases/<case_id>/reports/<int:rev>/methods/<name>")
    def method_source(case_id, rev, name):
        policy = store.report(case_id, rev)["report"]["policy"]
        checksum = policy.get("code_sha256", {}).get(name)
        if not checksum or not policy.get("archived_methods"):
            raise CaseError("该底稿没有归档此程序源码。", 404)
        source = store.method_source(checksum)
        if digest(source) != checksum:
            raise CaseError("程序源码与底稿摘要不一致。", 409)
        return app.response_class(source, mimetype="text/plain")

    @business.get("/cases/<case_id>/reports/<int:rev>/bundle")
    def export(case_id, rev):
        stream = tempfile.SpooledTemporaryFile(max_size=4 * 1024**2)
        try:
            export_bundle(store, case_id, rev, stream)
            return send_file(stream, as_attachment=True, mimetype="application/zip",
                             download_name=f"fish-audit-{case_id[:10]}-R{rev}.zip")
        except Exception:
            stream.close()
            raise

    @business.get("/cases/<case_id>/documents/<doc>/original")
    def original(case_id, doc):
        match = next((item for item in store.documents(case_id) if item["id"] == doc), None)
        if not match:
            raise CaseError("资料不存在。", 404)
        verify_revision_source(case_id, doc, match["sha256"])
        if "mail_source" in match:
            mail_files.manifest([match],lambda sha:mail_files.read_saved(store.files/case_id,sha))
        return verified_download(store.files / case_id / doc / ("original" + match["ext"]), match["sha256"],
                                 match["name"], "application/octet-stream", attachment=True)

    @business.get("/cases/<case_id>/reports/<int:rev>/documents/<doc>/signed-revisions/<int:edition>")
    def signed_revision(case_id, rev, doc, edition):
        report = store.report(case_id,rev)["report"]
        graph = report["graph"]
        ledger = graph.get(signature_purposes.KEY,{})
        ref = f"signature-purpose/{doc}/r{edition}"
        rows = [r for r in ledger.get("rows",[]) if r["id"]==ref and r["doc"]==doc and r["revision"]==edition]
        source = next((d for d in graph["documents"] if d["id"]==doc and d["ext"]==".pdf"),None)
        if (not source or len(rows)!=1 or ledger.get("format") not in (signature_purposes.REVISION_FORMAT, signature_purposes.REFERENCE_FORMAT)
                or report["policy"].get(signature_purposes.KEY)!=ledger["format"]):
            raise CaseError("该版底稿没有引用这次 PDF 签名的文件修订。",404)
        row, = rows
        with verified_stream(store.files/case_id/doc/"original.pdf",source["sha256"]) as stream:
            raw = stream.read()
        try:
            verified = signature_purposes.sources({**graph,"documents":[source]},lambda _:raw)
        except (ValueError,KeyError,TypeError) as error:
            raise CaseError("签名修订与归档证据不符，无法下载。",409) from error
        attributes = dict(row)
        if ledger["format"] == signature_purposes.REFERENCE_FORMAT:
            attributes.pop("report_reference",None)
        if attributes not in verified:
            raise CaseError("签名修订与所引签名域、证书或原件摘要不符。",409)
        name = Path(source["name"]).stem+f"-修订{edition}.pdf"
        return send_file(BytesIO(raw[:row["ends_at"]]),download_name=name,mimetype="application/pdf",
                         as_attachment=True,etag=row["signed_sha256"])

    @business.get("/cases/<case_id>/documents/<doc>/pages/<int:number>/thumbnail", defaults={"thumbnail": True})
    @business.get("/cases/<case_id>/documents/<doc>/pages/<int:number>")
    def page_image(case_id, doc, number, thumbnail=False):
        with store.connect() as db:
            row = db.execute("SELECT sha256 FROM pages WHERE case_id=? AND doc=? AND number=?", (case_id, doc, number)).fetchone()
        if not row:
            raise CaseError("页图不存在。", 404)
        mark=verify_revision_source(case_id, f"{doc}/p{number}", row["sha256"])
        if mark and ("download" in request.args or "crop" in request.args):
            return receipt_crop(case_id,mark,inline="crop" in request.args)
        path = store.files / case_id / doc / f"{number}.jpg"
        if thumbnail:
            with verified_stream(path, row["sha256"]) as stream:
                try:
                    with Image.open(stream, formats=["JPEG"]) as page:
                        page.draft("RGB", (180, 224))
                        page.thumbnail((180, 224), Image.Resampling.LANCZOS)
                        with BytesIO() as small:
                            page.convert("RGB").save(small, "JPEG", quality=78)
                            return app.response_class(small.getvalue(), mimetype="image/jpeg")
                except OSError as exc:
                    raise CaseError("存证页图无法解码，请核对原件。", 409) from exc
        return verified_download(path, row["sha256"], f"{number}.jpg", "image/jpeg", attachment=False)

    @business.post("/cases/<case_id>/retry")
    def retry(case_id):
        data=json_body(optional=True)
        if data and (set(data)!={"rev","failure"} or type(data["rev"]) is not int or not 0<=data["rev"]<10**9
                     or type(data["failure"]) is not int or not 0<data["failure"]<2**53):
            raise CaseError("请选择本次中断记录及其出具版次。",400)
        store.retry(case_id, g.actor and g.actor["id"], revision=data.get("rev"), failure=data.get("failure"))
        worker.wakeup.set()
        return jsonify(id=case_id), 202

    @business.post("/cases/<case_id>/rerun")
    def rerun(case_id):
        revision = json_body().get("rev")
        if type(revision) != int or revision <= 0:
            raise CaseError("请选择有效底稿版本。", 400)
        store.rerun(case_id, revision, g.actor and g.actor["id"])
        worker.wakeup.set()
        return jsonify(id=case_id), 202

    @business.post("/cases/<case_id>/attest")
    @business.post("/cases/<case_id>/signoff")
    def review(case_id):
        data = json_body()
        revision = data.get("rev")
        if type(revision) is not int or revision < 1:
            raise CaseError("请选择有效底稿版本。", 400)
        reviewer = signer(data)
        note = text_field(data.get("note"), "核验意见", 2000)
        facts = None
        if request.path.endswith("/attest"):
            choices = ("confirm", "dispute")
            facts = data.get("facts")
            if not isinstance(facts, list) or not 1 <= len(facts) <= 140 or any(type(ref) is not str for ref in facts):
                raise CaseError("请选择本页要核对的证据。", 400)
        else:
            choices = ("approve", "return", "escalate")
        decision = data.get("decision")
        if decision not in choices:
            raise CaseError("无效的核验决定。", 400)
        store.review(case_id, revision, reviewer, note, decision, facts, g.actor and g.actor["id"],
                     visibility=data.get("reference_visibility"), target=data.get("return_target"))
        worker.wakeup.set()
        return jsonify(id=case_id), 202 if facts is not None else 200

    @business.get("/cases/<case_id>/reports/<int:rev>/return-items",defaults={"peer":False})
    @business.get("/cases/<case_id>/reports/<int:rev>/peer-return-items",defaults={"peer":True})
    def payment_return_items(case_id,rev,peer):
        if (g.role not in FINANCE or set(request.args)!={"basis"} or len(request.args.getlist("basis"))!=1):
            raise CaseError("请从财务审核窗口选择本版付款底稿。",403 if g.role not in FINANCE else 400)
        if peer:
            with store.connect() as db:
                db.execute("BEGIN")
                raw,first=store.signed_version(db,case_id,rev)
            if first["decision"]!="escalate":
                raise CaseError("请选择已转交复核的付款底稿。",409)
            basis,report=digest(raw),json.loads(raw)
        else:
            bundle=store.report(case_id,rev)
            basis,report=bundle["sha256"],bundle["report"]
        if basis!=request.args["basis"]:
            raise CaseError("补件事项与所选底稿版本不符。",409)
        return jsonify(rev=rev,basis=basis,items=peer_payment_returns.options(report,include_difference=not peer))

    @business.post("/cases/<case_id>/peer-review")
    def peer_review(case_id):
        data = json_body()
        rev, report_hash, signoff_hash = (data.get(k) for k in ("rev","report_hash","signoff_hash"))
        if type(rev) is not int or not 1 <= rev <= 999_999_999 or not all(isinstance(v,str) and re.fullmatch(r"[a-f0-9]{64}",v) for v in (report_hash,signoff_hash)):
            raise CaseError("请选择已提交复核的原版底稿。", 400)
        note = text_field(data.get("note"), "复核意见", 2000)
        revision = store.resolve_referral(case_id, rev, report_hash, signoff_hash, signer(data), note,
                                          data.get("decision"), data.get("findings"), g.actor and g.actor["id"],
                                          return_findings=data.get("return_findings"))
        return jsonify(id=case_id, rev=revision)

    @business.post("/cases/<case_id>/amend")
    def amend(case_id):
        data = json_body()
        doc, page, revision = data.get("doc"), data.get("page"), data.get("rev")
        if not isinstance(doc, str) or type(page) is not int or type(revision) is not int:
            raise CaseError("请选择文件、页码和底稿版本。", 400)
        field, region, target = data.get("field"), data.get("region"), data.get("target")
        if not isinstance(field, str) or field not in FIELDS or region not in ("top", "middle", "bottom"):
            raise CaseError("字段类型或页内位置无效。", 400)
        if target is not None and not isinstance(target, str):
            raise CaseError("无效的证据编号。", 400)
        quote = text_field(data.get("quote"), "原文引文", 1500)
        value = text_field(data.get("value"), "原文取值", 500)
        if compact(value) not in compact(quote):
            raise CaseError("取值须完整出现在所引原文中。")
        reviewer = signer(data)
        note = text_field(data.get("note"), "核验意见", 2000)
        inventory=payment_invoice_review.require_amendment(store,case_id,revision,data) if "invoice_review" in data else None
        fact_id = store.amend(case_id, revision, reviewer, note, target, doc, page, field, value, quote, region,
                              g.actor and g.actor["id"],invoice_sources=inventory)
        worker.wakeup.set()
        return jsonify(id=case_id, fact=fact_id), 202

    app.register_blueprint(business, url_prefix="/api", name="local_cases")
    if app.config["AUDIT_MODE"] == "local":
        app.register_blueprint(business, url_prefix="/api/employee", name="employee_cases")
    app.register_blueprint(business, url_prefix="/api/w/<wid>", name="team_cases")
    return app


if __name__ == "__main__":
    os.umask(0o077)
    store = Store(DATA)
    worker = Worker(store)
    port = int(os.getenv("PORT", "8000"))
    print(f"Fish Audit http://127.0.0.1:{port}", flush=True)
    app = create_app(store, worker)
    host = os.getenv("AUDIT_BIND", "127.0.0.1")
    origin = urlsplit(app.config["AUDIT_ORIGIN"])
    loopback = ("127.0.0.1","localhost","::1")
    if host not in loopback and (app.config["AUDIT_MODE"] != "saas" or origin.scheme != "https" or origin.hostname in loopback):
        raise SystemExit("对外监听需要 SaaS 模式与企业 HTTPS 来源。")
    worker.start()
    serve(app, host=host, port=port, threads=8,
          max_request_body_size=MAX_CASE_BYTES + 256*1024, channel_timeout=120)
