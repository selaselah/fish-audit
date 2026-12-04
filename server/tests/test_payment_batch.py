"""One expense payable to several parties, including a signed request for one allocation."""
import io
import json
import os
import unittest
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import payment_request
import payment_batch
from config import RULE_VERSION
from jobs import Worker
from main import create_app
from storage import Store
from test_payment_service_period_signoff import original, sha
from verify import verify

PAYER = "演练采购公司"
PARTIES = ("演练甲服务公司", "演练乙服务公司")
NUMBERS = ("00000000000000023911", "00000000000000023912")
PROJECT = "现场服务费"


def application():
    return {"currency":"CNY", "payer":PAYER, "total":"5000", "expense_lines":[
        {"description":PROJECT,"amount":"5000","allocations":[
            {"name":name,"amount":amount,"account":account,"reference":ref,"invoice_id":number}
            for name,amount,account,ref,number in zip(PARTIES, ("3000","2000"), ("1234567891001","1234567891002"), ("HT-A","HT-B"), NUMBERS)]}]}


def invoice(name, number, price):
    values = [("invoice","增值税普通发票","增值税普通发票"), ("buyer",PAYER,"购方："+PAYER),
              ("seller",name,"销方："+name), ("invoice_id",number,"发票号码："+number)]
    facts = [{"field":field,"value":value,"quote":quote,"region":"top"} for field,value,quote in values]
    rows = ["项目名称 | 数量 | 含税金额（人民币元）", PROJECT+" | 1 项 | "+price]
    raw = original(facts+[{"quote":row} for row in rows],False)
    return raw, {"quality":"readable","facts":facts}


