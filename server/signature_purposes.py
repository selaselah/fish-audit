"""Bind each declared PDF signature purpose to the bytes of the revision it signed."""

from hashlib import sha256
from io import BytesIO
from itertools import islice
from unicodedata import normalize
import inspection_reports
import inspection_report_scope
import inspection_report_readings
import inspection_report_receipts as delivery
import inspection_receipt_signers as signers
import inspection_receipt_mandates as mandates


KEY = "signature_purposes"
FORMAT = "signed-pdf-purpose-v1"
REVISION_FORMAT = "signed-pdf-purpose-v2"
REFERENCE_FORMAT = "signed-pdf-purpose-v3"
SINCE = (2026, 11, 28, 26)
MULTIPLE_SINCE = (2026, 11, 28, 28)
REFERENCE_SINCE = (2026, 11, 29, 1)
ROLES = {"contract":"合同", "acceptance":"验收报告", "reinspection":"复验报告"}
QUANTITY_ONLY = {
    "仅确认到货数量", "本次签署仅确认到货数量", "仅确认到货数量,不代表终验合格",
    "仅确认到货数量,实际供货单位及终验质量仍待核对",
}


def reason_text(raw, name, expected=None):
    from pyhanko.pdf_utils import generic
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.fields import enumerate_sig_fields
    from pdf_execution import MAX_SIGNATURES, signature

    reader = PdfFileReader(BytesIO(raw), strict=True)
    limit = 1 if expected is None else MAX_SIGNATURES
    fields = list(islice(enumerate_sig_fields(reader, filled_status=True), limit+1))
    matched = [(value,field) for field_name,value,field in fields if str(field_name)==name]
    if len(fields)>limit or len(matched)!=1:
        return None
    value,field = matched[0]
    if expected is not None and signature(reader,field,value,name,len(raw))!={**expected,"coverage":"ENTIRE_FILE","state":"current"}:
        return None
    reason = value.get_object().get("/Reason")
    if isinstance(reason, generic.TextStringObject):
        text = str(reason)
        if 0<len(text)<=512 and text.strip() and not any(ord(c)<32 and c not in "\t\r\n" for c in text):
            return text
    return None


def signed_purposes(raw, proof):
    from pdf_execution import inspect_original

    signatures = proof["signatures"]
    if len(signatures)==1:
        sig, = signatures
        if sig["state"]=="current" and sig.get("coverage")=="ENTIRE_FILE":
            if sig["ends_at"]!=len(raw):
                raise ValueError("签名原因与签名覆盖的原件不符")
            yield sig, reason_text(raw,sig["field"]), {}
        return
    if any(s["state"] not in ("earlier","current") for s in signatures):
        return
    if inspect_original(raw)!=("current",signatures):
        raise ValueError("多次签名的签名域、证书或修订范围与 PDF 原件不符")
    ordered = sorted(signatures,key=lambda s:s["revision"])
    if (len({s["field"] for s in ordered})!=len(ordered) or len({s["revision"] for s in ordered})!=len(ordered)
            or [s["state"] for s in ordered]!=["earlier"]*(len(ordered)-1)+["current"]
            or ordered[-1]["ends_at"]!=len(raw)):
        return
    for sig in ordered:
        signed = raw[:sig["ends_at"]]
        reason = reason_text(signed,sig["field"],expected=sig)
        if reason:
            yield sig, reason, {"ends_at":len(signed),"coverage":sig["coverage"],"signed_sha256":sha256(signed).hexdigest()}


def ledger(rows):
    fmt = FORMAT
    if any("signed_sha256" in row for row in rows):
        fmt = REVISION_FORMAT
    if any("report_reference" in row for row in rows):
        fmt = REFERENCE_FORMAT
    return {"format":fmt,"rows":rows}


