"""Human dispositions of findings in a single issued payment workpaper."""

import hashlib
import json
import re
from datetime import datetime

from config import CaseError
from original_files import text_field
from payment_expenses import DIRECT as EXPENSE_RULES
import payment_mail_files as mail_files
import payment_review_sources as originals
import payment_receipt_marks as marks

ACTIONS = ("review", "reopen", "note")
PUBLIC = "seq, finding, action, note, reviewer, actor, created, sources, rule_snapshot, visual_receipt"
PAGE_SIZE = 40
RULE = re.compile(r"(?:manual-[a-f0-9]{32}|[A-Z][0-9]{2})")


def install(db):
    db.execute("""CREATE TABLE IF NOT EXISTS expense_return_targets (
        case_id TEXT NOT NULL, rev INTEGER NOT NULL, target TEXT NOT NULL, signature TEXT NOT NULL,
        PRIMARY KEY(case_id,rev), FOREIGN KEY(case_id,rev) REFERENCES signoffs(case_id,rev))""")
    db.execute("""CREATE TABLE IF NOT EXISTS payment_review_entries (
        seq INTEGER PRIMARY KEY, case_id TEXT NOT NULL, rev INTEGER NOT NULL, report_hash TEXT NOT NULL,
        request_key TEXT NOT NULL, finding TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('review','reopen','note')),
        note TEXT NOT NULL, reviewer TEXT NOT NULL, actor TEXT, created TEXT NOT NULL, sources TEXT, rule_snapshot TEXT,
        UNIQUE(case_id,rev,request_key), FOREIGN KEY(case_id,rev) REFERENCES reports(case_id,rev))""")
    db.execute("CREATE INDEX IF NOT EXISTS payment_review_finding ON payment_review_entries(case_id,rev,finding,seq)")
    columns={r[1] for r in db.execute("PRAGMA table_info(payment_review_entries)")}
    for column in ("sources","rule_snapshot","visual_receipt"):
        if column not in columns:
            db.execute("ALTER TABLE payment_review_entries ADD COLUMN "+column+" TEXT")


def rule_reference(value):
    if value is None:
        return None
    if (not isinstance(value,dict) or set(value)!={"id","revision"}
            or not isinstance(value["id"],str) or not RULE.fullmatch(value["id"])
            or type(value["revision"]) is not int or not 1<=value["revision"]<2**53):
        raise CaseError("请选择本企业的一版规则。",400)
    return value


