"""Compare the submitted payment date with each recipient's own written deadline."""

import hashlib
import re
from collections import defaultdict
from datetime import date, timedelta

import payment_windows
from cn_workdays import SOURCE_KEY, after_workdays
from delivery_batches import ordinal
from payment_expense_period import day
from payment_identity import LABELS as ID_LABELS, PaymentIdentities, bound_reading, literal
from quality_references import incomplete_number
from warranty_terms import NO_EXTENSION


KEY = "payment_planned_date_sources"
FORMAT = "payment-planned-date/1"
SINCE = "2026.12.04.02"
RULE = ("计划付款日与合同期限", "按本行收款人、付款主体和合同编号定位原件，将申请中的计划付款日与合同明列或按约推算的期限逐行对照。")
TITLE = "voucher_confirmation"
TITLES = ("凭证确认单", "结算凭证确认单", "付款凭证确认单")
FIELD_LABELS = {"voucher_confirmed_on": ("凭证确认日期","凭证确认日","结算凭证确认日期"),
                "voucher_confirmation_status": ("凭证确认状态","凭证确认结果")}
SIGNED_LABELS = ("签订日期","签约日期","签署日期","合同签订日期")
TERM = payment_windows.FIELD
DATE_FIELDS = {**FIELD_LABELS,"signed_on":SIGNED_LABELS,"accepted_on":("验收日期","验收时间"),"effect_on":("实际生效日期","合同生效日期","生效日期")}
TRIGGERS = {"合同签订":"signed","签订合同":"signed","合同签署":"signed","合同生效":"effect",
            "凭证确认":"voucher","结算凭证确认":"voucher","验收合格":"acceptance","最终验收合格":"acceptance","终验合格":"acceptance"}
TRIGGER_NAMES = {"signed":"合同签订","effect":"合同生效","voucher":"凭证确认","acceptance":"验收合格"}
RELATIVE = re.compile(r"(?:自)?("+"|".join(TRIGGERS)+r")(?:后|次日起|之日后)\s*("+payment_windows.NUMBER+r")\s*(?:个)?(工作日|自然日|日|天)内(?:应)?(?:支付|付款|付清)?")
PHASE = re.compile(payment_windows.PHASE.pattern+r"|分期|分[两二三四五六七八九十0-9]+期|分批(?:付款|支付)|分次(?:付款|支付)")
CHANGE = re.compile(r"(?:付款|支付|结算|期限|凭证确认).{0,14}(?:变更|改为|调整|待定|另议|延期|延至|顺延|暂缓|取消|撤销|以.+为准)|(?:变更|另行约定|补充约定|延期|顺延|暂缓|撤销|取消).{0,18}(?:付款|支付|结算|凭证确认)|遇.{0,10}(?:周末|休假日|节假日).{0,8}顺延|每(?:周|月).{0,12}(?:统一|集中)(?:支付|付款)|草案|草稿|未签订|待签订|未签署|待签署|未签约|未生效|未盖章|待盖章|合同已解除|合同已终止|已作废|待确认|暂不确认|确认已撤回")
LABEL_FIELDS = {v:k for k,labels in {**DATE_FIELDS,**ID_LABELS,"base_contract_ref":("原合同编号","原合同号")}.items() for v in labels}
FIELDS = {TERM, TITLE, "contract", "contract_addendum","payment_stage","payment_term","base_contract_ref",
          "acceptance","accepted_on","acceptance_result","acceptance_scope","acceptance_signer",*DATE_FIELDS,*ID_LABELS}


def requested(request):
    return bool((request or {}).get("application",{}).get("planned_on"))


def clause(raw):
    label,body = payment_windows.split_line(raw)
    if label not in payment_windows.ENDING:
        return None
    body = body.removesuffix("。").strip()
    parts = re.fullmatch(r"([^(),]+)(?:\s*\(([^(),]+)\)|\s*,\s*([^(),]+))?",body)
    if not parts:
        return None
    core,suffix,after = parts.groups()
    suffix = (suffix or after or "").strip()
    if suffix and suffix not in NO_EXTENSION | payment_windows.NATIONAL:
        return None
    value = day(core.strip())
    if value and label in ("最迟付款日","最迟支付日","付款截止日","支付截止日") and suffix not in payment_windows.NATIONAL:
        return {"trigger":"fixed","basis":"fixed","fixed":value,"count":None,"calendar":None,"unadjusted":suffix in NO_EXTENSION}
    match = RELATIVE.fullmatch(core.strip())
    if not match:
        return None
    event,count,unit = match.groups()
    count = int(count) if count.isascii() else ordinal(count)
    work = unit=="工作日"
    if not count or (work and suffix in NO_EXTENSION) or (not work and suffix in payment_windows.NATIONAL):
        return None
    return {"trigger":TRIGGERS[event],"basis":"working" if work else "calendar","fixed":None,"count":count,
            "calendar":SOURCE_KEY if suffix in payment_windows.NATIONAL else None,"unadjusted":suffix in NO_EXTENSION}


