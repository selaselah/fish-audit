"""Validate locations for original return requirements and outstanding supplement checks."""

import re
from decimal import Decimal

from payment_review_sources import EXPENSE, FINDING

SOURCE = re.compile(r"(previous|current)\.([1-9][0-9]{0,4})")
LOCATION_FIELDS = {"recheck_basis", "recheck_finding", "recheck_return", "recheck_origin", "recheck_source"}


def valid_link(params):
    fields = {"rev", "quality_tab", "recheck_basis"}
    original = "recheck_return" in params or "recheck_origin" in params
    if original:
        fields.update({"recheck_return", "recheck_origin"})
        origin = EXPENSE.fullmatch(params.get("recheck_origin", ""))
        if not origin or int(origin[1]) > 100:
            return False
        if "recheck_source" in params:
            fields.add("recheck_source")
            if not SOURCE.fullmatch(params["recheck_source"]):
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


def return_location(report, ident, origin, expense=None, source=None):
    prior = report.get("supplement") or {}
    if not prior.get("report_hash") or not prior.get("signoff_hash"):
        return None
    matches = []
    for change in changes(prior):
        old = change.get("returned") or change["target"]
        if old["finding"] == ident and old["expense"] == origin:
            matches.append(change)
    if len(matches) != 1:
        return None
    change = matches[0]
    original = change.get("returned") or change["target"]
    current = change.get("expense") or (change.get("current") or {}).get("expense")
    if expense is not None and (change["state"] not in {"matched", "unchecked"} or expense != current):
        return None
    if source is None:
        return original, None
    selected = SOURCE.fullmatch(source)
    if not selected:
        return None
    sources = original.get("sources", [])
    if selected[1] == "current":
        if change["state"] != "matched" or not any(f["id"] == change.get("finding") and f["rule"] == original["rule"]
                and f["status"] == change.get("status") and current in f["evidence"] for f in report["findings"]):
            return None
        sources = change.get("sources", [])
    index = int(selected[2]) - 1
    return (original, sources[index]) if index < len(sources) else None


def source_label(prior, revision, original, source, side):
    if side == 'previous':
        follow = prior.get('return_items_followup') or prior.get('peer_return_followup') or {}
        edition = f"退回时 R{follow.get('source_rev', prior['rev'])}"
    else:
        edition = f"本次 R{revision}"
    sheet = source.get('worksheet')
    if sheet:
        cells = ' / '.join(sheet[k] for k in ('payee', 'amount', 'project') if sheet.get(k))
        place = ' · '.join(filter(None, (sheet['name'], cells)))
    else:
        place = f"第 {source['page']} 页" + (f"第 {source['line']} 行" if source.get('line') else '')
    amount = f"¥{Decimal(original['amount']):,.2f}" if original.get('amount') is not None else ''
    label = ' · '.join(filter(None, (original.get('description'), amount, edition, source.get('name') or source['doc'], place)))
    label = ''.join(c if c.isprintable() else ' ' for c in label)
    return label if len(label) <= 96 else label[:65] + '…' + label[-30:]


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