class PaymentBatchTests(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env=patch.dict(os.environ,{"OPENAI_API_KEY":"offline-batch-fixture","AUDIT_ACCESS_MODE":"local"})
        env.start()
        self.addCleanup(env.stop)
        self.store=Store(Path(tmp.name))
        self.outputs={}
        def extract(path):
            source, = path.parent.glob("original.*")
            data=self.outputs[sha(source.read_bytes())]
            if isinstance(data, tuple):
                data = data[int(path.stem) - 1]
            checks=[{"index":str(i),"support":"clear"} for i in range(1,len(data["facts"])+1)]
            return data,{"model":"fixture","output":data,"check":{"model":"fixture","output":{"checks":checks}}}
        self.worker=Worker(self.store,extract,lambda g,f:([],{"model":"fixture","output":{"followups":[]}}))
        self.client=create_app(self.store,self.worker).test_client()

    def submit(self, request, prices=("3000.00","1700.00"), parent=None):
        files=[]
        for name,number,price in zip(PARTIES,NUMBERS,prices):
            raw,fields=invoice(name,number,price)
            self.outputs[sha(raw)]=fields
            files.append((io.BytesIO(raw),name+"发票.pdf"))
        data={"title":"合成现场服务批量付款","submitter_department":"运营","payment_request":json.dumps(request),"files":files}
        url="/api/employee/payment-requests"
        if parent:
            url="/api/employee/cases/"+parent+"/supplements"
            data.update(rev="1",note="补交乙方本次服务的发票。")
        response=self.client.post(url,data=data)
        self.assertEqual(response.status_code,202,response.json)
        cid=response.json["id"]
        self.worker.run(self.store.claim())
        bundle=self.client.get("/api/cases/"+cid+"/reports/1")
        self.assertEqual(bundle.status_code,200,bundle.json)
        return cid,bundle.json

    def record_fixture_reviews(self, cid, bundle):
        endpoint="/api/cases/"+cid+"/reports/1/review-log"
        for finding in bundle["report"]["findings"]:
            if finding["status"]=="ok":
                continue
            response=self.client.post(endpoint,json={"sha256":bundle["sha256"],"key":uuid4().hex,"finding":finding["id"],
                "action":"review","expected":0,"reviewer":"演练财务","note":"合成流程测试，记录本项人工复核。"})
            self.assertEqual(response.status_code,201,response.json)

    def test_type_depends_on_payee_and_original_lines_remain_distinct(self):
        raw=application()
        other=deepcopy(raw["expense_lines"][0])
        raw["expense_lines"].append(other)
        other["allocations"][1].update(name=PARTIES[0],reference="另一合同")
        request=payment_request.normalize(raw)
        self.assertEqual(request["payment_type"],"batch")
        self.assertEqual(request,payment_request.normalize(request))
        self.assertEqual(len(request["expense_lines"]),2)
        self.assertEqual(len(request["recipients"]),3)
        raw["expense_lines"][0]["allocations"][1]["name"]=PARTIES[0]
        self.assertEqual(payment_request.normalize(raw)["payment_type"],"general")
        with self.assertRaisesRegex(ValueError,"付款单类型"):
            payment_request.normalize({**raw,"payment_type":"batch"})
        edited=deepcopy(request)
        edited["recipients"][0]["amount"]="99.99"
        with self.assertRaisesRegex(ValueError,"收款汇总"):
            payment_request.normalize(edited)

    def test_opposite_line_differences_do_not_cancel_and_cannot_be_removed_from_report(self):
        raw=application()
        first=raw["expense_lines"][0]
        first["amount"]="4999.99"
        raw["expense_lines"].append({"description":PROJECT,"amount":"1.01","allocations":[{"name":PARTIES[0],"amount":"1.00"}]})
        raw["total"]="5001.00"
        _,bundle=self.submit(raw)
        report=bundle["report"]
        results=[f for f in report["findings"] if f["rule"]=="F16"]
        self.assertEqual([f["status"] for f in results],["issue","issue"])
        self.assertEqual(len(bundle["expense_review"]["expense_lines"]),2)
        request=report["graph"]["payment_request"]
        self.assertTrue(payment_request.balanced(request))
        with self.assertRaisesRegex(ValueError,"收款分配合计"):
            payment_request.verify(report["graph"],request,RULE_VERSION,signing=True,findings=report["findings"])
        with self.assertRaisesRegex(ValueError,"收款分配检查"):
            payment_request.verify(report["graph"],request,RULE_VERSION,findings=[f for f in report["findings"] if f!=results[0]])

    def test_finance_returns_only_the_problem_allocation_on_the_whole_payment(self):
        cid,bundle=self.submit(application())
        root="/api/cases/"+cid
        report=bundle["report"]
        workpaper="/workpaper/"+cid
        for query in ("rev=1&expense_line=1","rev=1&expense_line=1&quality_tab=rules","run=1&expense_line=1"):
            self.assertEqual(self.client.get(workpaper+"?"+query).status_code,302,query)
        for query in ("rev=1&expense_line=101","rev=1&expense_line=1&expense_line=2","rev=1&expense_line=1&payrow=1",
                      "expense_line=1","run=1&payrow=1&expense_line=1"):
            self.assertEqual(self.client.get(workpaper+"?"+query).status_code,400,query)
        for fmt in ("html","md"):
            response=self.client.get(root+"/reports/1/inspection-report",query_string={"basis":bundle["sha256"],"format":fmt})
            self.assertEqual(response.status_code,200)
            for literal in ("费用与收款分配","expense_line=1","批量付款",*PARTIES):
                self.assertIn(literal,response.get_data(as_text=True))
        line,=bundle["expense_review"]["expense_lines"]
        first,second=line["allocations"]
        self.assertEqual([(a["name"],a["amount"]) for a in line["allocations"]],list(zip(PARTIES,("3000.00","2000.00"))))
        rules=[f for f in report["findings"] if f["rule"]=="F09"]
        self.assertEqual([f["status"] for f in rules],["ok","issue"])
        issue=rules[1]
        self.assertIn("费用 1「现场服务费」",issue["detail"])
        self.assertIn(PARTIES[1],issue["detail"])
        self.assertNotIn(issue["id"],first["attention"])
        self.assertIn(issue["id"],second["attention"])
        self.assertIn(issue["id"],bundle["expense_review"]["approval_holds"])
        self.assertEqual(line["result"]["verdict"],"reject")
        self.record_fixture_reviews(cid,bundle)
        approval={"rev":1,"decision":"approve","reviewer":"演练财务","note":"合成流程测试，签收整笔付款。"}
        blocked=self.client.post(root+"/signoff",json=approval)
        self.assertEqual(blocked.status_code,409,blocked.json)
        self.assertIn("整单退回",blocked.json["error"])
        with self.assertRaisesRegex(ValueError,"整单退回"):
            payment_request.verify(report["graph"],report["graph"]["payment_request"],RULE_VERSION,signing=True,findings=report["findings"])
        point={"basis":bundle["sha256"],"finding":issue["id"],"expense":second["key"]}
        body={"rev":1,"decision":"return","reviewer":"演练财务","note":"请核实乙方的 300 元差额。"}
        wrong=self.client.post(root+"/signoff",json={**body,"return_target":{**point,"expense":first["key"]}})
        self.assertNotEqual(wrong.status_code,200)
        signed=self.client.post(root+"/signoff",json={**body,"return_target":point})
        self.assertEqual(signed.status_code,200,signed.json)
        target=self.store.detail(cid)["decisions"][0]["return_target"]
        self.assertEqual((target["payee"],target["amount"],target["expense_line"]),(PARTIES[1],"2000.00",1))
        self.assertEqual([(s["doc"],s["quote"]) for s in target["sources"]],[("d02",PROJECT+" | 1 项 | 1700.00")])
        with self.client.get(root+"/reports/1/bundle") as receipt:
            self.assertEqual(verify(io.BytesIO(receipt.data),True)[:2],(cid,1))
        child_id,child=self.submit(application(),("3000.00","2000.00"),cid)
        follow=child["report"]["supplement"]["expense_followup"]
        self.assertEqual((follow["state"],follow["status"],follow["current"]["payee"]),("matched","ok",PARTIES[1]))
        self.assertEqual(follow["sources"][0]["quote"],PROJECT+" | 1 项 | 2000.00")
        self.assertEqual(child["expense_review"]["approval_holds"],[])
        self.record_fixture_reviews(child_id,child)
        signed=self.client.post("/api/cases/"+child_id+"/signoff",json=approval)
        self.assertEqual(signed.status_code,200,signed.json)
        self.assertEqual(self.store.detail(child_id)["decisions"][0]["decision"],"approve")
        with self.client.get("/api/cases/"+child_id+"/reports/1/bundle") as receipt:
            self.assertEqual(verify(io.BytesIO(receipt.data),True)[:2],(child_id,1))
        self.assertEqual(self.store.detail(cid)["decisions"][0]["return_target"],target)

    def test_missing_invoice_can_be_added_to_the_same_contract_and_account(self):
        raw=application()
        del raw["expense_lines"][0]["allocations"][1]["invoice_id"]
        cid,original=self.submit(raw)
        rule=next(f for f in original["report"]["findings"] if f["rule"]=="F08" and f["status"]=="missing")
        point={"basis":original["sha256"],"finding":rule["id"],"expense":"payment/expense/2/1"}
        response=self.client.post("/api/cases/"+cid+"/signoff",json={
            "rev":1,"decision":"return","reviewer":"演练财务","note":"请补乙方票号和对应原件。","return_target":point})
        self.assertEqual(response.status_code,200,response.json)
        _,child=self.submit(application(),("3000.00","2000.00"),cid)
        follow=child["report"]["supplement"]["expense_followup"]
        self.assertEqual((follow["state"],follow["status"],follow["current"]["invoice_id"]),("matched","ok",NUMBERS[1]))

    def test_batch_hold_applies_to_current_recipient_format_and_preserves_historical_editions(self):
        request=payment_request.normalize(application())
        request=payment_request.normalize({k:v for k,v in request.items() if k not in {"expense_lines","payment_type"}})
        _,bundle=self.submit(request)
        issue=next(f for f in bundle["report"]["findings"] if f["rule"]=="F09" and f["status"]=="issue")
        self.assertIn(issue["id"],bundle["expense_review"]["approval_holds"])
        self.assertTrue(bundle["expense_review"]["allocation_returns"])
        self.assertEqual(payment_batch.approval_holds(request,[issue],"2026.12.04.10"),[])

    def test_signed_general_payment_distinguishes_an_issued_finding_from_the_finance_decision(self):
        raw=application()
        line=raw["expense_lines"][0]
        line["allocations"]=line["allocations"][1:]
        raw["total"]=line["amount"]=line["allocations"][0]["amount"]
        cid,bundle=self.submit(raw)
        issue=next(f for f in bundle["report"]["findings"] if f["rule"]=="F09" and f["status"]=="issue")
        self.assertEqual(bundle["expense_review"]["payment_type"],"general")
        self.record_fixture_reviews(cid,bundle)
        root="/api/cases/"+cid
        signed=self.client.post(root+"/signoff",json={"rev":1,"decision":"approve","reviewer":"演练财务","note":"完成合成单据的逐项核对。"})
        self.assertEqual(signed.status_code,200,signed.json)
        receipt=self.client.get(root+"/reports/1").json["payment_signoff"]
        html=self.client.get(root+"/reports/1/inspection-report",query_string={"basis":bundle["sha256"],"signoff":receipt["sha256"],"check":issue["id"]})
        self.assertEqual(html.status_code,200)
        for value in ('data-final-decision="approve"','通过付款','完成合成单据的逐项核对。','出具时的系统建议','系统检查 · 问题','财务复核 · 完成复核'):
            self.assertIn(value,html.get_data(as_text=True))
