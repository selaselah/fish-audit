"""Locate a printed invoice number for a human reviewing an unresolved expense."""

from collections import Counter
from dataclasses import dataclass, field
import hashlib
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from advance_guarantee import rectangles
from config import CaseError
from documents import prepare
from field_sources import FieldSources
from invoice_identity import InvoiceIdentities
import payment_expenses as expenses
import payment_delivery_scope as delivery_scope
import payment_fee_acceptance as fee_acceptance
from payment_field_history import DIGEST, reading
from payment_identity import PaymentIdentities, literal
from payment_request import checksum
from payment_review_sources import EXPENSE
from quality_references import incomplete_number

FINDING = re.compile(r"F(?:08|12)-[1-9][0-9]{0,7}")
COMPLETE = re.compile(r"(?:[0-9]{8}|[0-9]{20})")
LABEL = re.compile(r"([^:：]+)[:：]\s*(.*?)\s*")
PARAMS = {"basis", "expense", "finding"}
LINK_FIELDS = {"invoice_basis": DIGEST, "invoice_fee": EXPENSE, "invoice_finding": FINDING,
               "invoice_tab": re.compile(r"attention|rules|guidance")}


def link_params(data):
    if any(not isinstance(data.get(k), str) or not pattern.fullmatch(data[k]) for k,pattern in LINK_FIELDS.items()):
        raise CaseError("请选择同版费用、质检项和票号原文。", 400)
    return {"basis": data["invoice_basis"], "expense": data["invoice_fee"], "finding": data["invoice_finding"]}


def inconsistent():
    return CaseError("发票核对所据底稿、原件或页图不一致，请核对原始资料。", 409)


def check_request(db, case_id, expected):
    row = db.execute("SELECT payment_request FROM cases WHERE id=?", (case_id,)).fetchone()
    try:
        if not row or checksum(json.loads(row[0])) != expected:
            raise inconsistent()
    except (TypeError, ValueError) as error:
        raise inconsistent() from error


@dataclass
class InvoiceSources(FieldSources):
    layouts: dict = field(default_factory=dict)
    application_hash: str = ""
    scope_guard: FieldSources | None = None

    def guard(self, db):
        super().guard(db)
        if self.scope_guard:
            self.scope_guard.guard(db)
        check_request(db, self.case_id, self.application_hash)
        try:
            for (doc,n), original in self.layouts.items():
                row = db.execute("SELECT layer FROM pages WHERE case_id=? AND doc=? AND number=?", (self.case_id,doc,n)).fetchone()
                if not row or json.loads(row[0]) != original:
                    raise inconsistent()
        except (TypeError, ValueError) as error:
            raise inconsistent() from error


def scoped_request(report, key, finding_id):
    graph = report["graph"]
    request = graph.get("payment_request") or {}
    row, number = map(int, key.split("/")[2:])
    parent = f"payment/recipient/{row}"
    try:
        recipient = request.get("recipients", [])[row - 1]
        item = recipient.get("expenses", [])[number - 1]
    except IndexError:
        raise CaseError("本版没有所选费用行。", 404) from None

    def belongs(f):
        return {r for r in f["evidence"] if r.startswith(("payment/expense/", "payment/recipient/"))} == {key, parent}

    choices = [f for f in report["findings"] if f["id"] == finding_id and belongs(f)]
    projects = [f for f in report["findings"] if f["rule"] == "F08" and belongs(f)]
    if (len(choices) != 1 or len(projects) != 1 or projects[0]["status"] != "missing"
            or choices[0]["status"] != "missing" or choices[0]["rule"] != finding_id.split("-")[0]):
        raise CaseError("所选费用和待核检查未对应到同一版底稿。", 404)
    if choices[0]["rule"] == "F12":
        category = choices[0].get("fee_category") or {}
        if (category.get("expense"), category.get("recipient"), category.get("origin")) != (key, parent, None):
            raise CaseError("此费用类别检查没有待核的票号关联。", 404)
    return request, recipient, item


def printed_value(quote):
    match = LABEL.fullmatch(quote.strip())
    if match and literal(match[1]) in expenses.LABELS["invoice_id"]:
        return match[2]
    return None