def sources(graph, read_original, *, multiple=True):
    if not read_original:
        return []
    kinds = graph.get("documents_by_kind", {})
    contracts = {r["doc"]:r for r in graph.get("pdf_execution_sources",{}).get("documents",[])}
    inspections = {r["unit"]:r for r in graph.get("acceptance_pdf_sources",{}).get("records",[])}
    if not contracts and not inspections:
        return []
    units = graph.get("audit_documents", graph["documents"])
    rows = []
    for doc in graph["documents"]:
        unit = doc["id"]
        if doc.get("ext")!=".pdf" or [d["id"] for d in units if d.get("source",d["id"])==unit]!=[unit]:
            continue
        roles = [k for k in ROLES if unit in kinds.get(k,())]
        if len(roles)!=1:
            continue
        role = roles[0]
        proof = contracts.get(unit) if role=="contract" else inspections.get(unit)
        if not proof or proof["state"]!="current" or not proof["signatures"] or (not multiple and len(proof["signatures"])!=1):
            continue
        raw = read_original(doc)
        if sha256(raw).hexdigest()!=doc["sha256"] or doc["sha256"]!=proof["original_sha256"]:
            raise ValueError("签名原因与签名覆盖的原件不符")
        for sig,reason,extent in signed_purposes(raw,proof):
            if not reason:
                continue
            label = normalize("NFKC",reason).strip().removesuffix("。")
            ref = "signature-purpose/"+unit+("/r"+str(sig["revision"]) if extent else "")
            rows.append({"id":ref,"doc":unit,"role":role,"source":proof["id"],**extent,
                         "original_sha256":doc["sha256"],"field":sig["field"],"revision":sig["revision"],
                         "certificate_sha256":sig["certificate_sha256"],"reason":reason,
                         "scope":"quantity_only" if label in QUANTITY_ONLY else "as_stated"})
    return rows


def source_graph(rows):
    nodes = [{"id":r["id"],"type":"pdf_signature_purpose","label":r["reason"],"doc":r["doc"]} for r in rows]
    edges = [{"from":r["source"],"to":r["id"],"type":"declares_signature_purpose","evidence":[r["doc"],r["source"]]} for r in rows]
    seen_lines = set()
    for row in rows:
        if ref := row.get("report_reference"):
            nodes.append({"id":ref["id"], "type":"signed_inspection_reference", "label":ref["kind"], "doc":row["doc"]})
            for node in inspection_reports.reading_nodes(ref):
                if node["id"] not in seen_lines:
                    seen_lines.add(node["id"])
                    nodes.append(node)
                    page = node["doc"]+"/p1"
                    edges.append({"from":page,"to":node["id"],"type":"contains_inspection_reading","evidence":[page]})
            date = inspection_reports.issuance_node(ref)
            if date and date["id"] not in seen_lines:
                seen_lines.add(date["id"])
                nodes.append(date)
                page = date["doc"]+"/p1"
                edges.append({"from":page,"to":date["id"],"type":"contains_inspection_date","evidence":[page]})
            for n in delivery.nodes(ref):
                if n["id"] not in seen_lines:
                    seen_lines.add(n["id"])
                    nodes.append(n)
                    page = n["doc"]+"/p1"
                    edges.append({"from":page,"to":n["id"],"type":"contains_inspection_receipt_line","evidence":[page]})
            edges.extend(inspection_reports.relations(row, ref))
            edges.extend(delivery.relations(ref))
    return nodes,edges


def cited(finding, rows):
    rule = finding["rule"]
    if rule not in ("H01","H02") and not (rule in ("H04","H05") and finding.get("stage")):
        return []
    return [r for r in rows if r["doc"] in finding["scope"] and r["source"] in finding["evidence"] and
            (rule!="H01" or r["role"]=="contract") and (rule!="H02" or r["role"]!="contract")]


