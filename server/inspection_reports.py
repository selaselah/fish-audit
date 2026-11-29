"""Locate the inspection attachment explicitly cited in a verified acceptance signature."""

from hashlib import sha256
import re

from quality_references import PARTIAL, incomplete_number


REFERENCE = re.compile(
    r"(?:已收到检测资料[，,。])?终验质量结论以正式(?P<kind>检测报告|检验报告)"
    r"(?:[（(]编号[：:]\s*(?P<number>[^()（）\r\n]{1,80})[）)])?为准[。.]?"
)
NUMBER = re.compile(r"(?=.{1,64}\Z)(?=.*[0-9])[A-Za-z0-9]+(?:[-./][A-Za-z0-9]+)*")
SELECTION_SINCE = (2026, 11, 29, 5)
ISSUANCE_SINCE = (2026, 11, 29, 6)
DATES_KEY = "inspection_report_dates"
REVISION_NOTICE = re.compile(r"作废|撤回|撤销|废止|更正|替代|取代|替换|重新出具|修订版|原报告编号|原编号|曾用编号|编号变更|以本报告为准|草稿")
PROVISIONAL_DATE = re.compile(r"(?:日期.{0,12}(?:预计|暂定|拟定|待核|待定)|(?:预计|暂定|拟定|待核|待定).{0,12}日期)")
REISSUE = re.compile(r"重发|重印|翻印|补发|补签|重签|补录|追溯|重新打印|原件日期|初版日期|仅供参考|草案|拟稿|未正式签发")
TITLES = {"检测报告":"检测报告", "正式检测报告":"检测报告", "检验报告":"检验报告", "正式检验报告":"检验报告"}
MESSAGES = {
    "unlocated":"本版尚未定位到可核对的报告原页，请查验附件或补件。",
    "unidentified":"签名未给出可比对的完整报告编号，请核实所指附件。",
    "multiple":"有多份同类报告，请核实所指附件。",
    "uncertain":"所签验收单或报告原页的编号待核，请人工确认归属。",
    "other_contract":"报告原页与所签验收单的合同编号不同，请核实归属。",
    "different":"同一合同下，报告原页编号与签名所引编号不同，请核实所指报告。",
    "matched":"已定位到报告号、合同号一致的原页，请核实检测范围和终验结论。",
}
EDGE_TYPES = {"requires_inspection_report", "inspection_attachment_page", "inspection_contract_number", "inspection_scope_basis",
              "contains_inspection_reading", "inspection_reading_basis", "distinguishes_inspection_report",
              "contains_inspection_date", "inspection_date_basis"}


def full_number(value):
    return isinstance(value, str) and NUMBER.fullmatch(value) is not None and not incomplete_number(value)


def requirement(row):
    if row["role"] not in ("acceptance", "reinspection"):
        return None
    match = REFERENCE.fullmatch(row["reason"].strip())
    if match:
        number = (match["number"] or "").strip()
        return match["kind"], number if full_number(number) else None
    return None


def native_page(raw, node=None, *, report=False, basis=False, receipt_titles=()):
    import pypdfium2 as pdfium
    from documents import MAX_EDGE, clause_text_only, layer_type, text_geometry
    from inspection_report_scope import plain_signed_body
    from pdf_execution import PDFIUM_LOCK

    with PDFIUM_LOCK:
        with pdfium.PdfDocument(raw) as pdf:
            if len(pdf) != 1:
                if node is not None:
                    raise ValueError("检测报告核对所据的 PDF 页数与原件不符")
                return None
            page = pdf[0]
            try:
                layer = layer_type(page)
                typeset = layer == "text" and clause_text_only(page)
                text_page = page.get_textpage()
                try:
                    text = text_page.get_text_bounded()
                    lines = text.splitlines()
                    locations = {}
                    if (basis and layer=="text") or (report and typeset and any(line.strip() in TITLES or line.strip() in receipt_titles for line in lines[:4])):
                        picture = page.render(scale=min(2.6, MAX_EDGE / max(page.get_size())))
                        try:
                            locations = text_geometry(text_page, text, picture, page)
                        finally:
                            picture.close()
                finally:
                    text_page.close()
                plain_basis = typeset or (basis and layer=="text" and plain_signed_body(page))
            finally:
                page.close()
    if node is not None and (node.get("text_sha256") != sha256(text.encode()).hexdigest()
            or node.get("layer") != layer or node.get("clause_text_only") is not typeset):
        raise ValueError("检测报告核对所据的原页文字或版式与原件不符")
    return (lines, typeset, locations, plain_basis) if layer == "text" else None


