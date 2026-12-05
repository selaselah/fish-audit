"""Submitted correspondence between two editions and independently checked evidence."""
from io import BytesIO
import json
from unittest import TestCase
from uuid import uuid4

import payment_batch
import payment_request
import test_payment_batch as batch
from supplements import compare_return_items
from test_payment_service_period_signoff import repack
from test_shared_invoice import shared_request
from verify import verify


class ReturnAllocationLinksTests(TestCase):
    setUp = batch.PaymentBatchTests.setUp
    submit = batch.PaymentBatchTests.submit

    def returned(self, raw, *, all_items=True, direct=False):
        cid, issued = self.submit(raw, prices=("2800.00","2000.00"))
        findings = [f for f in issued["report"]["findings"] if f["rule"]=="F09" and f["status"]=="issue"]
        selected = findings if all_items else findings[-1:]
        target = {"kind":"expense_items","basis":issued["sha256"],"findings":[f["id"] for f in selected]}
        if direct:
            f, = selected
            target = {"basis":issued["sha256"],"finding":f["id"],
                      "expense":next(e for e in f["evidence"] if e.startswith("payment/expense/"))}
        res = self.client.post("/api/cases/"+cid+"/signoff", json={
            "reviewer":"演练财务","rev":1,"decision":"return","note":"请核对所列收款分配。","return_target":target})
        self.assertEqual(res.status_code,200,res.json)
        return cid,issued

    def test_normalize_uses_real_current_positions_and_one_to_one_correspondence(self):
        raw = shared_request()
        a = {"previous":"payment/expense/2/1","expense":1,"allocation":2}
        b = {"previous":"payment/expense/2/2","expense":2,"allocation":1}
        links = {"parent":"a"*32,"rev":1,"basis":"f"*64,"items":[b,a]}
        clean = payment_request.normalize({**raw,"allocation_links":links})
        self.assertEqual(clean,payment_request.normalize(clean))
        self.assertEqual(clean["allocation_links"]["items"],[a,b])
        for patch in ({"parent":[]},{"parent":"old"},{"rev":True},{"rev":0},{"basis":"A"*64},{"items":[]},
                      {"signoff":"approved"}, *({"items":v} for v in [
                          [a,a],[a,{**b,"previous":a["previous"]}],[a,{**a,"previous":b["previous"]}],
                          [{**a,"expense":True}],[{**b,"allocation":True}],[{**b,"allocation":2}],[{**b,"expense":99}],
                          [{**b,"previous":"payment/request"}],[{**b,"previous":[]}],[{**a,"status":"ok"}]])):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                payment_request.normalize({**raw,"allocation_links":{**links,**patch}})
        legacy = {k:v for k,v in clean.items() if k not in {"expense_lines","payment_type","allocation_links"}}
        self.assertEqual(payment_batch.allocation_addresses(legacy),{(1,1):"payment/expense/1/1",
                         (2,1):"payment/expense/2/1",(3,1):"payment/expense/2/2"})
        with self.assertRaises(ValueError):
            payment_request.normalize({**legacy,"allocation_links":links})

    def test_initial_submission_stale_version_wrong_parent_and_unsigned_item_are_refused_atomically(self):
        raw = shared_request()
        cid,issued = self.returned(raw,all_items=False)
        rows = [{"previous":"payment/expense/2/2","expense":2,"allocation":1}]
        links = {"parent":cid,"rev":1,"basis":issued["sha256"],"items":rows}
        key = uuid4().hex

        def send(value, parent=True):
            data = {"title":"合成更正","submitter_department":"运营","payment_request":json.dumps({**raw,"allocation_links":value})}
            if parent:
                data.update(rev="1",retain=["d01","d02"])
                path = "/api/employee/cases/"+cid+"/supplements"
            else:
                pdf,_ = batch.invoice(batch.PARTIES[0],batch.NUMBERS[0],"2800.00")
                data["files"] = (BytesIO(pdf),"合成原件.pdf")
                path = "/api/employee/payment-requests"
            return self.client.post(path,headers={"Idempotency-Key":key},data=data,content_type="multipart/form-data")

        self.assertEqual(send(links,False).status_code,400)
        for patch in ({"rev":2},{"parent":uuid4().hex},{"basis":"b"*64},{"items":[{**rows[0],"previous":"payment/expense/2/1"}]}):
            res = send({**links,**patch})
            self.assertEqual(res.status_code,400,res.json)
        self.assertEqual(self.store.detail(cid)["supplements"],[])
        self.assertEqual([p.name for p in self.store.files.iterdir()],[cid])
        child = send(links)
        self.assertEqual(child.status_code,202,child.json)
        self.assertEqual(send(links).json,child.json)
        self.assertEqual(send({**links,"items":[{**rows[0],"expense":1}]}).status_code,409)
        self.assertEqual(len(self.store.detail(cid)["supplements"]),1)

    def test_reordered_rows_resolve_by_declaration_and_keep_the_real_rule_outcome(self):
        raw = shared_request()
        cid,issued = self.returned(raw)
        raw["expense_lines"].reverse()
        # The first target becomes the first payee row in the corrected edition.
        raw["expense_lines"][0]["description"] = "设备调试费"
        raw["allocation_links"] = {"parent":cid,"rev":1,"basis":issued["sha256"], "items":[
            {"previous":"payment/expense/2/1","expense":2,"allocation":2},
            {"previous":"payment/expense/2/2","expense":1,"allocation":1}]}
        child, bundle = self.submit(raw,prices=("2800.00","2000.00"),parent=cid)
        items = bundle["report"]["supplement"]["return_items_followup"]["items"]
        by_old = {c["returned"]["expense"]:c for c in items}
        kept,edited = by_old["payment/expense/2/1"],by_old["payment/expense/2/2"]
        self.assertEqual((kept["expense"],kept["status"],kept["sources"][0]["line"]),("payment/expense/1/2","ok",6))
        self.assertEqual(kept["declaration"]["changes"],[])
        self.assertEqual((edited["expense"],edited["state"],edited["status"]),("payment/expense/1/1","matched","missing"))
        self.assertEqual(edited["declaration"]["changes"],[{"field":"description","before":batch.PROJECT,"after":"设备调试费"}])
        self.assertEqual(edited["sources"],[])
        self.assertEqual(edited["returned"]["sources"][0]["line"],6)
        location = {"screen":"case","case_id":child,"rev":1,"quality_tab":"rules","recheck_basis":bundle["sha256"],
                    "recheck_return":edited["returned"]["finding"],"recheck_origin":edited["returned"]["expense"]}
        for expense, status in ((edited["expense"],201),(kept["expense"],404),(edited["returned"]["expense"],404)):
            note = {"id":uuid4().hex,"text":"按新旧分配核对退回项。","context":{**location,"payrow":expense.split('/')[2],"quality_fee":expense}}
            response = self.client.post('/api/walkthrough',json=note)
            self.assertEqual(response.status_code,status,response.json)
        self.assertNotIn("declaration",by_old["payment/expense/1/1"])
        emp = self.client.get("/api/employee/cases/"+child).json
        self.assertEqual(emp["submitted_allocations"],[edited["declaration"],kept["declaration"]])
        self.assertEqual(emp["decisions"],[])
        self.assertEqual(self.client.get("/api/employee/cases/"+child+"/reports/1").status_code,403)
        for fmt in ("html","md"):
            export=self.client.get("/api/cases/"+child+"/reports/1/inspection-report",query_string={"basis":bundle["sha256"],"format":fmt})
            self.assertEqual(export.status_code,200,export.json)
            text=export.get_data(as_text=True)
            for label in ("提单人指定的补件分配","原费用 2 / 分配 1 → 本次费用 1 / 分配 1","设备调试费","F09 本次检查 · 待补证"):
                self.assertIn(label,text)
            self.assertIn("walkline=6",text)
            self.assertIn(cid,text)
        graph = bundle["report"]["graph"]
        with self.assertRaisesRegex(ValueError,"补件分配对应"):
            payment_request.verify(graph,graph["payment_request"],"2026.12.05.08")
        with self.client.get("/api/cases/"+child+"/reports/1/bundle") as res:
            archive = BytesIO(res.data)
        self.assertEqual(verify(archive,True)[:2],(child,1))
        def change(files,report,journal):
            entries = report["supplement"]["return_items_followup"]["items"]
            changed = next(r for r in entries if r["returned"]["expense"]==edited["returned"]["expense"])
            changed["status"]="ok"
        with self.assertRaisesRegex(ValueError,"退回理由或程序对照不符"):
            verify(repack(archive,change),True)

    def test_a_claimed_target_cannot_be_reused_by_automatic_matching(self):
        cid,issued = self.returned(shared_request())
        old = issued["report"]
        questions = self.client.get("/api/employee/cases/"+cid).json["decisions"][-1]["return_items"]
        claimed = {"payment/expense/2/1":{"expense":"payment/expense/1/1","declaration":{}}}
        complete = compare_return_items(old,old,questions,claimed)
        reserved = next(c for c in complete if c["returned"]["expense"]=="payment/expense/1/1")
        self.assertEqual(reserved["state"],"ambiguous")
        self.assertNotIn("finding",reserved)
        self.assertNotIn("expense",reserved)

    def test_single_target_keeps_employee_changes_separate_from_the_check(self):
        raw = shared_request()
        cid,issued = self.returned(raw,all_items=False,direct=True)
        decision = self.client.get("/api/employee/cases/"+cid).json["decisions"][-1]
        self.assertEqual(decision["return_basis"],issued["sha256"])
        old = decision["return_target"]["expense"]
        part = raw["expense_lines"][1]["allocations"][0]
        part["account"] = "9999999991002"
        part["amount"] = raw["expense_lines"][1]["amount"] = "730.00"
        raw["total"] = "5730.00"
        raw["allocation_links"] = {"parent":cid,"rev":1,"basis":issued["sha256"],
                                   "items":[{"previous":old,"expense":2,"allocation":1}]}
        child,bundle = self.submit(raw,prices=("2800.00","2000.00"),parent=cid)
        follow = bundle["report"]["supplement"]["expense_followup"]
        self.assertEqual((follow["state"],follow["status"],follow["current"]["amount"]),("matched","issue","730.00"))
        self.assertEqual(follow["declaration"]["changes"],[{"field":"amount","before":"800.00","after":"730.00"},
                         {"field":"account","before":"1002","after":"1002"}])
        for fmt in ("html","md"):
            export=self.client.get(f"/api/cases/{child}/reports/1/inspection-report",query_string={"basis":bundle["sha256"],"format":fmt})
            self.assertIn("收款账号变更 · 两版尾号均为 1002",export.get_data(as_text=True))

    def test_peer_return_uses_signed_revision_then_finance_can_sign_the_corrected_payment(self):
        raw=batch.application()
        cid,first=self.submit(raw,prices=("2800.00","1700.00"))
        root="/api/cases/"+cid
        ids=[f["id"] for f in first["report"]["findings"] if f["rule"]=="F09" and f["status"]=="issue"]
        transfer=self.client.post(root+"/signoff",json={"rev":1,"decision":"escalate","reviewer":"演练初核","note":"请第二人复核两笔差额。"})
        self.assertEqual(transfer.status_code,200,transfer.json)
        pin=self.store.detail(cid)["referrals"][0]
        sign=self.client.post(root+"/peer-review",json={**{k:pin[k] for k in ("rev","report_hash","signoff_hash")},
            "reviewer":"演练复核","note":"请分别更正甲乙两笔分配。","decision":"return","findings":ids,"return_findings":ids})
        self.assertEqual(sign.status_code,200,sign.json)
        decision=self.client.get("/api/employee/cases/"+cid).json["decisions"][-1]
        second=self.client.get(root+"/reports/2").json
        self.assertEqual(decision["return_basis"],second["sha256"])
        self.assertNotEqual(decision["return_basis"],first["sha256"])
        # Enter the supplement in the recipient form; each fee now has its own line and allocation.
        normalized=payment_request.normalize(raw)
        new={k:v for k,v in normalized.items() if k not in {"expense_lines","payment_type"}}
        new["recipients"].reverse()
        new["allocation_links"]={"parent":cid,"rev":2,"basis":second["sha256"],"items":[
            {"previous":"payment/expense/1/1","expense":2,"allocation":1},{"previous":"payment/expense/2/1","expense":1,"allocation":1}]}
        child,bundle=self.submit(new,prices=("3000.00","2000.00"),parent=cid,parent_rev=2)
        follow=bundle["report"]["supplement"]["peer_return_followup"]
        self.assertEqual(follow["source_rev"],1)
        self.assertEqual([(c["declaration"]["expense_line"],c["expense"],c["status"]) for c in follow["items"]],
                         [(2,"payment/expense/2/1","ok"),(1,"payment/expense/1/1","ok")])
        self.assertEqual(bundle["expense_review"]["approval_holds"],[])
        batch.PaymentBatchTests.record_fixture_reviews(self,child,bundle)
        result=self.client.post("/api/cases/"+child+"/signoff",json={
            "rev":1,"decision":"approve","reviewer":"演练终核","note":"逐项复核新提交的两份发票及新旧分配，签收本单。"})
        self.assertEqual(result.status_code,200,result.json)
        self.assertEqual(self.client.get("/api/employee/cases/"+child).json["decisions"][-1]["decision"],"approve")
        for case,rev,paper in ((cid,2,second),(child,1,bundle)):
            url=f"/api/cases/{case}/reports/{rev}"
            signoff=self.client.get(url).json["payment_signoff"]["sha256"]
            with self.client.get(url+"/bundle") as archive:
                self.assertEqual(verify(BytesIO(archive.data),True,expected_payment_report=(paper["sha256"],signoff))[:2],(case,rev))