def apply(graph, findings):
    rows = graph.get(KEY,{}).get("rows",[])
    for f in findings:
        used = cited(f,rows)
        if not used:
            continue
        f[KEY] = [r["id"] for r in used]
        f["evidence"] = list(dict.fromkeys([*f["evidence"],*(ref for r in used for ref in (r["doc"],r["id"]))]))
        for r in used:
            if ref := r.get("report_reference"):
                f["evidence"] = list(dict.fromkeys([*f["evidence"], *inspection_reports.sources(ref)]))
                label = ref["kind"] + (" " + ref["number"] if ref["number"] else "")
                f["detail"] += f" 签名所引{label}。{inspection_reports.MESSAGES[ref['state']]}"
                f["detail"] += inspection_reports.selection_detail(graph,f,ref)
                final = ref.get("receipt_record",{}).get("signers",{}).get("acceptance")
                if f["rule"]=="H02" and final:
                    f["detail"] += " "+signers.detail("acceptance",final)
                    f["evidence"] = list(dict.fromkeys([*f["evidence"],*signers.acceptance_evidence(final)]))
                    if (limit:=final.get("mandate_limit")) and limit["doc"] not in f["scope"]:
                        f["scope"].append(limit["doc"])
                    if final["state"]=="different" and f["status"] in ("ok","missing"):
                        f["status"]="risk"
                if check := inspection_reports.payment_chronology(graph,f,ref):
                    f.setdefault(inspection_reports.DATES_KEY,[]).append(check)
                    if check["report_ref"] not in f["evidence"]:
                        f["evidence"].append(check["report_ref"])
                    if "receipt" in check:
                        f["evidence"] = list(dict.fromkeys([*f["evidence"],*delivery.evidence(ref)]))
                        grant = check["receipt"].get("signers",{}).get("receipt",{}).get("mandate")
                        if grant and grant["doc"] not in f["scope"]:
                            f["scope"].append(grant["doc"])
                    f["detail"] += inspection_reports.chronology_detail(check)
                    if delivery.adverse(check) and f["status"] in ("ok","missing"):
                        f["status"] = "risk"
                if coverage := ref.get("coverage"):
                    f["detail"] += " " + inspection_report_scope.detail(coverage)
                    reading = coverage.get("readings",{}).get("state")
                    if reading=="outside" and f["rule"]=="H02":
                        f["status"] = "issue"
                    elif (coverage["state"]=="short" or reading in ("outside","identity","repeated","records")) and f["status"] in ("ok","missing"):
                        f["status"] = "risk"
                if f["rule"] == "H02" and ref["state"] in ("different", "other_contract") and f["status"] in ("ok","missing"):
                    f["status"] = "risk"
                elif f["status"] == "ok":
                    f["status"] = "missing"
            if r["scope"]=="quantity_only":
                action = "双方同意合同条款的签署依据" if r["role"]=="contract" else "性能、质量及终验范围的签认依据"
                signed = f"修订 {r['revision']} 的签名" if "coverage" in r else "电子签名"
                f["detail"] += f" {ROLES[r['role']]}{signed}所填原因仅确认到货数量，请另核{action}。"
                if f["rule"] in ("H01","H02") and f["status"] in ("ok","missing"):
                    f["status"] = "risk"
                elif f["status"]=="ok":
                    f["status"] = "missing"


