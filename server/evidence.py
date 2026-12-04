import json
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

from config import CaseError, FORMATS, MAX_PAGES, PAYMENT_EXTRA_FORMATS
from field_receipts import field_actions, validate_field_actions
from invoice_approval import validate as validate_invoice_approval
from invoice_proof import FORMAT as INVOICE_SOURCE_FORMAT
from payment_history import payment_matches_with_evidence
import payment_execution
from payment_identity import bound_reading
from payment_index import checked_visibility
import payment_request
import payment_review_log
import payment_service_period
import payment_planned_date
import payment_categories
import payment_delivery_scope
import payment_fee_acceptance
import payment_expenses
import payment_roster
import payment_workbook
from cn_workdays import SOURCE as WORKDAY_NOTICE, SOURCE_KEY as WORKDAY_KEY
from peer_review import journal_decision, verify_referrals, verify_review
from protocol import canonical as encode


def contract_date_checks(report, request=None):
    graph = report["graph"]
    modules = []
    for module,rule in ((payment_service_period,"F10"),(payment_planned_date,"F11"),(payment_categories,"F12"),(payment_delivery_scope,"F13"),(payment_fee_acceptance,"F14"),(payment_roster,"F17")):
        current = report.get("policy",{}).get("version","") >= module.SINCE
        required = (current or rule=="F10" or module.__name__+".py" in report.get("policy",{}).get("code_sha256",{}))
        applies = required and (module.requested(request) or module.requested(graph.get("payment_request")))
        if applies or module.KEY in graph or any(f["rule"]==rule for f in report["findings"]):
            modules.append(module)
    return modules


def has_contract_dates(report, request=None):
    return bool(contract_date_checks(report,request))


