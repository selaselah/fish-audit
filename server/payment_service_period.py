"""Compare a declared fee's service dates with literal periods in its own contract."""

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
import re
import payment_batch

from payment_expense_period import day
from payment_identity import PaymentIdentities, bound_reading, literal
from quality_references import incomplete_number


KEY = "payment_service_period_sources"
FORMAT = "payment-contract-period/1"
SINCE = "2026.12.04.01"
RULE = ("费用服务期与合同期间", "按含首尾日对照本项填报的服务期和同号、同双方合同明列的服务周期或有效期间。续期、变更及不完整依据交财务核对。")
FIELD_LABELS = {
    "contract_service_range": ("服务周期","服务期间","服务期限","合同服务期","合同服务周期"),
    "contract_validity_range": ("合同有效期","合同有效期间","合同期限"),
    "contract_service_start": ("服务起日","服务开始日期","服务期起日","服务起始日"),
    "contract_service_end": ("服务止日","服务结束日期","服务期止日","服务截止日"),
    "contract_valid_from": ("合同有效期起日","合同有效起始日","合同有效期开始日期","合同有效期自"),
    "contract_valid_to": ("合同有效期止日","合同有效期结束日期","合同有效终止日"),
}
PERIOD_FIELDS = (*FIELD_LABELS,"effect_on","valid_until")
CALENDAR_KINDS = {"contract_service_range":"service","contract_validity_range":"validity"}
BOUNDS = {"service":(("contract_service_start",),("contract_service_end",)),
          "validity":(("contract_valid_from","effect_on"),("contract_valid_to","valid_until"))}
RANGE_NAMES = {"service":"合同服务周期","validity":"合同有效期间"}
DATE_TOKEN = r"(?:[0-9]{4}[-./][0-9]{1,2}[-./][0-9]{1,2}|[0-9]{4}年[0-9]{1,2}月[0-9]{1,2}日)"
RANGE = re.compile(r"("+DATE_TOKEN+r")\s*(?:至|到|[—–~]|\s-\s)\s*("+DATE_TOKEN+r")")
CONDITION = re.compile(r"续期|续约|展期|顺延|延期|延长.{0,12}(?:期限|服务期|有效期)|(?:服务期|有效期|合同期限).{0,18}(?:延长|延至|变更|调整|为准)|提前(?:终止|解除)|已解除|已终止|尚未生效")
PERIOD_MENTION = re.compile(r"服务周期|服务期|履约期限|有效期|合同期限|生效日期|(?:服务|履约)(?:起日|止日|(?:开始|结束|起始|截止)(?:日|时间))")


@dataclass
class Material:
    ranges: list
    holds: dict
    lines: dict
    parents: set
    pages: list
    mentions_period: bool
    fully_read: bool


def requested(request):
    return any(f.get("service_start") or f.get("service_end") for r in (request or {}).get("recipients",())
               for f in r.get("expenses",()))


def labelled(text):
    from performance import LABELS
    label,sep,body=literal(text).partition(":")
    if sep:
        for field in (*PERIOD_FIELDS,"base_contract_ref"):
            if label.strip() in LABELS[field]:
                return field,body.strip()
    return None,None


def sources(graph,read_text):
    kinds=graph["documents_by_kind"]
    units=set(kinds.get("contract",()))|set(kinds.get("contract_addendum",()))
    assigned={unit for group in kinds.values() for unit in group}
    sections={node["id"] for node in graph["nodes"] if node["type"]=="document_section"}
    documents={d["id"]:d["sha256"] for d in graph["documents"]}
    incomplete={g["id"] for g in graph.get("gaps",()) if g.get("quality") in {"partial","unreadable","section_unresolved"}}
    uncertain={(f["doc"],f["page"]) for f in graph["facts"] if f["field"] in {"contract","contract_addendum"}
               and not bound_reading(f)}
    uncertain.update((g["doc"],g["page"]) for g in graph.get("gaps",()) if g.get("title_hint") in {"contract","contract_addendum"})
    pages=[]
    for node in graph["nodes"]:
        if node["type"]!="page":
            continue
        doc,n=node["id"].split("/p")
        unit="unit/"+node["id"] if "unit/"+node["id"] in sections else doc
        unresolved=unit not in units
        title_pending=(doc,int(n)) in uncertain
        if unresolved and unit in assigned and not title_pending:
            continue
        native=node.get("layer")=="text"
        if native and read_text is None:
            raise ValueError("服务期核对缺少合同原页文字。")
        raw=(read_text(doc,int(n)) or "") if native else ""
        lines=[]
        for number,line in enumerate(raw.splitlines(),1):
            field,_=labelled(line)
            if field or CONDITION.search(line) or PERIOD_MENTION.search(line):
                lines.append({"line":number,"quote":line})
        if unresolved and not (title_pending or lines or not native or node["id"] in incomplete or not node.get("clause_text_only")):
            continue
        pages.append({"unit":unit,"doc":doc,"page":int(n),"native":native,"text_only":node.get("clause_text_only") is True,
                      "incomplete":node["id"] in incomplete,"source_sha256":documents[doc],"page_sha256":node["sha256"],
                      "text_sha256":node.get("text_sha256"),"lines":lines,**({"unclassified":True} if unresolved else {})})
    return {"format":FORMAT,"pages":pages}


