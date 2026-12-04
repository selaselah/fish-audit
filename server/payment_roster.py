"""Compare a declared batch transfer with the recipient and amount printed together on a roster."""

from collections import defaultdict
from decimal import Decimal
from hashlib import sha256
import re
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

from acceptance_comments import package_review

from advance_guarantee import rectangles
from payment_batch import distribute, payment_type
from payment_expenses import NUMBER, columns
from payment_identity import literal

KEY = "payment_roster"
SINCE = "2026.12.05.04"
FORMAT = "named-payment-roster/1"
RULE = ("具名清单与收款分配", "按附件归属、清单表头及原件上的收款人逐笔比较人民币金额。重名、币种或原件不清时由财务核实。")
NAMES = {"收款人", "收款人姓名", "收款人名称", "收款单位", "收款户名"}
PROJECTS = {"费用项目", "费用名称"}
AMOUNTS = {"本次金额", "分配金额", "付款金额", "本次付款金额", "实付金额"}
PRICE = re.compile(r"[￥¥]?\s*" + NUMBER + r"\s*元?")
PREFIX = "payment-roster"
SHEET_METADATA = {"序号", "编号", "收款账号", "收款账户", "银行账号", "开户行", "开户银行", "合同编号", "备注"}
TEXT_CELLS = {"inlineStr", "s", "str"}


def declarations(request):
    return [a for a in (request or {}).get("attachment_uses", ()) if a["kind"] == "roster"]


def requested(request):
    return bool(request and declarations(request) and payment_type(request["recipients"]) == "batch"
                and any(r.get("expenses") for r in request["recipients"]))


def allocations(request):
    if "expense_lines" in request:
        _, addresses = distribute(request["expense_lines"])
        for n, (line, group) in enumerate(zip(request["expense_lines"], addresses), 1):
            for i, ((row, item), part) in enumerate(zip(group, line["allocations"]), 1):
                yield n, i, row, item, line["description"], part["name"], part["amount"]
    else:
        number = 0
        for row, payee in enumerate(request["recipients"], 1):
            for item, fee in enumerate(payee.get("expenses", ()), 1):
                number += 1
                yield number, 1, row, item, fee["description"], payee["name"], fee["amount"]


def header(cells):
    roles = []
    currency = None
    for cell in cells:
        label = cell.replace(" ", "")
        base, _, unit = label.partition("(")
        if label in NAMES:
            roles.append("payee")
        elif label in PROJECTS:
            roles.append("project")
        elif base in AMOUNTS:
            roles.append("amount")
            currency = unit in {"人民币元)", "人民币)", "CNY)"}
        else:
            return None
    if set(roles) not in ({"payee", "amount"}, {"payee", "amount", "project"}) or len(set(roles)) != len(roles):
        return None
    return roles, currency


def page_rows(text, layout, names):
    rows, unresolved = [], set()
    active = None
    for n, quote in enumerate(text.splitlines(), 1):
        cells = columns(quote)
        heading = header(cells)
        if heading:
            active = (n, quote, *heading)
            continue
        if active and len(cells) == len(active[2]):
            start, title, roles, cny = active
            values = dict(zip(roles, cells))
            name = values["payee"]
            price = PRICE.fullmatch(values["amount"])
            if not price:
                active = None
            if name in names:
                if "project" in values and not values["project"]:
                    unresolved.add(name)
                rows.append({"line": n, "quote": quote, "rects": layout.get(str(n), []),
                             "header_line": start, "header_quote": title, "header_rects": layout.get(str(start), []),
                             "payee": name, "project": values.get("project"), "cny": cny,
                             "amount": format(Decimal(price[1].replace(",", "")), ".2f") if price else None})
            continue
        active = None
        # A named row outside a recognised table could be a duplicate or a continuation on another page.
        unresolved.update(name for name in names if name in literal(quote))
    return rows, sorted(unresolved)


def cell_text(cell):
    if (cell and cell["kind"] in TEXT_CELLS and not cell["formula"] and not cell["clipped"]
            and cell["format"] in (None, "General", "@") and cell["value"].isprintable()):
        return literal(cell["value"])
    return ""