def verify_contract_dates(report, history, revision, read_text, read_original, read_revision, *, read_layout=None):
    """Reproduce the contract pages and their observations as of the issued revision."""
    from documents import digest
    from graph import build_graph

    graph = report["graph"]
    policy = report["policy"]
    request = history.get("payment_request")
    if (history["id"] != report["case_id"] or policy["profile"] != payment_request.PROFILE
            or graph.get("profile") != policy["profile"] or request is None):
        raise ValueError("服务期底稿与原付款申请归属不一致。")
    has_workbook = any(d["ext"] in PAYMENT_EXTRA_FORMATS for d in graph["documents"])
    if not has_workbook:
        payment_request.verify(graph, request, policy["version"], findings=report["findings"], read_text=read_text)
    checks = contract_date_checks(report, request)
    required_methods = {"evidence.py", *(module.__name__+".py" for module in checks)}
    if has_workbook:
        if policy["version"] < payment_workbook.SINCE:
            raise ValueError("工作簿单元格依据与出具时的付款规则版本不符。")
        required_methods.update({"workbook_original.py", "payment_workbook.py", "documents.py"})
    subject = "费用服务期" if payment_service_period in checks else "计划付款日" if payment_planned_date in checks else "费用交付范围" if payment_delivery_scope in checks else "费用类别"
    if payment_roster in checks:
        subject = "具名清单"
        required_methods.update({"payment_request.py","graph.py","controls.py","payment_expenses.py","payment_batch.py","documents.py","acceptance_comments.py"})
    if payment_fee_acceptance in checks:
        if policy["version"]<payment_fee_acceptance.SINCE or payment_fee_acceptance.KEY not in graph:
            raise ValueError("逐项验收原件与出具时的规则版本不符。")
        required_methods.update({"performance.py","payment_identity.py","payment_delivery_scope.py","payment_request.py","graph.py",
                                 "controls.py","documents.py","advance_guarantee.py","acceptance_comments.py"})
    if payment_delivery_scope in checks:
        if policy["version"]<payment_delivery_scope.SINCE or payment_delivery_scope.KEY not in graph:
            raise ValueError("费用交付范围原文与出具时的程序版本不符。")
        required_methods.update({"payment_expenses.py","payment_categories.py","payment_identity.py","graph.py","payment_request.py","controls.py",
                                 "advance_guarantee.py","documents.py","acceptance_comments.py","contract_comments.py"})
    if payment_categories in checks:
        required_methods.update({"payment_expenses.py","payment_identity.py","graph.py","payment_request.py","controls.py"})
    if payment_planned_date in checks:
        required_methods.update({"cn_workdays.py","payment_windows.py","payment_identity.py","graph.py","performance.py","payment_request.py","controls.py"})
        if any("source/"+WORKDAY_KEY in f["evidence"] for f in report["findings"] if f["rule"]=="F11"):
            if policy.get("sources",{}).get(WORKDAY_KEY)!=WORKDAY_NOTICE:
                raise ValueError("计划付款日检查的工作日历和已归档通知不一致。")
    if not policy.get("archived_methods") or not required_methods <= policy["code_sha256"].keys():
        raise ValueError(f"{subject}底稿缺少出具时的规则源码。")
    source_revision = report.get("peer_review", {}).get("source_rev", revision)
    category = graph.get(payment_categories.KEY)
    payment_categories.verify_pin(report,history.get("workspace"),history.get("expense_category_pins",[]),revision)
    attestations = {a["fact"]: {k:v for k,v in a.items() if k != "seq"}
                    for a in history["attestations"] if a["rev"] < source_revision}
    amendments = [a for a in history["amendments"] if a["rev"] < source_revision]
    calls = {(c["doc"],c["page"]): c for c in report["calls"]["pages"]}
    # A missing or misclassified attachment could contain an amendment. Start from the intake inventory.
    docs = history.get("documents", graph["documents"])
    if encode(docs) != encode(graph["documents"]):
        raise ValueError(f"{subject}的原件清单与受理时的提交资料不符。")
    if (any(d["ext"] not in FORMATS | PAYMENT_EXTRA_FORMATS or type(d["pages"]) is not int or d["pages"] < 1 for d in docs)
            or sum(d["pages"] for d in docs) > MAX_PAGES):
        raise ValueError(f"{subject}所据原件格式或提交页数不符。")
    addresses = {(d["id"],n) for d in docs for n in range(1,d["pages"] + 1)}
    if calls.keys() != addresses or len(calls) != len(report["calls"]["pages"]):
        raise ValueError(f"{subject}所据的物理原页清单与提取记录不一致。")
    nodes = {n["id"]:n for n in graph["nodes"]}
    pages = []
    for doc in docs:
        ident = doc["id"]
        raw = read_original(doc)
        if digest(raw) != doc["sha256"] or doc["sha256"] != nodes[ident]["sha256"]:
            raise ValueError(f"{subject}所据合同或补充协议原件摘要不一致。")
        with TemporaryDirectory() as directory:
            original = Path(directory) / ("original" + doc["ext"])
            original.write_bytes(raw)
            rendered = payment_workbook.prepare(original, doc["pages"], save_images=False)
        if len(rendered) != doc["pages"]:
            raise ValueError(f"{subject}所据原件的物理页数不符。")
        for page in rendered:
            number, layout = page["number"], page["layer"]
            node, call = nodes[f"{ident}/p{number}"], calls[ident,number]
            if (node["type"] != "page" or page["sha256"] != node["sha256"] or node["sha256"] != call["page_sha256"]
                    or page["text"] != read_text(ident,number) or digest(page["text"].encode()) != node["text_sha256"]
                    or layout["type"] != node["layer"] or (layout.get("clause_text_only") is True) is not node["clause_text_only"]
                    or read_layout is not None and layout != read_layout(ident,number)):
                raise ValueError(f"{subject}的页图、文字或行坐标与原件分页不一致。")
            pages.append({**page, "doc":ident, "extraction":call})

    rebuilt = build_graph(docs, pages, attestations, amendments, read_original=read_original)
    texts = {(p["doc"],p["number"]):p["text"] for p in pages}
    layouts = {(p["doc"],p["number"]):p["layer"] for p in pages}
    if has_workbook:
        payment_request.verify(graph, request, policy["version"], findings=report["findings"],
                               read_text=read_text, read_layout=lambda d,n:layouts[d,n])
    payment_request.attach(rebuilt,request,lambda d,n:texts[d,n],version=policy["version"],category_policy=category,
                           read_layout=lambda d,n:layouts[d,n],read_original=read_original)
    facts = {}
    for module in checks:
        if module is payment_roster:
            if encode(rebuilt.get(module.KEY)) != encode(graph.get(module.KEY)):
                raise ValueError("具名清单的原页、具名行或表头与提交原件不符。")
            expert = report.get("calls", {}).get("expert", {})
            if has_workbook and "request_format" in expert:
                archived = {k: v for k,v in expert.get("input", {}).items() if k in {"roster_lines", "roster_cells"}}
                if archived != payment_roster.expert_sources(rebuilt, report["findings"]):
                    raise ValueError("专家收到的具名清单或单元格与付款原件不符。")
            continue
        if module is payment_fee_acceptance:
            if encode(rebuilt.get(module.KEY))!=encode(graph.get(module.KEY)):
                raise ValueError("逐项验收的项目、日期、签认或归属与提交原件不符。")
            signed={ref for p in rebuilt[module.KEY]["pages"] for line in p["lines"] for ref in line.get("confirmed",())}
            originals={f["id"]:f for f in rebuilt["facts"] if f["id"] in signed}
            saved={f["id"]:f for f in graph["facts"] if f["id"] in signed}
            if encode(originals)!=encode(saved):
                raise ValueError("验收签认与底稿所据核图记录不符。")
            facts.update(saved)
            continue
        if module is payment_delivery_scope:
            fields = {"invoice","invoice_id","subject","contract","contract_addendum","contract_id","base_contract_ref","buyer","seller"}
            def scope_inputs(g):
                return [g.get(module.KEY),g.get(payment_expenses.SOURCE_KEY),
                        [f for f in g["facts"] if f["field"] in fields],
                        [edge for edge in g["edges"] if edge["type"]=="payment_contract_basis"]]
            if encode(scope_inputs(rebuilt)) != encode(scope_inputs(graph)):
                raise ValueError("费用交付范围所据发票、合同原行或主体归属与提交原件不符。")
            facts.update((f["id"],f) for f in graph["facts"] if f["field"] in fields)
            continue
        if module is payment_categories:
            fields = {"invoice","invoice_id","subject","buyer","seller"}
            def invoice_fields(g):
                return [f for f in g["facts"] if f["field"] in fields]
            if (encode(rebuilt.get(payment_expenses.SOURCE_KEY)) != encode(graph.get(payment_expenses.SOURCE_KEY))
                    or encode(invoice_fields(rebuilt)) != encode(invoice_fields(graph))):
                raise ValueError("费用类别的发票原行、购销双方或原页字段与出具时不一致。")
            facts.update((f["id"],f) for f in invoice_fields(graph))
            continue
        ledger = rebuilt[module.KEY]
        cited = {(p["doc"],p["page"]) for p in ledger["pages"]}
        fields = (payment_planned_date.FIELDS if module is payment_planned_date else
                  {*payment_service_period.PERIOD_FIELDS, "contract", "contract_addendum", "buyer", "seller", "contract_id", "base_contract_ref"})
        references = {ref for f in module.issued(rebuilt) for ref in f["evidence"]} if module is payment_planned_date else set()
        def readings(g):
            return [f for f in g["facts"] if (f["doc"],f["page"]) in cited and (f["field"] in fields or f["id"] in references)]
        saved = readings(graph)
        if encode(ledger) != encode(graph[module.KEY]) or encode(readings(rebuilt)) != encode(saved):
            name = "计划付款日" if module is payment_planned_date else "费用服务期"
            raise ValueError(f"{name}的原页、字段引文、行坐标或人工核图与出具时的记录不一致。")
        facts.update((f["id"],f) for f in saved)
    versions = {}
    for fact in facts.values():
        if fact["status"] != "confirmed":
            continue
        if not bound_reading(fact):
            raise ValueError(f"{subject}字段缺少对应原件与页图的人工确认回执。")
        receipt = fact["attestation"]["source_check"]
        if receipt["operation"] != "confirm":
            if receipt != (fact.get("amendment") or {}).get("source_check"):
                raise ValueError(f"{subject}字段与原页人工补正的回执不一致。")
            continue
        rev = receipt["rev"]
        if rev not in versions:
            checksum, old = read_revision(rev)
            versions[rev] = checksum, {f["id"]:f for f in old["graph"]["facts"]}
        checksum, observations = versions[rev]
        old = observations.get(fact["id"], {})
        if checksum != receipt["report_hash"] or any(old.get(k) != fact[k] for k in ("doc","page","field","value","quote","region")):
            raise ValueError(f"{subject}字段与人工核图时所见的版本、日期或引文不一致。")
    for module in checks:
        module.verify(rebuilt, report["findings"], policy["version"])
    return {d["id"] for d in docs}


