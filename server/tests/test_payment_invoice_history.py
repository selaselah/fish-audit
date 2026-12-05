"""Signed invoice comparisons follow the allocations whose F08 proved the current original."""

import unittest
from io import BytesIO
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

import batch_field_fixture as fixture
import test_payment_attachment_citations as citations
import test_payment_batch as batch
from config import TRAVEL
from payment_chat_scope import project
from payment_chat import selection
from test_invoice_identity import CODES, NUMBER


def sample(code):
    request = fixture.application()
    for line in request["expense_lines"]:
        for part in line["allocations"]:
            if part["name"] == batch.PARTIES[0]:
                part["invoice_id"] = NUMBER
    materials = fixture.materials(misread=False)
    name, _, reading, kind, targets = materials[0]
    number = next(f for f in reading["facts"] if f["field"] == "invoice_id")
    number.update(value=NUMBER, quote="发票号码：" + NUMBER)
    if code:
        reading["facts"].append({"field": "invoice_code", "value": code, "quote": "发票代码：" + code, "region": "top"})
    raw = batch.original([*reading["facts"], {"quote": "项目名称 | 数量 | 含税金额（人民币元）"},
                          {"quote": fixture.FIRST + " | 1 项 | 600.00"}, {"quote": batch.PROJECT + " | 1 项 | 3000.00"}], False)
    materials[0] = name, raw, reading, kind, targets
    return request, materials