def checked_texts(db, case_id, graph, pages, nodes, inventory):
    texts = {}
    for p in pages:
        doc, n = p["doc"], p["page"]
        saved = db.execute("SELECT text FROM pages WHERE case_id=? AND doc=? AND number=?", (case_id, doc, n)).fetchone()
        node = nodes[f"{doc}/p{n}"]
        if not saved or not isinstance(saved[0], str) or hashlib.sha256(saved[0].encode()).hexdigest() != node.get("text_sha256"):
            raise inconsistent()
        inventory.text_hashes[doc,n] = node["text_sha256"]
        texts[doc,n] = saved[0]
    try:
        expenses.verify_sources(graph, lambda doc,n: texts[doc,n])
    except ValueError as error:
        raise inconsistent() from error
    return texts


def printed_numbers(pages, texts, inventory):
    lines = []
    for page in pages:
        address = page["doc"], page["page"]
        for line, quote in enumerate(texts[address].splitlines(), 1):
            if any(label in quote for label in expenses.LABELS["invoice_id"]) and incomplete_number(quote):
                return None
            value = printed_value(quote)
            if value is not None:
                lines.append({**page, "line": line, "quote": quote, "value": value, "text_sha256": inventory.text_hashes[address]})
    return lines


def original_page(folder, doc, source, expected_text):
    try:
        raw = (folder / doc["id"] / ("original" + doc["ext"])).read_bytes()
    except OSError as error:
        raise inconsistent() from error
    if hashlib.sha256(raw).hexdigest() != source["source_sha256"]:
        raise inconsistent()
    with TemporaryDirectory() as directory:
        original = Path(directory) / ("original" + doc["ext"])
        original.write_bytes(raw)
        rendered = prepare(original, doc["pages"], save_images=False)
    if len(rendered) != doc["pages"]:
        raise inconsistent()
    page = rendered[source["page"] - 1]
    if (page["number"] != source["page"] or page["sha256"] != source["page_sha256"] or page["layer"]["type"] != "text"
            or page["layer"].get("clause_text_only") is not True
            or page["text"] != expected_text):
        raise inconsistent()
    return page


def only_scope_annexes(db,case_id,report,expense,units):
    """A linked annex can leave the invoice search only when its entire body is accounted for."""
    graph=report["graph"]
    finding=next((f for f in report["findings"] if f["rule"]=="F13" and f["delivery_scope"]["expense"]==expense),None)
    if not finding or not units.issubset(finding["delivery_scope"]["annexes"]):
        return False
    pages=graph[delivery_scope.KEY]["pages"]
    docs={d["id"]:d for d in graph["documents"]}
    for unit in units:
        doc=docs.get(unit,{})
        records=[p for p in pages if p["unit"]==unit]
        if doc.get("ext")!=".pdf" or doc["pages"]!=1 or len(records)!=1 or not records[0]["complete"]:
            return False
        stored=db.execute("SELECT text FROM pages WHERE case_id=? AND doc=? AND number=1",(case_id,unit)).fetchone()
        if not stored or not isinstance(stored[0],str):
            raise inconsistent()
        texts=[literal(s) for s in stored[0].splitlines() if s.strip()]
        titles=[i for i,s in enumerate(texts) if s in delivery_scope.ANNEX_TITLES]
        if len(titles)!=1 or any(re.search(r"发票|票号|票据|收据|税额|税率|价税|含税金额|invoice|[0-9]{8}|[*•●■□…]",s,re.I) for s in texts):
            return False
        head=titles[0]
        if head>1 or any(not re.fullmatch(r"[\u3400-\u9fffA-Za-z ·()（）]{1,100}",s) for s in texts[:head]):
            return False
        allowed={"buyer","seller","contract_id","parent","annex_id","include","exclude"}
        if any(delivery_scope.labelled(s,())[0] not in allowed for s in texts[head+1:]):
            return False
    return True