def journal(store, case_id):
    case = store.detail(case_id,with_actions=True)
    result = {"id": case_id, "title": case["title"], "workspace":case["workspace"], "submitter":case["submitter"],
            "status": case["status"], "created": case["created"],
            "events": case["events"], "revisions": case["revisions"], "decisions": case["decisions"],
            "attestations":case["attestations"], "amendments":case["amendments"]}
    if case.get("payment_request"):
        result.update(payment_request=case["payment_request"],submitter_name=case["submitter_name"],submitter_department=case["submitter_department"])
        with store.connect() as db:
            pins = payment_categories.pins(db,case_id)
        if pins:
            result["expense_category_pins"] = pins
        if (pins or case["payment_request"].get("attachment_uses") or any("mail_source" in d for d in case["documents"])
                or any(m.requested(case["payment_request"]) for m in (payment_service_period,payment_planned_date,payment_delivery_scope,payment_fee_acceptance))):
            result["documents"] = case["documents"]
    if case["supplement_of"]:
        result["supplement_of"] = case["supplement_of"]
    result["referrals"] = case["referrals"]
    try:
        verify_referrals(result)
    except (ValueError, TypeError, KeyError) as exc:
        raise CaseError("提交复核的签收记录或版本摘要不符。",409) from exc
    return result