def one_field(lines, labels, *, identifier=False):
    fields = []
    for n, line in enumerate(lines, 1):
        parts = re.split("[：:]", line, maxsplit=1)
        if identifier and PARTIAL.search(line) and any(line.strip().startswith(label) for label in (*labels, "编号说明")):
            return None
        if len(parts) == 2 and parts[0].strip() in labels:
            fields.append({"line":n, "quote":line, "value":parts[1].strip()})
    if len(fields) == 1:
        item, = fields
        if item["value"] and len(item["quote"]) <= 256 and (not identifier or full_number(item["value"])):
            return item
    return None


def attachment(doc, node, page):
    if not page or not page[1]:
        return None
    lines = page[0]
    headings = [(n, line) for n, line in enumerate(lines, 1) if line.strip() in TITLES]
    if len(headings) != 1:
        return None
    n, title = headings[0]
    locations = page[2]
    if n > 4 or not locations.get(str(n)):
        return None
    def located(labels, *, identifier=False):
        item = one_field(lines, labels, identifier=identifier)
        if item and (rects := locations.get(str(item["line"]))):
            return {**item, "rects":rects}
    return {"doc":doc["id"], "page":1, "original_sha256":doc["sha256"], "page_sha256":node["sha256"],
            "kind":TITLES[title.strip()], "title":{"line":n,"quote":title,"rects":locations[str(n)]},
            "number":located({"报告编号", "检测报告编号", "检验报告编号"}, identifier=True),
            "contract":located({"合同编号"}, identifier=True),
            "conclusion":located({"检测结论", "检验结论"})}


def signed_contract(graph, row, page):
    if not page:
        return None
    entry = one_field(page[0], {"合同编号"}, identifier=True)
    if not entry:
        return None
    all_facts = [f for f in graph["facts"] if f["doc"] == row["doc"] and f["field"] == "contract_id"]
    if len(all_facts) == 1:
        f, = all_facts
        loc = f.get("source_line") or {}
        if (f["status"] in ("anchored","confirmed") and f["page"] == 1 and f["source_sha256"] == row["original_sha256"]
                and f["value"] == entry["value"] and f["quote"] == loc.get("text") == entry["quote"]
                and loc.get("number") == entry["line"] and loc.get("rects")):
            return {**entry, "fact":f["id"]}
    return None


def classify(number, contract, candidates):
    if not candidates:
        return "unlocated"
    if not number:
        return "unidentified"
    if len(candidates) != 1:
        return "multiple"
    report, = candidates
    if not contract or not report["number"] or not report["contract"]:
        return "uncertain"
    if report["contract"]["value"] != contract["value"]:
        return "other_contract"
    return "matched" if report["number"]["value"] == number else "different"


def select_report(graph, number, contract, reports, pages):
    if not number or not contract or len(reports)<2:
        return None
    matches = []
    for report in reports:
        doc = report["doc"]
        code, agreement = report["number"], report["contract"]
        if not code or not agreement or any(REVISION_NOTICE.search(line) for line in pages[doc][0]):
            return None
        if any(f["doc"]==doc and f["status"]=="disputed" and (f["field"]=="contract_id" or
               f["quote"] in (code["quote"],agreement["quote"])) for f in graph["facts"]):
            return None
        if code["value"]==number and agreement["value"]==contract["value"]:
            matches.append(report)
    return matches[0] if len(matches)==1 else None


