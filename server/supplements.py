"""Freeze and independently reconstruct the comparison with a returned workpaper."""

import hashlib
import json

import payment_batch
import payment_expenses
import peer_payment_returns
from payment_review_sources import Originals
from payment_identity import literal
from payment_request import account_key


def checksum(value):
    data = json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False).encode()
    return hashlib.sha256(data).hexdigest()


def expense_rows(report):
    request=report["graph"].get("payment_request") or {}
    parents=payment_batch.parent_lines(request)
    for i,row in enumerate(request.get("recipients",()),1):
        for j,item in enumerate(row.get("expenses",()),1):
            yield {"expense":f"payment/expense/{i}/{j}", "payer":request["payer"], "payee":row["name"],
                   "reference":row.get("reference",""), "description":item["description"],
                   "amount":item["amount"], "invoice_id":item.get("invoice_id",""),
                   **({"expense_line":parents[i,j],"account":row.get("account","")} if parents else {}),
                   **{key:item[key] for key in ("service_start","service_end") if key in item}}


def fee_finding(report, expense, rule):
    if rule in {"F08","F09","F17"} and payment_batch.allocation_returns(report["graph"].get("payment_request"),report.get("policy",{}).get("version","")):
        return next((f for f in report["findings"] if f["rule"]==rule and expense in f["evidence"]),None)
    field={"F13":"delivery_scope","F14":"fee_acceptance"}.get(rule)
    return next((f for f in report["findings"] if f["rule"]==rule and f.get(field,{}).get("expense")==expense
                 and expense in f["evidence"]),None)


def reported_lines(report, finding):
    graph=report["graph"]
    if finding["rule"] == "F17":
        expense = finding["roster"]["expense"]
        return peer_payment_returns.sources_for(Originals(report),finding,expense,expense.split("/")[2])
    if finding["rule"] in {"F08","F09"}:
        member=next((r for r in expense_rows(report) if r["expense"] in finding["evidence"]),None)
        docs={d["id"]:d for d in graph["documents"]}
        if not member:
            return []
        return [{"doc":p["doc"],"name":docs[p["doc"]]["name"],"page":p["page"],"line":r["line"],"quote":r["quote"],"rects":[],
                 "source_sha256":p["source_sha256"],"page_sha256":p["page_sha256"],
                 **({"mail_source":docs[p["doc"]]["mail_source"]} if "mail_source" in docs[p["doc"]] else {})}
                for p in graph.get(payment_expenses.SOURCE_KEY,{}).get("pages",[])
                if p["unit"] in finding["scope"] and f"{p['doc']}/p{p['page']}" in finding["evidence"]
                for r in p["lines"] if payment_expenses.read_row(r)[0]==literal(member["description"])]
    acceptance=finding["rule"]=="F14"
    meta=finding["fee_acceptance" if acceptance else "delivery_scope"]
    questions={q["row"]:q for q in meta.get("identity_questions",())}
    ledger=graph["payment_fee_acceptance" if acceptance else "payment_delivery_scope"]
    allowed=set(meta["receipts"] if acceptance else [meta["contract"],*meta["annexes"]])
    docs={d["id"]:d for d in graph["documents"]}
    lines={f"{p['doc']}/p{p['page']}/l{r['line']}":(p,r) for p in ledger["pages"] if p["unit"] in allowed
           and p["unit"] in finding["scope"] and f"{p['doc']}/p{p['page']}" in finding["evidence"] for r in p["lines"]}
    result=[]
    for ref in meta["lines"]:
        page,line=lines[ref]
        if acceptance and line["kind"] not in {"subject","stage","result","note","table_header","table_issue","table_opinion"} or not line["rects"]:
            continue
        table_source=acceptance and ("table" in line or line["kind"] in {"table_header","table_issue","table_opinion"})
        result.append({"doc":page["doc"],"name":docs[page["doc"]]["name"],"page":page["page"],"line":line["line"],
                       **({"mail_source":docs[page["doc"]]["mail_source"]} if "mail_source" in docs[page["doc"]] else {}),
                       **({"section":line["kind"]} if table_source else {}),
                       "quote":line["quote"],"rects":line["rects"],"source_sha256":page["source_sha256"],"page_sha256":page["page_sha256"]})
        if ref in questions:
            result[-1].update(section="identity_row",identity_question=questions[ref])
        if len(result)==3:
            break
    return result


