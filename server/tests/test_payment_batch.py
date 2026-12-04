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
from peer_review import verify_review
from supplements import compare_return_items, verify_target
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

    def submit(self, request, prices=("3000.00","1700.00"), parent=None, parent_rev=1):
        files=[]
        for name,number,price in zip(PARTIES,NUMBERS,prices):
            raw,fields=invoice(name,number,price)
            self.outputs[sha(raw)]=fields
            files.append((io.BytesIO(raw),name+"发票.pdf"))
        data={"title":"合成现场服务批量付款","submitter_department":"运营","payment_request":json.dumps(request),"files":files}
        url="/api/employee/payment-requests"
        if parent:
            url="/api/employee/cases/"+parent+"/supplements"
            data.update(rev=str(parent_rev),note="补交本次服务的发票。")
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

    def test_second_review_returns_two_payee_allocations_and_rechecks_them_after_reordering(self):
        cid,bundle=self.submit(application(),prices=("2800.00","1700.00"))
        root="/api/cases/"+cid
        checks=[f["id"] for f in bundle["report"]["findings"] if f["rule"]=="F09" and f["status"]=="issue"]
        self.assertEqual(len(checks),2)
        sign=self.client.post(root+"/signoff",json={"rev":1,"decision":"escalate","reviewer":"初核财务","note":"请核对两笔分配。"})
        self.assertEqual(sign.status_code,200,sign.json)
        pin=self.store.detail(cid)["referrals"][0]
        body={k:pin[k] for k in ("rev","report_hash","signoff_hash")}
        body.update(reviewer="第二位财务",note="请分别补齐甲乙两家现场服务费的票据。",decision="return",findings=checks,return_findings=checks)
        for change in ({"decision":"approve"},{"findings":checks[:1]},{"return_findings":[checks[0],checks[0]]}):
            rejected=self.client.post(root+"/peer-review",json={**body,**change})
            self.assertEqual(rejected.status_code,400,rejected.json)
        self.assertIsNone(self.store.detail(cid)["referrals"][0]["resolved_rev"])
        resolved=self.client.post(root+"/peer-review",json=body)
        self.assertEqual(resolved.status_code,200,resolved.json)
        employee=self.client.get("/api/employee/cases/"+cid).json
        items=employee["decisions"][-1]["return_items"]
        self.assertEqual([(i["expense_line"],i["payee"],i["amount"],i["account_tail"]) for i in items],
                         [(1,PARTIES[0],"3000.00","1001"),(1,PARTIES[1],"2000.00","1002")])
        self.assertEqual([i["sources"][0]["doc"] for i in items],["d01","d02"])
        self.assertTrue(all("account" not in i for i in items))
        self.assertNotIn("return_items_sha256",employee["decisions"][-1])
        with self.store.connect() as db:
            raw,first=self.store.signed_version(db,cid,1)
            signed,second=self.store.signed_version(db,cid,2)
        archived=json.loads(signed)
        altered=deepcopy(archived)
        altered["peer_review"]["return_items"][0]["sources"][0]["quote"]="另一收款人的金额"
        with self.assertRaises(ValueError):
            verify_review(altered,raw,first,second)
        with self.assertRaises(ValueError):
            verify_review(archived,raw,first,{**second,"return_items_sha256":"a"*64})
        updated=application()
        updated["expense_lines"][0]["allocations"].reverse()
        child,issued=self.submit(updated,prices=("3000.00","2000.00"),parent=cid,parent_rev=2)
        receipt=issued["report"]["supplement"]["peer_return_followup"]
        self.assertEqual(receipt["source_rev"],1)
        self.assertEqual([(r["returned"]["payee"],r["expense"],r["status"]) for r in receipt["items"]],
                         [(PARTIES[0],"payment/expense/2/1","ok"),(PARTIES[1],"payment/expense/1/1","ok")])
        self.assertEqual(issued["expense_review"]["approval_holds"],[])
        for ambiguity in (False,True):
            changed=deepcopy(updated)
            parts=changed["expense_lines"][0]["allocations"]
            if ambiguity:
                parts.append(deepcopy(parts[1]))
            else:
                parts[1]["account"]="1234567899001"
            graph={**issued["report"]["graph"],"payment_request":payment_request.normalize(changed)}
            unmatched,=compare_return_items({**issued["report"],"graph":graph},archived,items[:1])
            self.assertEqual(unmatched["state"],"ambiguous" if ambiguity else "unmatched")
            self.assertNotIn("finding",unmatched)
        self.record_fixture_reviews(child,issued)
        approved=self.client.post("/api/cases/"+child+"/signoff",json={"rev":1,"reviewer":"复审财务","decision":"approve","note":"已按各自收款分配复核两份新发票。"})
        self.assertEqual(approved.status_code,200,approved.json)
        for case,rev in [(cid,2),(child,1)]:
            with self.client.get(f"/api/cases/{case}/reports/{rev}/bundle") as archive:
                self.assertEqual(archive.status_code,200)
                self.assertEqual(verify(io.BytesIO(archive.data),True)[:2],(case,rev))

    def test_initial_return_seals_two_allocations_and_rechecks_a_partial_correction(self):
        cid,bundle=self.submit(application(),prices=("2800.00","1700.00"))
        base="/api/cases/"+cid
        report=base+"/reports/1"
        checks=[f["id"] for f in bundle["report"]["findings"] if f["rule"]=="F09" and f["status"]=="issue"]
        self.assertEqual(len(checks),2)
        options=self.client.get(report+"/return-items",query_string={"basis":bundle["sha256"]})
        self.assertEqual(options.status_code,200,options.json)
        preview=[i for i in options.json["items"] if i["finding"] in checks]
        self.assertEqual([i["payee"] for i in preview],list(PARTIES))
        self.assertIn("申报高出票面 200.00 元",preview[0]["requirement"])
        self.assertIn("申报高出票面 300.00 元",preview[1]["requirement"])
        self.assertEqual(self.client.get(report+"/return-items?basis=stale").status_code,409)
        self.assertEqual(self.client.get("/api/employee/cases/"+cid+"/reports/1/return-items?basis="+bundle["sha256"]).status_code,403)
        target={"kind":"expense_items","basis":bundle["sha256"],"findings":checks}
        body={"decision":"return","rev":1,"reviewer":"初核财务","note":"请分别补交甲乙两笔服务费的票面依据。"}
        for change in ({"basis":"0"*64},{"findings":[]},{"findings":["F00"]},{"findings":checks*2},{"amount":"1.00"}):
            res=self.client.post(base+"/signoff",json={**body,"return_target":{**target,**change}})
            self.assertEqual(res.status_code,409,res.json)
        self.assertEqual(self.client.post(base+"/signoff",json={**body,"decision":"approve","return_target":target}).status_code,400)
        self.assertEqual(self.store.detail(cid)["decisions"],[])
        saved=self.client.post(base+"/signoff",json={**body,"return_target":{**target,"findings":list(reversed(checks))}})
        self.assertEqual(saved.status_code,200,saved.json)
        employee=self.client.get("/api/employee/cases/"+cid).json["decisions"][-1]
        self.assertEqual(employee["return_items"],preview)
        self.assertNotIn("return_target",employee)
        self.assertNotIn("review_log_hash",employee)
        decision=self.store.detail(cid)["decisions"][-1]
        self.assertEqual(decision["return_target"]["items"],preview)
        forged=deepcopy(decision)
        forged["return_target"]["items"][0]["sources"][0]["quote"]="另一份票据"
        with self.assertRaises(ValueError):
            verify_target(bundle["report"],bundle["sha256"],forged)
        for n,item in enumerate(preview):
            row=item["sources"][0]
            qs={"return_rev":1,"return_item":item["finding"],"return_line":row["line"]}
            page=f"/api/employee/cases/{cid}/documents/{row['doc']}/pages/{row['page']}"
            with self.client.get(page,query_string=qs) as r:
                self.assertEqual(r.status_code,200)
                self.assertEqual(sha(r.data),row["page_sha256"])
            self.assertEqual(self.client.get(page,query_string={**qs,"return_item":checks[1-n]}).status_code,404)
        updated=application()
        updated["expense_lines"][0]["allocations"].reverse()
        child,issued=self.submit(updated,prices=("3000.00","1700.00"),parent=cid)
        follow=issued["report"]["supplement"]["return_items_followup"]
        self.assertEqual(follow["source_rev"],1)
        self.assertEqual([(i["returned"]["payee"],i["expense"],i["status"]) for i in follow["items"]],
                         [(PARTIES[0],"payment/expense/2/1","ok"),(PARTIES[1],"payment/expense/1/1","issue")])
        self.assertEqual(issued["expense_review"]["approval_holds"],[follow["items"][1]["finding"]])
        for case,issued_report in [(cid,bundle),(child,issued)]:
            endpoint=f"/api/cases/{case}/reports/1"
            proof=None
            if case==cid:
                signature=self.client.get(endpoint).json["payment_signoff"]["sha256"]
                proof=(issued_report["sha256"],signature)
                md=self.client.get(endpoint+"/inspection-report",query_string={"basis":proof[0],"signoff":proof[1],"format":"md"})
                self.assertEqual(md.status_code,200,md.data[:200])
                self.assertIn("发给提单人的补件事项",md.get_data(as_text=True))
            with self.client.get(endpoint+"/bundle") as archive:
                self.assertEqual(archive.status_code,200)
                self.assertEqual(verify(io.BytesIO(archive.data),True,expected_payment_report=proof)[:2],(case,1))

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
