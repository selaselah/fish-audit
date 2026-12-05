"""Trace a payment field to its recorded correction and the two issued workpapers."""

from collections import Counter
from hashlib import sha256
import re

from config import CaseError
from field_receipts import field_actions, validate_field_actions
from payment_batch import distribute, line_id
from payment_expenses import DIRECT
from payment_request import checksum
from payment_rows import locations
from report_comparison import IssuedFindings, RULES as CONTRACT_RULES


FACT = re.compile(r"d[0-9]{2,8}/p[1-9][0-9]{0,7}/(?:[ft][1-9][0-9]{0,7}|h[a-f0-9]{12})")
DIGEST = re.compile(r"[a-f0-9]{64}")
SCOPE = re.compile(r"payment/(?:(?:recipient|expense-line)/[1-9][0-9]{0,2}|expense/[1-9][0-9]{0,2}/[1-9][0-9]{0,2})")


def inconsistent():
    return CaseError("更正记录与所引底稿、字段或原页不一致。",409)


def edition(bundle):
    report=bundle["report"]
    return {"rev":bundle["rev"],"sha256":bundle["sha256"],"created":bundle["created"],
            "verdict":report["result"]["verdict"],"rules":(report.get("policy") or {}).get("version")}


def reading(bundle,fact):
    if fact is None:
        return None
    report=bundle["report"]
    origin="issued"
    if fact.get("amendment"):
        source=fact["amendment"].get("source_check") or {}
        origin="added" if source.get("operation")=="add" else "corrected"
    elif index:=re.fullmatch(r"f([1-9][0-9]{0,7})",fact["id"].rsplit("/",1)[-1]):
        position=int(index[1])-1
        calls=[p for p in (report.get("calls") or {}).get("pages",()) if (p.get("doc"),p.get("page"),p.get("page_sha256"))==
               (fact["doc"],fact["page"],fact["page_sha256"])]
        raw=calls[0].get("output",{}).get("facts",[]) if len(calls)==1 else []
        if position<len(raw) and all(raw[position].get(k)==fact.get(k) for k in ("field","value","quote")):
            origin="model"
    line=fact.get("source_line") or {}
    page=next((n for n in report["graph"]["nodes"] if n["id"]==f'{fact["doc"]}/p{fact["page"]}'),{})
    located=page.get("layer")=="text" and line.get("rects") and line.get("text")
    return {**{k:fact.get(k) for k in ("id","field","label","value","quote","status","doc","page","source_sha256","page_sha256")},
            "line":line.get("number") if located else None,"origin":origin,"previous":bool(fact.get("amendment"))}


def find_fact(bundle,ref):
    return next((f for f in bundle["report"]["graph"]["facts"] if f["id"]==ref),None)


def fee_locations(request):
    declared={}
    if "expense_lines" in request:
        _,groups=distribute(request["expense_lines"])
        declared={address:(n,k) for n,group in enumerate(groups,1) for k,address in enumerate(group,1)}
    fees={}
    for i,recipient in enumerate(request["recipients"],1):
        for j,item in enumerate(recipient.get("expenses",()),1):
            key=f"payment/expense/{i}/{j}"
            name,payee=item["description"],recipient["name"]
            fee={"key":key,"row":str(i),"number":j,"name":name,"recipient":payee}
            if (i,j) in declared:
                n,k=declared[i,j]
                fee.update(expense_line=line_id(n),allocation=k,label=f"费用 {n} · {name} / 分配 {k} · {payee}")
            else:
                fee["label"]=f"收款行 {i} · {payee} / 费用 {j} · {name}"
            fees[key]=fee
    return fees


def scope_of(bundle,key):
    if key is None:
        return None
    if not SCOPE.fullmatch(key):
        raise CaseError("请选择本版的费用行、收款分配或收款行。",400)
    parts=key.split("/")
    row=int(parts[2])
    request=bundle["report"]["graph"]["payment_request"]
    if parts[1]=="expense-line":
        lines=request.get("expense_lines",[])
        if row<=len(lines):
            return {"key":key,"row":None,"expense":None,"expense_line":key,"label":f'费用 {row} · {lines[row-1]["description"]}'}
    elif parts[1]=="expense":
        if fee:=fee_locations(request).get(key):
            return {"key":key,"row":str(row),"expense":key,"label":fee["label"]}
    elif row<=len(request["recipients"]):
        return {"key":key,"row":str(row),"expense":None,"label":f'收款行 {row} · {request["recipients"][row-1]["name"]}'}
    raise CaseError("这版付款没有所选的费用行、收款分配或收款行。",404)


def scoped_items(bundle,scope):
    report=bundle["report"]
    if line:=scope.get("expense_line"):
        fees=fee_locations(report["graph"]["payment_request"])
        members={key for key,item in fees.items() if item.get("expense_line")==line}
        return {f["id"] for f in report["findings"] if f["rule"] in DIRECT and members.intersection(f["evidence"])
                or f["rule"]=="F16" and line in f["evidence"]},set()
    if scope["expense"]:
        return {f["id"] for f in report["findings"] if f["rule"] in DIRECT and scope["expense"] in f["evidence"]},set()
    row=next(r for r in locations(report) if r["key"]==scope["row"])
    return set(row["checks"])|set(row.get("terms",())),set(row["facts"])


def require_association(present):
    if not present:
        raise CaseError("此字段未归属所选版次的收款行或费用。",404)


