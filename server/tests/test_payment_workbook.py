"""Payment evidence from real, synthetic XLSX documents submitted through employee intake."""

from io import BytesIO
import json
import unittest
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile

from openpyxl import Workbook
from openpyxl.styles import Font

import model
import test_payment_attachment_citations as citations
import test_payment_batch as batch
from test_payment_mail import email_bytes
from test_payment_service_period_signoff import repack
from verify import verify


def roster_book(amount=1700, *, setup=None):
    book = Workbook()
    book.active.title = "封面"
    book.active["A1"] = "合成批量付款分配清单"
    details = book.create_sheet("现场服务费")
    for col, value in zip("ABCD", ("序号", "收款人", "费用项目", "本次金额（人民币元）")):
        details[col+"4"] = value
    for row, (payee, val) in enumerate(zip(batch.PARTIES, (3000, amount)), 5):
        for col, entry in enumerate((row-4, payee, batch.PROJECT, val), 1):
            details.cell(row, col, entry)
    if setup:
        setup(book, details)
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()


def cached_formula():
    buf = BytesIO()
    with ZipFile(BytesIO(roster_book("=1700+300"))) as original, ZipFile(buf, "w", ZIP_DEFLATED) as new:
        for name in original.namelist():
            raw = original.read(name)
            if name == "xl/worksheets/sheet2.xml":
                assert b"<f>1700+300</f><v></v>" in raw
                raw = raw.replace(b"<f>1700+300</f><v></v>", b"<f>1700+300</f><v>2000</v>")
            new.writestr(name, raw)
    return buf.getvalue()


