import fcntl
import logging
import threading

from calculations import FORMAT, normalized
from capacity import job_scope
from config import CaseError, MAX_PAGES, RECHECK_EVIDENCE, SERVER
from controls import additional, conclusion, execute, VERSION
from acceptance_authority import CLAUSE as ACCEPTANCE_CLAUSE, mentions as mentions_acceptance_clause
from delivery_batches import HINT as BATCH_HINT
from contract_changes import LABELS as ADDENDUM_FIELDS, SIGNAL as CHANGE_MENTION
from documents import digest
from payment_workbook import prepare
import contract_folios
import contract_effect
import signer_clock
import payment_execution
import payment_expenses
import payment_categories
import payment_mail_files
import payment_request
import receipt_parties
import signature_purposes
import advance_guarantee
import inspection_use
import payment_quality
import measurement_spacing
import inspection_coverage
import installment_counts
from graph import PRINTED_TITLES, attach_prior_invoices, build_graph, compact, heading_candidates, invoice_number_edges, link_procedures
from payment_releases import submission_day
from model import AUDIT, EXTRACT, VISUAL_CHECK, attach_check, audit_graph, extract_page
from policy import link_sources
from quality_labels import proposed as quality_candidates
from storage import encode


METHODS = {name: (SERVER / name).read_bytes() for name in
           ("advance_guarantee.py", "addendum_execution.py", "addendum_originals.py", "board_execution.py", "original_files.py", "original_preview.py", "original_records.py", "acceptance_authority.py", "acceptance_comments.py", "acceptance_execution.py", "acceptance_originals.py", "contract_comments.py", "acceptance_payments.py", "acceptance_reservations.py", "calculations.py", "capacity.py", "cn_workdays.py", "conclusions.py", "config.py", "contract_calendar.py", "contract_changes.py", "contract_effect.py", "contract_folios.py", "controls.py", "delegation.py", "delivery_batches.py", "documents.py", "equipment_exchanges.py", "equipment_models.py", "field_receipts.py", "field_sources.py", "folio_transcription.py", "graph.py", "guarantee_period.py", "inspection_coverage.py", "inspection_register.py", "inspection_reports.py", "inspection_report_scope.py", "inspection_report_readings.py", "inspection_report_receipts.py", "inspection_receipt_signers.py", "inspection_receipt_mandates.py", "installments.py", "invoice_approval.py", "invoice_comparison.py", "invoice_conditions.py", "invoice_history.py", "invoice_identity.py", "invoice_masks.py", "invoice_proof.py", "jobs.py", "mandate_execution.py", "mandate_originals.py", "measurement_spacing.py", "model.py", "payment_acceptance.py", "payment_execution.py", "payment_identity.py", "payment_expense_period.py", "payment_expenses.py", "payment_categories.py", "payment_delivery_scope.py", "payment_fee_acceptance.py", "payment_receipt_marks.py", "page_pixels.py", "payment_review_log.py", "payment_review_sources.py", "payment_rows.py", "payment_mail.py", "payment_mail_citations.py", "payment_mail_files.py", "package_original.py", "payment_request.py", "payment_batch.py", "payment_roster.py", "payment_service_period.py", "payment_planned_date.py", "evidence.py", "receipt_parties.py", "signature_purposes.py", "payment_amendments.py", "payment_checks.py", "payment_quality.py", "retest_reference.py", "inspection_use.py", "party_readings.py", "installment_approval.py", "installment_counts.py", "approval_clock.py", "approval_names.py", "approval_changes.py", "payment_history.py", "payment_index.py", "payment_notes.py", "payment_reference.py", "payment_releases.py", "release_comparison.py", "release_execution.py", "payment_visibility.py", "payment_windows.py", "pdf_execution.py", "peer_payment_returns.py", "peer_review.py", "performance.py", "performance_versions.py", "policy.py", "prior_installment.py", "protocol.py", "signer_clock.py", "signer_timing.py", "signing_parties.py", "stage_payments.py", "quality_labels.py", "quality_references.py", "receipt_packets.py", "reimbursement_office.py", "reinspection.py", "reinspection_wait.py", "repair_completion.py", "storage.py", "substitution_dates.py", "supplier_pages.py", "supplements.py", "transfers.py", "trial_run.py", "warranty_dates.py", "warranty_execution.py", "warranty_register.py", "warranty_service.py", "warranty_terms.py", "work_progress.py", "workbook_original.py", "payment_workbook.py")}
