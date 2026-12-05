"""Revision-bound navigation for submitted recipients and archived receipt evidence."""

import re
from collections import Counter, defaultdict

from payment_request import recipient_id


RECEIPT_KEY = r"(?:d[0-9]{2,8}|unit/d[0-9]{2,8}/p[1-9][0-9]{0,7})"
ROW_KEY = rf"(?:[1-9][0-9]?|100|{RECEIPT_KEY})"
RECEIPT_FIELDS = {
    "bank_receipt", "payer", "payee", "transfer_amount", "currency", "unit", "paid_on", "payment_designation",
}


def cited_facts(findings, facts, initial, *, included=None, excluded=()):
    refs = dict.fromkeys(initial)
    for finding in findings:
        for ref in finding["evidence"]:
            fact = facts.get(ref)
            if not fact:
                continue
            unit = fact.get("unit") or fact["doc"]
            if unit not in excluded and (included is None or unit in included):
                refs[ref] = None
    return list(refs)


def declared_rows(graph, findings, facts, request):
    recipients = [recipient_id(i + 1) for i in range(len(request["recipients"]))]
    known = set(recipients)
    checks = defaultdict(list)
    for finding in findings:
        if finding["rule"] == "I02":
            owners = {recipient_id(int(ref.split("/")[2])) for ref in finding["evidence"] if ref.startswith("payment/expense/")}
            for owner in owners.intersection(known):
                checks[owner].append(finding)
        if finding["rule"] in ("F02", "F03", "F04", "F05", "F06", "F07", "F08", "F09", "F10", "F11", "F12", "F13", "F14", "F17"):
            addressed = known.intersection(finding["evidence"])
            if len(addressed) == 1 or finding["rule"] == "F05":
                for recipient in addressed:
                    checks[recipient].append(finding)

    links = defaultdict(list)
    uses = Counter()
    for edge in graph["edges"]:
        if edge["type"] == "payment_contract_basis":
            links[edge["from"]].append(edge)
            uses[edge["to"]] += 1

    contracts = graph["documents_by_kind"].get("contract", [])
    acceptance = set(graph["documents_by_kind"].get("acceptance", ()))
    acceptance_pages = {f"{p['doc']}/p{p['page']}":p["unit"]
                        for p in graph.get("acceptance_reservation_sources", {}).get("pages", ())
                        if p["unit"] in acceptance and p["unit"] in (p["doc"], f"unit/{p['doc']}/p{p['page']}")}
    rows = []
    for i, recipient in enumerate(recipients, 1):
        terms, sources = [], []
        direct = checks[recipient]
        if len(links[recipient]) == 1:
            edge = links[recipient][0]
            contract = edge["to"]
            sources = [ref for ref in edge["evidence"] if ref in facts]
            if contracts == [contract] and uses[contract] == 1:
                terms = [f for f in findings if f["rule"] in ("H01", "H02", "H03", "H04") and contract in f.get("scope", ())]
        direct_refs = cited_facts(direct, facts, sources)
        units = {facts[ref].get("unit") or facts[ref]["doc"] for ref in direct_refs}
        row = {
            "key": str(i),
            "checks": [f["id"] for f in direct],
            "terms": [f["id"] for f in terms],
            "sources": sources,
            "facts": cited_facts(terms, facts, direct_refs, included=units),
        }
        pages = dict.fromkeys(ref for finding in direct if finding["rule"]=="F03"
                              for ref in finding["evidence"] if ref in acceptance_pages and acceptance_pages[ref] in finding.get("scope", ()))
        expense_pages = {f"{p['doc']}/p{p['page']}": p["unit"] for p in graph.get("payment_expense_sources", {}).get("pages", [])}
        period_pages = {f"{p['doc']}/p{p['page']}": p["unit"] for p in graph.get("payment_service_period_sources", {}).get("pages", [])}
        deadline_pages = {f"{p['doc']}/p{p['page']}": p["unit"] for p in graph.get("payment_planned_date_sources", {}).get("pages", [])}
        delivery_pages = {f"{p['doc']}/p{p['page']}": p["unit"] for p in graph.get("payment_delivery_scope", {}).get("pages", [])}
        fee_receipts = {f"{p['doc']}/p{p['page']}":p["unit"] for p in graph.get("payment_fee_acceptance",{}).get("pages",())}
        for f in direct:
            if f["rule"] == "F17":
                pages.update(dict.fromkeys(ref for ref in f["evidence"] if ref.split("/p")[0] in f["scope"]))
            if f["rule"]=="F14":
                pages.update(dict.fromkeys(ref for ref in f["evidence"] if ref in fee_receipts and fee_receipts[ref] in f["scope"]))
            if f["rule"]=="F13":
                pages.update(dict.fromkeys(ref for ref in f["evidence"] if delivery_pages.get(ref) in f["scope"] or expense_pages.get(ref) in f["scope"]))
            if f["rule"]=="F11":
                pages.update(dict.fromkeys(ref for ref in f["evidence"] if ref in deadline_pages and deadline_pages[ref] in f["scope"]))
            if f["rule"] in ("F08", "F09", "F12"):
                pages.update(dict.fromkeys(ref for ref in f["evidence"] if ref in expense_pages and expense_pages[ref] in f["scope"]))
            if f["rule"]=="F10":
                pages.update(dict.fromkeys(ref for ref in f["evidence"] if ref in period_pages and period_pages[ref] in f["scope"]))
        if pages:
            row["cited_pages"] = list(pages)
        rows.append(row)
    return rows