def known_payment_attachments(db,case_id,report,expense,units):
    graph=report["graph"]
    unclassified=set(units)
    receipt=next((f["fee_acceptance"] for f in report["findings"] if f["rule"]=="F14" and f["fee_acceptance"]["expense"]==expense),{})
    docs={d["id"]:d for d in graph["documents"]}
    for unit in unclassified.intersection(receipt.get("receipts",())):
        pages=[p for p in graph[fee_acceptance.KEY]["pages"] if p["unit"]==unit]
        doc=docs.get(unit,{})
        if doc.get("ext")!=".pdf" or doc["pages"]!=1 or not fee_acceptance.printed_receipt(delivery_scope.Material(unit,pages)):
            return False
        stored=db.execute("SELECT text FROM pages WHERE case_id=? AND doc=? AND number=1",(case_id,unit)).fetchone()
        if not stored or [s for s in stored[0].splitlines() if s.strip()]!=[s["quote"] for s in pages[0]["lines"]]:
            raise inconsistent()
        if any(re.search(r"发票|票号|票据|收据|税额|税率|价税|含税金额|invoice|[0-9]{8}|[*•●■□…]",s["quote"],re.I) for s in pages[0]["lines"]):
            return False
        unclassified.remove(unit)
    return not unclassified or only_scope_annexes(db,case_id,report,expense,unclassified)