def write_invoice_approval(store, report, checksum, signoff, write, folder=""):
    if signoff["decision"]!="approve":
        return
    with store.connect() as db:
        row = db.execute("SELECT invoice_check FROM signoffs WHERE case_id=? AND rev=?",(signoff["case_id"],signoff["rev"])).fetchone()
    raw = row["invoice_check"].encode() if row and row["invoice_check"] is not None else None
    try:
        validate_invoice_approval(report,checksum,signoff,raw)
    except (ValueError,KeyError,TypeError) as exc:
        raise CaseError("签收时的同票检查回执与所据底稿或人工意见不符。",409) from exc
    if raw is not None:
        write(folder+"approval/invoices.json",raw,signoff["invoice_check_hash"])


def write_peer_source(store, report, revision, write, folder=""):
    receipt = report.get("peer_review")
    if not receipt:
        return
    case_id = report["case_id"]
    with store.connect() as db:
        db.execute("BEGIN")
        source, first = store.signed_version(db, case_id, receipt["source_rev"])
        _, second = store.signed_version(db, case_id, revision)
        pin = db.execute("""SELECT report_hash,signoff_hash FROM case_referrals
                         WHERE case_id=? AND rev=? AND resolved_rev=?""", (case_id,first["rev"],revision)).fetchone()
    if not pin or tuple(pin) != (receipt["source_hash"], receipt["referral_hash"]):
        raise CaseError("复核版与提交复核时的存证不符。",409)
    try:
        verify_review(report, source, first, second)
    except (ValueError, TypeError, KeyError) as exc:
        raise CaseError("复核签收、原版底稿或所选依据不符。",409) from exc
    write(folder+"review/source-report.json",source,receipt["source_hash"])
    write(folder+"review/referral.json",encode(first).encode(),receipt["referral_hash"])