def mark_ids(point):
    if "entries" in point:
        ids=point["entries"]
        if "entry" in point or not isinstance(ids,list) or len(ids)<2:
            raise ValueError("多处退回须选择本项费用的至少两处不同选区。")
    else:
        ids=[point["entry"]] if "entry" in point else []
    if any(type(i) is not int or i<=0 for i in ids) or len(set(ids))!=len(ids):
        raise ValueError("退回选区编号无效或重复。")
    return ids


def observations(target):
    if not target:
        return []
    return target.get("observations",[target["observation"]] if "observation" in target else [])


def observations_from_log(log,point):
    ids=mark_ids(point)
    if not ids:
        return []
    keys=set(ids)
    rows={r["seq"]:r for r in log["entries"] if r["seq"] in keys and r["action"]=="note"
          and r["finding"]==point["finding"] and r.get("visual",{}).get("expense")==point["expense"]
          and r["visual"].get("finding")==point["finding"]}
    if rows.keys()!=keys:
        raise ValueError("财务标记不属于本版费用和验收检查。")
    return [{k:rows[i][k] for k in ("seq","reviewer","note","visual")} for i in ids]


def mail_note_from_log(log, point):
    if "mail_entry" not in point:
        return None
    entry=next((e for e in log["entries"] if e["seq"]==point["mail_entry"] and e["finding"]==point.get("finding")
                and e["action"] in ("note","review")),None)
    if not entry or not entry.get("sources") or any(s.get("kind")!="mail_line" for s in entry["sources"]):
        raise ValueError("请选择这项邮件检查已保存的正文核实记录。")
    return {k:entry[k] for k in ("sources","reviewer","note")}


def mail_target(report, basis, point, record):
    if (set(point)!={"basis","finding","mail_entry"} or point["basis"]!=basis or type(point["mail_entry"]) is not int
            or point["mail_entry"]<=0 or not record):
        raise ValueError("邮件补件要求与所选版本或核实记录不符。")
    check=next((f for f in report["findings"] if f["rule"]=="F15" and f["id"]==point["finding"]),None)
    if (not check or check["status"]!="risk" or not record["sources"] or
            any(s.get("kind")!="mail_line" or s["source_sha256"]!=check["mail"] for s in record["sources"])):
        raise ValueError("补件引用的正文不属于本版邮件检查。")
    return {**point,"kind":"mail_lines","rule":"F15","mail":check["mail"],**record}


def return_target(report, basis, point, *, selected=(), mail_note=None):
    if isinstance(point,dict) and point.get("kind")==peer_payment_returns.ITEMS:
        if set(point)!={"kind","basis","findings"} or point["basis"]!=basis or not point["findings"]:
            raise ValueError("请从本版付款底稿中选择要退回的费用事项。")
        items=peer_payment_returns.select(report,None,point["findings"])
        return {"kind":peer_payment_returns.ITEMS,"basis":basis,"items":items}
    if isinstance(point,dict) and "mail_entry" in point:
        return mail_target(report,basis,point,mail_note)
    fields={"basis","expense","finding"}
    if not isinstance(point,dict) or set(point) not in (fields,fields|{"entry"},fields|{"entries"}) or point.get("basis")!=basis:
        raise ValueError("补件位置与所选底稿版本不符。")
    entry=next((r for r in expense_rows(report) if r["expense"]==point["expense"]),None)
    if not entry:
        raise ValueError("补件位置未对应到本笔付款的费用行。")
    finding=next((f for f in report["findings"] if f["id"]==point["finding"]),None)
    if not finding or finding["status"]=="ok" or fee_finding(report,entry["expense"],finding["rule"])!=finding:
        raise ValueError("请选择本费用与收款分配实际引用的待补件检查。")
    ids=mark_ids(point)
    if (not isinstance(selected,(list,tuple)) or len(selected)!=len(ids) or ids and finding["rule"]!="F14"
            or any(not isinstance(o,dict) or o.get("seq")!=i or not isinstance(o.get("visual"),dict)
                   or o["visual"].get("finding")!=finding["id"] or o["visual"].get("expense")!=entry["expense"]
                   for i,o in zip(ids,selected))):
        raise ValueError("引用的财务核图记录与退回费用不符。")
    target={**entry,**point,"rule":finding["rule"],"sources":reported_lines(report,finding)}
    if "entry" in point:
        target["observation"]=selected[0]
    elif ids:
        target["observations"]=list(selected)
    return target


