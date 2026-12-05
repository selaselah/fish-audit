"""Compare independently declared expenses against attributable invoice items."""

from collections import defaultdict
from decimal import Decimal
import re

import payment_batch
from conclusions import conclusion
from payment_identity import PaymentIdentities, bound_reading, literal

RULES = {
    "F07": ("费用明细分摊合计", "按分加总该收款行填报的各项费用，与本次付给该收款人的金额核对。"),
    "F08": ("费用项目与发票对应", "按所填票号、购销双方及票面费用项目核对本项费用。"),
    "F09": ("费用行含税金额", "将申报与可定位的发票项目人民币含税金额逐分比较。同一票面行由多笔分配共用时合并申报金额并核实分摊依据。少付须核实分期或部分付款。"),
}
INVOICE_RULES = {"F08", "F09", "F12"}
DIRECT = INVOICE_RULES | {"F10", "F13", "F14", "F17"}
# One invoice comparison may support several allocations. Per-fee corrections use DIRECT.
ALLOCATION_RULES = DIRECT | {"I02"}
SOURCE_KEY = "payment_expense_sources"
FORMAT = "invoice-expense-lines/1"
SHARED_ROW_SINCE = "2026.12.05.08"
LABELS = {"invoice_id": {"发票号码", "发票号", "票号", "数电票号码"},
          "subject": {"项目名称", "服务项目", "服务内容", "采购标的", "货物名称", "商品名称", "货物或应税劳务、服务名称"}}
ITEM = re.compile(r"^(?:费用明细|费用项目|项目名称|商品名称)\s*:\s*([^|]+?)(?:\s*\|\s*(.*))?$")
NUMBER = r"((?:0|[1-9][0-9]{0,12}|[1-9][0-9]{0,2}(?:,[0-9]{3}){1,4})(?:\.[0-9]{1,2})?)"
PRICE = re.compile(r"(?:含税金额\s*:\s*(?:人民币|CNY)\s*[¥￥]?\s*"+NUMBER+r"\s*元?|含税金额\s*\(人民币元\)\s*:\s*"+NUMBER+r")")


def expense_id(recipient, number):
    return f"payment/expense/{recipient}/{number}"


def split_total(items):
    return sum((Decimal(item["amount"]) for item in items), Decimal("0.00"))


def item_reading(text):
    item = ITEM.fullmatch(literal(text))
    if not item:
        return None, None
    amount = PRICE.fullmatch(item[2] or "")
    value = (amount[1] or amount[2]).replace(",", "") if amount else None
    return item[1].strip(), Decimal(value) if value is not None else None


# Native tables need a named tax-inclusive amount column and an explicit currency.
TABLE_SPLIT = re.compile(r" *\| *|\t+| {2,}")
TABLE_HEAD = {"含税金额(人民币元)", "价税合计(人民币元)", "含税金额(CNY)"}
QUANTITY = re.compile(r"[0-9]+(?:\.[0-9]+)?(?:\s*[项台件套个次])?")
CELL_PRICE = re.compile(r"[¥￥]?\s*"+NUMBER+r"\s*元?")


def columns(text):
    return [c.strip() for c in TABLE_SPLIT.split(literal(text))]


def table_header(text):
    cells = columns(text)
    return len(cells)==3 and cells[0] in LABELS["subject"] and cells[1]=="数量" and cells[2] in TABLE_HEAD


def read_row(row):
    if "header_quote" not in row:
        return item_reading(row["quote"])
    cells = columns(row["quote"])
    if not table_header(row["header_quote"]) or len(cells)!=3 or not QUANTITY.fullmatch(cells[1]) or not cells[0]:
        return None, None
    price = CELL_PRICE.fullmatch(cells[2])
    return cells[0], Decimal(price[1].replace(",", "")) if price else None


def native_rows(text):
    header = None
    for n, value in enumerate(text.splitlines(), 1):
        if table_header(value):
            header = {"header_quote":value, "header_line":n}
            continue
        row = {"line":n, "quote":value}
        if header and read_row({**row, **header})[0]:
            yield {**row, **header}
        else:
            header = None
            if item_reading(value)[0]:
                yield row


