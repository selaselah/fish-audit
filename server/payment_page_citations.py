"""Trace a physical payment page back to the checks that cited it in an issued workpaper."""

from collections import defaultdict

from config import CaseError
from payment_review_sources import period_hold_lines
from payment_review_log import source as issued_source
from payment_review_sources import Originals, verify_files


def scopes(hierarchy):
    """Keep the declared expense and allocation distinct from checks shared by recipients."""
    members = {allocation["key"]: (line, allocation) for line in hierarchy["expense_lines"]
               for allocation in line["allocations"]}
    owners = {}
    shared = defaultdict(list)
    for group in hierarchy["groups"]:
        for fee in group["lines"]:
            line, part = members[fee["key"]]
            owner = {"kind": "allocation", "expense": fee["key"], "number": line["number"],
                     "description": line["description"], "payee": part["name"], "row": part["row"], "amount": part["amount"]}
            for fid in fee["checks"]:
                owners[fid] = (fee["key"], owner)
        for fid in group["checks"]:
            shared[fid].append({"row": group["row"], "name": group["name"]})
    for fid, recipients in shared.items():
        owners[fid] = (tuple(r["row"] for r in recipients), {"kind": "shared", "recipients": recipients})
    return owners


def issued_originals(store, case_id, rev, basis):
    bundle = store.report(case_id, rev)
    if bundle["sha256"] != basis:
        raise CaseError("本页引用与所选底稿的版本摘要不符。", 409)
    source_rev, source_hash = issued_source(bundle)
    if source_rev != rev:
        bundle = store.report(case_id, source_rev)
        if bundle["sha256"] != source_hash:
            raise CaseError("复核签收所据原底稿的摘要不一致。", 409)
    report = bundle["report"]
    if not report["graph"].get("payment_request"):
        raise CaseError("该版底稿没有付款申请。", 404)
    return Originals(report), source_rev, source_hash


def finding_sources(originals, finding, owner):
    allowed = list(originals.choices(finding).values())
    if finding["rule"] in {"F10", "F11"}:
        row = owner.get("row") if finding["rule"] == "F10" else finding["planned_date"]["recipient"].rsplit("/", 1)[-1]
        if row:
            allowed.extend(period_hold_lines(originals, finding, row))
    return allowed


def page_citations(store, case_id, rev, doc, page, basis):
    originals, source_rev, source_hash = issued_originals(store, case_id, rev, basis)
    page_ref = f"{doc}/p{page}"
    if doc not in originals.docs or page_ref not in originals.nodes:
        raise CaseError("所选版次没有这张原页。", 404)
    physical = originals.page(doc, page)
    evidence = {f["id"] for f in originals.facts.values() if (f["doc"], f["page"]) == (doc, page)}
    evidence.add(page_ref)
    owners = scopes(originals.expense_review)
    groups = {}
    verify = [physical]
    for finding in originals.report["findings"]:
        if evidence.isdisjoint(finding["evidence"]):
            continue
        group_id, owner = owners.get(finding["id"], ("payment", {"kind": "payment"}))
        cited = [s for s in finding_sources(originals, finding, owner) if (s["doc"], s["page"]) == (doc, page)]
        if any("line" in s for s in cited):
            cited = [s for s in cited if s["kind"] != "page"]
        for s in cited:
            group = groups.setdefault(group_id, {**owner, "sources": {}})
            # One physical row can support different rules through different archived references.
            position = {k: s[k] for k in ("line", "quote", "worksheet") if k in s}
            point = group["sources"].setdefault(s.get("line"), {**position, "uses": []})
            link = {k: s[k] for k in ("kind", "ref", "payrow", "expense", "label", "section") if k in s}
            point["uses"].append({**link, "finding": finding["id"]})
            verify.append(s)
    with store.connect() as db:
        db.execute("BEGIN")
        verify_files(db, store.files / case_id, case_id, originals.graph, verify)
    ordered = sorted(groups.values(), key=lambda g: ({"allocation": 0, "shared": 1, "payment": 2}[g["kind"]],
                                                      g.get("number", 0), int(g.get("row", 0))))
    return {"rev": rev, "basis": basis, "source_rev": source_rev, "source_basis": source_hash,
            "doc": doc, "name": physical["name"], "page": page,
            "source_sha256": physical["source_sha256"], "page_sha256": physical["page_sha256"],
            "groups": [{**g, "sources": list(g["sources"].values())} for g in ordered]}
