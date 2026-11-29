"""Compare the printed names for two distinct duties on a buyer's originals."""

import re

from acceptance_authority import LABELS, CLAUSE, FINAL_SCOPES, RECEIVER_LABELS, SIGN_LABELS, TITLES, instruction, mentions, person, signed_name
from contract_changes import SOURCE_LABELS
from inspection_report_scope import fact_for_line
from inspection_reports import REVISION_NOTICE


SINCE = (2026,11,29,8)
EDGES = {"receipt":"compares_report_receiver","acceptance":"compares_report_acceptor"}
RECEIVING = re.compile(r"报告.{0,22}(?:收件|签收|接收|收取)|(?:收件|签收|接收|收取).{0,22}报告")
EXCEPTION = re.compile(r"代签|代收|代办|另行授权|另有授权|另行指定|补充协议|变更通知|代理签收|转委托|授权委托|委托他人|另附.{0,8}(?:名单|授权)|以附件为准")
ALTERNATE = re.compile(r"缺席|替补|另由|可由|亦可|也可|均可|临时|不在岗|例外")
RECEIVER_LIMIT = re.compile(r"委托|受托|代理|代办|代为|替任|替换|授权|签收|收件|领件|领取|报告接收|接收报告|转交|本人|亲自|第三人|不得变更")


def pair(clause, expected, signed_ref, actual):
    return {"clause_ref":clause["fact"],"signed_ref":signed_ref,"expected":expected,"actual":actual,
            "state":"same" if actual==expected else "different"}


def printed(graph, doc, page, field, labels):
    item = fact_for_line(graph,doc,page,field,labels)
    if item and {"from":doc["id"]+"/p1","to":item["fact"],"type":"records","evidence":[item["fact"]]} in graph["edges"]:
        return item
    return None


def compare(graph, row, ref, record, contract, signed, *, mandate=None):
    from inspection_report_receipts import line_id

    if record["state"] not in ("same_file","by_number") or row.get("coverage") not in (None,"ENTIRE_FILE"):
        return {}
    terms, agreement = contract
    acceptance, form = signed
    kinds = graph["documents_by_kind"]
    if (kinds.get("contract")!=[terms["id"]] or kinds.get("acceptance")!=[acceptance["id"]] or
            any(kinds.get(k) for k in ("contract_addendum","remediation","reinspection")) or
            kinds.get("power_of_attorney",[])!=([mandate["doc"]] if mandate else []) or
            graph.get("quality_addenda",{}).get("signals")):
        return {}
    # An unclassified attachment could be an appointment or amendment to either duty.
    covered = {d for k in ("contract","acceptance","invoice","bank_receipt","warranty") for d in kinds.get(k,())}
    covered.update((ref["candidates"][0]["doc"],record["doc"]))
    if mandate:
        covered.add(mandate["doc"])
    if any(d["id"] not in covered for d in graph["documents"]):
        return {}
    if (not any(s.strip() in TITLES["contract"] for s in agreement[0][:4]) or
            not any(s.strip() in TITLES["acceptance"] for s in form[0][:4]) or
            any(REVISION_NOTICE.search(s) or EXCEPTION.search(s) for page in (agreement,form) for s in page[0])):
        return {}
    checks = {}
    labels = {label for label in RECEIVER_LABELS if ref["kind"] in label}
    receiver = printed(graph,terms,agreement,None,labels)
    actual = record["fields"]["signer"]["value"]
    if mandate and any(RECEIVER_LIMIT.search(s) for page in (agreement,form) for n,s in enumerate(page[0],1)
                       if not (page is agreement and receiver and receiver["line"]==n)):
        return {}
    receiver_lines = [s for s in agreement[0] if RECEIVING.search(s) or ALTERNATE.search(s) and re.search(r"收件|签收|领件",s)]
    if receiver and receiver_lines==[receiver["quote"]] and person(receiver["value"]) and person(actual):
        checks["receipt"] = pair(receiver,receiver["value"],line_id(record,"signer"),actual)
        if mandate and actual!=receiver["value"]:
            checks["receipt"]["mandate"] = mandate

    final = printed(graph,terms,agreement,CLAUSE,LABELS[CLAUSE])
    scope = printed(graph,acceptance,form,"acceptance_scope",SOURCE_LABELS["acceptance_scope"])
    signed_line = printed(graph,acceptance,form,"acceptance_signer",SIGN_LABELS)
    final_lines = [s for s in agreement[0] if mentions(s)]
    directive = instruction(final["quote"],listed=True) if final and final_lines==[final["quote"]] else None
    signer = signed_name(signed_line["quote"]) if signed_line else None
    if directive and directive[0]=="single" and signer and scope and scope["value"] in FINAL_SCOPES:
        checks["acceptance"] = {**pair(final,directive[2][0],signed_line["fact"],signer),"scope_ref":scope["fact"]}
    return checks


def evidence(checks):
    return list(dict.fromkeys(checks[role][key] for role in EDGES if role in checks
                              for key in ("clause_ref","signed_ref","scope_ref") if key in checks[role]))


def acceptance_evidence(check):
    from inspection_receipt_mandates import final_evidence
    ids = evidence({"acceptance":check})
    if limit:=check.get("mandate_limit"):
        ids.extend(final_evidence(limit))
    return ids


def relations(ref):
    import inspection_receipt_mandates as mandates
    record = ref.get("receipt_record",{})
    for role,kind in EDGES.items():
        if check:=record.get("signers",{}).get(role):
            yield {"from":check["clause_ref"],"to":check["signed_ref"],"type":kind,
                   "evidence":[ref["id"],record["agreement"],*record["parties"],*evidence({role:check})]}
            if role=="receipt" and (mandate:=check.get("mandate")):
                yield mandates.relation(ref,check,mandate)
            if role=="acceptance" and (limit:=check.get("mandate_limit")):
                yield {"from":limit["basis"]["grant_conditions"],"to":check["signed_ref"],"type":mandates.FINAL_EDGE,
                       "evidence":[ref["id"],record["agreement"],*record["parties"],*acceptance_evidence(check)]}


def detail(role, check, *, cite_limit=True):
    duty = "接收报告" if role=="receipt" else "签认终验"
    source = "签收单收件栏" if role=="receipt" else "验收单签认栏"
    text = f"合同列明由{check['expected']}{duty}，{source}记载{check['actual']}。"
    if role=="receipt" and (mandate:=check.get("mandate")):
        from inspection_receipt_mandates import detail as mandate_detail
        return text+mandate_detail(mandate)
    if cite_limit and role=="acceptance" and (limit:=check.get("mandate_limit")):
        return text+f"签认栏姓名与委托书 {limit['number']} 的受托人相同，附加限制载明“{limit['quote']}”。请另核这次终验的签认依据。"
    if check["state"]=="different":
        return text+"两处姓名不同，请查验该事项的授权或变更。"
    return text+"两处所列姓名一致。"
