import unittest
from urllib.parse import urlencode
from uuid import uuid4

import test_payment_invoice_returns as invoice
import payment_supplement_review


class PaymentSupplementReviewTests(unittest.TestCase):
    def setUp(self):
        self.case = invoice.PaymentInvoiceReturnTests()
        self.case.setUp()
        self.addCleanup(self.case.doCleanups)
        self.client = self.case.client

    def note(self, child, link):
        context = {"screen":"case","case_id":child,**link}
        return self.client.post("/api/walkthrough", json={"id":uuid4().hex,"text":"核对这笔分配的剩余检查。","context":context})

    def test_retained_invoice_feedback_only_targets_the_unreviewed_sibling_usage(self):
        child, bundle, change, _ = self.case.supplement(False)
        self.assertEqual(change["status"], "risk")
        finding = next(f for f in bundle["report"]["findings"] if f["id"] == change["finding"])
        self.assertTrue({invoice.EQUIPMENT,invoice.SERVICE}.issubset(finding["evidence"]))
        link = {"rev":1,"quality_tab":"rules","recheck_basis":bundle["sha256"],"recheck_finding":finding["id"]}
        scoped = {**link,"payrow":"2","quality_fee":invoice.SERVICE}
        saved = self.note(child, scoped)
        self.assertEqual(saved.status_code, 201, saved.json)
        self.assertEqual(saved.json["note"]["context"]["quality_fee"], invoice.SERVICE)
        self.assertEqual(self.note(child, link).status_code, 201)
        self.assertEqual(self.note(child, {**scoped,"quality_fee":invoice.EQUIPMENT}).status_code, 404)
        self.assertEqual(self.note(child, {**scoped,"recheck_basis":"0"*64}).status_code, 409)
        path = "/workpaper/" + child
        self.assertIn("recheck_finding=", self.client.get(path, query_string=scoped).location)
        for bad in ({**scoped,"quality_fee":"payment/expense/1/1"}, {**scoped,"quality_tab":"guidance"},
                    {**link,"recheck_basis":"short"}, {**link,"finding":finding["id"]}, {**link,"payrow":"2"}):
            self.assertEqual(self.client.get(path, query_string=bad).status_code, 400)
        self.assertEqual(self.client.get(path+"?"+urlencode(link)+"&rev=1").status_code, 400)

    def test_replaced_invoice_cannot_be_presented_as_a_remaining_anomaly(self):
        child, bundle, change, _ = self.case.supplement(True)
        self.assertEqual(change["status"], "ok")
        link = {"rev":1,"quality_tab":"rules","recheck_basis":bundle["sha256"],"recheck_finding":change["finding"]}
        self.assertEqual(self.note(child,link).status_code, 404)
        plain = {**link,"recheck_basis":self.case.bundle["sha256"],"recheck_finding":self.case.hit["id"]}
        self.assertEqual(self.note(self.case.case, plain).status_code, 404)

    def test_original_requirement_uses_the_signed_finding_and_allocation_together(self):
        child, bundle, _, _ = self.case.supplement(False, both_usages=True)
        rows = bundle["report"]["supplement"]["return_items_followup"]["items"]
        self.assertEqual({r["returned"]["finding"] for r in rows}, {self.case.hit["id"]})
        link = {"rev":1,"quality_tab":"rules","recheck_basis":bundle["sha256"],"recheck_return":self.case.hit["id"]}
        for row in rows:
            origin = row["returned"]["expense"]
            exact = {**link,"recheck_origin":origin,"payrow":"2","quality_fee":row["expense"]}
            saved = self.note(child,exact)
            self.assertEqual(saved.status_code,201,saved.json)
            self.assertEqual(saved.json["note"]["context"]["recheck_origin"],origin)
            other = invoice.SERVICE if origin == invoice.EQUIPMENT else invoice.EQUIPMENT
            self.assertEqual(self.note(child,{**exact,"quality_fee":other}).status_code,404)
            self.assertEqual(self.note(child,{**exact,"recheck_basis":"a"*64}).status_code,409)
        whole = {**link,"recheck_origin":invoice.EQUIPMENT}
        self.assertEqual(self.note(child,whole).status_code,201)
        self.assertEqual(self.note(child,{**whole,"recheck_return":"F09-1"}).status_code,404)
        path = '/workpaper/' + child
        self.assertEqual(self.client.get(path,query_string=whole).status_code,302)
        for mixed in (link,{**whole,"recheck_finding":self.case.hit["id"]},{**whole,"recheck_origin":"payment/expense/101/1"},
                      {**whole,"quality_fee":invoice.EQUIPMENT},{**whole,"recheck_origin":"equipment"}):
            self.assertEqual(self.client.get(path,query_string=mixed).status_code,400)
            self.assertEqual(self.note(child,mixed).status_code,400)
        self.assertFalse(payment_supplement_review.includes_return(self.case.report,self.case.hit["id"],invoice.EQUIPMENT))

    def test_original_requirements_without_a_current_match_allow_only_the_archived_scope(self):
        old = {"expense":invoice.EQUIPMENT,"finding":"F14-18"}
        prior = {"signoff_hash":"b"*64,"report_hash":"a"*64,"expense_followup":{"target":old,"state":"ambiguous"}}
        report = {"supplement":prior}
        includes = lambda fee=None: payment_supplement_review.includes_return(report,old["finding"],old["expense"],fee)
        self.assertTrue(includes())
        self.assertFalse(includes(invoice.EQUIPMENT))
        prior["expense_followup"].update(state="unchecked",current={"expense":invoice.SERVICE})
        self.assertTrue(includes(invoice.SERVICE))
        self.assertFalse(includes(invoice.EQUIPMENT))
        del prior["expense_followup"]
        self.assertFalse(includes())