def sheet_header(cells):
    # Only recognised non-financial columns can be left out of the comparison.
    labels = {col: cell_text(cells[col]) for col in sorted(cells, key=int)}
    selected = {col: label for col,label in labels.items() if label not in SHEET_METADATA}
    result = header(selected.values())
    if result:
        roles, currency = result
        return dict(zip(roles, selected)), currency, labels


def cell_amount(cell):
    if not cell:
        return None, "金额单元格为空"
    if cell["formula"]:
        return None, "金额来自公式，须核实计算依据及缓存值"
    if (cell["clipped"] or cell["kind"] != "n" or
            cell["format"] not in (None, "General", "0", "0.0", "0.00", "#,##0", "#,##0.0", "#,##0.00") or
            not re.fullmatch(r"(?:0|[1-9][0-9]{0,12})(?:\.[0-9]{1,2}0*)?", cell["value"])):
        return None, "金额的单元格类型、精度或显示格式待核"
    return format(Decimal(cell["value"]), ".2f"), ""


def worksheet_rows(page, text, sheet, names, prior):
    rows, unresolved = [], set()
    quotes = text.splitlines()
    previous, heading = prior.get(sheet["index"], (0, None))
    for entry in sheet["rows"]:
        cells, number, line = entry["cells"], entry["number"], entry["line"]
        if number != previous + 1:
            heading = None
        previous = number
        quote = quotes[line-1]
        detected = sheet_header(cells)
        if detected:
            roles, cny, labels = detected
            heading = (roles, cny, labels, {"page": page, "line": line, "quote": quote,
                                     "rects": [cells[c]["rect"] for c in roles.values()],
                                     "location": {role: cells[c]["address"] for role,c in roles.items()}})
            continue
        if any(cell_text(c) in NAMES | PROJECTS for c in cells.values()):
            heading = None
        if not heading:
            unresolved.update(n for n in names if any(n in literal(c["value"]) for c in cells.values()))
            continue
        roles, cny, labels, first = heading
        payee = cells.get(roles["payee"])
        name = cell_text(payee)
        if not name:
            if payee or roles["amount"] in cells:
                unresolved.update(names)
            heading = None
            continue
        if name not in names:
            continue
        values = {role: cells[c] for role,c in roles.items() if c in cells}
        project = cell_text(values.get("project")) if "project" in roles else None
        if project == "":
            unresolved.add(name)
        amount, reason = cell_amount(values.get("amount"))
        if cells.keys() - labels.keys() or any(labels.get(col) == "备注" and (c["value"] or c["formula"]) for col,c in cells.items()):
            amount, reason = None, "行内有备注或表头外的内容，须核实是否影响这笔分配"
        rows.append({"line": line, "quote": quote, "rects": [c["rect"] for c in values.values()],
                     "location": {role: c["address"] for role,c in values.items()},
                     **{"header_"+k: v for k,v in first.items()}, "payee": name, "project": project,
                     "cny": cny, "amount": amount, "amount_review": reason})
    prior[sheet["index"]] = previous, heading
    return rows, sorted(unresolved)


def word_reviews(graph, read_original):
    declared = {a["doc"] for a in declarations(graph["payment_request"])}
    result = {}
    for doc in graph["documents"]:
        if doc["id"] not in declared or doc.get("ext") not in {".doc", ".docx"}:
            continue
        state = "unverified"
        if read_original and doc["ext"] == ".docx":
            raw = read_original(doc)
            if sha256(raw).hexdigest() != doc["sha256"]:
                raise ValueError("具名清单的 Word 原件与提交时的摘要不符。")
            try:
                review = package_review(raw)
            except (BadZipFile, ParseError, ValueError, KeyError, OSError, RuntimeError, NotImplementedError):
                pass
            else:
                state = "clean" if review["coverage"] == "complete" and not review["count"] and not review["limitations"] else "review"
        result[doc["id"]] = state
    return result