def resolve(store, case_id, rev, params):
    if (set(params) != PARAMS or not all(isinstance(v, str) for v in params.values())
            or not DIGEST.fullmatch(params["basis"]) or not EXPENSE.fullmatch(params["expense"])
            or not FINDING.fullmatch(params["finding"])):
        raise CaseError("请选择同版费用行、待核检查和底稿摘要。", 400)
    bundle = store.report(case_id, rev)
    report = bundle["report"]
    if bundle["sha256"] != params["basis"] or report.get("case_id") != case_id:
        raise inconsistent()
    graph = report["graph"]
    request, recipient, item = scoped_request(report, params["expense"], params["finding"])
    declared = literal(item.get("invoice_id", ""))
    base = {**params, "case_id": case_id, "rev": rev, "description": item["description"], "declared": declared}

    def manual(reason):
        return {**base, "kind": "manual", "reason": reason}, None

    folder = store.files / case_id
    nodes = {n["id"]: n for n in graph["nodes"]}
    pages = list(expenses.invoice_pages(graph))
    with store.connect() as db:
        db.execute("BEGIN")
        check_request(db, case_id, graph.get("payment_request_sha256"))
        if checksum(request) != graph.get("payment_request_sha256"):
            raise inconsistent()
        if not COMPLETE.fullmatch(declared):
            return manual("本行缺少可整串核对的 8 位或 20 位票号，请查阅附件。")
        kinds = {unit for group in graph["documents_by_kind"].values() for unit in group}
        unknown={d["id"] for d in graph.get("audit_documents",graph["documents"])}-kinds
        if (any(g.get("quality") in {"section_unresolved","uncovered_title"} for g in graph.get("gaps", ()))
                or unknown and not known_payment_attachments(db,case_id,report,params["expense"],unknown)):
            return manual("本版含待辨认的附件或合订页，请先核对原件归属。")
        if not pages or any(not p["readable"] or nodes[f'{p["doc"]}/p{p["page"]}'].get("clause_text_only") is not True for p in pages):
            return manual("本版发票含未定位或需看图的页面，请到附件逐页核对。")
        inventory = InvoiceSources.from_graph(db, folder, case_id, rev, bundle["sha256"], graph, [],
                                            [(p["doc"], p["page"]) for p in pages])
        inventory.application_hash = graph["payment_request_sha256"]
        texts = checked_texts(db, case_id, graph, pages, nodes, inventory)

    lines = printed_numbers(pages, texts, inventory)
    if lines is None:
        return manual("发票含票号遮挡或仅显示部分号码的说明，请查阅原件。")
    units = {p["unit"] for p in pages}
    # Another unreadable identifier in the inventory could belong to this fee.
    if (Counter(s["unit"] for s in lines) != Counter(units)
            or any(not COMPLETE.fullmatch(literal(s["value"])) for s in lines)):
        return manual("发票原件存在未读全或无法唯一定位的票号，请逐页核对。")
    matches = [s for s in lines if literal(s["value"]) == declared]
    if len(matches) != 1:
        return manual("提交的发票中未找到唯一、完整等于本行填报票号的原行。")
    source, = matches
    unit = source["unit"]
    identities = PaymentIdentities(graph).values
    if (identities.get((unit, "buyer")), identities.get((unit, "seller"))) != (literal(request["payer"]), literal(recipient["name"])):
        return manual("购销双方未能与本付款主体和收款人逐字对应。")
    name = literal(item["description"])
    uses = sum((literal(f.get("invoice_id", "")), literal(f["description"])) == (declared, name)
               for r in request["recipients"] for f in r.get("expenses", ()))
    items = [line for p in graph[expenses.SOURCE_KEY]["pages"] if p["unit"] == unit
             for line in p["lines"] if expenses.read_row(line)[0] == name]
    if uses != 1 or len(items) != 1:
        return manual("此费用项目未能唯一对应到同票的项目原行。")
    candidates = [f for f in graph["facts"] if f["field"] == "invoice_id" and (f.get("unit") or f["doc"]) in units]
    owned = [f for f in candidates if (f.get("unit") or f["doc"]) == unit]
    if len(owned) != 1 or any(literal(f["value"]) == declared for f in candidates):
        return manual("本版提取字段与原票未形成唯一的待更正读数。")
    fact, = owned
    if sum(literal(f["value"]) == literal(fact["value"]) for f in candidates) != 1:
        return manual("多个发票字段含同一模型读数，请分别核对各张原票。")
    if len(declared) == 8:
        identity = InvoiceIdentities(graph).describe({**fact, "value": declared})
        codes = [literal(line).partition(":")[2].strip() for line in texts[source["doc"],source["page"]].splitlines()
                 if literal(line).partition(":")[0].strip() == "发票代码"]
        if identity["kind"] != "code_number" or codes != [identity["code"]]:
            return manual("八位票号还需同页完整的发票代码，请核对原票。")
    value = printed_value(fact["quote"])
    if ((fact["doc"], fact["page"]) != (source["doc"], source["page"]) or fact.get("attestation") or fact.get("source_line")
            or fact.get("status") not in {"visual", "unsupported"} or value is None or literal(value) != literal(fact["value"])
            or not re.fullmatch(r"[0-9]+", literal(value)) or reading(bundle, fact)["origin"] != "model"
            or any(fact.get(k) != source[k] for k in ("source_sha256", "page_sha256"))):
        return manual("本页缺少可与原票并列核对的模型票号候选。")
    inventory.read_files()
    doc = next(d for d in graph["documents"] if d["id"] == source["doc"])
    page = original_page(folder, doc, source, texts[source["doc"], source["page"]])
    rects = page["layer"].get("lines", {}).get(str(source["line"]))
    if not rectangles(rects):
        return manual("票号原行缺少可定位的页内坐标，请打开附件核图。")
    midpoint = (min(r[1] for r in rects) + max(r[3] for r in rects)) / 2
    region = "top" if midpoint < 1/3 else "bottom" if midpoint > 2/3 else "middle"
    inventory.layouts[source["doc"],source["page"]] = page["layer"]
    with store.connect() as db:
        db.execute("BEGIN")
        if unknown:
            if not known_payment_attachments(db,case_id,report,params["expense"],unknown):
                raise inconsistent()
            try:
                docs,pin=store.period_signoff_inputs(db,case_id,rev,report,lambda d:(folder/d["id"]/("original"+d["ext"])).read_bytes())
                checked=store.checked_signoff_files(db,case_id,rev,bundle["sha256"],report,docs,[],pin)
                inventory.scope_guard=checked[0][0]
            except (OSError,KeyError,TypeError,ValueError,CaseError) as error:
                raise inconsistent() from error
        inventory.guard(db)
    return {**base, "kind": "located", "candidate": {"id": fact["id"], "value": fact["value"]},
            "source": {k:source[k] for k in ("doc", "page", "line", "quote", "value", "source_sha256", "page_sha256", "text_sha256")}
                      | {"name": doc["name"], "rects": rects, "region": region}}, inventory


def require_amendment(store, case_id, rev, data):
    params = data["invoice_review"]
    if not isinstance(params, dict):
        raise CaseError("缺少本次费用票号核对的来源。", 400)
    result, inventory = resolve(store, case_id, rev, params)
    if result["kind"] != "located":
        raise CaseError("本次更正未能重新定位到同一张原票。", 409)
    expected = {**result["source"], "target": result["candidate"]["id"], "field": "invoice_id"}
    if any(data.get(k) != expected[k] for k in ("target", "field", "doc", "page", "quote", "value", "region")):
        raise CaseError("请按所选费用行定位的原票逐字核对票号。", 409)
    return inventory