def grounded(fact,page,quote,owned,line=None):
    field,body=labelled(quote)
    if (field!=fact["field"] or fact["id"] not in owned or not bound_reading(fact)
            or (fact.get("source_sha256"),fact.get("page_sha256"))!=(page["source_sha256"],page["page_sha256"])
            or literal(fact["quote"])!=literal(quote) or literal(fact["value"]) not in (body,literal(quote))):
        return False
    if page["native"]:
        loc=fact.get("source_line") or {}
        return bool(loc.get("rects") and (loc.get("number"),loc.get("text"))==(line,quote))
    return fact["status"]=="confirmed"


def date_value(field,body):
    if field in CALENDAR_KINDS:
        match=RANGE.fullmatch(body.removesuffix("。").strip())
        if match:
            start,end=map(day,match.groups())
            if start and end and start<=end:
                return start,end
    elif value:=day(body.removesuffix("。").strip()):
        return (value,None) if any(field in start for start,_ in BOUNDS.values()) else (None,value)
    return None


def inspect_material(pages,facts,owned,gaps):
    periods=defaultdict(list)
    holds=defaultdict(list)
    lines=defaultdict(list)
    parents=set()
    page_refs=[]
    has_scope_text=False
    for p in pages:
        page=f"{p['doc']}/p{p['page']}"
        page_refs.append(page)
        observations=facts.get((p["doc"],p["page"]),())
        dates=[f for f in observations if f["field"] in PERIOD_FIELDS or f["field"]=="base_contract_ref"]
        seen=set()
        if p["native"]:
            indexed=defaultdict(list)
            for f in dates:
                indexed[(f.get("source_line") or {}).get("number")].append(f)
            candidates=[(r["quote"],r["line"],indexed[r["line"]]) for r in p["lines"]]
        else:
            candidates=[(f["quote"],None,[f]) for f in dates]
        if not p["native"] or not p["text_only"] or p["incomplete"]:
            holds["原页含影像或未读全，需核对完整期间条款。"].append(page)
        for quote,number,readings in candidates:
            field,body=labelled(quote)
            refs=[f["id"] for f in readings] or [page]
            seen.update(f["id"] for f in readings)
            valid=len(readings)==1 and grounded(readings[0],p,quote,owned,number)
            if field=="base_contract_ref":
                parents.add(body if valid and body and not incomplete_number(body) else None)
                continue
            def hold(reason):
                holds[reason].extend(refs)
                if number is not None:
                    holds[reason].append(page)
                    lines[reason].append({"doc":p["doc"],"page":p["page"],"line":number,"quote":quote})
            if CONDITION.search(quote) or not field and PERIOD_MENTION.search(quote):
                has_scope_text=True
                hold("期间另有条件或变更表述，需核对该条款。")
            if field not in PERIOD_FIELDS:
                continue
            has_scope_text=True
            value=date_value(field,body)
            if valid and value:
                periods[field].append((*value,readings[0]["id"]))
            else:
                hold("期间栏的完整日期与原件读数待核。")
        for f in dates:
            if f["id"] in seen:
                continue
            if f["field"]=="base_contract_ref":
                parents.add(None)
            else:
                has_scope_text=True
                holds["期间栏缺少同页同一原行的佐证。"].append(f["id"])
    for gap in gaps:
        if gap.get("field") in PERIOD_FIELDS or PERIOD_MENTION.search(gap.get("quote") or ""):
            holds["期间读数存在待核观察。"].append(gap["id"])
            has_scope_text=True
        if gap.get("field")=="base_contract_ref":
            parents.add(None)
    ranges=defaultdict(list)
    for field,kind in CALENDAR_KINDS.items():
        for start,end,ref in periods[field]:
            ranges[kind,start,end].append(ref)
    for kind,(first,last) in BOUNDS.items():
        starts={d for field in first for d,_,_ in periods[field]}
        ends={d for field in last for _,d,_ in periods[field]}
        bound_refs=[r for field in (*first,*last) for _,_,r in periods[field]]
        if not bound_refs:
            continue
        if len(starts)>1 or len(ends)>1:
            holds["合同的起日或止日有多个读数，请核对适用期间。"].extend(bound_refs)
        else:
            begin,finish=next(iter(starts),None),next(iter(ends),None)
            same=[key for key in ranges if key[0]==kind and (not begin or key[1]==begin) and (not finish or key[2]==finish)]
            target=same[0] if len(same)==1 else (kind,begin,finish)
            ranges[target].extend(bound_refs)
    values=[{"kind":kind,"start":start,"end":end,"refs":list(dict.fromkeys(refs))} for (kind,start,end),refs in ranges.items()]
    for kind,label in RANGE_NAMES.items():
        group=[r for r in values if r["kind"]==kind]
        if not group:
            continue
        if len(group)>1:
            reason=f"{label}有多组日期，请核对适用条款。"
        elif not group[0]["start"]:
            reason=f"{label}仅列止日，请补核起日。"
        elif not group[0]["end"]:
            reason=f"{label}仅列起日，请补核止日。"
        elif group[0]["start"]>group[0]["end"]:
            reason=f"{label}的止日早于起日，请核对原件。"
        else:
            continue
        holds[reason].extend(ref for r in group for ref in r["refs"])
    fully_read=all(p["native"] and p["text_only"] and not p["incomplete"] for p in pages)
    return Material(values,holds,lines,parents,page_refs,has_scope_text,fully_read)