CODE_DIGESTS = {name: digest(source) for name, source in METHODS.items()}


LAYOUT_TITLES = {"contract", "contract_addendum", "power_of_attorney", "acceptance", "reinspection", "warranty"}


def needs_performance_layout(page):
    text = normalized(page["text"])
    if CHANGE_MENTION.search(text) or BATCH_HINT.search(text):
        return True
    if any(PRINTED_TITLES.get(compact(line)) in LAYOUT_TITLES or mentions_acceptance_clause(line)
           for line in page["text"].splitlines()):
        return True
    for fact in page["extraction"]["output"]["facts"]:
        if fact["field"] in LAYOUT_TITLES or fact["field"] in ADDENDUM_FIELDS or fact["field"] == ACCEPTANCE_CLAUSE:
            return True
        quote = normalized(fact["quote"])
        if BATCH_HINT.search(quote) or CHANGE_MENTION.search(quote) or mentions_acceptance_clause(fact["quote"]):
            return True
    return False


def refresh_addendum_layout(store, case_id, docs, pages):
    legacy = {p["doc"] for p in pages if (p.get("layer") or {}).get("type")=="text" and "clause_text_only" not in p["layer"]}
    if not legacy:
        return
    if not any(needs_performance_layout(page) for page in pages):
        return
    for doc in docs:
        if doc["id"] not in legacy:
            continue
        existing = [p for p in pages if p["doc"]==doc["id"]]
        original = store.files/case_id/doc["id"]/("original"+doc["ext"])
        try:
            current = prepare(original,len(existing),save_images=False)
        except CaseError:
            # The issued page remains the source. Unknown layout already requires full-page review.
            continue
        if len(current)!=len(existing) or any(
                any(new[k]!=old[k] for k in ("number","sha256","text")) or
                any(new["layer"][k]!=old["layer"][k] for k in ("type","lines")) for new,old in zip(current,existing)):
            continue
        store.add_layers(case_id,doc["id"],current)
        for old,new in zip(existing,current):
            old["layer"] = new["layer"]


