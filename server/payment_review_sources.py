"""Originals a person may cite when disposing of an issued payment finding."""

import hashlib
import re
from functools import cached_property

import payment_expenses
import payment_roster
import payment_delivery_scope as delivery_scope
import payment_fee_acceptance
import payment_mail_citations as mail_citations
import payment_rows
import payment_planned_date
import payment_service_period
from payment_identity import literal
from advance_guarantee import rectangles
from config import CaseError
from field_sources import check_cited_files


EXPENSE = re.compile(r"payment/expense/([1-9][0-9]{0,2})/[1-9][0-9]{0,2}")
PAGE_OR_FIELD = re.compile(r"d[0-9]{2,8}/p[1-9][0-9]{0,7}(?:/(?:[ft][1-9][0-9]{0,7}|h[a-f0-9]{12}))?")
REF = re.compile(r"(?:(?:expense-item|delivery-scope|fee-acceptance|payment-roster)/d[0-9]{2,8}/p[1-9][0-9]{0,7}/l[1-9][0-9]{0,7}|"+PAGE_OR_FIELD.pattern+")")
FINDING = re.compile(r"[A-Z][0-9]{2}-(?:[1-9][0-9]{0,7}|invalid)")
MAX_SELECTED = 8


def key(source):
    return (source.get("expense",""),source["ref"])


def requested(values):
    if not isinstance(values,list) or len(values)>MAX_SELECTED:
        raise CaseError("每条处理记录最多引用八处原文。",400)
    result = []
    for point in values:
        if (not isinstance(point,dict) or not isinstance(point.get("ref"),str) or not (REF.fullmatch(point["ref"]) or mail_citations.REF.fullmatch(point["ref"]))):
            raise CaseError("请选择本项检查可引用的原文。",400)
        if point["ref"].startswith(("expense-item/","delivery-scope/","fee-acceptance/","payment-roster/")):
            if set(point)!={"ref","expense"} or not isinstance(point["expense"],str) or not EXPENSE.fullmatch(point["expense"]):
                raise CaseError("原行需要对应的付款费用行。",400)
        elif set(point)!={"ref"}:
            raise CaseError("原件读数由服务端从所选版本取得。",400)
        result.append(key(point))
    if len(set(result))!=len(result):
        raise CaseError("同一处原文只能引用一次。",400)
    return sorted(result)


