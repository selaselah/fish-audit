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
            for selected in ('previous.2','current.2'):
                response = self.note(child,{**exact,"recheck_source":selected,"target":"此前保存的旧页标签"})
                self.assertEqual(response.status_code,201,response.json)
                recorded = response.json['note']['context']
                self.assertEqual(recorded['recheck_source'], selected)
                self.assertIn('退回时 R1' if selected.startswith('previous.') else '本次 R1', recorded['target'])
                self.assertIn(f"第 {row['returned']['sources'][1]['line']} 行", recorded['target'])
                self.assertNotIn('旧页标签', recorded['target'])
            self.assertEqual(self.note(child,{**exact,"recheck_source":"previous.3"}).status_code,404)
        whole = {**link,"recheck_origin":invoice.EQUIPMENT}
        self.assertEqual(self.note(child,whole).status_code,201)
        self.assertEqual(self.note(child,{**whole,"recheck_return":"F09-1"}).status_code,404)
        path = '/workpaper/' + child
        self.assertEqual(self.client.get(path,query_string=whole).status_code,302)
        for mixed in (link,{**whole,"recheck_finding":self.case.hit["id"]},{**whole,"recheck_origin":"payment/expense/101/1"},
                      {**whole,"quality_fee":invoice.EQUIPMENT},{**whole,"recheck_origin":"equipment"},
                      {**whole,"recheck_source":"current.0"},{**whole,"recheck_source":"previous.01"},
                      {**link,"recheck_source":"current.2"}):
            self.assertEqual(self.client.get(path,query_string=mixed).status_code,400)
            self.assertEqual(self.note(child,mixed).status_code,400)
        self.assertIsNone(payment_supplement_review.return_location(self.case.report,self.case.hit["id"],invoice.EQUIPMENT))

    def test_original_requirements_without_a_current_match_allow_only_the_archived_scope(self):
        old = {"expense":invoice.EQUIPMENT,"finding":"F14-18","rule":"F14","sources":[{"doc":"d02","page":1,"line":7}]}
        prior = {"signoff_hash":"b"*64,"report_hash":"a"*64,"expense_followup":{"target":old,"state":"ambiguous"}}
        report = {"supplement":prior,"findings":[]}
        def includes(fee=None,source=None):
            return payment_supplement_review.return_location(report,old["finding"],old["expense"],fee,source)
        self.assertTrue(includes())
        self.assertFalse(includes(invoice.EQUIPMENT))
        self.assertTrue(includes(source='previous.1'))
        self.assertFalse(includes(source='current.1'))
        prior["expense_followup"].update(state="unchecked",current={"expense":invoice.SERVICE})
        self.assertTrue(includes(invoice.SERVICE))
        self.assertFalse(includes(invoice.EQUIPMENT))
        self.assertFalse(includes(invoice.SERVICE,'current.1'))
        prior['expense_followup'].update(state='matched',finding='F14-12',status='risk',sources=old['sources'])
        self.assertFalse(includes(invoice.SERVICE,'current.1'))
        report['findings'].append({'id':'F14-12','rule':'F14','status':'risk','evidence':[invoice.SERVICE]})
        self.assertTrue(includes(invoice.SERVICE,'current.1'))
        del prior["expense_followup"]
        self.assertFalse(includes())

    def test_source_label_preserves_the_original_evidence_granularity_and_edition(self):
        prior = {'rev':2,'peer_return_followup':{'source_rev':1}}
        old = {'description':'现场服务费','amount':'2000.00'}
        page = {'name':'补交现场照片.jpg','doc':'d03','page':1}
        label = payment_supplement_review.source_label(prior,3,old,page,'previous')
        self.assertIn('退回时 R1',label)
        self.assertTrue(label.endswith('第 1 页'))
        self.assertNotIn('行',label)
        sheet = {**page,'name':'更正清单.xlsx','line':3,'worksheet':{'name':'更正分配','payee':'B9','amount':'D9','project':'C9'}}
        label = payment_supplement_review.source_label(prior,3,old,sheet,'current')
        self.assertIn('本次 R3',label)
        self.assertTrue(label.endswith('更正分配 · B9 / D9 / C9'))