def printed_issue(graph, candidate, page, *, selected=False):
    labels = {"报告日期","出具日期","签发日期"} if selected else {"报告日期","出具日期"}
    date = one_field(page[0],labels)
    if (date and not any(PROVISIONAL_DATE.search(line) for line in page[0]) and
            not any(f["doc"]==candidate["doc"] and f["status"]=="disputed" and f["quote"]==date["quote"] for f in graph["facts"])
            and (rects:=page[2].get(str(date["line"])))):
        return {**date,"rects":rects}
    return None


def calendar_day(value):
    from performance import day
    from warranty_dates import DISPLAY, RECEIPT

    literal = value.translate(DISPLAY)
    return day(literal.replace(" ","")) if RECEIPT.fullmatch(literal) else None


def attach(graph, rows, read_original, *, compare_scope=True, compare_readings=True, distinguish=True, compare_dates=True, compare_receipts=True,
           compare_signers=True, compare_mandates=True, compare_terminal_limits=True):
    import inspection_report_receipts as delivery
    import inspection_receipt_signers as signers
    import inspection_receipt_mandates as mandates
    from inspection_report_scope import comparison
    from inspection_report_readings import assess

    required = [(row, req) for row in rows if (req := requirement(row))]
    if not required:
        return
    nodes = {n["id"]:n for n in graph["nodes"] if n["type"] == "page"}
    owners = {row["doc"] for row, _ in required}
    contract_ids = graph["documents_by_kind"].get("contract",[])
    contract_id = contract_ids[0] if compare_scope and len(contract_ids)==1 else None
    grant_ids = graph["documents_by_kind"].get("power_of_attorney",[])
    grant_id = grant_ids[0] if compare_signers and compare_mandates and len(grant_ids)==1 else None
    grant_source = None
    receipts, candidates, pages = {}, [], {}
    acknowledgements = {}
    classified = {doc for ids in graph["documents_by_kind"].values() for doc in ids}
    unreadable_attachment = False
    unlocated_kinds = set()
    contract_source = None
    for doc in graph["documents"]:
        if doc["ext"] != ".pdf" or doc.get("pages") != 1:
            if doc["id"] not in classified:
                unreadable_attachment = True
            continue
        node = nodes[doc["id"] + "/p1"]
        raw = read_original(doc)
        if sha256(raw).hexdigest() != doc["sha256"]:
            raise ValueError("检测报告核对所据的提交件摘要不符")
        page = native_page(raw, node, report=doc["id"] not in owners, basis=compare_scope and (doc["id"] in owners or doc["id"] in (contract_id,grant_id)),
                           receipt_titles=delivery.TITLES if compare_receipts else ())
        if doc["id"]==grant_id:
            grant_source = doc,page
        if compare_receipts and page and doc["id"] not in owners and doc["id"]!=contract_id:
            for kind in {delivery.TITLES[s.strip()] for s in page[0] if s.strip() in delivery.TITLES}:
                acknowledgements.setdefault(kind,[]).append(delivery.original(doc,node,page,kind))
        if doc["id"] == contract_id:
            contract_source = doc,page
        if doc["id"] in owners:
            receipts[doc["id"]] = (doc,raw,page)
        elif candidate := attachment(doc, node, page):
            candidates.append(candidate)
            pages[doc["id"]] = page
        else:
            headings = {TITLES[line.strip()] for line in page[0] if line.strip() in TITLES} if page else set()
            if headings:
                unlocated_kinds.update(headings)
            elif doc["id"] not in classified and (not page or not page[1]):
                unreadable_attachment = True
    for row, (kind, number) in required:
        doc, raw, signed_page = receipts.get(row["doc"], (None,None,None))
        if raw and row.get("coverage") == "ENTIRE_REVISION":
            signed_page = native_page(raw[:row["ends_at"]],basis=compare_scope)
        contract = signed_contract(graph, row, signed_page)
        reports = [c for c in candidates if c["kind"] == kind]
        ref = {
            "id":"inspection-report/" + row["id"].split("/", 1)[1], "kind":kind, "number":number,
            "signed_contract":contract, "candidates":reports, "state":classify(number, contract, reports),
        }
        if distinguish and reports and kind in unlocated_kinds:
            ref["state"] = "multiple"
        elif distinguish and unreadable_attachment and ref["state"]=="matched":
            ref["state"] = "uncertain"
        if distinguish and len(reports)>1:
            reports = [dict(c) for c in reports]
            ref["candidates"] = reports
            for c in reports:
                if date := printed_issue(graph,c,pages[c["doc"]]):
                    c["issued"] = date
            chosen = None if unreadable_attachment or kind in unlocated_kinds else select_report(graph,number,contract,reports,pages)
            if chosen:
                ref.update(state="matched", candidates=[chosen], other_reports=[c for c in reports if c is not chosen])
        if compare_dates and ref["state"]=="matched":
            target, = ref["candidates"]
            page = pages[target["doc"]]
            date = printed_issue(graph,target,page,selected=True)
            lines = {target["number"]["line"],target["contract"]["line"]}
            if date:
                lines.add(date["line"])
            disputed = any(f["doc"]==target["doc"] and f["status"]=="disputed" and
                           (f["field"]=="contract_id" or f["quote"]==target["number"]["quote"] or
                            (f.get("source_line") or {}).get("number") in lines) for f in graph["facts"])
            if date and calendar_day(date["value"]) and not disputed and not any(REVISION_NOTICE.search(s) or REISSUE.search(s) for s in page[0]):
                ref["candidates"] = [{**target,"issued":date}]
                ref["issued_ref"] = f"inspection-report-line/{target['doc']}/p1/l{date['line']}"
                if row["role"]=="acceptance" and acknowledgements.get(kind):
                    record = delivery.identify(graph,ref,acknowledgements[kind],(doc,signed_page),contract_source)
                    if record:
                        if compare_signers:
                            mandate = mandates.assess(graph,grant_source,ref,record)
                            names = signers.compare(graph,row,ref,record,contract_source,(doc,signed_page),mandate=mandate)
                            if names:
                                if compare_terminal_limits and (limit:=mandates.terminal_limit(names)):
                                    names["acceptance"]["mandate_limit"] = limit
                                record["signers"] = names
                        ref["receipt_record"] = record
        if compare_scope and ref["state"]=="matched":
            report_page = pages[ref["candidates"][0]["doc"]]
            coverage = comparison(graph,row,ref,(doc,signed_page),contract_source,report_page)
            if coverage:
                if compare_readings and (readings:=assess(graph,ref,coverage,(doc,signed_page),contract_source,report_page)):
                    coverage["readings"] = readings
                ref["coverage"] = coverage
        row["report_reference"] = ref