class Originals:
    def __init__(self, report, rows=None, *, read_mail=None):
        self.report = report
        self.graph = report["graph"]
        self.mail = mail_citations.Reader(self.graph,read_mail)
        self.rows = rows
        self.docs = {d["id"]:d for d in self.graph["documents"]}
        self.nodes = {n["id"]:n for n in self.graph["nodes"]}
        self.facts = {f["id"]:f for f in self.graph["facts"]}

    @cached_property
    def locations(self):
        return self.rows if self.rows is not None else payment_rows.locations(self.report)

    @cached_property
    def expense_review(self):
        return payment_expenses.hierarchy(self.report,self.locations)

    @cached_property
    def fees(self):
        ledger = self.graph.get(payment_expenses.SOURCE_KEY,{})
        if ledger.get("format")!=payment_expenses.FORMAT:
            return {}
        return {fee["key"]:(group["row"],fee) for group in (self.expense_review or {}).get("groups",[]) for fee in group["lines"]}

    @cached_property
    def invoice_pages(self):
        return {(p["doc"],p["page"]):p for p in self.graph.get(payment_expenses.SOURCE_KEY,{}).get("pages",[])}

    def page(self, doc, number):
        page_id = f"{doc}/p{number}"
        file, page = self.docs.get(doc), self.nodes.get(page_id)
        if not file or not page or page.get("type")!="page" or self.nodes.get(doc,{}).get("sha256")!=file["sha256"]:
            raise CaseError("原件或页图与这版底稿不一致。",409)
        return {"format":"payment-review-citation/v1","doc":doc,"page":number,"name":file["name"],
                **({"mail_source":file["mail_source"]} if "mail_source" in file else {}),
                "source_sha256":file["sha256"],"page_sha256":page["sha256"]}

    def expense(self, expense, finding=None):
        group = self.fees.get(expense)
        if not group:
            return []
        row,fee = group
        if finding and finding["id"] not in fee["checks"]:
            return []
        if finding and finding["rule"] == "F17":
            expected = self.roster_checks.get(expense)
            if not expected or any(expected[k] != finding.get(k) for k in expected):
                raise CaseError("具名清单所引原行与这笔分配不符。", 409)
            candidates = [self.roster_lines[ref] for ref in finding["roster"]["lines"]]
            return self.scoped_lines(finding,row,fee,candidates,payment_roster.PREFIX,"roster_line")
        if finding and finding["rule"]=="F14":
            return self.acceptance(finding,row,fee)
        if finding and finding["rule"]=="F13":
            return self.delivery(finding,row,fee)
        result = {}
        for s in fee["sources"]:
            doc,page = s["doc"],s["page"]
            page_id = f"{doc}/p{page}"
            if finding and page_id not in finding["evidence"]:
                continue
            if finding and finding["rule"] == "F12":
                origin = finding["fee_category"]["origin"] or {}
                if (origin.get("kind"),origin.get("doc"),origin.get("page"),origin.get("line")) != ("line",doc,page,s["line"]):
                    continue
            base = self.page(doc,page)
            issued = self.invoice_pages.get((doc,page),{})
            if any(issued.get(k)!=base[k] for k in ("source_sha256","page_sha256")):
                raise CaseError("费用引文和原件的归档摘要不一致。",409)
            for number,quote,kind in (("line","quote","expense_line"),("header_line","header_quote","expense_header")):
                if number not in s:
                    continue
                ref = f"expense-item/{page_id}/l{s[number]}"
                entry = {**base,"kind":kind,"ref":ref,"payrow":row,"expense":expense,"description":fee["description"],
                         "line":s[number],"quote":s[quote],"text_sha256":self.nodes[page_id]["text_sha256"]}
                if ref in result and result[ref]!=entry:
                    raise CaseError("同一费用引用了不一致的发票原文。",409)
                result[ref] = entry
        return list(result.values())

    @cached_property
    def roster_lines(self):
        return payment_roster.line_index(self.graph)

    @cached_property
    def roster_checks(self):
        return {f["roster"]["expense"]: f for f in payment_roster.issued(self.graph)}

    @cached_property
    def delivery_lines(self):
        return {delivery_scope.line_key(page,line):(page,line) for page in self.graph.get(delivery_scope.KEY,{}).get("pages",())
                if page["native"] for line in page["lines"]}

    def delivery(self,finding,row,fee):
        meta=finding["delivery_scope"]
        if (meta["expense"]!=fee["key"] or meta["recipient"]!="payment/recipient/"+row
                or not {meta["recipient"],meta["expense"]}.issubset(finding["evidence"])):
            raise CaseError("交付范围所据原行与本版收款人或费用不符。",409)
        candidates=[]
        origin=meta["invoice"]
        if origin:
            page=self.invoice_pages.get((origin["doc"],origin["page"]))
            if origin["kind"]=="line":
                original_line=next((s for s in (page or {}).get("lines",()) if s["line"]==origin["line"]),None)
                matches=bool(original_line and original_line["quote"]==origin["quote"]
                             and payment_expenses.read_row(original_line)[0]==literal(fee["description"])
                             and self.graph[delivery_scope.KEY]["invoice_rects"].get(delivery_scope.line_key(origin,origin))==origin["rects"])
            else:
                fact=self.facts.get(origin.get("ref"),{})
                native=fact.get("source_line") or {}
                matches=(origin["kind"]=="fact" and fact.get("field")=="subject" and literal(fact["value"])==literal(fee["description"])
                         and (fact["doc"],fact["page"],native.get("number"),native.get("text"),native.get("rects"))==
                         (origin["doc"],origin["page"],origin["line"],origin["quote"],origin["rects"]))
            if not matches:
                raise CaseError("所引发票项目与本费用的票面原行不一致。",409)
            candidates.append((page,origin,"invoice","发票项目"))
        for section,refs in (("clause",meta["lines"]),("binding",meta["bindings"])):
            for ref in refs:
                record=self.delivery_lines.get(ref)
                if not record:
                    raise CaseError("本版合同原件未收录所引条款。",409)
                page,line=record
                annex=page["unit"] in meta["annexes"]
                if page["unit"]!=meta["contract"] and not annex:
                    raise CaseError("条款与本费用所据的合同或附件不一致。",409)
                label="附件归属" if section=="binding" else "附件条款" if annex else "合同条款"
                if section=="clause" and line["kind"] in {"version","additional_title"}:
                    label="合同版本" if line["kind"]=="version" else "材料标题"
                candidates.append((page,line,section,label))
        return self.scoped_lines(finding,row,fee,candidates,"delivery-scope","delivery_scope_line")

    @cached_property
    def issued_acceptance(self):
        return {f["fee_acceptance"]["expense"]:f for f in payment_fee_acceptance.reissued(self.graph)}

    @cached_property
    def receipt_lines(self):
        return {delivery_scope.line_key(p,line):(p,line) for p in self.graph.get(payment_fee_acceptance.KEY,{}).get("pages",())
                if p["native"] for line in p["lines"]}

    def acceptance(self,finding,row,fee):
        expected=self.issued_acceptance.get(fee["key"])
        if not expected or any(finding.get(k)!=v for k,v in expected.items()):
            raise CaseError("所引验收资料与本费用的记录不一致。",409)
        meta=expected["fee_acceptance"]
        labels={"subject":"验收项目","result":"验收结论","stage":"验收范围","signer":"签认栏","date":"验收日期",
                "number":"验收单号","note":"保留事项","title":"资料标题","contract_id":"合同编号","buyer":"采购方","seller":"供应方",
                "table_header":"验收表头","table_issue":"表头 · 版式待核","table_opinion":"整体验收意见"}
        candidates=[]
        questions={q['row']:q for q in meta.get('identity_questions',())}
        for ref in (*meta["lines"],*meta["bindings"]):
            page,line=self.receipt_lines[ref]
            field=line["kind"]
            if page["unit"] not in meta["receipts"]:
                raise CaseError("所引验收单与本费用不一致。",409)
            section="binding" if ref in meta["bindings"] else field
            label="本项验收明细" if "table" in line else labels[field]
            if ref in questions:
                section="identity_row"
                label="合同号待核原行" if questions[ref]['field']=='contract_id' else "供应方待核原行"
            if field=="signer":
                label="签认栏 · 已核图" if line["confirmed"] else "签认栏 · 待核图"
            candidates.append((page,line,section,label))
        sources=self.scoped_lines(finding,row,fee,candidates,"fee-acceptance","fee_acceptance_line")
        for source in sources:
            if source['section']=='identity_row':
                source['identity_question']=questions[source['ref'].removeprefix('fee-acceptance/')]
        return sources

    def scoped_lines(self,finding,row,fee,candidates,prefix,kind):
        result=[]
        for page,line,section,label in candidates:
            if not page or page["unit"] not in finding["scope"] or f"{page['doc']}/p{page['page']}" not in finding["evidence"]:
                raise CaseError("费用依据未引用所选原页。",409)
            base=self.page(page["doc"],page["page"])
            node=self.nodes[f"{page['doc']}/p{page['page']}"]
            if any(page[k]!=base[k] for k in ("source_sha256","page_sha256")) or node["layer"]!="text":
                raise CaseError("费用所引原页与已归档原件不符。",409)
            if rectangles(line["rects"]):
                result.append({**base,"kind":kind,"section":section,"label":label,
                               "ref":prefix+"/"+delivery_scope.line_key(page,line),"expense":fee["key"],"payrow":row,
                               "description":fee["description"],"line":line["line"],"quote":line["quote"],
                               **({"worksheet":line["worksheet"]} if "worksheet" in line else {}),
                               **({"table":line["table"]} if kind=="fee_acceptance_line" and "table" in line else {}),
                               "rects":line["rects"],"text_sha256":node["text_sha256"]})
        return result

    def selected(self, finding, keys, choices):
        result = []
        for key in keys:
            if mail_citations.REF.fullmatch(key[1]):
                result.append(self.mail.resolve(finding,key[1]))
            else:
                result.extend(selected(choices,[key]))
        return result

    def choices(self, finding):
        result = {}
        owners = [row for row in self.locations if finding["id"] in row["checks"] or finding["id"] in row.get("terms",())]
        row = owners[0] if len(owners)==1 else None
        for ref in finding["evidence"]:
            if ref.startswith("payment/expense/") and (finding["rule"] in payment_expenses.INVOICE_RULES or finding["rule"] in {"F13","F14","F17"}):
                for entry in self.expense(ref,finding):
                    result[key(entry)] = entry
        for ref in finding["evidence"]:
            fact = self.facts.get(ref)
            if fact:
                doc,page = fact["doc"],fact["page"]
            elif self.nodes.get(ref,{}).get("type")=="page":
                doc,n = ref.split("/p")
                page = int(n)
            else:
                continue
            base = self.page(doc,page)
            if fact and any(not fact.get(k) for k in ("source_sha256","page_sha256")):
                continue
            if fact and any(fact.get(k)!=base[k] for k in ("source_sha256","page_sha256")):
                raise CaseError("字段的来源摘要与该版原页不符。",409)
            page_id = f"{doc}/p{page}"
            if row and (ref in row["facts"] or page_id in row.get("cited_pages",()) or any(r.startswith(page_id+"/") for r in row["facts"])):
                base["payrow"] = row["key"]
            node = self.nodes[page_id]
            line = (fact or {}).get("source_line") or {}
            if (node.get("layer")=="text" and node.get("text_sha256") and type(line.get("number")) is int and line["number"]>0
                    and isinstance(line.get("text"),str) and line["text"].strip() and rectangles(line.get("rects"))):
                entry = {**base,"kind":"field","ref":ref,"field":fact["field"],"label":fact.get("label") or fact["field"],"line":line["number"],
                         "quote":line["text"],"text_sha256":node["text_sha256"]}
            else:
                entry = {**base,"kind":"page","ref":page_id}
            result[key(entry)] = entry
        return result