class Worker:
    def __init__(self, store, extractor=extract_page, auditor=audit_graph, checker=attach_check):
        self.store = store
        self.extract = extractor
        self.audit = auditor
        self.check = checker
        self.wakeup = threading.Event()
        self.lock = None
        self.thread = None

    def start(self):
        self.lock = (self.store.root / "worker.lock").open("a")
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            self.lock.close()
            raise RuntimeError("此资料目录已有一个服务进程正在工作。") from error
        with self.store.background_writes():
            self.store.recover()
        self.thread = threading.Thread(target=self.loop, daemon=True, name="case-worker")
        self.thread.start()

    def loop(self):
        with self.store.background_writes():
            while True:
                case_id = self.store.claim()
                if not case_id:
                    self.wakeup.wait(3)
                    self.wakeup.clear()
                    continue
                try:
                    self.run(case_id)
                except CaseError as error:
                    self.store.fail(case_id, str(error))
                except Exception as error:
                    logging.error("Worker failed for %s (%s)", case_id, type(error).__name__)
                    self.store.fail(case_id, "处理遇到内部错误，已保存已完成的检查点。")

    def run(self, case_id):
        with job_scope(self.store, case_id):
            self.process(case_id)

    def process(self, case_id):
        store = self.store
        case = store.detail(case_id)
        profile = case["profile"]
        folder = store.files / case_id
        docs = store.documents(case_id)
        old_layers = {p["doc"] for p in store.pages(case_id) if p["layer"] is None}
        page_count = 0
        for index, doc in enumerate(docs):
            source = folder / doc["id"] / ("original" + doc["ext"])
            store.progress(case_id, "prepare", 3 + 13 * index // len(docs), f"核对原件并分页（{index+1}/{len(docs)}）· {doc['name']}",
                           (doc["id"], None, "prepare"))
            if not source.is_file() or digest(source.read_bytes()) != doc["sha256"]:
                raise CaseError("原件缺失或摘要与提交时不一致，已停止计算。")
            if not doc["pages"]:
                pages = prepare(source, MAX_PAGES - page_count)
                store.put_pages(case_id, doc["id"], pages)
                doc["pages"] = len(pages)
            elif doc["id"] in old_layers:
                new_pages = prepare(source, MAX_PAGES - page_count, save_images=False)
                if len(new_pages) != doc["pages"]:
                    raise CaseError("新分页页数与旧底稿不一致，请新建审计。")
                store.add_layers(case_id, doc["id"], new_pages)
            page_count += doc["pages"]
        names = {doc["id"]: doc["name"] for doc in docs}
        pages = store.pages(case_id)
        for index, page in enumerate(pages):
            path = folder / page["doc"] / f"{page['number']}.jpg"
            if not path.is_file() or digest(path.read_bytes()) != page["sha256"]:
                store.progress(case_id, "extract", 18 + 54 * index // page_count, "校验已分页的原页图。",
                               (page["doc"], page["number"], "integrity"))
                raise CaseError("页图缺失或摘要与分页记录不一致，已停止计算。")
            trace = page["extraction"]
            if trace is None:
                store.progress(case_id, "extract", 18 + 54 * index // page_count,
                               f"多模态读取第 {index+1}/{page_count} 页 · {names[page['doc']]} 第 {page['number']} 页",
                               (page["doc"], page["number"], "read"))
                _, trace = self.extract(path)
                store.save_extraction(case_id, page, trace)
                page["extraction"] = trace
            candidates = heading_candidates(page)+quality_candidates(page) if RECHECK_EVIDENCE and not trace.get("check") else []
            if RECHECK_EVIDENCE and (trace["output"]["facts"] or candidates) and not trace.get("check"):
                store.progress(case_id, "extract", 18 + 54 * index // page_count, f"第 {index+1}/{page_count} 页逐字段视觉复检。",
                               (page["doc"], page["number"], "check"))
                trace["native_candidates"] = candidates
                self.check(path, trace)
                trace.pop("native_candidates", None)
                store.save_check(case_id, page, trace["check"])
        store.progress(case_id, "graph", 74, f"已读取 {page_count} 页，正在校验引文并建立关系。")
        refresh_addendum_layout(store,case_id,docs,pages)
        def read_original(doc):
            return (folder / doc["id"] / ("original" + doc["ext"])).read_bytes()
        graph = build_graph(docs, pages, store.attestations(case_id), store.amendments(case_id), read_original=read_original)
        if graph["prior_installment_sources"]["lines"]:
            graph["prior_installment_as_of"] = submission_day(case["created"])
        if graph["warranty_sources"]["pages"]:
            graph["warranty_as_of"]=submission_day(case["created"])
        if graph["payment_release_sources"]["pages"]:
            graph["payment_release_as_of"]=submission_day(case["created"])
        store.check_graph_field_history(case_id,case["rev"]+1,graph)
        graph["profile"] = profile
        if profile==payment_request.PROFILE:
            texts={(p["doc"],p["number"]):p["text"] for p in pages}
            with store.connect() as db:
                category_policy = payment_categories.published(db, case["workspace"])
            layouts={(p["doc"],p["number"]):p["layer"] for p in pages}
            payment_request.attach(graph,case["payment_request"],lambda doc,n:texts[doc,n],version=VERSION["version"],category_policy=category_policy,
                                   read_layout=lambda doc,n:layouts[doc,n],read_original=read_original)
            payment_mail_files.attach(graph, store.files/case_id)
        keys = {edge["to"] for edge in invoice_number_edges(graph)}
        attach_prior_invoices(graph, store.prior_invoices(case_id, sorted(keys)))
        store.progress(case_id, "controls", 82, f"图谱含 {len(graph['edges'])} 条关系，正在执行所选范围的检查程序。")
        findings = execute(graph, profile, lambda signature: store.payment_history(case_id, signature))
        store.progress(case_id, "expert", 91, "专家代理正在核阅证据关系与规则结果。")
        proposals, trace = self.audit(graph, findings)
        findings += additional(graph, proposals)
        result = conclusion(findings)
        traces = [{"doc": page["doc"], "page": page["number"], "page_sha256": page["sha256"],
                   "clause_text_only":(page.get("layer") or {}).get("clause_text_only") is True,
                   **page["extraction"]} for page in pages]
        folio_lines = contract_folios.page_lines(graph["contract_folio_sources"])
        signer_lines = contract_folios.line_numbers(signer_clock.located_rows(graph["acceptance_authority_sources"]))
        guarantee_lines = contract_folios.line_numbers(graph[advance_guarantee.KEY]["rows"])
        use_lines = contract_folios.line_numbers(inspection_use.all_rows(graph[inspection_use.KEY]))
        count_lines = contract_folios.line_numbers(graph.get(installment_counts.KEY, {}).get("rows", []))
        precision_lines = contract_folios.line_numbers(payment_quality.reading_notes(findings))
        number_lines = contract_folios.line_numbers(graph.get(measurement_spacing.KEY,{}).get("rows", ()))
        register_lines = contract_folios.line_numbers(inspection_coverage.register_rows(graph))
        form_lines = contract_folios.line_numbers(contract_effect.form_rows(graph["contract_effect_sources"]))
        execution_lines = contract_folios.line_numbers(graph[payment_execution.KEY]["rows"])
        expense_lines = payment_expenses.source_numbers(graph)
        for page, call in zip(pages, traces):
            if numbers := expense_lines.get((page["doc"],page["number"])):
                call[payment_expenses.RECTS] = contract_folios.geometry(numbers,page["layer"])
            if numbers := register_lines.get((page["doc"],page["number"])):
                call[inspection_coverage.RECTS] = contract_folios.geometry(numbers,page["layer"])
            if numbers := number_lines.get((page["doc"],page["number"])):
                call[measurement_spacing.RECTS] = contract_folios.geometry(numbers,page["layer"])
            if numbers := form_lines.get((page["doc"],page["number"])):
                call[contract_effect.FORM_RECTS] = contract_folios.geometry(numbers,page["layer"])
            if numbers := precision_lines.get((page["doc"],page["number"])):
                call[payment_quality.RECTS] = contract_folios.geometry(numbers,page["layer"])
            if numbers := count_lines.get((page["doc"],page["number"])):
                call[installment_counts.RECTS] = contract_folios.geometry(numbers,page["layer"])
            if use := use_lines.get((page["doc"],page["number"])):
                call[inspection_use.RECTS] = contract_folios.geometry(use,page["layer"])
            guarantee = guarantee_lines.get((page["doc"], page["number"]))
            if guarantee:
                call[advance_guarantee.RECTS] = contract_folios.geometry(guarantee,page["layer"])
            numbers = folio_lines.get((page["doc"], page["number"]))
            if numbers:
                call["contract_folio_rects"] = contract_folios.geometry(numbers, page["layer"])
            execution = execution_lines.get((page["doc"], page["number"]))
            if execution:
                call["payment_execution_rects"] = contract_folios.geometry(execution, page["layer"])
            timing = signer_lines.get((page["doc"], page["number"]))
            if timing:
                call["signer_timing_rects"] = contract_folios.geometry(timing, page["layer"])
        instructions = {digest(prompt.encode()): prompt for prompt in (EXTRACT, AUDIT, VISUAL_CHECK)}
        all_calls = [*traces, trace, *(item["check"] for item in traces if "check" in item)]
        for call in all_calls:
            instruction = call.pop("instruction", None)
            if instruction:
                instructions[digest(instruction.encode())] = instruction
        used = {call.get("prompt_sha256") for call in all_calls}
        calls = {"pages": traces, "expert": trace, "instructions": {key: value for key, value in instructions.items() if key in used}}
        link_procedures(graph, findings, calls)
        link_sources(graph)
        policy = {**VERSION, "profile": profile, "code_sha256": CODE_DIGESTS, "archived_methods": True, "calculations": FORMAT}
        if graph.get(signature_purposes.KEY):
            policy[signature_purposes.KEY] = graph[signature_purposes.KEY]["format"]
        if graph.get(receipt_parties.KEY):
            policy[receipt_parties.KEY] = receipt_parties.FORMAT
        if graph.get("reviewed_party_lines"):
            policy["party_readings"] = graph["reviewed_party_lines"]["format"]
        if graph.get(installment_counts.KEY):
            policy["installment_count"] = installment_counts.FORMAT
        if graph.get(measurement_spacing.KEY):
            policy["measurement_numbers"] = measurement_spacing.FORMAT
        report = {"case_id": case_id, "policy": policy, "graph": graph, "findings": findings,
                  "result": result, "calls": calls}
        signature_purposes.verify(report,read_original)
        supplement = store.supplement_record(report)
        if supplement:
            report["supplement"] = supplement
        store.save_report(case_id, report, digest(encode(report).encode()), METHODS)