def verify_target(report,basis,signoff):
    if "return_target" in signoff:
        target=signoff["return_target"]
        if isinstance(target,dict) and target.get("kind")==peer_payment_returns.ITEMS:
            point={"kind":target["kind"],"basis":target["basis"],"findings":[peer_payment_returns.selector(i) for i in target["items"]]}
            if signoff["decision"]!="return" or return_target(report,basis,point)!=target:
                raise ValueError("退回的费用事项或所引原文与签收底稿不符。")
            return
        if isinstance(target,dict) and target.get("kind")=="mail_lines":
            point={k:target[k] for k in ("basis","finding","mail_entry")}
            record={k:target[k] for k in ("sources","reviewer","note")}
            if signoff["decision"]!="return" or mail_target(report,basis,point,record)!=target:
                raise ValueError("邮件补件要求与财务签收内容不符。")
            return
        if (signoff["decision"]!="return" or not isinstance(target,dict) or
                return_target(report,basis,{k:target[k] for k in ("basis","expense","finding","entry","entries") if k in target},
                              selected=observations(target))!=target):
            raise ValueError("退回位置或引用原文与签收底稿不符。")


def point_replies(target, replies, documents):
    """Resolve employee replies against the signed questions and the actual submitted file hashes."""
    if not isinstance(replies,list):
        raise ValueError("逐项补件须引用已签收的退回要求。")
    if not replies:
        return []
    order=[target["mail_entry"]] if (target or {}).get("kind")=="mail_lines" else mark_ids(target or {})
    selected=set(order)
    files={d["id"]:d["sha256"] for d in documents}
    result={}
    for item in replies:
        if not isinstance(item,dict) or set(item) not in ({"entry","note"},{"entry","note","attachment"}):
            raise ValueError("逐项补件内容格式无效。")
        seq,note=item["entry"],item["note"]
        if type(seq) is not int or seq not in selected or seq in result:
            raise ValueError("补件回复须对应本次退回的不同要求。")
        if (not isinstance(note,str) or len(note)>2000 or not (note.strip() or "attachment" in item)
                or any(ord(c)<32 and c not in "\n\t" for c in note)):
            raise ValueError("请填写逐项说明或选择对应资料。")
        row={"entry":seq,"note":note.strip()}
        if "attachment" in item:
            a=item["attachment"]
            if (not isinstance(a,dict) or set(a)!={"doc","sha256"} or not isinstance(a["doc"],str)
                    or not isinstance(a["sha256"],str) or a["doc"] not in files or files[a["doc"]]!=a["sha256"]):
                raise ValueError("逐项回复所指文件与本次提交原件的摘要不符。")
            row["attachment"]={**a}
        result[seq]=row
    return [result[seq] for seq in order if seq in result]


def reply_hash(child,parent,signoff_hash,replies):
    return checksum({"child":child,"parent":parent,"signoff_hash":signoff_hash,"point_replies":replies})


def roster_identity(row, account):
    number = account_key(account)
    if number:
        return (number, *(literal(row.get(k, "")) for k in ("payer","payee","description","reference","service_start","service_end")))
    return None


def allocation_values(request, key):
    _, _, row, item = key.split("/")
    recipient = request["recipients"][int(row)-1]
    fee = recipient["expenses"][int(item)-1]
    return {"payer":request["payer"], "description":fee["description"], "payee":recipient["name"], "amount":fee["amount"],
            "account":recipient.get("account",""), "reference":recipient.get("reference",""),
            **{k:fee.get(k,"") for k in ("invoice_id","service_start","service_end","category")}}


