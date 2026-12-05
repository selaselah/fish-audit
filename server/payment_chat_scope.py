"""Bound chat choices to the submitted expense, its allocation, or a specific original."""

import re
from collections import Counter

from config import CaseError
from payment_request import checksum
from payment_review_sources import Originals


KEY = re.compile(r"payment/(?:request|expense-line/[1-9][0-9]{0,2}|expense/[1-9][0-9]{0,2}/[1-9][0-9]{0,2})|document/d[0-9]{2,8}")


def project(report, rows, key):
    if not isinstance(key,str) or not KEY.fullmatch(key):
        raise CaseError("请选择本版的费用、分配或附件。",400)
    request=report["graph"].get("payment_request") or {}
    if not request.get("expense_lines"):
        raise CaseError("该版未登记申报费用行。",404)
    if checksum(request)!=report["graph"].get("payment_request_sha256"):
        raise CaseError("提问所据的申报费用与归档摘要不符。",409)
    originals=Originals(report,rows)
    hierarchy=originals.expense_review
    whole=key=="payment/request"
    line=next((l for l in hierarchy["expense_lines"] if l["key"]==key),None)
    doc=originals.docs.get(key.removeprefix("document/")) if key.startswith("document/") else None
    selected={}
    checks=set(line["checks"] if line else ())
    shared={}
    invoices={}
    findings={f["id"]:f for f in report["findings"]}
    label="整笔付款" if whole else doc["name"]+" · 整单内引用" if doc else ""
    if line:
        label=f'费用 {line["number"]} · {line["description"]}'
    parents={part["key"]:(parent,part,n) for parent in hierarchy["expense_lines"] for n,part in enumerate(parent["allocations"],1)}
    document_refs=set()
    if doc:
        document_refs={k for k,f in originals.facts.items() if f["doc"]==doc["id"]}
        document_refs.update(n["id"] for n in originals.graph["nodes"] if n.get("source")==doc["id"])
        document_refs.add(doc["id"])
    destinations=set()
    for group in hierarchy["groups"]:
        for fee in group["lines"]:
            parent,part,n=parents[fee["key"]]
            if not whole and not doc and fee["key"]!=key and parent["key"]!=key:
                continue
            direct=[findings[k] for k in fee["checks"] if not doc or document_refs.intersection(findings[k]["evidence"])]
            if doc and not direct:
                continue
            if key==fee["key"]:
                label=f'费用 {parent["number"]} · {parent["description"]} / 分配 {n} · {part["name"]}'
            destinations.add(group["row"])
            entry={"key":fee["key"],"expense_line":parent["number"],"description":parent["description"],"allocation":n,
                   "name":part["name"],"amount":part["amount"],"reference":request["recipients"][int(group["row"])-1]["reference"]}
            selected[fee["key"]]=entry
            checks.update(f["id"] for f in direct)
            for f in direct:
                shared_row=f.get("shared_invoice")
                if f["rule"]!="F09" or not (shared_row or fee.get("comparison")):
                    continue
                sources=[s for s in originals.expense(fee["key"],f) if s["kind"]=="expense_line" and (not doc or s["doc"]==doc["id"])]
                if len(sources)==1:
                    amounts={"shared_invoice":shared_row} if shared_row else fee["comparison"]
                    invoices[f["id"]]={**entry,**amounts,"source":sources[0]}
    if not label:
        raise CaseError("本版没有所选费用、分配或附件。",404)
    if whole:
        checks=set(findings)
        facts=set(originals.facts)
    elif doc:
        checks.update(f["id"] for f in findings.values() if document_refs.intersection(f["evidence"]))
        facts={k for k in document_refs if k in originals.facts}
    else:
        owners={}
        for group in hierarchy["groups"]:
            for fid in group["checks"]:
                owners.setdefault(fid,set()).add(group["row"])
        for fid,owners_for_check in owners.items():
            if owners_for_check <= destinations:
                shared[fid]="收款共用 · "+"、".join(request["recipients"][int(i)-1]["name"] for i in sorted(owners_for_check))
        checks.update(shared)
        facts={r for k in checks for r in findings[k]["evidence"] if r in originals.facts}
    return {"key":key,"label":label,"rows":selected,"checks":checks,"facts":facts,"shared":shared,"invoices":invoices,
            "verdict":report["result"]["verdict"] if whole else line["result"]["verdict"] if line else None}


def match_question(focus,report,question,kind,refs,facts,findings,inventory):
    """An explicit expense, payee or original cannot be replaced by a different selection."""
    request=report["graph"]["payment_request"]
    documents=report["graph"]["documents"]
    docs={d["id"] for d in documents if d["name"] in question}
    subject=question
    for doc in documents:
        if doc["id"] in docs:
            subject=subject.replace(doc["name"]," ")
    requested={}
    for field,entries in (("name",request["recipients"]),("description",request["expense_lines"])):
        labels={entry[field] for entry in entries if entry[field] and entry[field] in subject}
        if labels:
            # Prefer the complete name when two submitted labels share a prefix.
            pattern="|".join(re.escape(label) for label in sorted(labels,key=len,reverse=True))
            requested[field]=set(re.findall(pattern,subject))
            if not requested[field]<={row[field] for row in focus["rows"].values()}:
                return "unsupported",[]
    docs.update(re.findall(r"(?<![a-z0-9/])d[0-9]{2,8}(?![a-z0-9])",question.lower()))
    origins=None
    if docs:
        known={d["id"] for d in documents}
        in_document=focus["key"].startswith("document/")
        if not docs<=known or in_document and docs!={focus["key"].split("/")[1]}:
            return "unsupported",[]
        if kind=="invoice_items":
            origins={k:{focus["invoices"][k]["source"]["doc"]} for k in refs}
        elif kind=="evidence":
            origins={k:{facts[k]["doc"]} for k in refs}
        elif kind in ("findings","basis"):
            origins={k:{r.removeprefix("unit/").split("/")[0] for r in findings[k]["evidence"]} & known for k in refs}
        elif not in_document:
            return "unsupported",[]
        if origins is not None:
            refs=[k for k in refs if origins[k] & docs]
    items=focus["invoices"] if kind=="invoice_items" else focus["rows"] if kind=="payment" else None
    if requested and items is not None:
        refs=[key for key in refs if all(items[key][field] in labels for field,labels in requested.items())]
    if not inventory:
        refs=list(dict.fromkeys(refs))[:3]
    if items is not None and any(labels!={items[key][field] for key in refs} for field,labels in requested.items()):
        return "unsupported",[]
    if origins is not None and not docs.issubset(set().union(*(origins[k] for k in refs))):
        return "unsupported",[]
    return kind,refs


def attach_records(result,focus,report,trace):
    result["scope"]={"key":focus["key"],"label":focus["label"]}
    if result["kind"]=="invoice_items":
        result["items"]=[focus["invoices"][k] for k in result["findings"]]
        result["available"]=len(focus["invoices"])
    elif result["kind"]=="payment":
        result["items"]=[focus["rows"][k] for k in result["rows"]]
        result["available"]=len(focus["rows"])
    elif result["kind"]=="summary":
        result["counts"]=dict(Counter(f["status"] for f in report["findings"] if f["id"] in focus["checks"]))
        result["scope_verdict"]=focus["verdict"]
    elif result["kind"] in ("findings","basis"):
        result["shared"]={k:focus["shared"][k] for k in result["findings"] if k in focus["shared"]}
    if re.fullmatch(r"[a-f0-9]{64}",trace.get("request_sha256","")):
        result["request_sha256"]=trace["request_sha256"]
