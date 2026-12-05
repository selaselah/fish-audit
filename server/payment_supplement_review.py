"""Validate locations for original return requirements and outstanding supplement checks."""

import re

from payment_review_sources import EXPENSE, FINDING

LOCATION_FIELDS = {"recheck_basis", "recheck_finding", "recheck_return", "recheck_origin"}


def valid_link(params):
    fields = {"rev", "quality_tab", "recheck_basis"}
    original = "recheck_return" in params or "recheck_origin" in params
    if original:
        fields.update({"recheck_return", "recheck_origin"})
        origin = EXPENSE.fullmatch(params.get("recheck_origin", ""))
        if not origin or int(origin[1]) > 100:
            return False
    else:
        fields.add("recheck_finding")
    if (set(params) not in (fields, fields | {"payrow", "quality_fee"})
            or params.get("quality_tab") != "rules"
            or not re.fullmatch(r"[1-9][0-9]{0,8}", str(params.get("rev", "")))
            or not re.fullmatch(r"[a-f0-9]{64}", params.get("recheck_basis", ""))
            or not FINDING.fullmatch(params.get("recheck_return" if original else "recheck_finding", ""))):
        return False
    if "payrow" not in params:
        return True
    fee = EXPENSE.fullmatch(params["quality_fee"])
    return bool(fee and fee[1] == params["payrow"] and int(fee[1]) <= 100)


def changes(prior):
    follow = prior.get("return_items_followup") or prior.get("peer_return_followup") or {}
    return follow.get("items") or ([prior["expense_followup"]] if prior.get("expense_followup") else [])


def includes_return(report, ident, origin, expense=None):
    prior = report.get("supplement") or {}
    if not prior.get("report_hash") or not prior.get("signoff_hash"):
        return False
    matches = []
    for change in changes(prior):
        old = change.get("returned") or change["target"]
        if old["finding"] == ident and old["expense"] == origin:
            matches.append(change)
    if len(matches) != 1:
        return False
    change = matches[0]
    if expense is None:
        return True
    current = change.get("expense") or (change.get("current") or {}).get("expense")
    return change["state"] in {"matched", "unchecked"} and expense == current


def includes(report, ident, expense=None):
    records = changes(report.get("supplement") or {})
    finding = next((f for f in report["findings"] if f["id"] == ident), None)
    if not records or not finding or finding["status"] not in {"issue", "risk", "missing"}:
        return False
    members = {ref for ref in finding["evidence"] if EXPENSE.fullmatch(ref)}
    covered = set()
    for change in records:
        key = change.get("expense") or (change.get("current") or {}).get("expense")
        old = change.get("returned") or change.get("target") or {}
        if (change["state"] == "matched" and change["finding"] == ident and old.get("rule") == finding["rule"]
                and change["status"] == finding["status"] and key in members):
            covered.add(key)
    remaining = members - covered
    if expense is not None:
        return expense in remaining
    return not covered or bool(remaining)
