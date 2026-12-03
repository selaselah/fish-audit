"""Human dispositions of findings in a single issued payment workpaper."""

import hashlib
import json
import re
from datetime import datetime

from config import CaseError
from original_files import text_field
from payment_expenses import DIRECT as EXPENSE_RULES
import payment_review_sources as originals

ACTIONS = ("review", "reopen", "note")
PUBLIC = "seq, finding, action, note, reviewer, actor, created, sources"
PAGE_SIZE = 40


def install(db):
    db.execute("""CREATE TABLE IF NOT EXISTS payment_review_entries (
        seq INTEGER PRIMARY KEY, case_id TEXT NOT NULL, rev INTEGER NOT NULL, report_hash TEXT NOT NULL,
        request_key TEXT NOT NULL, finding TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('review','reopen','note')),
        note TEXT NOT NULL, reviewer TEXT NOT NULL, actor TEXT, created TEXT NOT NULL, sources TEXT,
        UNIQUE(case_id,rev,request_key), FOREIGN KEY(case_id,rev) REFERENCES reports(case_id,rev))""")
    db.execute("CREATE INDEX IF NOT EXISTS payment_review_finding ON payment_review_entries(case_id,rev,finding,seq)")
    if "sources" not in {r[1] for r in db.execute("PRAGMA table_info(payment_review_entries)")}:
        db.execute("ALTER TABLE payment_review_entries ADD COLUMN sources TEXT")


def public_entry(row):
    entry = dict(row)
    raw = entry.pop("sources")
    if raw is not None:
        try:
            values = json.loads(raw)
            if not isinstance(values,list) or not 1<=len(values)<=originals.MAX_SELECTED or any(
                    not isinstance(s,dict) or not isinstance(s.get("ref"),str) for s in values):
                raise ValueError
        except (ValueError,TypeError) as exc:
            raise CaseError("复核记录的原文引证已损坏。",409) from exc
        entry["sources"] = values
    return entry


def snapshot(db, case_id, rev, fingerprint, before=None, finding=None):
    scope = (case_id,rev,fingerprint)
    where = "case_id=? AND rev=? AND report_hash=?"
    if finding is not None:
        where += " AND finding=?"
        scope += (finding,)
    counts = db.execute("SELECT finding,count(*) FROM payment_review_entries WHERE "+where+" GROUP BY finding",scope)
    states = db.execute("SELECT e.finding,e.action,e.seq,e.reviewer,e.created FROM payment_review_entries e "
        "JOIN (SELECT max(seq) AS seq FROM payment_review_entries WHERE "+where+" AND action!='note' GROUP BY finding) latest USING(seq)",scope)
    rows = db.execute("SELECT "+PUBLIC+" FROM payment_review_entries WHERE "+where+" AND seq<? ORDER BY seq DESC LIMIT ?",
                      (*scope,before or 2**63-1,PAGE_SIZE+1)).fetchall()
    return {"rev":rev,"sha256":fingerprint, "states":{r["finding"]:dict(r) for r in states},
            "counts":dict(counts),"entries":[public_entry(r) for r in rows[:PAGE_SIZE]], "older":len(rows)>PAGE_SIZE}


def source(bundle):
    peer=bundle["report"].get("peer_review")
    return (peer["source_rev"],peer["source_hash"]) if peer else (bundle["rev"],bundle["sha256"])


def reviewable(finding):
    return finding["status"]!="ok" or finding.get("rule") in EXPENSE_RULES