class PaymentInvoiceHistoryTests(unittest.TestCase):
    setUp = batch.PaymentBatchTests.setUp
    issue = citations.DeclaredCitationsTests.issue

    def sign_parent(self):
        self.issue(*sample(CODES[0]))
        signed = self.client.post("/api/cases/" + self.case + "/signoff", json={
            "rev": 1, "reviewer": "前案财务", "decision": "return", "note": "前单退回，请核实现场服务的付款条件。"})
        self.assertEqual(signed.status_code, 200, signed.json)
        return self.case

    def test_same_original_and_excluded_short_number_reach_only_their_own_allocations(self):
        prior = self.sign_parent()
        self.issue(*sample(CODES[1]))
        report = self.bundle["report"]
        by_number = {f["invoice_lookup"]["number"]["value"]: f for f in report["findings"] if f["rule"] == "I02"}
        hit, excluded = by_number[batch.NUMBERS[1]], by_number[NUMBER]
        self.assertEqual((hit["status"], excluded["status"]), ("risk", "ok"))
        self.assertEqual([c["comparison"] for c in excluded["invoice_lookup"]["candidates"]], ["different"])
        self.assertEqual([c["comparison"] for c in hit["invoice_lookup"]["candidates"]], ["same"])
        self.assertEqual({m["case_id"] for m in report["graph"]["prior_invoices"]}, {prior})
        for key, check, other in [("payment/expense/2/1", hit, excluded), ("payment/expense/2/2", hit, excluded),
                                  ("payment/expense/1/1", excluded, hit), ("payment/expense/1/2", excluded, hit)]:
            scope = project(report, self.bundle["payment_rows"], key)
            self.assertIn(check["id"], scope["checks"], key)
            self.assertNotIn(other["id"], scope["checks"], key)
            self.assertIn(key, check["evidence"])
        fee = self.bundle["expense_review"]["expense_lines"][1]
        self.assertEqual(fee["checks"].count(hit["id"]), 1)
        self.assertNotIn(hit["id"], fee["allocations"][0]["attention"])
        self.assertIn(hit["id"], fee["allocations"][1]["attention"])

    def test_missing_code_and_wrong_payee_keep_their_own_scope(self):
        self.sign_parent()
        request, materials = sample(None)
        request["expense_lines"][1]["allocations"][1]["invoice_id"] = NUMBER
        self.issue(request, materials)
        report = self.bundle["report"]
        history = [f for f in report["findings"] if f["rule"] == "I02"]
        short = next(f for f in history if f["invoice_lookup"]["number"]["value"] == NUMBER)
        self.assertEqual(short["status"], "missing")
        self.assertEqual([c["comparison"] for c in short["invoice_lookup"]["candidates"]], ["uncertain"])
        rejected = project(report, self.bundle["payment_rows"], "payment/expense/2/1")
        self.assertFalse({f["id"] for f in history} & rejected["checks"])
        self.assertIn(short["id"], project(report, self.bundle["payment_rows"], "payment/expense/1/2")["checks"])

    def test_finance_opens_the_signed_edition_and_reports_keep_both_usages(self):
        self.issue(*sample(CODES[0]))
        prior = self.case
        self.store.review(prior, 1, "初核财务", "请复核付款条件。", "escalate")
        pin, = self.store.detail(prior)["referrals"]
        check = next(f["id"] for f in self.bundle["report"]["findings"] if f["status"] != "ok")
        self.store.resolve_referral(prior, 1, pin["report_hash"], pin["signoff_hash"], "第二位财务",
                                    "补交现场服务验收记录后再核。", "return", [check])
        self.issue(*sample(CODES[1]))
        hit = next(m for m in self.bundle["report"]["graph"]["prior_invoices"] if m["comparison"] == "same")
        self.assertEqual((hit["case_id"], hit["rev"], hit["decision"], hit["source"]["line"]), (prior, 2, "return", 4))
        params = {"basis": hit["report_hash"], "signoff": hit["signoff_hash"]}
        route = f"/api/cases/{prior}/reports/2/signed-decision"
        reply = self.client.get(route, query_string=params)
        self.assertEqual(reply.status_code, 302)
        self.assertEqual(parse_qs(urlsplit(reply.location).query), {"rev":["2"], "quality_report":[params["basis"]],
                         "report_signoff":[params["signoff"]], "report_section":["report-outcome"]})
        signed = self.client.get(route.replace("signed-decision","inspection-report"), query_string=params)
        self.assertIn("补交现场服务验收记录后再核。", signed.get_data(as_text=True))
        for changed in ({"basis": "0"*64}, {"signoff": pin["signoff_hash"]}):
            self.assertEqual(self.client.get(route, query_string={**params, **changed}).status_code, 409)
        self.assertEqual(self.client.get(route, query_string={"basis": params["basis"]}).status_code, 400)
        self.assertEqual(self.client.get(route.replace("/api/cases", "/api/employee/cases"), query_string=params).status_code, 403)
        for fmt in ("html", "md"):
            view = self.client.get(self.url + "/inspection-report", query_string={"basis":self.bundle["sha256"], "format":fmt})
            self.assertEqual(view.status_code, 200)
            for text in (route, params["basis"], params["signoff"], "同号异代码，已排除", "设备调试费", "现场服务费", "前案发票代码"):
                self.assertIn(text, view.get_data(as_text=True))
        archive = self.client.get(self.url + "/bundle")
        self.assertEqual(archive.status_code, 200)
        self.assertEqual(batch.verify(BytesIO(archive.data), strict_rules=True)[:2], (self.case, 1))
        archive.close()

    def test_chat_limits_historical_comparisons_to_the_named_payee_and_bank_evidence(self):
        self.sign_parent()
        self.issue(*sample(CODES[1]))
        report = self.bundle["report"]
        focus = project(report, self.bundle["payment_rows"], "payment/expense-line/2")
        hit = next(f["id"] for f in report["findings"] if f["rule"] == "I02" and f["status"] == "risk")
        def ask(question, chosen=hit):
            with patch("payment_chat.structured", return_value=({"requested_record":"invoice_history",
                       "answer":{"kind":"findings","refs":[chosen]}}, {"model":"fixture", "response_id":"history-selection"})):
                return selection(report, None, [], question, focus)
        self.assertEqual(ask(batch.PARTIES[1] + "的发票在前案是怎么签收的？")["findings"], [hit])
        self.assertEqual(ask(batch.PARTIES[0] + "的发票在前案是怎么签收的？")["kind"], "unsupported")
        self.assertEqual(ask("票号 00001234 在前案是怎么签收的？")["kind"], "unsupported")
        self.assertEqual(ask("票号 " + batch.NUMBERS[1] + " 在前案是怎么签收的？")["findings"], [hit])
        excluded = next(f["id"] for f in report["findings"] if f["rule"]=="I02" and f["status"]=="ok")
        for code in CODES:
            self.assertEqual(ask("票号 00001234 和代码 " + code + " 在前案如何比对？", excluded)["findings"], [excluded])
        self.assertEqual(ask("票号 00001234 和代码 099926009999 在前案如何比对？", excluded)["kind"], "unsupported")
        self.assertEqual(ask("前案财务签收说明实际重复打款了吗？")["reason"], "bank_execution")

    def test_approved_nonpayment_workpaper_opens_its_own_signed_verdict(self):
        _, materials = sample(CODES[0])
        name, raw, reading, _, _ = materials[1]
        self.outputs[batch.sha(raw)] = reading
        submitted = self.client.post("/api/cases", data={"title":"异种单据前案", "profile":TRAVEL,
            "submitter_name":"前案经办人", "submitter_department":"行政", "files":(BytesIO(raw),name)})
        self.assertEqual(submitted.status_code, 202, submitted.json)
        prior = submitted.json["id"]
        self.worker.run(self.store.claim())
        signed = self.client.post("/api/cases/" + prior + "/signoff", json={
            "rev":1, "reviewer":"演练财务", "decision":"approve", "note":"人工已核对该版差旅资料。"})
        self.assertEqual(signed.status_code, 200, signed.json)
        self.issue(*sample(CODES[1]))
        hit, = self.bundle["report"]["graph"]["prior_invoices"]
        self.assertEqual((hit["case_id"], hit["comparison"], hit["decision"]), (prior, "same", "approve"))
        reply = self.client.get(f"/api/cases/{prior}/reports/1/signed-decision",
                                query_string={"basis":hit["report_hash"],"signoff":hit["signoff_hash"]})
        self.assertEqual(reply.status_code, 302)
        self.assertEqual(parse_qs(urlsplit(reply.location).query), {"rev":["1"],"walktab":["report"]})
        final = self.client.get(reply.location)
        self.assertIn("case/" + prior, final.location)
