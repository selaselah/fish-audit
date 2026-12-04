"""Read one issued payment attachment from its original, page records and archived model calls."""

from functools import lru_cache
from hashlib import sha256
import re
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

from config import CaseError
from documents import prepare
from field_sources import check_cited_files
from model import FIELDS
from original_files import verified_stream
from payment_field_history import history, scope_of


LINK_FIELDS = {"transcript_doc":r"d[0-9]{2,8}", "transcript_page":r"[1-9][0-9]{0,7}",
               "transcript_basis":r"[a-f0-9]{64}", "transcript_at":r"(?:[lf][1-9][0-9]{0,7}|c(?:[ft][1-9][0-9]{0,7}|h[a-f0-9]{12}))"}
RETURN_FIELDS = {"payrow","quality_fee","quality_tab"}


def valid_link(values):
    if not all(re.fullmatch(pattern,values.get(k,"")) for k,pattern in LINK_FIELDS.items()
               if k!="transcript_at" or k in values):
        return False
    row=values.get("payrow")
    if row is not None and not re.fullmatch(r"[1-9][0-9]?|100",row):
        return False
    tab=values.get("quality_tab")
    if tab is not None and tab not in {"attention","rules","guidance"}:
        return False
    fee=values.get("quality_fee")
    return fee is None or bool(row and tab and re.fullmatch(r"payment/expense/"+row+r"/[1-9][0-9]{0,2}",fee))


def mismatch():
    return CaseError("文字稿所据的原件、页图或底稿记录不一致。",409)


class LayoutUnavailable(Exception):
    pass


@lru_cache(maxsize=2)
def physical_layout(path, digest, count):
    """Cache only reproducible geometry. Every response still checks the submitted and stored page bytes."""
    with TemporaryDirectory() as tmp:
        original=Path(tmp)/path.name
        with verified_stream(path,digest) as incoming, original.open("wb") as out:
            shutil.copyfileobj(incoming,out)
        try:
            pages=prepare(original,count,save_images=False)
        except CaseError as error:
            raise LayoutUnavailable from error
    return {p["number"]:(p["sha256"],sha256(p["text"].encode()).hexdigest(),p["layer"]["type"],p["layer"]["lines"])
            for p in pages if p["layer"]["type"]=="text"}


def archived_lines(facts,lines):
    rects={}
    for fact in facts:
        source=fact.get("source_line") or {}
        number=source.get("number")
        if (type(number) is int and 0<number<=len(lines) and source.get("text")==lines[number-1]
                and source.get("rects")):
            rects[str(number)]=source["rects"]
    return rects


def model_readings(call,ref,lines):
    if not call:
        return []
    check=call.get("check") or {}
    independent=check.get("response_id") and call.get("response_id") and check["response_id"]!=call["response_id"]
    candidates={};votes={}
    for row in check.get("input",[]):
        candidates.setdefault(row.get("index"),[]).append(row)
    for row in check.get("output",{}).get("checks",[]):
        votes.setdefault(row.get("index"),[]).append(row.get("support"))
    occurrences={}
    for number,line in enumerate(lines,1):
        key=line.strip()
        if key:
            occurrences[key]=None if key in occurrences else number
    result=[]
    for i,item in enumerate(call.get("output",{}).get("facts",[]),1):
        index=str(i)
        label=FIELDS.get(item["field"],item["field"])
        signed_input={"index":index,"field":label,"value":item["value"],"quote":item["quote"]}
        vote=votes.get(index,[])
        support=vote[0] if independent and candidates.get(index)==[signed_input] and len(vote)==1 and vote[0] in {"clear","conflict","unreadable"} else None
        result.append({"id":ref+"/f"+index,"field":item["field"],"label":label,"value":item["value"],"quote":item["quote"],
                       "region":item.get("region"),"support":support,"line":occurrences.get(item["quote"].strip())})
    return result


def corrected_readings(store,bundle,facts):
    rows=[]
    for fact in facts:
        if not fact.get("amendment"):
            continue
        data=history(store,bundle["report"]["case_id"],bundle["rev"],fact["id"],bundle["sha256"])
        record=data["change"]
        rows.append({"id":fact["id"],"field":fact["field"],"label":fact["label"],"value":fact["value"],"quote":fact["quote"],
                     "kind":record.get("operation","legacy"),"reviewer":record["reviewer"],"note":record["note"],
                     "review_rev":record["rev"],"issued_rev":(record.get("after") or {}).get("rev"),
                     "source_line":(fact.get("source_line") or {}).get("number")})
    return rows


