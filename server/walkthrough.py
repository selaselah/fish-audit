"""Personal product walkthrough notes, separate from signed audit workpapers."""

import json
import re

import payment_amendments
import payment_execution
import payment_field_history
import payment_transcript
import payment_review_log
import payment_invoice_review
import payment_review_sources
import payment_signed_report
import payment_supplement_review
import payment_rows
import signature_purposes
import signer_clock
import signer_timing
from advance_guarantee import rectangles
from config import CaseError, PROFILES
from payment_quality import FORMAT as QUALITY_FORMAT, OPEN_FORMAT
from storage import encode, stamp


SCREENS = {"home", "desk", "apply", "case", "rules", "library", "team", "account", "contracts", "contract", "reimbursements"}
HOME_PARAMS = {"scene", "slip", "copy", "edition", "batch", "record", "pdf", "carrier", "term", "agreement"}
CASE_PARAMS = {"view", "stage", "instrument", "receipt", "ticket", "call", "agreement", "acceptance", "finding", "fact", "prior", "entry", "filing", "part", "preview"}
PREVIEW_REF = re.compile(r"(d[0-9]{2,8})/p([1-9][0-9]{0,7})(?:/([ft][1-9][0-9]{0,7}|h[a-f0-9]{12}))?")
EXPENSE_ID = payment_review_sources.EXPENSE
EXPENSE_RULE = re.compile(r"(?:F0[89]|F1[2347])-[1-9][0-9]{0,7}")
CHECK_PIN = re.compile(r"qc-([A-Z][0-9]{2}-(?:[1-9][0-9]{0,7}|invalid))")
READING_LOCATION = r"reading-d[0-9]{2,8}-p[1-9][0-9]{0,7}-l[1-9][0-9]{0,7}"
PURPOSE_PIN = re.compile(r"signature-purpose-(H0[1245]-[1-9][0-9]{0,7})-(d[0-9]{2,8})(?:-r([1-9][0-9]{0,7}))?")
FORM_PIN = re.compile(r"form-(H0[1245]-[1-9][0-9]{0,7})-(d[0-9]{2,8})-p([1-9][0-9]{0,7})-l([1-9][0-9]{0,7})")
ACCEPTANCE_LINE_PIN = re.compile(r"(?:number|serial)-(H0[245]-[1-9][0-9]{0,7})-(d[0-9]{2,8})-p([1-9][0-9]{0,7})-l([1-9][0-9]{0,7})")
SUBSTITUTION_ORDER_PIN = re.compile(r"serial-(H0[245]-[1-9][0-9]{0,7})-order")
FILING_OBJECTION_PIN = re.compile(r"serial-(H0[245]-[1-9][0-9]{0,7})-dispute-(d[0-9]{2,8})-p1-([a-zA-Z0-9_][a-zA-Z0-9_-]{0,39})")
QUALITY_PIN = re.compile(r"quality-(H0[45]-[1-9][0-9]{0,7})(?:-(clause|acceptance_criteria|inspection_basis|measured_result|"
                         r"acceptance_scope|acceptance_result|accepted_on|payment_designation|transfer_status|paid_on|terms|order|"+READING_LOCATION+r"))?")
LIMIT_PIN = re.compile(r"limits-(H02-[1-9][0-9]{0,7})(?:-(acceptance_criteria|inspection_basis|measured_result|acceptance_result|"+READING_LOCATION+r"))?")
RETEST_PIN = re.compile(r"retest-(H05-[1-9][0-9]{0,7})(?:-(clause|citation|payment_designation|transfer_status|paid_on|terms|order|schedule|"
                        r"(?:original|final)_(?:acceptance_number|accepted_on|acceptance_result|acceptance_scope|defect_number)|"
                        r"(?:repair|final)_(?:original_acceptance|repair_number)|repair_(?:repaired_on|defect_number)|final_defect_closure))?")
USE_PIN = re.compile(r"(?:inspection-use|payment-approval|payment-clock|contract-approver)-(H05-[1-9][0-9]{0,7})(?:-(d[0-9]{2,8})-p([1-9][0-9]{0,7})-l([1-9][0-9]{0,7}))?")
CHANGE_PIN = re.compile(r"approver-change-(H0[45]-[1-9][0-9]{0,7})(?:-(approval-change|contract-approver|payment-approval|payment-clock|inspection-use)-(d[0-9]{2,8})-p([1-9][0-9]{0,7})-l([1-9][0-9]{0,7}))?")
PARTY_PIN = re.compile(r"party-reading-(d[0-9]{2,8})-p1-(f[1-9][0-9]{0,7})")
COUNT_PIN = re.compile(r"installment-count-(H0[3456]-[1-9][0-9]{0,7})")
COMPARISON_DATE_PIN = re.compile(r"revision-((?:old|new)-H0[245]-[1-9][0-9]{0,7})-(earlier|later)-date-(condition|decision|event|check)")
PAYMENT_PROOF_PIN = re.compile(r"(stage-)?proof-(H05-[1-9][0-9]{0,7})-(d[0-9]{2,8})-p([1-9][0-9]{0,7})-l([1-9][0-9]{0,7})")
SIGNER_PIN = re.compile(r"timing-(H05-[1-9][0-9]{0,7})-(signer-date|joint-clock)-(d[0-9]{2,8})-p([1-9][0-9]{0,7})-l([1-9][0-9]{0,7})")
MANDATE_DATE_PIN = re.compile(r"mandate-date-(H0[45]-[1-9][0-9]{0,7})-(buyer|seller)-(signed_on|granted_on)-(d[0-9]{2,8})-p([1-9][0-9]{0,7})-l([1-9][0-9]{0,7})")
AMENDMENT_SEAL_PIN = re.compile(r"amendment-seal-(H0[45]-[1-9][0-9]{0,7})-(buyer|seller)")