def invoice_pages(graph):
    units = set(graph["documents_by_kind"].get("invoice", []))
    incomplete = {g["id"] for g in graph.get("gaps", []) if g.get("quality") in ("partial", "unreadable", "section_unresolved")}
    documents = {d["id"]: d["sha256"] for d in graph["documents"]}
    for node in graph["nodes"]:
        if node["type"] != "page":
            continue
        page = node["id"]
        doc, n = page.split("/p")
        unit = "unit/"+page if "unit/"+page in units else doc
        if unit in units:
            yield {"unit":unit, "doc":doc, "page":int(n), "page_sha256":node["sha256"], "source_sha256":documents[doc],
                   "readable":node["layer"]=="text" and page not in incomplete}


def sources(graph, read_text):
    pages = []
    for page in invoice_pages(graph):
        if page["readable"] and read_text is None:
            raise ValueError("核对费用行须读取本版发票的原页文字。")
        raw = read_text(page["doc"], page["page"]) if page["readable"] else ""
        rows = list(native_rows(raw or ""))
        pages.append({**page, "lines":rows})
    return {"format":FORMAT, "pages":pages}


RECTS = "payment_expense_rects"


def source_numbers(graph):
    numbers = {}
    for p in graph.get(SOURCE_KEY, {}).get("pages", []):
        if p["lines"]:
            numbers[p["doc"],p["page"]] = list(dict.fromkeys(str(row[key]) for row in p["lines"]
                                                             for key in ("header_line","line") if key in row))
    return numbers


def verify_sources(graph, read_text):
    active = any(r.get("expenses") for r in graph["payment_request"]["recipients"])
    ledger = graph.get(SOURCE_KEY)
    if not active:
        if SOURCE_KEY in graph:
            raise ValueError("未填报费用行的付款单含有未归属的费用行依据。")
        return
    if not isinstance(ledger, dict) or ledger.get("format") != FORMAT or not isinstance(ledger.get("pages"), list):
        raise ValueError("费用行所据原页未归档。")
    expected = list(invoice_pages(graph))
    if len(ledger["pages"]) != len(expected):
        raise ValueError("费用行所据发票页与本版不一致。")
    for saved, page in zip(ledger["pages"], expected):
        lines = saved.get("lines")
        if ({k:v for k,v in saved.items() if k!="lines"} != page or not isinstance(lines, list) or
                (lines and not page["readable"])):
            raise ValueError("费用行所据原件及页指纹不一致。")
        previous = 0
        for row in lines:
            if (not isinstance(row, dict) or set(row) not in ({"line","quote"},{"line","quote","header_quote","header_line"}) or type(row["line"]) is not int or
                    row["line"]<=previous or not isinstance(row["quote"],str) or
                    "header_line" in row and (type(row["header_line"]) is not int or not 0<row["header_line"]<row["line"] or not isinstance(row["header_quote"],str)) or
                    not read_row(row)[0]):
                raise ValueError("费用项目原文或物理行号不一致。")
            previous = row["line"]
    if read_text is not None and ledger != sources(graph, read_text):
        raise ValueError("费用项目的原文与本版发票不一致。")


def printed_field(fact):
    if not bound_reading(fact):
        return False
    for text in [fact["quote"], (fact.get("source_line") or {}).get("text", fact["quote"])]:
        label, sep, value = literal(text).partition(":")
        if not sep or label.strip() not in LABELS[fact["field"]] or value.strip()!=literal(fact["value"]):
            return False
    return True


def invoice_index(graph):
    invoices = set(graph["documents_by_kind"].get("invoice", []))
    numbers, by_number, subjects = defaultdict(set), defaultdict(list), defaultdict(list)
    for fact in graph["facts"]:
        unit = fact.get("unit") or fact["doc"]
        if unit in invoices:
            if fact["field"] == "invoice_id":
                number = literal(fact["value"])
                numbers[unit].add(number)
                by_number[number].append((unit, fact))
            elif fact["field"] == "subject":
                subjects[unit].append(fact)
    linked = {(e["from"], e["type"], ref) for e in graph["edges"] if e["type"] in LABELS for ref in e["evidence"]}
    return numbers, by_number, subjects, linked


def shared_row_amount(claims, match):
    page, line, price = match
    total = split_total(claims)
    difference = total - price
    return {"doc":page["doc"], "page":page["page"], "line":line["line"],
            "members":[claim["key"] for claim in claims], "invoice_amount":format(price,".2f"),
            "claimed_total":format(total,".2f"), "difference":format(difference,".2f")}


