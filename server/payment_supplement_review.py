"""Validate a finance walkthrough link to an outstanding check on the issued supplement."""

import re

from payment_review_sources import EXPENSE, FINDING


def valid_link(params):
    fields = {"rev", "quality_tab", "recheck_basis", "recheck_finding"}
    if (set(params) not in (fields, fields | {"payrow", "quality_fee"})
            or params.get("quality_tab") != "rules"
            or not re.fullmatch(r"[1-9][0-9]{0,8}", str(params.get("rev", "")))
            or not re.fullmatch(r"[a-f0-9]{64}", params.get("recheck_basis", ""))
            or not FINDING.fullmatch(params.get("recheck_finding", ""))):
        return False
    if "payrow" not in params:
        return True
    fee = EXPENSE.fullmatch(params["quality_fee"])
    return bool(fee and fee[1] == params["payrow"] and int(fee[1]) <= 100)


def includes(report, ident, expense=None):
    prior = report.get("supplement") or {}
    follow = prior.get("return_items_followup") or prior.get("peer_return_followup") or {}
    changes = follow.get("items") or ([prior["expense_followup"]] if prior.get("expense_followup") else [])
    finding = next((f for f in report["findings"] if f["id"] == ident), None)
    if not changes or not finding or finding["status"] not in {"issue", "risk", "missing"}:
        return False
    members = {ref for ref in finding["evidence"] if EXPENSE.fullmatch(ref)}
    covered = set()
    for change in changes:
        key = change.get("expense") or (change.get("current") or {}).get("expense")
        old = change.get("returned") or change.get("target") or {}
        if (change["state"] == "matched" and change["finding"] == ident and old.get("rule") == finding["rule"]
                and change["status"] == finding["status"] and key in members):
            covered.add(key)
    remaining = members - covered
    if expense is not None:
        return expense in remaining
    return not covered or bool(remaining)
