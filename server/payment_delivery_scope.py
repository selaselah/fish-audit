"""Compare a declared expense and its printed invoice item with attributable contract scope."""

from collections import Counter, defaultdict
import re

from advance_guarantee import rectangles
import payment_categories
import payment_expenses as expenses
from payment_identity import PaymentIdentities, PREFIX, literal
from protocol import canonical

KEY = "payment_delivery_scope"
FORMAT = "payment-delivery-scope/1"
SINCE = "2026.12.04.05"
RULE = ("费用项目与合同交付范围", "用本行票面项目核对同一合同及其范围附件逐字列入或排除的项目。范围冲突、证据不完整或仅有概括描述时交财务复核。")
ANNEX_TITLES = {"合同交付范围附件","交付范围附件","服务范围附件","合同交付清单附件","合同附件:交付范围清单"}
LABELS = {
    "include": {"交付项目","交付范围","服务范围","包含项目","列入交付范围","交付范围包括","本合同包含"},
    "exclude": {"排除项目","不含项目","不包含项目","不在交付范围","交付范围不包括","本合同不含"},
    "description": {"服务内容","服务描述","采购标的","项目名称","交付说明","范围说明"},
    "annex_ref": {"交付范围附件编号","范围附件编号","交付清单附件编号"},
    "annex_id": {"附件编号","清单编号"}, "parent": {"所附合同编号","主合同编号","对应合同编号","原合同编号"},
}
ROLES = {label:role for role,labels in LABELS.items() for label in labels}
SCOPE_CUE = re.compile(r"交付范围|交付项目|服务范围|范围附件|交付清单|交付内容|项目清单|以上项目|上述项目|另行约定|不予提供|不包含|不包括|除外|范围变更")
QUALIFIER = re.compile(r"另行|另议|另计|除外|不含|不包[括含]|不纳入|不予|不提供|取消|停止|终止|作废|除非|仅限|限于|仅在|如需|另签|以.+为准|详见|视情况|为条件|待确认|可选|暂定|(?:但|除|若|如|仅|限|须|需|待|以).{0,12}[按经在有待同确另签议结]|[()（）:：;；。!?！？]")
VERSION_CUE = re.compile(r"草案|草稿|作废|已废止|未定稿|讨论稿|签署前版本|征求意见稿|修订草稿")
MAIN_TITLE = re.compile(r"[A-Za-z0-9\u3400-\u9fff ·（）()_-]{0,45}(?:合同|协议)书?")
ATTACHMENT_TITLE = re.compile(r"^(?:合同)?(?:附件|附表|附录)(?:[一二三四五六七八九十0-9]+|\s*[:：])|^.{0,20}补充协议(?:书)?$")
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,95}")
ANNEX_POINTER = re.compile(r"(?:详见|见|以)\s*(?:交付范围|交付清单|服务范围)?附件(?:编号)?\s*:?\s*("+IDENTIFIER.pattern+r")(?:\s*为准)?[。]?")
TEXT_FIELDS = ("buyer","seller","contract_id")


def requested(request):
    return any(row.get("expenses") for row in (request or {}).get("recipients", ()))


def labelled(quote, names):
    text = literal(quote)
    if text in ANNEX_TITLES:
        return "annex_title", text
    if VERSION_CUE.search(text):
        return "version", text
    if ATTACHMENT_TITLE.search(text):
        return "additional_title",text
    if MAIN_TITLE.fullmatch(text):
        return "main_title", text
    label, sep, value = text.partition(":")
    if sep and label.strip() in ROLES:
        role,body = ROLES[label.strip()],value.strip()
        pointer = ANNEX_POINTER.fullmatch(body) if role=="include" else None
        return ("annex_ref",pointer[1]) if pointer else (role,body)
    for field in TEXT_FIELDS:
        match = PREFIX[field].match(text)
        if match:
            return field, text[match.end():].strip()
    if SCOPE_CUE.search(text) or any(name and name in text for name in names):
        return "mention", text
    return None, None


