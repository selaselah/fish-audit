"""Only the selected allocation and this submission's original accompany a signed invoice query."""

from copy import deepcopy
from io import BytesIO
import json
import unittest

import peer_payment_returns as returns
import peer_review
import supplements
import test_payment_invoice_history as history
import test_payment_batch as batch
from test_invoice_identity import CODES


SERVICE = "payment/expense/2/1"
EQUIPMENT = "payment/expense/2/2"
NEW_NUMBER = "00000000000000023948"


def equipment_invoice():
    _, reading = batch.invoice(batch.PARTIES[1], NEW_NUMBER, "800.00")
    rows = ["项目名称 | 数量 | 含税金额（人民币元）", "设备调试费 | 1 项 | 800.00"]
    raw = batch.original([*reading["facts"], *({"quote": line} for line in rows)], False)
    return "补交设备调试费发票.pdf", raw, reading, "invoice", [{"expense": 3, "allocation": 1}]


class PaymentInvoiceReturnTests(unittest.TestCase):
    setUp = history.PaymentInvoiceHistoryTests.setUp
    issue = history.PaymentInvoiceHistoryTests.issue
    sign_parent = history.PaymentInvoiceHistoryTests.sign_parent

    def current(self, code=CODES[1]):
        self.prior = self.sign_parent()
        self.issue(*history.sample(code))
        self.report = self.bundle["report"]
        self.root = "/api/cases/" + self.case
        self.own = "/api/employee/cases/" + self.case
        self.hit = next(f for f in self.report["findings"] if f["rule"] == "I02" and f["status"] == "risk")
        self.keys = [{"finding": self.hit["id"], "expense": key} for key in (SERVICE, EQUIPMENT)]

    def initial(self, targets):
        return self.client.post(self.root + "/signoff", json={
            "rev": 1, "reviewer": "本单财务", "decision": "return", "note": "请核对指定分配。",
            "return_target": {"kind": "expense_items", "basis": self.bundle["sha256"], "findings": targets}})

    def test_initial_returns_one_of_two_usages_with_only_this_invoice_and_its_item(self):
        self.current()
        reply = self.client.get(self.url + "/return-items", query_string={"basis": self.bundle["sha256"]})
        self.assertEqual(reply.status_code, 200, reply.json)
        options = [i for i in reply.json["items"] if i["rule"] == "I02"]
        self.assertEqual([(i["finding"], i["expense"], i["amount"]) for i in options],
                         [(self.hit["id"], SERVICE, "2000.00"), (self.hit["id"], EQUIPMENT, "800.00")])
        for invalid in ([self.hit["id"]], [self.keys[1]] * 2, [{**self.keys[1], "expense": "payment/expense/1/2"}],
                        [{**self.keys[1], "requirement": "替换原文"}], [{"finding": [], "expense": EQUIPMENT}]):
            response = self.initial(invalid)
            self.assertEqual(response.status_code, 409, response.json)
        self.assertFalse(self.store.detail(self.case)["decisions"])
        self.assertEqual(self.initial(self.keys[1:]).status_code, 200)
        decision = self.client.get(self.own).json["decisions"][-1]
        item, = decision["return_items"]
        self.assertEqual((item["expense_line"], item["expense"], item["amount"]), (3, EQUIPMENT, "800.00"))
        self.assertEqual([(s["doc"], s["line"]) for s in item["sources"]], [("d02", 4), ("d02", 7)])
        self.assertIn("设备调试费", item["sources"][1]["quote"])
        self.assertTrue(all(s["rects"] for s in item["sources"]))
        for secret in (self.prior, "前案财务", "前单退回", "2000.00", "prior/"):
            self.assertNotIn(secret, json.dumps(item, ensure_ascii=False))
        page = self.own + "/documents/d02/pages/1"
        source = {"return_rev": 1, "return_item": item["finding"], "return_expense": EQUIPMENT}
        for s in item["sources"]:
            with self.client.get(page, query_string={**source, "return_ref": s["ref"]}) as res:
                self.assertEqual(res.status_code, 200)
        for key, ref in ((SERVICE, item["sources"][0]["ref"]), (EQUIPMENT, "expense-item/d02/p1/l6")):
            self.assertEqual(self.client.get(page, query_string={**source, "return_expense": key, "return_ref": ref}).status_code, 404)
        self.assertNotEqual(self.client.get(page, query_string={
            "return_rev": 1, "return_item": item["finding"], "return_line": 4}).status_code, 200)
        original = self.store.detail(self.case)["decisions"][-1]
        supplements.verify_target(self.report, self.bundle["sha256"], original)
        altered = deepcopy(original)
        altered["return_target"]["items"][0]["expense"] = SERVICE
        with self.assertRaises(ValueError):
            supplements.verify_target(self.report, self.bundle["sha256"], altered)
        with self.client.get(self.url + "/bundle") as archive:
            self.assertEqual(batch.verify(BytesIO(archive.data), strict_rules=True)[:2], (self.case, 1))

    def test_peer_selects_two_allocations_of_one_finding_and_signs_both_originals(self):
        self.current()
        self.store.review(self.case, 1, "初核财务", "转交同票疑点。", "escalate")
        pin, = self.store.detail(self.case)["referrals"]
        body = {**{k: pin[k] for k in ("rev", "report_hash", "signoff_hash")}, "reviewer": "复核财务",
                "decision": "return", "note": "请按两笔要求补交。", "findings": [self.hit["id"]], "return_findings": self.keys[::-1]}
        other = next(f["id"] for f in self.report["findings"] if f["rule"] == "F08")
        self.assertEqual(self.client.post(self.root + "/peer-review", json={**body, "findings": [other]}).status_code, 400)
        response = self.client.post(self.root + "/peer-review", json=body)
        self.assertEqual(response.status_code, 200, response.json)
        items = self.client.get(self.own).json["decisions"][-1]["return_items"]
        self.assertEqual([i["expense"] for i in items], [EQUIPMENT, SERVICE])
        with self.store.connect() as db:
            raw, first = self.store.signed_version(db, self.case, 1)
            sealed, second = self.store.signed_version(db, self.case, 2)
        saved = json.loads(sealed)
        peer_review.verify_review(saved, raw, first, second)
        saved["peer_review"]["return_items"][1]["sources"] = items[0]["sources"]
        with self.assertRaises(ValueError):
            peer_review.verify_review(saved, raw, first, second)
        with self.client.get(self.root + "/reports/2/bundle") as archive:
            self.assertEqual(batch.verify(BytesIO(archive.data), strict_rules=True)[:2], (self.case, 2))

    def test_short_number_with_unresolved_code_requests_identity_evidence(self):
        self.current(None)
        uncertain = [i for i in returns.options(self.report) if i["rule"] == "I02" and i["payee"] == batch.PARTIES[0]]
        self.assertEqual(len(uncertain), 2)
        self.assertTrue(all("代码" in i["requirement"] and "重复付款" not in i["requirement"] for i in uncertain))
        previous = {**self.report, "policy": {**self.report["policy"], "version": "2026.12.05.10"}}
        self.assertFalse(any(i["rule"] == "I02" for i in returns.options(previous)))

    def test_general_payment_with_a_confirmed_photo_uses_the_page_without_inventing_a_text_line(self):
        self.sign_parent()
        _, reading = batch.invoice(batch.PARTIES[1], batch.NUMBERS[1], "800.00")
        descriptions = ["现场服务费", "设备调试费"]
        for value in descriptions:
            reading["facts"].append({"field": "subject", "value": value, "quote": "项目名称：" + value, "region": "middle"})
        photo = batch.original(reading["facts"], True)
        request = {"payer": batch.PAYER, "currency": "CNY", "total": "2800", "expense_lines": [
            {"description": desc, "amount": amount, "allocations": [{"name": batch.PARTIES[1], "amount": amount,
             "invoice_id": batch.NUMBERS[1], "account": "1234567891002", "reference": "HT-B"}]}
            for desc, amount in zip(descriptions, ("2000", "800"))]}
        self.issue(request, [("演练发票照片.jpg", photo, reading, "invoice", [{"expense": 1}, {"expense": 2}])])
        self.assertEqual(self.bundle["expense_review"]["payment_type"], "general")
        self.assertFalse(any(i["rule"] == "I02" for i in returns.options(self.bundle["report"])))
        facts = [f["id"] for f in self.bundle["report"]["graph"]["facts"]]
        self.store.review(self.case, 1, "本单财务", "已逐项核对原照片上的票号、项目和购销方。", "confirm", facts)
        self.worker.run(self.store.claim())
        url = "/api/cases/" + self.case + "/reports/2"
        bundle = self.client.get(url).json
        items = [i for i in returns.options(bundle["report"]) if i["rule"] == "I02"]
        self.assertEqual([i["amount"] for i in items], ["2000.00", "800.00"])
        item = items[1]
        source, = item["sources"]
        self.assertEqual((source["kind"], source["ref"], source["rects"]), ("page", "d01/p1", []))
        self.assertFalse({"line", "quote", "text_sha256"} & source.keys())
        response = self.client.post("/api/cases/" + self.case + "/signoff", json={
            "rev": 2, "reviewer": "本单财务", "decision": "return", "note": "请说明设备调试费的申报用途。",
            "return_target": {"kind": "expense_items", "basis": bundle["sha256"], "findings": [returns.selector(item)]}})
        self.assertEqual(response.status_code, 200, response.json)
        pin = self.client.get(url).json["payment_signoff"]["sha256"]
        for fmt in ("html", "md"):
            reply = self.client.get(url + "/inspection-report", query_string={"basis": bundle["sha256"], "format": fmt, "signoff": pin})
            self.assertEqual(reply.status_code, 200, reply.json)
            self.assertIn("walkdoc=d01", reply.get_data(as_text=True))
            self.assertNotIn("页第  行", reply.get_data(as_text=True))
        params = {"return_rev": 2, "return_item": item["finding"], "return_expense": item["expense"], "return_ref": source["ref"]}
        with self.client.get("/api/employee/cases/" + self.case + "/documents/d01/pages/1", query_string=params) as page:
            self.assertEqual(page.status_code, 200)
        with self.client.get(url + "/bundle") as archive:
            self.assertEqual(batch.verify(BytesIO(archive.data), strict_rules=True)[:2], (self.case, 2))

    def supplement(self, replace, *, both_usages=False):
        self.current()
        self.assertEqual(self.initial(self.keys if both_usages else self.keys[1:]).status_code, 200)
        request, originals = history.sample(CODES[1])
        links = {"parent": self.case, "rev": 1, "basis": self.bundle["sha256"],
                 "items": [{"previous": EQUIPMENT, "expense": 3, "allocation": 1}]}
        data = {"rev": "1", "retain": ["d01", "d02"], "title": "合成付款补件", "submitter_department": "采购", "note": "补充本次分配的凭证。"}
        materials = [("d01", originals[0], originals[0][4]), ("d02", originals[1], [{"expense": 2, "allocation": 2}])]
        if replace:
            invoice = equipment_invoice()
            self.outputs[batch.sha(invoice[1])] = invoice[2]
            data["files"] = [(BytesIO(invoice[1]), invoice[0])]
            request["expense_lines"][2]["allocations"][0]["invoice_id"] = NEW_NUMBER
            materials.append(("d03", invoice, invoice[4]))
        else:
            materials[1][2].append({"expense": 3, "allocation": 1})
        retained = {d["id"]: d["sha256"] for d in self.report["graph"]["documents"]}
        uses = [{"doc": doc, "sha256": retained.get(doc) or batch.sha(material[1]), "kind": "invoice", "targets": targets}
                for doc, material, targets in materials]
        data["payment_request"] = json.dumps({**request, "allocation_links": links, "attachment_uses": uses})
        reply = self.client.post(self.own + "/supplements", data=data, content_type="multipart/form-data")
        self.assertEqual(reply.status_code, 202, reply.json)
        child = reply.json["id"]
        self.worker.run(self.store.claim())
        route = "/api/cases/" + child + "/reports/1"
        bundle = self.client.get(route).json
        self.assertFalse(bundle.get("payment_signoff"))
        changes = bundle["report"]["supplement"]["return_items_followup"]["items"]
        self.assertEqual(len(changes), 2 if both_usages else 1)
        change, = [c for c in changes if c["returned"]["expense"] == EQUIPMENT]
        self.assertEqual((change["state"], change["expense"], change["returned"]["expense"]), ("matched", EQUIPMENT, EQUIPMENT))
        self.assertEqual([s["line"] for s in change["returned"]["sources"]], [4, 7])
        self.assertEqual(change["declaration"]["previous_line"], 3)
        return child, bundle, change, route

    def test_employee_keeps_the_original_and_the_new_check_still_reports_the_same_number(self):
        _, bundle, change, _ = self.supplement(False)
        self.assertEqual(change["status"], "risk")
        self.assertEqual([s["source_sha256"] for s in change["sources"]], [s["source_sha256"] for s in change["returned"]["sources"]])
        check = next(f for f in bundle["report"]["findings"] if f["id"] == change["finding"])
        self.assertTrue(any(c["comparison"] == "same" for c in check["invoice_lookup"]["candidates"]))

    def test_replacement_and_unchanged_sibling_have_separate_findings_before_whole_payment_signoff(self):
        child, bundle, change, route = self.supplement(True)
        self.assertEqual(change["status"], "ok")
        self.assertEqual([(s["doc"], s["line"]) for s in change["sources"]], [("d03", 4), ("d03", 6)])
        self.assertNotEqual(change["returned"]["sources"][0]["source_sha256"], change["sources"][0]["source_sha256"])
        sibling, = [f for f in bundle["report"]["findings"] if f["rule"] == "I02" and SERVICE in f["evidence"]]
        self.assertEqual(sibling["status"], "risk")
        self.assertNotIn(EQUIPMENT, sibling["evidence"])
        for fmt in ("html", "md"):
            report = self.client.get(route + "/inspection-report", query_string={"basis": bundle["sha256"], "format": fmt})
            self.assertEqual(report.status_code, 200, report.json)
            self.assertIn("fact=d03", report.get_data(as_text=True))
        batch.PaymentBatchTests.record_fixture_reviews(self, child, bundle)
        signed = self.client.post("/api/cases/" + child + "/signoff", json={
            "rev": 1, "reviewer": "本单财务", "decision": "approve", "note": "核对换票、前单退回以及其余分配后签收。"})
        self.assertEqual(signed.status_code, 200, signed.json)
        self.assertEqual(self.client.get(self.own).json["decisions"][-1]["decision"], "return")
        with self.client.get(route + "/bundle") as archive:
            self.assertEqual(batch.verify(BytesIO(archive.data), strict_rules=True)[:2], (child, 1))