def describe(raw):
    label,_ = payment_windows.split_line(raw)
    if payment_windows.label_matches(label):
        return TERM
    if label in LABEL_FIELDS:
        return LABEL_FIELDS[label]
    if payment_windows.mentions(raw) or PHASE.search(raw) or CHANGE.search(raw):
        return "condition"
    return None


def sources(graph,read_text):
    facts = defaultdict(list)
    for fact in graph["facts"]:
        if fact["field"] in FIELDS:
            facts[fact["doc"],fact["page"]].append(fact)
    owned = {(e["from"],e["type"],ref) for e in graph["edges"] if e["type"] in FIELDS for ref in e["evidence"]}
    kinds = defaultdict(list)
    for kind,units in graph["documents_by_kind"].items():
        for unit in units:
            kinds[unit].append(kind)
    sections = {(u["source"],u["page"]):u["id"] for u in graph.get("audit_documents",()) if "source" in u}
    gaps = defaultdict(list)
    for gap in graph.get("gaps",()):
        gaps[gap["doc"],gap["page"]].append(gap)
    docs = {d["id"]:d["sha256"] for d in graph["documents"]}
    pages = []
    for node in graph["nodes"]:
        if node["type"]!="page":
            continue
        doc,n = node["id"].rsplit("/p",1)
        page = int(n)
        unit = sections.get((doc,page),doc)
        native = node.get("layer")=="text"
        text = read_text(doc,page) if native and read_text is not None else ""
        if native and (not isinstance(text,str) or hashlib.sha256(text.encode()).hexdigest()!=node.get("text_sha256")):
            raise ValueError("计划付款日所据原页文字与底稿摘要不符。")
        observations = facts[doc,page]
        anchored = defaultdict(list)
        for f in observations:
            source = f.get("source_line") or {}
            if source.get("rects"):
                anchored[source["number"],source["text"]].append(f)
        lines = []
        located = set()
        for i,raw in enumerate(text.splitlines(),1):
            field = describe(raw)
            seen = anchored[i,raw]
            if not field and not seen:
                continue
            found = []
            for f in seen:
                label,body = payment_windows.split_line(raw)
                ok = (bound_reading(f) and (unit,f["field"],f["id"]) in owned
                      and literal(raw)==literal(f["quote"]) and literal(f["value"]) in (body,literal(raw))
                      and (f.get("source_sha256"),f.get("page_sha256"))==(docs[doc],node["sha256"]))
                found.append({"ref":f["id"],"field":f["field"],"bound":bool(ok)})
                located.add(f["id"])
            lines.append({"line":i,"quote":raw,"field":field,"facts":found})
        unlocated = [{"ref":f["id"],"field":f["field"]} for f in observations if f["id"] not in located]
        issues = gaps[doc,page]
        pages.append({"unit":unit,"kinds":sorted(kinds[unit]),"doc":doc,"page":page,"native":native,
                      "complete":native and node.get("clause_text_only") is True and
                          not any(g.get("quality") in ("unreadable","partial","section_unresolved","uncovered_title") for g in issues),
                      "source_sha256":docs[doc],"page_sha256":node["sha256"],"text_sha256":node.get("text_sha256"),
                      "lines":lines,"unlocated":unlocated})
    return {"format":FORMAT,"pages":pages}


def original_rows(pages):
    for p in pages:
        for line in p["lines"]:
            yield p,line


def page_id(page):
    return f"{page['doc']}/p{page['page']}"


def single(pages,field):
    reads = [(p,r) for p,r in original_rows(pages) if r["field"]==field or any(f["field"]==field for f in r["facts"])]
    if not reads or len(reads)!=1 or any(f["field"]==field for p in pages for f in p["unlocated"]):
        return None
    p,r = reads[0]
    bound = [f for f in r["facts"] if f["field"]==field and f["bound"]]
    if len(bound)!=1 or len([f for f in r["facts"] if f["field"]==field])!=1:
        return None
    return {"ref":bound[0]["ref"],"quote":r["quote"],"doc":p["doc"],"page":p["page"],"line":r["line"]}


