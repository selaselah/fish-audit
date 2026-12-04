import unittest
from copy import deepcopy
from uuid import uuid4

from config import CaseError
from jobs import Worker
from supplements import compare_target, verify_target
import payment_fee_acceptance as acceptance
import test_payment_delivery_scope as sample
from test_payment_service_period_signoff import repack
from verify import verify

NUMBER="YS-FW-012"
DAY="2026-11-27"
SIGNER="沈妍（已签字）"


def receipt(*rows,number=NUMBER,kind="acceptance",seller=sample.SELLER,extra=(),scan=False):
    lines=["合同编号："+sample.CONTRACT,"验收单编号："+number,*rows,"验收日期："+DAY,"验收人签字："+SIGNER,*extra]
    return sample.material(kind,"服务验收单",seller=seller,lines=lines,scan=scan)


def item(name,result):
    return "验收项目："+name+" | 验收结论："+result


class FeeAcceptanceTests(unittest.TestCase):
    setUp=sample.DeliveryScopeTests.setUp
    issue=sample.DeliveryScopeTests.issue
    export=sample.DeliveryScopeTests.export

    def check(self,*receipts,**options):
        self.issue(sample.contract("交付范围："+sample.SERVICE+"、"+sample.MIGRATION),*receipts,**options)
        return [f for f in self.bundle["report"]["findings"] if f["rule"]=="F14"]

    def test_two_verdicts_signer_and_date_on_one_receipt(self):
        service,migration=self.check(receipt(item(sample.SERVICE,"合格"),item(sample.MIGRATION,"不合格")))
        self.assertEqual([(f["status"],f["fee_acceptance"]["state"]) for f in (service,migration)],[("missing","confirmation"),("issue","failed")])
        originals=self.bundle["acceptance_sources"][migration["id"]]
        body=[s["quote"] for s in originals]
        self.assertIn(item(sample.MIGRATION,"不合格"),body)
        self.assertNotIn(item(sample.SERVICE,"合格"),body)
        self.assertTrue({"验收日期："+DAY,"验收人签字："+SIGNER,"验收单编号："+NUMBER}<=set(body))
        target=next(s for s in originals if s["section"]=="subject")
        point={"ref":target["ref"],"expense":target["expense"]}
        entry={"key":"record-acceptance","reviewer":"合成财务","sha256":self.bundle["sha256"],"finding":migration["id"],
               "action":"review","expected":0,"note":"核对迁移项目实际验收结果。","sources":[point]}
        wrong=self.client.post(self.api+"/review-log",json={**entry,"sources":[{**point,"expense":service["fee_acceptance"]["expense"]}]})
        self.assertEqual(wrong.status_code,404)
        self.assertEqual(self.client.post(self.api+"/review-log",json=entry).status_code,201)
        ctx={"screen":"case","case_id":self.cid,"rev":1,"dialog":"page-dialog","tab":"report","payrow":"1","doc":target["doc"],
             "page":target["page"],"line":target["line"],"expense":point["expense"],"expense_rule":migration["id"],"raw_ref":target["ref"]}
        self.assertEqual(self.client.post("/api/walkthrough",json={"id":uuid4().hex,"text":"演练意见","context":ctx}).status_code,201)
        self.assertEqual(verify(self.export(),True)[:2],(self.cid,1))

    def test_multiple_versions_other_supplier_scan_and_unscoped_receipt(self):
        ordinary=receipt(item(sample.SERVICE,"部分验收"),item(sample.MIGRATION,"不合格"))
        foreign=receipt(item(sample.MIGRATION,"合格"),seller="无关供应商")
        for docs,state in [((ordinary,foreign),"failed"),((foreign,),"absent"),((ordinary,ordinary),"conflict"),
                            ((ordinary,receipt(item(sample.SERVICE,"通过"))),"conflict"),
                            ((receipt("验收结论：合格"),),"unclear"),((receipt(item(sample.MIGRATION,"不合格"),scan=True),),"unclear"),
                            ((receipt(item(sample.MIGRATION,"不合格"),extra=["验收文本：讨论稿"]),),"unclear")]:
            with self.subTest(state=state):
                _,m=self.check(*docs)
                self.assertEqual(m["fee_acceptance"]["state"],state)
        s,m=self.check(ordinary)
        self.assertEqual(s["status"],"risk")
        self.assertEqual(m["status"],"issue")

    def test_scoped_acceptance_uses_verified_signer_and_actual_contract_performance(self):
        def document(kind,title,fields,extra=()):
            facts=[{"field":k,"value":v,"region":"top","quote":label+"："+v} for k,label,v in fields]
            material=sample.material(kind,title,lines=[*(f["quote"] for f in facts),*extra])
            material[2]["facts"].extend(facts)
            return material
        contract=document("contract","软件服务合同",[("subject","采购标的",sample.SERVICE),("signed_on","签订日期","2026-10-20")])
        receipt=document("acceptance","服务验收单",[("contract_id","合同编号",sample.CONTRACT),("subject","采购标的",sample.SERVICE),
                        ("accepted_on","验收日期",DAY),("acceptance_result","验收结论","合格"),("acceptance_scope","验收范围","全部交付终验"),
                        ("acceptance_signer","验收签认",SIGNER)],["验收单编号："+NUMBER])
        self.issue(contract,receipt)
        graph=self.bundle["report"]["graph"]
        signer=next(f for f in graph["facts"] if f["field"]=="acceptance_signer")
        api="/api/cases/"+self.cid
        request=self.client.post(api+"/attest",json={"rev":1,"facts":[signer["id"]],"decision":"confirm","reviewer":"合成财务",
                                                     "note":"核对演练原页的验收签认与姓名。"})
        self.assertEqual(request.status_code,202,request.json)
        worker=Worker(self.store,auditor=lambda g,f:([],{"model":"fixture","output":{"followups":[]}}))
        worker.run(self.store.claim())
        fresh=self.client.get(api+"/reports/2").json
        results=fresh["report"]["findings"]
        h02=next(f for f in results if f["rule"]=="H02")
        service=next(f for f in results if f["rule"]=="F14")
        self.assertEqual(h02["status"],"missing",h02["detail"])
        self.assertIn("仅见排印",h02["detail"])
        self.assertEqual((service["status"],service["fee_acceptance"]["state"]),("missing","confirmation"))
        self.assertTrue(any(s["label"]=="签认栏 · 已核图" for s in fresh["acceptance_sources"][service["id"]]))
        graph=fresh["report"]["graph"]
        checked={**h02,"status":"ok"}
        self.assertEqual(acceptance.issued(graph,[{**checked,"scope":["d01"]}])[0]["status"],"missing")
        positive=acceptance.issued(graph,[checked])
        self.assertEqual(positive[0]["fee_acceptance"]["state"],"accepted")
        with self.assertRaisesRegex(ValueError,"验收结果"):
            acceptance.verify(graph,[checked,*positive],fresh["report"]["policy"]["version"])

    def test_classification_omission_is_resolved_from_complete_native_receipt_only(self):
        for extras,state in [((),"failed"),(("发票号码：12345678",),"unclear"),(("另有业务说明",),"unclear")]:
            _,m=self.check(receipt(item(sample.MIGRATION,"不合格"),kind="other",extra=extras))
            self.assertEqual(m["fee_acceptance"]["state"],state)
        result=self.check(receipt(item(sample.SERVICE,"合格")),duplicate=True)
        self.assertEqual([f["fee_acceptance"]["state"] for f in result],["ambiguous","absent","ambiguous"])

    def test_service_delivery_confirmation_preserves_completed_as_printed(self):
        fields=[{"quote":s} for s in ["服务交付与验收确认单","验收单编号："+NUMBER,"关联合同："+sample.CONTRACT,
                 "采购单位："+sample.BUYER,"服务单位："+sample.SELLER,item(sample.MIGRATION,"已完成"),"验收日期："+DAY,"验收人：沈妍"]]
        pdf=sample.original(fields,False)
        _,migration=self.check((pdf,".pdf",{"quality":"readable","facts":[]}))
        self.assertEqual((migration["status"],migration["fee_acceptance"]["state"]),("missing","delivery"))
        self.assertIn(item(sample.MIGRATION,"已完成"),[s["quote"] for s in self.bundle["acceptance_sources"][migration["id"]]])

    def test_scoped_return_is_pinned_and_reorders_without_using_row_positions(self):
        s,m=self.check(receipt(item(sample.SERVICE,"合格"),item(sample.MIGRATION,"不合格")))
        expenses=lambda f:f["fee_acceptance"]["expense"]
        point={"expense":expenses(m),"finding":m["id"],"basis":self.bundle["sha256"]}
        data={"rev":1,"decision":"return","reviewer":"合成财务","note":"请补充本项复验资料。"}
        sign="/api/cases/"+self.cid+"/signoff"
        for body in [{**data,"return_target":{**point,"expense":expenses(s)}},{**data,"return_target":{**point,"basis":"0"*64}},
                     {**data,"decision":"approve","return_target":point}]:
            self.assertIn(self.client.post(sign,json=body).status_code,(400,409))
        signed=self.client.post(sign,json={**data,"return_target":point})
        self.assertEqual(signed.status_code,200,signed.json)
        target=self.store.detail(self.cid)["decisions"][0]["return_target"]
        self.assertEqual(target["sources"][0]["quote"],item(sample.MIGRATION,"不合格"))
        self.assertEqual(verify(self.export(),True)[:2],(self.cid,1))
        s1=target["sources"][0]
        url=f"/api/cases/{self.cid}/documents/{s1['doc']}/pages/1"
        with self.client.get(url,query_string={"return_rev":1,"return_line":s1["line"]}) as image:
            self.assertEqual(image.status_code,200)
        self.assertEqual(self.client.get(url,query_string={"return_rev":1,"return_line":1}).status_code,404)
        old=self.bundle["report"]
        new=deepcopy(old)
        new["graph"]["payment_request"]["recipients"][0]["expenses"].reverse()
        current=next(f for f in new["findings"] if f["id"]==m["id"])
        current["fee_acceptance"]["expense"]=expenses(s)
        current["evidence"]=[expenses(s) if ref==expenses(m) else ref for ref in current["evidence"]]
        new["findings"]=[current]
        match=compare_target(new,old,target)
        self.assertEqual((match["state"],match["current"]["expense"]),("matched",expenses(s)))
        fresh_fee=new["graph"]["payment_request"]["recipients"][0]["expenses"][0]
        fresh_fee["service_start"]="2026-10-01"
        self.assertEqual(compare_target(new,old,target)["state"],"unmatched")
        del fresh_fee["service_start"]
        no_number=deepcopy(old)
        no_number["graph"]["payment_request"]["recipients"][0]["expenses"][1].pop("invoice_id")
        self.assertEqual(compare_target(no_number,no_number,{**target,"invoice_id":""})["state"],"unmatched")
        new["graph"]["payment_request"]["recipients"][0]["expenses"].append(deepcopy(new["graph"]["payment_request"]["recipients"][0]["expenses"][0]))
        self.assertEqual(compare_target(new,old,target)["state"],"ambiguous")
        new["graph"]["payment_request"]["payer"]="另一付款主体"
        self.assertEqual(compare_target(new,old,target)["state"],"unmatched")
        with self.assertRaises(ValueError):
            verify_target(old,self.bundle["sha256"],{"decision":"return","return_target":{**target,"sources":[]}})
        with self.store.connect(True) as db:
            db.execute("UPDATE expense_return_targets SET signature=? WHERE case_id=?",("0"*64,self.cid))
        with self.assertRaisesRegex(CaseError,"摘要"):
            self.store.detail(self.cid)
        with self.store.connect(True) as db:
            db.execute("DELETE FROM expense_return_targets WHERE case_id=?",(self.cid,))
        with self.assertRaisesRegex(CaseError,"摘要"):
            self.store.detail(self.cid)

    def test_original_coordinates_cannot_be_replaced_even_with_a_reissued_finding(self):
        self.check(receipt(item(sample.SERVICE,"部分验收"),item(sample.MIGRATION,"不合格")))
        def change(files,paper,journal):
            page=paper["graph"][acceptance.KEY]["pages"][0]
            next(r for r in page["lines"] if r["kind"]=="subject")["rects"]=[[.1,.1,.7,.2]]
        with self.assertRaisesRegex(ValueError,"验收|原件"):
            verify(repack(self.export(),change))
