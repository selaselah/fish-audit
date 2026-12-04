"""Freeze and independently reconstruct the comparison with a returned workpaper."""

import hashlib
import json

from payment_identity import literal


def checksum(value):
    data = json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False).encode()
    return hashlib.sha256(data).hexdigest()


def expense_rows(report):
    request=report["graph"].get("payment_request") or {}
    for i,row in enumerate(request.get("recipients",()),1):
        for j,item in enumerate(row.get("expenses",()),1):
            yield {"expense":f"payment/expense/{i}/{j}", "payer":request["payer"], "payee":row["name"],
                   "reference":row.get("reference",""), "description":item["description"],
                   "amount":item["amount"], "invoice_id":item.get("invoice_id",""),
                   **{key:item[key] for key in ("service_start","service_end") if key in item}}


def fee_finding(report, expense, rule):
    field={"F13":"delivery_scope","F14":"fee_acceptance"}.get(rule)
    return next((f for f in report["findings"] if f["rule"]==rule and f.get(field,{}).get("expense")==expense
                 and expense in f["evidence"]),None)


def reported_lines(report, finding):
    graph=report["graph"]
    acceptance=finding["rule"]=="F14"
    meta=finding["fee_acceptance" if acceptance else "delivery_scope"]
    ledger=graph["payment_fee_acceptance" if acceptance else "payment_delivery_scope"]
    allowed=set(meta["receipts"] if acceptance else [meta["contract"],*meta["annexes"]])
    docs={d["id"]:d for d in graph["documents"]}
    lines={f"{p['doc']}/p{p['page']}/l{r['line']}":(p,r) for p in ledger["pages"] if p["unit"] in allowed
           and p["unit"] in finding["scope"] and f"{p['doc']}/p{p['page']}" in finding["evidence"] for r in p["lines"]}
    result=[]
    for ref in meta["lines"]:
        page,line=lines[ref]
        if acceptance and line["kind"] not in {"subject","stage","result","note"} or not line["rects"]:
            continue
        result.append({"doc":page["doc"],"name":docs[page["doc"]]["name"],"page":page["page"],"line":line["line"],
                       "quote":line["quote"],"rects":line["rects"],"source_sha256":page["source_sha256"],"page_sha256":page["page_sha256"]})
        if len(result)==3:
            break
    return result


def marked_entry(log,seq,expense,finding):
    if type(seq) is not int or seq<=0:
        raise ValueError("请选择有效的财务核图记录。")
    row=next((r for r in log["entries"] if r["seq"]==seq and r["finding"]==finding and r["action"]=="note"
              and r.get("visual",{}).get("expense")==expense and r["visual"].get("finding")==finding),None)
    if not row:
        raise ValueError("财务标记不属于本版费用和验收检查。")
    return {k:row[k] for k in ("seq","reviewer","note","visual")}


def return_target(report, basis, point, *, observation=None):
    if not isinstance(point,dict) or set(point) not in ({"basis","expense","finding"},{"basis","expense","finding","entry"}) or point.get("basis")!=basis:
        raise ValueError("补件位置与所选底稿版本不符。")
    entry=next((r for r in expense_rows(report) if r["expense"]==point["expense"]),None)
    if not entry:
        raise ValueError("补件位置未对应到本笔付款的费用行。")
    finding=next((f for f in report["findings"] if f["id"]==point["finding"]),None)
    if not finding or finding["rule"] not in {"F13","F14"} or finding["status"]=="ok" or fee_finding(report,entry["expense"],finding["rule"])!=finding:
        raise ValueError("请选择本费用行需要补件的验收或交付范围检查。")
    if "entry" in point:
        if (finding["rule"]!="F14" or type(point["entry"]) is not int or point["entry"]<=0 or not isinstance(observation,dict)
                or observation.get("seq")!=point["entry"] or observation.get("visual",{}).get("finding")!=finding["id"]
                or observation["visual"].get("expense")!=entry["expense"]):
            raise ValueError("引用的财务核图记录与退回费用不符。")
    return {**entry,**point,"rule":finding["rule"],"sources":reported_lines(report,finding),
            **({"observation":observation} if "entry" in point else {})}


def verify_target(report,basis,signoff):
    if "return_target" in signoff:
        target=signoff["return_target"]
        if (signoff["decision"]!="return" or not isinstance(target,dict) or
                return_target(report,basis,{k:target[k] for k in ("basis","expense","finding","entry") if k in target},
                              observation=target.get("observation"))!=target):
            raise ValueError("退回位置或引用原文与签收底稿不符。")


def compare_target(current,previous,target):
    identity=("payer","payee","reference","description","invoice_id","service_start","service_end")
    def related(report):
        return [r for r in expense_rows(report) if all(literal(r.get(k,""))==literal(target.get(k,"")) for k in identity)]
    before,after=related(previous),related(current)
    identifiable=target["reference"] and (target["invoice_id"] or target.get("service_start") and target.get("service_end"))
    if len(before)!=1 or len(after)!=1 or not identifiable:
        return {"target":target,"state":"ambiguous" if len(before)>1 or len(after)>1 else "unmatched"}
    item=after[0]
    finding=fee_finding(current,item["expense"],target["rule"])
    if not finding:
        return {"target":target,"state":"unchecked","current":item}
    return {"target":target,"state":"matched","current":item,"finding":finding["id"],"status":finding["status"],
            "detail":finding["detail"],"sources":reported_lines(current,finding)}


def compare_return(current, previous, signoff, report_hash, retained, note):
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
    return {**({"expense_followup":compare_target(current,previous,target)} if target else {}),
            "format": "returned-workpaper-v1", "parent": parent, "rev": signoff["rev"], "title": signoff["title"], "report_hash": report_hash,
            "signoff_hash": checksum(signoff), "returned_by": signoff["reviewer"], "returned_at": signoff["time"],
            "reason": signoff["note"], "note": note, "retained": retained, "parent_rule_version": previous["policy"]["version"],
            "comparisons": list(comparisons.values())}