def sources(graph, read_text, read_layout=None):
    names = {literal(f["description"]) for r in graph["payment_request"]["recipients"] for f in r.get("expenses", ())}
    kinds = defaultdict(set)
    for kind, units in graph["documents_by_kind"].items():
        for unit in units:
            kinds[unit].add(kind)
    sections = {n["id"] for n in graph["nodes"] if n["type"] == "document_section"}
    docs = {d["id"]:d for d in graph["documents"]}
    reviewed_word = {w["doc"] for w in graph.get("contract_word_reviews",{}).get("documents",())
                     if w["coverage"]=="complete" and w["count"]==0 and not w["limitations"]
                     and w["original_sha256"]==docs[w["doc"]]["sha256"]}
    partial = {g["id"] for g in graph.get("gaps", ()) if g.get("quality") in {"partial","unreadable","section_unresolved","uncovered_title"}}
    pages = []
    invoice_rects = {}
    complete_invoices = []
    invoice_numbers = expenses.source_numbers(graph)
    for node in graph["nodes"]:
        if node["type"] != "page":
            continue
        doc, page = node["id"].split("/p")
        page = int(page)
        unit = "unit/"+node["id"] if "unit/"+node["id"] in sections else doc
        native = node.get("layer") == "text"
        if native and read_text is None:
            raise ValueError("交付范围核对需要本版原页文字。")
        raw = (read_text(doc,page) or "") if native else ""
        text_lines = raw.splitlines()
        complete = native and node.get("clause_text_only") is True and node["id"] not in partial
        if docs[doc].get("ext") in {".doc",".docx"} and doc not in reviewed_word:
            complete = False
        if "invoice" in kinds[unit] and complete:
            complete_invoices.append(node["id"])
        layout = (read_layout(doc,page) or {}).get("lines",{}) if native and read_layout else {}
        for n in invoice_numbers.get((doc,page),()):
            if rectangles(layout.get(n)):
                invoice_rects[f"{doc}/p{page}/l{n}"] = layout[n]
        printed = {literal(line) for line in text_lines}
        annex = not ANNEX_TITLES.isdisjoint(printed)
        stray_scope = any(ROLES.get(line.partition(":")[0].strip()) in {"include","exclude","annex_ref"} for line in printed)
        if kinds[unit] and not (kinds[unit] & {"contract","contract_addendum"} or annex or stray_scope or node["id"] in partial):
            continue
        lines = []
        for n,quote in enumerate(text_lines,1):
            role,value = labelled(quote,names)
            if role:
                lines.append({"line":n,"kind":role,"value":value,"quote":quote,"rects":layout.get(str(n),[])})
        pages.append({"unit":unit,"doc":doc,"page":page,"kinds":sorted(kinds[unit]),"native":native,
                      "complete":complete,
                      "source_sha256":docs[doc]["sha256"],"page_sha256":node["sha256"],"text_sha256":node.get("text_sha256"),
                      "lines":lines})
    return {"format":FORMAT,"pages":pages,"invoice_rects":invoice_rects,"complete_invoices":complete_invoices}


def line_key(page, line):
    return f"{page['doc']}/p{page['page']}/l{line['line']}"


class Material:
    def __init__(self, unit, pages):
        self.unit = unit
        self.pages = pages
        self.complete = all(p["complete"] for p in pages)
        self.lines = [(p,line) for p in pages for line in p["lines"]]
        self.by_kind = defaultdict(list)
        for p,line in self.lines:
            self.by_kind[line["kind"]].append((p,line))
        self.kinds = {k for p in pages for k in p["kinds"]}
        self.annex = bool(self.by_kind["annex_title"])

    def values(self, field):
        return {line["value"] for _,line in self.by_kind[field]}

    def agrees(self, expected):
        return all(self.values(k)=={v} and all(rectangles(line["rects"]) for _,line in self.by_kind[k]) for k,v in expected.items())

    def belongs_elsewhere(self, expected):
        if not self.complete:
            return False
        pairs = [(self.values(k),expected[k],self.by_kind[k]) for k in ("buyer","seller")]
        pairs.append((self.values("parent") | self.values("contract_id"),expected["contract_id"],
                      self.by_kind["parent"] + self.by_kind["contract_id"]))
        return any(len(values)==1 and wanted not in values and all(rectangles(line["rects"]) for _,line in lines)
                   for values,wanted,lines in pairs)