def reading_nodes(ref):
    for entry in ref.get("coverage",{}).get("readings",{}).get("rows",()):
        doc = ref["candidates"][0]["doc"]
        yield {"id":f"inspection-report-line/{doc}/p1/l{entry['line']}","type":"inspection_report_reading",
               "label":entry["quote"],"doc":doc,"page":1,"line":entry["line"]}


def issuance_node(ref):
    if ref.get("issued_ref"):
        c, = ref["candidates"]
        return {"id":ref["issued_ref"],"type":"inspection_report_date","label":c["issued"]["quote"],
                "doc":c["doc"],"page":c["page"],"line":c["issued"]["line"]}
    return None


def payment_day(graph, finding, *, require_window):
    from performance import DATE_LABELS
    from warranty_dates import RECEIPT, read_date

    window = finding.get("payment_window") or {}
    if finding["rule"]!="H05" or not finding.get("stage") or require_window and not window:
        return None
    banks = set(graph["documents_by_kind"].get("bank_receipt",())).intersection(finding["scope"])
    dates = [f for f in graph["facts"] if f["doc"] in banks and f["field"]=="paid_on"]
    if len(banks)!=1 or len(dates)!=1:
        return None
    paid, = dates
    loc = paid.get("source_line") or {}
    if paid["id"] not in finding["evidence"] or loc.get("text")!=paid["quote"] or not loc.get("number"):
        return None
    printed = read_date(paid,DATE_LABELS["paid_on"],RECEIPT)
    if not printed or window and (printed["ref"]!=window.get("paid_ref") or printed["iso"]!=window.get("paid_on")):
        return None
    return printed