class PaymentWorkbookTests(unittest.TestCase):
    setUp = batch.PaymentBatchTests.setUp
    issue = citations.DeclaredCitationsTests.issue
    read = citations.DeclaredCitationsTests.read

    def report(self, raw):
        self.issue(batch.application(), [("员工具名清单.xlsx", raw, {"quality": "readable", "facts": []},
                                          "roster", [{"expense": 1}])])
        return [f for f in self.bundle["report"]["findings"] if f["rule"] == "F17"]

    def test_payment_return_and_citations_keep_exact_cells_and_original_bytes(self):
        original = roster_book()
        good, bad = self.report(original)
        self.assertEqual([good["status"], bad["status"], bad["roster"]["difference"]], ["ok", "issue", "300.00"])
        self.assertEqual(self.bundle["expense_review"]["approval_holds"], [bad["id"]])
        refs = self.bundle["roster_sources"][bad["id"]]
        cell = {"name": "现场服务费", "index": 2, "payee": "B6", "amount": "D6", "project": "C6"}
        self.assertEqual(refs[0]["worksheet"], cell)
        self.assertEqual([(s["page"], s["worksheet"]["amount"],len(s["rects"])) for s in refs], [(2,"D6",3),(2,"D4",3)])
        self.assertIn("D6 1700", refs[0]["quote"])
        report = self.bundle["report"]
        with patch.object(model, "structured", return_value=({"followups":[]},{})):
            _, expert = model.audit_graph(report["graph"], report["findings"])
        self.assertEqual(expert["input"]["roster_cells"]["d01/p2/l5"], cell)
        self.assertIn("D6 1700", expert["input"]["roster_lines"]["d01/p2/l5"])
        by_fee = self.read(expense_line=1,expense=bad["roster"]["expense"]).json
        self.assertEqual(by_fee["files"][0]["positions"][0]["worksheet"], cell)
        by_page = self.client.get(self.url+"/documents/d01/page-citations", query_string={"page":2,"basis":self.bundle["sha256"]})
        self.assertTrue(any(p.get("worksheet")==cell and any(u["finding"]==bad["id"] for u in p["uses"])
                            for g in by_page.json["groups"] for p in g["sources"]))
        sign = {"rev":1,"reviewer":"演练财务","note":"补交乙方的具名金额清单。"}
        url = "/api/cases/"+self.case+"/signoff"
        self.assertNotEqual(self.client.post(url,json={**sign,"decision":"approve"}).status_code,200)
        target = {"kind":"expense_items","basis":self.bundle["sha256"],"findings":[bad["id"]]}
        returned = self.client.post(url,json={**sign,"decision":"return","return_target":target})
        self.assertEqual(returned.status_code,200,returned.json)
        item, = self.client.get("/api/employee/cases/"+self.case).json["decisions"][-1]["return_items"]
        self.assertEqual((item["payee"], item["sources"][0]["worksheet"]), (batch.PARTIES[1],cell))
        with self.client.get(self.url+"/bundle") as response:
            self.assertEqual(response.status_code,200)
            self.assertEqual(verify(BytesIO(response.data),True,render_addenda=True)[:2], (self.case,1))
            with ZipFile(BytesIO(response.data)) as archive:
                self.assertEqual(archive.read("originals/d01.xlsx"), original)

    def test_rerender_rejects_forged_native_cell_address_even_after_manifest_is_updated(self):
        self.report(roster_book())
        with self.client.get(self.url+"/bundle") as response:
            self.assertEqual(response.status_code,200)
            def move(_, report, journal):
                report["graph"]["payment_roster"]["pages"][1]["rows"][1]["location"]["amount"] = "D5"
            with self.assertRaisesRegex(ValueError,"具名清单"):
                verify(repack(BytesIO(response.data),move),False)

    def test_finance_can_sign_a_reconciled_native_roster(self):
        invoices = [(name,*batch.invoice(name,number,price),"invoice",[{"expense":1,"allocation":i}])
                    for i,(name,number,price) in enumerate(zip(batch.PARTIES,batch.NUMBERS,("3000","2000")),1)]
        self.issue(batch.application(), [*invoices, ("更正具名清单.xlsx", roster_book(2000), {"quality":"readable","facts":[]},
                                                       "roster",[{"expense":1}])])
        self.assertEqual(self.bundle["expense_review"]["approval_holds"], [])
        batch.PaymentBatchTests.record_fixture_reviews(self,self.case,self.bundle)
        res = self.client.post("/api/cases/"+self.case+"/signoff",json={"rev":1,"reviewer":"演练财务","decision":"approve",
                                                                      "note":"经逐项复核，更正清单与两笔分配相符。"})
        self.assertEqual(res.status_code,200,res.json)

    def test_cached_formula_textual_price_fraction_and_qualified_row_need_manual_reading(self):
        for raw, message in [(cached_formula(), "公式"), (roster_book("2000.00"), "类型"),
                             (roster_book(1999.999), "精度"), (roster_book(2000,setup=lambda b,s:setattr(s["D6"],"number_format","0%")),"格式"),
                             (roster_book(2000,setup=lambda b,s:s.cell(6,5,"已作废")), "表头外")]:
            with self.subTest(message=message):
                good, held = self.report(raw)
                self.assertEqual((good["status"], held["status"], held["roster"]["amount"]), ("ok","missing",None))
                self.assertIn(message,held["detail"])
                src, _ = self.bundle["roster_sources"][held["id"]]
                self.assertEqual(src["worksheet"]["amount"], "D6")
                if message == "公式":
                    self.assertIn("=1700+300（缓存 2000）", src["quote"])

    def test_hidden_content_and_duplicate_records_cannot_clear_payment(self):
        for setup, reason in [(lambda b,s:setattr(s,"sheet_state","hidden"), "隐藏工作表"),
                              (lambda b,s:setattr(s.row_dimensions[6],"hidden",True), "隐藏行列"),
                              (lambda b,s:setattr(s.column_dimensions["D"],"hidden",True), "隐藏行列"),
                              (lambda b,s:setattr(s["D6"],"font",Font(strike=True)), "删除线"),
                              (lambda b,s:b.copy_worksheet(s),"同名")]:
            with self.subTest(reason=reason):
                results = self.report(roster_book(2000,setup=setup))
                self.assertEqual([f["status"] for f in results], ["missing","missing"])
                self.assertTrue(all(reason in f["detail"] for f in results))

    def test_long_sheet_cites_header_on_previous_page(self):
        def extend(book, sheet):
            sheet.move_range("A6:D6",rows=16)
            for r in range(6,22):
                for c,v in enumerate((r-4, f"合成收款人{r}", batch.PROJECT, 20), 1):
                    sheet.cell(r,c,v)
        _, bad = self.report(roster_book(setup=extend))
        row, head = self.bundle["roster_sources"][bad["id"]]
        self.assertEqual((bad["status"], row["page"], row["worksheet"]["amount"], head["page"], head["worksheet"]["amount"]),
                         ("issue",3,"D22",2,"D4"))
        with self.client.get(self.url+"/bundle") as response:
            self.assertEqual(response.status_code,200)
            self.assertEqual(verify(BytesIO(response.data),True)[:2], (self.case,1))

    def test_emailed_workbook_keeps_mime_part_and_does_not_change_other_upload_profiles(self):
        raw = roster_book()
        request = batch.application()
        sha = batch.sha(raw)
        self.outputs[sha] = {"quality":"readable","facts":[]}
        request["attachment_uses"] = [{"doc":"d01","sha256":sha,"kind":"roster","targets":[{"expense":1}]}]
        mail = email_bytes([("清单.xlsx",raw)])
        plain = self.client.post("/api/cases",data={"title":"旧版资料审核","files":(BytesIO(raw),"清单.xlsx")})
        self.assertEqual(plain.status_code,415,plain.json)
        response = self.client.post("/api/employee/payment-requests",data={"title":"合成付款资料","submitter_department":"运营",
                                    "payment_request":json.dumps(request),"files":(BytesIO(mail),"送审.eml")})
        self.assertEqual(response.status_code,202,response.json)
        self.worker.run(self.store.claim())
        url = "/api/cases/"+response.json["id"]+"/reports/1"
        report = self.client.get(url).json["report"]
        doc, = report["graph"]["documents"]
        self.assertEqual((doc["sha256"],doc["mail_source"]["sha256"],doc["mail_source"]["part"]),(sha,batch.sha(mail),"2"))
        self.assertEqual([f["status"] for f in report["findings"] if f["rule"]=="F17"],["ok","issue"])
        with self.client.get(url+"/bundle") as exported:
            self.assertEqual(exported.status_code,200)
            self.assertEqual(verify(BytesIO(exported.data),True)[:2],(response.json["id"],1))