def named_contract(graph, materials, identities, parent, payer, row):
    reference = literal(row.get("reference",""))
    expected = {"buyer":literal(payer),"seller":literal(row["name"]),"contract_id":reference}
    if not reference:
        return None, [], [], "本收款行未填合同编号，请指定所据合同。"
    mains = [u for u in graph["documents_by_kind"].get("contract",()) if u in materials and not materials[u].annex]
    matches,disputed = identities.resolve(mains,payer,row["name"],reference)
    if len(matches)!=1 or disputed:
        reason = "有多份同号同双方合同，请核对适用版本。" if len(matches)>1 else "合同编号或购销双方未唯一对应，请核对本行合同。"
        return None, [], [], reason
    main = materials[matches[0]]
    title=main.by_kind["main_title"]
    if len(title)!=1 or main.by_kind["additional_title"] or not rectangles(title[0][1]["rects"]):
        return main, [], [], "合同原件标题、正文与附件边界尚需核对，请确认适用文本。"
    links = [e for e in graph["edges"] if e["type"]=="payment_contract_basis" and e["from"]==parent]
    if (len(links)!=1 or links[0]["to"]!=main.unit or not main.complete or main.by_kind["version"] or not main.agrees(expected)):
        return main, [], [], "合同主体、编号或原页尚需核图。"
    evidence = list(links[0]["evidence"])
    annexes = [m for m in materials.values() if m.annex]
    annex_ids = main.values("annex_ref")
    if any(not IDENTIFIER.fullmatch(v) for v in annex_ids) or any(not rectangles(line["rects"]) for _,line in main.by_kind["annex_ref"]):
        return main, [], evidence, "合同所引范围附件编号无法逐字定位。"
    linked = []
    for ident in sorted(annex_ids):
        hits = [m for m in annexes if ident in m.values("annex_id") and not m.belongs_elsewhere(expected)]
        if len(hits)!=1:
            return main, [], evidence, "合同所引范围附件缺失或存在同编号的多个版本。"
        annex, = hits
        if (not annex.complete or len(annex.by_kind["annex_title"])!=1 or annex.by_kind["main_title"] or annex.by_kind["additional_title"] or annex.by_kind["version"]
                or {p["doc"] for p in main.pages} & {p["doc"] for p in annex.pages}
                or not annex.agrees({"buyer":expected["buyer"],"seller":expected["seller"],"annex_id":ident})
                or (annex.values("parent") | annex.values("contract_id")) != {reference}
                or not all(rectangles(line["rects"]) for k in ("parent","contract_id","annex_title") for _,line in annex.by_kind[k])):
            return main, [], evidence, "范围附件的主合同号、双方或原页不完整，请核对附件归属。"
        linked.append(annex)
    receipts=set()
    if "payment_fee_acceptance" in graph:
        from payment_fee_acceptance import printed_receipt
        receipt_pages=defaultdict(list)
        for p in graph["payment_fee_acceptance"]["pages"]:
            receipt_pages[p["unit"]].append(p)
        receipts={u for u,pages in receipt_pages.items() if not any(p["kinds"] for p in pages) and printed_receipt(Material(u,pages))}
    for m in materials.values():
        if m.unit in receipts:
            continue
        if m is main or m in linked:
            continue
        if m.belongs_elsewhere(expected):
            continue
        return main,linked,evidence,"另有未确认适用关系的范围材料或补充协议，请核对原件和版本。"
    return main, linked, evidence, None


def compare(materials, item, names):
    matching, other, ambiguous = [], [], []
    name = literal(item["description"])
    for material in materials:
        for p,line in material.lines:
            role,body = line["kind"],line["value"]
            if role not in {"include","exclude","description","mention"}:
                continue
            ref = line_key(p,line)
            body = body.rstrip("。.").strip()
            tokens = [v.strip() for v in re.split(r"[、,，]",body)]
            qualified = QUALIFIER.search(body)
            if role in {"include","exclude"} and name in tokens and all(tokens) and not qualified and rectangles(line["rects"]):
                matching.append((ref,role))
            elif ((name in body and (qualified or role!="description"))
                  or (role=="mention" or qualified or not rectangles(line["rects"])) and
                     (re.search(r"以上|上述|全部|所有|其余|其他项目",body) or not any(n in body for n in names-{name}))):
                ambiguous.append(ref)
            else:
                other.append(ref)
    roles = {role for _,role in matching}
    selected = [ref for ref,_ in matching]
    if len(roles)>1:
        return "risk","conflict","同一项目既被列入又被排除，请核对适用条款。",selected+ambiguous
    if ambiguous:
        return "missing","unclear","合同含概括描述、限定条件或待定位原文，请核对交付边界。",selected+ambiguous
    if roles=={"exclude"}:
        return "issue","excluded","合同交付条款明确排除此票面项目，请补充相应的约定。",selected
    if roles=={"include"}:
        return "ok","included","已归属的发票项目在合同交付条款中逐字列入。",selected
    return "missing","unlisted","合同及已关联附件未逐字列明本票面项目，请补充约定或交付范围。",other


