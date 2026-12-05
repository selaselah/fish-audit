"""Locate issued checks in the documents that the submitter assigned to a payment scope."""

from config import CaseError
from payment_page_citations import finding_sources, issued_originals, scopes
from payment_review_sources import verify_files


def relevant_documents(originals, line_number, expense, payrow):
    hierarchy = originals.expense_review
    lines = {line["number"]: line["allocations"] for line in hierarchy["expense_lines"]}
    members = {part["key"]: part["row"] for allocations in lines.values() for part in allocations}
    if line_number is not None:
        if line_number not in lines:
            raise CaseError("本版没有这条费用。", 404)
        visible = {part["key"] for part in lines[line_number]}
        if expense:
            if expense not in visible:
                raise CaseError("这笔收款分配不属于所选费用。", 404)
            visible = {expense}
    elif payrow is not None:
        if payrow not in {g["row"] for g in hierarchy["groups"]}:
            raise CaseError("本版没有这个收款行。", 404)
        visible = {k for k, row in members.items() if row == payrow}
    else:
        visible = set(members)
    whole = line_number is None and payrow is None
    result = {}
    request = originals.graph["payment_request"]
    for declaration in request.get("attachment_uses", []):
        doc = declaration["doc"]
        if (originals.docs.get(doc) or {}).get("sha256") != declaration["sha256"]:
            raise CaseError("申报用途与该版归档原件的摘要不一致。", 409)
        assigned = set()
        for target in declaration["targets"]:
            options = lines[target["expense"]]
            if "allocation" in target:
                assigned.add(options[target["allocation"] - 1]["key"])
            else:
                assigned.update(part["key"] for part in options)
        direct = visible.intersection(assigned)
        if direct:
            result[doc] = (direct, {members[k] for k in direct})
        elif whole and not declaration["targets"]:
            result[doc] = (visible, {g["row"] for g in hierarchy["groups"]})
    return result


def within_scope(owner, binding):
    members, rows = binding
    if owner["kind"] == "allocation":
        return owner["expense"] in members
    if owner["kind"] == "shared":
        return any(recipient["row"] in rows for recipient in owner["recipients"])
    return True


def reading_order(owner, finding, source):
    scope = {"allocation": 0, "shared": 1, "payment": 2}[owner["kind"]]
    section = source.get("section")
    if source["kind"] in {"expense_line", "period_line"} or section in {"roster_row", "table_issue", "table_opinion", "clause", "subject", "identity_row", "result", "note"}:
        position = 0
    elif source["kind"] in {"delivery_scope_line", "fee_acceptance_line"} and section != "table_header":
        position = 1
    else:
        position = {"field": 2, "page": 4}.get(source["kind"], 3)
    status = {"issue": 0, "risk": 1, "missing": 2, "ok": 3}[finding["status"]]
    return scope, position, status, source["page"], source.get("line", 0), finding["id"]


def declared_citations(store, case_id, rev, basis, *, line_number=None, expense=None, payrow=None):
    originals, source_rev, source_hash = issued_originals(store, case_id, rev, basis)
    bindings = relevant_documents(originals, line_number, expense, payrow)
    per_page = {doc: {} for doc in bindings}
    owners = scopes(originals.expense_review)
    evidence = {f["id"]: f["doc"] for f in originals.facts.values() if f["doc"] in bindings}
    evidence.update({key: key.split("/")[0] for key, node in originals.nodes.items()
                     if node["type"] == "page" and key.split("/")[0] in bindings})
    for finding in originals.report["findings"]:
        owner = owners.get(finding["id"], (None, {"kind": "payment"}))[1]
        cited_docs = {evidence[ref] for ref in finding["evidence"] if ref in evidence}
        allowed = {doc for doc in cited_docs if within_scope(owner, bindings[doc])}
        if not allowed:
            continue
        for source in finding_sources(originals, finding, owner):
            doc, page = source["doc"], source["page"]
            if doc not in allowed:
                continue
            order = reading_order(owner, finding, source)
            current = per_page[doc].get(page)
            if current is None or order < current[0]:
                per_page[doc][page] = (order, source, finding["id"], owner)
    files, verification = [], []
    for doc, pages in per_page.items():
        positions = []
        for _, source, fid, owner in sorted(pages.values(), key=lambda entry: entry[0]):
            position = {key: source[key] for key in ("page", "page_sha256", "kind", "ref", "line", "label", "rects", "expense", "payrow", "worksheet")
                        if key in source}
            positions.append({**position, "finding": fid, "owner": owner})
            verification.append(source)
        if not positions:
            verification.append(originals.page(doc, 1))
        files.append({"doc": doc, "sha256": originals.docs[doc]["sha256"], "positions": positions})
    with store.connect() as db:
        db.execute("BEGIN")
        verify_files(db, store.files / case_id, case_id, originals.graph, verification)
    return {"rev": rev, "basis": basis, "source_rev": source_rev, "source_basis": source_hash,
            "expense_line": line_number, "expense": expense, "payrow": payrow, "files": files}