def declared_allocations(request, previous, signoff, basis):
    links = (request or {}).get("allocation_links")
    if links is None:
        return {}
    if (signoff["decision"] != "return" or links["parent"] != previous["case_id"] or links["parent"] != signoff["case_id"]
            or links["rev"] != signoff["rev"] or links["basis"] != basis):
        raise ValueError("补件分配所指的付款单、版本或底稿摘要与退回签收不符。")
    eligible = {item["expense"] for item in peer_payment_returns.signed_items(previous,signoff)}
    target = signoff.get("return_target") or {}
    if "expense" in target:
        eligible.add(target["expense"])
    old_request = previous["graph"]["payment_request"]
    old_positions = {key:pos for pos,key in payment_batch.allocation_addresses(old_request).items()}
    new_addresses = payment_batch.allocation_addresses(request)
    result = {}
    for row in links["items"]:
        old = row["previous"]
        if old not in eligible or old not in old_positions:
            raise ValueError("只能对应本次财务已签收退回的费用分配。")
        current = new_addresses[row["expense"],row["allocation"]]
        before,after = allocation_values(old_request,old),allocation_values(request,current)
        changes = [{"field":key, "before":before[key][-4:] if key=="account" else before[key],
                    "after":value[-4:] if key=="account" else value}
                   for key,value in after.items() if before[key] != value]
        line,part = old_positions[old]
        result[old] = {"expense":current, "declaration":{"previous_line":line, "previous_allocation":part,
                       "expense_line":row["expense"], "allocation":row["allocation"], "description":after["description"],
                       "payee":after["payee"], "amount":after["amount"], "changes":changes}}
    return result


def compare_target(current,previous,target,declared=None):
    identity=("payer","payee","reference","description","invoice_id","service_start","service_end")
    identifiable=target["reference"] and (target["invoice_id"] or target.get("service_start") and target.get("service_end"))
    if "expense_line" in target:
        identity=tuple(key for key in (*identity,"account") if target.get(key))
        if target["rule"] in {"F08","F09"}:
            identifiable=target["invoice_id"] or target["reference"] and (target.get("account") or target.get("service_start") and target.get("service_end"))
    roster = roster_identity(target,target.get("account","")) if target["rule"] == "F17" else None
    if roster:
        identifiable = True
    def related(report):
        if roster:
            return [r for r in expense_rows(report) if roster_identity(r,r.get("account","")) == roster]
        return [r for r in expense_rows(report) if all(literal(r.get(k,""))==literal(target.get(k,"")) for k in identity)]
    link=(declared or {}).get(target["expense"])
    result={"target":target}
    if link:
        item=next(row for row in expense_rows(current) if row["expense"]==link["expense"])
        result["declaration"]=link["declaration"]
    else:
        before,after=related(previous),related(current)
        if len(before)!=1 or len(after)!=1 or not identifiable:
            return {**result,"state":"ambiguous" if len(before)>1 or len(after)>1 else "unmatched"}
        item=after[0]
        if any(v["expense"]==item["expense"] for v in (declared or {}).values()):
            return {**result,"state":"ambiguous"}
    if link and target["rule"] in {"F08","F09","F17"}:
        matches=[f for f in current["findings"] if f["rule"]==target["rule"] and item["expense"] in f["evidence"]]
        finding=matches[0] if len(matches)==1 else None
    else:
        finding=fee_finding(current,item["expense"],target["rule"])
    if not finding:
        return {**result,"state":"unchecked","current":item}
    sources=(peer_payment_returns.sources_for(Originals(current),finding,item["expense"],item["expense"].split("/")[2])
             if link else reported_lines(current,finding))
    return {**result,"state":"matched","current":item,"finding":finding["id"],"status":finding["status"],
            "detail":finding["detail"],"sources":sources}