def write_field_sources(store, report, revision, write, *, folder="", journal=None, selected=None):
    from documents import digest
    with store.connect() as db:
        def load_version(rev):
            row = db.execute("SELECT content,hash FROM reports WHERE case_id=? AND rev=?",(report["case_id"],rev)).fetchone()
            if not row or digest(row["content"].encode()) != row["hash"]:
                raise CaseError("核图时的底稿版本或摘要不符。",409)
            if rev != revision:
                write(folder+f"field-checks/r{rev}/report.json",row["content"].encode(),row["hash"])
            return row["hash"],json.loads(row["content"])
        try:
            validate_field_actions(report,revision,field_actions(report,revision,journal,selected),load_version)
            if folder:
                actions = checked_visibility(db,report["case_id"],report["graph"],selected)
                if actions:
                    ledger = {"case_id":report["case_id"],"rev":revision,"actions":{a["fact"]:a for a in actions}}
                    write(folder+"field-checks/reference-visibility.json",encode(ledger).encode())
        except (TypeError, ValueError, KeyError) as exc:
            raise CaseError("核图记录与字段、人工日志或原版底稿不符。",409) from exc


def check_export_period(store, report, history, revision, pages):
    case_id = report["case_id"]
    def read_revision(rev):
        old = store.report(case_id,rev)
        return old["sha256"], old["report"]
    try:
        verify_contract_dates(report, history, revision, lambda d,n: pages[d,n]["text"],
                              lambda d: (store.files/case_id/d["id"]/("original"+d["ext"])).read_bytes(), read_revision,
                              read_layout=lambda d,n: pages[d,n]["layer"])
    except (ValueError,TypeError,KeyError,OSError,CaseError) as error:
        subject = "费用类别、合同范围或逐项验收" if payment_delivery_scope.KEY in report["graph"] else "费用类别" if payment_categories.KEY in report["graph"] else "合同日期"
        raise CaseError(f"导出时核对{subject}原件及字段证据失败。{error}",409) from error


def check_export_marks(store,case_id,rev,basis,log):
    import payment_mail_files as mail
    mail_lines=any(s.get("kind")=="mail_line" for entry in log["entries"] for s in entry.get("sources",()))
    if not mail_lines and not any("visual" in entry for entry in log["entries"]):
        return
    source=store.report(case_id,rev)
    subject="邮件原行" if mail_lines else "验收选区"
    if source["sha256"]!=basis:
        raise CaseError(f"{subject}所据底稿摘要不符。",409)
    try:
        payment_review_log.verify_archive(log,source["report"],rev,basis,
                                          read_mail=lambda sha:mail.read_saved(store.files/case_id,sha),
                                          read_image=lambda d,n:(store.files/case_id/d/f"{n}.jpg").read_bytes())
    except (ValueError,KeyError,TypeError) as error:
        raise CaseError(f"导出时核对{subject}失败。{error}",409) from error


def write_payment_mail(store, report, write, prefix=""):
    import payment_mail_files as mail
    case_id = report["case_id"]
    docs = store.documents(case_id)
    if mail.has_source(report, docs):
        folder = store.files / case_id
        def read(sha):
            raw = mail.read_saved(folder, sha)
            write(prefix+"mail-originals/"+sha+".eml", raw, sha)
            return raw
        mail.check(report, docs, read, lambda d:mail.read_leaf(folder,d))