def rule_hash(fields):
    raw=json.dumps(fields,ensure_ascii=False,sort_keys=True,separators=(",",":"),allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def verified_rule(value,workspace=None):
    if not isinstance(value,dict) or set(value)!={"id","revision","name","basis","workspace","sha256"}:
        raise ValueError("企业规则的归档字段不完整。")
    key={k:value[k] for k in ("id","revision")}
    try:
        rule_reference(key)
    except CaseError as exc:
        raise ValueError("企业规则的编号或版本无效。") from exc
    for k,limit in (("name",100),("basis",5000),("workspace",128)):
        if not isinstance(value[k],str) or not value[k].strip() or len(value[k])>limit:
            raise ValueError("企业规则的名称、原文或归属无效。")
    if (workspace is not None and value["workspace"]!=workspace
            or rule_hash({k:v for k,v in value.items() if k!="sha256"})!=value["sha256"]):
        raise ValueError("复核所据企业规则的归属或摘要不符。")
    return value


def public_entry(row,workspace):
    entry = dict(row)
    raw_visual=entry.pop("visual_receipt",None)
    if raw_visual is not None:
        try:
            visual=json.loads(raw_visual)
            if (not isinstance(visual,dict) or visual.get("format")!=marks.FORMAT
                    or visual.get("finding")!=entry["finding"] or not isinstance(visual.get("name"),str)
                    or not re.fullmatch("[a-f0-9]{64}",visual.get("region_rgb_sha256",""))):
                raise ValueError
            marks.point(marks.recorded_point(visual))
            entry["visual"]=visual
        except (KeyError,ValueError,TypeError,CaseError) as exc:
            raise CaseError("验收选区记录已损坏。",409) from exc
    raw_rule=entry.pop("rule_snapshot")
    if raw_rule is not None:
        try:
            entry["rule"]=verified_rule(json.loads(raw_rule),workspace)
        except (ValueError,TypeError) as exc:
            raise CaseError("复核所据企业规则的记录已损坏。",409) from exc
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


def public_entries(db,case_id,rows):
    workspace=None
    if any(r["rule_snapshot"] is not None for r in rows):
        workspace=db.execute("SELECT workspace FROM cases WHERE id=?",(case_id,)).fetchone()["workspace"]
    return [public_entry(row,workspace) for row in rows]


def saved_mark(db,folder,bundle,finding,expense,seq,workspace):
    report=bundle["report"]
    row=db.execute("SELECT "+PUBLIC+" FROM payment_review_entries WHERE case_id=? AND rev=? AND report_hash=? AND finding=? AND seq=? AND visual_receipt IS NOT NULL",
                   (report["case_id"],bundle["rev"],bundle["sha256"],finding["id"],seq)).fetchone()
    if not row:
        raise CaseError("找不到本费用的验收选区。",404)
    entry=public_entry(row,workspace)
    mark=entry["visual"]
    if mark.get("expense")!=expense or not marks.INPUT.issubset(mark):
        raise CaseError("验收标记与所选费用不符。",404)
    actual=marks.from_files(db,folder,report,finding,marks.recorded_point(mark))
    if actual!=mark:
        raise CaseError("留存的验收标记与原页不符。",409)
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
            "counts":dict(counts),"entries":public_entries(db,case_id,rows[:PAGE_SIZE]), "older":len(rows)>PAGE_SIZE}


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
    visual=marks.point(data["visual"]) if "visual" in data else None
    if visual and (not finding or action!="note"):
        raise CaseError("请为所选费用的验收影像保存一条人工备注。",400)
    rule=rule_reference(data.get("rule"))
    if keys and not finding:
        raise CaseError("引用原文时请选择对应的检查。",400)
    with store.connect(True) as db:
        workspace=authorize_case_write(db,case_id,actor)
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
        old=db.execute("SELECT seq,finding,action,note,reviewer,actor,sources,rule_snapshot,visual_receipt FROM payment_review_entries WHERE case_id=? AND rev=? AND request_key=?",
                       (case_id,rev,key)).fetchone()
        if old:
            saved=public_entry(old,workspace)
            seq=saved.pop("seq")
            old_mark=saved.pop("visual",None)
            if (marks.recorded_point(old_mark) if old_mark else None)!=visual:
                raise CaseError("此提交编号已经用于另一个验收选区。",409)
            saved_keys=[originals.key(s) for s in saved.pop("sources",[])]
            receipt=saved.pop("rule",None)
            saved_rule={k:receipt[k] for k in ("id","revision")} if receipt else None
            if saved!={"finding":finding,"action":action,"note":note,"reviewer":reviewer,"actor":actor} or saved_keys!=keys or saved_rule!=rule:
                raise CaseError("此提交编号已经用于其他处理记录。",409)
            return {**snapshot(db,case_id,rev,fingerprint),**({"receipt_entry":seq} if visual else {})},200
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
            index=originals.Originals(report,read_mail=lambda sha:mail_files.read_saved(store.files/case_id,sha))
            sources=index.selected(item,keys,index.choices(item))
            originals.verify_files(db,store.files/case_id,case_id,report["graph"],sources)
        rule_snapshot=None
        if rule:
            if not rule["id"].startswith("manual-") and (not item or item["rule"]!=rule["id"]):
                raise CaseError("所选企业版检查说明与当前检查项目不一致。",400)
            saved=db.execute("SELECT workspace,id,revision,name,basis FROM workspace_rules WHERE workspace=? AND id=? AND revision=?",
                             (workspace,rule["id"],rule["revision"])).fetchone()
            if not saved:
                raise CaseError("所选企业规则已变更，请重新选择并核对规则原文。",409)
            fields=dict(saved)
            rule_snapshot=encode({**fields,"sha256":rule_hash(fields)})
        mark=marks.from_files(db,store.files/case_id,report,item,visual) if visual else None
        saved=db.execute("""INSERT INTO payment_review_entries(case_id,rev,report_hash,request_key,finding,action,note,reviewer,actor,created,sources,rule_snapshot,visual_receipt)
                      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",(case_id,rev,fingerprint,key,finding,action,note,reviewer,actor,stamp(),
                                                         encode(sources) if sources else None,rule_snapshot,encode(mark) if mark else None))
        return {**snapshot(db,case_id,rev,fingerprint),**({"receipt_entry":saved.lastrowid} if mark else {})},201


def archive(db, case_id, rev, fingerprint):
    rows=db.execute("SELECT "+PUBLIC+",report_hash FROM payment_review_entries WHERE case_id=? AND rev=? ORDER BY seq",(case_id,rev)).fetchall()
    if any(r["report_hash"]!=fingerprint for r in rows):
        raise CaseError("处理记录与归档底稿的摘要不一致。",409)
    entries=public_entries(db,case_id,rows)
    for entry in entries:
        del entry["report_hash"]
    log={"case_id":case_id,"rev":rev,"sha256":fingerprint,"entries":entries}
    target=db.execute("SELECT target FROM expense_return_targets WHERE case_id=? AND rev=?",(case_id,rev)).fetchone()
    if target:
        log["return_target_sha256"]=hashlib.sha256(target["target"].encode()).hexdigest()
    return log


def verify_archive(log, report, rev, fingerprint, *, approved=False, read_text=None, read_image=None, read_mail=None, workspace=None):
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
        if "rule" in entry:
            rule=verified_rule(entry["rule"],workspace)
            if not rule["id"].startswith("manual-") and (not finding or items[finding]["rule"]!=rule["id"]):
                raise ValueError("企业版检查说明与所引的付款检查不符。")
        if "visual" in entry:
            if not read_image or action!="note" or finding not in items:
                raise ValueError("验收选区缺少所据页图或对应的人工备注。")
            try:
                marks.verify(report,items[finding],entry["visual"],read_image)
            except (CaseError,OSError) as exc:
                raise ValueError("验收选区与所据原页不符。"+str(exc)) from exc
            cited["visual",entry["seq"]]=entry["visual"]
        if "sources" in entry:
            sources=entry["sources"]
            if (not finding or not isinstance(sources,list) or not sources or any(not isinstance(s,dict)
                    or (s.get("kind")!="mail_line" and type(s.get("page")) is not int) or ("line" in s and type(s["line"]) is not int) for s in sources)):
                raise ValueError("原文引证缺少对应的处理检查。")
            try:
                if index is None:
                    index=originals.Originals(report,read_mail=read_mail)
                if finding not in options:
                    options[finding]=index.choices(items[finding])
                points=[{k:s[k] for k in ("ref","expense") if k in s} for s in sources]
                if sources!=index.selected(items[finding],originals.requested(points),options[finding]):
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
