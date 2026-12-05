"""One printed invoice line shared by distinct submitted allocations."""
from copy import deepcopy
from decimal import Decimal
from unittest import TestCase
from unittest.mock import patch

import controls
import payment_expenses
import payment_request
import test_payment_batch as batch
from config import RULE_VERSION
from payment_chat_scope import project
from payment_rows import locations
from test_payment_expenses import INVOICE, PRINTED, paper


def shared_request():
    raw=batch.application()
    line=raw["expense_lines"][0]
    raw["expense_lines"].append({"description":batch.PROJECT,"amount":"800",
                                 "allocations":[{**line["allocations"][1],"amount":"800"}]})
    raw["total"]="5800"
    return raw


class SharedInvoiceTests(TestCase):
    def test_shared_total_uses_the_printed_price_once_and_never_assigns_it_to_one_fee(self):
        for amount,delta,status in [("0.01","0.01","issue"),("0.00","0.00","missing"),("-0.01","-0.01","missing")]:
            first=format(Decimal("3000")+Decimal(amount),".2f")
            items=[{"description":"设备款","amount":v,"invoice_id":INVOICE} for v in (first,"1000")]
            with self.subTest(delta=delta):
                request,report,raw=paper(items=items,total=str(Decimal(first)+1000))
                findings=[f for f in report["findings"] if f["rule"]=="F09"]
                members=["payment/expense/1/1","payment/expense/1/2"]
                for finding in findings:
                    self.assertEqual(finding["status"],status)
                    self.assertEqual(finding["shared_invoice"],{"doc":"d01","page":1,"line":8,"members":members,
                                     "invoice_amount":"4000.00","claimed_total":str(Decimal(first)+1000),"difference":delta})
                    self.assertEqual(len(set(finding["evidence"]) & set(members)),1)
                lines=payment_expenses.hierarchy(report,locations(report))["groups"][0]["lines"]
                self.assertTrue(all("comparison" not in line for line in lines))
                payment_request.verify(report["graph"],request,RULE_VERSION,findings=report["findings"],read_text=lambda d,p:raw)

    def test_two_possible_native_rows_unreadable_or_mismatched_invoice_cannot_establish_a_shared_price(self):
        items=[{"description":"设备款","amount":v,"invoice_id":INVOICE} for v in ("4000","800")]
        for changes in ({"printed":[*PRINTED,"设备款 | 1 台 | 800.00"]},{"printed":["费用明细：设备款"]},
                        {"image":True},{"seller":"其他演练公司"}):
            with self.subTest(changes=changes):
                _,report,_=paper(items=items,total="4800",**changes)
                findings=[f for f in report["findings"] if f["rule"]=="F09"]
                self.assertEqual([f["status"] for f in findings],["missing","missing"])
                self.assertFalse(any("shared_invoice" in f for f in findings))

    def test_scope_signoff_and_replay_bind_the_group_to_its_original_and_submitted_members(self):
        case=batch.PaymentBatchTests()
        case.setUp()
        self.addCleanup(case.doCleanups)
        cid,bundle=case.submit(shared_request(),("3000.00","2000.00"))
        report=bundle["report"]
        graph=report["graph"]
        request=graph["payment_request"]
        findings=report["findings"]
        shared=[f for f in findings if "shared_invoice" in f]
        self.assertEqual(len(shared),2)
        self.assertEqual(bundle["expense_review"]["approval_holds"],[f["id"] for f in shared])
        inventory=project(report,locations(report),"document/d02")["invoices"]
        self.assertEqual(set(inventory),{f["id"] for f in shared})
        for item in inventory.values():
            self.assertNotIn("invoice_amount",item)
            self.assertEqual((item["source"]["ref"],item["shared_invoice"]["difference"]),("expense-item/d02/p1/l6","800.00"))
        case.record_fixture_reviews(cid,bundle)
        response=case.client.post("/api/cases/"+cid+"/signoff",json={"rev":1,"decision":"approve","reviewer":"演练财务","note":"逐项检查。"})
        self.assertEqual(response.status_code,409)
        self.assertIn("整单退回",response.json["error"])
        for key,value in (("claimed_total","2000.00"),("line",7),("members",["payment/expense/1/1"])):
            altered=deepcopy(findings)
            next(f for f in altered if "shared_invoice" in f)["shared_invoice"][key]=value
            with self.assertRaisesRegex(ValueError,"共用票面行"):
                payment_request.verify(graph,request,RULE_VERSION,findings=altered)
        old_version="2026.12.05.07"
        with patch.object(controls,"RULE_VERSION",old_version):
            historical=controls.execute(graph,payment_request.PROFILE)
        self.assertFalse(any("shared_invoice" in f for f in historical))
        self.assertEqual([f["status"] for f in historical if f["rule"]=="F09"],["ok","missing","missing"])
        payment_request.verify(graph,request,old_version,findings=historical)
        with self.assertRaisesRegex(ValueError,"旧版未列出"):
            payment_request.verify(graph,request,old_version,findings=historical,signing=True)

    def test_two_payees_quoting_the_same_sellers_invoice_are_not_proof_of_a_joint_charge(self):
        case=batch.PaymentBatchTests()
        case.setUp()
        self.addCleanup(case.doCleanups)
        raw=shared_request()
        raw["expense_lines"][0]["allocations"][0]["invoice_id"]=batch.NUMBERS[1]
        _,bundle=case.submit(raw,("3000.00","2000.00"))
        money=[f for f in bundle["report"]["findings"] if f["rule"]=="F09"]
        self.assertFalse(any("shared_invoice" in f for f in money))
        self.assertEqual([f["status"] for f in money],["missing","missing","missing"])
