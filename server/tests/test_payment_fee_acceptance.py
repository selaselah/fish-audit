import unittest
from copy import deepcopy
from unittest.mock import patch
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
HEADER="验收项目 | 验收结论 | 整改事项"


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

    def test_table_result_remark_heading_and_return_are_bound_to_one_fee(self):
        a=sample.SERVICE+" | 合格 | 无"; b=sample.MIGRATION+" | 待复验 | 现场联调未完成"
        service,migration=self.check(receipt(HEADER,a,b))
        self.assertEqual([(f["status"],f["fee_acceptance"]["state"]) for f in (service,migration)],
                         [("missing","confirmation"),("missing","pending")])
        for f,own,other in ((service,a,b),(migration,b,a)):
            records=self.bundle["acceptance_sources"][f["id"]]
            row,heading=records[:2]
            self.assertEqual((row["quote"],row["table"]["header"],heading["quote"]),(own,heading["line"],HEADER))
            self.assertNotIn(other,[s["quote"] for s in records])
        expense=migration["fee_acceptance"]["expense"]
        point={"basis":self.bundle["sha256"],"expense":expense,"finding":migration["id"]}
        evidence=self.bundle["acceptance_sources"][migration["id"]][:2]
        log=self.client.post(self.api+"/review-log",json={"key":"table-install-check","reviewer":"演练财务","sha256":point["basis"],
            "finding":migration["id"],"action":"review","expected":0,"note":"核对了安装行和整改事项表头。",
            "sources":[{"expense":expense,"ref":s["ref"]} for s in evidence]})
        self.assertEqual(log.status_code,201,log.json)
        resp=self.client.post("/api/cases/"+self.cid+"/signoff",json={"rev":1,"decision":"return","reviewer":"演练财务",
            "note":"请补充迁移联调的复验记录。","return_target":point})
        self.assertEqual(resp.status_code,200,resp.json)
        target=self.store.detail(self.cid)["decisions"][0]["return_target"]
        self.assertEqual([r["quote"] for r in target["sources"]],[b,HEADER])
        self.assertEqual([r["section"] for r in target["sources"]],["subject","table_header"])
        seal=self.client.get(self.api).json["payment_signoff"]["sha256"]
        for fmt in ("html","md"):
            output=self.client.get(self.api+"/inspection-report",query_string={"basis":point["basis"],"signoff":seal,"check":migration["id"],"format":fmt})
            self.assertEqual(output.status_code,200)
            self.assertEqual(output.headers["X-Signoff-SHA256"],seal)
            self.assertIn("现场联调未完成",output.get_data(as_text=True))
        self.assertEqual(verify(self.export(),True)[:2],(self.cid,1))
        def change(files,paper,journal):
            rows=paper["graph"][acceptance.KEY]["pages"][0]["lines"]
            next(r for r in rows if r["quote"]==b)["table"]["result"]="合格"
        with self.assertRaises(ValueError):
            verify(repack(self.export(),change))

    def test_column_order_and_reservations_keep_document_and_row_scope(self):
        heading="整改事项 | 验收项目 | 复验结论"
        rows=(heading,"无 | "+sample.SERVICE+" | 合格","补签联调记录 | "+sample.MIGRATION+" | 合格")
        for extra,states in [((),["confirmation","partial"]),(("验收备注：全部项目待整改",),["partial","partial"])]:
            with self.subTest(extra=extra):
                fs=self.check(receipt(*rows,*extra))
                self.assertEqual([f["fee_acceptance"]["state"] for f in fs],states)
        fs=self.check(receipt(heading,"无 | "+sample.SERVICE+" | 合格","无 | "+sample.MIGRATION+" | 合格","验收意见：等待第三方检测报告"))
        self.assertEqual([f["fee_acceptance"]["state"] for f in fs],["opinion","opinion"])

    def test_uncertain_rows_and_whole_table_qualifications_require_review(self):
        valid=sample.SERVICE+" | 合格 | 无"
        for tail in (sample.MIGRATION+" | 待复验","无表头的续行","合计 | 不合格 | 见附页",
                     sample.MIGRATION+" | 合格 | 本单所有项目待复验"):
            with self.subTest(tail=tail):
                fs=self.check(receipt(HEADER,valid,tail))
                self.assertEqual([f["fee_acceptance"]["state"] for f in fs],["table_unclear","unclear"])
                self.assertNotIn(tail,[s["quote"] for s in self.bundle["acceptance_sources"][fs[0]["id"]]])
        fs=self.check(receipt(HEADER,valid,sample.MIGRATION+" | 合格 | 该验收单作废"))
        self.assertEqual([f["fee_acceptance"]["state"] for f in fs],["unclear","unclear"])

    def test_positioned_columns_require_separate_aligned_boxes(self):
        def row(n,quote,rects):
            return {"line":n,"quote":quote,"kind":"other","rects":rects}
        heading=row(1,"验收项目 验收结论 备注",[[.1,.1,.2,.12],[.4,.1,.5,.12],[.7,.1,.8,.12]])
        item="安装费 合格 无"
        aligned=[[.1,.15,.18,.17],[.4,.15,.45,.17],[.7,.15,.73,.17]]
        for rects,valid in [(aligned,True),([aligned[0],aligned[2]],False),([[.1,.15,.8,.17]],False),
                            ([aligned[0],[.53,.15,.57,.17],aligned[2]],False),
                            ([aligned[0],[.4,.21,.45,.23],aligned[2]],False)]:
            lines=[deepcopy(heading),row(2,item,rects)]
            acceptance.read_tables(lines)
            self.assertEqual(lines[0]["kind"],"table_header" if valid else "table_issue")
            self.assertEqual("table" in lines[1],valid)
        # Single-space prose with no independent column positions cannot establish a table.
        lines=[{**heading,"rects":[[.1,.1,.8,.12]]},row(2,item,aligned)]
        acceptance.read_tables(lines)
        self.assertEqual(lines[0]["kind"],"table_issue")

    def test_signed_v1_replays_and_a_new_approval_catches_a_previously_unread_table(self):
        with patch.dict("jobs.VERSION",{"version":"2026.12.04.08"}), patch("controls.RULE_VERSION","2026.12.04.08"):
            fs=self.check(receipt(HEADER,sample.SERVICE+" | 合格 | 无",sample.MIGRATION+" | 待复验 | 待补联调报告"))
        paper=self.bundle["report"]
        self.assertEqual(paper["graph"][acceptance.KEY]["format"],acceptance.FORMAT)
        self.assertEqual([f["fee_acceptance"]["state"] for f in fs],["unclear","unclear"])
        with self.assertRaisesRegex(ValueError,"旧版底稿"):
            acceptance.check_legacy_approval(paper["graph"],paper["findings"])
        self.store.review(self.cid,1,"演练财务","请补充逐项验收依据。","return")
        self.assertEqual(verify(self.export())[:2],(self.cid,1))

    def test_supplied_delivery_table_keeps_named_quantity_and_completed_as_printed(self):
        from test_payment_receipt_marks import FIRST, render
        pdf=render(sample.BUYER,sample.SELLER,sample.CONTRACT,NUMBER,FIRST)
        _,transfer=self.check((pdf,".pdf",{"quality":"readable","facts":[]}),fee_name="历史项目空间迁移")
        self.assertEqual((transfer["status"],transfer["fee_acceptance"]["state"]),("missing","delivery"))
        sources=self.bundle["acceptance_sources"][transfer["id"]]
        row=sources[0]
        self.assertEqual((row["table"]["quantity"],row["table"]["result"],len(row["rects"])),("12 个","已完成",3))
        self.assertTrue(any(s["section"]=="table_opinion" and "逐项核对" in s["quote"] for s in sources))