def potentially_related(unit,pages,identities,payer,row):
    for field,wanted in (("buyer",payer),("seller",row["name"])):
        actual=identities.values.get((unit,field))
        if actual and actual!=literal(wanted):
            return False
    # A clean, complete parent number can exclude another recipient's amendment.
    kinds=set(pages[0]["kinds"])
    fields=("base_contract_ref",) if not kinds or "contract_addendum" in kinds else ("contract_id",)
    for field in fields:
        source = single(pages,field)
        if source and all(p["complete"] for p in pages):
            _,raw = payment_windows.split_line(source["quote"])
            if raw and raw not in {"无","未知","待定","另附","未填写","未编号","不详"} and not incomplete_number(raw) and raw!=literal(row["reference"]):
                return False
    return True


def notes(rows):
    return [{"doc":p["doc"],"page":p["page"],"line":r["line"],"quote":r["quote"]} for p,r in rows]


class RecipientDeadline:
    """One recipient's source selection, unresolved evidence, and reproducible calculation."""

    def __init__(self,i,row,request,materials,identities,links):
        self.number=i
        self.row=row
        self.payer=request["payer"]
        self.planned=request["application"]["planned_on"]
        self.materials=materials
        self.identities=identities
        recipient=f"payment/recipient/{i}"
        self.matches,disputed=self.resolve(materials["contracts"]) if row["reference"] else ([],[])
        self.contract=self.matches[0] if len(self.matches)==1 and len(links)==1 and links[0]["to"]==self.matches[0] else None
        self.scope=[self.contract] if self.contract else list(self.matches)
        self.evidence=["payment/request",recipient,*(links[0]["evidence"] if self.contract else disputed)]
        self.result={"recipient":recipient,"planned_on":self.planned,"contract":self.contract,"term":None,"base":None,"due_on":None,
                     "delta_days":None,"nominal_on":None,"nominal_delta_days":None,"days":[],"holds":[]}

    def resolve(self,units):
        return self.identities.resolve(units,self.payer,self.row["name"],self.row["reference"])

    def related(self,unit):
        return potentially_related(unit,self.materials["units"][unit],self.identities,self.payer,self.row)

    def hold(self,reason,pages=(),rows=(),refs=()):
        refs = list(dict.fromkeys([*refs,*(page_id(p) for p in pages),*(page_id(p) for p,_ in rows)]))
        self.result["holds"].append({"reason":reason,"refs":refs,**({"lines":notes(rows)} if rows else {})})
        self.evidence.extend(refs)

    def check_attachments(self):
        for unit,other in self.materials["units"].items():
            if unit==self.contract or not self.related(unit):
                continue
            kinds = set(other[0]["kinds"])
            related = [(p,r) for p,r in original_rows(other) if r["field"] in (TERM,"condition")]
            if kinds and "contract_addendum" not in kinds:
                if "contract" in kinds or "bank_receipt" in kinds:
                    continue
                override = [(p,r) for p,r in related if r["field"]==TERM or CHANGE.search(r["quote"]) and
                            re.search(r"付款|支付|结算",r["quote"])]
                if override:
                    self.scope.append(unit)
                    self.hold("其他原件另列付款条件，请核对与本行合同约定的关系。",rows=override)
                continue
            self.scope.append(unit)
            self.hold("附件可能影响本行付款期限，请核实其归属、适用版本和生效情况。",other,related)

    def read_term(self,pages):
        if not any(f["field"]=="contract" and f["bound"] for _,r in original_rows(pages) for f in r["facts"]):
            self.hold("请核对该合同原件的标题和归属。",pages)
        if any(not p["complete"] for p in pages):
            self.hold("合同含影像或缺页疑点，请核对完整付款期限及附注。",[p for p in pages if not p["complete"]])
        clauses = [(p,r) for p,r in original_rows(pages) if r["field"]==TERM or any(f["field"]==TERM for f in r["facts"])]
        term_lines = {(p["doc"],p["page"],r["line"]) for p,r in clauses}
        conditions = [(p,r) for p,r in original_rows(pages) if (p["doc"],p["page"],r["line"]) not in term_lines and (
            r["field"]=="condition" or any(f["field"]=="payment_stage" for f in r["facts"]))]
        if conditions or any(f["field"]=="payment_stage" for p in pages for f in p["unlocated"]):
            self.hold("请核实本次付款所对应的期次、附加条件或期限变更。",pages if not conditions else (),conditions)
        self.check_attachments()
        term = single(pages,TERM)
        parsed = clause(term["quote"]) if term and len(clauses)==1 else None
        if not parsed:
            reason = "请核对完整且唯一的付款期限原行，包括起算事件、天数或明确的截止日。"
            refs = []
            if len(clauses)==1 and clause(clauses[0][1]["quote"]) and not term:
                reason = "原件列有付款期限，请按该原行核对提取字段和引文。"
                refs = [f["ref"] for f in clauses[0][1]["facts"]]
            self.hold(reason,pages if not clauses else (),clauses,refs)
            return
        self.result["term"] = {**term,**parsed}
        self.evidence.append(term["ref"])
        return self.result["term"]

    def base_date(self,event,pages):
        proof_pages = pages
        supporting = []
        if event=="voucher":
            candidates,unknown = self.resolve(self.materials["vouchers"])
            if len(candidates)!=1:
                pending = [p for u in self.materials["vouchers"] if self.related(u)
                           for p in self.materials["units"][u]]
                self.scope.extend(p["unit"] for p in pending)
                self.hold("请补核同一合同和双方的凭证确认单、确认状态及确认日期。",pending,refs=unknown)
                return
            unit = candidates[0]
            self.scope.append(unit)
            proof_pages = self.materials["units"][unit]
            for field in ID_LABELS:
                self.evidence.extend(self.identities.refs[unit,field])
            state = single(proof_pages,"voucher_confirmation_status")
            doubts = [(p,r) for p,r in original_rows(proof_pages) if CHANGE.search(r["quote"])]
            if (not single(proof_pages,TITLE) or not state or payment_windows.split_line(state["quote"])[1]!="已确认"
                    or any(not p["complete"] for p in proof_pages) or doubts):
                self.hold("凭证确认状态或确认单完整性待核，请查看签认原页。",proof_pages,doubts)
                return
            supporting.append(state["ref"])
        if event=="acceptance":
            candidates,unknown = self.resolve(self.materials["acceptances"])
            applicable = [p for unit in self.materials["acceptances"] if self.related(unit)
                          for p in self.materials["units"][unit]]
            self.scope.extend(p["unit"] for p in applicable)
            completed = self.materials["performance"]("H02",self.contract)
            if (len(candidates)!=1 or not completed or candidates[0] not in completed["scope"]
                    or set(completed["scope"])!={self.contract,candidates[0]} or any(not p["complete"] for p in applicable)):
                self.hold("请核实同一合同的合格终验日期、验收范围及保留意见后再起算。",applicable,refs=unknown)
                return
            proof_pages = self.materials["units"][candidates[0]]
            proof = [single(proof_pages,f) for f in ("acceptance_result","acceptance_scope")]
            if any(not f or f["ref"] not in completed["evidence"] for f in proof):
                self.hold("请核对同份验收单的验收结论和范围原行。",proof_pages)
                return
            supporting.extend(completed["evidence"])
        if event=="effect":
            effective=self.materials["performance"]("H01",self.contract)
            if not effective:
                self.hold("请核实本合同签署及约定生效条件，再采用生效日期。",pages)
                return
            supporting.extend(effective["evidence"])
            self.scope.extend(effective["scope"])
        field = {"signed":"signed_on","effect":"effect_on","voucher":"voucher_confirmed_on","acceptance":"accepted_on"}[event]
        source = single(proof_pages,field)
        label,body = payment_windows.split_line(source["quote"]) if source else ("","")
        when = day(body) if label in DATE_FIELDS[field] else None
        if not when:
            self.hold(f"请补核唯一的{TRIGGER_NAMES[event]}日期原行。",proof_pages)
            return
        self.result["base"] = {**source,"date":when,"supporting_refs":list(dict.fromkeys(supporting))}
        self.evidence.extend([source["ref"],*supporting])
        return date.fromisoformat(when)

    def relative_end(self,term,start):
        if term["basis"]=="working":
            if not term["calendar"]:
                self.hold("条款列示工作日，请补核合同采用的工作日历和调休安排。",refs=[term["ref"]])
                return
            self.evidence.append("source/"+SOURCE_KEY)
            end,self.result["days"] = after_workdays(start,term["count"])
            if not end:
                self.hold("计数跨出已归档工作日历的年份，请补核对应日历。",refs=[term["ref"],self.result["base"]["ref"]])
                return
        else:
            try:
                end = start+timedelta(days=term["count"])
            except OverflowError:
                self.hold("期限超出支持的日期范围，请人工核算。",refs=[term["ref"],self.result["base"]["ref"]])
                return
            if not term["unadjusted"] and not self.result["holds"]:
                self.result["nominal_on"]=end.isoformat()
                self.result["nominal_delta_days"]=(date.fromisoformat(self.planned)-end).days
                if self.planned>end.isoformat():
                    self.hold("计划晚于按自然日推算的末日，请核实休假日顺延约定和适用日历。",refs=[term["ref"]])
                return
        return end

    def calculate(self):
        if not self.contract:
            for candidate in self.matches:
                for field in ID_LABELS:
                    self.evidence.extend(self.identities.refs[candidate,field])
            self.hold("请补核本行的合同编号、付款主体和收款人，确认唯一适用的合同原件。",refs=self.evidence[1:])
            return
        pages=self.materials["units"][self.contract]
        term=self.read_term(pages)
        if not term:
            return
        if term["trigger"]=="fixed":
            end=date.fromisoformat(term["fixed"])
        else:
            start=self.base_date(term["trigger"],pages)
            if not start:
                return
            end=self.relative_end(term,start)
        if end and not self.result["holds"]:
            self.result["due_on"]=end.isoformat()
            self.result["delta_days"]=(date.fromisoformat(self.planned)-end).days

    def finding(self):
        self.calculate()
        base=self.result["base"]
        term=self.result["term"]
        if base and self.planned==base["date"] and not self.result["holds"]:
            self.hold("计划付款与起算事件同日，请核实两者在当日的先后。",refs=[base["ref"],term["ref"]])
        detail = f"收款行 {self.number} · {self.row['name']}，计划付款日 {self.planned}。"
        delta=self.result["delta_days"]
        if self.result["due_on"]:
            detail+=f"合同最迟付款日 {self.result['due_on']}。"
        elif self.result["nominal_on"]:
            delta=self.result["nominal_delta_days"]
            detail+=f"按合同自然日推算至 {self.result['nominal_on']}。"
        if self.result["holds"]:
            status="missing"
            detail+=self.result["holds"][0]["reason"]
        elif base and self.planned<base["date"]:
            status="risk"
            detail+=f"计划付款日早于{TRIGGER_NAMES[term['trigger']]}日期 {base['date']}。"
        else:
            status="risk" if delta>0 else "ok"
            detail+=f"计划晚 {delta} 个自然日。" if delta>0 else (f"计划提前 {-delta} 个自然日。" if delta<0 else "计划与所列末日同日。")
        return {"rule":"F11","status":status,"detail":detail,"evidence":list(dict.fromkeys(self.evidence)),
                "scope":list(dict.fromkeys(self.scope)),"planned_date":self.result}