def may_apply(unit,material,identities,payer,payee,ref):
    for field,name in (("buyer",payer),("seller",payee)):
        known=identities.values.get((unit,field))
        if known and known!=literal(name):
            return False
    return not (ref and material.fully_read and len(material.parents)==1 and None not in material.parents
                and literal(ref) not in material.parents)


def compare_fee(i,j,fee,contract,ranges,holds,lines,scope,evidence,label):
    key=f"payment/expense/{i}/{j}"
    start,end=fee.get("service_start"),fee.get("service_end")
    issues=[{"reason":reason,"refs":list(dict.fromkeys(refs)),**({"lines":lines[reason]} if lines.get(reason) else {})}
            for reason,refs in holds.items()]
    if not start or not end:
        missing="起日" if not start else "止日"
        issues.insert(0,{"reason":f"本项申报缺少服务{missing}。","refs":[key]})
    detail=f"{label}填报服务期 {start or '待补'} 至 {end or '待补'}。"
    compared=[]
    outside=False
    for item in ranges:
        reading=dict(item)
        first,last=reading["start"],reading["end"]
        detail+=f"{RANGE_NAMES[reading['kind']]} {first or '待核'} 至 {last or '待核'}。"
        if start and end and first and last and first<=last:
            if start<first:
                reading["days_before"]=(date.fromisoformat(first)-date.fromisoformat(start)).days
                detail+=f"申报起日早 {reading['days_before']} 天。"
                outside=True
            if end>last:
                reading["days_after"]=(date.fromisoformat(end)-date.fromisoformat(last)).days
                detail+=f"申报止日晚 {reading['days_after']} 天。"
                outside=True
        compared.append(reading)
    if issues:
        status="missing"
        if outside:
            detail+="填报日期超出其中所列期间，适用期间仍待复核。"
        detail+=issues[0]["reason"]
    elif outside:
        status="risk"
        detail+="请核对费用归属及延期依据。"
    elif compared:
        status="ok"
        detail+="填报服务期在上述合同期间内。"
    else:
        status="missing"
        detail+="合同期间依据待核。"
    meta={"expense":key,"start":start,"end":end,"contract":contract,"ranges":compared,"holds":issues}
    refs=[f"payment/recipient/{i}",key,*evidence,*(ref for r in ranges for ref in r["refs"]),*(ref for h in issues for ref in h["refs"])]
    return {"rule":"F10","status":status,"detail":detail,"evidence":list(dict.fromkeys(refs)),"scope":scope,"service_period":meta}