def verify(report, read_original, *, signing=False):
    graph, policy = report["graph"],report["policy"]
    nodes = [n for n in graph["nodes"] if n["type"] in ("pdf_signature_purpose","signed_inspection_reference","inspection_report_reading","inspection_report_date","inspection_receipt_line")]
    edge_types = inspection_reports.EDGE_TYPES | delivery.EDGE_TYPES | set(signers.EDGES.values()) | {mandates.EDGE,mandates.FINAL_EDGE,"declares_signature_purpose"}
    edges = [e for e in graph["edges"] if e["type"] in edge_types]
    used_here = any(KEY in f or inspection_reports.DATES_KEY in f for f in report["findings"])
    version = tuple(map(int,policy.get("version","0").split(".")))
    if signing and version < REFERENCE_SINCE:
        positives = [f for f in report["findings"] if f["rule"] in ("H02","H04","H05") and f["status"]=="ok"]
        if positives:
            required = [r for r in sources(graph,read_original) if inspection_reports.requirement(r)]
            if any(cited(f,required) for f in positives):
                raise ValueError("验收签名明确引用检测或检验报告，本版相符结论尚未核对所指附件，请重新审计后签收。")
    if signing and version<MULTIPLE_SINCE:
        limited = [r for r in sources(graph,read_original) if r["scope"]=="quantity_only" and
                   ("coverage" in r or version<SINCE)]
        if any(f["rule"] in ("H01","H02") and cited(f,limited) for f in report["findings"]):
            raise ValueError("签名属性明确仅确认到货数量，本版尚未核对该签署范围，请重新审计后签收。")
    if version<SINCE:
        if KEY in graph or KEY in policy or nodes or edges or used_here:
            raise ValueError("旧版底稿出现未出具的签名原因判断")
        return
    rows = sources(graph,read_original,multiple=version>=MULTIPLE_SINCE)
    if version >= REFERENCE_SINCE:
        inspection_reports.attach(graph, rows, read_original, compare_scope=version>=inspection_report_scope.SINCE,
                                  compare_readings=version>=inspection_report_readings.SINCE,
                                  distinguish=version>=inspection_reports.SELECTION_SINCE,compare_dates=version>=inspection_reports.ISSUANCE_SINCE,
                                  compare_receipts=version>=delivery.SINCE,compare_signers=version>=signers.SINCE,
                                  compare_mandates=version>=mandates.SINCE,compare_terminal_limits=version>=mandates.FINAL_SINCE)
    expected = ledger(rows) if rows else None
    if (graph.get(KEY)!=expected or policy.get(KEY)!=(expected["format"] if expected else None)
            or (nodes,edges)!=source_graph(rows)):
        raise ValueError("签名原因、所属原件或图谱关系与所签 PDF 不符")
    expert = report.get("calls",{}).get("expert") or {}
    procedures = expert.get("input",{}).get("procedures",[])
    declared = [p for p in procedures if KEY in p]
    if any(inspection_reports.DATES_KEY in p and KEY not in p for p in procedures):
        raise ValueError("专家输入的检测报告出具日期缺少所属签名")
    if not rows and not used_here and not declared:
        return
    if "code_sha256" in policy and "signature_purposes.py" not in policy["code_sha256"]:
        raise ValueError("签名原因缺少出具时的规则源码")
    if expected and expected["format"] == REFERENCE_FORMAT and "inspection_reports.py" not in policy.get("code_sha256", {}):
        raise ValueError("签名所引检测报告缺少出具时的规则源码")
    if len(declared)!=sum(bool(cited(f,rows)) for f in report["findings"]):
        raise ValueError("专家输入含有多余或缺失的 PDF 签名原因")
    links = {(e["from"],e["to"]) for e in graph["edges"] if e["type"]=="supports_result" and e["evidence"]==[e["from"]]}
    references = {r["report_reference"]["id"] for r in rows if "report_reference" in r}
    reading_ids = {n["id"] for n in nodes if n["type"]=="inspection_report_reading"}
    date_ids = {n["id"] for n in nodes if n["type"]=="inspection_report_date"}
    receipt_ids = {n["id"] for n in nodes if n["type"]=="inspection_receipt_line"}
    if receipt_ids and "inspection_report_receipts.py" not in policy.get("code_sha256",{}):
        raise ValueError("报告签收核对缺少出具时的规则源码")
    if any(r.get("report_reference",{}).get("receipt_record",{}).get("signers") for r in rows) and "inspection_receipt_signers.py" not in policy.get("code_sha256",{}):
        raise ValueError("收件人与终验签认人比对缺少出具时的规则源码")
    if any(e["type"]==mandates.EDGE for e in edges) and "inspection_receipt_mandates.py" not in policy.get("code_sha256",{}):
        raise ValueError("报告代收委托书核对缺少出具时的规则源码")
    for f in report["findings"]:
        used = cited(f,rows)
        checks = [c for r in used if (ref:=r.get("report_reference")) and (c:=inspection_reports.payment_chronology(graph,f,ref))]
        dated = {c["report_ref"] for c in checks}
        if (f.get(inspection_reports.DATES_KEY)!=(checks or None) or date_ids.intersection(f["evidence"])!=dated or
                {d for d in date_ids if (d,"finding/"+f["id"]) in links}!=dated or
                any(inspection_reports.chronology_detail(c) not in f["detail"] or
                    delivery.adverse(c) and f["status"] not in ("risk","issue") for c in checks)):
            raise ValueError("所引报告出具日、本期回单、付款条款或审计发现与原件不符")
        if any(grant["doc"] not in f["scope"] for c in checks
               if (grant:=c.get("receipt",{}).get("signers",{}).get("receipt",{}).get("mandate"))):
            raise ValueError("报告代收委托书与本期实付检查的材料范围不符")
        selected = {c["reference"] for c in checks if "receipt" in c}
        receipt_sources = {s for row in used if (ref:=row.get("report_reference")) and ref["id"] in selected for s in delivery.evidence(ref)}
        if (any(s not in f["evidence"] or (s,"finding/"+f["id"]) not in links for s in receipt_sources) or
                receipt_ids.intersection(f["evidence"])!=receipt_ids.intersection(receipt_sources) or
                {s for s in receipt_ids if (s,"finding/"+f["id"]) in links}!=receipt_ids.intersection(receipt_sources)):
            raise ValueError("签收单原行与所引报告、本期回单或检查项不符")
        if reading_ids:
            expected_readings = {n["id"] for row in used if (ref:=row.get("report_reference")) for n in inspection_reports.reading_nodes(ref)}
            if (reading_ids.intersection(f["evidence"]) != expected_readings or
                    {r for r in reading_ids if (r,"finding/"+f["id"]) in links} != expected_readings):
                raise ValueError("检测报告逐台读数与检查项的适用范围不符")
        if references.intersection(f["evidence"]) != {r["report_reference"]["id"] for r in used if "report_reference" in r}:
            raise ValueError("签名所引检测报告与检查项范围不符")
        if f.get(KEY)!=([r["id"] for r in used] or None) or any(
                ref not in f["evidence"] or (ref,"finding/"+f["id"]) not in links for r in used for ref in (r["id"],r["doc"],r["source"])):
            raise ValueError("审计程序引用的签名原因与签署文件不符")
        for row in used:
            if ref := row.get("report_reference"):
                final = ref.get("receipt_record",{}).get("signers",{}).get("acceptance")
                if f["rule"]=="H02" and final and (signers.detail("acceptance",final) not in f["detail"] or
                        final["state"]=="different" and f["status"] not in ("risk","issue") or
                        final.get("mandate_limit") and final["mandate_limit"]["doc"] not in f["scope"] or
                        any(s not in f["evidence"] or (s,"finding/"+f["id"]) not in links for s in signers.acceptance_evidence(final))):
                    raise ValueError("终验签认栏与合同指定人的原行、姓名或发现等级不符")
                if ref.get("other_reports") and inspection_reports.selection_detail(graph,f,ref) not in f["detail"]:
                    raise ValueError("所引报告与另附报告的编号或本期付款日期核对不符")
                if coverage := ref.get("coverage"):
                    if ("inspection_report_scope.py" not in policy.get("code_sha256",{}) or
                            inspection_report_scope.detail(coverage) not in f["detail"] or
                            coverage["state"]=="short" and f["status"] not in ("risk","issue")):
                        raise ValueError("检测台数、适用范围或专家所据的范围检查程序与出具结果不符")
                    if readings := coverage.get("readings"):
                        state = readings["state"]
                        if ("inspection_report_readings.py" not in policy.get("code_sha256",{}) or
                                state in ("outside","identity","repeated","records") and f["status"] not in ("issue","risk") or
                                state=="outside" and f["rule"]=="H02" and f["status"]!="issue"):
                            raise ValueError("报告逐台读数的规则或发现等级与本版证据不符")
                if (f["status"]=="ok" or inspection_reports.MESSAGES[ref["state"]] not in f["detail"] or any(
                        source not in f["evidence"] or (source, "finding/"+f["id"]) not in links
                        for source in inspection_reports.sources(ref))):
                    raise ValueError("签名所引检测报告与审计发现的原件依据或结论不符")
        if used and (not expert.get("response_id") or not any(p.get("rule")==f["rule"] and p.get("status")==f["status"] and
                p.get("observation")==f["detail"] and p.get("evidence")==f["evidence"] and p.get("stage")==f.get("stage")
                and p.get(KEY)==used and p.get(inspection_reports.DATES_KEY)==(checks or None) for p in declared)):
            raise ValueError("专家检查与本项所据的签名原因不符")
    if signing and REFERENCE_SINCE <= version < inspection_report_readings.SINCE and any(
            r.get("report_reference",{}).get("state")=="matched" for r in rows):
        checked = [dict(r) for r in rows]
        inspection_reports.attach(graph,checked,read_original,distinguish=False,compare_dates=False)
        short = [r for r in checked if r.get("report_reference",{}).get("coverage",{}).get("state")=="short"]
        if version<inspection_report_scope.SINCE and any(cited(f,short) for f in report["findings"]):
            raise ValueError("所引检测报告明确列出的台数低于合同条款下限，本版尚未列明这项差额，请重新审计后签收。")
        affected = [r for r in checked if r.get("report_reference",{}).get("coverage",{}).get("readings",{}).get("state")
                    in ("outside","identity","repeated","records")]
        if any(cited(f,affected) for f in report["findings"]):
            raise ValueError("所引报告的逐台测温记录与限值、设备或台数存在差异，本版尚未列明，请重新审计后签收。")
    if signing and REFERENCE_SINCE<=version<inspection_reports.ISSUANCE_SINCE:
        prior = {r["id"]:r["report_reference"]["state"] for r in rows if r.get("report_reference")}
        if not {"multiple","matched"}.intersection(prior.values()):
            return
        checked = [dict(r) for r in rows]
        inspection_reports.attach(graph,checked,read_original)
        for row in checked:
            ref = row.get("report_reference")
            if not ref or not any(cited(f,[row]) for f in report["findings"]):
                continue
            if any(cited(f,[row]) and (c:=inspection_reports.payment_chronology(graph,f,ref)) and c["days"]>0 for f in report["findings"]):
                raise ValueError("签名所引报告的出具日期晚于本期验收款，本版尚未列明付款时点的证据差异，请重新审计后签收。")
            if version>=inspection_reports.SELECTION_SINCE:
                continue
            if prior[row["id"]]=="matched" and ref["state"] in ("multiple","uncertain"):
                raise ValueError("所引检测报告有其他待辨认的附件，本版的归属依据不足，请重新审计后签收。")
            coverage = ref.get("coverage",{})
            if prior[row["id"]]=="multiple" and ref.get("other_reports") and (coverage.get("state")=="short" or
                    coverage.get("readings",{}).get("state") in ("outside","identity","repeated","records")):
                raise ValueError("本版将多份检测报告列为待辨认，所引报告可按原件编号定位且存在检测差异，请重新审计后签收。")
    if signing and REFERENCE_SINCE<=version<delivery.SINCE and any(r.get("report_reference",{}).get("state") in ("multiple","matched") for r in rows):
        checked = [dict(r) for r in rows]
        inspection_reports.attach(graph,checked,read_original,compare_signers=False)
        for r in checked:
            ref = r.get("report_reference") or {}
            if ref.get("receipt_record") and any(cited(f,[r]) and (c:=inspection_reports.payment_chronology(graph,f,ref))
                    and delivery.adverse(c) for f in report["findings"]):
                raise ValueError("签收单与本期付款时点或所收报告版本存在差异，请重新审计后签收。")
    if signing and REFERENCE_SINCE<=version<signers.SINCE and any(r.get("report_reference",{}).get("state") in ("multiple","matched") for r in rows):
        checked = [dict(r) for r in rows]
        inspection_reports.attach(graph,checked,read_original,compare_mandates=False)
        for r in checked:
            ref = r.get("report_reference") or {}
            differs = {k for k,p in ref.get("receipt_record",{}).get("signers",{}).items() if p["state"]=="different"}
            if differs and any(cited(f,[r]) and (f["rule"]=="H02" and "acceptance" in differs or
                    inspection_reports.payment_chronology(graph,f,ref)) for f in report["findings"]):
                raise ValueError("合同指定的报告收件人或终验签认人与实际单据所列姓名不同，请重新审计后签收。")
    if signing and REFERENCE_SINCE<=version<mandates.SINCE and len(graph["documents_by_kind"].get("power_of_attorney",[]))==1:
        checked = [dict(r) for r in rows]
        inspection_reports.attach(graph,checked,read_original)
        for row in checked:
            ref = row.get("report_reference") or {}
            checks = ref.get("receipt_record",{}).get("signers",{})
            grant = checks.get("receipt",{}).get("mandate")
            final_differs = checks.get("acceptance",{}).get("state")=="different"
            for finding in report["findings"]:
                if not cited(finding,[row]):
                    continue
                if (final_differs and finding["rule"]=="H02" or
                        (final_differs or grant and not mandates.covers_receipt(grant)) and
                        inspection_reports.payment_chronology(graph,finding,ref)):
                    raise ValueError("本版未列明报告代收委托书的限制或终验签认的姓名差异，请重新审计后签收。")
