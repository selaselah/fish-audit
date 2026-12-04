from io import BytesIO
import json
import unittest

import pypdfium2 as pdfium
import test_payment_batch as batch
import test_payment_delivery_scope as delivery
import test_payment_fee_acceptance as acceptance


def joined_pages(*pages):
    out = BytesIO()
    with pdfium.PdfDocument.new() as document:
        for raw in pages:
            with pdfium.PdfDocument(raw) as page:
                document.import_pages(page)
        document.save(out)
    return out.getvalue()


def invoice_with_detail_page(name, number, price):
    _, header = batch.invoice(name, number, price)
    detail = ["费用明细（续页）", "项目名称 | 数量 | 含税金额（人民币元）", batch.PROJECT + " | 1 项 | " + price]
    raw = joined_pages(batch.original(header["facts"], False), batch.original([{"quote": q} for q in detail], False))
    return raw, (header, {"facts": [], "quality": "readable"})


class DeclaredCitationsTests(unittest.TestCase):
    setUp = batch.PaymentBatchTests.setUp

    def issue(self, request, materials):
        uses, files = [], []
        for i, (name, raw, reading, kind, targets) in enumerate(materials, 1):
            self.outputs[batch.sha(raw)] = reading
            uses.append({"doc": f"d{i:02d}", "sha256": batch.sha(raw), "kind": kind, "targets": targets})
            files.append((BytesIO(raw), name if "." in name else name + ".pdf"))
        submitted = self.client.post("/api/employee/payment-requests", data={
            "title": "合成多页付款资料", "submitter_department": "采购", "files": files,
            "payment_request": json.dumps({**request, "attachment_uses": uses})})
        self.assertEqual(submitted.status_code, 202, submitted.json)
        self.case = submitted.json["id"]
        self.worker.run(self.store.claim())
        self.url = "/api/cases/" + self.case + "/reports/1"
        self.bundle = self.client.get(self.url).json

    def read(self, **query):
        return self.client.get(self.url + "/declared-citations", query_string={"basis": self.bundle["sha256"], **query})

    def test_invoice_opens_on_the_allocations_amount_page_and_an_unrelated_document_stays_a_declaration(self):
        first = batch.invoice(batch.PARTIES[0], batch.NUMBERS[0], "3000.00")
        second = invoice_with_detail_page(batch.PARTIES[1], batch.NUMBERS[1], "1700.00")
        neutral = batch.original([{"quote": "演练附件"}], False)
        # Assign the first party's genuine invoice to both recipients, as an employee could do by mistake.
        self.issue(batch.application(), [
            ("双方材料", *first, "invoice", [{"expense": 1}]),
            ("乙方发票", *second, "invoice", [{"expense": 1, "allocation": 2}]),
            ("付款说明", neutral, {"quality": "readable", "facts": []}, "other", [])])
        right = self.read(expense_line=1, expense="payment/expense/2/1")
        self.assertEqual(right.status_code, 200, right.json)
        files = {f["doc"]: f for f in right.json["files"]}
        self.assertEqual(set(files), {"d01", "d02"})
        self.assertTrue(all(p["owner"]["kind"] != "allocation" for p in files["d01"]["positions"]))
        points = files["d02"]["positions"]
        self.assertEqual([p["page"] for p in points], [2, 1])
        self.assertEqual((points[0]["line"], points[0]["kind"], points[0]["owner"]["payee"]), (3, "expense_line", batch.PARTIES[1]))
        self.assertTrue(points[0]["finding"].startswith("F09-"))
        for point in points:
            page = self.client.get(self.url + "/documents/d02/page-citations",
                                   query_string={"page": point["page"], "basis": self.bundle["sha256"]}).json
            self.assertEqual(point["page_sha256"], page["page_sha256"])
            self.assertTrue(any(use["finding"] == point["finding"] and use["ref"] == point["ref"]
                                for group in page["groups"] for src in group["sources"] for use in src["uses"]))
        left = self.read(payrow=1)
        self.assertEqual([f["doc"] for f in left.json["files"]], ["d01"])
        self.assertEqual(len(self.read().json["files"]), 3)
        for args, status in [({"basis": "0"*64}, 409), ({"expense": "payment/expense/2/1"}, 400),
                             ({"expense_line": 2}, 404), ({"expense_line": [1, 1]}, 400), ({"payrow": 9}, 404),
                             ({"expense_line": 1, "expense": "payment/expense/3/1"}, 404),
                             ({"expense_line": 1, "payrow": 1}, 400)]:
            self.assertEqual(self.read(**args).status_code, status, args)
        forbidden = self.client.get(self.url.replace("/api/cases", "/api/employee/cases") + "/declared-citations",
                                    query_string={"basis": self.bundle["sha256"]})
        self.assertEqual(forbidden.status_code, 403)
        page = self.store.files / self.case / "d02" / "2.jpg"
        page.write_bytes(page.read_bytes()+b"x")
        self.assertEqual(self.read(expense_line=1).status_code, 409)

    def test_shared_contract_and_acceptance_refer_back_to_each_expenses_own_clause_and_opinion(self):
        projects = [delivery.SERVICE, delivery.MIGRATION]
        amounts = ["17700", "1060"]
        clauses = ["交付项目：" + projects[0], "排除项目：" + projects[1]]
        front, _, front_reading = delivery.contract(clauses[0])
        continuation = batch.original([{"quote": "第二页"}, {"quote": clauses[1]}], False)
        invoice, _, reading = delivery.material("invoice", "增值税普通发票", lines=[
            "费用项目：" + project + " | 含税金额：人民币 " + amount + ".00 元" for project, amount in zip(projects, amounts)])
        items = [acceptance.item(projects[0], "合格"), acceptance.item(projects[1], "不合格")]
        receipt, _, verdict = acceptance.receipt(*items)
        request = {"currency": "CNY", "payer": delivery.BUYER, "total": "18760", "expense_lines": [
            {"description": project, "amount": amount, "allocations": [{"name": delivery.SELLER, "amount": amount,
             "reference": delivery.CONTRACT, "invoice_id": delivery.NUMBER}]} for project, amount in zip(projects, amounts)]}
        both = [{"expense": 1}, {"expense": 2}]
        self.issue(request, [("发票", invoice, reading, "invoice", both),
                             ("合同", joined_pages(front, continuation), (front_reading, {"quality": "readable", "facts": []}), "contract", both),
                             ("验收", receipt, verdict, "acceptance", both)])
        for number, words in enumerate(zip(clauses, items), 1):
            response = self.read(expense_line=number)
            self.assertEqual(response.status_code, 200, response.json)
            files = {f["doc"]: f for f in response.json["files"]}
            for doc, rule, quote in zip(("d02", "d03"), ("F13", "F14"), words):
                preferred = files[doc]["positions"][0]
                self.assertEqual(preferred["owner"]["number"], number)
                self.assertTrue(preferred["finding"].startswith(rule + "-"), preferred)
                if doc == "d02":
                    self.assertEqual(preferred["page"], number)
                text = self.store.pages(self.case)
                page = next(p for p in text if p["doc"] == doc and p["number"] == preferred["page"])
                self.assertEqual(page["text"].splitlines()[preferred["line"]-1], quote)

    def test_scan_and_uncited_file_keep_page_only_and_no_citation_through_second_review(self):
        raw, _, reading = delivery.material("invoice", "增值税普通发票", scan=True)
        field = {"field": "invoice_code", "value": "123456789012", "quote": "发票代码：123456789012", "region": "top"}
        request = {"payer": delivery.BUYER, "currency": "CNY", "total": "100", "recipients": [
            {"name": delivery.SELLER, "amount": "100", "reference": delivery.CONTRACT,
             "expenses": [{"description": "培训费", "invoice_id": delivery.NUMBER, "amount": "100"}]}]}
        self.issue(request, [("培训发票.jpg", raw, reading, "invoice", [{"expense": 1}]),
                             ("员工附页", batch.original([field], False), {"quality": "readable", "facts": [field]},
                              "other", [{"expense": 1}])])
        before = self.read(expense_line=1).json
        scan, uncited = before["files"]
        self.assertTrue(scan["positions"])
        self.assertTrue(all(p["kind"] == "page" and "line" not in p for p in scan["positions"]))
        self.assertEqual(uncited["positions"], [])
        self.store.review(self.case, 1, "初核员", "请复核培训费凭证。", "escalate")
        pin, = self.store.detail(self.case)["referrals"]
        check = next(f["id"] for f in self.bundle["report"]["findings"] if f["rule"] == "F09")
        self.store.resolve_referral(self.case, 1, pin["report_hash"], pin["signoff_hash"], "复核员",
                                    "请补交培训费逐项票据。", "return", [check])
        second_url = self.url.replace("/reports/1", "/reports/2")
        signed_basis = self.client.get(second_url).json["sha256"]
        after = self.client.get(second_url + "/declared-citations", query_string={"basis": signed_basis, "expense_line": 1})
        self.assertEqual(after.status_code, 200, after.json)
        self.assertEqual((after.json["basis"], after.json["source_rev"], after.json["source_basis"]),
                         (signed_basis, 1, self.bundle["sha256"]))
        self.assertEqual(after.json["files"], before["files"])
