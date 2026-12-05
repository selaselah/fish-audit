import hashlib
import json
import os
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timezone

from backup import MARKER
from capacity import admit, install as install_capacity, settings
from conclusions import verify_result
from config import BANK, PERFORMANCE, CaseError, PROFILE
from field_receipts import field_actions, validate_field_actions
from field_sources import FieldSources, PaymentSourceError, SourceFileError, check_cited_files, check_text_hashes, source_row
from graph import compact, invoice_number_edges
from installments import LIMIT as INSTALLMENT_LIMIT, calculate as calculate_installments
from invoice_approval import receipt as invoice_approval_receipt, validate as validate_invoice_approval
from invoice_comparison import FORMAT as INVOICE_LOOKUP, actionables, archived_identity, lookup_numbers, screen
from invoice_identity import InvoiceIdentities
from invoice_history import (INDEX_FIELDS, InvoiceHistoryChanged, check_legacy_masks, differences as invoice_differences,
                             indexed_invoices, install_index_guard, pending_signed_indexes)
from invoice_proof import source_record as invoice_source_record
from payment_checks import comparison_refs, verify_findings as verify_payment_findings
from payment_history import LIMIT as PAYMENT_HISTORY_LIMIT, canonical, cited_facts, comparable_record, payment_record
import payment_index
import payment_execution
from performance import verify_findings as verify_performance
from payment_amendments import verify_order_evidence
from quality_labels import verify_report as verify_quality_numbers
from quality_references import verify_report as verify_quality_references
from acceptance_authority import verify_sources as verify_acceptance_authority
from equipment_models import verify as verify_equipment_models
from stage_payments import verify as verify_stage_payments
from receipt_packets import verify_sources as verify_receipt_packets
from delivery_batches import verify_roster_evidence, verify_sources as verify_delivery_batches
from contract_effect import verify as verify_contract_effect
from pdf_execution import verify as verify_pdf_execution
from acceptance_execution import verify as verify_acceptance_pdf
from acceptance_originals import verify as verify_acceptance_originals
from addendum_originals import verify as verify_addendum_originals
from addendum_execution import verify as verify_addendum_pdf
from mandate_execution import verify as verify_mandate_pdf
from mandate_originals import verify as verify_mandate_originals
from supplier_pages import verify as verify_supplier_pages
from acceptance_comments import verify as verify_word_reviews
from contract_comments import verify as verify_contract_reviews
from warranty_terms import verify as verify_warranty
from payment_windows import verify as verify_payment_windows
from acceptance_reservations import verify as verify_reservations
from inspection_coverage import verify as verify_inspection
from payment_acceptance import verify as verify_payment_acceptance
from prior_installment import verify as verify_prior_installment
import advance_guarantee
from payment_releases import verify as verify_payment_releases
import release_execution
import warranty_execution
import warranty_dates
import payment_quality
import retest_reference
import inspection_use
import party_readings
import receipt_parties
import signature_purposes
import measurement_spacing
import installment_counts
import board_execution
from invoice_conditions import verify as verify_invoice_conditions
from repair_completion import verify as verify_repair_completion
from contract_folios import verify as verify_contract_folios
from reinspection_wait import verify as verify_reinspection_wait
from contract_changes import verify_sources as verify_addendum_sources
from delegation import verify_sources as verify_delegation_sources
from peer_review import different_reviewers, review_record, valid_findings, verify_review
import peer_payment_returns
from payment_reference import FORMAT as PAYMENT_REFERENCE_FORMAT, SUPPORTED as REFERENCE_FORMATS
from supplements import compare_return, declared_allocations, mail_note_from_log, observations, observations_from_log, point_replies, reply_hash, return_target, verify_target
from work_progress import checkpoints, install as install_progress, payment_event, set_activity
from workbench import prepare_index, project
import payment_request as payment_instructions
import payment_mail_files as mail_files
import payment_review_log
import payment_categories
import payment_review_sources
import payment_expense_period
import payment_service_period
import payment_delivery_scope
import payment_fee_acceptance
import payment_planned_date
from evidence import has_contract_dates, verify_contract_dates


BACKGROUND_WRITER = ContextVar("fish_audit_background_writer",default=None)
TRANSIENT_WRITER_CODES = {getattr(sqlite3,k) for k in ("SQLITE_BUSY","SQLITE_BUSY_RECOVERY","SQLITE_BUSY_TIMEOUT") if hasattr(sqlite3,k)}


FULL_PAGE_EVIDENCE = (
    "quality_change", "quality_comparison", "reading_caveats", "measurement_numbers", "acceptance_authority", "acceptance_execution", "acceptance_signing_requirements", "signer_timing", "date_checks", "batch_acceptance",
    "effect_review", "warranty_check", "warranty_difference", "payment_window", "acceptance_reservations", "acceptance_comments",
    "contract_comments", "stage_payments", "invoice_receipt", "payment_change", "payment_opinion",
    "equipment_models", "inspection_coverage", "payment_acceptance", "execution_basis", "contract_folios",
    "prior_installment", "advance_guarantee", "payment_quality", "retest_reference", "inspection_use", "party_readings","approval_change","approval_change_scope","installment_count",
    receipt_parties.KEY, signature_purposes.KEY,
)


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def stored_page_layout(db, case_id, doc, page):
    saved = db.execute("SELECT layer FROM pages WHERE case_id=? AND doc=? AND number=?",
                       (case_id, doc, page)).fetchone()
    return json.loads(saved[0] or "{}") if saved else {}


def case_documents(db, case_id):
    documents = []
    for row in db.execute("SELECT id,name,ext,size,sha256,pages,mail_source FROM docs WHERE case_id=? ORDER BY id", (case_id,)):
        doc = dict(row)
        if raw := doc.pop("mail_source"):
            doc["mail_source"] = json.loads(raw)
        documents.append(doc)
    return documents


def period_inputs(db, case_id, revision):
    case = db.execute("SELECT workspace,profile,payment_request FROM cases WHERE id=?", (case_id,)).fetchone()
    docs = case_documents(db, case_id)
    pages = [dict(r) for r in db.execute("""SELECT doc,number,sha256,text,layer,extraction FROM pages
                                         WHERE case_id=? ORDER BY doc,number""", (case_id,))]
    history = {"id":case_id, "workspace":case["workspace"], "profile":case["profile"],
               "payment_request":json.loads(case["payment_request"] or "null"),
               "attestations":[source_row(r) for r in db.execute("""SELECT fact,decision,reviewer,actor,note,time,rev,source_check
                    FROM attestations WHERE case_id=? AND rev<? ORDER BY seq""",(case_id,revision))],
               "amendments":[a for a in Store.amendment_rows(db,case_id) if a["rev"] < revision]}
    history["expense_category_pins"] = payment_categories.pins(db,case_id,revision)
    return docs, pages, history


@dataclass
class ContractDateSources(FieldSources):
    inputs_hash: str = ""

    def guard(self, db):
        super().guard(db)
        inputs = period_inputs(db, self.case_id, self.revision)
        if hashlib.sha256(encode(inputs).encode()).hexdigest() != self.inputs_hash:
            raise CaseError("核对合同日期期间，付款申请、原页或人工核图记录发生变化。",409)


def source_hashes(content, signoff):
    return hashlib.sha256(content).hexdigest(), hashlib.sha256(canonical(signoff)).hexdigest()


def event(db, case_id, stage, message):
    if stage in {"queued","prepare","extract","graph","controls","expert","failed","ready"}:
        payment_event(db,case_id,stamp(),stage,message)
        return
    db.execute("INSERT INTO events(case_id,time,stage,message) VALUES(?,?,?,?)",
               (case_id, stamp(), stage, message))


def record_progress(db,case_id,stage,percent,message,activity=None):
    db.execute("UPDATE cases SET stage=?,progress=?,message=?,updated=? WHERE id=?",
               (stage,percent,message,stamp(),case_id))
    set_activity(db,case_id,activity)
    event(db,case_id,stage,message)


def authorize_write(db, workspace, actor, *, review=False):
    if workspace == "local":
        return "admin"
    member = db.execute("SELECT role FROM members WHERE workspace=? AND account=?", (workspace, actor)).fetchone()
    if not member or (review and member["role"] not in ("auditor","admin")):
        raise CaseError("当前账号无权执行此次操作。", 403)
    return member["role"]


def authorize_case_write(db, case_id, actor):
    case = db.execute("SELECT workspace FROM cases WHERE id=?", (case_id,)).fetchone()
    if not case:
        raise CaseError("未找到该审计任务。", 404)
    authorize_write(db, case["workspace"], actor, review=True)
    return case["workspace"]