def save(store, case_id, rev, data, reviewer, actor):
    from storage import authorize_case_write, encode, stamp
    key, finding, action = (data.get(k) for k in ("key","finding","action"))
    expected=data.get("expected")
    if (not isinstance(key,str) or not re.fullmatch(r"[a-zA-Z0-9-]{16,64}",key) or not isinstance(finding,str)
            or len(finding)>128 or action not in ACTIONS or type(expected) is not int or expected<0):
        raise CaseError("请选择有效的检查和处置操作。",400)
    note=text_field(data.get("note"),"复核说明",2000)
    keys=originals.requested(data.get("sources",[]))
    if keys and not finding:
        raise CaseError("引用原文时请选择对应的检查。",400)
    with store.connect(True) as db:
        authorize_case_write(db,case_id,actor)
        row=db.execute("""SELECT r.content,r.hash,c.rev AS latest,c.status FROM reports r JOIN cases c ON c.id=r.case_id
                          WHERE r.case_id=? AND r.rev=?""",(case_id,rev)).fetchone()
        if not row:
            raise CaseError("未找到这个版本的付款底稿。",404)
        fingerprint=row["hash"]
        if data.get("sha256")!=fingerprint or hashlib.sha256(row["content"].encode()).hexdigest()!=fingerprint:
            raise CaseError("复核所据底稿已变化，请重新打开。",409)
        report=json.loads(row["content"])
        if not report["graph"].get("payment_request"):
            raise CaseError("这份资料没有结构化付款申请。",400)
        old=db.execute("SELECT finding,action,note,reviewer,actor,sources FROM payment_review_entries WHERE case_id=? AND rev=? AND request_key=?",
                       (case_id,rev,key)).fetchone()
        if old:
            saved=public_entry(old)
            saved_keys=[originals.key(s) for s in saved.pop("sources",[])]
            if saved!={"finding":finding,"action":action,"note":note,"reviewer":reviewer,"actor":actor} or saved_keys!=keys:
                raise CaseError("此提交编号已经用于其他处理记录。",409)
            return snapshot(db,case_id,rev,fingerprint),200
        if row["latest"]!=rev or row["status"] not in ("ready","in_review"):
            raise CaseError("该版底稿已归档或正在重算，请查看最新版本。",409)
        item=next((f for f in report["findings"] if f["id"]==finding),None)
        if (finding and not item) or (action!="note" and (not item or not reviewable(item))):
            raise CaseError("所选检查和操作不属于这版付款底稿。",400)
        if action!="note":
            last=db.execute("""SELECT seq,action FROM payment_review_entries
                WHERE case_id=? AND rev=? AND finding=? AND report_hash=? AND action!='note' ORDER BY seq DESC LIMIT 1""",
                (case_id,rev,finding,fingerprint)).fetchone()
            if expected!=(last["seq"] if last else 0) or (action=="reopen")!=bool(last and last["action"]=="review"):
                raise CaseError("这项检查的复核状态已更新，请刷新查看处理记录。",409)
        sources=[]
        if keys:
            sources=originals.selected(originals.Originals(report).choices(item),keys)
            originals.verify_files(db,store.files/case_id,case_id,report["graph"],sources)
        db.execute("""INSERT INTO payment_review_entries(case_id,rev,report_hash,request_key,finding,action,note,reviewer,actor,created,sources)
                      VALUES(?,?,?,?,?,?,?,?,?,?,?)""",(case_id,rev,fingerprint,key,finding,action,note,reviewer,actor,stamp(),
                                                       encode(sources) if sources else None))
        return snapshot(db,case_id,rev,fingerprint),201


def archive(db, case_id, rev, fingerprint):
    rows=db.execute("SELECT "+PUBLIC+",report_hash FROM payment_review_entries WHERE case_id=? AND rev=? ORDER BY seq",(case_id,rev)).fetchall()
    if any(r["report_hash"]!=fingerprint for r in rows):
        raise CaseError("处理记录与归档底稿的摘要不一致。",409)
    entries=[public_entry(r) for r in rows]
    for entry in entries:
        del entry["report_hash"]
    return {"case_id":case_id,"rev":rev,"sha256":fingerprint,"entries":entries}


def verify_archive(log, report, rev, fingerprint, *, approved=False, read_text=None):
    if (log["case_id"],log["rev"],log["sha256"])!=(report["case_id"],rev,fingerprint) or not isinstance(log["entries"],list):
        raise ValueError("处理记录不属于本版付款底稿。")
    items={f["id"]:f for f in report["findings"]}
    reviewed=set()
    index=None
    options={}
    cited={}
    previous=0
    for entry in log["entries"]:
        finding,action=entry["finding"],entry["action"]
        if (type(entry["seq"]) is not int or entry["seq"]<=previous or action not in ACTIONS or finding and finding not in items
                or not all(isinstance(entry[k],str) and entry[k].strip() for k in ("reviewer","note"))
                or datetime.fromisoformat(entry["created"]).tzinfo is None):
            raise ValueError("处理记录中的检查、人员或时间无效。")
        if "sources" in entry:
            sources=entry["sources"]
            if (not finding or not isinstance(sources,list) or not sources or any(not isinstance(s,dict)
                    or type(s.get("page")) is not int or "line" in s and type(s["line"]) is not int for s in sources)):
                raise ValueError("原文引证缺少对应的处理检查。")
            try:
                if index is None:
                    index=originals.Originals(report)
                if finding not in options:
                    options[finding]=index.choices(items[finding])
                points=[{k:s[k] for k in ("ref","expense") if k in s} for s in sources]
                if sources!=originals.selected(options[finding],originals.requested(points)):
                    raise ValueError("处理记录中的引文、位置或摘要与本版检查所引的原件不一致。")
            except (CaseError,KeyError,TypeError) as exc:
                raise ValueError("处理记录的原文不属于该版检查。") from exc
            for s in sources:
                cited[originals.key(s)]=s
        if action!="note":
            if not finding or not reviewable(items[finding]) or (action=="reopen")!=(finding in reviewed):
                raise ValueError("检查的复核记录顺序不一致。")
            if action=="review":
                reviewed.add(finding)
            else:
                reviewed.remove(finding)
        previous=entry["seq"]
    if approved:
        pending=[f for f in items.values() if f["status"]!="ok" and f["id"] not in reviewed]
        if pending:
            raise ValueError(f"整笔付款还有 {len(pending)} 项待人工复核。请先处理 {pending[0]['id']}「{pending[0]['title']}」等检查，或退回补件、转交复核。")
    if read_text:
        try:
            originals.verify_text(cited.values(),read_text)
        except CaseError as exc:
            raise ValueError(str(exc)) from exc
    return list(cited.values())
