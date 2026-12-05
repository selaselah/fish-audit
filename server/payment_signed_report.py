"""Project a finance sign-off and its sealed review journal onto the issued payment report."""

import hashlib
import json
from datetime import datetime
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from config import CaseError
from field_sources import check_cited_files
import payment_mail_files as mail_files
import payment_mail_citations as mail_citations
import payment_review_log as journal
import payment_review_sources as originals
import peer_payment_returns
from payment_receipt_marks import PURPOSES
from storage import encode, source_hashes
from supplements import mark_ids

DECISIONS = {"approve":"通过付款", "return":"退回补件", "escalate":"转交第二人复核"}
ACTIONS = {"review":"完成复核", "reopen":"重新打开", "note":"财务备注"}


def display_time(value):
    return datetime.fromisoformat(value).astimezone(ZoneInfo("Asia/Shanghai")).strftime("%Y-%m-%d %H:%M 北京时间")


def signature(db,store,bundle,*,required=False):
    case=bundle["report"]["case_id"];rev=bundle["rev"]
    if not db.execute("SELECT 1 FROM signoffs WHERE case_id=? AND rev=?",(case,rev)).fetchone():
        if required:
            raise CaseError("这版付款尚无财务签收报告。",404)
        return None
    content,record=store.signed_version(db,case,rev)
    basis,digest=source_hashes(content,record)
    if basis!=bundle["sha256"] or record.get("decision") not in DECISIONS or record["case_id"]!=case or record["rev"]!=rev:
        raise CaseError("签收记录与当前付款底稿不一致。",409)
    return record,digest


def cited_rules(db,bundle,workspace):
    version,basis=journal.source(bundle)
    rows=db.execute("""SELECT finding,seq,reviewer,rule_snapshot FROM payment_review_entries
                       WHERE case_id=? AND rev=? AND report_hash=? AND rule_snapshot IS NOT NULL AND finding<>''
                       ORDER BY seq""",(bundle["report"]["case_id"],version,basis))
    procedures={f["id"]:f["rule"] for f in bundle["report"]["findings"]}
    result={}
    for row in rows:
        try:
            rule=journal.verified_rule(json.loads(row["rule_snapshot"]),workspace)
        except (ValueError,TypeError,KeyError) as exc:
            raise CaseError("财务引用的企业规则与归档凭据不一致。",409) from exc
        finding=row["finding"]
        if finding not in procedures or not rule["id"].startswith("manual-") and rule["id"]!=procedures[finding]:
            raise CaseError("财务引用的制度与归档检查不符。",409)
        result[finding]={"count":result.get(finding,{}).get("count",0)+1,"seq":row["seq"],"reviewer":row["reviewer"],
                         **{k:rule[k] for k in ("id","name","revision","sha256")}}
    return result


def sealed_journal(db,store,bundle,record):
    version,basis=journal.source(bundle)
    if not record.get("review_log_hash"):
        return [],version,basis
    case=bundle["report"]["case_id"]
    if version==bundle["rev"]:
        report=bundle["report"]
    else:
        content,_=store.signed_version(db,case,version)
        if hashlib.sha256(content).hexdigest()!=basis:
            raise CaseError("转交复核所引的原底稿摘要不符。",409)
        report=json.loads(content)
    log=journal.archive(db,case,version,basis)
    if hashlib.sha256(encode(log).encode()).hexdigest()!=record["review_log_hash"]:
        raise CaseError("逐项处理记录与财务签收时封存的摘要不符。",409)
    folder=store.files/case
    def image(doc,page):
        return (folder/doc/(str(page)+".jpg")).read_bytes()
    try:
        cited=journal.verify_archive(log,report,version,basis,approved=record["decision"]=="approve",
                                     workspace=record["workspace"],read_image=image,read_mail=lambda sha:mail_files.read_saved(folder,sha))
        originals.verify_files(db,folder,case,report["graph"],cited)
        marks=[e["visual"] for e in log["entries"] if e.get("visual")]
        if marks:
            check_cited_files(db,case,folder,report["graph"],marks)
    except (OSError,ValueError,KeyError,TypeError) as exc:
        raise CaseError("签收报告中的企业规则、逐项处置或原件依据无法核验。",409) from exc
    return log["entries"],version,basis


def source_link(paper,rev,finding,source):
    if source.get("section") == "invoice_number":
        location = {"fact": source["ref"]} if source["kind"] == "field" else {"walkdoc": source["doc"], "walkpage": source["page"]}
        return {**source, "url": paper+"?"+urlencode({"rev": rev, **location})}
    finding = source.get("source_finding", finding)
    if source.get("kind")==mail_citations.KIND:
        query=urlencode({"rev":rev,"mail_finding":finding,"mail_ref":source["ref"]})
        return {**source,"location":mail_citations.location(source),"url":paper+"?"+query}
    params={"rev":rev}
    if source.get("payrow"):
        params["payrow"]=source["payrow"]
    if source.get("kind")=="period_line":
        params.update(period_finding=finding,walktab="report",walkdoc=source["doc"],walkpage=source["page"],walkline=source["line"])
    elif source.get("expense"):
        params.update(expense=source["expense"],expense_rule=finding,walktab="report",walkdoc=source["doc"],
                      walkpage=source["page"],walkline=source["line"],walkraw=source["ref"])
    else:
        params.update(review_finding=finding,review_ref=source["ref"])
    return {**source,"url":paper+"?"+urlencode(params)}


