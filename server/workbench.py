"""Compact workspace ledger and a searchable projection of the latest revision of each case."""

import json
import sqlite3
import unicodedata
from datetime import date

from config import CaseError, PROFILES


WORKFLOW_STATES = ("processing", "pending_review", "returned", "approved")
CASE_WORKFLOW = """CASE
    WHEN c.status IN ('queued','running','failed') THEN 'processing'
    WHEN c.status='closed' AND s.decision='return' THEN 'returned'
    WHEN c.status='closed' AND s.decision='approve' THEN 'approved'
    ELSE 'pending_review' END"""


def searchable(value):
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


def prepare_index(db):
    db.execute("""CREATE TABLE IF NOT EXISTS archived_demo_cases(case_id TEXT PRIMARY KEY REFERENCES cases(id))""")
    db.execute("""CREATE TABLE IF NOT EXISTS case_stats(case_id TEXT PRIMARY KEY REFERENCES cases(id),
                  verdict TEXT NOT NULL, issues INTEGER NOT NULL, risks INTEGER NOT NULL, missing INTEGER NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS evidence_index(
                  rowid INTEGER PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), rev INTEGER NOT NULL,
                  fact TEXT NOT NULL, doc TEXT NOT NULL, page INTEGER NOT NULL, name TEXT NOT NULL, field TEXT NOT NULL,
                  label TEXT NOT NULL, value TEXT NOT NULL, quote TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL,
                  UNIQUE(case_id,fact))""")
    had_fts = db.execute("SELECT 1 FROM sqlite_master WHERE name='evidence_terms'").fetchone()
    try:
        db.execute("""CREATE VIRTUAL TABLE IF NOT EXISTS evidence_terms USING fts5(body,
                      content='evidence_index', content_rowid='rowid', tokenize='trigram')""")
    except sqlite3.OperationalError as error:
        if not any(reason in str(error).lower() for reason in ("no such module", "no such tokenizer")):
            raise
        enabled = False
    else:
        enabled = True
        if not had_fts:
            db.execute("INSERT INTO evidence_terms(evidence_terms) VALUES('rebuild')")
        db.execute("""CREATE TRIGGER IF NOT EXISTS evidence_insert AFTER INSERT ON evidence_index BEGIN
                      INSERT INTO evidence_terms(rowid,body) VALUES(new.rowid,new.body); END""")
        db.execute("""CREATE TRIGGER IF NOT EXISTS evidence_delete AFTER DELETE ON evidence_index BEGIN
                      INSERT INTO evidence_terms(evidence_terms,rowid,body) VALUES('delete',old.rowid,old.body); END""")
    if db.execute("PRAGMA user_version").fetchone()[0] < 2:
        rows = db.execute("""SELECT c.id,c.rev,r.content FROM cases c JOIN reports r ON r.case_id=c.id AND r.rev=c.rev""")
        for row in rows:
            project(db, row["id"], row["rev"], json.loads(row["content"]))
        db.execute("PRAGMA user_version=2")
    return enabled