def shared_row_note(shared):
    difference = Decimal(shared["difference"])
    delta = (f"合计超出票面 {difference:,.2f} 元" if difference > 0 else
             f"合计低于票面 {-difference:,.2f} 元" if difference < 0 else "合计与票面相符")
    return (f'{len(shared["members"])} 笔分配共同引用第 {shared["page"]} 页第 {shared["line"]} 行。'
            f'申报合计 {Decimal(shared["claimed_total"]):,.2f} 元，票面该行 {Decimal(shared["invoice_amount"]):,.2f} 元，'
            f'{delta}。请核实各笔分摊依据。')


def shared_finding_row(shared_rows, rule, evidence):
    if shared_rows and rule=="F09":
        return next((shared_rows[key] for key in evidence if key in shared_rows),None)
    return None


def issued(graph, shared_rows=None):
    """A supplied mapping records shared native lines for the editions that audit their combined amount."""
    request = graph.get("payment_request") or {}
    recipients = request.get("recipients", [])
    if not any(row.get("expenses") for row in recipients):
        return []
    numbers, by_number, subjects, linked = invoice_index(graph)
    parents = payment_batch.parent_lines(request)
    identities = PaymentIdentities(graph)
    claims_by_item = defaultdict(list)
    for i, recipient in enumerate(recipients,1):
        for j, item in enumerate(recipient.get("expenses",[]),1):
            claims_by_item[literal(item.get("invoice_id","")),literal(item["description"])].append(
                {"key":expense_id(i,j), "name":literal(recipient["name"]), "amount":item["amount"]})
    pages = defaultdict(list)
    for p in graph[SOURCE_KEY]["pages"]:
        pages[p["unit"]].append(p)
    findings = []
    for i, row in enumerate(recipients, 1):
        items = row.get("expenses", [])
        if not items:
            continue
        parent = f"payment/recipient/{i}"
        refs = [expense_id(i,j) for j in range(1, len(items)+1)]
        total = split_total(items)
        status = "ok" if total == Decimal(row["amount"]) else "issue"
        if "expense_lines" not in request:
            findings.append(("F07", status, f"收款行 {i} · {len(items)} 项费用合计 {total:,.2f} 元，收款行填报 {row['amount']} 元。", [parent,*refs], []))
        for j, (item, ref) in enumerate(zip(items, refs), 1):
            project = literal(item["description"])
            number = literal(item.get("invoice_id", ""))
            candidates = by_number[number] if number else []
            scope = list(dict.fromkeys(unit for unit, _ in candidates))
            basis = [parent, ref, *(f["id"] for _, f in candidates)]
            project_state, amount_state = "missing", "missing"
            project_note = "未填报对应票号。" if not number else "未能以该票号唯一定位本版发票。"
            amount_note = "须先凭所填票号和购销双方定位原件。"
            if len(candidates) == 1:
                unit, invoice = candidates[0]
                basis += [*identities.refs[unit,"buyer"], *identities.refs[unit,"seller"]]
                buyer, seller = identities.values.get((unit,"buyer")), identities.values.get((unit,"seller"))
                if (len(numbers[unit])!=1 or not printed_field(invoice) or (unit,"invoice_id",invoice["id"]) not in linked or
                        not buyer or not seller):
                    project_note = "票号或购销双方缺少可核对的原件依据。"
                elif (buyer, seller) != (literal(request["payer"]), literal(row["name"])):
                    project_state, project_note = "risk", "票面购销双方与本笔付款主体不一致。"
                else:
                    matches = [(p,line,price) for p in pages[unit] for line in p["lines"]
                               for name,price in [read_row(line)] if name==project]
                    facts = [f for f in subjects[unit] if (unit,"subject",f["id"]) in linked and
                             printed_field(f) and literal(f["value"])==project]
                    basis.extend(f["id"] for f in facts)
                    basis.extend(f"{p['doc']}/p{p['page']}" for p,_,_ in matches)
                    if matches or facts:
                        project_state, project_note = "ok", "所填票号、购销双方及费用项目与原件相符。"
                    else:
                        project_note = "已定位发票，尚缺该费用项目的原文。"
                    claims = claims_by_item[number,project]
                    if len(matches)!=1 or not all(p["readable"] for p in pages[unit]):
                        amount_note = "无法将该发票的项目金额唯一归属本行，请逐项核验。"
                    elif len(claims)>1:
                        amount_note = "无法将该发票的项目金额唯一归属本行，请逐项核验。"
                        if shared_rows is not None and matches[0][2] is not None and all(c["name"]==seller for c in claims):
                            if ref not in shared_rows:
                                summary = shared_row_amount(claims,matches[0])
                                shared_rows.update(dict.fromkeys(summary["members"],summary))
                            shared = shared_rows[ref]
                            amount_state = "issue" if Decimal(shared["difference"])>0 else "missing"
                            amount_note = shared_row_note(shared)
                    elif matches[0][2] is None:
                        amount_note = "项目原行缺少明确的人民币含税金额。"
                    else:
                        page,line,invoiced = matches[0]
                        declared = Decimal(item["amount"])
                        diff = declared-invoiced
                        amount_state = "issue" if diff>0 else "risk" if diff<0 else "ok"
                        comparison = (f"超出票面 {diff:,.2f} 元。" if diff>0 else
                                      f"低于票面 {-diff:,.2f} 元，请核实是否为分期或部分付款。" if diff<0 else "逐分相符。")
                        amount_note = f"本次填报 {declared:,.2f} 元，票面该项 {invoiced:,.2f} 元，{comparison}原件第 {page['page']} 页第 {line['line']} 行。"
            label = payment_batch.fee_label(parents,i,j,item["description"],row["name"])+"。"
            for rule, state, detail in [("F08",project_state,project_note), ("F09",amount_state,amount_note)]:
                findings.append((rule, state, label+detail, list(dict.fromkeys(basis)), scope))
    return findings