def issued(graph,performance=None):
    request = graph.get("payment_request")
    if not requested(request) or KEY not in graph:
        return []
    units = defaultdict(list)
    for p in graph[KEY]["pages"]:
        units[p["unit"]].append(p)
    kinds = graph["documents_by_kind"]
    def completed(rule,contract):
        nonlocal performance
        if performance is None:
            from performance import applicable, compute
            performance = compute(graph) if applicable(graph,"cn-payment-request/v1") else []
        matching = [f for f in performance if f["rule"]==rule and contract in f["scope"]]
        return matching[0] if len(matching)==1 and matching[0]["status"]=="ok" else None

    materials = {"units":units,"contracts":kinds.get("contract",()),"vouchers":kinds.get(TITLE,()),
                 "acceptances":kinds.get("acceptance",()),"performance":completed}
    links = defaultdict(list)
    for edge in graph["edges"]:
        if edge["type"]=="payment_contract_basis":
            links[edge["from"]].append(edge)
    identities = PaymentIdentities(graph)
    return [RecipientDeadline(i,row,request,materials,identities,links[f"payment/recipient/{i}"]).finding()
            for i,row in enumerate(request["recipients"],1)]


def verify(graph,findings,version,read_text=None):
    saved = [f for f in findings or () if f["rule"]=="F11"]
    if not requested(graph.get("payment_request")) or version and version<SINCE:
        if KEY in graph or saved:
            raise ValueError("计划付款日期检查与申请或规则版本不符。")
        return
    if (graph.get(KEY) or {}).get("format")!=FORMAT or read_text is not None and sources(graph,read_text)!=graph[KEY]:
        raise ValueError("计划付款日检查所据的原件、原行或读数与归档不符。")
    fields = ("rule","status","detail","evidence","scope","planned_date")
    if findings is not None and [{k:f.get(k) for k in fields} for f in saved]!=issued(graph):
        raise ValueError("计划付款日、起算凭证、合同截止日或差额与本版不符。")
