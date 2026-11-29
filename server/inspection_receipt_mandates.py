"""Read the scope and calendar printed on the buyer's written report-receiving mandate."""

from acceptance_authority import person
from delegation import LABELS, is_page_marker
from inspection_receipt_signers import printed
from inspection_reports import calendar_day, full_number


SINCE = (2026,11,29,10)
EDGE = "compares_report_receipt_mandate"
FINAL_SINCE = (2026,11,29,11)
FINAL_EDGE = "limits_report_receiver_acceptance"
FINAL_FIELDS = ("contract_id","grant_number","grant_principal","grant_agent","grant_task","grant_conditions")
FIELDS = {"contract_id":("合同编号","合同号"), **{key:LABELS[key] for key in (
    "grant_number","grant_principal","grant_agent","grant_task","grant_scope","grant_conditions",
    "granted_on","grant_from","grant_until","grant_state","grant_signature")}}
SCOPES = {"仅限签收该报告":"receipt","仅限递送该报告":"dispatch"}
LIMIT = "不含终验签认和付款审批"


def assess(graph, document, ref, record):
    if not document or record["state"]!="same_file":
        return None
    doc,page = document
    if not page or not page[1] or not page[2]:
        return None
    if [kind for kind,ids in graph["documents_by_kind"].items() if doc["id"] in ids]!=["power_of_attorney"]:
        return None
    if any(f["status"]=="disputed" for f in graph["facts"] if f["doc"]==doc["id"]):
        return None
    rows = {key:printed(graph,doc,page,key,labels) for key,labels in FIELDS.items()}
    if not all(rows.values()):
        return None
    # Account for the whole instrument, including text before the heading and after the seal.
    substantive = {i:s for i,s in enumerate(page[0],1) if not is_page_marker(s)}
    titles = [i for i,s in substantive.items() if s.strip()=="授权委托书"]
    if (len(titles)!=1 or titles[0]!=min(substantive) or not page[2].get(str(titles[0])) or
            set(substantive)!={titles[0],*(r["line"] for r in rows.values())}):
        return None
    values = {key:r["value"] for key,r in rows.items()}
    principal = record["fields"]["recipient"]["value"]
    receiver = record["fields"]["signer"]["value"]
    agent = values["grant_agent"]
    if (values["contract_id"]!=ref["signed_contract"]["value"] or not full_number(values["grant_number"]) or
            values["grant_task"]!="办理"+ref["kind"]+ref["number"]+"交接" or values["grant_principal"]!=principal or
            values["grant_signature"] not in (principal+"（已盖章）",principal+"(已盖章)") or
            not person(agent) or not person(receiver) or values["grant_conditions"]!=LIMIT or
            values["grant_state"] not in ("有效","已撤销","已撤回","已作废") or values["grant_scope"] not in SCOPES):
        return None
    issued, start, end, received = (calendar_day(s) for s in
        (values["granted_on"],values["grant_from"],values["grant_until"],record["fields"]["received"]["value"]))
    if not all((issued,start,end,received)) or start>end or issued>end:
        return None
    if received<issued:
        timing = "issued_later"
    elif received<start:
        timing = "before"
    elif received>end:
        timing = "expired"
    elif received in (issued,start,end):
        timing = "same_day"
    else:
        timing = "inside"
    return {"doc":doc["id"],"number":values["grant_number"],"agent":agent,"same_agent":agent==receiver,
            "scope":SCOPES[values["grant_scope"]],"recorded_state":values["grant_state"],"timing":timing,"issued_on":issued.isoformat(),
            "starts_on":start.isoformat(),"ends_on":end.isoformat(),"received_on":received.isoformat(),
            "days_from_end":(received-end).days,"basis":{k:r["fact"] for k,r in rows.items()}}


def covers_receipt(mandate):
    return bool(mandate and mandate["same_agent"] and mandate["scope"]=="receipt" and
                mandate["timing"]=="inside" and mandate["recorded_state"]=="有效")


def terminal_limit(checks):
    grant = checks.get("receipt",{}).get("mandate")
    final = checks.get("acceptance")
    if grant and grant["same_agent"] and final and final["state"]=="different" and final["actual"]==grant["agent"]:
        return {"doc":grant["doc"],"number":grant["number"],"quote":LIMIT,"basis":{k:grant["basis"][k] for k in FINAL_FIELDS}}
    return None


def final_evidence(limit):
    return [limit["doc"],limit["doc"]+"/p1",*(limit["basis"][k] for k in FINAL_FIELDS)]


def evidence(mandate):
    return [mandate["doc"],mandate["doc"]+"/p1",*(mandate["basis"][key] for key in FIELDS)]


def relation(ref, check, mandate):
    from inspection_report_receipts import line_id
    record = ref["receipt_record"]
    return {"from":mandate["basis"]["grant_scope"],"to":check["signed_ref"],"type":EDGE,
            "evidence":[ref["id"],record["agreement"],*record["parties"],check["clause_ref"],check["signed_ref"],
                        line_id(record,"received"),*evidence(mandate)]}


def detail(m):
    scope = "仅限签收该报告" if m["scope"]=="receipt" else "仅限递送该报告"
    order = {"before":"登记签收早于所列起始日","issued_later":"登记签收早于委托书所列出具日",
             "expired":f"登记签收晚于所列截止日 {m['days_from_end']} 天",
             "same_day":"签收与出具或期限边界同日，日内顺序待核","inside":"登记签收日落在所列期限内"}[m["timing"]]
    name = "与签收单收件人同名" if m["same_agent"] else "与签收单收件人姓名不同"
    state = "" if m["recorded_state"]=="有效" else f"授权状态栏记载“{m['recorded_state']}”，变动何时生效待核。"
    return (f"委托书 {m['number']} 列明受托人{m['agent']}，{name}，权限为“{scope}”。"
            f"委托书所列期限为 {m['starts_on']} 至 {m['ends_on']}，{order}。{state}附加限制载明“{LIMIT}”，请核对签章及这份授权能否满足合同收件约定。")