def hierarchy(report, rows):
    graph = report["graph"]
    request = graph.get("payment_request")
    if not request:
        return None
    findings = {f["id"]:f for f in report["findings"]}
    direct = defaultdict(list)
    for f in findings.values():
        if f["rule"] in ALLOCATION_RULES:
            for ref in f["evidence"]:
                if ref.startswith("payment/expense/"):
                    direct[ref].append(f["id"])
    pages = (graph.get(SOURCE_KEY) or {}).get("pages", [])
    assigned, groups = set(), []
    for i, (recipient, location) in enumerate(zip(request["recipients"], rows), 1):
        common = [k for k in dict.fromkeys([*location["checks"], *location.get("terms",[])]) if findings[k]["rule"] not in ALLOCATION_RULES
                  or findings[k]["rule"]=="F12" and not findings[k]["fee_category"]["expense"]]
        lines = []
        for j, item in enumerate(recipient.get("expenses", []), 1):
            key = expense_id(i,j)
            checks = direct[key]
            results = [findings[k] for k in checks]
            amount_rule = next((f for f in results if f["rule"]=="F09"), {})
            citations = [{"doc":p["doc"], "page":p["page"], **s} for p in pages if p["unit"] in amount_rule.get("scope",[]) and
                         f"{p['doc']}/p{p['page']}" in amount_rule.get("evidence",[]) for s in p["lines"]
                         if read_row(s)[0]==literal(item["description"])]
            line = {"key":key,"number":j, **item,"checks":checks,"sources":citations,"result":conclusion(results)}
            if not amount_rule.get("shared_invoice") and amount_rule.get("status") in ("ok","risk","issue") and len(citations)==1:
                _, price = read_row(citations[0])
                if price is not None:
                    line["comparison"] = {"invoice_amount":format(price,".2f"),"difference":format(Decimal(item["amount"])-price,".2f")}
            lines.append(line)
            assigned.update(checks)
        groups.append({"row":location["key"], "name":recipient["name"], "amount":recipient["amount"], "lines":lines, "checks":common})
        assigned.update(common)
    lines=payment_batch.review(request,groups,findings)
    version=report.get("policy",{}).get("version","")
    return {"groups":groups,"expense_lines":lines,"payment_type":payment_batch.payment_type(request["recipients"]),
            "allocation_returns":payment_batch.allocation_returns(request,version),
            "invoice_returns":version >= payment_batch.INVOICE_RETURN_SINCE,
            "approval_holds":payment_batch.approval_holds(request,findings.values(),version),
            "common":[k for k in findings if k not in assigned and findings[k]["rule"]!="F16"]}
