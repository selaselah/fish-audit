"""Compare declared expense periods with occurrence dates on an explicitly matched invoice."""

from collections import Counter, defaultdict
from datetime import date
import re

from payment_identity import bound_reading, literal

KEY = "payment_expense_period"
FORMAT = "invoice-expense-period/1"
SINCE = "2026.12.01.02"
LABELS = ("费用发生日期", "消费日期", "乘车日期", "住宿日期")
LABEL = re.compile(r"^(?:"+"|".join(LABELS)+r")(?=[: (\t]|$)")
DATE = re.compile(r"([0-9]{4})([-./])([0-9]{1,2})\2([0-9]{1,2})")
CN_DATE = re.compile(r"([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日")
RULE = ("费用发生日与申请期间", "对照提单填报的费用期间与本行发票明载的费用发生日，按含首尾日比较。")


def requested(request):
    fields=(request or {}).get("application",{})
    return bool(fields.get("period_start") or fields.get("period_end"))


def day(value):
    raw=literal(value).strip()
    match=CN_DATE.fullmatch(raw)
    parts=match.groups() if match else None
    if not parts and (match:=DATE.fullmatch(raw)):
        parts=match.group(1,3,4)
    try:
        return date(*map(int,parts)).isoformat() if parts else None
    except ValueError:
        return None


def printed(line):
    body,count=LABEL.subn("",literal(line),count=1)
    return day(body.lstrip(" :\t").rstrip("。;").strip()) if count else None


def sources(graph, read_text):
    units=set(graph["documents_by_kind"].get("invoice",[]))
    incomplete={g["id"] for g in graph.get("gaps",[]) if g.get("quality") in ("partial","unreadable","section_unresolved")}
    pages=[]
    for node in graph["nodes"]:
        if node["type"]!="page":
            continue
        doc,number=node["id"].split("/p")
        section="unit/"+node["id"]
        unit=section if section in units else doc
        if unit not in units:
            continue
        number=int(number)
        if node["layer"]=="text" and read_text is None:
            raise ValueError("费用发生日检查缺少本版发票页文。")
        raw=(read_text(doc,number) or "") if node["layer"]=="text" else ""
        lines=[{"number":n,"text":s} for n,s in enumerate(raw.splitlines(),1) if LABEL.match(literal(s))]
        pages.append({"unit":unit,"doc":doc,"page":number,"layer":node["layer"],"incomplete":node["id"] in incomplete,"lines":lines})
    return {"format":FORMAT,"pages":pages}


def compare(pages, facts, owned, start, end):
    refs=[f["id"] for f in facts]
    dates=set()
    pending=[]
    for page in pages:
        doc,n=page["doc"],page["page"]
        ref=f"{doc}/p{n}"
        readings=[f for f in facts if f["doc"]==doc and f["page"]==n]
        native={row["number"]:row["text"] for row in page["lines"]}
        covered=set()
        for f in readings:
            value=day(f["value"])
            loc=f.get("source_line") or {}
            valid=value and f["id"] in owned and bound_reading(f) and printed(f["quote"])==value
            if page["layer"]=="text":
                line=native.get(loc.get("number"))
                valid=valid and line and loc.get("text")==line and printed(line)==value
            else:
                valid=valid and f["status"]=="confirmed"
            if valid:
                dates.add(value)
                covered.add(loc.get("number"))
            else:
                pending.append(ref)
        if page["incomplete"] or native.keys()-covered or page["layer"]!="text" and not readings:
            pending.append(ref)
    evidence=[*refs,*dict.fromkeys(pending)]
    outside=sorted(d for d in dates if d<start or d>end)
    if outside:
        message="票面费用发生日 "+'、'.join(outside)+" 超出所填期间。"
        return "risk",message+("另有日期依据待核。" if pending else ""),evidence
    if not pages or not dates or pending:
        return "missing","费用发生日缺少完整的票面依据，请核对注明日期的原栏。",evidence
    return "ok","已定位的费用发生日 "+'、'.join(sorted(dates))+" 均在所填期间内。",refs


def check(graph, identities, record):
    ledger=graph.get(KEY)
    if not ledger:
        return
    request=graph["payment_request"]
    details=request["application"]
    start,end=(details.get(key) for key in ("period_start","period_end"))
    units=graph["documents_by_kind"].get("invoice",[])
    matches=[identities.resolve(units,request["payer"],r["name"],r["reference"]) if r["reference"] else ([],[])
             for r in request["recipients"]]
    uses=Counter(u for candidates,_ in matches for u in candidates)
    unassigned={literal(r["name"]) for r in request["recipients"] if not r["reference"]}
    pages,readings,owned,numbers=defaultdict(list),defaultdict(list),defaultdict(set),defaultdict(set)
    for p in ledger["pages"]:
        pages[p["unit"]].append(p)
    for f in graph["facts"]:
        unit=f.get("unit") or f["doc"]
        if f["field"]=="service_on":
            readings[unit].append(f)
        elif f["field"]=="invoice_id":
            numbers[unit].add(literal(f["value"]))
    for edge in graph["edges"]:
        if edge["type"]=="service_on":
            owned[edge["from"]].update(edge["evidence"])
    for index,(candidates,disputed) in enumerate(matches,1):
        refs=["payment/request",f"payment/recipient/{index}"]
        scope=[]
        if not start or not end:
            status,message="missing","费用期间尚缺起日或止日。"
        elif (len(candidates)!=1 or uses[candidates[0]]!=1 or len(numbers[candidates[0]])>1 or
              literal(request["recipients"][index-1]["name"]) in unassigned):
            status,message="missing","须凭本行合同号、付款主体及收款人唯一定位发票。"
            refs.extend(disputed)
        else:
            unit,=candidates
            scope=[unit]
            for field in ("buyer","seller","contract_id"):
                refs.extend(identities.refs[unit,field])
            status,message,proof=compare(pages[unit],readings[unit],owned[unit],start,end)
            refs.extend(proof)
        span=(start or "未填")+" 至 "+(end or "未填")
        record("F06",status,f"第 {index} 行 · 申请费用期间 {span}。"+message,list(dict.fromkeys(refs)),scope)


def verify(graph, findings, version, identities, *, signing=False, read_text=None):
    saved=[(f["status"],f["detail"],f["evidence"],f["scope"]) for f in findings or [] if f["rule"]=="F06"]
    active=requested(graph.get("payment_request"))
    if not active or version and version<SINCE:
        if KEY in graph or saved:
            raise ValueError("费用期间检查与本版提单或规则版本不一致。")
        if active and signing:
            raise ValueError("请按所填费用期间重新审核后签收。")
        return
    ledger=graph.get(KEY)
    if not ledger or ledger.get("format")!=FORMAT or read_text and ledger!=sources(graph,read_text):
        raise ValueError("所据发票日期原行与本版原页不一致。")
    if findings is not None:
        expected=[]
        def collect(rule,status,detail,evidence,scope):
            expected.append((status,detail,evidence,scope))
        check(graph,identities,collect)
        if expected!=saved:
            raise ValueError("费用期间检查的结果、所属付款行或发票引文不一致。")