def write_returned_source(store, report, write):
    supplement = report["supplement"]
    prior = supplement["parent"]
    with store.connect() as db:
        content, signoff = store.signed_source(db, report["case_id"], prior, supplement["rev"])
    write("supplement/report.json", content, supplement["report_hash"])
    write("supplement/signoff.json", encode(signoff).encode(), supplement["signoff_hash"])
    previous = json.loads(content)
    write_payment_mail(store, previous, write, "supplement/")
    write_peer_source(store, previous, supplement["rev"], write, "supplement/")
    if seal:=signoff.get("review_log_hash"):
        basis=payment_review_log.source({"report":previous,"rev":supplement["rev"],"sha256":supplement["report_hash"]})
        with store.connect() as db:
            log=payment_review_log.archive(db,prior,*basis)
        check_export_marks(store,prior,*basis,log)
        write("supplement/review/entries.json",encode(log).encode(),seal)
    pages = {(p["doc"],p["number"]):p for p in store.pages(prior)}
    history = None
    if (has_contract_dates(previous) or "payment_mail" in previous["graph"]
            or (previous["graph"].get("payment_request") or {}).get("attachment_uses")):
        history = journal(store,prior)
        if has_contract_dates(previous):
            check_export_period(store,previous,history,supplement["rev"],pages)
        write("supplement/journal.json",encode(history).encode())
    write_field_sources(store,previous,supplement["rev"],write,folder="supplement/",journal=history)
    graph = previous["graph"]
    if previous["policy"].get("archived_methods"):
        current_methods = report["policy"].get("code_sha256", {}) if report["policy"].get("archived_methods") else {}
        for name, checksum in previous["policy"]["code_sha256"].items():
            if current_methods.get(name) != checksum:
                write("supplement/methods/"+name, store.method_source(checksum), checksum)
    retained = {r["parent_doc"] for r in supplement["retained"]}
    for doc in graph["documents"]:
        if doc["id"] not in retained:
            source = store.files / prior / doc["id"] / ("original" + doc["ext"])
            write("supplement/originals/" + doc["id"] + doc["ext"], source.read_bytes(), doc["sha256"])
    for node in graph["nodes"]:
        if node["type"] == "page":
            doc, number = node["id"].split("/p")
            prefix = f"supplement/pages/{doc}/{number}"
            write(prefix+".jpg", (store.files / prior / doc / (number+".jpg")).read_bytes(), node["sha256"])
            write(prefix+".txt", pages[doc,int(number)]["text"].encode(), node.get("text_sha256"))