def check_context(value):
    if not isinstance(value, dict) or not isinstance(value.get("screen"), str) or value["screen"] not in SCREENS:
        raise CaseError("走查页面无效。", 400)
    screen = value["screen"]
    patterns = {"anchor": r"[a-zA-Z][a-zA-Z0-9_-]{0,95}", "dialog": r"[a-z][a-z0-9-]{0,40}"}
    if screen == "home":
        patterns["section"] = r"main|sample|payments|workflow|start"
    if screen == "reimbursements":
        patterns.update(portal=r"mine|review",claim_id=r"[a-f0-9]{32}",form=r"new|edit",
                        version=r"[1-9][0-9]{0,6}",row=r"[1-9][0-9]?|100",source=r"[a-f0-9]{32}/d[0-9]{2}",
                        sheet=r"[1-9][0-9]{0,3}",cell=r"[A-Z]{1,3}[1-9][0-9]{0,6}",
                        part=r"[1-9][0-9]{0,2}(?:\.[1-9][0-9]{0,2}){0,2}",body_line=r"[1-9][0-9]{0,4}",
                        page=r"[1-9][0-9]{0,6}",page_sha256=r"[a-f0-9]{64}",region=r"[0-9]{1,5}(?:,[0-9]{1,5}){3}",
                        office_kind=r"word|slides",slide_visibility=r"shown|hidden|unknown",
                        stage=r"submitted|returned|approved|paid")
        if value.get("portal") not in ("mine","review"):
            raise CaseError("请选择意见所指的报销入口。",400)
        if not value.get("claim_id") and {"version","row","source"}.intersection(value):
            raise CaseError("请选择费用行所在的报销单。",400)
        if {"cell","sheet"}.intersection(value) and not {"claim_id","version","row","source","cell","sheet"}<=value.keys():
            raise CaseError("请选择工作簿所在的报销版本、费用行和单元格。",400)
        if {"part","body_line"}.intersection(value) and not {"claim_id","version","row","source","part"}<=value.keys():
            raise CaseError("请选择邮件或压缩包所在的提交版本和费用行。",400)
        if {"page","page_sha256","region","office_kind","slide_visibility"}.intersection(value) and not {"claim_id","version","row","source","page","page_sha256"}<=value.keys():
            raise CaseError("请选择费用行所在的提交版本、原页与页图摘要。",400)
    if screen in {"desk", "apply"}:
        patterns["intake"] = r"contract|purchase|travel|payment"
    if screen in {"desk","apply","case"}:
        patterns["my_payments"] = r"1"
    if screen == "desk":
        patterns["object"] = r"legacy|payment"
        patterns["queue"] = r"processing|pending_review|returned|approved"
        patterns.update(sort=r"title|status|verdict|updated|created",dir=r"asc|desc",time=r"updated|created",
                        verdict=r"reject|review|pass|pending",profile="|".join(map(re.escape,PROFILES)),
                        title=r"[^\x00-\x1f\x7f]{1,100}",q=r"[^\x00-\x1f\x7f]{1,100}",ledger_page=r"[1-9][0-9]{0,6}")
        for key in ("from","to"):
            patterns[key]=r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
        if value.get("dialog")=="case-preview":
            patterns["case_id"]=r"[a-f0-9]{32}"
    if screen == "contract":
        patterns["contract_id"] = r"[a-f0-9]{32}"
        if "contract_id" not in value:
            raise CaseError("请选择走查所指的合同。",400)
    if screen == "case":
        patterns.update(payment_invoice_review.LINK_FIELDS)
        patterns.update(payment_transcript.LINK_FIELDS)
        patterns.update(case_id=r"[a-f0-9]{32}", tab=r"report|evidence|graph|activity|reviewlog", doc=r"d[0-9]{2,8}", payrow=payment_rows.ROW_KEY,
                        expense=EXPENSE_ID, expense_rule=EXPENSE_RULE,quality_tab=r"attention|rules|guidance",quality_fee=EXPENSE_ID,
                        recheck_basis=r"[a-f0-9]{64}",recheck_finding=payment_review_sources.FINDING,
                        recheck_return=payment_review_sources.FINDING,recheck_origin=payment_review_sources.EXPENSE,recheck_source=payment_supplement_review.SOURCE,
                        run=r"[1-9][0-9]{0,8}",run_event=r"[1-9][0-9]{0,15}",run_fee=EXPENSE_ID,
                        receipt_mark=r"[1-9][0-9]{0,15}",receipt_finding=r"F14-[1-9][0-9]{0,7}",receipt_fee=EXPENSE_ID,receipt_basis=r"[a-f0-9]{64}",
                        quality_report=r"[a-f0-9]{64}",report_section=r"report-(?:outcome|fees|rules|originals)",
                        report_signoff=r"[a-f0-9]{64}",report_check=payment_review_sources.FINDING,
                        field_history=payment_field_history.FACT,history_basis=payment_field_history.DIGEST,history_scope=payment_field_history.SCOPE,
                        raw_ref=r"(?:expense-item|delivery-scope|fee-acceptance|payment-roster|inspection-use|payment-approval|payment-clock|contract-approver|approval-change|installment-count|measurement-note|contract-signing-form|measurement-number|inspection-line|inspection-report-line|execution|signer-date|joint-clock)/d[0-9]{2,8}/p[1-9][0-9]{0,7}/l[1-9][0-9]{0,7}")
        if "case_id" not in value:
            raise CaseError("走查底稿编号缺失。", 400)
    result = {"screen": screen}
    for key, item in value.items():
        if key == "screen":
            continue
        if (key == "target" or (screen == "home" and key == "example")) and isinstance(item, str) and 0 < len(item) <= 96 and item.isprintable():
            result[key] = item
        elif key in patterns and isinstance(item, str) and re.fullmatch(patterns[key], item):
            result[key] = item
        elif screen == "case" and key in {"rev", "page", "line"} and type(item) is int and 1 <= item <= 99999999:
            result[key] = item
        elif screen == "case" and key == "page_point":
            if (not isinstance(item, dict) or set(item) != {"x", "y", "page_sha256"}
                    or any(type(item[k]) is not int or not 0 <= item[k] <= 10000 for k in ("x", "y"))
                    or not isinstance(item["page_sha256"], str) or not re.fullmatch(r"[0-9a-f]{64}", item["page_sha256"])):
                raise CaseError("原图标记需要有效的位置及页图摘要。", 400)
            result[key] = item
        elif key == "params" and screen in {"case", "home"} and isinstance(item, dict):
            allowed = CASE_PARAMS if screen == "case" else HOME_PARAMS
            if any(k not in allowed or not isinstance(v, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_/-]{0,79}", v) for k, v in item.items()):
                raise CaseError("走查定位参数无效。", 400)
            result[key] = item
        else:
            raise CaseError("走查位置无效。", 400)
    if screen=="case" and (("doc" in result) != ("page" in result) or ("line" in result and "page" not in result)):
        raise CaseError("走查原页位置不完整。", 400)
    params = result.get("params", {})
    if "preview" in params:
        ref=PREVIEW_REF.fullmatch(params["preview"])
        if (not ref or set(params)!={"preview"} or not result.get("rev") or not result.get("tab") or ref[3] and result["tab"] not in {"report","evidence"}
                or {"dialog","page_point","raw_ref"}.intersection(result)
                or (result.get("doc"),result.get("page"))!=(ref[1],int(ref[2])) or "line" in result and not ref[3]):
            raise CaseError("请选择本版附件预览中的原页或字段。",400)
    if {"run","run_event","run_fee"}.intersection(result):
        if (not {"case_id","run","run_event"}<=result.keys() or
                set(result)-{"screen","case_id","run","run_event","payrow","run_fee","target"} or
                "payrow" in result and not re.fullmatch(r"(?:[1-9][0-9]?|100)",result["payrow"]) or
                "run_fee" in result and result["run_fee"].split("/")[2]!=result.get("payrow")):
            raise CaseError("请选择这次付款质检的执行记录与对应费用。",400)
    if "payrow" in result and not result.get("rev") and "run" not in result:
        raise CaseError("请选择付款行所在的底稿版本。",400)
    if payment_invoice_review.LINK_FIELDS.keys() & result.keys():
        if set(result)-{"target"}!={"screen","case_id","rev",*payment_invoice_review.LINK_FIELDS}:
            raise CaseError("请选择同版费用检查的票号原行。",400)
    transcript_link=bool(payment_transcript.LINK_FIELDS.keys() & result.keys())
    if transcript_link:
        if (not result.get("rev") or not payment_transcript.valid_link(result)
                or set(result)-{"screen","case_id","rev","target",*payment_transcript.LINK_FIELDS,*payment_transcript.RETURN_FIELDS}):
            raise CaseError("请选择同一版付款附件的文字稿位置。",400)
    if {"receipt_mark","receipt_finding","receipt_fee","receipt_basis"}.intersection(result):
        fields={"screen","case_id","rev","payrow","receipt_mark","receipt_finding","receipt_fee","receipt_basis"}
        if not fields.issubset(result) or set(result)-fields-{"target"} or result["receipt_fee"].split("/")[2]!=result["payrow"]:
            raise CaseError("请选择同版付款费用的验收选区。",400)
    if {"field_history","history_basis","history_scope"}.intersection(result):
        required={"screen","case_id","rev","field_history","history_basis"}
        if not required.issubset(result) or set(result)-required-{"target","history_scope"}:
            raise CaseError("请选择同一版底稿及其字段更正记录。",400)
    if payment_supplement_review.LOCATION_FIELDS.intersection(result):
        location={k:v for k,v in result.items() if k not in {"screen","case_id","target"}}
        if not payment_supplement_review.valid_link(location):
            raise CaseError("请选择同一版补件复核的检查和分配。",400)
    elif {"quality_tab","quality_fee","quality_report","report_section","report_signoff","report_check"}.intersection(result) and not transcript_link:
        report="quality_report" in result
        fields={"quality_report","report_section","report_signoff","report_check"} if report else {"quality_tab","quality_fee","payrow"}
        if (not result.get("rev") or set(result)-fields-{"screen","case_id","rev","target"} or
                (not report and "quality_tab" not in result) or
                ("quality_fee" in result and result["quality_fee"].split("/")[2]!=result.get("payrow")) or
                ("report_check" in result and ("report_signoff" not in result or result.get("report_section")!="report-rules"))):
            raise CaseError("请选择一版付款的质检范围或报告章节。",400)
    if result.get("raw_ref","").startswith(("expense-item/","delivery-scope/","fee-acceptance/","payment-roster/")) or "expense" in result or "expense_rule" in result:
        fee = result.get("expense","").split("/")
        if (len(fee)!=4 or fee[2]!=result.get("payrow") or not result.get("raw_ref","").startswith(("expense-item/","delivery-scope/","fee-acceptance/","payment-roster/"))
                or result.get("raw_ref","").startswith("delivery-scope/")!=result.get("expense_rule","").startswith("F13-")
                or result.get("raw_ref","").startswith("payment-roster/")!=result.get("expense_rule","").startswith("F17-")
                or result.get("raw_ref","").startswith("fee-acceptance/")!=result.get("expense_rule","").startswith("F14-")
                or result.get("dialog")!="page-dialog" or params or "anchor" in result):
            raise CaseError("请选择该版付款行中具体费用所引的发票原行。",400)
    anchor = result.get("anchor", "")
    if anchor.startswith("qc-") and (not CHECK_PIN.fullmatch(anchor) or screen!="case" or not result.get("rev") or
            result.get("tab")!="report" or params or {"payrow","doc","dialog","raw_ref"}.intersection(result)):
        raise CaseError("请选择本版付款质检清单中的一项检查。",400)
    if anchor.startswith("amendment-seal-"):
        pin=AMENDMENT_SEAL_PIN.fullmatch(anchor)
        if (not pin or screen!="case" or not result.get("rev") or result.get("tab")!="report" or
                {"doc","dialog"}.intersection(result) or params!={"view":"payment-checks","stage":pin[1]}):
            raise CaseError("签章补件意见与所选底稿、期款或签署方不符。",400)
    if anchor.startswith("signature-purpose-"):
        pin=PURPOSE_PIN.fullmatch(anchor)
        if not pin or screen!="case" or not result.get("rev") or result.get("tab")!="report" or {"doc","dialog"}.intersection(result):
            raise CaseError("请选择本版合同或验收 PDF 的签名原因。",400)
        expected={"view":{"H01":"contract-checks","H02":"acceptance-checks"}.get(pin[1][:3],"payment-checks")}
        if expected["view"]=="payment-checks":
            expected["stage"]=pin[1]
        if params!=expected:
            raise CaseError("签名原因与所选检查项不符。",400)
    if anchor.startswith("mandate-date-"):
        pin=MANDATE_DATE_PIN.fullmatch(anchor)
        if (not pin or screen!="case" or not result.get("rev") or result.get("tab","report")!="report"
                or {"doc","dialog"}.intersection(result) or params!={"view":"payment-checks","stage":pin[1]}):
            raise CaseError("请选择这版期款检查中的代理签约或委托书出具日期。",400)
    if anchor.startswith("revision-") and "-date-" in anchor:
        if (not COMPARISON_DATE_PIN.fullmatch(anchor) or screen!="case" or not result.get("rev")
                or result.get("tab","report")!="report" or {"doc","dialog"}.intersection(result)
                or params.get("view")!="revision-comparison" or not params.get("entry")):
            raise CaseError("请选择两版履约对照中对应一侧的日期依据。",400)
    if params.get("view")=="contract-signing-form" and (not result.get("rev") or set(params)!={"view"}):
        raise CaseError("请选择一版合同签署底稿。",400)
    if anchor.startswith(("form-H","number-H","serial-H")):
        pin = FORM_PIN.fullmatch(anchor) or ACCEPTANCE_LINE_PIN.fullmatch(anchor) or SUBSTITUTION_ORDER_PIN.fullmatch(anchor) or FILING_OBJECTION_PIN.fullmatch(anchor)
        view = pin and {"H01":"contract-signing-form","H02":"acceptance-checks"}.get(pin[1][:3])
        if (not pin or screen!="case" or not result.get("rev") or result.get("tab","report")!="report"
                or {"doc","dialog"}.intersection(result) or params != (
                    {"view":view} if view else {"view":"payment-checks","stage":pin[1]})):
            raise CaseError("请选择该版底稿当前检查项的依据。",400)
    if anchor.startswith("limits-H"):
        pin = LIMIT_PIN.fullmatch(anchor)
        if not pin or screen!="case" or not result.get("rev") or params!={"view":"acceptance-limits"}:
            raise CaseError("请选择该版底稿中相应的验收限值。",400)
    if "page_point" in result and (not result.get("rev") or not result.get("doc") or result.get("dialog") != "page-dialog"
                                   or params or {"line", "raw_ref", "anchor"}.intersection(result)):
        raise CaseError("请在选定版本的资料原页上标记位置。", 400)
    if anchor.startswith("party-reading-"):
        pin = PARTY_PIN.fullmatch(anchor)
        if (not pin or screen!="case" or not result.get("rev") or result.get("dialog")!="page-dialog"
                or (result.get("doc"),result.get("page"))!=(pin[1],1) or not result.get("line")
                or params!={"fact":f"{pin[1]}/p1/{pin[2]}"}):
            raise CaseError("请选择该版原页中的主体核字位置。",400)
    if raw := result.get("raw_ref"):
        if (not result.get("rev") or raw.partition("/")[2] != f"{result.get('doc')}/p{result.get('page')}/l{result.get('line')}" or params
                or raw.startswith(("contract-signing-form/","measurement-number/","inspection-line/","inspection-report-line/","execution/","signer-date/","joint-clock/")) and result.get("dialog")!="page-dialog"):
            raise CaseError("请选择该版底稿所引的原件页和行。",400)
    if anchor.startswith(("proof-H","stage-proof-H")):
        pin = PAYMENT_PROOF_PIN.fullmatch(anchor)
        if (not pin or screen!="case" or not result.get("rev") or result.get("doc") or
                params!=({"view":"payment-checks","stage":pin[2]} if pin[1] else {"view":"payment-proof","receipt":pin[2]})):
            raise CaseError("请选择该版付款检查所引的扣款凭证。",400)
    if anchor.startswith("timing-H"):
        pin = SIGNER_PIN.fullmatch(anchor)
        if not pin or screen!="case" or not result.get("rev") or result.get("doc") or params!={"view":"signer-timing","receipt":pin[1]}:
            raise CaseError("请选择这版底稿中与该期付款对应的签认时序。",400)
    if screen=="case" and params.get("view") in ("payment-proof","signer-timing") and (not result.get("rev") or set(params)-{"view","receipt"} or
            "receipt" in params and not re.fullmatch(r"H05-[1-9][0-9]{0,7}",params["receipt"])):
        raise CaseError("请选择该版底稿所列的付款检查项。",400)
    if screen == "case" and anchor.startswith(("quality-H","retest-H","inspection-use-","payment-approval-","payment-clock-","contract-approver-","approver-change-","installment-count-")):
        pin = QUALITY_PIN.fullmatch(anchor) or RETEST_PIN.fullmatch(anchor) or USE_PIN.fullmatch(anchor) or CHANGE_PIN.fullmatch(anchor) or COUNT_PIN.fullmatch(anchor)
        if not pin or not result.get("rev") or params != {"view":"payment-checks", "stage":pin[1]}:
            raise CaseError("请选择底稿版本及相应验收款检查项。", 400)
    if screen == "case" and (params.get("view") == "board-decision" or {"filing","part"}.intersection(params)):
        if (params.get("view") != "board-decision" or not result.get("rev") or set(params)-{"view","filing","part"}
                or "filing" in params and not re.fullmatch(r"(?:d[0-9]{2,8}|unit/d[0-9]{2,8}/p[1-9][0-9]{0,7})",params["filing"])
                or params.get("part","decision") not in ("decision","signing","payments")):
            raise CaseError("请选择底稿所据的董事会审批原件与位置。",400)
    if screen == "case" and (params.get("view") == "revision-comparison" or {"prior","entry"}.intersection(params)):
        if (params.get("view") != "revision-comparison" or not re.fullmatch(r"[1-9][0-9]{0,7}", params.get("prior",""))
                or int(params["prior"]) >= result.get("rev",0) or set(params)-{"view","prior","entry"}
                or "entry" in params and not re.fullmatch(r"(?:old|new)-H0[1-7]-[1-9][0-9]{0,7}",params["entry"])):
            raise CaseError("请记录同一底稿中可定位的两版履约发现。",400)
    return result


def bound_source_line(paper,row,rect_key,node_type,edge_type):
    graph = paper["graph"]
    doc,page,line,ref = row["doc"],row["page"],row["line"],row["id"]
    page_id = f"{doc}/p{page}"
    call = next((p for p in paper.get("calls",{}).get("pages",()) if (p["doc"],p["page"])==(doc,page)),{})
    nodes = {n["id"]:n for n in graph["nodes"] if n["id"] in (ref,page_id)}
    facts = {f["id"]:f for f in graph["facts"] if f["id"] in row["facts"]}
    if rect_key:
        boxes = call.get(rect_key,{}).get(str(line))
    else:
        boxes = next(((f.get("source_line") or {}).get("rects") for f in facts.values() if f.get("source_line")),None)
    source = nodes.get(ref,{})
    if (not rectangles(boxes) or not call.get("page_sha256") or call["page_sha256"]!=nodes.get(page_id,{}).get("sha256") or
            (source.get("type"),source.get("doc"),source.get("page"),source.get("line"),source.get("label")) !=
            (node_type,doc,page,line,row["quote"]) or
            {"from":page_id,"to":ref,"type":edge_type,"evidence":[page_id,*row["facts"]]} not in graph["edges"]):
        return False
    for fact_id in row["facts"]:
        fact = facts.get(fact_id,{})
        if (fact.get("doc"),fact.get("page"),fact.get("page_sha256"))!=(doc,page,call["page_sha256"]):
            return False
        loc = fact.get("source_line")
        if loc and (loc.get("number"),loc.get("text"),loc.get("rects"))!=(line,row["quote"],boxes):
            return False
    return True


def cited_payment_line(paper, doc, page, line, finding_id):
    graph = paper["graph"]
    ledger = graph.get(payment_execution.KEY,{})
    marker = paper["policy"].get("payment_execution")
    if marker not in (payment_execution.FIRST_FORMAT,payment_execution.FORMAT) or marker!=ledger.get("format"):
        return False
    ref = f"execution/{doc}/p{page}/l{line}"
    row = next((r for r in ledger["rows"] if r["id"]==ref and (r["doc"],r["page"],r["line"])==(doc,page,line)),None)
    if not row or not bound_source_line(paper,row,"payment_execution_rects","payment_execution_line","payment_execution_source"):
        return False
    for finding in paper["findings"]:
        if (finding_id and finding["id"]!=finding_id) or row["unit"] not in finding["scope"] or ref not in finding["evidence"]:
            continue
        basis = finding.get("execution_basis") or {}
        installment = finding["rule"]=="H05" and basis.get("unit")==row["unit"] and ref in basis.get("rows",())
        transfer = not finding_id and finding["rule"] in ("B04","B05") and payment_execution.entry(graph,row["unit"])
        if installment or transfer:
            if {"from":ref,"to":"finding/"+finding["id"],"type":"supports_result","evidence":[ref]} in graph["edges"]:
                return True
    return False


def cited_timing_line(paper, ref, finding_id):
    graph = paper["graph"]
    ledger = graph.get("acceptance_authority_sources",{})
    marker = paper["policy"].get("acceptance_authority")
    if marker not in signer_timing.FORMATS or marker!=ledger.get("format"):
        return False
    clock = ref.startswith("joint-clock/")
    row = next((r for r in ledger.get("clock_rows" if clock else "dates",()) if r["id"]==ref),None)
    if not row or ref.partition("/")[2]!=f"{row['doc']}/p{row['page']}/l{row['line']}":
        return False
    rect_key = "signer_timing_rects" if marker in signer_clock.FORMATS else None
    if not bound_source_line(paper,row,rect_key,"acceptance_clock_line" if clock else "acceptance_signer_date",
                             "acceptance_clock_source" if clock else "signer_date_source"):
        return False
    for finding in paper["findings"]:
        timing = finding.get("signer_timing")
        if not timing or timing["format"]!=marker or finding["rule"]!="H05" or (finding_id and finding["id"]!=finding_id):
            continue
        cited = timing.get("clock",{}).get("rows",()) if clock else timing["rows"]
        unit = timing["bank"] if clock and row["kind"] in ("debit","other") else timing["receipt"]
        if row["unit"]==unit and unit in finding["scope"] and ref in cited and ref in finding["evidence"] and {
                "from":ref,"to":"finding/"+finding["id"],"type":"supports_result","evidence":[ref]} in graph["edges"]:
            return True
    return False


def cited_mandate_date(paper, pin):
    from delegation import PRINTED_SIGNER, complete_id
    from performance import Material, printed_day

    finding_id,side,field,doc,page,line=pin.groups()
    graph=paper["graph"]
    if (paper["policy"].get("delegation_checks")!="written-contract-mandate-v5" or
            graph.get("delegation_coverage",{}).get("format")!=paper["policy"]["delegation_checks"]):
        return False
    payment=next((f for f in paper["findings"] if f["id"]==finding_id and f["rule"]==finding_id[:3]),None)
    signing=next((f for f in paper["findings"] if f["rule"]=="H01"),None)
    if not payment or not payment.get("stage") or not signing or "ok" in (signing["status"],payment["status"]):
        return False
    nodes={n["id"]:n for n in graph["nodes"]}
    if any(nodes.get("finding/"+f["id"],{}).get(k)!=f[k] for f in (payment,signing) for k in ("status","detail")):
        return False
    expert=paper.get("calls",{}).get("expert") or {}
    procedures=expert.get("input",{}).get("procedures",[])
    def issued(f):
        return next((p for p in procedures if all(p.get(k)==f.get(k) for k in ("rule","status","stage","evidence"))),{})
    def cited(f,ref):
        return ref in f["evidence"] and {"from":ref,"to":"finding/"+f["id"],"type":"supports_result","evidence":[ref]} in graph["edges"]
    entries=[e for e in signing.get("delegations",[]) if e["side"]==side]
    if (len(entries)!=1 or not expert.get("response_id") or entries[0] not in issued(signing).get("delegations",[]) or
            not issued(payment) or not cited(payment,payment["stage"].get("clause_ref"))):
        return False
    entry,=entries
    order=entry.get("issuance_order") or {}
    contracts=set(graph["documents_by_kind"].get("contract",[])).intersection(signing["scope"])
    grants=entry["units"]
    if (len(contracts)!=1 or len(grants)!=1 or grants[0] not in graph["documents_by_kind"].get("power_of_attorney",[]) or
            order.get("state") not in ("same_day","before") or entry.get("agent_kind")!="named" or entry["status"] not in ("risk","missing")):
        return False
    contract=Material(graph,contracts.pop())
    grant=Material(graph,grants[0])
    if grant.unit not in signing["scope"] or not grant.mandate_pages or any(not p["native"] or not p.get("text_only") for p in grant.mandate_pages):
        return False
    other="seller" if side=="buyer" else "buyer"
    pairs=[("contract_id","contract_id"),("subject","subject"),(side,"grant_principal"),(other,"grant_counterparty")]
    reference=side+"_grant_ref"
    if contract.fields[reference]:
        pairs.append((reference,"grant_number"))
    signer=PRINTED_SIGNER.fullmatch(contract.body(entry["signature_field"]))
    if (not signer or not signer[1]==entry.get("agent")==grant.body("grant_agent") or
            not complete_id(contract.body("contract_id")) or contract.fields[reference] and not complete_id(contract.body(reference)) or
            any(not contract.body(k) or contract.body(k)!=grant.body(v) for k,v in pairs)):
        return False
    dates={}
    selected=False
    for material,key,refs,recorded in ((contract,"signed_on","signed_refs","signed_on"),(grant,"granted_on","issued_refs","issued_on")):
        facts=material.fields[key]
        day=printed_day(material,key)
        if len(facts)!=1 or not day or day.isoformat()!=entry.get(recorded) or material.unit not in payment["scope"]:
            return False
        fact,=facts
        ref=fact["id"]
        if order.get(refs)!=[ref] or ref not in entry["evidence"] or not all(cited(f,ref) for f in (payment,signing)):
            return False
        source=fact.get("source_line") or {}
        fid,num=fact["doc"],fact["page"]
        page_id=f"{fid}/p{num}"
        file=next((f for f in graph["documents"] if f["id"]==fid),{})
        node=nodes.get(page_id,{})
        calls=[c for c in paper["calls"].get("pages",[]) if (c["doc"],c["page"])==(fid,num)]
        if len(calls)!=1:
            return False
        call,=calls
        check=(call.get("check") or {}).get("response_id")
        if (type(source.get("number")) is not int or source["number"]<=0 or not rectangles(source.get("rects")) or
                nodes.get(ref,{}).get("status")!=fact["status"] or
                not file.get("sha256") or not nodes.get(fid,{}).get("sha256")==file["sha256"]==fact.get("source_sha256") or
                node.get("type")!="page" or node.get("layer")!="text" or not node.get("sha256") or
                not node["sha256"]==fact.get("page_sha256")==call.get("page_sha256") or not call.get("response_id") or
                not check or check==call["response_id"] or
                {"from":fid,"to":page_id,"type":"contains","evidence":[page_id]} not in graph["edges"] or
                {"from":page_id,"to":ref,"type":"records","evidence":[ref]} not in graph["edges"]):
            return False
        dates[key]=day
        if (key,fid,num,source["number"])==(field,doc,int(page),int(line)):
            selected=True
    return selected and (dates["signed_on"]==dates["granted_on"] if order["state"]=="same_day" else dates["signed_on"]<dates["granted_on"])


def verify_expense_line(db, folder, paper, rows, context):
    rule = context.get("expense_rule")
    finding = next((f for f in paper["findings"] if f["id"]==rule),None) if rule else None
    if rule and not finding:
        raise CaseError("所选检查未归属该版费用行。",404)
    candidates = payment_review_sources.Originals(paper,rows).expense(context["expense"],finding)
    sources = [s for s in candidates if s["ref"]==context["raw_ref"] and (s["payrow"],s["doc"],s["page"],s["line"])==
               (context["payrow"],context["doc"],context["page"],context["line"])]
    if not sources:
        raise CaseError("这条费用未引用所选原行。",404)
    payment_review_sources.verify_files(db,folder,context["case_id"],paper["graph"],sources)


def cited_inspection_line(source, context):
    paper = json.loads(source["content"])
    graph, line = paper["graph"], context["line"]
    ledger = graph.get(signature_purposes.KEY,{})
    text = source["text"].splitlines()
    if (ledger.get("format") != signature_purposes.REFERENCE_FORMAT or paper["policy"].get(signature_purposes.KEY) != ledger["format"]
            or not 1 <= line <= len(text)):
        return False
    for row in ledger["rows"]:
        ref = row.get("report_reference")
        if not ref or not any(row["id"] in f.get(signature_purposes.KEY,[]) and signature_purposes.cited(f,[row]) and
                              ref["id"] in f["evidence"] for f in paper["findings"]):
            continue
        receipt = ref.get("receipt_record")
        if receipt and (receipt["doc"],receipt["page"],receipt["original_sha256"],receipt["page_sha256"])==(
                context["doc"],context["page"],source["original_hash"],source["page_hash"]):
            raw = f"inspection-report-line/{receipt['doc']}/p1/l{line}"
            pid = receipt["doc"]+"/p1"
            if (any(r["line"]==line and r["quote"]==text[line-1] and r["rects"] for r in receipt["fields"].values()) and
                    {"from":pid,"to":raw,"type":"contains_inspection_receipt_line","evidence":[pid]} in graph["edges"] and
                    {"from":raw,"to":ref["id"],"type":"inspection_receipt_basis","evidence":[raw]} in graph["edges"] and
                    any(f["rule"]=="H05" and signature_purposes.cited(f,[row]) and raw in f["evidence"] and
                        {"from":raw,"to":"finding/"+f["id"],"type":"supports_result","evidence":[raw]} in graph["edges"] and
                        any(c["reference"]==ref["id"] and c.get("receipt",{}).get("doc")==receipt["doc"]
                            for c in f.get("inspection_report_dates",())) for f in paper["findings"])):
                return True
        for doc in (*ref["candidates"], *ref.get("other_reports",())):
            if (doc["doc"],doc["page"],doc["original_sha256"],doc["page_sha256"]) != (
                    context["doc"],context["page"],source["original_hash"],source["page_hash"]):
                continue
            rows = [doc.get(k) for k in ("title","number","contract","conclusion","issued")]
            if ref["state"]=="matched" and doc in ref["candidates"]:
                coverage = ref.get("coverage",{})
                rows.extend(coverage.get("report_rows",{}).values())
                rows.extend(coverage.get("readings",{}).get("rows",()))
            if any(r and r["line"]==line and r["quote"]==text[line-1] and r["rects"] for r in rows):
                return True
    return False


def note_row(row, replies):
    return {"id": row["id"], "created": row["created"], "text": row["note"], "context": json.loads(row["context"]),
            "status": replies[-1]["status"] if replies else "open", "replies": replies}


def note_replies(db, workspace, author, ident=None):
    query = """SELECT note_id,id,created,speaker,status,body AS text FROM walkthrough_replies
               WHERE workspace=? AND author=?"""
    args = [workspace, author]
    if ident is not None:
        query += " AND note_id=?"
        args.append(ident)
    threads = {}
    for row in db.execute(query+" ORDER BY seq", args):
        reply = dict(row)
        threads.setdefault(reply.pop("note_id"), []).append(reply)
    return threads


def list_notes(store, workspace, author):
    with store.connect() as db:
        db.execute("BEGIN")
        threads = note_replies(db, workspace, author)
        rows = db.execute("SELECT * FROM walkthrough_notes WHERE workspace=? AND author=? ORDER BY created DESC,id DESC", (workspace, author))
        return [note_row(row, threads.get(row["id"], [])) for row in rows]


def append_reply(store, workspace, author, ident, data, *, agent_status=None, seen=None):
    if not isinstance(ident, str) or not re.fullmatch(r"[a-f0-9]{32}", ident):
        raise CaseError("走查记录编号无效。", 400)
    reply_id, body = data.get("id"), data.get("text")
    if set(data) != {"id","text"} or not isinstance(reply_id, str) or not re.fullmatch(r"[a-f0-9]{32}", reply_id):
        raise CaseError("回复格式或编号无效。", 400)
    if not isinstance(body, str) or not 1 <= len(body.strip()) <= 2000 or any(ord(c)<32 and c not in "\r\n\t" for c in body):
        raise CaseError("请填写 1 到 2000 字的回复。", 400)
    speaker, state = ("reviewer","open") if agent_status is None else ("agent",agent_status)
    if agent_status is not None and (state not in {"open","needs_info","done"} or type(seen) is not int or seen < 0):
        raise CaseError("请指定处理状态和已读回复数。", 400)
    args = (workspace, author, ident)
    body = body.strip()
    with store.connect(write=True) as db:
        note = db.execute("SELECT * FROM walkthrough_notes WHERE workspace=? AND author=? AND id=?",args).fetchone()
        if not note:
            raise CaseError("未找到这条走查意见。", 404)
        replies = note_replies(db, *args).get(ident, [])
        previous = next((r for r in replies if r["id"]==reply_id), None)
        if previous:
            if (previous["speaker"], previous["status"], previous["text"]) != (speaker, state, body):
                raise CaseError("此编号已有其他回复。", 409)
            return note_row(note, replies), 200
        if agent_status is not None and len(replies)!=seen:
            raise CaseError("这条意见已有新回复，请阅读后更新处理说明。", 409)
        created = stamp()
        db.execute("""INSERT INTO walkthrough_replies(workspace,author,note_id,id,created,speaker,status,body)
                      VALUES(?,?,?,?,?,?,?,?)""", (*args,reply_id,created,speaker,state,body))
        replies.append({"id":reply_id,"created":created,"speaker":speaker,"status":state,"text":body})
        return note_row(note, replies), 201


def save_note(store, workspace, author, role, data, *, local_employee_owner=None):
    ident, text = data.get("id"), data.get("text")
    if not isinstance(ident, str) or not re.fullmatch(r"[a-f0-9]{32}", ident):
        raise CaseError("走查记录编号无效。", 400)
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 2000 or any(ord(ch) < 32 and ch not in "\r\n\t" for ch in text):
        raise CaseError("请填写 1 到 2000 字的修改意见。", 400)
    text = text.strip()
    context = check_context(data.get("context"))
    if context["screen"] == "reimbursements":
        mine = context["portal"]=="mine"
        if workspace!="local" and (role!="employee" if mine else role not in ("auditor","admin")):
            raise CaseError("无权记录这个报销入口的意见。",403)
        if "claim_id" in context:
            owner = local_employee_owner if workspace=="local" else author
            with store.connect() as db:
                where = "workspace=? AND id=?" + (" AND owner=?" if mine else "")
                args = (workspace,context["claim_id"],owner) if mine else (workspace,context["claim_id"])
                current = db.execute("SELECT version FROM reimbursements WHERE "+where,args).fetchone()
                if not current:
                    raise CaseError("找不到意见所指的报销单。",404)
                if {"version","row","source"}.intersection(context):
                    version = int(context.get("version",current["version"]))
                    record = db.execute("SELECT lines FROM reimbursement_versions WHERE claim=? AND version=?",
                                        (context["claim_id"],version)).fetchone()
                    if not record:
                        raise CaseError("找不到意见所指的提交版本。",404)
                    lines = json.loads(record["lines"])
                    if "row" in context:
                        line = int(context["row"])
                        if not 1<=line<=len(lines):
                            raise CaseError("所选版本没有这条费用行。",400)
                        lines = [lines[line-1]]
                    if "source" in context and not any(context["source"] in row["evidence"] for row in lines):
                        raise CaseError("该原件不属于所选费用。",400)
                    if {"cell","part","page"}.intersection(context):
                        from claim_sources import archived_page, snapshot
                        batch, doc = context["source"].split("/")
                        file = db.execute("SELECT name,ext,sha256 FROM reimbursement_files WHERE batch=? AND id=?", (batch,doc)).fetchone()
                        if not file:
                            raise CaseError("找不到意见所指的原件。",404)
                        path = store.root/"reimbursements"/batch/doc/("original"+file["ext"])
                        point = {"document":context["source"],**{k:context[k] for k in ("part","cell","page_sha256") if k in context},
                                 **{k:int(context[k]) for k in ("body_line","sheet","page") if k in context}}
                        if "region" in context:
                            point["region"]=[int(i) for i in context["region"].split(",")]
                        archived=archived_page(db,batch,doc,point.get("part"),point["page"],point["page_sha256"],file["sha256"]) if "page" in point else None
                        source=snapshot(file,path,point,archived=archived)
                        office=source.get("visual",{}).get("office",{})
                        for key,attribute in (("office_kind","kind"),("slide_visibility","visibility")):
                            if key in context and context[key]!=office.get(attribute):
                                raise CaseError("走查位置与所选原件的排版记录不符。",409)
                            if attribute in office:
                                context[key]=office[attribute]
    if role=="legal" and "case_id" in context:
        raise CaseError("法务账号无法访问付款底稿。",403)
    if "contract_id" in context:
        from contract_reviews import owned_contract
        with store.connect() as db:
            owned_contract(db,workspace,context["contract_id"],author if role=="employee" else None)
    if "case_id" in context:
        owner=author if role=="employee" else local_employee_owner
        store.require_case(context["case_id"],workspace,owner)
        if "run" in context:
            if owner is not None or role not in ("auditor","admin"):
                raise CaseError("质检执行记录需要财务审核身份。",403)
            with store.connect() as db:
                row=db.execute("""SELECT c.payment_request FROM events e JOIN cases c ON c.id=e.case_id
                    WHERE c.workspace=? AND c.id=? AND e.seq=? AND json_extract(e.run_snapshot,'$.target')=?""",
                    (workspace,context["case_id"],context["run_event"],int(context["run"]))).fetchone()
            if not row or not row["payment_request"]:
                raise CaseError("找不到这次付款的质检执行记录。",404)
            if "payrow" in context:
                recipients=json.loads(row["payment_request"])["recipients"]
                number=int(context["payrow"])
                if number>len(recipients) or ("run_fee" in context and
                        int(context["run_fee"].split("/")[-1])>len(recipients[number-1].get("expenses",[]))):
                    raise CaseError("这笔付款没有所选收款行或费用。",404)
        if "rev" in context and owner is not None:
            raise CaseError("查看底稿版本需要审计权限。", 403)
        if "receipt_mark" in context:
            paper=store.report(context["case_id"],context["rev"])
            finding=next((f for f in paper["report"]["findings"] if f["id"]==context["receipt_finding"]),None)
            if not finding or paper["sha256"]!=context["receipt_basis"]:
                raise CaseError("走查所据费用验收底稿不符。",409)
            with store.connect() as db:
                payment_review_log.saved_mark(db,store.files/context["case_id"],paper,finding,context["receipt_fee"],int(context["receipt_mark"]),workspace)
        if "field_history" in context:
            payment_field_history.history(store,context["case_id"],context["rev"],context["field_history"],context["history_basis"],context.get("history_scope"))
        if "transcript_doc" in context:
            if role=="employee" or local_employee_owner is not None:
                raise CaseError("付款附件文字稿意见需要财务身份。",403)
            row=context.get("payrow")
            scope=context.get("quality_fee") or (row and "payment/recipient/"+row)
            item=payment_transcript.transcript(store,context["case_id"],context["rev"],context["transcript_doc"],
                                               context["transcript_basis"],int(context["transcript_page"]),scope)
            if "transcript_at" in context and not payment_transcript.has_anchor(item["pages"][0],context["transcript_at"]):
                raise CaseError("文字稿未留存所选行或读数。",404)
        if "invoice_finding" in context:
            result,_=payment_invoice_review.resolve(store,context["case_id"],context["rev"],payment_invoice_review.link_params(context))
            if result["kind"]!="located":
                raise CaseError("这版费用检查未能定位票号原行。",404)
        if ("quality_tab" in context or "quality_report" in context) and "transcript_doc" not in context:
            issued=store.report(context["case_id"],context["rev"])
            payment=issued["report"]["graph"].get("payment_request")
            if not payment or "quality_report" in context and context["quality_report"]!=issued["sha256"]:
                raise CaseError("走查位置与付款底稿的版本或摘要不符。",409)
            if "recheck_basis" in context:
                if role=="employee" or local_employee_owner is not None:
                    raise CaseError("补件质检走查需要财务身份。",403)
                if context["recheck_basis"]!=issued["sha256"]:
                    raise CaseError("走查位置与本版补件底稿摘要不符。",409)
                if "recheck_return" in context:
                    source = context.get("recheck_source")
                    place = payment_supplement_review.return_location(issued["report"],context["recheck_return"],context["recheck_origin"],context.get("quality_fee"),source)
                    if place is None:
                        raise CaseError("本版补件未载明所选退回要求、分配或原文引用。",404)
                    if source:
                        old, citation = place
                        context["target"] = payment_supplement_review.source_label(issued["report"]["supplement"],issued["rev"],old,citation,source.split('.')[0])
                elif not payment_supplement_review.includes(issued["report"],context["recheck_finding"],context.get("quality_fee")):
                    raise CaseError("本版补件复核没有对应的其余异常检查。",404)
            if "report_signoff" in context:
                if role=="employee" or local_employee_owner is not None:
                    raise CaseError("签收报告走查需要财务身份。",403)
                with store.connect() as db:
                    db.execute("BEGIN")
                    signed,digest=payment_signed_report.signature(db,store,issued,required=True)
                if digest!=context["report_signoff"] or signed["workspace"]!=workspace:
                    raise CaseError("所选走查位置与这版财务签收凭据不符。",409)
                if "report_check" in context and not any(f["id"]==context["report_check"] for f in issued["report"]["findings"]):
                    raise CaseError("所选检查未列入这份签收报告。",404)
            if fee:=context.get("quality_fee"):
                row,number=map(int,fee.split("/")[2:])
                if row>len(payment["recipients"]) or number>len(payment["recipients"][row-1].get("expenses",[])):
                    raise CaseError("这版付款没有所选费用。",404)
    args = (workspace, author, ident)
    packed = encode(context)
    with store.connect(write=True) as db:
        existing = db.execute("SELECT * FROM walkthrough_notes WHERE workspace=? AND author=? AND id=?", args).fetchone()
        if existing:
            if existing["note"] != text or existing["context"] != packed:
                raise CaseError("此编号已有另一条走查意见。", 409)
            return note_row(existing, note_replies(db, *args).get(ident, [])), 200
        if "rev" in context and not db.execute("SELECT 1 FROM reports WHERE case_id=? AND rev=?",
                                               (context["case_id"], context["rev"])).fetchone():
            raise CaseError("未找到记录时的底稿版本。", 404)
        position = context.get("params",{})
        preview = PREVIEW_REF.fullmatch(position.get("preview",""))
        fact_ref = position.get("fact") or (preview[0] if preview and preview[3] else None)
        point = context.get("page_point")
        if point or preview:
            page = db.execute("""SELECT json_extract(n.value,'$.sha256'), p.sha256, json_type(r.content,'$.graph.payment_request')
                FROM reports r JOIN pages p ON p.case_id=r.case_id, json_each(r.content,'$.graph.nodes') n
                WHERE r.case_id=? AND r.rev=? AND p.doc=? AND p.number=?
                AND json_extract(n.value,'$.type')='page' AND json_extract(n.value,'$.id')=p.doc||'/p'||p.number""",
                (context["case_id"], context["rev"], context["doc"], context["page"])).fetchone()
            if not page:
                raise CaseError("这版底稿中没有所标记的原页。", 404)
            if preview and context["tab"]!="evidence" and page[2]!="object":
                raise CaseError("该版资料底稿可从原件与引文查看附件。",409)
            if not page[0] or page[0]!=page[1] or point and page[0]!=point["page_sha256"]:
                raise CaseError("原图标记与这版底稿的页图摘要不符。", 409)
        if (row_key:=context.get("payrow")) and "run" not in context:
            paper=store.report(context["case_id"],context["rev"])["report"]
            rows=payment_rows.locations(paper)
            row=next((row for row in rows if row["key"]==row_key),None)
            if not row:
                raise CaseError("该版底稿没有所选的付款行。",404)
            if (fact_ref and fact_ref not in row["facts"] or
                    position.get("finding") and position["finding"] not in row["checks"]+row.get("terms",[])):
                raise CaseError("这条引文或检查未归属所选付款行。",409)
            if context.get("doc"):
                refs=set(row["facts"])
                page_ref=f"{context['doc']}/p{context['page']}"
                if page_ref not in row.get("cited_pages", ()) and not any(f["id"] in refs and f["doc"]==context["doc"] and f["page"]==context["page"] for f in paper["graph"]["facts"]):
                    raise CaseError("该原件页未归属所选付款行。",409)
        anchor = context.get("anchor","")
        if pin:=CHECK_PIN.fullmatch(anchor):
            found=db.execute("""SELECT 1 FROM reports r,json_each(r.content,'$.findings') f
                WHERE r.case_id=? AND r.rev=? AND json_extract(f.value,'$.id')=?""",
                (context["case_id"],context["rev"],pin[1])).fetchone()
            if not found:
                raise CaseError("本版底稿没有这项质检发现。",404)
        if fact_ref:
            if "rev" not in context:
                raise CaseError("请选择引文所在的底稿版本。",400)
            facts=db.execute("""SELECT json_extract(f.value,'$.doc'),json_extract(f.value,'$.page'),json_extract(f.value,'$.source_line.number')
                       FROM reports,json_each(content,'$.graph.facts') f WHERE case_id=? AND rev=? AND json_extract(f.value,'$.id')=?""",
                       (context["case_id"],context["rev"],fact_ref)).fetchall()
            if (len(facts)!=1 or "doc" in context and (facts[0][0],facts[0][1])!=(context["doc"],context["page"])
                    or "line" in context and not PARTY_PIN.fullmatch(anchor) and facts[0][2]!=context["line"]):
                raise CaseError("这版引文与所选资料、页码或原行不符。",404)
        if pin:=AMENDMENT_SEAL_PIN.fullmatch(anchor):
            issued=db.execute("SELECT content FROM reports WHERE case_id=? AND rev=?",(context["case_id"],context["rev"])).fetchone()
            paper=json.loads(issued[0])
            finding=next((f for f in paper["findings"] if f["id"]==pin[1]),{})
            notices=finding.get("payment_change",{}).get("seal_notices",[])
            if (paper["policy"].get("version","")<payment_amendments.SEAL_NOTICE_SINCE or
                    sum(n["side"]==pin[2] for n in notices)!=1):
                raise CaseError("该版期款检查未列出这一方的签章补件依据。",404)
            try:
                payment_amendments.verify_order_evidence(paper)
            except (ValueError,KeyError,TypeError) as error:
                raise CaseError("该版签章补件依据与图谱或专家输入不符。",409) from error
        if pin:=PURPOSE_PIN.fullmatch(anchor):
            issued=db.execute("SELECT content FROM reports WHERE case_id=? AND rev=?",(context["case_id"],context["rev"])).fetchone()
            paper=json.loads(issued[0])
            ledger=paper["graph"].get(signature_purposes.KEY,{})
            ref="signature-purpose/"+pin[2]+("/r"+pin[3] if pin[3] else "")
            finding=next((f for f in paper["findings"] if f["id"]==pin[1]),None)
            rows=[r for r in ledger.get("rows",[]) if r["doc"]==pin[2] and r["id"]==ref]
            if (ledger.get("format") not in (signature_purposes.FORMAT,signature_purposes.REVISION_FORMAT,signature_purposes.REFERENCE_FORMAT)
                    or paper["policy"].get(signature_purposes.KEY)!=ledger["format"]
                    or not finding or ref not in finding.get(signature_purposes.KEY,[]) or len(rows)!=1 or
                    (pin[3] and (ledger["format"]==signature_purposes.FORMAT or rows[0]["revision"]!=int(pin[3]))) or
                    not signature_purposes.cited(finding,rows)):
                raise CaseError("该版检查未引用所选 PDF 的签名原因。",404)
        if pin:=MANDATE_DATE_PIN.fullmatch(anchor):
            issued=db.execute("SELECT content FROM reports WHERE case_id=? AND rev=?",(context["case_id"],context["rev"])).fetchone()
            if not issued or not cited_mandate_date(json.loads(issued[0]),pin):
                raise CaseError("该版期款检查未引用这处代理签约或授权出具日期。",404)
        if PARTY_PIN.fullmatch(anchor):
            linked = db.execute("""SELECT 1 FROM reports, json_each(content,'$.graph.reviewed_party_lines.rows') AS r
                    WHERE case_id=? AND rev=? AND json_extract(content,'$.policy.party_readings')='reviewed-party-line-v1'
                    AND json_extract(r.value,'$.model_ref')=? AND json_extract(r.value,'$.id')=?
                    AND json_extract(r.value,'$.doc')=? AND json_extract(r.value,'$.page')=? AND json_extract(r.value,'$.line')=?
                    AND json_array_length(r.value,'$.rects')>0""",
                    (context["case_id"],context["rev"],position["fact"],f"party-line/{context['doc']}/p1/l{context['line']}",
                     context["doc"],context["page"],context["line"])).fetchone()
            if not linked:
                raise CaseError("所选版本没有引用这个主体字段和原件行。",404)
        use_pin = USE_PIN.fullmatch(anchor)
        change_pin=CHANGE_PIN.fullmatch(anchor)
        count_pin=COUNT_PIN.fullmatch(anchor)
        count_raw=context.get("raw_ref","").startswith("installment-count/")
        proof_pin = PAYMENT_PROOF_PIN.fullmatch(anchor)
        timing_pin = SIGNER_PIN.fullmatch(anchor)
        if context.get("expense"):
            verify_expense_line(db,store.files/context["case_id"],paper,rows,context)
        elif context["screen"]=="case" and (timing_pin or context.get("raw_ref","").startswith(("signer-date/","joint-clock/"))):
            ref = f"{timing_pin[2]}/{timing_pin[3]}/p{timing_pin[4]}/l{timing_pin[5]}" if timing_pin else context["raw_ref"]
            row = db.execute("SELECT content FROM reports WHERE case_id=? AND rev=?",(context["case_id"],context["rev"])).fetchone()
            if not row or not cited_timing_line(json.loads(row[0]),ref,timing_pin[1] if timing_pin else None):
                raise CaseError("该版付款时序未引用这处签认或扣款原行。",404)
        elif context["screen"]=="case" and (proof_pin or context.get("raw_ref","").startswith("execution/")):
            doc,page,line = proof_pin.groups()[2:] if proof_pin else (context["doc"],context["page"],context["line"])
            row = db.execute("SELECT content FROM reports WHERE case_id=? AND rev=?",(context["case_id"],context["rev"])).fetchone()
            if not row or not cited_payment_line(json.loads(row[0]),doc,int(page),int(line),proof_pin[2] if proof_pin else None):
                raise CaseError("这版付款检查未引用所选扣款凭证原行。",404)
        elif context["screen"]=="case" and position.get("view") in ("payment-proof","signer-timing") and "receipt" in position:
            field = "$.execution_basis" if position["view"]=="payment-proof" else "$.signer_timing"
            linked = db.execute("""SELECT 1 FROM reports,json_each(content,'$.findings') f WHERE case_id=? AND rev=?
                AND json_extract(f.value,'$.id')=? AND json_extract(f.value,'$.rule')='H05'
                AND json_type(f.value,?)='object'""",(context["case_id"],context["rev"],position["receipt"],field)).fetchone()
            if not linked:
                raise CaseError("这版底稿未收录所选付款检查项。",404)
        elif context["screen"]=="case" and context.get("raw_ref","").startswith("inspection-report-line/"):
            source=db.execute("""SELECT r.content,d.sha256 AS original_hash,p.sha256 AS page_hash,p.text FROM reports r
                JOIN docs d ON d.case_id=r.case_id JOIN pages p ON p.case_id=d.case_id AND p.doc=d.id
                WHERE r.case_id=? AND r.rev=? AND d.id=? AND p.number=?""",
                (context["case_id"],context["rev"],context["doc"],context["page"])).fetchone()
            if not source or not cited_inspection_line(source,context):
                raise CaseError("该版底稿未引用所选检测报告或签收单上的这条原文。",404)
        elif context["screen"]=="case" and (count_pin or count_raw):
            finding=count_pin[1] if count_pin else None
            raw=context.get("raw_ref")
            linked=db.execute("""SELECT 1 FROM reports,json_each(content,'$.findings') f,json_each(content,'$.graph.installment_count_sources.rows') r
                WHERE case_id=? AND rev=? AND json_extract(content,'$.policy.installment_count')='printed-installment-count-v1'
                AND json_extract(f.value,'$.installment_count')=json_extract(r.value,'$.id') AND json_array_length(r.value,'$.rects')>0
                AND (? IS NULL OR json_extract(f.value,'$.id')=?) AND (? IS NULL OR json_extract(r.value,'$.id')=?)""",
                (context["case_id"],context["rev"],finding,finding,raw,raw)).fetchone()
            if not linked:
                raise CaseError("所选底稿没有引用这条合同分期总述。",404)
        elif context["screen"]=="case" and (FORM_PIN.fullmatch(anchor) or context.get("raw_ref","").startswith("contract-signing-form/")):
            form = FORM_PIN.fullmatch(anchor)
            doc, page, line = (form[2],int(form[3]),int(form[4])) if form else (context["doc"],context["page"],context["line"])
            ref = f"contract-signing-form/{doc}/p{page}/l{line}"
            linked = db.execute("""SELECT 1 FROM reports,json_each(content,'$.findings') f,
                json_each(f.value,'$.evidence') e,json_each(content,'$.graph.contract_effect_sources.conditions') r,
                json_each(content,'$.calls.pages') p WHERE case_id=? AND rev=?
                AND json_extract(content,'$.policy.contract_effect') IN ('contract-effect-sources-v8','contract-effect-sources-v9')
                AND e.value=? AND json_extract(r.value,'$.id')=e.value AND json_extract(r.value,'$.kind')='signing_form'
                AND (json_extract(f.value,'$.rule') IN ('H01','H04','H05') OR (
                    json_extract(f.value,'$.rule')='H02' AND json_extract(content,'$.policy.contract_effect')='contract-effect-sources-v9'
                    AND json_extract(r.value,'$.applies_to')=json_array('contract','acceptance')
                    AND EXISTS (SELECT 1 FROM json_each(f.value,'$.acceptance_signing_requirements') a WHERE a.value=e.value)))
                AND ((? IS NULL AND json_extract(f.value,'$.rule')='H01') OR json_extract(f.value,'$.id')=?)
                AND json_extract(p.value,'$.doc')=? AND json_extract(p.value,'$.page')=? AND json_array_length(p.value,?)>0""",
                (context["case_id"],context["rev"],ref,form[1] if form else None,form[1] if form else None,
                 doc,page,f'$.contract_signing_form_rects."{line}"')).fetchone()
            if not linked:
                raise CaseError("所选底稿没有引用这条合同签署要求。",404)
        elif objection := FILING_OBJECTION_PIN.fullmatch(anchor):
            paper = store.report(context["case_id"],context["rev"])["report"]
            ref = f"{objection[2]}/p1/{objection[3]}"
            finding = next((f for f in paper["findings"] if f["id"]==objection[1]), {})
            record = finding.get("substitution_review") or {}
            if (paper["policy"].get("inspection_coverage")!="inspection-coverage-v6" or record.get("unit")!=objection[2]
                    or ref not in finding.get("evidence",()) or not any(o["ref"]==ref for o in record.get("objections",()))
                    or not any(f["id"]==ref and f["status"]=="disputed" for f in paper["graph"]["facts"])):
                raise CaseError("该版发现没有引用所选的协议核字异议。",404)
        elif order := SUBSTITUTION_ORDER_PIN.fullmatch(anchor):
            linked = db.execute("""SELECT 1 FROM reports, json_each(content,'$.findings') f, json_each(content,'$.graph.edges') e
                WHERE case_id=? AND rev=? AND json_extract(content,'$.policy.inspection_coverage') IN ('inspection-coverage-v5','inspection-coverage-v6')
                AND json_extract(f.value,'$.id')=? AND json_extract(f.value,'$.substitution_dates.event')=?
                AND json_extract(e.value,'$.type')='dates_equipment_substitution'
                AND json_extract(e.value,'$.from')=json_extract(f.value,'$.substitution_dates.decision')
                AND json_extract(e.value,'$.to')=json_extract(f.value,'$.substitution_dates.date_ref')
                AND json_extract(e.value,'$.evidence')=json_array(json_extract(f.value,'$.substitution_dates.condition'),
                    json_extract(f.value,'$.substitution_dates.decision'),json_extract(f.value,'$.substitution_dates.date_ref'))""",
                (context["case_id"],context["rev"],order[1],"payment" if order[1].startswith("H05-") else "acceptance")).fetchone()
            if not linked:
                raise CaseError("该版底稿没有这项代用批准日期对照。",404)
        elif context["screen"]=="case" and (ACCEPTANCE_LINE_PIN.fullmatch(anchor) or context.get("raw_ref","").startswith(("measurement-number/","inspection-line/"))):
            pin = ACCEPTANCE_LINE_PIN.fullmatch(anchor)
            doc,page,line = pin.groups()[1:] if pin else (context["doc"],context["page"],context["line"])
            serial = anchor.startswith("serial-") or context.get("raw_ref","").startswith("inspection-line/")
            if serial:
                prefix, finding_key, ledger, marker, versions, rects = ("inspection-line","delivery_register",
                    "inspection_coverage_sources","inspection_coverage",("inspection-coverage-v3","inspection-coverage-v4","inspection-coverage-v5","inspection-coverage-v6"),"delivery_register_rects")
            else:
                prefix, finding_key, ledger, marker, versions, rects = ("measurement-number","measurement_numbers",
                    "measurement_number_sources","measurement_numbers",("printed-measurement-spacing-v1",),"measurement_number_rects")
            ref = f"{prefix}/{doc}/p{page}/l{line}"
            linked = db.execute("""SELECT 1 FROM reports,json_each(content,'$.findings') f,
                json_each(f.value,?) n,json_each(content,?) r,
                json_each(content,'$.calls.pages') p WHERE case_id=? AND rev=?
                AND json_extract(content,?) IN (SELECT value FROM json_each(?)) AND (?=0 OR (
                    json_extract(content,'$.graph.inspection_coverage_sources.purpose')='delivery_register' AND
                    json_extract(content,'$.graph.inspection_coverage_sources.format')=json_extract(content,'$.policy.inspection_coverage')))
                AND n.value=? AND json_extract(r.value,'$.id')=n.value
                AND EXISTS (SELECT 1 FROM json_each(f.value,'$.evidence') e WHERE e.value=n.value)
                AND ((? IS NULL AND json_extract(f.value,'$.rule')='H02') OR json_extract(f.value,'$.id')=?)
                AND json_extract(r.value,'$.doc')=? AND json_extract(r.value,'$.page')=? AND json_extract(r.value,'$.line')=?
                AND json_extract(p.value,'$.doc')=? AND json_extract(p.value,'$.page')=? AND json_array_length(p.value,?)>0""",
                ("$."+finding_key,"$.graph."+ledger+".rows",context["case_id"],context["rev"],"$.policy."+marker,json.dumps(versions),int(serial),
                 ref,pin[1] if pin else None,pin[1] if pin else None,doc,int(page),int(line),doc,int(page),f'$.{rects}."{line}"')).fetchone()
            if not linked:
                raise CaseError("所选底稿没有引用这条验收原行。",404)
        elif context["screen"]=="case" and context.get("raw_ref","").startswith("measurement-note/"):
            linked=db.execute("""SELECT 1 FROM reports,json_each(content,'$.findings') f,
                json_each(COALESCE(json_extract(f.value,'$.quality_comparison.reading_notes'),json_extract(f.value,'$.reading_caveats'))) n,
                json_each(content,'$.calls.pages') p
                WHERE case_id=? AND rev=? AND json_extract(content,'$.policy.payment_quality') IN (?,?)
                AND json_extract(f.value,'$.rule')='H02' AND json_extract(n.value,'$.doc')=? AND json_extract(n.value,'$.page')=?
                AND json_extract(n.value,'$.line')=? AND json_extract(p.value,'$.doc')=json_extract(n.value,'$.doc')
                AND json_extract(p.value,'$.page')=json_extract(n.value,'$.page') AND json_array_length(p.value,?)>0""",
                (context["case_id"],context["rev"],OPEN_FORMAT,QUALITY_FORMAT,context["doc"],context["page"],context["line"],
                 f'$.measurement_note_rects."{context["line"]}"')).fetchone()
            if not linked:
                raise CaseError("所选版本没有可定位的测量精度说明原行。",404)
        elif context["screen"] == "case" and (use_pin or change_pin or context.get("raw_ref")):
            rows = db.execute("""SELECT json_extract(f.value,'$.id'),json_extract(f.value,'$.inspection_use.notes'),
                              json_extract(f.value,'$.inspection_use.approval.rows'),json_extract(f.value,'$.inspection_use.approval.clock.rows'),
                              json_extract(f.value,'$.inspection_use.approval.names.rows')
                              FROM reports, json_each(content,'$.findings') AS f WHERE case_id=? AND rev=?
                              AND json_type(f.value,'$.inspection_use.notes')='array'""",(context["case_id"],context["rev"]))
            proof = {}
            sections = set()
            for fid,notes,approval,clocks,terms in rows:
                proof[fid] = {n["row"] for n in json.loads(notes)}
                sections.add(("inspection-use",fid))
                if approval is not None:
                    proof[fid].update(json.loads(approval))
                    sections.add(("payment-approval",fid))
                if clocks is not None:
                    proof[fid].update(json.loads(clocks))
                    sections.add(("payment-clock",fid))
                if terms is not None:
                    proof[fid].update(json.loads(terms))
                    sections.add(("contract-approver",fid))
            raw = context.get("raw_ref")
            prefix = anchor.partition("-H05-")[0]
            if use_pin and use_pin[2]:
                raw = f"{prefix}/{use_pin[2]}/p{use_pin[3]}/l{use_pin[4]}"
            cited = proof.get(use_pin[1],set()) if use_pin else set().union(*proof.values())
            if change_pin:
                if change_pin[2]:raw=f"{change_pin[2]}/{change_pin[3]}/p{change_pin[4]}/l{change_pin[5]}"
            if not use_pin and (change_pin or raw and raw not in cited):
                permitted=db.execute("""SELECT json_extract(f.value,'$.approval_change.evidence') FROM reports,json_each(content,'$.findings') f
                    WHERE case_id=? AND rev=? AND json_type(f.value,'$.approval_change')='object' AND (? IS NULL OR json_extract(f.value,'$.id')=?)
                    AND json_extract(content,'$.policy.inspection_use') IN ('cited-inspection-payment-use-v7','cited-inspection-payment-use-v8','cited-inspection-payment-use-v9')""",
                    (context["case_id"],context["rev"],change_pin[1] if change_pin else None,change_pin[1] if change_pin else None)).fetchall()
                change_refs={ref for item in permitted for ref in json.loads(item[0])}
                if change_pin and (not permitted or raw and raw not in change_refs):
                    raise CaseError("所选版本的签批人变更核对没有引用该位置。",404)
                cited.update(change_refs)
            if not use_pin and not change_pin and raw and raw.startswith("contract-approver/") and raw not in cited:
                stage=db.execute("""SELECT 1 FROM reports,json_each(content,'$.findings') f,
                    json_each(f.value,'$.evidence') e WHERE case_id=? AND rev=? AND e.value=?
                    AND json_extract(f.value,'$.rule') IN ('H03','H04','H05')
                    AND json_extract(content,'$.policy.inspection_use') IN ('cited-inspection-payment-use-v5','cited-inspection-payment-use-v6','cited-inspection-payment-use-v7','cited-inspection-payment-use-v8','cited-inspection-payment-use-v9')""",
                    (context["case_id"],context["rev"],raw)).fetchone()
                if stage:
                    cited.add(raw)
            if use_pin and (prefix,use_pin[1]) not in sections or raw and raw not in cited:
                raise CaseError("所选版本的付款发现没有引用该用途原行。",404)
            if context.get("raw_ref") or change_pin and raw:
                location = db.execute("""WITH paper AS (SELECT content FROM reports WHERE case_id=? AND rev=?),
                    lines AS (SELECT r.value AS line FROM paper,json_each(content,'$.graph.inspection_use_sources.rows') r
                        UNION ALL SELECT r.value FROM paper,json_each(content,'$.graph.inspection_use_sources.approvals') p,
                        json_each(p.value,'$.rows') r
                        UNION ALL SELECT r.value FROM paper,json_each(content,'$.graph.inspection_use_sources.bank_clocks') p,
                        json_each(p.value,'$.rows') r
                        UNION ALL SELECT r.value FROM paper,json_each(content,'$.graph.inspection_use_sources.approver_terms') p,
                        json_each(p.value,'$.rows') r
                        UNION ALL SELECT r.value FROM paper,json_each(content,'$.graph.inspection_use_sources.approver_changes') p,
                        json_each(p.value,'$.rows') r)
                    SELECT 1 FROM lines WHERE json_extract(line,'$.id')=? AND json_array_length(line,'$.rects')>0""",
                    (context["case_id"],context["rev"],raw)).fetchone()
                if not location:
                    raise CaseError("所选版本没有可定位的付款依据行框。",404)
        if context["screen"] == "case" and (pin := QUALITY_PIN.fullmatch(anchor) or RETEST_PIN.fullmatch(anchor) or LIMIT_PIN.fullmatch(anchor)):
            retest = pin.re == RETEST_PIN
            path = "$.quality_comparison" if pin.re==LIMIT_PIN else ("$.retest_reference" if retest else "$.payment_quality")
            row = db.execute("""SELECT json_extract(f.value,?),json_extract(f.value,'$.reading_caveats') FROM reports, json_each(content,'$.findings') AS f
                           WHERE case_id=? AND rev=? AND json_extract(f.value,'$.id')=?""",
                             (path,context["case_id"],context["rev"],pin[1])).fetchone()
            check = json.loads(row[0]) if row and row[0] else {}
            if not check and pin.re==LIMIT_PIN and row and row[1]:
                check = {"reading_notes":json.loads(row[1])}
            field = pin[2]
            has_order = "days_from_final" in check if retest else bool(check.get("payment"))
            note_pin = field and field.startswith("reading-")
            if note_pin:
                proof = check if pin.re==LIMIT_PIN else check.get("comparison",{})
                if not any(field==f"reading-{n['doc']}-p{n['page']}-l{n['line']}" for n in proof.get("reading_notes",())):
                    raise CaseError("所选版本没有引用该行测量精度说明。",404)
            if field == "schedule":
                schedule = check.get("schedule_review") or {}
                plan = db.execute("""SELECT json_extract(f.value,'$.evidence') FROM reports, json_each(content,'$.findings') f
                          WHERE case_id=? AND rev=? AND json_extract(content,'$.policy.retest_reference')=?
                          AND json_extract(f.value,'$.rule')='H03' AND json_extract(f.value,'$.status')='missing'""",
                                  (context["case_id"],context["rev"],check.get("format"))).fetchone()
                refs = [schedule.get("header"), *schedule.get("clauses",[])]
                if (not plan or check.get("format") != "reinspection-receipt-reference-v2"
                        or check.get("fields",{}).get("clause") not in refs[1:]
                        or not set(refs) <= set(check.get("evidence",[])) & set(json.loads(plan[0]))):
                    raise CaseError("所选版本没有对应的分期安排待核记录。",404)
            if (not check or field == "order" and not has_order or
                    check.get("state") == "unresolved" and field not in (None,"citation") or
                    not note_pin and field not in (None,"terms","order","schedule") and field not in check.get("fields",{})):
                raise CaseError("所选版本的这项验收款检查没有引用该位置。",404)
        if position.get("view") == "board-decision" and ("filing" in position or "part" in position):
            records = db.execute("""SELECT json_extract(f.value,'$.effect_review.board_decision.records')
                              FROM reports, json_each(content,'$.findings') AS f WHERE case_id=? AND rev=?
                              AND json_extract(f.value,'$.rule')='H01'""", (context["case_id"],context["rev"])).fetchall()
            proofs = [ref for row in records if row[0] for ref in json.loads(row[0])]
            if not proofs or "filing" in position and not any(ref.partition("/")[2] == position["filing"] for ref in proofs):
                raise CaseError("所选版本没有引用这份董事会审批原件。",404)
        if position.get("view") == "revision-comparison":
            prior = int(position["prior"])
            if not db.execute("SELECT 1 FROM reports WHERE case_id=? AND rev=?", (context["case_id"],prior)).fetchone():
                raise CaseError("未找到记录时选作对照的历史底稿。",404)
            if "entry" in position:
                side, fid = position["entry"].split("-",1)
                rev = prior if side == "old" else context["rev"]
                if not db.execute("""SELECT 1 FROM reports, json_each(reports.content,'$.findings') AS f
                             WHERE case_id=? AND rev=? AND json_extract(f.value,'$.id')=?""",(context["case_id"],rev,fid)).fetchone():
                    raise CaseError("所选版本没有这项履约发现。",404)
            if pin := COMPARISON_DATE_PIN.fullmatch(anchor):
                from report_comparison import compare
                cid = context["case_id"]
                compared = compare(cid, store.report(cid,prior), store.report(cid,context["rev"]))
                row = next((r for r in compared["rows"] if r["id"]==pin[1] and (r["id"]==position["entry"] or
                           r["earlier"] and "old-"+r["earlier"]["id"]==position["entry"])), None)
                proof = row and row[pin[2]] and row[pin[2]].get("approval_dates")
                available = proof and (proof["recorded"] if pin[3]=="check" else pin[3] in proof["sources"])
                if not available:
                    raise CaseError("所选一侧没有引用这项日期依据。",404)
        if "doc" in context and not db.execute("SELECT 1 FROM pages WHERE case_id=? AND doc=? AND number=?",
                                               (context["case_id"], context["doc"], context["page"])).fetchone():
            raise CaseError("未找到记录时的资料原页。", 404)
        created = stamp()
        db.execute("INSERT INTO walkthrough_notes(workspace,author,id,created,note,context) VALUES(?,?,?,?,?,?)",
                   (*args, created, text, packed))
    return {"id": ident, "created": created, "text": text, "context": context, "status":"open", "replies":[]}, 201
