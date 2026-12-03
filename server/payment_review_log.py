"""Human dispositions of findings in a single issued payment workpaper."""

import hashlib
import json
import re
from datetime import datetime

from config import CaseError
from original_files import text_field
from payment_expenses import DIRECT as EXPENSE_RULES

ACTIONS = ("review", "reopen", "note")
PUBLIC = "seq, finding, action, note, reviewer, actor, created"
PAGE_SIZE = 40


def install(db):
    db.execute("""CREATE TABLE IF NOT EXISTS payment_review_entries (
        seq INTEGER PRIMARY KEY, case_id TEXT NOT NULL, rev INTEGER NOT NULL, report_hash TEXT NOT NULL,
        request_key TEXT NOT NULL, finding TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('review','reopen','note')),
        note TEXT NOT NULL, reviewer TEXT NOT NULL, actor TEXT, created TEXT NOT NULL,
        UNIQUE(case_id,rev,request_key), FOREIGN KEY(case_id,rev) REFERENCES reports(case_id,rev))""")
    db.execute("CREATE INDEX IF NOT EXISTS payment_review_finding ON payment_review_entries(case_id,rev,finding,seq)")


def snapshot(db, case_id, rev, fingerprint, before=None):
    scope = (case_id, rev, fingerprint)
    states = db.execute("""SELECT e.finding,e.action,e.seq,e.reviewer,e.created FROM payment_review_entries e
        JOIN (SELECT max(seq) AS seq FROM payment_review_entries
              WHERE case_id=? AND rev=? AND report_hash=? AND action!='note' GROUP BY finding) latest USING(seq)""", scope)
    rows = db.execute("SELECT "+PUBLIC+" FROM payment_review_entries WHERE case_id=? AND rev=? AND report_hash=? AND seq<? ORDER BY seq DESC LIMIT ?",
                      (*scope, before or 2**63-1, PAGE_SIZE+1)).fetchall()
    return {"rev":rev,"sha256":fingerprint, "states":{r["finding"]:dict(r) for r in states},
            "entries":[dict(r) for r in rows[:PAGE_SIZE]], "older":len(rows)>PAGE_SIZE}


def source(bundle):
    peer=bundle["report"].get("peer_review")
    return (peer["source_rev"],peer["source_hash"]) if peer else (bundle["rev"],bundle["sha256"])


def reviewable(finding):
    return finding["status"]!="ok" or finding.get("rule") in EXPENSE_RULES


def save(store, case_id, rev, data, reviewer, actor):
    from storage import authorize_case_write, stamp
    key, finding, action = (data.get(k) for k in ("key","finding","action"))
    expected=data.get("expected")
    if (not isinstance(key,str) or not re.fullmatch(r"[a-zA-Z0-9-]{16,64}",key) or not isinstance(finding,str)
            or len(finding)>128 or action not in ACTIONS or type(expected) is not int or expected<0):
        raise CaseError("请选择有效的检查和处置操作。",400)
    note=text_field(data.get("note"),"复核说明",2000)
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
        old=db.execute("SELECT finding,action,note,reviewer,actor FROM payment_review_entries WHERE case_id=? AND rev=? AND request_key=?",
                       (case_id,rev,key)).fetchone()
        if old:
            if tuple(old)!=(finding,action,note,reviewer,actor):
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
        db.execute("""INSERT INTO payment_review_entries(case_id,rev,report_hash,request_key,finding,action,note,reviewer,actor,created)
                      VALUES(?,?,?,?,?,?,?,?,?,?)""",(case_id,rev,fingerprint,key,finding,action,note,reviewer,actor,stamp()))
        return snapshot(db,case_id,rev,fingerprint),201


def archive(db, case_id, rev, fingerprint):
    rows=db.execute("SELECT "+PUBLIC+",report_hash FROM payment_review_entries WHERE case_id=? AND rev=? ORDER BY seq",(case_id,rev)).fetchall()
    if any(r["report_hash"]!=fingerprint for r in rows):
        raise CaseError("处理记录与归档底稿的摘要不一致。",409)
    return {"case_id":case_id,"rev":rev,"sha256":fingerprint,"entries":[{k:r[k] for k in r.keys() if k!="report_hash"} for r in rows]}


def verify_archive(log, report, rev, fingerprint, *, approved=False):
    if (log["case_id"],log["rev"],log["sha256"])!=(report["case_id"],rev,fingerprint) or not isinstance(log["entries"],list):
        raise ValueError("处理记录不属于本版付款底稿。")
    items={f["id"]:f for f in report["findings"]}
    reviewed=set()
    previous=0
    for entry in log["entries"]:
        finding,action=entry["finding"],entry["action"]
        if (type(entry["seq"]) is not int or entry["seq"]<=previous or action not in ACTIONS or finding and finding not in items
                or not all(isinstance(entry[k],str) and entry[k].strip() for k in ("reviewer","note"))
                or datetime.fromisoformat(entry["created"]).tzinfo is None):
            raise ValueError("处理记录中的检查、人员或时间无效。")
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