class Store:
    def __init__(self, root):
        if (root/MARKER).exists():
            raise RuntimeError("资料目录仍在复制中，请使用已完成恢复的目录。")
        self.limits = settings()
        self.root = root
        self.waiting_for_write = threading.Event()
        self.files = root / "cases"
        self.files.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = root / "audit.sqlite3"
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS walkthrough_notes(
                    workspace TEXT NOT NULL, author TEXT NOT NULL, id TEXT NOT NULL, created TEXT NOT NULL,
                    note TEXT NOT NULL, context TEXT NOT NULL, PRIMARY KEY(workspace,author,id));
                CREATE TABLE IF NOT EXISTS walkthrough_replies(
                    seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL, author TEXT NOT NULL, note_id TEXT NOT NULL,
                    id TEXT NOT NULL, created TEXT NOT NULL, speaker TEXT NOT NULL CHECK(speaker IN ('agent','reviewer')),
                    status TEXT NOT NULL CHECK(status IN ('open','needs_info','done')), body TEXT NOT NULL,
                    UNIQUE(workspace,author,note_id,id),
                    FOREIGN KEY(workspace,author,note_id) REFERENCES walkthrough_notes(workspace,author,id));
                CREATE TABLE IF NOT EXISTS workspace_rules(
                    workspace TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, basis TEXT NOT NULL,
                    revision INTEGER NOT NULL, PRIMARY KEY(workspace,id));
                CREATE TABLE IF NOT EXISTS expense_category_policies(
                    workspace TEXT NOT NULL, revision INTEGER NOT NULL, content TEXT NOT NULL, PRIMARY KEY(workspace,revision));
                CREATE TABLE IF NOT EXISTS case_category_policies(
                    case_id TEXT NOT NULL REFERENCES cases(id), rev INTEGER NOT NULL, policy_rev INTEGER NOT NULL,
                    sha256 TEXT NOT NULL, PRIMARY KEY(case_id,rev));
                CREATE TABLE IF NOT EXISTS cases(
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL,
                    status TEXT NOT NULL, stage TEXT NOT NULL, progress INTEGER NOT NULL, message TEXT NOT NULL,
                    error TEXT, rev INTEGER NOT NULL DEFAULT 0, request_key TEXT UNIQUE, fingerprint TEXT NOT NULL,
                    profile TEXT NOT NULL DEFAULT 'cn-procurement-full-settlement/v1');
                CREATE TABLE IF NOT EXISTS docs(
                    case_id TEXT NOT NULL REFERENCES cases(id), id TEXT NOT NULL, name TEXT NOT NULL,
                    ext TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, pages INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(case_id,id));
                CREATE TABLE IF NOT EXISTS pages(
                    case_id TEXT NOT NULL, doc TEXT NOT NULL, number INTEGER NOT NULL, sha256 TEXT NOT NULL,
                    width INTEGER NOT NULL, height INTEGER NOT NULL, text TEXT NOT NULL, extraction TEXT, layer TEXT,
                    PRIMARY KEY(case_id,doc,number), FOREIGN KEY(case_id,doc) REFERENCES docs(case_id,id));
                CREATE TABLE IF NOT EXISTS events(
                    seq INTEGER PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), time TEXT NOT NULL,
                    stage TEXT NOT NULL, message TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS events_case ON events(case_id,seq);
                CREATE TABLE IF NOT EXISTS reports(
                    case_id TEXT NOT NULL REFERENCES cases(id), rev INTEGER NOT NULL, created TEXT NOT NULL,
                    hash TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY(case_id,rev));
                CREATE TABLE IF NOT EXISTS attestations(
                    seq INTEGER PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), rev INTEGER NOT NULL,
                    fact TEXT NOT NULL, decision TEXT NOT NULL, reviewer TEXT NOT NULL,
                    note TEXT NOT NULL, time TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS signoffs(
                    case_id TEXT NOT NULL, rev INTEGER NOT NULL, decision TEXT NOT NULL, reviewer TEXT NOT NULL,
                    note TEXT NOT NULL, time TEXT NOT NULL, PRIMARY KEY(case_id,rev),
                    FOREIGN KEY(case_id,rev) REFERENCES reports(case_id,rev));
                CREATE TABLE IF NOT EXISTS amendments(
                    seq INTEGER PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), rev INTEGER NOT NULL,
                    target TEXT NOT NULL, doc TEXT NOT NULL, page INTEGER NOT NULL, page_hash TEXT NOT NULL,
                    field TEXT NOT NULL, value TEXT NOT NULL, quote TEXT NOT NULL, region TEXT NOT NULL,
                    reviewer TEXT NOT NULL, note TEXT NOT NULL, time TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS invoice_index(
                    case_id TEXT NOT NULL REFERENCES cases(id), rev INTEGER NOT NULL, doc TEXT NOT NULL,
                    fact TEXT NOT NULL, page INTEGER NOT NULL, number_key TEXT NOT NULL, quote TEXT NOT NULL,
                    source_hash TEXT NOT NULL, page_hash TEXT NOT NULL, document_kind TEXT NOT NULL,
                    PRIMARY KEY(case_id,rev,fact));
                CREATE INDEX IF NOT EXISTS invoice_keys ON invoice_index(number_key);
                CREATE TABLE IF NOT EXISTS method_sources(sha256 TEXT PRIMARY KEY, source BLOB NOT NULL);
                CREATE TABLE IF NOT EXISTS case_supplements(
                    child TEXT PRIMARY KEY REFERENCES cases(id), parent TEXT NOT NULL, parent_rev INTEGER NOT NULL,
                    note TEXT NOT NULL, retained TEXT NOT NULL, parent_hash TEXT NOT NULL, signoff_hash TEXT NOT NULL, CHECK(child<>parent),
                    FOREIGN KEY(parent,parent_rev) REFERENCES signoffs(case_id,rev));
                CREATE INDEX IF NOT EXISTS supplements_parent ON case_supplements(parent);
                CREATE TABLE IF NOT EXISTS case_referrals(
                    case_id TEXT NOT NULL, rev INTEGER NOT NULL, report_hash TEXT NOT NULL,
                    signoff_hash TEXT NOT NULL, resolved_rev INTEGER, origin TEXT NOT NULL,
                    PRIMARY KEY(case_id,rev), CHECK(resolved_rev IS NULL OR resolved_rev=rev+1),
                    FOREIGN KEY(case_id,rev) REFERENCES signoffs(case_id,rev),
                    FOREIGN KEY(case_id,resolved_rev) REFERENCES signoffs(case_id,rev));
            """)
            db.execute("BEGIN IMMEDIATE")
            if "return_items_hash" not in {row["name"] for row in db.execute("PRAGMA table_info(case_referrals)")}:
                db.execute("ALTER TABLE case_referrals ADD COLUMN return_items_hash TEXT")
            if "layer" not in {row["name"] for row in db.execute("PRAGMA table_info(pages)")}:
                db.execute("ALTER TABLE pages ADD COLUMN layer TEXT")
            if "profile" not in {row["name"] for row in db.execute("PRAGMA table_info(cases)")}:
                db.execute("ALTER TABLE cases ADD COLUMN profile TEXT NOT NULL DEFAULT 'cn-procurement-full-settlement/v1'")
            if "mail_source" not in {r["name"] for r in db.execute("PRAGMA table_info(docs)")}:
                db.execute("ALTER TABLE docs ADD COLUMN mail_source TEXT")
            case_columns = {row["name"] for row in db.execute("PRAGMA table_info(cases)")}
            for column, definition in (("workspace", "TEXT NOT NULL DEFAULT 'local'"), ("submitter", "TEXT"),
                                       ("submitter_name", "TEXT"), ("submitter_department", "TEXT"), ("payment_request", "TEXT")):
                if column not in case_columns:
                    db.execute(f"ALTER TABLE cases ADD COLUMN {column} {definition}")
            db.execute("CREATE INDEX IF NOT EXISTS cases_space ON cases(workspace,created DESC,id)")
            for table in ("attestations", "amendments", "signoffs"):
                columns = {row["name"] for row in db.execute(f"PRAGMA table_info({table})")}
                if "actor" not in columns:
                    db.execute(f"ALTER TABLE {table} ADD COLUMN actor TEXT")
                if table != "signoffs" and "source_check" not in columns:
                    db.execute(f"ALTER TABLE {table} ADD COLUMN source_check TEXT")
                if table == "signoffs":
                    for field in ("invoice_check_hash","invoice_check","review_log_hash"):
                        if field not in columns:
                            db.execute(f"ALTER TABLE signoffs ADD COLUMN {field} TEXT")
            db.execute("""CREATE INDEX IF NOT EXISTS checked_fact_versions ON attestations(case_id,fact,rev)
                          WHERE source_check IS NOT NULL""")
            old_referrals = db.execute("""SELECT c.workspace,c.title,s.case_id,s.rev,s.decision,s.reviewer,s.note,s.time,s.actor,r.hash
                    FROM signoffs s JOIN cases c ON c.id=s.case_id JOIN reports r ON r.case_id=s.case_id AND r.rev=s.rev
                    WHERE s.decision='escalate' AND NOT EXISTS(
                        SELECT 1 FROM case_referrals f WHERE f.case_id=s.case_id AND f.rev=s.rev)""").fetchall()
            for row in old_referrals:
                first = dict(row)
                report_hash = first.pop("hash")
                self.record_referral(db, report_hash, first, "migration")
            if db.execute("PRAGMA user_version").fetchone()[0] < 1:
                rows = db.execute("""SELECT c.id,c.rev,r.content FROM cases c
                                  JOIN reports r ON r.case_id=c.id AND r.rev=c.rev""")
                for row in rows:
                    db.executemany("INSERT OR REPLACE INTO invoice_index VALUES(?,?,?,?,?,?,?,?,?,?)",
                                   self.index_rows(row["id"], row["rev"], json.loads(row["content"])))
                db.execute("PRAGMA user_version=1")
            self.fts_enabled = prepare_index(db)
            install_progress(db)
            payment_review_log.install(db)
            columns = {row["name"] for row in db.execute("PRAGMA table_info(case_supplements)")}
            for name in ("parent_hash", "signoff_hash", "point_replies", "point_reply_hash"):
                if name not in columns:
                    db.execute(f"ALTER TABLE case_supplements ADD COLUMN {name} TEXT")
            if not {"parent_hash", "signoff_hash"} <= columns:
                rows = db.execute("""SELECT x.child,x.parent,x.parent_rev,json_extract(r.content,'$.supplement.report_hash') AS captured,
                                  json_extract(r.content,'$.supplement.signoff_hash') AS signed FROM case_supplements x
                                  LEFT JOIN reports r ON r.case_id=x.child AND r.rev=1""")
                for row in rows:
                    digests = (row["captured"], row["signed"])
                    if not all(digests):
                        digests = source_hashes(*self.signed_source(db, row["child"], row["parent"], row["parent_rev"]))
                    db.execute("UPDATE case_supplements SET parent_hash=?,signoff_hash=? WHERE child=?", (*digests, row["child"]))
            db.execute("""CREATE TABLE IF NOT EXISTS payment_index(
                case_id TEXT PRIMARY KEY, rev INTEGER NOT NULL, payer TEXT NOT NULL, reference TEXT NOT NULL,
                settlement TEXT, FOREIGN KEY(case_id,rev) REFERENCES reports(case_id,rev))""")
            db.execute("CREATE INDEX IF NOT EXISTS payment_reference ON payment_index(payer,reference)")
            db.execute("CREATE INDEX IF NOT EXISTS payment_settlement ON payment_index(settlement) WHERE settlement IS NOT NULL")
            new_reference_column = payment_index.prepare_reference_column(db)
            db.execute("""CREATE TABLE IF NOT EXISTS contract_payments(
                       case_id TEXT PRIMARY KEY, rev INTEGER NOT NULL, contract_key TEXT NOT NULL,
                       FOREIGN KEY(case_id,rev) REFERENCES reports(case_id,rev))""")
            db.execute("CREATE INDEX IF NOT EXISTS contract_payment_key ON contract_payments(contract_key)")
            if db.execute("PRAGMA user_version").fetchone()[0] < 4:
                rows = db.execute("""SELECT c.id,c.rev,r.content,r.hash FROM cases c JOIN reports r ON r.case_id=c.id
                                   AND r.rev=c.rev WHERE c.profile=?""", (BANK,))
                for row in rows:
                    if hashlib.sha256(row["content"].encode()).hexdigest() != row["hash"]:
                        raise CaseError("已有付款底稿摘要不符，无法重建合同付款索引。",409)
                    self.index_payment(db, row["id"], row["rev"], json.loads(row["content"]))
                db.execute("PRAGMA user_version=4")
            install_index_guard(db)
            payment_index.install(db,new_column=new_reference_column)
            install_capacity(db)
        os.chmod(self.path, 0o600)

    @contextmanager
    def background_writes(self):
        token = BACKGROUND_WRITER.set(self)
        try:
            yield
        finally:
            BACKGROUND_WRITER.reset(token)

    def write_boundary(self, operation, *args):
        background = BACKGROUND_WRITER.get() is self
        try:
            while True:
                try:
                    return operation(*args)
                except sqlite3.OperationalError as error:
                    if getattr(error,"sqlite_errorcode",None) not in TRANSIENT_WRITER_CODES:
                        raise
                    if not background:
                        raise CaseError("任务数据库正处理另一笔写入，请稍后重试。",503) from error
                    self.waiting_for_write.set()
                    time.sleep(.1)
        finally:
            if background:
                self.waiting_for_write.clear()

    @contextmanager
    def connect(self, write=False):
        db = sqlite3.connect(self.path, timeout=12)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            if write:
                self.write_boundary(db.execute,"BEGIN IMMEDIATE")
            yield db
            if write:
                self.write_boundary(db.commit)
            else:
                db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def create(self, case_id, title, docs, request_key, fingerprint, profile=PROFILE, workspace="local", user=None,
               supplement=None, *, submitter_name=None, submitter_department=None, payment_request=None):
        with self.connect(True) as db:
            now = stamp()
            user = user or {}
            role = authorize_write(db, workspace, user.get("id"))
            if (payment_request or {}).get("allocation_links") and not supplement:
                raise CaseError("请从已签收退回的付款单提交分配对应。",400)
            if supplement:
                source = self.returned_case(db, supplement["parent"], supplement["rev"], workspace,
                                            user.get("id") if role == "employee" else None)
                if profile != source["profile"]:
                    raise CaseError("补件须沿用前案的审计范围。", 409)
            previous = db.execute("SELECT id,fingerprint FROM cases WHERE request_key=?", (request_key,)).fetchone()
            if previous:
                if previous["fingerprint"] != fingerprint:
                    raise CaseError("同一提交编号对应了不同资料，请重新提交。",409)
                return previous["id"]
            envelopes = mail_files.groups(docs)
            admit(db, workspace, self.limits, sum(doc["size"] for doc in docs) + sum(meta["size"] for meta, _ in envelopes.values()))
            db.execute("""INSERT INTO cases(id,title,created,updated,status,stage,progress,message,request_key,fingerprint,
                                            profile,workspace,submitter,submitter_name,submitter_department,payment_request)
                       VALUES(?,?,?,?,'queued','queued',0,'等待审计',?,?,?,?,?,?,?,?)""",
                       (case_id, title, now, now, request_key, fingerprint, profile, workspace, user.get("id"),
                        user.get("name") if user else submitter_name, submitter_department, encode(payment_request) if payment_request else None))
            db.executemany("INSERT INTO docs(case_id,id,name,ext,size,sha256,mail_source) VALUES(?,?,?,?,?,?,?)",
                           [(case_id, doc["id"], doc["name"], doc["ext"], doc["size"], doc["sha256"],
                             encode(doc["mail_source"]) if "mail_source" in doc else None) for doc in docs])
            if supplement:
                content,signed=self.signed_source(db,case_id,supplement["parent"],supplement["rev"])
                digests=source_hashes(content,signed)
                try:
                    if (payment_request or {}).get("allocation_links"):
                        declared_allocations(payment_request,json.loads(content),signed,digests[0])
                    replies=point_replies(signed.get("return_target"),supplement.get("point_replies",[]),docs)
                except ValueError as error:
                    raise CaseError(str(error),400) from error
                pin=reply_hash(case_id,supplement["parent"],digests[1],replies) if replies else None
                db.execute("""INSERT INTO case_supplements(child,parent,parent_rev,note,retained,parent_hash,signoff_hash,point_replies,point_reply_hash)
                              VALUES(?,?,?,?,?,?,?,?,?)""", (case_id,supplement["parent"],supplement["rev"],supplement["note"],
                                encode(supplement["retained"]),*digests,encode(replies) if replies else None,pin))
            event(db, case_id, "queued", f"收到 {len(docs)} 份原件。")
            return case_id

    def recover(self):
        with self.connect(True) as db:
            rows = db.execute("SELECT id FROM cases WHERE status='running'").fetchall()
            for row in rows:
                db.execute("UPDATE cases SET status='queued',stage='queued',message='服务重启，等待恢复',updated=? WHERE id=?",
                           (stamp(), row["id"]))
                event(db, row["id"], "queued", "服务重启，恢复已保存的分页与模型检查点。")

    def claim(self):
        with self.connect(True) as db:
            row = db.execute("""SELECT c.id,c.workspace FROM cases c LEFT JOIN worker_turn w ON w.workspace=c.workspace
                             WHERE c.status='queued' ORDER BY coalesce(w.turn,0),c.updated,c.id LIMIT 1""").fetchone()
            if row:
                db.execute("""INSERT OR REPLACE INTO worker_turn(workspace,turn)
                           SELECT ?,coalesce(max(turn),0)+1 FROM worker_turn""",(row["workspace"],))
                db.execute("UPDATE cases SET status='running',updated=? WHERE id=?", (stamp(), row["id"]))
                set_activity(db, row["id"], None)
                return row["id"]
        return None

    def progress(self, case_id, stage, percent, message, activity=None):
        with self.connect(True) as db:
            record_progress(db,case_id,stage,percent,message,activity)

    def expert_checkpoint(self,case_id,base_rev,request_hash,validate_trace):
        with self.connect(True) as db:
            row = db.execute("""SELECT e.* FROM expert_checkpoints e JOIN cases c ON c.id=e.case_id
                                WHERE e.case_id=? AND c.status='running' AND c.rev=?""",(case_id,base_rev)).fetchone()
            if not row:
                return None
            message = "专家请求与已保存记录的版本或输入不同，重新调用模型。"
            if row["base_rev"]==base_rev and row["request_hash"]==request_hash:
                try:
                    if not isinstance(row["content"],str) or hashlib.sha256(row["content"].encode()).hexdigest()!=row["sha256"]:
                        raise ValueError("摘要不符")
                    saved = json.loads(row["content"])
                    if saved["case_id"]!=case_id or type(saved["base_rev"]) is not int or saved["base_rev"]!=base_rev:
                        raise ValueError("版本不符")
                    trace = saved["trace"]
                    if not isinstance(trace,dict) or trace["request_sha256"]!=request_hash:
                        raise ValueError("请求不符")
                    validate_trace(trace)
                except (KeyError,TypeError,ValueError):
                    message = "已保存的专家响应未通过完整性检查，重新调用模型。"
                else:
                    record_progress(db,case_id,"expert",97,"本版专家请求与已保存响应匹配，正在恢复底稿。")
                    return trace
            db.execute("DELETE FROM expert_checkpoints WHERE case_id=?",(case_id,))
            event(db,case_id,"expert",message)
            return None

    def save_expert_checkpoint(self,case_id,base_rev,trace):
        content = encode({"case_id":case_id,"base_rev":base_rev,"trace":trace})
        checksum = hashlib.sha256(content.encode()).hexdigest()
        with self.connect(True) as db:
            if not db.execute("SELECT 1 FROM cases WHERE id=? AND rev=? AND status='running'",(case_id,base_rev)).fetchone():
                raise CaseError("专家请求所属的任务版本已变化。",409)
            db.execute("""INSERT OR REPLACE INTO expert_checkpoints(case_id,base_rev,request_hash,saved_at,sha256,content)
                          VALUES(?,?,?,?,?,?)""",(case_id,base_rev,trace["request_sha256"],stamp(),checksum,content))
            record_progress(db,case_id,"expert",96,"已保存专家响应，正在生成本版底稿。")

    def fail(self, case_id, message):
        with self.connect(True) as db:
            db.execute("UPDATE cases SET status='failed',error=?,message=?,updated=? WHERE id=?",
                       (message, "任务中断", stamp(), case_id))
            event(db, case_id, "failed", message)

    def retry(self, case_id, actor=None, *, revision=None, failure=None):
        with self.connect(True) as db:
            workspace = authorize_case_write(db, case_id, actor)
            if revision is not None:
                interrupted=db.execute("""SELECT 1 FROM cases WHERE id=? AND status='failed' AND rev=?
                    AND (SELECT max(seq) FROM events WHERE case_id=cases.id AND stage='failed')=?""",
                    (case_id,revision,failure)).fetchone()
                if not interrupted:
                    raise CaseError("这次中断记录已更新，请查看当前质检进度。",409)
            admit(db, workspace, self.limits)
            if db.execute("""UPDATE cases SET status='queued',stage='queued',progress=0,error=NULL,
                          message='等待重试',updated=? WHERE id=? AND status='failed'""",
                          (stamp(), case_id)).rowcount != 1:
                raise CaseError("只有中断的任务可以重试。", 409)
            event(db, case_id, "queued", "审计人员重新提交任务，沿用已经完成的页面。")

    def documents(self, case_id):
        with self.connect() as db:
            return case_documents(db, case_id)

    def pages(self, case_id):
        with self.connect() as db:
            rows = [dict(row) for row in db.execute("SELECT * FROM pages WHERE case_id=? ORDER BY doc,number", (case_id,))]
        for row in rows:
            row["extraction"] = json.loads(row["extraction"]) if row["extraction"] else None
            row["layer"] = json.loads(row["layer"]) if row["layer"] else None
        return rows

    def put_pages(self, case_id, doc, pages):
        with self.connect(True) as db:
            db.executemany("INSERT INTO pages(case_id,doc,number,sha256,width,height,text,layer) VALUES(?,?,?,?,?,?,?,?)",
                           [(case_id, doc, page["number"], page["sha256"], page["width"], page["height"],
                             page["text"], encode(page["layer"])) for page in pages])
            db.execute("UPDATE docs SET pages=? WHERE case_id=? AND id=?", (len(pages), case_id, doc))

    def add_layers(self, case_id, doc, pages):
        with self.connect(True) as db:
            for page in pages:
                result = db.execute("""UPDATE pages SET layer=? WHERE case_id=? AND doc=? AND number=? AND sha256=? AND text=?""",
                                    (encode(page["layer"]), case_id, doc, page["number"], page["sha256"], page["text"]))
                if result.rowcount != 1:
                    raise CaseError("新分页与原页图摘要不一致，请保留原案并新建审计。")

    def save_extraction(self, case_id, page, trace):
        with self.connect(True) as db:
            db.execute("UPDATE pages SET extraction=? WHERE case_id=? AND doc=? AND number=? AND extraction IS NULL",
                       (encode(trace), case_id, page["doc"], page["number"]))

    def save_check(self, case_id, page, check):
        with self.connect(True) as db:
            db.execute("""UPDATE pages SET extraction=json_set(extraction,'$.check',json(?)) WHERE case_id=? AND doc=? AND number=?
                       AND json_extract(extraction,'$.check') IS NULL""",
                       (encode(check), case_id, page["doc"], page["number"]))

    def save_report(self, case_id, report, digest, methods):
        with self.connect(True) as db:
            case = db.execute("SELECT rev,workspace FROM cases WHERE id=?", (case_id,)).fetchone()
            revision = case["rev"] + 1
            category = report["graph"].get(payment_categories.KEY)
            if category is not None:
                published = payment_categories.published(db, case["workspace"], category["revision"])
                if encode(category) != encode(published):
                    raise ValueError("本版底稿的费用归类表与所属企业的发布原文不符。")
                db.execute("INSERT INTO case_category_policies VALUES(?,?,?,?)",
                           (case_id,revision,published["revision"],published["sha256"]))
            now = stamp()
            db.executemany("INSERT OR IGNORE INTO method_sources VALUES(?,?)",
                           [(report["policy"]["code_sha256"][name], contents) for name, contents in methods.items()])
            db.execute("INSERT INTO reports VALUES(?,?,?,?,?)", (case_id, revision, now, digest, encode(report)))
            db.execute("DELETE FROM expert_checkpoints WHERE case_id=? AND base_rev=?",(case_id,revision-1))
            self.index_report(db, case_id, revision, report)
            db.execute("""UPDATE cases SET rev=?,status='ready',stage='ready',progress=100,
                       error=NULL,message='审计底稿已生成，等待人工验收',updated=? WHERE id=?""", (revision, now, case_id))
            event(db, case_id, "ready", f"底稿 R{revision} 已保存，等待人工验收。")

    def index_report(self, db, case_id, revision, report):
        project(db, case_id, revision, report)
        self.index_payment(db, case_id, revision, report)
        db.execute("DELETE FROM payment_index_pending WHERE case_id=?", (case_id,))
        db.executemany("INSERT INTO invoice_index VALUES(?,?,?,?,?,?,?,?,?,?)", self.index_rows(case_id, revision, report))
        db.execute("DELETE FROM invoice_index_pending WHERE case_id=? AND rev<=?",(case_id,revision))

    def method_source(self, checksum):
        with self.connect() as db:
            row = db.execute("SELECT source FROM method_sources WHERE sha256=?", (checksum,)).fetchone()
            if not row:
                raise CaseError("本版本缺少对应的程序源码快照。", 409)
            return row["source"]

    @staticmethod
    def index_rows(case_id, revision, report):
        graph = report["graph"]
        facts = {fact["id"]: fact for fact in graph["facts"]}
        invoices = set(graph["documents_by_kind"].get("invoice", []))
        rows = []
        for edge in invoice_number_edges(graph, include_unclassified=True):
            for key in edge["evidence"]:
                fact = facts[key]
                kind = "invoice" if edge["from"] in invoices else "unclassified"
                rows.append((case_id, revision, fact["doc"], key, fact["page"], edge["to"],
                             fact["quote"], fact["source_sha256"], fact["page_sha256"], kind))
        return rows

    def verify_invoice_sources(self,db,matches,include_identity=True):
        groups = {}
        for match in matches:
            groups.setdefault((match["case_id"],match["rev"]),[]).append(match)
        for (prior,rev),group in groups.items():
            content,signoff = self.signed_version(db,prior,rev)
            archived = json.loads(content)
            indexed = set(self.index_rows(prior,rev,archived))
            if any(tuple(match[key] for key in INDEX_FIELDS) not in indexed for match in group):
                raise CaseError("历史同票索引与已签收底稿所记的票号或引文不符。",409)
            graph = archived["graph"]
            facts = {f["id"]:f for f in graph["facts"]}
            nodes = {n["id"]:n for n in graph["nodes"]}
            identities = {}
            if include_identity:
                reader = InvoiceIdentities(graph)
                identities = {m["fact"]:reader.describe(facts[m["fact"]]) for m in group}
            codes = {r for identity in identities.values() for r in identity["code_refs"]}
            cited = {m["fact"] for m in group} | codes
            check_cited_files(db,prior,self.files/prior,graph,[facts[ref] for ref in cited])
            selected = {m["fact"] for m in group if m["checked_field"]}
            observed = {m["fact"] for m in group if any((facts[m["fact"]].get(k) or {}).get("source_check")
                                                        for k in ("attestation","amendment"))}
            if selected != observed:
                raise CaseError("同票索引与历史票号的人工核图存证不符。",409)
            selected.update(codes)
            if selected:
                self.check_graph_field_history(prior,rev,graph,selected)
            signature = hashlib.sha256(canonical(signoff)).hexdigest()
            texts = {}
            for match in group:
                doc,page = match["doc"],match["page"]
                if (doc,page) not in texts:
                    texts[doc,page] = db.execute("SELECT text FROM pages WHERE case_id=? AND doc=? AND number=?",
                                                (prior,doc,page)).fetchone()["text"]
                try:
                    source = invoice_source_record(facts[match["fact"]],nodes[f"{doc}/p{page}"],texts[doc,page],
                                                   match["number_key"],signoff["time"])
                    if include_identity:
                        match.update(archived_identity(identities[match["fact"]],facts[match["fact"]],facts,
                                                       nodes[f"{doc}/p{page}"],texts[doc,page],signoff))
                except (KeyError,TypeError,ValueError) as error:
                    raise CaseError("已签收票号的原文依据不符，无法引用前案。",409) from error
                match.update(source=source,signoff_hash=signature)

    def reconcile_invoice_index(self,db,case_id):
        for prior,revision in pending_signed_indexes(db,case_id).fetchall():
            content,_ = self.signed_version(db,prior,revision)
            paper = json.loads(content)
            if paper.get("case_id")!=prior:
                raise CaseError("签收底稿的案件归属与历史同票索引不符，已停止本次查验。",409)
            expected = set(self.index_rows(prior,revision,paper))
            present = {tuple(r) for r in db.execute("SELECT "+",".join(INDEX_FIELDS)+" FROM invoice_index WHERE case_id=? AND rev=?",
                                                    (prior,revision))}
            if present-expected:
                raise CaseError("历史同票索引与已签收底稿的号码或引文冲突，已停止本次查验。",409)
            missing = sorted(expected-present)
            if missing:
                db.executemany("INSERT INTO invoice_index VALUES(?,?,?,?,?,?,?,?,?,?)",missing)
                event(db,prior,"invoice_index",f"已按签收底稿 R{revision} 补全 {len(missing)} 条票号检索记录。")
            db.execute("DELETE FROM invoice_index_pending WHERE case_id=? AND rev=?",(prior,revision))

    def prior_invoices(self, case_id, keys):
        if not keys:
            return []
        # Read the guard and the signed candidates in one snapshot. Acquire a write lock only for a repair.
        while True:
            with self.connect() as db:
                db.execute("BEGIN")
                if pending_signed_indexes(db,case_id).fetchone() is None:
                    matches = indexed_invoices(db,case_id,keys)
                    self.verify_invoice_sources(db,matches)
                    break
            with self.connect(True) as db:
                self.reconcile_invoice_index(db,case_id)
        for match in matches:
            if match["peer_source_rev"] is None:
                del match["peer_source_rev"]
            if not match["checked_field"]:
                del match["checked_field"]
        return matches

    @staticmethod
    def index_payment(db, case_id, revision, report):
        if report["graph"].get("profile") != BANK:
            return
        signature = payment_record(report["graph"], report["findings"])
        marked = payment_index.checked_references(db,case_id,report)
        payment_index.sync_execution(db, case_id, revision, report)
        payment_index.update(db, case_id, revision, signature, eligible=not marked, reconcile=False)

    @staticmethod
    def reconcile_payment(db, case_id, revision, paper):
        if paper.get("case_id") != case_id or paper["graph"].get("profile") != BANK:
            raise CaseError("付款底稿的案件归属或审计范围与检索记录不一致。", 409)
        signature = payment_record(paper["graph"], paper["findings"])
        marked = payment_index.checked_references(db,case_id,paper)
        payment_index.sync_execution(db, case_id, revision, paper)
        added = payment_index.update(db, case_id, revision, signature, eligible=not marked, reconcile=True)
        if added:
            event(db, case_id, "payment_index", f"已按留存底稿 R{revision} 补全{'、'.join(added)}检索记录。")
        db.execute("DELETE FROM payment_index_pending WHERE case_id=?", (case_id,))
        return signature,marked

    def reconcile_signed_payments(self, db, case_id):
        for prior, revision in payment_index.pending_signed(db, case_id).fetchall():
            content, _ = self.signed_version(db, prior, revision)
            self.reconcile_payment(db, prior, revision, json.loads(content))

    @contextmanager
    def payment_snapshot(self, case_id, lookup):
        while True:
            with self.connect() as db:
                db.execute("BEGIN")
                if not lookup or payment_index.pending_signed(db, case_id).fetchone() is None:
                    yield db
                    return
            with self.connect(True) as db:
                self.reconcile_signed_payments(db, case_id)

    @staticmethod
    def payment_matches(db, case_id, signature, as_of):
        """One snapshot shared by the evidence query and the approval-time recheck."""
        counts, matches = {"same": 0, "full": 0}, []
        checks = []
        if signature["reference"]:
            checks.append(("same", "i.payer=? AND i.reference=?", (signature["payer"], signature["reference"])))
        if signature["settlement"]:
            checks.append(("full", "i.settlement=? AND i.reference<>? AND s.decision='approve'",
                           (signature["settlement"], signature["reference"])))
        for kind, predicate, params in checks:
            rows = db.execute(f"""SELECT i.case_id,i.rev,c.title,r.hash AS report_hash,s.decision,s.time AS signed_at,
                                  count(*) OVER() AS total FROM payment_index i
                                  JOIN cases c ON c.id=i.case_id AND c.rev=i.rev
                                  JOIN signoffs s ON s.case_id=i.case_id AND s.rev=i.rev
                                  JOIN reports r ON r.case_id=i.case_id AND r.rev=i.rev
                                  WHERE NOT EXISTS (SELECT 1 FROM payment_execution_holds h WHERE h.case_id=i.case_id AND h.rev=i.rev)
                      AND c.workspace=(SELECT workspace FROM cases WHERE id=?) AND c.status IN ('closed','in_review')
                                  AND c.id<>? AND c.profile=? AND i.reference_eligible=1 AND s.time<=? AND {predicate}
                                  ORDER BY s.time DESC,i.case_id LIMIT ?""",
                              (case_id, case_id, BANK, as_of, *params, PAYMENT_HISTORY_LIMIT))
            for row in rows:
                match = dict(row)
                counts[kind] = match.pop("total")
                matches.append({"kind": kind, **match})
        return {"as_of": as_of, "counts": counts, "matches": matches}

    @staticmethod
    def signed_source(db, case_id, prior_id, revision):
        same_workspace = db.execute("""SELECT 1 FROM cases c JOIN cases p ON c.workspace=p.workspace
                                    WHERE c.id=? AND p.id=? AND c.id<>p.id""", (case_id, prior_id)).fetchone()
        if not same_workspace:
            raise CaseError("未找到本工作区对应的历史签收底稿。", 409)
        return Store.signed_version(db, prior_id, revision)

    @staticmethod
    def signed_version(db, case_id, revision):
        row = db.execute("""SELECT r.content,r.hash,c.workspace,c.title,s.case_id,s.rev,s.decision,s.reviewer,s.note,s.time,s.actor,
                            s.invoice_check_hash,s.invoice_check,s.review_log_hash
                            FROM reports r JOIN cases c ON c.id=r.case_id
                            JOIN signoffs s ON s.case_id=r.case_id AND s.rev=r.rev
                            WHERE c.id=? AND r.rev=?""", (case_id, revision)).fetchone()
        if not row:
            raise CaseError("未找到本工作区对应的历史签收底稿。", 409)
        signoff = dict(row)
        content, checksum = signoff.pop("content").encode(), signoff.pop("hash")
        if hashlib.sha256(content).hexdigest() != checksum:
            raise CaseError("历史底稿内容与归档摘要不符。", 409)
        checked = signoff.pop("invoice_check")
        if signoff["invoice_check_hash"] is None:
            del signoff["invoice_check_hash"]
        report = json.loads(content)
        review_hash=signoff.pop("review_log_hash")
        if review_hash is not None:
            version,fingerprint=payment_review_log.source({"report":report,"rev":revision,"sha256":checksum})
            log=payment_review_log.archive(db,case_id,version,fingerprint)
            if hashlib.sha256(encode(log).encode()).hexdigest()!=review_hash:
                raise CaseError("逐项复核记录与签收时的摘要不符。",409)
            signoff["review_log_hash"]=review_hash
        target=db.execute("SELECT target,signature FROM expense_return_targets WHERE case_id=? AND rev=?",(case_id,revision)).fetchone()
        if target:
            try:
                signoff["return_target"]=json.loads(target["target"])
                verify_target(report,checksum,signoff)
                cited=signoff["return_target"]
                if cited.get("kind")=="mail_lines" and (not review_hash or mail_note_from_log(log,cited)!={k:cited[k] for k in ("sources","reviewer","note")}):
                    raise ValueError("邮件退回要求与签收的财务核实记录不符。")
                if observations(cited) and (not review_hash or observations_from_log(log,cited)!=observations(cited)):
                    raise ValueError("退回影像与签收时的财务备注不符。")
                if source_hashes(content,signoff)[1]!=target["signature"]:
                    raise ValueError("退回费用与签收时的摘要不一致。")
            except (ValueError,KeyError,TypeError) as error:
                raise CaseError(str(error),409) from error
        try:
            validate_invoice_approval(report,checksum,signoff,checked.encode() if checked is not None else None)
        except (KeyError,TypeError,ValueError) as exc:
            raise CaseError("签收时的同票检查回执与所据底稿或人工意见不符。",409) from exc
        pin = db.execute("""SELECT rev,report_hash,signoff_hash,resolved_rev,return_items_hash FROM case_referrals
                          WHERE case_id=? AND (rev=? OR resolved_rev=?)""", (case_id,revision,revision)).fetchone()
        if pin and pin["rev"] == revision and source_hashes(content,signoff) != (pin["report_hash"],pin["signoff_hash"]):
            raise CaseError("原底稿或转交意见与提交复核时的摘要不符。",409)
        if "peer_review" in report and (not pin or pin["resolved_rev"]!=revision):
            raise CaseError("复核签收版缺少相应的转交记录。",409)
        if pin and pin["resolved_rev"] == revision:
            if pin["return_items_hash"]:
                signoff["return_items_sha256"]=pin["return_items_hash"]
            original, first = Store.signed_version(db,case_id,pin["rev"])
            try:
                verify_review(report,original,first,signoff)
            except (KeyError, TypeError, ValueError) as exc:
                raise CaseError("复核签收版与原版底稿或签收记录不一致。",409) from exc
        return content, signoff

    def payment_history(self, case_id, signature):
        installment = signature["installment"]
        with self.payment_snapshot(case_id, signature["reference"] or (installment["requested"] and installment["key"])) as db:
            history = self.payment_matches(db, case_id, signature, stamp())
            for match in history["matches"]:
                prior, rev = match["case_id"], match["rev"]
                content, signoff = self.signed_source(db, case_id, prior, rev)
                report = json.loads(content)
                marked = payment_index.checked_references(db,prior,report)
                record = comparable_record(report["graph"],report["findings"],marked)
                indexed = db.execute("SELECT payer,reference,settlement FROM payment_index WHERE case_id=? AND rev=?",
                                     (prior, rev)).fetchone()
                if any(record[field] != indexed[field] for field in indexed.keys()):
                    raise CaseError("历史付款索引与已签收底稿中的原文不一致，无法出具本次跨案结果。", 409)
                match["signoff_hash"] = hashlib.sha256(canonical(signoff)).hexdigest()
                refs = record["same_refs" if match["kind"] == "same" else "full_refs"]
                verified = self.check_graph_field_history(prior,rev,report["graph"],set(refs))
                match["evidence"] = cited_facts(report["graph"], prior, rev, refs)
                self.check_payment_files(db,prior,rev,report["graph"],match["evidence"],verified)
            current = signature["installment"]
            if current["requested"]:
                window = self.installment_matches(db,case_id,current["key"],history["as_of"])
                for match in window["matches"]:
                    prior,rev = match["case_id"],match["rev"]
                    content,signoff = self.signed_source(db,case_id,prior,rev)
                    paper = json.loads(content)
                    marked = payment_index.checked_references(db,prior,paper)
                    source = comparable_record(paper["graph"],paper["findings"],marked)["installment"]
                    if source["key"] != current["key"]:
                        raise CaseError("累计付款索引与历史合同及收付主体的原文不一致。",409)
                    verified = self.check_graph_field_history(prior,rev,paper["graph"],set(source["refs"]))
                    match["entry"] = source["entry"]
                    if marked:
                        match["incomplete_references"] = marked
                    match["signoff_hash"] = hashlib.sha256(canonical(signoff)).hexdigest()
                    match["evidence"] = cited_facts(paper["graph"],prior,rev,source["refs"])
                    self.check_payment_files(db,prior,rev,paper["graph"],match["evidence"],verified)
                window["calculation"] = calculate_installments(current,window)
                history["installments"] = window
            return history

    def check_payment_files(self, db, case_id, revision, graph, citations, actions):
        pages = {(item["doc"],item["page"]) for item in citations}
        nodes = {node["id"]:node for node in graph["nodes"] if node["type"]=="page"}
        check_text_hashes(db,case_id,{(doc,page):value for doc,page in pages if (value:=nodes[f"{doc}/p{page}"].get("text_sha256"))})
        try:
            check_cited_files(db,case_id,self.files/case_id,graph,citations,field_actions=actions)
        except SourceFileError as error:
            named = {item["fact"] for item in citations}
            raise PaymentSourceError(case_id,revision,(f for f in graph["facts"] if f["id"] in named),error) from error

    @staticmethod
    def installment_matches(db, case_id, key, as_of):
        rows = [dict(r) for r in db.execute("""SELECT i.case_id,i.rev,c.title,r.hash AS report_hash,s.decision,
                    s.time AS signed_at,COUNT(*) OVER() AS total FROM contract_payments i
                    JOIN cases c ON c.id=i.case_id AND c.rev=i.rev
                    JOIN reports r ON r.case_id=i.case_id AND r.rev=i.rev
                    JOIN signoffs s ON s.case_id=i.case_id AND s.rev=i.rev
                    WHERE NOT EXISTS (SELECT 1 FROM payment_execution_holds h WHERE h.case_id=i.case_id AND h.rev=i.rev)
                      AND c.workspace=(SELECT workspace FROM cases WHERE id=?) AND i.contract_key=? AND i.case_id<>?
                      AND c.profile=? AND c.status='closed' AND s.decision='approve' AND s.time<=?
                    ORDER BY s.time DESC,i.case_id LIMIT ?""",(case_id,key,case_id,BANK,as_of,INSTALLMENT_LIMIT))]
        count = rows[0]["total"] if rows else 0
        for row in rows:
            del row["total"]
        return {"count":count,"matches":rows}

    def period_signoff_inputs(self, db, case_id, revision, paper, read_original):
        docs, pages, history = inputs = period_inputs(db, case_id, revision)
        calls = {(c["doc"],c["page"]):c for c in paper["calls"]["pages"]}
        registered = {(p["doc"],p["number"]):p for p in pages}
        if history["profile"] != payment_instructions.PROFILE or docs != paper["graph"]["documents"] or calls.keys() != registered.keys():
            raise ValueError("服务期所据原件或原页清单与本案入库记录不符。")
        for address, page in registered.items():
            trace = json.loads(page["extraction"] or "{}")
            call = calls[address]
            for saved, issued in ((trace,call), (trace.get("check") or {},call.get("check") or {})):
                if any(saved.get(k) != issued.get(k) for k in ("output","input","response_id")):
                    raise ValueError("服务期原页的模型抄录或核图记录与留存底稿不一致。")
        def read_revision(rev):
            previous = self.report(case_id,rev)
            return previous["sha256"], previous["report"]
        documents = verify_contract_dates(paper, history, revision, lambda d,n: registered[d,n]["text"], read_original, read_revision,
                                          read_layout=lambda d,n: json.loads(registered[d,n]["layer"] or "{}"))
        return documents, hashlib.sha256(encode(inputs).encode()).hexdigest()

    def checked_signoff_files(self, db, case_id, revision, checksum, paper, originals, fields, period_hash):
        graph = paper["graph"]
        pages = {(p["doc"],p["page"]) for p in paper["calls"]["pages"] if p["doc"] in originals}
        registered = {(r["doc"],r["number"]) for r in db.execute("SELECT doc,number FROM pages WHERE case_id=?",(case_id,))
                      if r["doc"] in originals}
        if pages != registered or {doc for doc,_ in pages} != originals:
            raise CaseError("合同及履约附件的原页清单与入库记录不一致。",409)
        source_class = ContractDateSources if period_hash else FieldSources
        source = source_class.from_graph(db,self.files/case_id,case_id,revision,checksum,graph,fields,pages,check_text=True)
        if period_hash:
            source.inputs_hash = period_hash
        self.check_graph_field_history(case_id,revision,graph,set(fields))
        try:
            source.read_files()
        except SourceFileError as error:
            doc = next(d["name"] for d in graph["documents"] if d["id"]==error.path.parent.name)
            raise CaseError(f"签收前核对 R{revision}《{doc}》失败。{error}",409) from error
        return [(source,None)]

    def approval_sources(self, case_id, revision, actor, *, peer=False, decision="approve"):
        # Read each distinct source file before opening the signature's write transaction.
        with self.connect() as db:
            db.execute("BEGIN")
            authorize_case_write(db,case_id,actor)
            row = db.execute("""SELECT r.content,r.hash,r.created,c.profile,c.workspace,c.payment_request FROM cases c JOIN reports r ON r.case_id=c.id AND r.rev=c.rev
                              WHERE c.id=? AND c.rev=? AND c.status=?""",
                             (case_id,revision,"in_review" if peer else "ready")).fetchone()
            if row is None:
                return None
            if decision != "approve" and row["profile"] != payment_instructions.PROFILE and row["payment_request"] is None:
                return None
            try:
                paper = json.loads(row["content"])
                payment_categories.verify_pin(paper, row["workspace"], payment_categories.pins(db,case_id,revision), revision)
                active = has_contract_dates(paper, json.loads(row["payment_request"] or "null"))
            except (ValueError,KeyError,TypeError) as error:
                raise CaseError("待签收底稿或付款申请原记录损坏。",409) from error
            if decision != "approve" and not active:
                return None
            if hashlib.sha256(row["content"].encode()).hexdigest()!=row["hash"]:
                raise CaseError("待签收底稿与留存的版本摘要不符。",409)
            graph = paper["graph"]
            def read_original(doc):
                return (self.files / case_id / doc["id"] / ("original" + doc["ext"])).read_bytes()
            period_docs, period_hash = set(), None
            if active:
                try:
                    period_docs, period_hash = self.period_signoff_inputs(db,case_id,revision,paper,read_original)
                except (ValueError,OSError,KeyError,TypeError,CaseError) as error:
                    subject = "费用服务期、类别、交付范围或逐项验收" if payment_delivery_scope.KEY in graph else "费用类别" if payment_categories.KEY in graph else "费用服务期或计划付款日"
                    raise CaseError(f"签收前核对{subject}失败。{error}",409) from error
                if decision != "approve":
                    fields = [f["id"] for f in graph["facts"] if f["doc"] in period_docs]
                    return self.checked_signoff_files(db,case_id,revision,row["hash"],paper,period_docs,fields,period_hash)
            try:
                verify_pdf_execution(paper, read_original, signing=True)
                verify_acceptance_pdf(paper, read_original, signing=True)
                verify_mandate_pdf(paper, read_original, signing=True)
                verify_addendum_pdf(paper, read_original, signing=True)
                verify_supplier_pages(paper, read_original, signing=True)
                signature_purposes.verify(paper,read_original,signing=True)
            except (ValueError, OSError, KeyError, TypeError) as error:
                raise CaseError(f"签收前核对 PDF 签署凭证失败。{error}", 409) from error
            def read_text(doc, page):
                page_row = db.execute("SELECT text FROM pages WHERE case_id=? AND doc=? AND number=?",
                                      (case_id, doc, page)).fetchone()
                return page_row[0] if page_row else None
            if any(r.get("kind")=="signing_form" for r in graph.get("contract_effect_sources",{}).get("conditions",())):
                try:
                    verify_contract_effect(paper,read_text,read_original=read_original,signing=True)
                except (ValueError, OSError, KeyError, TypeError) as error:
                    raise CaseError(f"签收前核对合同签署原件失败。{error}",409) from error
            try:
                reviews = verify_word_reviews(paper, read_original, read_text, signing=True)
                verify_acceptance_originals(paper, read_original, read_text, signing=True, verified_reviews=reviews)
                verify_roster_evidence(paper,read_original=read_original)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对验收签认原件失败。{error}", 409) from error
            try:
                verify_addendum_originals(paper, read_original, read_text, signing=True)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对补充协议原件失败。{error}", 409) from error
            try:
                release_execution.verify(paper, read_original, read_text, signing=True)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对付款放行单原件失败。{error}", 409) from error
            try:
                board_execution.verify(paper, read_original, read_text, signing=True)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对董事会审批原件失败。{error}", 409) from error
            try:
                warranty_execution.verify(paper, read_original, read_text, signing=True)
                warranty_dates.verify(paper, read_text, read_original=read_original)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对期满确认单原件失败。{error}", 409) from error
            try:
                verify_mandate_originals(paper, read_original, read_text, signing=True)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对委托书原件失败。{error}", 409) from error
            try:
                verify_contract_reviews(paper, read_original, read_text, signing=True)
            except (ValueError, OSError, KeyError, TypeError) as error:
                raise CaseError(f"签收前核对 Word 审阅记录失败。{error}", 409) from error
            try:
                verify_payment_acceptance(paper, read_text, signing=True)
            except (KeyError, TypeError, ValueError) as error:
                raise CaseError(f"签收前核对回单所据验收原件失败。{error}", 409) from error
            try:
                payment_execution.verify_return_originals(paper,read_original)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对冲正或退汇凭证失败。{error}",409) from error
            try:
                payment_quality.verify(paper,read_text,read_original=read_original,signing=True)
                measurement_spacing.verify(paper,read_text,read_original=read_original,signing=True)
                if paper["graph"].get("inspection_coverage_sources",{}).get("purpose")=="delivery_register":
                    verify_inspection(paper,read_text,read_original=read_original,signing=True)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对验收款质量凭证失败。{error}",409) from error
            try:
                retest_reference.verify(paper,read_text,read_original=read_original,
                                        read_layout=lambda doc, page: stored_page_layout(db, case_id, doc, page))
                retest_reference.guard_prior_signoff(paper,read_text)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对回单所据初验与复验失败。{error}",409) from error
            try:
                party_readings.verify_originals(paper,read_original)
                receipt_parties.verify_originals(paper,read_original)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对主体原行失败。{error}",409) from error
            try:
                installment_counts.verify_originals(paper,read_original)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对合同分期总述原件失败。{error}",409) from error
            try:
                inspection_use.verify_originals(paper,read_original)
            except (ValueError, OSError, KeyError, TypeError, CaseError) as error:
                raise CaseError(f"签收前核对验收单付款用途失败。{error}",409) from error
            if row["profile"]!=BANK:
                signing_proofs = {r["id"] for key in ("acceptance_pdf_sources", "acceptance_original_sources", "addendum_pdf_sources", "addendum_original_sources", "mandate_pdf_sources", "mandate_original_sources", release_execution.PDF, release_execution.NATIVE, warranty_execution.PDF, warranty_execution.NATIVE, board_execution.PDF, board_execution.NATIVE)
                              for r in graph.get(key, {}).get("records", [])}
                full_page_checks = [f for f in paper["findings"] if any(f.get(key) for key in FULL_PAGE_EVIDENCE)
                                    or signing_proofs.intersection(f["evidence"])]
                checks = list(full_page_checks)
                expense_docs={p["doc"] for p in graph.get(payment_expense_period.KEY,{}).get("pages",[])}
                if expense_docs:
                    checks.extend(f for f in paper["findings"] if f["rule"]=="F06")
                if active:
                    checks.extend(f for f in paper["findings"] if f["rule"] in ("F10","F11","F13","F14"))
                checks.extend(f for f in paper["findings"] if f.get("delegations") and f not in full_page_checks)
                packets = graph.get("receipt_packet_sources",{}).get("packets",[])
                timing_pages = graph.get("reinspection_wait_sources", {}).get("pages", [])
                folio_pages = graph.get("contract_folio_sources", {}).get("pages", [])
                if packets or timing_pages:
                    checks.extend(f for f in paper["findings"] if f["rule"]=="H02" and f not in checks)
                if any(f.get("batch_acceptance") for f in checks):
                    checks.extend(f for f in paper["findings"] if f["rule"] in ("H04","H05"))
                if not checks:
                    return None
                named = {ref for f in checks for ref in f["evidence"]}
                units = {d["id"]:d.get("source", d["id"]) for d in graph.get("audit_documents", graph["documents"])}
                originals = {units[unit] for finding in checks for unit in finding["scope"]}
                originals.update(expense_docs)
                originals.update(period_docs)
                use=graph.get(inspection_use.KEY,{})
                approval_required = bool(use.get("approver_changes")) or any(r["kind"]=="approval" for r in use.get("rows",()))
                report_required = graph.get(signature_purposes.KEY,{}).get("format") == signature_purposes.REFERENCE_FORMAT
                if approval_required or report_required or any(f.get("advance_guarantee",{}).get("period") or f.get("warranty_difference") for f in checks):
                    # These comparisons also inspect the rest of the submission for qualifications.
                    submitted={r[0] for r in db.execute("SELECT id FROM docs WHERE case_id=?",(case_id,))}
                    if submitted!={d["id"] for d in graph["documents"]}:
                        label="签名所引检测报告" if report_required else "付款审批" if approval_required else "质保记载差异" if any(f.get("warranty_difference") for f in checks) else "保函期间"
                        raise CaseError(label+"所据的完整提交资料与出具清单不符。",409)
                    originals.update(submitted)
                originals.update(p["doc"] for p in packets)
                originals.update(p["doc"] for p in timing_pages)
                originals.update(p["doc"] for p in folio_pages)
                full_pages = bool(packets or full_page_checks)
                fields = [f["id"] for f in graph["facts"] if f["id"] in named or f["doc"] in period_docs
                          or (full_pages or timing_pages) and f["doc"] in originals]
                return self.checked_signoff_files(db,case_id,revision,row["hash"],paper,originals,fields,period_hash)
            pages = {(p["doc"],p["page"]) for p in paper["calls"]["pages"]}
            registered = {(r["doc"],r["number"]) for r in db.execute("SELECT doc,number FROM pages WHERE case_id=?",(case_id,))}
            documents = {r[0] for r in db.execute("SELECT id FROM docs WHERE case_id=?",(case_id,))}
            if pages!=registered or {doc for doc,_ in pages}!=documents or {d["id"] for d in graph["documents"]}!=documents:
                raise CaseError("本次付款底稿的原件及页图清单与入库记录不一致。",409)
            fields = {f["id"] for f in graph["facts"]}
            current = FieldSources.from_graph(db,self.files/case_id,case_id,revision,row["hash"],graph,fields,pages,check_text=True)
            sources = [(current,None)]
            signature = payment_record(graph,paper["findings"])
            try:
                as_of,comparisons = verify_payment_findings(signature,graph.get("payment_history"),paper["findings"],paper["policy"],
                                                           issued_at=row["created"])
            except (TypeError,ValueError,KeyError) as error:
                raise CaseError(f"本版付款发现与出具时的逐笔核对不符。{error}",409) from error
            groups = {}
            for kind,match in comparisons:
                groups.setdefault((match["case_id"],match["rev"]),[]).append((kind,match))
            for (prior,rev),matches in groups.items():
                raw,decision = self.signed_source(db,case_id,prior,rev)
                report_hash,signoff_hash = source_hashes(raw,decision)
                previous = json.loads(raw)
                archived = previous["graph"]
                marked = None
                version = paper["policy"].get("payment_references")
                if version in REFERENCE_FORMATS:
                    marked = payment_index.checked_references(db,prior,previous,compare_as=version)
                    record = comparable_record(archived,previous["findings"],marked)
                else:
                    record = payment_record(archived,previous["findings"])
                refs = set()
                for kind,match in matches:
                    if (match["report_hash"],match["signoff_hash"])!=(report_hash,signoff_hash):
                        raise CaseError("付款所引历史底稿或签收决定与出具时的摘要不符。",409)
                    try:
                        named = comparison_refs(signature,record,kind,match,decision,as_of,marked=marked)
                        citations = cited_facts(archived,prior,rev,named)
                    except (KeyError,TypeError,ValueError) as error:
                        raise CaseError(f"历史付款底稿与本版所引的付款依据不符。{error}",409) from error
                    if match["evidence"]!=citations:
                        raise CaseError("历史付款引文清单与签收原版应引用的完整字段不符。",409)
                    refs.update(named)
                source = FieldSources.from_graph(db,self.files/prior,prior,rev,report_hash,archived,refs,check_text=True)
                sources.append((source,signoff_hash))
        for source,_ in sources:
            try:
                source.read_files()
            except SourceFileError as error:
                raise PaymentSourceError(source.case_id,source.revision,source.facts.values(),error) from error
        return sources

    def guard_payment_approval(self, db, case_id, revision, sources):
        if not sources:
            raise CaseError("付款底稿状态已更新，请重新打开并核对原件。",409)
        for source,signoff_hash in sources:
            try:
                source.guard(db)
            except SourceFileError as error:
                raise PaymentSourceError(source.case_id,source.revision,source.facts.values(),error) from error
            payment_index.checked_visibility(db,source.case_id,{"facts":source.facts.values()})
            if signoff_hash:
                _,decision = self.signed_source(db,case_id,source.case_id,source.revision)
                if hashlib.sha256(canonical(decision)).hexdigest()!=signoff_hash:
                    raise CaseError("核对付款原件期间历史签收决定发生变化。",409)
        count = sum(len(source.files) for source,_ in sources)
        event(db,case_id,"payment_sources",f"通过前核对 R{revision} 与 {len(sources)-1} 份历史签收底稿，共 {count} 个原件及页图文件。")

    def recheck_approval(self, db, case_id, revision, signoff, *, peer=False, payment_sources=None):
        row = db.execute("SELECT r.content,r.hash,c.* FROM reports r JOIN cases c ON c.id=r.case_id WHERE r.case_id=? AND r.rev=?",(case_id,revision)).fetchone()
        if not row or hashlib.sha256(row["content"].encode()).hexdigest()!=row["hash"]:
            raise CaseError("待签收底稿与留存的版本摘要不符。",409)
        paper = json.loads(row["content"])
        def page_text(doc,page):
            page_row = db.execute("SELECT text FROM pages WHERE case_id=? AND doc=? AND number=?",(case_id,doc,page)).fetchone()
            return page_row[0] if page_row else None
        def page_layout(doc, page):
            return stored_page_layout(db,case_id,doc,page)
        instruction_json = row["payment_request"] if "payment_request" in row.keys() else None
        if instruction_json or paper["policy"].get("profile")==payment_instructions.PROFILE:
            try:
                instruction=json.loads(instruction_json or "null")
                if not instruction:
                    raise ValueError("付款申请原记录缺失。")
                payment_instructions.verify(paper["graph"],instruction,paper["policy"]["version"],signing=True,
                                            findings=paper["findings"],read_text=page_text,read_layout=page_layout)
                if not payment_instructions.balanced(instruction):
                    raise ValueError("申请总额与收款行合计不符，请退回更正。")
            except (ValueError,KeyError,TypeError) as error:
                raise CaseError(str(error),409) from error
        if (any(f.get("quality_comparison") or f.get("payment_quality") or f.get("reading_caveats") for f in paper["findings"]) or
                paper["policy"].get("payment_quality") in (payment_quality.FIRST_FORMAT,payment_quality.BASIS_FORMAT,payment_quality.OPEN_FORMAT) and
                any(f["rule"]=="H02" for f in paper["findings"])):
            try:
                payment_quality.verify(paper,page_text,read_layout=page_layout,signing=True)
            except (ValueError,KeyError,TypeError) as error:
                raise CaseError(f"签收前核对合同与验收单限值失败。{error}",409) from error
        checks_conclusions = "conclusions.py" in paper["policy"].get("code_sha256", {})
        if checks_conclusions or paper["policy"].get("payment_execution") or any(f["rule"] in ("B04","B05","H04","H05","H06") for f in paper["findings"]):
            try:
                payment_execution.verify(paper,page_text,signing=True,read_layout=page_layout)
            except (KeyError,TypeError,ValueError) as error:
                raise CaseError(f"签收前核对扣款凭证失败。{error}",409) from error
            try:
                measurement_spacing.verify(paper,page_text,read_layout=page_layout,signing=True)
            except (KeyError,TypeError,ValueError) as error:
                raise CaseError(f"签收前核对验收数值失败。{error}",409) from error
            try:
                party_readings.verify(paper,page_text,signing=True,read_layout=page_layout)
                receipt_parties.verify(paper,page_text,page_layout)
            except (KeyError,TypeError,ValueError) as error:
                raise CaseError(f"签收前核对主体原行失败。{error}",409) from error
            try:
                installment_counts.verify(paper,page_text,signing=True,read_layout=page_layout)
            except (KeyError,TypeError,ValueError) as error:
                raise CaseError(f"签收前核对合同分期总述失败。{error}",409) from error
            try:
                references = (f["retest_reference"] for f in paper["findings"] if f.get("retest_reference"))
                retest_reference.verify_positions(paper["graph"], references, page_layout)
                retest_reference.guard_prior_signoff(paper,page_text)
            except (KeyError,TypeError,ValueError) as error:
                raise CaseError(f"签收前核对回单所据初验与复验失败。{error}",409) from error
            try:
                inspection_use.verify(paper,page_text,signing=True,read_layout=page_layout)
            except (KeyError,TypeError,ValueError) as error:
                raise CaseError(f"签收前核对验收单付款用途失败。{error}",409) from error
        try:
            advance_guarantee.verify(paper,page_text,signing=True,read_layout=page_layout)
        except (KeyError,TypeError,ValueError) as error:
            raise CaseError(f"签收前核对预付款保函失败。{error}",409) from error
        if (checks_conclusions or paper["policy"].get("warranty_checks") or any(
                f["rule"]=="H07" or "warranty_difference" in f or f.get("warranty_check") for f in paper["findings"])):
            try:
                verify_warranty(paper,page_text,signing=True,submitted=row["created"],read_layout=page_layout)
            except (KeyError,TypeError,ValueError) as error:
                raise CaseError(f"签收前核对质保依据失败。{error}",409) from error
        if checks_conclusions:
            try:
                verify_result(paper)
                verify_quality_numbers(paper,page_text)
                try:
                    verify_performance(paper,signing=True)
                    verify_order_evidence(paper)
                    verify_quality_references(paper, page_text, signing=True)
                    verify_delegation_sources(paper, page_text, signing=True)
                    verify_addendum_sources(paper, page_text, signing=True)
                    verify_acceptance_authority(paper,page_text,signing=True,read_layout=page_layout)
                    verify_receipt_packets(paper,page_text,signing=True)
                    verify_stage_payments(paper,page_text,signing=True)
                    verify_equipment_models(paper,page_text,signing=True)
                    verify_delivery_batches(paper,page_text,signing=True,read_layout=page_layout)
                    verify_contract_effect(paper,page_text,signing=True,read_layout=page_layout)
                    verify_payment_windows(paper,page_text,signing=True)
                    verify_reservations(paper,page_text,signing=True)
                    verify_inspection(paper,page_text,signing=True,read_layout=page_layout)
                    verify_payment_acceptance(paper,page_text,signing=True)
                    verify_prior_installment(paper,page_text,submitted=row["created"],signing=True)
                    verify_payment_releases(paper,page_text,submitted=row["created"])
                    verify_repair_completion(paper,page_text,signing=True)
                    verify_reinspection_wait(paper,page_text,signing=True)
                    verify_contract_folios(paper,page_text,signing=True,read_layout=page_layout)
                    verify_invoice_conditions(paper,page_text,signing=True)
                    inspected = [*paper["graph"].get("quality_addenda",{}).get("pages",[]),
                                 *paper["graph"].get("acceptance_authority_sources",{}).get("pages",[]),
                                 *paper["graph"].get("acceptance_authority_sources",{}).get("bank_pages",[]),
                                 *paper["graph"].get("delivery_batch_sources",{}).get("pages",[]),
                                 *paper["graph"].get("contract_effect_sources",{}).get("pages",[]),
                                 *paper["graph"].get("warranty_sources",{}).get("pages",[]),
                                 *paper["graph"].get("payment_window_sources",{}).get("pages",[]),
                                 *paper["graph"].get("acceptance_reservation_sources",{}).get("pages",[])]
                    inspected.extend(paper["graph"].get("stage_payment_sources",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("payment_release_sources",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("warranty_sources",{}).get("register_pages",[]))
                    inspected.extend(paper["graph"].get("repair_completion_sources",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("contract_folio_sources",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("reinspection_wait_sources",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("invoice_receipt_sources",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("quality_addenda",{}).get("payments",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("prior_installment_sources",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get(advance_guarantee.KEY,{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("payment_acceptance_sources",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("inspection_coverage_sources",{}).get("pages",[]))
                    inspected.extend(paper["graph"].get("equipment_model_sources",{}).get("pages",[]))
                    inspected.extend(page for packet in paper["graph"].get("receipt_packet_sources",{}).get("packets",[]) for page in packet["pages"])
                    for page in inspected:
                        layer = db.execute("SELECT layer FROM pages WHERE case_id=? AND doc=? AND number=?",
                                           (case_id,page["doc"],page["page"])).fetchone()
                        if not layer or (json.loads(layer[0] or "{}").get("clause_text_only") is True)!=page["text_only"]:
                            raise ValueError("履约依据页内影像或附注的分页记录与底稿不符。")
                except ValueError as error:
                    raise CaseError(str(error), 409) from error
            except (KeyError,TypeError,ValueError) as error:
                raise CaseError("本版审计建议与逐项发现不一致，请核对所据底稿。",409) from error
        graph = paper["graph"]
        changed = any(f.get("quality_change") or f.get("payment_change") for f in paper["findings"])
        named_acceptance = any(f.get("acceptance_authority") for f in paper["findings"])
        batches = any(f.get("batch_acceptance") for f in paper["findings"])
        reservations_checked = any(f.get("acceptance_reservations") for f in paper["findings"])
        contract_comments_checked = any(f.get("contract_comments") for f in paper["findings"])
        comments_checked = any(f.get("acceptance_comments") for f in paper["findings"])
        windows_checked = any(f.get("payment_window") for f in paper["findings"])
        warranty_checked = any(f.get("warranty_check") for f in paper["findings"])
        effect_checked = any(f.get("effect_review") for f in paper["findings"])
        purpose_checked = any(f.get(signature_purposes.KEY) for f in paper["findings"])
        chronology = any(f.get("date_checks") for f in paper["findings"])
        invoice_terms_checked = any(f.get("invoice_receipt") for f in paper["findings"])
        guarantee_checked = any(f.get("advance_guarantee") for f in paper["findings"])
        model_checked = any(f.get("equipment_models") for f in paper["findings"])
        execution_checked = any(f.get("execution_basis") for f in paper["findings"])
        bank_roles = any(f.get(receipt_parties.KEY) for f in paper["findings"])
        bank_sources_checked = bank_roles or any(f.get("payment_acceptance") or f.get("retest_reference") for f in paper["findings"])
        inspection_checked = any(f.get("inspection_coverage") for f in paper["findings"])
        folios_checked = any(f.get("contract_folios") or f.get("installment_count") for f in paper["findings"])
        multi_transfers = any(f.get("stage_payments") for f in paper["findings"])
        packets_checked = bool(graph.get("receipt_packet_sources",{}).get("packets")) and any(f["rule"]=="H02" for f in paper["findings"])
        expense_checked=bool(graph.get(payment_expense_period.KEY,{}).get("pages"))
        period_checked = any(m.KEY in graph for m in (payment_service_period,payment_planned_date,payment_delivery_scope,payment_fee_acceptance))
        if graph.get("profile")!=BANK and (period_checked or expense_checked or contract_comments_checked or comments_checked or folios_checked or changed or named_acceptance or chronology or batches or packets_checked or multi_transfers or invoice_terms_checked or guarantee_checked or model_checked or inspection_checked or bank_sources_checked or purpose_checked or execution_checked or effect_checked or warranty_checked or windows_checked or reservations_checked or any(f.get("delegations") for f in paper["findings"])):
            if not payment_sources or len(payment_sources)!=1:
                raise CaseError("签收前需重新核对合同及所据履约附件原件。",409)
            source = payment_sources[0][0]
            if (source.case_id,source.revision,source.report_hash)!=(case_id,revision,row["hash"]):
                raise CaseError("履约原件所据的签收版已变化。",409)
            if period_checked and not isinstance(source,ContractDateSources):
                raise CaseError("签收前需重新核对费用服务期所据的合同原页。",409)
            source.guard(db)
            if any(f["rule"]=="F14" for f in paper["findings"]):
                event(db,case_id,"fee_acceptance_sources",f"签收前核对 R{revision} 本次费用的验收项目、签认和所引原页。")
            if payment_delivery_scope.KEY in graph:
                event(db,case_id,"delivery_scope_sources",f"签收前核对 R{revision} 各项费用的发票原行、合同及交付范围附件。")
            if payment_planned_date.KEY in graph:
                event(db,case_id,"planned_date_sources",f"签收前核对 R{revision} 计划付款日的提单、合同期限和起算凭证。")
            if payment_service_period.KEY in graph:
                event(db,case_id,"service_period_sources",f"签收前核对 R{revision} 费用服务期所据合同原件、页图及字段引文。")
            if expense_checked:
                event(db,case_id,"expense_period_sources",f"签收前核对 R{revision} 费用期间检查的发票原件、页图和发生日原行。")
            if purpose_checked:
                event(db,case_id,"signature_purpose_sources",f"签收前核对 R{revision} 签名原因所据的 PDF 原件和签署范围。")
            if bank_roles:
                event(db,case_id,"bank_party_sources",f"签收前核对 R{revision} 的回单户名、模型字段分类及所引原件和页图。")
            if execution_checked:
                event(db,case_id,"payment_execution_sources",f"签收前核对 R{revision} 的付款凭证原件、页图和说明所据原行。")
            if guarantee_checked:
                event(db,case_id,"advance_guarantee_sources",f"签收前核对 R{revision} 的预付款条款、保函、签收及付款原件。")
            if invoice_terms_checked:
                event(db,case_id,"invoice_receipt_sources",f"签收前核对 R{revision} 的合同收票条款、发票原件、买方签收及付款回单。")
            if folios_checked:
                event(db,case_id,"contract_folio_sources",f"签收前核对 R{revision} 的合同正文、付款续页及逐行引文。")
            if model_checked:
                event(db,case_id,"equipment_model_sources",f"签收前核对 R{revision} 的约定型号、实收型号及原件。")
            if multi_transfers:
                event(db,case_id,"stage_payment_sources",f"签收前核对 R{revision} 的本期约定、分笔银行回单、完整流水及原页。")
            if packets_checked:
                event(db,case_id,"receipt_packet_sources",f"签收前核对 R{revision} 验收合订件的原文件、单号与逐页归属。")
            if contract_comments_checked:
                event(db,case_id,"contract_word_reviews",f"签收前核对 R{revision} 的合同 Word 原件、付款条款所选文字及受影响的款项。")
            if comments_checked:
                event(db,case_id,"acceptance_word_reviews",f"签收前核对 R{revision} 的 Word 验收原件、审阅批注及正文位置。")
            if reservations_checked:
                event(db,case_id,"acceptance_reservation_sources",f"签收前核对 R{revision} 验收范围、保留意见及所据原件。")
            if windows_checked:
                event(db,case_id,"payment_window_sources",f"签收前核对 R{revision} 的期次时限、实际履约日和付款原件。")
            if warranty_checked:
                event(db,case_id,"warranty_sources",f"签收前核对 R{revision} 的质保约定、履约确认及付款所据原件。")
            if effect_checked:
                event(db,case_id,"contract_effect_sources",f"签收前核对 R{revision} 的合同原件、附加生效条件所据原页和签认依据。")
            if batches:
                event(db,case_id,"delivery_batch_sources",f"签收前核对 R{revision} 的合同分批明细、各批验收原件及相关页图，共 {len(source.files)} 个文件。")
            if chronology:
                event(db,case_id,"contract_date_sources",f"签收前核对 R{revision} 的合同、履约或付款日期及相关原页，共 {len(source.files)} 个文件。")
            if named_acceptance:
                event(db,case_id,"acceptance_signature_sources",f"签收前核对 R{revision} 的具名条款、验收签字及相关页图，共 {len(source.files)} 个文件。")
            if changed:
                event(db,case_id,"addendum_sources",f"签收前核对 R{revision} 合同、补充协议、验收原件和相关页图，共 {len(source.files)} 个文件。")
            elif not period_checked and not expense_checked and not bank_roles and not contract_comments_checked and not comments_checked and not folios_checked and not named_acceptance and not chronology and not batches and not packets_checked and not multi_transfers and not execution_checked and not effect_checked and not warranty_checked and not windows_checked and not reservations_checked and not invoice_terms_checked and not guarantee_checked:
                event(db,case_id,"mandate_sources",f"签收前核对 R{revision} 的合同签字、委托书及相关页图，共 {len(source.files)} 个文件。")
        if graph.get("profile") == PERFORMANCE:
            return None
        if graph.get("profile",paper["policy"].get("profile")) != BANK:
            check_legacy_masks(graph,case_id,revision,peer)
            keys = sorted({edge["to"] for edge in invoice_number_edges(graph)})
            if keys:
                self.reconcile_invoice_index(db,case_id)
            current = indexed_invoices(db,case_id,keys)
            combined = paper["policy"].get("invoice_lookup")==INVOICE_LOOKUP
            self.verify_invoice_sources(db,current,include_identity=combined)
            previous = graph.get("prior_invoices",[])
            if combined:
                current = screen(lookup_numbers(graph),current)
                changes = invoice_differences(actionables(previous),actionables(current))
            else:
                changes = invoice_differences(previous,current)
            if changes:
                raise InvoiceHistoryChanged(changes,peer)
            return invoice_approval_receipt(graph,current,revision,row["hash"],signoff)
        self.recheck_payment_history(db,case_id,revision,paper,peer)
        self.guard_payment_approval(db,case_id,revision,payment_sources)

    def recheck_payment_history(self, db, case_id, revision, paper, peer):
        graph = paper["graph"]
        signature,marked = self.reconcile_payment(db,case_id,revision,paper)
        current_method = graph.get("transfer_references",{}).get("format")==PAYMENT_REFERENCE_FORMAT
        if marked and not current_method and (signature["reference"] or
                any(f["rule"]=="B05" and f["status"]=="ok" for f in paper["findings"])):
            raise payment_index.LegacyPartialTransfer(case_id,revision,marked,peer)
        installment = signature["installment"]
        if not signature["reference"] and not (installment["requested"] and installment["key"]):
            return
        self.reconcile_signed_payments(db,case_id)
        previous = paper["graph"].get("payment_history", {})
        now = stamp()
        current = self.payment_matches(db,case_id,signature,now)
        def keys(history):
            return [(m["kind"],m["case_id"],m["rev"],m["report_hash"],m["decision"],m["signed_at"])
                    for m in history.get("matches", [])]
        changed = previous.get("counts", {"same":0,"full":0}) != current["counts"] or keys(previous) != keys(current)
        if installment["key"] and installment["requested"]:
            prior = previous.get("installments",{"count":0,"matches":[]})
            latest = self.installment_matches(db,case_id,installment["key"],now)
            if not current_method and prior.get("calculation",{}).get("state")=="calculated":
                for match in prior["matches"]:
                    source_id,rev = match["case_id"],match["rev"]
                    raw,_ = self.signed_source(db,case_id,source_id,rev)
                    fields = payment_index.checked_references(db,source_id,json.loads(raw))
                    if fields:
                        raise payment_index.LegacyPartialTransfer(source_id,rev,fields,peer,historical=True)
            def pins(window):
                return [(m["case_id"],m["rev"],m["report_hash"],m["signed_at"]) for m in window["matches"]]
            changed = changed or latest["count"]!=prior["count"] or pins(latest)!=pins(prior)
        if changed:
            if peer:
                raise CaseError("底稿生成后出现了新的已签收付款线索。请退回补件，沿用原件提交重审并核对最新付款记录。", 409)
            raise CaseError("底稿生成后出现了新的已签收付款线索。请在执行记录中选择「保留此版并重新审计」，核对最新凭证后再通过。", 409)

    def prepare_signoff(self, db, signoff, source_rev, *, peer=False, payment_sources=None):
        case_id=signoff["case_id"]
        row=db.execute("""SELECT r.content,r.hash,c.payment_request FROM reports r JOIN cases c ON c.id=r.case_id
            WHERE r.case_id=? AND r.rev=? AND (c.payment_request IS NOT NULL OR c.profile=?)""",
                       (case_id,source_rev,payment_instructions.PROFILE)).fetchone()
        if row:
            paper = json.loads(row["content"])
            docs = case_documents(db, case_id)
            if mail_files.has_source(paper, docs):
                folder = self.files / case_id
                mail_files.check(paper, docs, lambda sha:mail_files.read_saved(folder,sha),
                                 lambda d:mail_files.read_leaf(folder,d))
        source = payment_sources[0][0] if payment_sources else None
        if isinstance(source,ContractDateSources) and (not row or
                (source.case_id,source.revision,source.report_hash) != (case_id,source_rev,row["hash"])):
            raise CaseError("费用服务期所据底稿已变化，请重新核对原页。",409)
        if signoff["decision"] != "approve" and (isinstance(source,ContractDateSources) or
                row and has_contract_dates(json.loads(row["content"]),json.loads(row["payment_request"] or "null"))):
            if not isinstance(source,ContractDateSources):
                raise CaseError("签收前需重新核对费用服务期所据的合同原页。",409)
            source.guard(db)
            paper=json.loads(row["content"])
            markers=paper["graph"]
            if any(f["rule"]=="F14" for f in paper["findings"]):
                event(db,case_id,"fee_acceptance_sources",f"签收前核对 R{source_rev} 本次费用的验收项目、签认和所引原页。")
            if payment_delivery_scope.KEY in markers:
                event(db,case_id,"delivery_scope_sources",f"签收前核对 R{source_rev} 各项费用的发票原行、合同及交付范围附件。")
            if payment_planned_date.KEY in markers:
                event(db,case_id,"planned_date_sources",f"签收前核对 R{source_rev} 计划付款日的提单、合同期限和起算凭证。")
            if payment_service_period.KEY in markers:
                event(db,case_id,"service_period_sources",f"签收前核对 R{source_rev} 费用服务期所据合同原件、页图及字段引文。")
        if signoff["decision"] in ("approve","return"):
            if row and row["payment_request"] is not None:
                log=payment_review_log.archive(db,case_id,source_rev,row["hash"])
                try:
                    paper=json.loads(row["content"])
                    cited=payment_review_log.verify_archive(log,paper,source_rev,row["hash"],approved=signoff["decision"]=="approve",
                                                            workspace=signoff["workspace"],read_mail=lambda sha:mail_files.read_saved(self.files/case_id,sha),
                                                            read_image=lambda d,n:(self.files/case_id/d/f"{n}.jpg").read_bytes())
                    if cited:
                        payment_review_sources.verify_files(db,self.files/case_id,case_id,paper["graph"],cited)
                except (ValueError,KeyError,TypeError) as exc:
                    raise CaseError(str(exc),409) from exc
                signoff={**signoff,"review_log_hash":hashlib.sha256(encode(log).encode()).hexdigest()}
        if signoff["decision"]=="approve":
            receipt = self.recheck_approval(db,signoff["case_id"],source_rev,signoff,peer=peer,payment_sources=payment_sources)
            if receipt is not None:
                raw = encode(receipt)
                return {**signoff,"invoice_check_hash":hashlib.sha256(raw.encode()).hexdigest()},raw
        return signoff,None

    @staticmethod
    def save_signoff(db, signoff, raw):
        db.execute("""INSERT INTO signoffs(case_id,rev,decision,reviewer,note,time,actor,invoice_check_hash,invoice_check,review_log_hash)
                      VALUES(:case_id,:rev,:decision,:reviewer,:note,:time,:actor,:invoice_check_hash,:raw,:review_log_hash)""",
                   {**signoff,"invoice_check_hash":signoff.get("invoice_check_hash"),"raw":raw,"review_log_hash":signoff.get("review_log_hash")})

    def rerun(self, case_id, revision, actor=None):
        with self.connect(True) as db:
            workspace = authorize_case_write(db, case_id, actor)
            admit(db, workspace, self.limits)
            result = db.execute("""UPDATE cases SET status='queued',stage='queued',progress=0,error=NULL,
                                message='等待重新执行审计',updated=? WHERE id=? AND status='ready' AND rev=?""",
                                (stamp(), case_id, revision))
            if result.rowcount != 1:
                raise CaseError("仅可对当前待验收底稿重新执行程序。", 409)
            event(db, case_id, "queued", f"基于 R{revision} 的已保存提取记录重新建图并审计。")

    def require_case(self, case_id, workspace, submitter=None):
        with self.connect() as db:
            row = db.execute("SELECT submitter FROM cases WHERE id=? AND workspace=?", (case_id, workspace)).fetchone()
        if not row or (submitter is not None and row["submitter"] != submitter):
            raise CaseError("未找到该审计任务。", 404)

    def summary(self, workspace="local", submitter=None):
        with self.connect() as db:
            rows = db.execute("""SELECT c.id,c.title,c.profile,c.created,c.updated,c.status,c.stage,c.progress,c.message,c.rev,
                              (SELECT count(*) FROM docs WHERE case_id=c.id) AS files,
                              json_extract(r.content,'$.result.verdict') AS verdict, s.decision AS decision, c.submitter_name
                              FROM cases c LEFT JOIN reports r ON r.case_id=c.id AND r.rev=c.rev
                              LEFT JOIN signoffs s ON s.case_id=c.id AND s.rev=c.rev
                              WHERE c.workspace=? AND (? IS NULL OR c.submitter=?) ORDER BY c.created DESC,c.id""",
                              (workspace,submitter,submitter))
            return [dict(row) for row in rows]

    @staticmethod
    def returned_case(db, parent, rev, workspace, owner):
        case = db.execute("""SELECT c.id,c.title,c.profile,c.status,c.rev,s.decision,r.hash FROM cases c
                             LEFT JOIN signoffs s ON s.case_id=c.id AND s.rev=c.rev
                             LEFT JOIN reports r ON r.case_id=c.id AND r.rev=c.rev
                             WHERE c.id=? AND c.workspace=? AND (? IS NULL OR c.submitter=?)""",
                          (parent, workspace, owner, owner)).fetchone()
        if not case:
            raise CaseError("未找到该审计任务。", 404)
        if case["status"] != "closed" or case["rev"] != rev or case["decision"] != "return":
            raise CaseError("请从已签收为「退回补件」的底稿版本发起补件。", 409)
        return case

    def supplement_input(self, parent, rev, workspace, actor, *, with_request=False):
        with self.connect() as db:
            db.execute("BEGIN")
            role = authorize_write(db, workspace, actor)
            source = self.returned_case(db, parent, rev, workspace, actor if role == "employee" else None)
            data = db.execute("SELECT content FROM reports WHERE case_id=? AND rev=?", (parent, rev)).fetchone()[0].encode()
            if hashlib.sha256(data).hexdigest() != source["hash"]:
                raise CaseError("前案底稿与签收版本的摘要不符。", 409)
            graph = json.loads(data)["graph"]
            inputs = (source["profile"], graph["documents"])
            return (*inputs, graph.get("payment_request")) if with_request else inputs

    @staticmethod
    def checked_replies(row,child,parent):
        raw,pin=row["point_replies"],row["point_reply_hash"]
        if raw is None and pin is None:
            return []
        try:
            replies=json.loads(raw)
            if not isinstance(replies,list) or not replies or reply_hash(child,parent,row["signoff_hash"],replies)!=pin:
                raise ValueError
        except (TypeError,ValueError) as error:
            raise CaseError("逐项回复与员工提交时的记录不符。",409) from error
        return replies

    def supplement_record(self, current):
        with self.connect() as db:
            db.execute("BEGIN")
            row = db.execute("SELECT * FROM case_supplements WHERE child=?", (current["case_id"],)).fetchone()
            if not row:
                if (current["graph"].get("payment_request") or {}).get("allocation_links"):
                    raise CaseError("补件分配缺少所据的退回签收记录。",409)
                return None
            data, signoff = self.signed_source(db, row["child"], row["parent"], row["parent_rev"])
            if source_hashes(data, signoff) != (row["parent_hash"], row["signoff_hash"]):
                raise CaseError("前案底稿或签收意见与补件受理时的摘要不符，已停止生成补件底稿。", 409)
            return compare_return(current, json.loads(data), signoff, row["parent_hash"],
                                  json.loads(row["retained"]),row["note"],self.checked_replies(row,row["child"],row["parent"]))

    def detail(self, case_id, owner=None, *, with_progress=False, with_actions=False, with_return_questions=False,
               with_run_events=False):
        with self.connect() as db:
            db.execute("BEGIN")
            case = db.execute("""SELECT id,title,profile,workspace,submitter,submitter_name,submitter_department,payment_request,
                               created,updated,status,stage,progress,message,error,rev
                               FROM cases WHERE id=? AND (? IS NULL OR submitter=?)""", (case_id, owner, owner)).fetchone()
            if not case:
                raise CaseError("未找到该审计任务。", 404)
            detail = dict(case)
            if detail["payment_request"]:
                detail["payment_request"] = json.loads(detail["payment_request"])
            detail["documents"] = case_documents(db, case_id)
            if with_progress:
                detail["page_progress"] = checkpoints(db, case, detail["documents"])
                if case["status"] in {"queued","running"} and self.waiting_for_write.is_set():
                    detail["waiting_for_database"] = True
            detail["events"] = []
            for event_row in db.execute("SELECT seq,time,stage,message,run_snapshot FROM events WHERE case_id=? ORDER BY seq",(case_id,)):
                entry = dict(event_row)
                snapshot = entry.pop("run_snapshot")
                if with_run_events and owner is None and snapshot:
                    entry["run"] = json.loads(snapshot)
                detail["events"].append(entry)
            detail["revisions"] = [dict(row) for row in db.execute("SELECT rev,created,hash FROM reports WHERE case_id=? ORDER BY rev DESC", (case_id,))]
            detail["decisions"] = []
            employee_payment = owner is not None and bool(detail["payment_request"])
            for row in db.execute("""SELECT s.rev,s.decision,s.reviewer,s.actor,s.note,s.time,s.invoice_check_hash,s.review_log_hash,f.return_items_hash
                                    FROM signoffs s LEFT JOIN case_referrals f ON f.case_id=s.case_id AND f.resolved_rev=s.rev
                                    WHERE s.case_id=? ORDER BY s.rev""",(case_id,)):
                decision = dict(row)
                return_hash=decision.pop("return_items_hash")
                if not decision["invoice_check_hash"] or owner is not None:
                    del decision["invoice_check_hash"]
                if not decision["review_log_hash"] or owner is not None:
                    del decision["review_log_hash"]
                if employee_payment and row["decision"]=="escalate":
                    decision.pop("note")
                    decision.pop("actor")
                employee_outcome = employee_payment and with_return_questions and row["decision"] in ("return","approve")
                if employee_outcome or row["decision"]=="return" and (row["review_log_hash"] or return_hash):
                    raw,signed=self.signed_version(db,case_id,row["rev"])
                    if "return_target" in signed:
                        target=signed["return_target"]
                        if with_return_questions and target.get("kind")==peer_payment_returns.ITEMS:
                            decision["return_items"]=target["items"]
                        else:
                            decision["return_target"]=target
                    if return_hash:
                        if owner is None:
                            decision["return_items_sha256"]=signed["return_items_sha256"]
                        if with_return_questions:
                            decision["return_items"]=json.loads(raw)["peer_review"]["return_items"]
                    if row["decision"]=="return" and with_return_questions and (employee_payment or decision.get("return_items") or (decision.get("return_target") or {}).get("expense")):
                        decision["return_basis"],decision["return_signoff"]=source_hashes(raw,signed)
                detail["decisions"].append(decision)
            if with_actions:
                detail["attestations"] = [source_row(row) for row in db.execute("""SELECT seq,rev,fact,decision,reviewer,actor,note,time,source_check
                            FROM attestations WHERE case_id=? ORDER BY seq""", (case_id,))]
                detail["amendments"] = self.amendment_rows(db,case_id)
            detail["referrals"] = [dict(row) for row in db.execute("""SELECT rev,report_hash,signoff_hash,resolved_rev,origin
                                             FROM case_referrals WHERE case_id=? ORDER BY rev""", (case_id,))]
            family = (case_id, case["workspace"], owner, owner)
            parent = db.execute("""SELECT c.id,c.title,s.parent_rev AS rev,s.note,s.retained,s.parent_hash,s.signoff_hash,s.point_replies,s.point_reply_hash FROM case_supplements s
                        JOIN cases c ON c.id=s.parent WHERE s.child=? AND c.workspace=? AND (? IS NULL OR c.submitter=?)""", family).fetchone()
            detail["supplement_of"] = {**dict(parent), "retained": json.loads(parent["retained"])} if parent else None
            if parent:
                if with_return_questions and (detail["payment_request"] or {}).get("allocation_links"):
                    data,signed=self.signed_source(db,case_id,parent["id"],parent["rev"])
                    if source_hashes(data,signed)!=(parent["parent_hash"],parent["signoff_hash"]):
                        raise CaseError("补件分配所据的前案签收摘要不符。",409)
                    try:
                        links=declared_allocations(detail["payment_request"],json.loads(data),signed,parent["parent_hash"])
                    except ValueError as error:
                        raise CaseError(str(error),409) from error
                    detail["submitted_allocations"]=[v["declaration"] for v in links.values()]
                replies=self.checked_replies(parent,case_id,parent["id"])
                if replies:
                    detail["supplement_of"]["point_replies"]=replies
                    if with_return_questions:
                        data,signed=self.signed_source(db,case_id,parent["id"],parent["rev"])
                        if source_hashes(data,signed)!=(parent["parent_hash"],parent["signoff_hash"]):
                            raise CaseError("逐项补件所据的前案签收摘要不符。",409)
                        target=signed.get("return_target") or {}
                        if target.get("kind")=="mail_lines":
                            detail["submitted_mail_question"]=target
                        else:
                            detail["submitted_questions"]=observations(target)
                else:
                    del detail["supplement_of"]["point_replies"],detail["supplement_of"]["point_reply_hash"]
            detail["supplements"] = [dict(r) for r in db.execute("""SELECT c.id,c.title,c.rev,c.status,c.progress,c.created,s.parent_rev,d.decision,
                        EXISTS(SELECT 1 FROM case_supplements f JOIN cases next ON next.id=f.child
                               WHERE f.parent=c.id AND f.parent_rev=c.rev AND next.workspace=c.workspace
                               AND next.submitter=c.submitter) AS has_supplement
                        FROM case_supplements s JOIN cases c ON c.id=s.child
                        LEFT JOIN signoffs d ON d.case_id=c.id AND d.rev=c.rev
                        WHERE s.parent=? AND c.workspace=? AND (? IS NULL OR c.submitter=?)
                        ORDER BY c.created,c.id""", family)]
            return detail

    def report(self, case_id, rev):
        with self.connect() as db:
            db.execute("BEGIN")
            row = db.execute("SELECT content,hash,created FROM reports WHERE case_id=? AND rev=?", (case_id, rev)).fetchone()
            if not row:
                raise CaseError("未找到该版本底稿。", 404)
            if hashlib.sha256(row["content"].encode()).hexdigest() != row["hash"]:
                raise CaseError("底稿内容与该版本留存的摘要不符。", 409)
            report = json.loads(row["content"])
            referral = db.execute("SELECT resolved_rev FROM case_referrals WHERE case_id=? AND (rev=? OR resolved_rev=?)",
                                  (case_id,rev,rev)).fetchone()
            if "peer_review" in report and (not referral or referral["resolved_rev"] != rev):
                raise CaseError("复核签收版缺少对应的转交记录。",409)
            if referral:
                self.signed_version(db,case_id,rev)
            result = {"rev": rev, "sha256": row["hash"], "created": row["created"], "report": report}
            action = db.execute("""SELECT invoice_check FROM signoffs WHERE case_id=? AND rev=?
                                 AND (decision='approve' OR review_log_hash IS NOT NULL)""",(case_id,rev)).fetchone()
            if action:
                if not referral:
                    self.signed_version(db,case_id,rev)
                if action["invoice_check"] is not None:
                    result["invoice_approval"] = json.loads(action["invoice_check"])
            return result

    def attestations(self, case_id):
        with self.connect() as db:
            return {row["fact"]:source_row(row) for row in db.execute("SELECT fact,decision,reviewer,actor,note,time,rev,source_check FROM attestations WHERE case_id=? ORDER BY seq", (case_id,))}

    def amendments(self, case_id):
        with self.connect() as db:
            return self.amendment_rows(db,case_id)

    @staticmethod
    def amendment_rows(db, case_id):
        return [source_row(row) for row in db.execute("""SELECT target,doc,page,page_hash,field,value,quote,region,
                reviewer,actor,note,time,rev,source_check FROM amendments WHERE case_id=? ORDER BY seq""", (case_id,))]

    def check_field_sources(self, case_id, revision, selected, address, actor, *, visibility=None):
        with self.connect() as db:
            db.execute("BEGIN")
            authorize_case_write(db,case_id,actor)
            sources = FieldSources.prepare(db,self.files/case_id,case_id,revision,selected,address,visibility=visibility)
        sources.read_files()
        return sources

    def check_graph_field_history(self, case_id, revision, graph, selected=None):
        def load_version(rev):
            original = self.report(case_id,rev)
            return original["sha256"],original["report"]
        report = {"case_id":case_id,"graph":graph}
        try:
            return validate_field_actions(report,revision,field_actions(report,revision,selected=selected),load_version)
        except (KeyError, ValueError, TypeError) as exc:
            raise CaseError("人工核图依据与当时的底稿或原页不符，已停止建图。",409) from exc

    def amend(self, case_id, revision, reviewer, note, target, doc, page, field, value, quote, region, actor=None, *, invoice_sources=None):
        sources = self.check_field_sources(case_id,revision,[target] if target is not None else None,(doc,page),actor)
        with self.connect(True) as db:
            workspace = authorize_case_write(db, case_id, actor)
            admit(db, workspace, self.limits)
            case = db.execute("SELECT status,rev FROM cases WHERE id=?", (case_id,)).fetchone()
            if not case or case["status"] != "ready" or case["rev"] != revision:
                raise CaseError("请对当前待验收底稿进行更正或补录。", 409)
            if invoice_sources:
                invoice_sources.guard(db)
            sources.guard(db)
            receipt = sources.receipt(doc,page,"add" if target is None else "correct")
            if target is None:
                target = f"{doc}/p{page}/h{uuid.uuid4().hex[:12]}"
            now = stamp()
            encoded = encode(receipt)
            db.execute("""INSERT INTO amendments(case_id,rev,target,doc,page,page_hash,field,value,quote,region,reviewer,note,time,actor,source_check)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                       (case_id, revision, target, doc, page, receipt["page_sha256"], field, value, quote, region, reviewer, note, now,actor,encoded))
            db.execute("INSERT INTO attestations(case_id,rev,fact,decision,reviewer,note,time,actor,source_check) VALUES(?,?,?,'confirm',?,?,?,?,?)",
                       (case_id, revision, target, reviewer, note, now,actor,encoded))
            db.execute("""UPDATE cases SET status='queued',stage='queued',progress=0,
                       message='人工更正已留存，等待重算',updated=? WHERE id=?""", (now, case_id))
            event(db, case_id, "attestation", f"{reviewer} 新增了原页 {doc}/p{page} 的核验记录。")
            return target

    def review(self, case_id, revision, reviewer, note, decision, fact_ids=None, actor=None, *, visibility=None, target=None):
        if target is not None and (decision!="return" or fact_ids is not None):
            raise CaseError("只有退回补件可指定费用行。",400)
        if visibility is not None and (decision!="confirm" or fact_ids is None):
            raise CaseError("请在确认回单引文时记录流水展示范围。",400)
        sources = self.check_field_sources(case_id,revision,fact_ids,None,actor,visibility=visibility) if fact_ids is not None and decision=="confirm" else None
        payment_sources = self.approval_sources(case_id,revision,actor,decision=decision) if fact_ids is None else None
        with self.connect(True) as db:
            workspace = authorize_case_write(db, case_id, actor)
            if fact_ids is not None:
                admit(db, workspace, self.limits)
            case = db.execute("SELECT status,rev,title FROM cases WHERE id=?", (case_id,)).fetchone()
            if not case:
                raise CaseError("未找到该审计任务。", 404)
            if case["status"] != "ready" or case["rev"] != revision:
                raise CaseError("底稿已更新或已验收，请刷新后查看。", 409)
            now = stamp()
            if fact_ids is not None:
                if sources:
                    sources.guard(db)
                    facts = sources.facts
                else:
                    row = db.execute("SELECT content,hash FROM reports WHERE case_id=? AND rev=?", (case_id, revision)).fetchone()
                    if not row or hashlib.sha256(row["content"].encode()).hexdigest() != row["hash"]:
                        raise CaseError("所选底稿与留存的版本摘要不符。",409)
                    facts = {fact["id"]: fact for fact in json.loads(row["content"])["graph"]["facts"]}
                if not fact_ids or len(fact_ids) != len(set(fact_ids)) or set(fact_ids) - set(facts):
                    raise CaseError("待核记录不属于当前底稿。", 400)
                if decision == "confirm" and any(compact(facts[ref]["value"]) not in compact(facts[ref]["quote"]) for ref in fact_ids):
                    raise CaseError("取值与引文不符，请对照原页更正字段。")
                db.executemany("INSERT INTO attestations(case_id,rev,fact,decision,reviewer,note,time,actor,source_check) VALUES(?,?,?,?,?,?,?,?,?)",
                               [(case_id, revision, ref, decision, reviewer, note, now,actor,
                                 encode(sources.confirmation(ref)) if sources else None) for ref in fact_ids])
                db.execute("""UPDATE cases SET status='queued',stage='queued',progress=0,
                           message='人工核图已保存，等待重算',updated=? WHERE id=?""", (now, case_id))
                event(db, case_id, "attestation", f"{reviewer} 核对 {len(fact_ids)} 条引文，已保存意见并提交重算。")
            else:
                signoff = {"case_id":case_id,"workspace":workspace,"title":case["title"],"rev":revision,"decision":decision,
                           "reviewer":reviewer,"note":note,"time":now,"actor":actor}
                signoff,raw = self.prepare_signoff(db,signoff,revision,payment_sources=payment_sources)
                if target is not None:
                    stored=db.execute("SELECT content,hash FROM reports WHERE case_id=? AND rev=?",(case_id,revision)).fetchone()
                    content=stored["content"].encode()
                    if hashlib.sha256(content).hexdigest()!=stored["hash"]:
                        raise CaseError("退回所据底稿与归档摘要不一致。",409)
                    try:
                        log=payment_review_log.archive(db,case_id,revision,stored["hash"])
                        selected=observations_from_log(log,target) if isinstance(target,dict) else []
                        mail_note=mail_note_from_log(log,target) if isinstance(target,dict) else None
                        report=json.loads(content)
                        signoff["return_target"]=return_target(report,stored["hash"],target,selected=selected,mail_note=mail_note)
                        if items:=peer_payment_returns.signed_items(report,signoff):
                            citations=[s for item in items for s in item["sources"]]
                            payment_review_sources.verify_files(db,self.files/case_id,case_id,report["graph"],citations)
                        log["return_target_sha256"]=hashlib.sha256(encode(signoff["return_target"]).encode()).hexdigest()
                        signoff["review_log_hash"]=hashlib.sha256(encode(log).encode()).hexdigest()
                    except (ValueError,KeyError,TypeError) as error:
                        raise CaseError(str(error),409) from error
                self.save_signoff(db,signoff,raw)
                if target is not None:
                    db.execute("INSERT INTO expense_return_targets VALUES(?,?,?,?)",(case_id,revision,
                               encode(signoff["return_target"]),source_hashes(content,signoff)[1]))
                db.execute("UPDATE cases SET status='closed',message='人工验收已归档',updated=? WHERE id=?", (now, case_id))
                if decision == "escalate":
                    content, first = self.signed_version(db, case_id, revision)
                    self.record_referral(db, hashlib.sha256(content).hexdigest(), first, "signoff")
                    event(db, case_id, "in_review", f"{reviewer} 已将底稿 R{revision} 提交复核。")
                else:
                    event(db, case_id, "closed", f"{reviewer} 已验收底稿 R{revision}。")

    @staticmethod
    def record_referral(db, report_hash, first, origin):
        key = (first["case_id"], first["rev"])
        db.execute("""INSERT INTO case_referrals(case_id,rev,report_hash,signoff_hash,origin)
                      VALUES(?,?,?,?,?)""", (*key, report_hash, hashlib.sha256(canonical(first)).hexdigest(), origin))
        db.execute("""UPDATE cases SET status='in_review',stage='in_review',message='已提交复核，等待另一位审计人员签收'
                      WHERE id=? AND rev=? AND status='closed'""", key)

    def resolve_referral(self, case_id, revision, report_hash, signoff_hash, reviewer, note, decision, findings, actor=None, *, return_findings=None):
        payment_sources = self.approval_sources(case_id,revision,actor,peer=True,decision=decision)
        with self.connect(True) as db:
            authorize_case_write(db, case_id, actor)
            referral = db.execute("""SELECT f.*,c.rev AS latest,c.status FROM case_referrals f JOIN cases c ON c.id=f.case_id
                                  WHERE f.case_id=? AND f.rev=?""", (case_id, revision)).fetchone()
            if not referral or (referral["report_hash"],referral["signoff_hash"]) != (report_hash,signoff_hash):
                raise CaseError("待复核版本或转交意见与当前请求不符，请重新打开原底稿。", 409)
            source, first = self.signed_version(db, case_id, revision)
            if source_hashes(source, first) != (report_hash,signoff_hash):
                raise CaseError("原底稿或转交意见与提交复核时的摘要不符。", 409)
            next_rev = revision + 1
            second = {**first, "rev":next_rev, "time":stamp(), "decision":decision, "actor":actor,
                      "reviewer":reviewer, "note":note}
            if not different_reviewers(first,second):
                raise CaseError("请由另一位审计人员复核这份底稿。", 403)
            report = json.loads(source)
            if decision not in ("approve", "return") or not valid_findings(report, findings):
                raise CaseError("请选择复核决定和原底稿中相应的审计发现。", 400)
            if return_findings and decision!="return":
                raise CaseError("只有整单退回时才能给提单人指定补件事项。",400)
            try:
                items=peer_payment_returns.select(report,findings,return_findings)
            except ValueError as error:
                raise CaseError(str(error),400) from error
            if items:
                second["return_items_sha256"]=peer_payment_returns.digest(report_hash,items)
            if referral["resolved_rev"] is not None:
                raw, actual = self.signed_version(db, case_id, next_rev)
                previous = json.loads(raw)
                try:
                    verify_review(previous, source, first, actual)
                except (ValueError, KeyError, TypeError) as exc:
                    raise CaseError("已签收的复核版与原底稿不一致。", 409) from exc
                same=all(actual.get(k)==second.get(k) for k in ("reviewer","actor","decision","note","return_items_sha256"))
                if same and previous["peer_review"]["findings"] == findings:
                    return next_rev
                raise CaseError(f"复核已由 {actual['reviewer']} 完成，请查看 R{next_rev}。", 409)
            if referral["latest"] != revision or referral["status"] != "in_review":
                raise CaseError("此版本已不在待复核队列。", 409)
            second,checked = self.prepare_signoff(db,second,revision,peer=True,payment_sources=payment_sources)
            if items:
                citations=[s for item in items for s in item["sources"]]
                payment_review_sources.verify_files(db,self.files/case_id,case_id,report["graph"],citations)
            try:
                report["peer_review"] = review_record(source, first, second, findings,items)
            except (ValueError, KeyError, TypeError) as exc:
                raise CaseError("原版签收或复核依据不完整，无法生成复核签收版。", 409) from exc
            content = encode(report)
            now = second["time"]
            db.execute("INSERT INTO reports VALUES(?,?,?,?,?)", (case_id, next_rev, now, hashlib.sha256(content.encode()).hexdigest(), content))
            self.save_signoff(db,second,checked)
            db.execute("UPDATE case_referrals SET resolved_rev=?,return_items_hash=? WHERE case_id=? AND rev=?",
                       (next_rev,second.get("return_items_sha256"),case_id,revision))
            self.index_report(db, case_id, next_rev, report)
            db.execute("""UPDATE cases SET rev=?,status='closed',stage='closed',message='复核签收版已归档',updated=? WHERE id=?""",
                       (next_rev, now, case_id))
            event(db, case_id, "closed", f"{reviewer} 完成 R{revision} 复核，签收版 R{next_rev} 已归档。")
            return next_rev