def selected(choices, keys):
    if any(k not in choices for k in keys):
        raise CaseError("所选原文未归属本版检查或费用行。",404)
    return [choices[k] for k in keys]


def period_hold_lines(originals, finding, row):
    planned = finding["rule"] == "F11"
    period = finding["planned_date" if planned else "service_period"]
    notes = [(h, s) for h in period["holds"] for s in h.get("lines", ())]
    if not notes:
        return []
    recipient = "payment/recipient/" + row
    if recipient not in finding["evidence"] or (planned and period["recipient"] != recipient) or (
            not planned and period["expense"] not in finding["evidence"]):
        raise CaseError("日期引文与本项检查的费用或收款分配不符。", 409)
    ledger = originals.graph[payment_planned_date.KEY if planned else payment_service_period.KEY]
    lines = {(p["doc"], p["page"], s["line"]): (p, s["quote"]) for p in ledger["pages"]
             if p["unit"] in finding["scope"] and p["native"] for s in p["lines"]}
    sources = {}
    for hold, note in notes:
        doc, page, line = note["doc"], note["page"], note["line"]
        address = (doc, page, line)
        saved, quote = lines.get(address, ({}, None))
        ref = f"{doc}/p{page}"
        physical = originals.page(doc, page)
        if (quote != note["quote"] or ref not in hold["refs"] or ref not in finding["evidence"]
                or any(saved.get(k) != physical[k] for k in ("source_sha256", "page_sha256"))
                or saved.get("text_sha256") != originals.nodes[ref].get("text_sha256")):
            raise CaseError("日期待核引文与所据原行不一致。", 409)
        sources[address] = {**physical, "kind": "period_line", "ref": ref, "line": line, "quote": quote,
                            "label": "付款条件" if planned else "期间条款", "payrow": row, "text_sha256": saved["text_sha256"]}
    return list(sources.values())


def verify_text(sources, read_text):
    pages = {}
    for s in sources:
        if "line" not in s or s.get("kind")==mail_citations.KIND:
            continue
        address = (s["doc"],s["page"])
        if address not in pages:
            text = read_text(*address)
            if not isinstance(text,str):
                raise CaseError("缺少所引原页的文字层。",409)
            pages[address] = (text.splitlines(),hashlib.sha256(text.encode()).hexdigest())
        lines,digest = pages[address]
        if s["text_sha256"]!=digest or not 1<=s["line"]<=len(lines) or lines[s["line"]-1]!=s["quote"]:
            raise CaseError("所引原文与这版页文字的摘要或物理行不一致。",409)


def verify_files(db, folder, case_id, graph, sources):
    def read(doc,page):
        row = db.execute("SELECT text FROM pages WHERE case_id=? AND doc=? AND number=?",(case_id,doc,page)).fetchone()
        return row["text"] if row else None
    verify_text(sources,read)
    mail_citations.check_attachments(folder,graph,sources)
    pages = {(s["doc"],s["page"]):s for s in sources if s.get("kind")!=mail_citations.KIND}
    check_cited_files(db,case_id,folder,graph,pages.values())