def project(db, case_id, rev, report):
    result = report["result"]
    counts = result["counts"]
    db.execute("INSERT OR REPLACE INTO case_stats VALUES(?,?,?,?,?)",
               (case_id, result["verdict"], counts["issue"], counts["risk"], counts["missing"]))
    db.execute("DELETE FROM evidence_index WHERE case_id=?", (case_id,))
    rows = []
    for fact in report["graph"]["facts"]:
        body = "\n".join(searchable(fact[k]) for k in ("name","label","value","quote"))
        rows.append((case_id, rev, fact["id"], fact["doc"], fact["page"], fact["name"], fact["field"], fact["label"],
                     fact["value"], fact["quote"], fact["status"], body))
    db.executemany("""INSERT INTO evidence_index(case_id,rev,fact,doc,page,name,field,label,value,quote,status,body)
                      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", rows)


def page_number(params):
    try:
        number = int(params.get("page", "1"))
    except (ValueError, TypeError):
        number = 0
    if not 1 <= number <= 10_000_000:
        raise CaseError("页码无效。", 400)
    return number


def page_info(total, requested, size):
    pages = max(1, (total + size - 1) // size)
    current = min(requested, pages)
    return {"page": current, "pages": pages, "total": total, "page_size": size}


def inbox(store, workspace, owner, params):
    group = params.get("status", "all")
    query = params.get("q", "").strip()
    title = params.get("title", "").strip()
    profile = params.get("profile", "")
    order = params.get("sort", "updated")
    direction = params.get("dir", "desc" if order in ("updated","created") else "asc")
    time_field = params.get("time", "created" if order=="created" else "updated")
    start, end = params.get("from",""), params.get("to","")
    view = params.get("view","list")
    verdict = params.get("verdict","")
    subject = params.get("object","all")
    lanes = {"reject":"c.verdict='reject'", "review":"c.verdict='review'", "pass":"c.verdict='pass'",
             "pending":"c.verdict IS NULL"}
    groups = {"all":"1", "active":"c.status IN ('queued','running')", "ready":"c.status='ready'",
              "attention":"c.status='ready' AND c.verdict IN ('reject','review')",
              "in_review":"c.status='in_review'", "closed":"c.status='closed'", "failed":"c.status='failed'"}
    groups.update({key: f"c.workflow_status='{key}'" for key in WORKFLOW_STATES})
    orders = {"updated":"c.updated", "created":"c.created", "title":"c.title COLLATE NOCASE",
              "status":"CASE c.workflow_status WHEN 'processing' THEN 1 WHEN 'pending_review' THEN 2 WHEN 'returned' THEN 3 ELSE 4 END",
              "verdict":"CASE c.verdict WHEN 'reject' THEN 1 WHEN 'review' THEN 2 WHEN 'pass' THEN 3 ELSE 4 END"}
    if (subject not in ("all","payment","legacy","finance") or group not in groups or (profile and profile not in PROFILES)
            or max(len(query),len(title)) > 100 or order not in orders or direction not in ("asc","desc")
            or time_field not in ("updated","created") or view not in ("list","board") or verdict and verdict not in lanes):
        raise CaseError("台账筛选条件无效。", 400)
    try:
        if any(date.fromisoformat(value).isoformat()!=value for value in (start,end) if value) or start and end and start>end:
            raise ValueError()
    except ValueError:
        raise CaseError("请选择有效的起止日期。", 400)
    conditions, args = ["c.workspace=?"], [workspace]
    if not query and not title and subject!="legacy":
        conditions.append("NOT EXISTS (SELECT 1 FROM archived_demo_cases a WHERE a.case_id=c.id)")
    if subject in ("legacy","payment"):
        conditions.append("c.payment_request IS NOT NULL" if subject=="payment" else "c.payment_request IS NULL")
    if owner:
        conditions.append("c.submitter=?")
        args.append(owner)
    if profile:
        conditions.append("(c.profile=? OR json_extract(c.payment_request,'$.scope')=?)")
        args.append(profile)
        args.append(profile)
    if query:
        conditions.append("instr(lower(c.title||' '||coalesce(c.submitter_name,'')||' '||c.id),lower(?))>0")
        args.append(query)
    if title:
        conditions.append("instr(lower(c.title),lower(?))>0")
        args.append(title)
    for value,operator in ((start,">="),(end,"<=")):
        if value:
            conditions.append(f"date(c.{time_field},'+8 hours'){operator}?")
            args.append(value)
    if verdict:
        conditions.append(lanes[verdict])
    tasks = f"""SELECT c.id,c.title,c.profile,c.created,c.updated,c.status,c.stage,c.progress,c.message,c.rev,
                       c.workspace,c.submitter,c.submitter_name,c.payment_request,t.verdict,t.issues,t.risks,t.missing,
                       s.decision,{CASE_WORKFLOW} AS workflow_status,'case' AS task_kind,NULL AS claim_total,
                       p.id AS supplement_parent,CASE WHEN p.id IS NOT NULL THEN f.parent_rev END AS parent_rev,
                       CASE WHEN p.id IS NOT NULL THEN f.parent_hash END AS parent_basis,
                       CASE WHEN p.id IS NOT NULL THEN f.signoff_hash END AS parent_signoff
                FROM cases c LEFT JOIN case_stats t ON t.case_id=c.id
                LEFT JOIN signoffs s ON s.case_id=c.id AND s.rev=c.rev
                LEFT JOIN case_supplements f ON f.child=c.id LEFT JOIN cases p ON p.id=f.parent AND p.workspace=c.workspace"""
    if owner:
        tasks += " AND p.submitter=c.submitter"
    if subject=="finance":
        tasks += " WHERE c.payment_request IS NOT NULL"
        if view=="list" and owner is None:
            tasks += """ UNION ALL SELECT r.id,v.title,'reimbursement',r.created,r.updated,
                        CASE r.stage WHEN 'submitted' THEN 'ready' ELSE 'closed' END,r.stage,NULL,NULL,r.version,
                        r.workspace,r.owner,r.applicant,NULL,NULL,NULL,NULL,NULL,
                        CASE r.stage WHEN 'returned' THEN 'return' WHEN 'submitted' THEN NULL ELSE 'approve' END,
                        CASE r.stage WHEN 'submitted' THEN 'pending_review' WHEN 'returned' THEN 'returned' ELSE 'approved' END,
                        'reimbursement',v.total,NULL,NULL,NULL,NULL FROM reimbursements r JOIN reimbursement_versions v
                        ON v.claim=r.id AND v.version=r.version"""
    source = " FROM ("+tasks+") c WHERE " + " AND ".join(conditions)
    file_count = "(SELECT count(*) FROM docs WHERE case_id=c.id)"
    if subject=="finance" and view=="list" and owner is None:
        file_count = """CASE WHEN c.task_kind='reimbursement' THEN
                   (SELECT count(*) FROM reimbursement_files f JOIN reimbursement_versions v ON f.batch=v.batch WHERE v.claim=c.id)
                   ELSE """ + file_count + " END"
    fields = f"""SELECT c.id,c.title,c.profile,c.created,c.updated,c.status,c.stage,c.progress,
                c.message,c.rev,c.submitter_name,c.verdict,c.issues,c.risks,c.missing,c.decision,c.workflow_status,c.task_kind,c.claim_total,
                json_extract(c.payment_request,'$.payer') AS payer,json_extract(c.payment_request,'$.total') AS payment_total,
                json_array_length(c.payment_request,'$.recipients') AS recipient_count,{file_count} AS files,
                c.supplement_parent,c.parent_rev,c.parent_basis,c.parent_signoff"""
    if owner:
        fields += """,EXISTS(SELECT 1 FROM case_supplements f JOIN cases child ON child.id=f.child
                            WHERE f.parent=c.id AND f.parent_rev=c.rev AND child.workspace=c.workspace
                            AND child.submitter=c.submitter) AS has_supplement"""
    scoped = source + " AND ("+groups[group]+")"
    pending_last = "(c.verdict IS NULL), " if order=="verdict" else ""
    ordered = f" ORDER BY {pending_last}{orders[order]} {direction},c.id LIMIT ? OFFSET ?"
    with store.connect() as db:
        db.execute("BEGIN")
        measures = ",".join(f"count(*) FILTER (WHERE {expr}) AS [{key}]" for key, expr in groups.items())
        counts = dict(db.execute("SELECT "+measures+source,args).fetchone())
        if view=="board":
            buckets = dict(db.execute("SELECT coalesce(c.verdict,'pending'),count(*)"+scoped+" GROUP BY c.verdict",args))
            board = {}
            for key,condition in lanes.items():
                total = buckets.get(key,0)
                cards = db.execute(fields+scoped+" AND "+condition+ordered,[*args,3,0]) if total else ()
                board[key] = {"total":total,"cases":[dict(row) for row in cards]}
            return {"counts":counts,"total":counts[group],"lanes":board}
        page = page_info(counts[group], page_number(params), 12)
        rows = db.execute(fields+scoped+ordered,[*args,page["page_size"],(page["page"]-1)*page["page_size"]])
        return {"cases": [dict(row) for row in rows], "counts": counts, **page}


def search_evidence(store, workspace, params):
    query = params.get("q","").strip()
    status = params.get("status","verified")
    requested = page_number(params)
    if len(query) > 120 or len(query.split()) > 8 or status not in ("verified","pending","all"):
        raise CaseError("请输入 120 字以内、最多八段的检索词，并选择证据状态。", 400)
    tokens = list(dict.fromkeys(searchable(word) for word in query.split() if searchable(word)))
    if not tokens:
        return {"hits": [], **page_info(0, requested, 15)}
    source = " FROM evidence_index e JOIN cases c ON c.id=e.case_id AND c.rev=e.rev"
    conditions, args = ["c.workspace=?"], [workspace]
    if status != "all":
        operator = "IN" if status == "verified" else "NOT IN"
        conditions.append(f"e.status {operator} ('anchored','confirmed')")
    indexed = [token for token in tokens if len(token) >= 3]
    if store.fts_enabled and indexed:
        source += " JOIN evidence_terms ON evidence_terms.rowid=e.rowid"
        conditions.append("evidence_terms MATCH ?")
        args.append(" AND ".join('"'+token.replace('"','""')+'"' for token in indexed))
    for token in tokens:
        conditions.append("instr(e.body,?)>0")
        args.append(token)
    source += " WHERE "+" AND ".join(conditions)
    with store.connect() as db:
        db.execute("BEGIN")
        total = db.execute("SELECT count(*)"+source,args).fetchone()[0]
        page = page_info(total,requested,15)
        rows = db.execute("""SELECT c.title,e.case_id,e.rev,e.fact,e.doc,e.page,e.name,e.field,e.label,e.value,e.quote,e.status"""
                          +source+" ORDER BY c.updated DESC,c.id,e.doc,e.page,e.rowid LIMIT ? OFFSET ?",
                          [*args,page["page_size"],(page["page"]-1)*page["page_size"]])
        return {"hits": [dict(row) for row in rows], **page}