def transcript(store,case_id,rev,doc_id,basis,number=None,return_scope=None):
    bundle=store.report(case_id,rev)
    report=bundle["report"]; graph=report["graph"]
    if report["case_id"]!=case_id or bundle["sha256"]!=basis:
        raise mismatch()
    doc=next((d for d in graph["documents"] if d["id"]==doc_id),None)
    if not graph.get("payment_request") or not doc:
        raise CaseError("这版付款底稿没有所选附件。",404)
    if return_scope:
        scope_of(bundle,return_scope)
    nodes={n["id"]:n for n in graph["nodes"]}
    document=nodes.get(doc_id)
    if not document or document.get("type")!="document" or document.get("sha256")!=doc["sha256"]:
        raise mismatch()
    numbers=range(1,doc["pages"]+1) if number is None else [number]
    pages=[]
    for n in numbers:
        ref=f"{doc_id}/p{n}";node=nodes.get(ref)
        if not node or node["type"]!="page":
            raise CaseError("该物理页未列入所选付款版本。",404)
        pages.append({"doc":doc_id,"page":n,"ref":ref,"source_sha256":doc["sha256"],"page_sha256":node["sha256"],
                      "text_sha256":node.get("text_sha256"),"layer":node.get("layer","unknown")})
    if not pages:
        raise CaseError("所选底稿未留存附件页。",404)
    folder=store.files/case_id
    with store.connect() as db:
        db.execute("BEGIN")
        check_cited_files(db,case_id,folder,graph,pages)
        sql="SELECT number,text FROM pages WHERE case_id=? AND doc=?"
        args=(case_id,doc_id)
        if number is not None:
            sql+=" AND number=?"
            args+=(number,)
        texts={r["number"]:r["text"] for r in db.execute(sql,args)}
    for page in pages:
        n,ref=page["page"],page["ref"]
        text=texts.get(n)
        if text is None or page["text_sha256"] and sha256(text.encode()).hexdigest()!=page["text_sha256"]:
            raise mismatch()
        facts=[f for f in graph["facts"] if f["doc"]==doc_id and f["page"]==n]
        if any(f["page_sha256"]!=page["page_sha256"] or f["source_sha256"]!=doc["sha256"] for f in facts):
            raise mismatch()
        calls=[c for c in (report.get("calls") or {}).get("pages",[]) if (c.get("doc"),c.get("page"))==(doc_id,n)]
        if len(calls)>1 or calls and calls[0].get("page_sha256") not in (None,page["page_sha256"]):
            raise mismatch()
        call=calls[0] if calls and calls[0].get("page_sha256")==page["page_sha256"] else {}
        lines=text.splitlines() if page["layer"]=="text" and page["text_sha256"] else []
        locations={}; locator=None
        if lines and number is not None:
            try:
                physical=physical_layout(folder/doc_id/("original"+doc["ext"]),doc["sha256"],doc["pages"]).get(n)
            except LayoutUnavailable:
                physical=None
            if physical and physical[:3]==(page["page_sha256"],page["text_sha256"],"text"):
                locations=physical[3];locator="rendered"
            else:
                locations=archived_lines(facts,lines);locator="archived"
        changes=corrected_readings(store,bundle,facts)
        for change in changes:
            line=change["source_line"]
            if type(line) is not int or not 0<line<=len(lines) or lines[line-1].strip()!=change["quote"].strip():
                change["source_line"]=None
        page.update(lines=lines,locations=locations,locator=locator,quality=call.get("output",{}).get("quality"),
                    model=call.get("model"),response_id=call.get("response_id"),
                    check_response_id=(call.get("check") or {}).get("response_id"),readings=model_readings(call,ref,lines),
                    changes=changes)
    return {"case_id":case_id,"rev":rev,"basis":basis,"doc":doc_id,"name":doc["name"],"source_sha256":doc["sha256"],
            "total_pages":doc["pages"],"pages":pages}


def has_anchor(page,anchor):
    if anchor.startswith("l"):
        return 1<=int(anchor[1:])<=len(page["lines"])
    changed=anchor.startswith("c")
    ref=page["ref"]+"/"+(anchor[1:] if changed else anchor)
    return any(row["id"]==ref for row in page["changes" if changed else "readings"])


def markdown(data):
    # Indented blocks keep user-supplied Markdown, HTML and filenames literal in exported documents.
    result=["# 付款附件文字稿",""]
    def block(value):
        result.extend("    "+line for line in str(value).splitlines());result.append("")
    block(data["name"])
    block(f'付款单 {data["case_id"]} · R{data["rev"]}\n底稿 SHA-256 {data["basis"]}\n原件 SHA-256 {data["source_sha256"]}')
    supports={"clear":"清楚","conflict":"有冲突","unreadable":"无法辨读"}
    for page in data["pages"]:
        result.extend([f'## 第 {page["page"]} 页',""])
        block("页图 SHA-256 "+page["page_sha256"]+"\n文字层 SHA-256 "+(page["text_sha256"] or "未留存"))
        if page["lines"]:
            result.extend(["### 原件文字层",""]);block("\n".join(page["lines"]))
        else:
            result.extend(["本页可回看原图。以下为留存的摘录。",""])
        result.extend(["### 模型初读",""])
        if page["response_id"]:
            block("初读调用 "+page["response_id"]+"\n复检调用 "+(page["check_response_id"] or "未留存"))
        if not page["readings"]:
            result.extend(["本版没有可关联的模型字段摘录。",""])
        for r in page["readings"]:
            block(f'{r["id"]} · {r["label"]} · {r["value"]}\n引文 {r["quote"]}\n独立复检 {supports.get(r["support"],"未核实")}')
        if page["changes"]:
            result.extend(["### 人工更正与补录",""])
            for r in page["changes"]:
                receipt="历史登记，缺少原页核图凭证" if r["kind"]=="legacy" else f'核图，记入 R{r["issued_rev"]}'
                block(f'{r["id"]} · {r["label"]} · {r["value"]}\n引文 {r["quote"]}\nR{r["review_rev"]} {receipt} · {r["reviewer"]}\n{r["note"]}')
    return "\n".join(result)+"\n"