def issued(graph):
    request=graph.get("payment_request")
    if not requested(request):
        return []
    pages=defaultdict(list)
    for p in graph[KEY]["pages"]:
        pages[p["unit"]].append(p)
    unclassified=[unit for unit,pp in pages.items() if any(p.get("unclassified") for p in pp)]
    by_unit=defaultdict(lambda:defaultdict(list))
    by_id={f["id"]:f for f in graph["facts"]}
    for f in by_id.values():
        by_unit[f.get("unit") or f["doc"]][f["doc"],f["page"]].append(f)
    owned=defaultdict(set)
    for e in graph["edges"]:
        if e["type"] in (*PERIOD_FIELDS,"base_contract_ref"):
            owned[e["from"]].update(ref for ref in e["evidence"] if by_id.get(ref,{}).get("field")==e["type"])
    gaps=defaultdict(list)
    for g in graph.get("gaps",()):
        gaps[g["doc"],g["page"]].append(g)
    materials={unit:inspect_material(pp,by_unit[unit],owned[unit],[gap for p in pp for gap in gaps[p["doc"],p["page"]]])
               for unit,pp in pages.items()}
    identities=PaymentIdentities(graph)
    kinds=graph["documents_by_kind"]
    links=defaultdict(list)
    for edge in graph["edges"]:
        if edge["type"]=="payment_contract_basis":
            links[edge["from"]].append(edge)
    result=[]
    parents=payment_batch.parent_lines(request)
    for i,row in enumerate(request["recipients"],1):
        items=[(j,f) for j,f in enumerate(row.get("expenses",()),1) if f.get("service_start") or f.get("service_end")]
        if not items:
            continue
        recipient=f"payment/recipient/{i}"
        ref=row.get("reference")
        matches,disputed=identities.resolve(kinds.get("contract",()),request["payer"],row["name"],ref) if ref else ([],[])
        edges=links[recipient]
        contract=matches[0] if len(matches)==1 and len(edges)==1 and edges[0]["to"]==matches[0] else None
        scopes=[contract] if contract else list(matches)
        evidence=list(edges[0]["evidence"]) if contract else [recipient,*disputed]
        if not contract:
            for candidate in matches:
                for field in ("contract_id","buyer","seller"):
                    evidence.extend(identities.refs[candidate,field])
        ranges=[]
        holds=defaultdict(list)
        lines=defaultdict(list)
        if contract and contract in materials:
            main=materials[contract]
            ranges=main.ranges
            for reason,refs in main.holds.items():
                holds[reason].extend(refs)
                lines[reason].extend(main.lines.get(reason,()))
            if not ranges:
                holds["合同缺少可核对的服务周期或完整有效期间。"].extend(main.pages)
            for unit in kinds.get("contract_addendum",()):
                if unit not in materials:
                    continue
                supplement=materials[unit]
                if not supplement.mentions_period and not supplement.holds:
                    continue
                if not may_apply(unit,supplement,identities,request["payer"],row["name"],ref):
                    continue
                scopes.append(unit)
                reason="补充协议的期间、归属和生效条件需人工核对。"
                h=holds[reason]
                h.extend(supplement.pages)
                h.extend(r for period in supplement.ranges for r in period["refs"])
                h.extend(r for refs in supplement.holds.values() for r in refs)
                for quoted in supplement.lines.values():
                    for source in quoted:
                        if source not in lines[reason]:
                            lines[reason].append(source)
                h.extend(f["id"] for ff in by_unit[unit].values() for f in ff if f["field"]=="base_contract_ref")
        else:
            reason="收款行未填写对应合同编号。" if not ref else "合同编号、付款主体和收款人尚未唯一定位到同一合同原件。"
            if len(matches)>1:
                reason=f"有 {len(matches)} 份合同的编号和双方相同，请核对本项费用适用哪份原件。"
            holds[reason].extend(evidence)
        for unit in unclassified:
            pending=materials[unit]
            if may_apply(unit,pending,identities,request["payer"],row["name"],ref):
                scopes.append(unit)
                reason="有附件的类型或归属待定，请核对其中是否约定本项服务期间。"
                holds[reason].extend(pending.pages)
                for p in pages[unit]:
                    if not p["native"]:
                        continue
                    lines[reason].extend({"doc":p["doc"],"page":p["page"],**r} for r in p["lines"]
                                         if labelled(r["quote"])[0]!="base_contract_ref")
        for j,fee in items:
            label=payment_batch.fee_label(parents,i,j,fee["description"],row["name"])
            result.append(compare_fee(i,j,fee,contract,ranges,holds,lines,scopes,evidence,label))
    return result


def verify(graph,findings,version,*,read_text=None):
    actual=[f for f in findings or () if f["rule"]=="F10"]
    if not requested(graph.get("payment_request")):
        if KEY in graph or actual:
            raise ValueError("此付款未填服务期间，底稿中的期间检查缺少提单依据。")
        return
    if version and version<SINCE or (graph.get(KEY) or {}).get("format")!=FORMAT:
        raise ValueError("费用服务期需要对应版本的合同期间凭证。")
    if read_text is not None and graph[KEY]!=sources(graph,read_text):
        raise ValueError("费用服务期所据合同条款与归档原页不符。")
    if findings is not None:
        fields=("rule","status","detail","evidence","scope","service_period")
        if [{k:f.get(k) for k in fields} for f in actual]!=issued(graph):
            raise ValueError("费用服务期检查与该费用、合同原件或已出具结论不一致。")
