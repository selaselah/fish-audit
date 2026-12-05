"""Reconstruct the employee's signed payment return items and their original document positions."""

from decimal import Decimal
from hashlib import sha256

from payment_history import canonical
from payment_expenses import shared_row_note
from payment_fee_acceptance import identity_requirement
from payment_review_sources import Originals, period_hold_lines


ITEMS = "expense_items"
MATERIALS = {
    "F08": "请补交能对应本项费用的票据或项目明细。",
    "F09": "请核实本笔分配与票面金额的差异，更正申报或补交凭证。",
    "F10": "请补交覆盖本项费用申报服务期间的合同或变更依据。",
    "F12": "请核实本项费用的申报类别，并提供相应的票面项目依据。",
    "F13": "请补交本项费用属于合同交付范围的依据。",
    "F14": "请补交本项目的验收依据。",
    "F17": "请核实清单的收款人和金额，更正申报或补交对应的具名清单。",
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
            sections = {"subject", "result", "note", "stage", "table_header", "table_issue", "table_opinion", "identity_row"}
            sources = [s for s in sources if s["section"] in sections]
    # Only submitted document positions travel with the return. Notes and other cases stay in Finance.
    fields = ("doc", "name", "page", "line", "quote", "ref", "kind", "section", "worksheet", "identity_question",
              "source_sha256", "page_sha256", "text_sha256")
    return [{**{k: s[k] for k in fields if k in s}, "rects": s.get("rects", [])} for s in sources]


def options(report, selected=None, *, include_difference=False):
    if not report["graph"].get("payment_request"):
        return []
    originals = Originals(report)
    review = originals.expense_review
    members = {a["key"]: (line, a) for line in review["expense_lines"] for a in line["allocations"]}
    comparisons = {fee["key"]: fee["comparison"] for group in review["groups"] for fee in group["lines"]
                   if "comparison" in fee} if include_difference else {}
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
        sources = sources_for(originals, f, expense, part["row"])
        if f["rule"] == "F09" and f.get("shared_invoice"):
            requirement = shared_row_note(f["shared_invoice"]) + "请逐笔说明分摊或更正申报，并补交对应凭证。"
        if f["rule"] == "F09" and f["status"] == "issue" and sources and expense in comparisons:
            comparison = comparisons[expense]
            difference = Decimal(comparison["difference"])
            if difference:
                direction = "高出" if difference > 0 else "低于"
                requirement = (f"票面 {Decimal(comparison['invoice_amount']):,.2f} 元，申报{direction}票面 {abs(difference):,.2f} 元。"
                               "请核实申报或补交凭证。")
        if f["rule"] == "F17" and f["status"] == "issue" and sources:
            delta = Decimal(f["roster"]["difference"])
            requirement = (f"清单 {Decimal(f['roster']['amount']):,.2f} 元，申报{'高出' if delta > 0 else '低于'}清单 {abs(delta):,.2f} 元。"
                           "请核实申报或补交对应的具名清单。")
        if f.get("fee_acceptance", {}).get("state") == "failed":
            requirement = "请补交本项目整改后的合格复验记录。"
        if questions := f.get("fee_acceptance", {}).get("identity_questions"):
            requirement = identity_requirement(questions)
        recipient = recipients[int(part["row"])-1]
        result.append({"finding": f["id"], "rule": f["rule"], "expense": expense, "expense_line": line["number"],
                       "description": line["description"], "payee": part["name"], "amount": part["amount"],
                       "account_tail": recipient.get("account", "")[-4:], "reference": recipient.get("reference", ""),
                       "requirement": requirement, "sources": sources})
    return result


def select(report, checked, requested):
    if requested is None or requested == []:
        return []
    if (not isinstance(requested, list) or not all(isinstance(fid, str) for fid in requested)
            or len(requested) != len(set(requested)) or checked is not None and not set(requested).issubset(checked)):
        raise ValueError("请从本次费用检查中逐项选择补件事项。")
    # The signed peer-review-v2 copy retains the wording originally sent to its employee.
    candidates = {item["finding"]: item for item in options(report, set(requested), include_difference=checked is None)}
    if set(requested) != candidates.keys():
        raise ValueError("所选检查没有可发给提单人的费用补件事项。")
    return list(candidates.values()) if checked is None else [candidates[fid] for fid in requested]


def digest(basis, items):
    return sha256(canonical({"basis": basis, "items": items})).hexdigest()


def signed_items(report, signoff):
    target = signoff.get("return_target") or {}
    if target.get("kind") == ITEMS:
        return target["items"]
    if signoff.get("return_items_sha256"):
        return report.get("peer_review", {}).get("return_items", [])
    return []
