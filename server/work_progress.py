"""Read the persisted page checkpoints without returning extraction text or model traces."""


PAGE_STATE = """CASE WHEN extraction IS NULL THEN 'prepared'
                WHEN NOT json_valid(extraction) THEN 'invalid'
                WHEN json_type(extraction,'$.output.facts') IS NOT 'array' THEN 'invalid'
                WHEN json_type(extraction,'$.check.output.checks')='array' THEN 'checked'
                ELSE 'read' END"""


def install(db):
    if "run_snapshot" not in {row["name"] for row in db.execute("PRAGMA table_info(events)")}:
        db.execute("ALTER TABLE events ADD COLUMN run_snapshot TEXT")
    db.execute(f"CREATE INDEX IF NOT EXISTS page_checkpoint_states ON pages(case_id,doc,number,({PAGE_STATE}))")
    db.execute("""CREATE TABLE IF NOT EXISTS expert_checkpoints(
        case_id TEXT PRIMARY KEY REFERENCES cases(id), base_rev INTEGER NOT NULL,
        request_hash TEXT NOT NULL, saved_at TEXT NOT NULL, sha256 TEXT NOT NULL, content TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS case_activity(
        case_id TEXT PRIMARY KEY, doc TEXT NOT NULL, page INTEGER CHECK(page IS NULL OR page>0),
        operation TEXT NOT NULL CHECK(operation IN ('prepare','read','check','integrity')),
        FOREIGN KEY(case_id,doc) REFERENCES docs(case_id,id))""")


def payment_event(db, case_id, when, stage, message):
    """Capture the target edition and worker position in the same commit as the event."""
    db.execute("""INSERT INTO events(case_id,time,stage,message,run_snapshot)
        SELECT c.id,?,?,?, CASE WHEN c.payment_request IS NOT NULL THEN json_object(
            'target',c.rev + CASE WHEN ?='ready' THEN 0 ELSE 1 END,
            'stage',c.stage,'percent',c.progress,'doc',a.doc,'page',a.page,'operation',a.operation,
            'document_sha256',d.sha256,'page_sha256',p.sha256) END
        FROM cases c LEFT JOIN case_activity a ON a.case_id=c.id AND c.status IN ('running','failed')
        LEFT JOIN docs d ON d.case_id=c.id AND d.id=a.doc
        LEFT JOIN pages p ON p.case_id=c.id AND p.doc=a.doc AND p.number=a.page
        WHERE c.id=?""", (when,stage,message,stage,case_id))


def set_activity(db, case_id, activity):
    if activity is None:
        db.execute("DELETE FROM case_activity WHERE case_id=?", (case_id,))
    else:
        db.execute("INSERT OR REPLACE INTO case_activity(case_id,doc,page,operation) VALUES(?,?,?,?)", (case_id, *activity))


def checkpoints(db, case, documents):
    pages = {doc["id"]: [] for doc in documents}
    counts = {"prepared": 0, "read": 0, "checked": 0}
    rows = db.execute(f"""SELECT doc,number,{PAGE_STATE} AS state FROM pages INDEXED BY page_checkpoint_states
                          WHERE case_id=? ORDER BY doc,number""", (case["id"],))
    for row in rows:
        state = row["state"]
        pages[row["doc"]].append({"page": row["number"], "state": state})
        counts["prepared"] += 1
        counts["read"] += state in {"read", "checked"}
        counts["checked"] += state == "checked"
    active = None
    if case["status"] in {"running", "failed"}:
        row = db.execute("SELECT doc,page,operation FROM case_activity WHERE case_id=?", (case["id"],)).fetchone()
        if row:
            active = dict(row)
    result = {"counts": counts, "documents": pages, "activity": active}
    if case["status"] in {"running","failed","queued"}:
        row = db.execute("SELECT saved_at FROM expert_checkpoints WHERE case_id=? AND base_rev=?",(case["id"],case["rev"])).fetchone()
        if row:
            result["expert"] = {"target_rev":case["rev"]+1,"saved_at":row["saved_at"]}
    return result