def issued_checks(bundle,ref,include_contracts):
    report=bundle["report"]
    graph=report["graph"]
    request=graph["payment_request"]
    application_hash=checksum(request)
    if application_hash!=graph.get("payment_request_sha256"):
        raise inconsistent()
    fees=fee_locations(request)
    citing={e["to"] for e in graph["edges"] if e["type"]=="supports_result" and e["from"]==ref and e["evidence"]==[ref]}
    contracts={}
    if include_contracts:
        contracts={item["finding"]["id"]:item["key"] for item in IssuedFindings(bundle).findings}
    checks=[]
    for f in report["findings"]:
        cites=ref in f["evidence"]
        if cites!=("finding/"+f["id"] in citing):
            raise inconsistent()
        key,fee=None,None
        if f["rule"] in DIRECT:
            keys=[r for r in f["evidence"] if r in fees]
            if len(keys)==1:
                fee=fees[keys[0]]
                key=(f["rule"],application_hash,fee["key"])
        elif f["id"] in contracts:
            key=contracts[f["id"]]
        checks.append((key,{"id":f["id"],"rule":f["rule"],"version":f.get("version"),"title":f["title"],
                            "status":f["status"],"detail":f["detail"],"cites":cites,"fee":fee}))
    return checks


def comparison(before,after,ref):
    contracts=any(f["rule"] in CONTRACT_RULES and ref in f["evidence"] for b in (before,after) for f in b["report"]["findings"])
    old,new=issued_checks(before,ref,contracts),issued_checks(after,ref,contracts)
    old_count,new_count=Counter(k for k,_ in old),Counter(k for k,_ in new)
    shared={k for k,n in old_count.items() if k is not None and n==1 and new_count[k]==1}
    prior={k:check for k,check in old if k in shared}
    result=[]
    for key,check in new:
        prev=prior.get(key)
        if check["cites"] or prev and prev["cites"]:
            result.append({"before":prev,"after":check})
    result.extend({"before":c,"after":None} for k,c in old if k not in shared and c["cites"])
    return result


def signature(store,case_id,bundle):
    with store.connect() as db:
        db.execute("BEGIN")
        if not db.execute("SELECT 1 FROM signoffs WHERE case_id=? AND rev=?",(case_id,bundle["rev"])).fetchone():
            return None
        content,signed=store.signed_version(db,case_id,bundle["rev"])
        if sha256(content).hexdigest()!=bundle["sha256"]:
            raise inconsistent()
        return {key:signed[key] for key in ("decision","reviewer","note","time")}


def history(store,case_id,rev,ref,basis,scope_key=None):
    current=store.report(case_id,rev)
    if current["sha256"]!=basis or current["report"]["case_id"]!=case_id:
        raise inconsistent()
    if not current["report"]["graph"].get("payment_request"):
        raise CaseError("所选底稿没有付款申请。",404)
    fact=find_fact(current,ref)
    if fact is None:
        raise CaseError("这版底稿没有所选字段。",404)
    scope=scope_of(current,scope_key)
    associated=True
    if scope:
        checks,facts=scoped_items(current,scope)
        associated=ref in facts or any(f["id"] in checks and ref in f["evidence"] for f in current["report"]["findings"])
    result={"case_id":case_id,"edition":edition(current),"reading":reading(current,fact),"signoff":signature(store,case_id,current),"scope":scope,
            "kind":"original","change":None}
    edit=fact.get("amendment")
    if not edit:
        require_association(associated)
        return result
    record={k:edit.get(k) for k in ("rev","reviewer","note","time")}
    logged=[r for r in store.amendments(case_id) if (r["target"],r["rev"],r["time"])==(ref,edit.get("rev"),edit.get("time"))]
    if "source_check" not in edit:
        if logged and (len(logged)!=1 or logged[0].get("source_check") or any(logged[0].get(k)!=v for k,v in edit.items())):
            raise inconsistent()
        require_association(associated)
        result.update(kind="legacy",change=record)
        return result
    try:
        receipt=edit["source_check"]
        prior=receipt["rev"]
        if type(prior) is not int or not 0<prior<rev or receipt["operation"] not in {"correct","add"}:
            raise inconsistent()
        before=store.report(case_id,prior)
        after=current if prior+1==rev else store.report(case_id,prior+1)
        if any(b["report"]["graph"]["payment_request"]!=current["report"]["graph"]["payment_request"] for b in (before,after)):
            raise inconsistent()
        applied=find_fact(after,ref)
        if not applied or applied.get("amendment")!=edit or any(fact[k]!=applied[k] or applied[k]!=edit[k] for k in ("field","value","quote")):
            raise inconsistent()
        if logged!=[edit]:
            raise inconsistent()
        def source(version):
            if version!=prior:
                raise inconsistent()
            return before["sha256"],before["report"]
        for bundle in (after,current) if after is not current else (after,):
            facts=field_actions(bundle["report"],bundle["rev"],selected={ref})
            amendments=[(target,action) for target,action in facts if "target" in action]
            if amendments!=[(ref,edit)]:
                raise inconsistent()
            validate_field_actions(bundle["report"],bundle["rev"],amendments,source)
        initial=find_fact(before,ref)
        checks=comparison(before,after,ref)
        if scope:
            prior_ids,prior_refs=scoped_items(before,scope)
            next_ids,next_refs=scoped_items(after,scope)
            checks=[p for p in checks if any(item and item["id"] in allowed and item["cites"]
                                              for item,allowed in ((p["before"],prior_ids),(p["after"],next_ids)))]
            require_association(associated or checks or ref in prior_refs or ref in next_refs)
        record.update(operation=receipt["operation"],receipt=receipt,before=edition(before),after=edition(after),
                      older_reading=reading(before,initial),newer_reading=reading(after,applied),checks=checks)
    except (KeyError,IndexError,ValueError,TypeError,AttributeError) as exc:
        raise inconsistent() from exc
    result.update(kind="verified",change=record)
    return result
