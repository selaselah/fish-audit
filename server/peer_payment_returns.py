"""Reconstruct the employee copy sealed by peer-review-v2, including its wording and original positions."""

from hashlib import sha256

from payment_history import canonical
from payment_review_sources import Originals, period_hold_lines


MATERIALS = {
    "F08": "请补交能对应本项费用的票据或项目明细。",
    "F09": "请核实本笔分配与票面金额的差异，更正申报或补交凭证。",
    "F10": "请补交覆盖本项费用申报服务期间的合同或变更依据。",
    "F12": "请核实本项费用的申报类别，并提供相应的票面项目依据。",
    "F13": "请补交本项费用属于合同交付范围的依据。",
    "F14": "请补交本项目的验收依据。",
}


def sources_for(originals, finding, expense, row):
    rule = finding["rule"]
    if rule == "F10":
        sources = period_hold_lines(originals, finding, row)
    else:
        sources = originals.expense(expense, finding)
        if rule == "F13":
            sources = [s for s in sources if s["section"] == "clause"]
        elif rule == "F14":
            sections = {"subject", "result", "note", "stage", "table_header", "table_issue", "table_opinion"}
            sources = [s for s in sources if s["section"] in sections]
    # Only submitted document positions travel with the return. Notes and other cases stay in Finance.
    fields = ("doc", "name", "page", "line", "quote", "ref", "kind", "section", "source_sha256", "page_sha256", "text_sha256")
    return [{**{k: s[k] for k in fields if k in s}, "rects": s.get("rects", [])} for s in sources]


def options(report, selected=None):
    if not report["graph"].get("payment_request"):
        return []
    originals = Originals(report)
    review = originals.expense_review
    members = {a["key"]: (line, a) for line in review["expense_lines"] for a in line["allocations"]}
    recipients = report["graph"]["payment_request"]["recipients"]
    result = []
    for f in report["findings"]:
        if f["status"] == "ok" or f["rule"] not in MATERIALS or selected is not None and f["id"] not in selected:
            continue
        keys = [key for key in f["evidence"] if key in members]
        if len(keys) != 1:
            continue
        expense = keys[0]
        line, part = members[expense]
        if f["id"] not in line["checks"]:
            continue
        requirement = MATERIALS[f["rule"]]
        if f.get("fee_acceptance", {}).get("state") == "failed":
            requirement = "请补交本项目整改后的合格复验记录。"
        recipient = recipients[int(part["row"])-1]
        result.append({"finding": f["id"], "rule": f["rule"], "expense": expense, "expense_line": line["number"],
                       "description": line["description"], "payee": part["name"], "amount": part["amount"],
                       "account_tail": recipient.get("account", "")[-4:], "reference": recipient.get("reference", ""),
                       "requirement": requirement, "sources": sources_for(originals, f, expense, part["row"])})
    return result


def select(report, checked, requested):
    if requested is None or requested == []:
        return []
    if (not isinstance(requested, list) or not all(isinstance(fid, str) for fid in requested)
            or len(requested) != len(set(requested)) or not set(requested).issubset(checked)):
        raise ValueError("补件事项须从本次已勾选的费用检查中选择。")
    candidates = {item["finding"]: item for item in options(report, set(requested))}
    if set(requested) != candidates.keys():
        raise ValueError("所选检查没有可发给提单人的费用补件事项。")
    return [candidates[fid] for fid in requested]


def digest(basis, items):
    return sha256(canonical({"basis": basis, "items": items})).hexdigest()
