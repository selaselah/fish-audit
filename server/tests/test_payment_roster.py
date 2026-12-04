import io
import os
import shutil
from copy import deepcopy
import unittest
from unittest.mock import patch

import model
import supplements
from test_payment_service_period_signoff import repack

import payment_roster
import test_payment_attachment_citations as citations
import test_payment_batch as batch
from config import RULE_VERSION
from verify import verify

HEADER = "收款人 | 本次金额（人民币元）"
A, B = batch.PARTIES


def roster(*pages, targets=None):
    field = {"field": "other", "value": "QC-17", "quote": "清单编号：QC-17", "region": "top"}
    raw = [batch.original([{"quote": q} for q in lines], False) for lines in pages]
    readings = tuple({"quality": "readable", "facts": [field] if field["quote"] in lines else []} for lines in pages)
    return ("具名分配清单", citations.joined_pages(*raw), readings, "roster", [{"expense": 1}] if targets is None else targets)


class RosterTests(unittest.TestCase):
    setUp = batch.PaymentBatchTests.setUp
    issue = citations.DeclaredCitationsTests.issue
    read = citations.DeclaredCitationsTests.read

    def results(self):
        return [f for f in self.bundle["report"]["findings"] if f["rule"] == "F17"]

    def test_correct_invoices_do_not_hide_the_short_second_roster_row(self):
        invoices = [(name, *batch.invoice(name, number, price), "invoice", [{"expense": 1, "allocation": i}])
                    for i, (name, number, price) in enumerate(zip((A,B), batch.NUMBERS, ("3000.00","2000.00")), 1)]
        material = roster(["清单编号：QC-17", HEADER, A+" | 3000.00"], [HEADER, B+" | 1700.00"])
        self.issue(batch.application(), [*invoices, material])
        first, second = self.results()
        self.assertEqual([first["status"],second["status"]], ["ok","issue"])
        self.assertEqual(self.bundle["expense_review"]["approval_holds"], [second["id"]])
        self.assertEqual([f["status"] for f in self.bundle["report"]["findings"] if f["rule"]=="F09"], ["ok","ok"])
        for i, f in enumerate(self.results(), 1):
            source, head = self.bundle["roster_sources"][f["id"]]
            self.assertEqual((source["page"],source["line"],head["line"],source["quote"].split(" |")[0]), (i,4-i,3-i,(A,B)[i-1]))
            self.assertTrue(source["rects"] and head["rects"])
            ref = self.read(expense_line=1,expense=f"payment/expense/{i}/1").json["files"][-1]["positions"][0]
            self.assertEqual((ref["ref"],ref["finding"],ref["owner"]["payee"]), (source["ref"],f["id"],(A,B)[i-1]))
        page = self.client.get(self.url+"/documents/d03/page-citations",query_string={"basis": self.bundle["sha256"],"page":2}).json
        direct = [g for g in page["groups"] if g["kind"]=="allocation"]
        self.assertEqual([g["payee"] for g in direct],[B])
        self.assertTrue(any(s.get("quote")==B+" | 1700.00" for s in direct[0]["sources"]))
        report = self.bundle["report"]
        with patch.object(model,"structured",return_value=({"followups":[]},{})):
            _,trace=model.audit_graph(report["graph"],report["findings"])
        expected={ref for f in self.results() for ref in f["roster"]["lines"]}
        self.assertEqual(set(trace["input"]["roster_lines"]),expected)
        self.assertEqual(trace["input"]["roster_lines"]["d03/p2/l2"],B+" | 1700.00")
        changed = deepcopy(report["findings"])
        next(f for f in changed if f["id"]==second["id"])["roster"]["lines"]=first["roster"]["lines"]
        with self.assertRaisesRegex(ValueError,"归档原行"):
            payment_roster.verify(report["graph"],changed,RULE_VERSION)
        body={"rev":1,"note":"请核对乙方具名清单金额。","reviewer":"财务初核"}
        target={"basis":self.bundle["sha256"],"kind":"expense_items","findings":[second["id"]]}
        res=self.client.post("/api/cases/"+self.case+"/signoff",json={**body,"decision":"return","return_target":target})
        self.assertEqual(res.status_code,200,res.json)
        employee=self.client.get("/api/employee/cases/"+self.case).json["decisions"][-1]
        item, = employee["return_items"]
        self.assertEqual((item["payee"],item["sources"][0]["line"],item["sources"][0]["page"]), (B,2,2))
        self.assertIn("高出清单 300.00",item["requirement"])
        with self.client.get(self.url+"/bundle") as archive:
            self.assertEqual(archive.status_code,200)
            self.assertEqual(verify(io.BytesIO(archive.data),True)[:2],(self.case,1))

    def test_duplicate_missing_currency_and_unknown_headers_retain_manual_review(self):
        rows=[HEADER,A+" | 3000", A+" | 20","收款人 | 分配金额（元）",B+" | 2000"]
        self.issue(batch.application(),[roster(rows)])
        a,b=self.results()
        self.assertEqual([a["status"],b["status"]],["missing","missing"])
        self.assertIn("2 行同名",a["detail"])
        self.assertEqual(self.bundle["roster_sources"][a["id"]],[])
        self.assertIn("币种",b["detail"])
        self.assertIsNone(b["roster"]["amount"])
        self.assertEqual(len(self.bundle["roster_sources"][b["id"]]),2)
        self.issue(batch.application(),[roster([HEADER,A+" | 3000","姓名 | 其他金额",A+" | 700"])])
        a,b=self.results()
        self.assertIn("待核图",a["detail"])
        self.assertIn("缺少",b["detail"])
        self.assertFalse(a["roster"]["lines"] or b["roster"]["lines"])

    def test_overlapping_expenses_need_an_unambiguous_project_or_one_declared_scope(self):
        req=batch.application()
        cost="布展服务费"
        req["expense_lines"].append({"description":cost,"amount":"900","allocations":[{"name":A,"amount":"900"}]})
        req["total"]="5900"
        self.issue(req,[roster([HEADER,A+" | 3000",B+" | 2000"],targets=[])])
        self.assertEqual([f["status"] for f in self.results()],["missing","ok","missing"])
        self.assertIn("多笔同名分配",self.results()[0]["detail"])
        self.issue(req,[roster(["分配金额（CNY） | 费用项目 | 收款人","3000 | "+batch.PROJECT+" | "+A,
                                 "2000 | "+batch.PROJECT+" | "+B,"900 | "+cost+" | "+A],targets=[])])
        self.assertEqual([f["status"] for f in self.results()],["ok","ok","ok"])
        self.issue(req,[roster([HEADER,A+" | 900"],targets=[{"expense":2,"allocation":1}])])
        only,=self.results()
        self.assertEqual((only["status"],only["detail"].split("·")[0].strip()),("ok","费用 2「布展服务费」"))

    def test_a_scanned_second_list_cannot_be_cleared_by_extracted_text_or_another_peoples_page(self):
        printed=roster([HEADER,A+" | 3000",B+" | 2000"])
        fact={"field":"other","value":B,"quote":B+" | 2000","region":"top"}
        scanned=batch.original([{"quote":HEADER},fact],True)
        self.issue(batch.application(),[printed,("乙方扫描清单.jpg",scanned,{"quality":"readable","facts":[fact]},
                                                  "roster",[{"expense":1,"allocation":2}])])
        a,b=self.results()
        self.assertEqual([a["status"],b["status"]],["ok","missing"])
        self.assertIn("待核图",b["detail"])
        self.assertEqual(self.bundle["roster_sources"][b["id"]],[])
        self.assertNotIn("d02/p1",a["evidence"])
        self.assertIn("d02/p1",b["evidence"])
        request=batch.application()
        request["expense_lines"][0]["allocations"][0]["name"]="张某"
        self.issue(request,[roster([HEADER,"张某 | 3000",B+" | 2000"])])
        self.assertEqual([f["status"] for f in self.results()],["missing","ok"])
        self.assertIn("遮盖或代称",self.results()[0]["detail"])

    def test_roster_only_return_rechecks_the_same_account_after_a_change_in_order(self):
        request=batch.application()
        for item in request["expense_lines"][0]["allocations"]:
            item.pop("invoice_id")
            item.pop("reference")
        self.issue(request,[roster([HEADER,A+" | 3000",B+" | 1700"])])
        before=self.bundle["report"]
        a,b=self.results()
        self.assertEqual([(p["line"],p["quote"].split(" |")[0]) for f in (a,b)
                          for p in self.bundle["roster_sources"][f["id"]] if p["section"]=="roster_row"],[(2,A),(3,B)])
        point={"finding":b["id"],"expense":b["roster"]["expense"],"basis":self.bundle["sha256"]}
        target=supplements.return_target(before,self.bundle["sha256"],point)
        items=supplements.return_target(before,self.bundle["sha256"],{"kind":"expense_items","basis":self.bundle["sha256"],
                                        "findings":[b["id"]]})["items"]
        url=self.url
        direct=self.client.post("/api/cases/"+self.case+"/signoff",json={"rev":1,"decision":"return","reviewer":"财务",
                                 "note":"请更正乙方清单。","return_target":point})
        self.assertEqual(direct.status_code,200,direct.json)
        issue=self.client.get(url).json
        md=self.client.get(url+"/inspection-report",query_string={"format":"md","basis":issue["sha256"],
                           "signoff":issue["payment_signoff"]["sha256"]})
        self.assertEqual(md.status_code,200,md.data[:200])
        self.assertIn("payment-roster",md.get_data(as_text=True))
        request["expense_lines"][0]["allocations"].reverse()
        self.issue(request,[roster([HEADER,A+" | 3000",B+" | 2000"])])
        current=self.bundle["report"]
        for result in (supplements.compare_target(current,before,target),supplements.compare_return_items(current,before,items)[0]):
            self.assertEqual((result["state"],result["status"],result["sources"][0]["quote"]),("matched","ok",B+" | 2000"))
        # The same name and amount at a different bank destination must be reconciled by Finance.
        request["expense_lines"][0]["allocations"][0]["account"]="678900009999"
        self.issue(request,[roster([HEADER,A+" | 3000",B+" | 2000"])])
        different=self.bundle["report"]
        for result in (supplements.compare_target(different,before,target),supplements.compare_return_items(different,before,items)[0]):
            self.assertEqual(result["state"],"unmatched")
            self.assertNotIn("sources",result)

    def test_independent_archive_verification_rejects_moved_roster_coordinates(self):
        self.issue(batch.application(),[roster([HEADER,A+" | 3000",B+" | 2000"])])
        with self.client.get(self.url+"/bundle") as response:
            self.assertEqual(response.status_code,200)
            stream=response.data
        def move(_,report,journal):
            report["graph"][payment_roster.KEY]["pages"][0]["rows"][1]["rects"]=[[.1,.1,.9,.2]]
        with self.assertRaisesRegex(ValueError,"具名清单"):
            verify(repack(io.BytesIO(stream),move),False)

    @unittest.skipUnless(os.getenv("SOFFICE_BIN") or shutil.which("soffice"),"需 LibreOffice 核对 Word 分页")
    def test_plain_word_roster_and_a_commented_copy_have_different_evidence(self):
        from test_mandate_originals import word_source
        records=[("head","",HEADER),("a","",A+" | 3000.00"),("b","",B+" | 1700.00")]
        for marked in (False,True):
            with self.subTest(comment=marked):
                raw=word_source(rows=records,comment=marked,anchor_field="b",note="请确认乙方清单是最终版。")
                self.issue(batch.application(),[("具名清单.docx",raw,{"quality":"readable","facts":[]},"roster",[{"expense":1}])])
                a,b=self.results()
                ledger=self.bundle["report"]["graph"][payment_roster.KEY]
                self.assertEqual(ledger["word"],{"d01":"review" if marked else "clean"})
                if marked:
                    self.assertEqual([a["status"],b["status"]],["missing","missing"])
                    self.assertIn("批注",b["detail"])
                    self.assertEqual(self.bundle["roster_sources"][b["id"]],[])
                else:
                    self.assertEqual([a["status"],b["status"]],["ok","issue"])
                    self.assertEqual(self.bundle["roster_sources"][b["id"]][0]["quote"],B+" | 1700.00")
                with self.client.get(self.url+"/bundle") as archive:
                    self.assertEqual(archive.status_code,200)
                    self.assertEqual(verify(io.BytesIO(archive.data),True)[:2],(self.case,1))