def receipt_rows(graph, findings, facts):
    units = graph.get("documents_by_kind", {}).get("bank_receipt", [])
    if not units:
        return []
    unit_ids = set(units)
    documents = {d["id"]: d for d in graph["documents"]}
    nodes = {n["id"]: n for n in graph["nodes"]}
    linked = {
        (edge["from"], edge["type"], ref) for edge in graph["edges"]
        if edge["type"] in RECEIPT_FIELDS for ref in edge["evidence"]
    }
    fields = defaultdict(list)
    for fact in graph["facts"]:
        unit = fact.get("unit") or fact["doc"]
        if unit in unit_ids and fact["field"] in RECEIPT_FIELDS:
            fields[unit, fact["field"]].append(fact)

    def sourced(fact):
        doc_id = fact["doc"]
        unit = fact.get("unit") or doc_id
        page_id = f"{doc_id}/p{fact['page']}"
        page = nodes.get(page_id, {})
        digest = documents.get(doc_id, {}).get("sha256")
        if unit != doc_id:
            section = nodes.get(unit, {})
            if (section.get("type"), section.get("source"), section.get("page")) != ("document_section", doc_id, fact["page"]):
                return False
        doc = nodes.get(doc_id, {})
        return (
            fact.get("status") in ("anchored", "confirmed")
            and fact["id"].startswith(page_id + "/")
            and doc.get("type") == "document" and digest and digest == doc.get("sha256") == fact.get("source_sha256")
            and page.get("type") == "page" and page.get("sha256") and page["sha256"] == fact.get("page_sha256")
            and (unit, fact["field"], fact["id"]) in linked
        )

    titles = {}
    for unit in units:
        candidates = fields[unit, "bank_receipt"]
        if candidates and re.fullmatch(RECEIPT_KEY, unit) and all(sourced(f) for f in candidates):
            positions = {(f["doc"], f["page"], (f.get("source_line") or {}).get("number") or f["id"]) for f in candidates}
            if len(positions) == 1:
                titles[unit] = candidates[0]["id"]

    title_owners = {f["id"]: unit for unit in units for f in fields[unit, "bank_receipt"]}
    checks = defaultdict(list)
    for finding in findings:
        if finding["rule"] == "H05":
            owners = {title_owners[ref] for ref in finding["evidence"] if ref in title_owners}
            if len(owners) == 1:
                unit = owners.pop()
                if unit in titles and unit_ids.intersection(finding.get("scope", ())) == {unit}:
                    checks[unit].append(finding)

    rows = []
    for unit, title in titles.items():
        field_refs = {}
        for field in sorted(RECEIPT_FIELDS - {"bank_receipt"}):
            candidates = fields[unit, field]
            if candidates and all(sourced(f) for f in candidates) and len({f["value"] for f in candidates}) == 1:
                field_refs[field] = candidates[0]["id"]
        rows.append({
            "key": unit,
            "title": title,
            "fields": field_refs,
            "checks": [f["id"] for f in checks[unit]],
            "facts": cited_facts(checks[unit], facts, [title, *field_refs.values()], excluded=unit_ids - {unit}),
        })
    return rows


def locations(report):
    graph = report["graph"]
    facts = {f["id"]: f for f in graph["facts"]}
    request = graph.get("payment_request")
    if request:
        return declared_rows(graph, report["findings"], facts, request)
    return receipt_rows(graph, report["findings"], facts)