def export_bundle(store, case_id, revision, stream):
    from documents import digest
    bundle = store.report(case_id, revision)
    report = bundle["report"]
    with store.connect() as db:
        raw_report = db.execute("SELECT content FROM reports WHERE case_id=? AND rev=?", (case_id, revision)).fetchone()[0].encode()
    if digest(raw_report) != bundle["sha256"]:
        raise CaseError("底稿内容与留存摘要不一致，暂无法导出。", 409)
    files = []
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
        def write(path, data, expected=None):
            checksum = digest(data)
            if expected and expected != checksum:
                raise CaseError("证据文件与底稿摘要不一致，暂无法导出。", 409)
            archive.writestr(path, data)
            files.append({"path": path, "bytes": len(data), "sha256": checksum})

        write("report.json", raw_report, bundle["sha256"])
        history = journal(store,case_id)
        payment_categories.verify_pin(report,history["workspace"],history.get("expense_category_pins",[]),revision)
        if (report.get("supplement") or {}).get("point_replies")!=(history.get("supplement_of") or {}).get("point_replies"):
            raise CaseError("导出的逐项补件说明与员工受理记录不符。",409)
        write_payment_mail(store, report, write)
        write("journal.json", encode(history).encode())
        if report["graph"].get("payment_request"):
            basis=payment_review_log.source(bundle)
            with store.connect() as db:
                log=payment_review_log.archive(db,case_id,*basis)
            check_export_marks(store,case_id,*basis,log)
            seal=next((s.get("review_log_hash") for s in history["decisions"] if s["rev"]==revision),None)
            if log["entries"] or seal:
                write("review/entries.json",encode(log).encode(),seal)
        if any(d["rev"]==revision for d in history["decisions"]):
            write_invoice_approval(store,report,bundle["sha256"],journal_decision(history,revision),write)
        write_peer_source(store, report, revision, write)
        write_field_sources(store,report,revision,write,journal=history)
        if report["policy"].get("archived_methods"):
            for name, checksum in report["policy"]["code_sha256"].items():
                write("methods/" + name, store.method_source(checksum), checksum)
        pages = {(row["doc"],row["number"]): row for row in store.pages(case_id)}
        if has_contract_dates(report, history.get("payment_request")):
            check_export_period(store,report,history,revision,pages)
        nodes = {node["id"]: node for node in report["graph"]["nodes"]}
        for doc in report["graph"]["documents"]:
            folder = store.files / case_id / doc["id"]
            write(f"originals/{doc['id']}{doc['ext']}", (folder / ("original" + doc["ext"])).read_bytes(), doc["sha256"])
        for source in report["calls"]["pages"]:
            doc, number = source["doc"], source["page"]
            page = pages[doc,number]
            write(f"pages/{doc}/{number}.jpg", (store.files / case_id / doc / f"{number}.jpg").read_bytes(), source["page_sha256"])
            write(f"pages/{doc}/{number}.txt", page["text"].encode(), nodes[f"{doc}/p{number}"].get("text_sha256"))
        included = set()
        invoices = []
        full_invoices = report["policy"].get("invoice_sources") == INVOICE_SOURCE_FORMAT
        for match in report["graph"].get("prior_invoices", []):
            if full_invoices or "peer_source_rev" in match or match.get("checked_field"):
                invoices.append(match)
                continue
            label = (match["case_id"], match["rev"], match["doc"], match["page"])
            if label in included:
                continue
            included.add(label)
            historic = store.files / match["case_id"] / match["doc"] / f"{match['page']}.jpg"
            path = f"prior/{match['case_id']}/r{match['rev']}/{match['doc']}/{match['page']}.jpg"
            write(path, historic.read_bytes(), match["page_hash"])
        invoices.extend(bundle.get("invoice_approval",{}).get("screened",[]))
        payments = payment_matches_with_evidence(report["graph"].get("payment_history", {"matches":[]}))
        payment_origins = {(m["case_id"],m["rev"]) for m in payments}
        references = {}
        for match in [*invoices,*payments]:
            key = match["case_id"],match["rev"]
            group = references.setdefault(key,{"report_hash":match["report_hash"],"signoff_hash":None,"facts":set(),"pages":set(),"text_hashes":{}})
            if match.get("source"):
                group["text_hashes"][match["doc"],match["page"]] = match["source"]["text_sha256"]
            if "signoff_hash" in match:
                group["signoff_hash"] = match["signoff_hash"]
            for item in [*match.get("evidence",[match]),*match.get("code_evidence",[])]:
                group["facts"].add(item["fact"])
                group["pages"].add((item["doc"],item["page"]))
        for (prior, rev), group in references.items():
            root = f"prior/{prior}/r{rev}"
            with store.connect() as db:
                content, signoff = store.signed_source(db, case_id, prior, rev)
            write(root + "/report.json", content, group["report_hash"])
            write(root + "/signoff.json", encode(signoff).encode(), group["signoff_hash"])
            previous = json.loads(content)
            write_payment_mail(store, previous, write, root+"/")
            write_invoice_approval(store,previous,group["report_hash"],signoff,write,root+"/")
            write_peer_source(store, previous, rev, write, root+"/")
            write_field_sources(store,previous,rev,write,folder=root+"/",selected=group["facts"])
            graph = previous["graph"]
            documents = {d["id"]: d for d in graph["documents"]}
            prior_nodes = {n["id"]: n for n in graph["nodes"]}
            pages = {(p["doc"], p["number"]): p for p in store.pages(prior)}
            cited = group["pages"]
            if report["policy"].get("payment_execution") and (prior,rev) in payment_origins:
                cited.update(payment_execution.bank_pages(graph))
            for doc in sorted({doc for doc, page in cited}):
                meta = documents[doc]
                original = "original" + meta["ext"]
                write(root + "/originals/" + doc + meta["ext"], (store.files / prior / doc / original).read_bytes(), meta["sha256"])
            for doc, page in sorted(cited):
                node = prior_nodes[f"{doc}/p{page}"]
                path = f"{root}/{doc}/{page}"
                if (prior, rev, doc, page) not in included:
                    write(path + ".jpg", (store.files / prior / doc / f"{page}.jpg").read_bytes(), node["sha256"])
                write(path + ".txt", pages[doc, page]["text"].encode(), group["text_hashes"].get((doc,page),node.get("text_sha256")))
        if "supplement" in report:
            write_returned_source(store, report, write)
        manifest = {"case_id": case_id, "revision": revision, "report_sha256": bundle["sha256"],
                    "encoding": "UTF-8", "files": files}
        archive.writestr("manifest.json", encode(manifest))
    stream.seek(0)