def selection_detail(graph, finding, ref):
    if not ref.get("other_reports"):
        return ""
    from performance import day

    detail = " 签名所列报告号与所签原件的合同号在已核同类附件中唯一对应。"
    printed = payment_day(graph,finding,require_window=True)
    if not printed:
        return detail
    date = day(printed["iso"])
    for other in ref["other_reports"]:
        issued = other.get("issued")
        if other["contract"]["value"]!=ref["signed_contract"]["value"] or not issued:
            continue
        later = calendar_day(issued["value"])
        if later and later>date:
            detail += (f" 另附报告 {other['number']['value']} 第 {issued['line']} 行所载报告日期为 {later.isoformat()}，"
                       f"比本期回单第 {printed['line']} 行的付款日 {date.isoformat()} 晚 {(later-date).days} 天。"
                       "请另核付款当时已有的复验与签认依据。")
    return detail


def printed_fact(graph, finding, doc, field, labels):
    facts = []
    for f in graph["facts"]:
        if f["doc"]==doc and f["field"]==field:
            parts = re.split("[：:]",f["quote"],maxsplit=1)
            if len(parts)==2 and parts[0].strip() in labels:
                facts.append((f,parts[1].strip()))
            elif field!="payment_stage":
                return None
    if len(facts)!=1:
        return None
    f, value = facts[0]
    loc = f.get("source_line") or {}
    if (f["id"] not in finding["evidence"] or f["status"] not in ("confirmed","anchored") or not loc.get("number")
            or not loc.get("rects") or loc.get("text")!=f["quote"] or f["value"] not in (value,f["quote"])):
        return None
    owner = next((d for d in graph["documents"] if d["id"]==doc),{})
    pid = f"{doc}/p{f['page']}"
    page = next((n for n in graph["nodes"] if n["type"]=="page" and n["id"]==pid),{})
    if (not owner.get("sha256") or owner["sha256"]!=f.get("source_sha256") or not page.get("sha256") or
            page["sha256"]!=f.get("page_sha256") or {"from":pid,"to":f["id"],"type":"records","evidence":[f["id"]]} not in graph["edges"]):
        return None
    return f["id"],value


