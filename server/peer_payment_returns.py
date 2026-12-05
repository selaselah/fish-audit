"""Reconstruct the employee's signed payment return items and their original document positions."""

from decimal import Decimal
from hashlib import sha256

from payment_history import canonical
from payment_batch import INVOICE_RETURN_SINCE
from payment_expenses import shared_row_note
from payment_delivery_scope import KEY as DELIVERY_SOURCES, line_key
from payment_fee_acceptance import identity_requirement
from payment_review_sources import Originals, period_hold_lines


ITEMS = "expense_items"
MATERIALS = {
    "I02": "请说明这张发票用于本笔分配的原因，并提供相应的分摊、分期或重新申报依据。",
    "F08": "请补交能对应本项费用的票据或项目明细。",
    "F09": "请核实本笔分配与票面金额的差异，更正申报或补交凭证。",
    "F10": "请补交覆盖本项费用申报服务期间的合同或变更依据。",
    "F12": "请核实本项费用的申报类别，并提供相应的票面项目依据。",
    "F13": "请补交本项费用属于合同交付范围的依据。",
    "F14": "请补交本项目的验收依据。",
    "F17": "请核实清单的收款人和金额，更正申报或补交对应的具名清单。",
}


def invoice_sources(originals, finding, expense):
    """Follow the accepted, allocation-specific F08 back to this submission's invoice."""
    numbers = finding.get("invoice_lookup", {}).get("number", {}).get("facts", [])
    bound = [f for f in originals.report["findings"] if f["rule"] == "F08" and f["status"] == "ok"
             and expense in f["evidence"] and len(f["scope"]) == 1]
    if len(bound) != 1:
        return []
    check, = bound
    facts = [originals.facts[n] for n in numbers if n in check["evidence"] and n in finding["evidence"]
             and n in originals.facts and (originals.facts[n].get("unit") or originals.facts[n]["doc"]) == check["scope"][0]]
    if len(facts) != 1:
        return []
    number, = facts
    page = f"{number['doc']}/p{number['page']}"
    choices = originals.choices(check)
    source = choices.get(("", number["id"])) or choices.get(("", page))
    if not source or any(number.get(k) != source[k] for k in ("source_sha256", "page_sha256")):
        return []
    position = {**source, "section": "invoice_number"}
    if source["kind"] == "field":
        position["rects"] = number["source_line"]["rects"]
    rects = originals.graph.get(DELIVERY_SOURCES, {}).get("invoice_rects", {})
    rows = [{**s, "source_finding": check["id"], "rects": rects.get(line_key(s, s), [])} for s in choices.values()
            if s.get("expense") == expense and s["kind"] == "expense_line"]
    return [position, *rows]


def sources_for(originals, finding, expense, row):
    rule = finding["rule"]
    if rule == "I02":
        sources = invoice_sources(originals, finding, expense)
    elif rule == "F10":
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
              "source_sha256", "page_sha256", "text_sha256", "source_finding")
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
        keys = list(dict.fromkeys(key for key in f["evidence"] if key in members))
        if f["rule"] == "I02":
            if report.get("policy", {}).get("version", "") < INVOICE_RETURN_SINCE:
                continue
            comparisons_found = {c["comparison"] for c in f.get("invoice_lookup", {}).get("candidates", []) if c["id"] in f["evidence"]}
            if not comparisons_found & {"same", "uncertain"}:
                continue
            requirement = MATERIALS["I02"] if "same" in comparisons_found else "请补交能核对发票代码和票据归属的凭证，并说明本笔分配的申报情况。"
        elif len(keys) != 1:
            continue
        else:
            requirement = MATERIALS[f["rule"]]
        for expense in keys:
            line, part = members[expense]
            if f["id"] not in line["checks"]:
                continue
            sources = sources_for(originals, f, expense, part["row"])
            if f["rule"] == "I02" and not sources:
                continue
            note = material_requirement(f, requirement, sources, comparisons.get(expense))
            recipient = recipients[int(part["row"])-1]
            result.append({"finding": f["id"], "rule": f["rule"], "expense": expense, "expense_line": line["number"],
                           "description": line["description"], "payee": part["name"], "amount": part["amount"],
                           "account_tail": recipient.get("account", "")[-4:], "reference": recipient.get("reference", ""),
                           "requirement": note, "sources": sources})
    return result


def material_requirement(f, requirement, sources, comparison):
    if f["rule"] == "F09" and f.get("shared_invoice"):
        requirement = shared_row_note(f["shared_invoice"]) + "请逐笔说明分摊或更正申报，并补交对应凭证。"
    if f["rule"] == "F09" and f["status"] == "issue" and sources and comparison:
        difference = Decimal(comparison["difference"])
        if difference:
            direction = "高出" if difference > 0 else "低于"
            return (f"票面 {Decimal(comparison['invoice_amount']):,.2f} 元，申报{direction}票面 {abs(difference):,.2f} 元。"
                    "请核实申报或补交凭证。")
    if f["rule"] == "F17" and f["status"] == "issue" and sources:
        delta = Decimal(f["roster"]["difference"])
        return (f"清单 {Decimal(f['roster']['amount']):,.2f} 元，申报{'高出' if delta > 0 else '低于'}清单 {abs(delta):,.2f} 元。"
                "请核实申报或补交对应的具名清单。")
    if questions := f.get("fee_acceptance", {}).get("identity_questions"):
        return identity_requirement(questions)
    if f.get("fee_acceptance", {}).get("state") == "failed":
        return "请补交本项目整改后的合格复验记录。"
    return requirement


def selector(item):
    return {"finding": item["finding"], "expense": item["expense"]} if item["rule"] == "I02" else item["finding"]


def selection_key(value):
    if isinstance(value, str):
        return value, None
    if isinstance(value, dict) and set(value) == {"finding", "expense"} and all(isinstance(v, str) for v in value.values()):
        return value["finding"], value["expense"]
    raise ValueError("请选择本版检查及其对应的收款分配。")


def select(report, checked, requested):
    if requested is None or requested == []:
        return []
    if not isinstance(requested, list):
        raise ValueError("请逐项选择补件事项。")
    keys = [selection_key(value) for value in requested]
    findings = {fid for fid, _ in keys}
    if len(keys) != len(set(keys)) or checked is not None and not findings.issubset(checked):
        raise ValueError("请从本次费用检查中逐项选择补件事项。")
    # The signed peer-review-v2 copy retains the wording originally sent to its employee.
    candidates = {selection_key(selector(item)): item for item in options(report, findings, include_difference=checked is None)}
    wanted = set(keys)
    if not wanted.issubset(candidates):
        raise ValueError("所选检查没有可发给提单人的费用补件事项。")
    return [item for key, item in candidates.items() if key in wanted] if checked is None else [candidates[key] for key in keys]


def digest(basis, items):
    return sha256(canonical({"basis": basis, "items": items})).hexdigest()


def signed_items(report, signoff):
    target = signoff.get("return_target") or {}
    if target.get("kind") == ITEMS:
        return target["items"]
    if signoff.get("return_items_sha256"):
        return report.get("peer_review", {}).get("return_items", [])
    return []