def issued(graph, project_checks=None):
    ledger=graph.get(KEY)
    if ledger is None:
        return []
    request=graph["payment_request"]
    by_unit=defaultdict(list)
    for p in ledger["pages"]:
        by_unit[p["unit"]].append(p)
    materials={unit:Material(unit,pp) for unit,pp in by_unit.items()}
    identities=PaymentIdentities(graph)
    by_fee={ref:f for f in (expenses.issued(graph) if project_checks is None else project_checks)
            if f[0]=="F08" for ref in f[3] if ref.startswith("payment/expense/")}
    invoice_pages=defaultdict(list)
    for p in graph[expenses.SOURCE_KEY]["pages"]:
        invoice_pages[p["unit"]].append(p)
    complete_invoices=set(ledger["complete_invoices"])
    facts={f["id"]:f for f in graph["facts"]}
    uses=Counter((literal(f.get("invoice_id","")),literal(f["description"])) for r in request["recipients"] for f in r.get("expenses",()))
    names={label for _,label in uses}
    result=[]
    for i,row in enumerate(request["recipients"],1):
        if not row.get("expenses"):
            continue
        parent=f"payment/recipient/{i}"
        main,annexes,contract_refs,hold=named_contract(graph,materials,identities,parent,request["payer"],row)
        contracts=([main] if main else [])+annexes
        for j,item in enumerate(row["expenses"],1):
            fee=expenses.expense_id(i,j)
            project=by_fee[fee]
            origin,reason=payment_categories.original(item,project,invoice_pages,facts,uses)
            if origin:
                if origin["kind"]=="fact":
                    native=facts[origin["ref"]].get("source_line") or {}
                    origin={**origin,"line":native.get("number"),"quote":native.get("text"),"rects":native.get("rects")}
                else:
                    origin={**origin,"rects":ledger["invoice_rects"].get(line_key(origin,origin))}
                if (not all(f"{p['doc']}/p{p['page']}" in complete_invoices for p in invoice_pages[project[4][0]])
                        or not rectangles(origin["rects"])):
                    origin,reason=None,"票面项目尚需逐页核图。"
            refs=[parent,fee,*contract_refs]
            scope=[m.unit for m in contracts]
            if origin:
                refs.extend(project[3])
                refs.append(f"{origin['doc']}/p{origin['page']}")
                scope.extend(project[4])
            rows=[]
            if hold or not origin:
                status,state="missing","unresolved"
                detail=" ".join(msg for msg in (reason,hold) if msg)
                if hold and main:
                    rows=[line_key(p,line) for p,line in main.lines if line["kind"] in {"version","additional_title"}]
            else:
                status,state,detail,rows=compare(contracts,item,names)
            bindings=[line_key(p,line) for m in contracts for p,line in m.lines
                      if line["kind"] in {"annex_ref","annex_id","parent","annex_title"} or annexes and line["kind"] in TEXT_FIELDS]
            refs.extend(r.rsplit("/l",1)[0] for r in rows+bindings)
            if main and not rows:
                refs.append(f"{main.pages[0]['doc']}/p{main.pages[0]['page']}")
            meta={"recipient":parent,"expense":fee,"invoice":origin,"contract":main.unit if main else None,
                  "annexes":[m.unit for m in annexes],"state":state,"lines":rows,"bindings":bindings}
            result.append({"rule":"F13","status":status,"detail":detail,"evidence":list(dict.fromkeys(refs)),
                           "scope":list(dict.fromkeys(scope)),"delivery_scope":meta})
    return result


def verify(graph,findings,version,read_text=None):
    enabled=requested(graph.get("payment_request")) and (version or SINCE)>=SINCE
    if (KEY in graph)!=enabled:
        raise ValueError("费用交付范围检查与提单或规则版本不符。")
    if enabled:
        ledger=graph[KEY]
        if ledger.get("format")!=FORMAT:
            raise ValueError("费用交付范围原文格式不符。")
        if read_text:
            # Coordinates are independently reproduced from the submitted bytes during signoff and export.
            layouts={(p["doc"],p["page"]):{"lines":{str(s["line"]):s["rects"] for s in p["lines"]}} for p in ledger["pages"]}
            for ref,rects in ledger["invoice_rects"].items():
                page,line=ref.rsplit("/l",1)
                doc,number=page.split("/p")
                layouts.setdefault((doc,int(number)),{"lines":{}})["lines"][line]=rects
            if ledger!=sources(graph,read_text,lambda d,n:layouts.get((d,n))):
                raise ValueError("合同范围条款与原页文字或物理位置不符。")
    if findings is not None:
        keys=("rule","status","detail","evidence","scope","delivery_scope")
        actual=[{k:f.get(k) for k in keys} for f in findings if f["rule"]=="F13"]
        if canonical(actual)!=canonical(issued(graph)):
            raise ValueError("合同交付范围结果与本行费用、发票项目或合同原文不符。")