def payment_chronology(graph, finding, ref):
    from performance import DATE_LABELS, CONDITIONS, day, norm, stage_terms
    from stage_payments import SUCCESS
    from payment_execution import entry

    if not ref.get("issued_ref") or finding["rule"]!="H05" or not (stage:=finding.get("stage")):
        return None
    if finding.get("payment_change") or finding.get("payment_opinion") or not stage.get("clause_ref"):
        return None
    share, kind, condition = stage_terms(norm(stage["clause"]))
    if kind!="acceptance" or condition not in CONDITIONS["acceptance"] or share!=stage["share"]:
        return None
    paid = payment_day(graph,finding,require_window=False)
    contracts = set(graph["documents_by_kind"].get("contract",())).intersection(finding["scope"])
    if not paid or len(contracts)!=1 or entry(graph,paid["unit"]):
        return None
    contract, = contracts
    bank = paid["doc"]
    number = ref["signed_contract"]["value"]
    clause = printed_fact(graph,finding,contract,"payment_stage",{stage["name"]})
    payment = printed_fact(graph,finding,bank,"paid_on",DATE_LABELS["paid_on"])
    if (not clause or clause[0]!=stage["clause_ref"] or re.search(r"\d\s+\d",clause[1]) or
            norm(clause[1])!=norm(stage["clause"]) or not payment or payment[0]!=paid["ref"]):
        return None
    for doc,field,labels,values in (
            (contract,"contract_id",{"合同编号"},{number}), (bank,"contract_id",{"合同编号"},{number}),
            (bank,"transfer_status",{"交易状态","转账状态"},SUCCESS),
            (bank,"payment_designation",{"款项用途","付款用途","付款期次","对应期次","付款说明"},{stage["name"]})):
        source = printed_fact(graph,finding,doc,field,labels)
        if not source or source[1] not in values:
            return None
    candidate, = ref["candidates"]
    issued = calendar_day(candidate["issued"]["value"])
    paid_on = day(paid["iso"])
    check = {"reference":ref["id"],"report_ref":ref["issued_ref"],"report_on":issued.isoformat(),
             "paid_ref":paid["ref"],"paid_on":paid["iso"],"clause_ref":clause[0],"days":(issued-paid_on).days}
    if record := ref.get("receipt_record"):
        from inspection_report_receipts import compare
        check["receipt"] = compare(record,paid_on)
    return check


def chronology_detail(check):
    days = check["days"]
    report, payment = check["report_on"],check["paid_on"]
    if receipt := check.get("receipt"):
        from inspection_report_receipts import detail
        return f" 所引报告出具日为 {report}，本期回单付款日为 {payment}。" + detail(receipt)
    if days>0:
        return f" 所引报告日期 {report} 比本期回单付款日 {payment} 晚 {days} 天，请核实付款当时采用的终验依据。"
    if days<0:
        return f" 所引报告日期 {report} 比本期回单付款日 {payment} 早 {-days} 天，仍需核实付款前的收件和终验签认。"
    return f" 所引报告与本期付款的日期同为 {report}，日内先后、收件和终验签认仍待核。"


def sources(ref):
    yield ref["id"]
    if ref["signed_contract"]:
        yield ref["signed_contract"]["fact"]
    basis = ref.get("coverage",{}).get("basis",{})
    for key in sorted(basis):
        yield basis[key]["fact"]
    for doc in (*ref["candidates"], *ref.get("other_reports",())):
        yield doc["doc"]
        yield doc["doc"] + "/p1"
    for node in reading_nodes(ref):
        yield node["id"]


def relations(row, ref):
    yield {"from":row["id"], "to":ref["id"], "type":"requires_inspection_report", "evidence":[row["id"]]}
    if contract := ref["signed_contract"]:
        yield {"from":contract["fact"], "to":ref["id"], "type":"inspection_contract_number", "evidence":[contract["fact"]]}
    basis = ref.get("coverage",{}).get("basis",{})
    for key in sorted(basis):
        fact = basis[key]["fact"]
        yield {"from":fact, "to":ref["id"], "type":"inspection_scope_basis", "evidence":[fact]}
    for doc in ref["candidates"]:
        page = doc["doc"] + "/p1"
        yield {"from":page, "to":ref["id"], "type":"inspection_attachment_page", "evidence":[doc["doc"],page]}
    for doc in ref.get("other_reports",()):
        page = doc["doc"] + "/p1"
        yield {"from":page,"to":ref["id"],"type":"distinguishes_inspection_report",
               "evidence":[row["id"],ref["signed_contract"]["fact"],doc["doc"],page]}
    if date := issuance_node(ref):
        yield {"from":date["id"],"to":ref["id"],"type":"inspection_date_basis","evidence":[date["id"]]}
    for node in reading_nodes(ref):
        yield {"from":node["id"],"to":ref["id"],"type":"inspection_reading_basis","evidence":[node["id"]]}