def sources(graph, read_text, read_layout, word):
    request = graph["payment_request"]
    assigned = {a["doc"] for a in declarations(request)}
    names = {literal(p["name"]) for p in request["recipients"]}
    docs = {d["id"]: d for d in graph["documents"]}
    gaps = {g["id"] for g in graph.get("gaps", ()) if g.get("quality") in {"partial", "unreadable", "section_unresolved"}}
    pages, sheets = [], defaultdict(dict)
    for node in graph["nodes"]:
        if node["type"] != "page":
            continue
        doc, n = node["id"].split("/p")
        if doc not in assigned:
            continue
        page = int(n)
        native = node["layer"] == "text"
        complete = (native and node.get("clause_text_only") is True and node["id"] not in gaps
                    and (docs[doc].get("ext") not in {".doc", ".docx"} or word.get(doc) == "clean"))
        if native and read_text is None:
            raise ValueError("具名清单缺少已归档的原页文字。")
        text = read_text(doc, page) if native else ""
        layout = (read_layout(doc, page) or {}) if native and read_layout else {}
        if not isinstance(text, str):
            raise ValueError("具名清单缺少已归档的原页文字。")
        detail = {}
        if docs[doc].get("ext") == ".xlsx":
            sheet = layout.get("worksheet")
            if not sheet:
                raise ValueError("具名清单缺少工作表及原始单元格位置。")
            rows, unresolved = worksheet_rows(page, text, sheet, names, sheets[doc])
            complete = native and node["id"] not in gaps and not sheet["limits"]
            detail = {"sheet": {k: sheet[k] for k in ("index", "name", "limits")}}
        else:
            rows, unresolved = page_rows(text, layout.get("lines", {}), names)
        pages.append({"doc": doc, "page": page, "source_sha256": docs[doc]["sha256"], "page_sha256": node["sha256"],
                      "text_sha256": node.get("text_sha256"), "complete": complete, "unresolved": unresolved, "rows": rows, **detail})
    return {"format": FORMAT, "pages": pages, "word": word}


def row_key(page, n):
    return f"{page['doc']}/p{page['page']}/l{n}"


def line_index(graph):
    result = {}
    pages = {(p["doc"], p["page"]): p for p in graph.get(KEY, {}).get("pages", ())}
    for page in pages.values():
        for r in page["rows"]:
            for prefix, section, label in (("", "roster_row", "清单具名行"), ("header_", "roster_header", "清单金额表头")):
                line = {k: r[prefix + k] for k in ("line", "quote", "rects")}
                source = pages[page["doc"], r.get(prefix+"page", page["page"])]
                if "sheet" in source:
                    line["worksheet"] = {"index": source["sheet"]["index"], "name": source["sheet"]["name"],
                                         **r[prefix+"location"]}
                result[row_key(source, line["line"])] = ({**source, "unit": source["doc"]}, line, section, label)
    return result