def returned_lines(db,store,bundle,target,paper):
    if not target or not target["sources"]:
        return []
    report=bundle["report"]
    finding=next(f for f in report["findings"] if f["id"]==target["finding"])
    if target.get("kind")=="mail_lines":
        reader=mail_citations.Reader(report["graph"],lambda sha:mail_files.read_saved(store.files/report["case_id"],sha))
        selected=[reader.resolve(finding,s["ref"]) for s in target["sources"]]
        if selected!=target["sources"]:
            raise CaseError("退回的邮件原行与签收时的核实记录不符。",409)
        return [source_link(paper,bundle["rev"],finding["id"],s) for s in selected]
    prefix = {"F08": "expense-item", "F09": "expense-item", "F13": "delivery-scope", "F14": "fee-acceptance", "F17": "payment-roster"}.get(finding["rule"])
    if not prefix:
        raise CaseError("退回费用所引的检查没有已归档的原行。", 409)
    choices=originals.Originals(report).choices(finding)
    selected=[]
    for archived in target["sources"]:
        ref=f'{prefix}/{archived["doc"]}/p{archived["page"]}/l{archived["line"]}'
        entry=choices.get((target["expense"],ref))
        if entry and entry["kind"] == "expense_line":
            # Invoice returns seal the printed row and its page; this format has no selection rectangle.
            entry = {"rects": [], **entry}
        if not entry or any(entry.get(key)!=value for key,value in archived.items()):
            raise CaseError("退回费用所引原行与签收时留存的原件不一致。",409)
        selected.append(entry)
    case=report["case_id"]
    originals.verify_files(db,store.files/case,case,report["graph"],selected)
    return [source_link(paper,bundle["rev"],finding["id"],entry) for entry in selected]


def attach(store,bundle,model,paper,pin,workspace):
    with store.connect() as db:
        db.execute("BEGIN")
        record,digest=signature(db,store,bundle,required=True)
        if pin!=digest or record["workspace"]!=workspace:
            raise CaseError("签收凭据与所选工作区或版本不符。",409)
        entries,version,basis=sealed_journal(db,store,bundle,record)
        target=record.get("return_target")
        shared=peer_payment_returns.signed_items(bundle["report"],record)
        if target and target.get("kind")==peer_payment_returns.ITEMS:
            target=None
        printed=returned_lines(db,store,bundle,target,paper)
        if shared:
            originals.verify_files(db,store.files/bundle["report"]["case_id"],bundle["report"]["case_id"],
                                   bundle["report"]["graph"],[s for item in shared for s in item["sources"]])
    checks={f["id"]:f for f in model["checks"]}
    whole=[]
    for e in entries:
        finding=e.get("finding")
        if finding and finding not in checks:
            raise CaseError("签收所引的检查无法对应到这版付款。",409)
        note={"seq":e["seq"],"action":e["action"],"label":ACTIONS[e["action"]],"reviewer":e["reviewer"],
              "time":e["created"],"display_time":display_time(e["created"]),"note":e["note"],"rule":e.get("rule"),
              "sources":[source_link(paper,version,finding,s) for s in e.get("sources",[])]}
        mark=e.get("visual")
        if mark:
            params={"rev":version,"payrow":mark["expense"].split("/")[2],"receipt_fee":mark["expense"],"receipt_mark":e["seq"],
                    "receipt_finding":finding,"receipt_basis":basis}
            note["visual"]={"purpose":PURPOSES[mark["purpose"]],"name":mark["name"],"page":mark["page"],
                            "sha256":mark["region_rgb_sha256"],"url":paper+"?"+urlencode(params)}
        if finding:
            check=checks[finding]
            check.setdefault("reviews",[]).append(note)
            if note["action"]!="note":
                check["review_state"]=note["label"]
        else:
            whole.append(note)
    sign={"sha256":digest,"decision":DECISIONS[record["decision"]],"key":record["decision"],
                      "reviewer":record["reviewer"],"time":record["time"],"display_time":display_time(record["time"]),"note":record["note"],
                      "journal_hash":record.get("review_log_hash"),"source_rev":version,"source_basis":basis,
                      "whole":whole,"count":len(entries)}
    model["signoff"]=sign

    def signed_check(finding):
        check=checks[finding]
        query={"rev":model["rev"],"quality_report":model["sha256"],"report_signoff":digest,
               "report_section":"report-rules","report_check":finding}
        return {"id":finding,"title":check["title"],"scope":check["scope_label"],"url":paper+"?"+urlencode(query)}

    if target:
        check=signed_check(target["finding"])
        notes={e["seq"]:e for e in checks[check["id"]].get("reviews",[])}
        if target.get("kind")=="mail_lines":
            sign["return_target"]={"kind":"mail_lines","check":check,"note":target["note"],"sources":printed,"requests":[]}
        else:
            sign["return_target"]={"check":check,"amount":target["amount"],"sources":printed,
                                   "requests":[notes[seq] for seq in mark_ids(target)]}

    peer=bundle["report"].get("peer_review")
    if peer:
        first=peer["referral"]
        query={"rev":version,"quality_report":basis,"report_signoff":peer["referral_hash"],"report_section":"report-outcome"}
        sign["referral"]={"rev":version,"reviewer":first["reviewer"],"note":first["note"],"time":display_time(first["time"]),
                          "url":paper+"?"+urlencode(query),"checks":[signed_check(fid) for fid in peer["findings"]]}
    if shared:
        sign["return_items"]=[{**item,"check":signed_check(item["finding"]),
            "sources":[source_link(paper,version,item["finding"],{**s,"expense":item["expense"],"payrow":item["expense"].split("/")[2]})
                       for s in item["sources"]]} for item in shared]