def compare_return_items(current,previous,items,declared=None):
    def index(report, for_roster=False):
        recipients=(report["graph"].get("payment_request") or {}).get("recipients",[])
        by_key,by_identity={},{}
        for row in expense_rows(report):
            account=recipients[int(row["expense"].split("/")[2])-1].get("account","")
            identity=tuple(literal(value) for value in (row["payer"],row["payee"],account,row["reference"],
                row["description"],row["invoice_id"],row.get("service_start",""),row.get("service_end","")))
            roster = roster_identity(row,account) if for_roster else None
            if roster:
                identity = roster
            elif not (row["invoice_id"] or row["reference"] and (account or row.get("service_start") and row.get("service_end"))):
                continue
            by_key[row["expense"]]=identity
            by_identity.setdefault(identity,[]).append(row["expense"])
        return by_key,by_identity
    comparisons={}
    for mode in {item["rule"] == "F17" for item in items}:
        keys,old=index(previous,mode)
        _,new=index(current,mode)
        comparisons[mode]=keys,old,new
    originals=Originals(current)
    found={}
    for f in current["findings"]:
        if f["rule"] in peer_payment_returns.MATERIALS:
            for ref in f["evidence"]:
                if ref.startswith("payment/expense/"):
                    found.setdefault((ref,f["rule"]),[]).append(f)
    declared=declared or {}
    claimed={value["expense"] for value in declared.values()}
    result=[]
    for item in items:
        old_keys,before,after=comparisons[item["rule"] == "F17"]
        key=old_keys.get(item["expense"])
        old,new=before.get(key,()),after.get(key,())
        change={"returned":item,"state":"ambiguous" if len(old)>1 or len(new)>1 else "unmatched"}
        expense=None
        if link:=declared.get(item["expense"]):
            expense=link["expense"]
            change["declaration"]=link["declaration"]
        elif len(old)==len(new)==1:
            if new[0] in claimed:
                change["state"]="ambiguous"
            else:
                expense=new[0]
        if expense:
            matches=found.get((expense,item["rule"]),[])
            check=matches[-1] if matches and (len(matches)==1 or not link and item["rule"]!="I02") else None
            change.update(expense=expense,state="matched" if check else "unchecked")
            if check:
                payrow=expense.split("/")[2]
                change.update(finding=check["id"],status=check["status"],
                              sources=peer_payment_returns.sources_for(originals,check,expense,payrow))
        result.append(change)
    return result


def compare_return(current, previous, signoff, report_hash, retained, note, replies=None):
    parent = previous["case_id"]
    if (parent == current["case_id"] or signoff["case_id"] != parent or signoff["decision"] != "return"
            or current["policy"]["profile"] != previous["policy"]["profile"]):
        raise ValueError("前案签收决定或审计范围不符合补件关系")
    old_docs = {d["id"]: d for d in previous["graph"]["documents"]}
    new_docs = {d["id"]: d for d in current["graph"]["documents"]}
    old_ids, new_ids = set(), set()
    for pair in retained:
        old_id, new_id = pair["parent_doc"], pair["doc"]
        before, after = old_docs.get(old_id), new_docs.get(new_id)
        if (not before or not after or old_id in old_ids or new_id in new_ids or
                before.get("mail_source") != after.get("mail_source") or
                any(before[k] != after[k] for k in ("name", "ext", "size", "sha256"))):
            raise ValueError("沿用原件与前案签收版本不符")
        old_ids.add(old_id)
        new_ids.add(new_id)
    comparisons = {}
    for finding in previous["findings"]:
        if finding["status"] == "ok":
            continue
        rule = finding["rule"]
        group = comparisons.setdefault(rule, {"rule": rule, "title": finding["title"], "before": [], "after": []})
        group["before"].append({k: finding[k] for k in ("id", "status", "detail")})
    for finding in current["findings"]:
        if finding["rule"] in comparisons:
            comparisons[finding["rule"]]["after"].append({k: finding[k] for k in ("id", "status")})
    verify_target(previous,report_hash,signoff)
    target=signoff.get("return_target")
    declared=declared_allocations(current["graph"].get("payment_request"),previous,signoff,report_hash)
    answers=point_replies(target,replies if replies is not None else [],new_docs.values())
    followup={}
    peer=previous.get("peer_review",{})
    if items:=peer.get("return_items"):
        if signoff.get("return_items_sha256")!=peer_payment_returns.digest(peer["source_hash"],items):
            raise ValueError("前案发给提单人的补件清单与复核签收摘要不符。")
        followup["peer_return_followup"]={"source_rev":peer["source_rev"],"items":compare_return_items(current,previous,items,declared)}
    if target:
        if target.get("kind")==peer_payment_returns.ITEMS:
            followup["return_items_followup"]={"source_rev":signoff["rev"],"items":compare_return_items(current,previous,target["items"],declared)}
        elif target.get("kind")=="mail_lines":
            followup["mail_followup"]=target
        else:
            followup["expense_followup"]=compare_target(current,previous,target,declared)
    return {**followup,
            **({"point_replies":answers} if answers else {}),
            "format": "returned-workpaper-v1", "parent": parent, "rev": signoff["rev"], "title": signoff["title"], "report_hash": report_hash,
            "signoff_hash": checksum(signoff), "returned_by": signoff["reviewer"], "returned_at": signoff["time"],
            "reason": signoff["note"], "note": note, "retained": retained, "parent_rule_version": previous["policy"]["version"],
            "comparisons": list(comparisons.values())}