def issued(graph):
    ledger = graph.get(KEY)
    if not ledger:
        return []
    request = graph["payment_request"]
    members = list(allocations(request))
    bindings = defaultdict(set)
    for use in declarations(request):
        targets = {(t["expense"], t.get("allocation")) for t in use["targets"]}
        for n, i, *_ in members:
            if not targets or (n, None) in targets or (n, i) in targets:
                bindings[use["doc"]].add((n, i))
    by_name = defaultdict(list)
    for n, i, _, _, project, name, _ in members:
        by_name[literal(name)].append((n, i, literal(project)))
    checks = []
    for n, i, row, item, project, payee, amount in members:
        docs = [doc for doc, targets in bindings.items() if (n, i) in targets]
        if not docs:
            continue
        name = literal(payee)
        pages = [p for p in ledger["pages"] if p["doc"] in docs]
        matches = [(p, r) for p in pages for r in p["rows"] if r["payee"] == name and
                   (r["project"] is None or r["project"] == literal(project))]
        status, refs, printed, delta = "missing", [], None, None
        note = "指定清单中缺少可对应本笔的具名金额行。"
        if re.search(r"[*•●■□…]|\.{3}|某某|某$", name) or name in {"同上", "合计", "小计", "待定", "未知"}:
            note = "申报的姓名有遮盖或代称，请核实实际收款人。"
        elif any(ledger["word"].get(doc) in ("unverified","review") for doc in docs):
            note = "Word 清单的批注、修订或审阅状态待核实，请确认适用版本。"
        elif limits := sorted({flag for p in pages for flag in p.get("sheet", {}).get("limits", ())}):
            note = "工作簿" + "、".join(limits) + "，请核对适用的工作表和金额。"
        elif any(not p["complete"] or name in p["unresolved"] for p in pages) or {p["doc"] for p in pages} != set(docs):
            note = "清单有待核图的页面或表头未能对应的具名行，请人工核对原件。"
        elif len(matches) > 1:
            note = f"清单内有 {len(matches)} 行同名记录，须核实各行归属。"
        elif matches:
            page, record = matches[0]
            owners = [(a, b) for a, b, title in by_name[name] if (a, b) in bindings[page["doc"]]
                      and (record["project"] is None or record["project"] == title)]
            if len(owners) != 1:
                note = "同一清单原行对应本单多笔同名分配，请核实费用和收款人。"
            elif not rectangles(record["rects"]) or not rectangles(record["header_rects"]):
                note = "具名行或金额表头缺少原页位置，请人工核对。"
            else:
                refs = [row_key(page, record["line"]), row_key({**page, "page": record.get("header_page", page["page"])}, record["header_line"])]
                if not record["cny"] or record["amount"] is None:
                    note = ("已定位具名行，"+record["amount_review"]+"。" if record.get("amount_review") else
                            "已定位具名行，金额栏或人民币币种仍需人工核实。")
                else:
                    printed = record["amount"]
                    difference = Decimal(amount) - Decimal(printed)
                    delta = format(difference, ".2f")
                    status = "issue" if difference else "ok"
                    note = f"申报 {Decimal(amount):,.2f} 元，清单 {Decimal(printed):,.2f} 元，"
                    note += (f"申报{'高出' if difference > 0 else '低于'}清单 {abs(difference):,.2f} 元。" if difference else "逐分相符。")
        expense = f"payment/expense/{row}/{item}"
        evidence = [f"payment/recipient/{row}", expense]
        evidence.extend(dict.fromkeys(r.rsplit("/l", 1)[0] for r in refs) if refs else (f"{p['doc']}/p{p['page']}" for p in pages))
        checks.append({"rule": "F17", "status": status, "detail": f"费用 {n}「{project}」 · 付给{payee}。{note}",
                       "scope": docs, "evidence": evidence, "roster": {"expense": expense, "lines": refs, "amount": printed, "difference": delta}})
    return checks


def expert_sources(graph, findings):
    refs = {ref for f in findings for ref in f.get("roster", {}).get("lines", ())}
    if not refs:
        return {}
    lines = {ref: line for ref, (_,line,_,_) in line_index(graph).items() if ref in refs}
    cells = {ref: line["worksheet"] for ref,line in lines.items() if "worksheet" in line}
    return {"roster_lines": {ref: line["quote"] for ref,line in lines.items()}, **({"roster_cells": cells} if cells else {})}


def verify(graph, findings, version, read_text=None, read_layout=None):
    active = requested(graph.get("payment_request")) and (not version or version >= SINCE)
    ledger = graph.get(KEY)
    if active != (KEY in graph) or active and (not isinstance(ledger, dict) or ledger.get("format") != FORMAT
                                               or not isinstance(ledger.get("pages"), list) or not isinstance(ledger.get("word"), dict)):
        raise ValueError("具名清单与原始提单或规则版本不一致。")
    if active and read_text:
        if ledger["word"].keys() != word_reviews(graph,None).keys() or any(v not in ("clean","unverified","review") for v in ledger["word"].values()):
            raise ValueError("具名清单的 Word 审阅状态未对应提交的文件。")
        expected = sources(graph, read_text, read_layout, ledger["word"])
        saved = ledger if read_layout else {**ledger, "pages": [{**p, "rows": [{**r, "rects": [], "header_rects": []} for r in p["rows"]]}
                                                                 for p in ledger["pages"]]}
        if saved != expected:
            raise ValueError("具名清单的人名、金额或物理行与原件不一致。")
    if findings is not None:
        keys = ("rule", "status", "detail", "scope", "evidence", "roster")
        actual = [{k: f.get(k) for k in keys} for f in findings if f["rule"] == "F17"]
        if actual != issued(graph):
            raise ValueError("具名清单分配检查与归档原行或费用归属不符。")
