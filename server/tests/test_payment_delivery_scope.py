import io
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

from config import CaseError
from controls import execute
from conclusions import conclusion
from evidence import export_bundle
from jobs import Worker
from main import create_app
import payment_delivery_scope as scope
import model
import payment_invoice_review
from payment_request import PROFILE, normalize
from storage import Store
from test_payment_service_period_signoff import original, repack, sha
from verify import verify

BUYER="合成云海采购中心"
SELLER="合成云桥科技公司"
SERVICE="云端协作系统年度服务"
MIGRATION="实施与数据迁移支持"
NUMBER="00000000000000023119"
CONTRACT="FW-010"
ANNEX="FW-010-A"


def material(kind,title,payer=BUYER,seller=SELLER,reference=CONTRACT,lines=(),scan=False,partial=False):
    fields=[(kind,title,title),("buyer",payer,"采购方："+payer),("seller",seller,"供应方："+seller)]
    if kind=="invoice":
        fields.append(("invoice_id",NUMBER,"发票号码："+NUMBER))
    elif kind=="contract":
        fields.append(("contract_id",reference,"合同编号："+reference))
    rows=[{"field":k,"value":v,"quote":q,"region":"top"} for k,v,q in fields]
    raw=original([*rows,*({"quote":s} for s in lines)],scan)
    return raw,".jpg" if scan else ".pdf",{"quality":"partial" if partial else "readable","facts":rows}


def contract(*lines,**options):
    return material("contract","软件服务合同",lines=lines,**options)


def annex(*lines,number=ANNEX,parent=CONTRACT,**options):
    return material("other","交付范围附件",lines=["附件编号："+number,"主合同编号："+parent,*lines],**options)


class DeliveryScopeTests(unittest.TestCase):
    def setUp(self):
        folder=TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store=Store(Path(folder.name))

    def issue(self,*contracts,invoice_scan=False,fee_name=MIGRATION,duplicate=False,number_error=False,invoice=None):
        invoice=invoice or material("invoice","增值税普通发票",lines=["费用项目："+SERVICE+" | 含税金额：人民币 17700.00 元",
            "费用项目："+MIGRATION+" | 含税金额：人民币 1060.00 元"],scan=invoice_scan)
        if number_error:
            field=next(f for f in invoice[2]["facts"] if f["field"]=="invoice_id")
            field.update(value="0"+NUMBER,quote="发票号码：0"+NUMBER)
        self.cid=uuid4().hex
        docs,outputs=[],{}
        for n,(raw,ext,out) in enumerate([invoice,*contracts],1):
            doc=f"d{n:02d}"
            folder=self.store.files/self.cid/doc
            folder.mkdir(parents=True)
            (folder/("original"+ext)).write_bytes(raw)
            docs.append({"id":doc,"ext":ext,"name":"合成演练"+doc+ext,"size":len(raw),"sha256":sha(raw)})
            outputs[doc]=out
        fees=[{"description":SERVICE,"invoice_id":NUMBER,"amount":"17700"},{"description":fee_name,"invoice_id":NUMBER,"amount":"1060"}]
        if duplicate:
            fees.append({"description":SERVICE,"invoice_id":NUMBER,"amount":"10"})
        total="18770" if duplicate else "18760"
        req=normalize({"payer":BUYER,"total":total,"currency":"CNY","recipients":[
            {"name":SELLER,"reference":CONTRACT,"amount":total,"expenses":fees}]})
        self.store.create(self.cid,"合成软件服务付款",docs,self.cid,self.cid,PROFILE,payment_request=req,
                          submitter_name="演练员工",submitter_department="采购")
        def extract(path):
            out=outputs[path.parent.name]
            checked=[{"index":str(i),"support":"clear"} for i in range(1,len(out["facts"])+1)]
            return out,{"model":"fixture","output":out,"check":{"model":"fixture","output":{"checks":checked}}}
        worker=Worker(self.store,extract,lambda g,f:([],{"model":"fixture","output":{"followups":[]}}))
        worker.run(self.store.claim())
        self.client=create_app(self.store,worker).test_client()
        self.api="/api/cases/"+self.cid+"/reports/1"
        response=self.client.get(self.api)
        self.assertEqual(response.status_code,200,response.json)
        self.bundle=response.json
        return [f for f in self.bundle["report"]["findings"] if f["rule"]=="F13"]

    def export(self):
        out=io.BytesIO()
        export_bundle(self.store,self.cid,1,out)
        return out

    def example(self):
        return self.issue(contract("交付项目："+SERVICE,"交付范围附件编号："+ANNEX),
                          annex("排除项目："+MIGRATION))

    def test_links_are_specific_to_the_expense_and_can_be_cited_in_the_signed_review(self):
        included,excluded=self.example()
        self.assertEqual([f["status"] for f in (included,excluded)],["ok","issue"])
        self.assertEqual([f["status"] for f in self.bundle["report"]["findings"] if f["rule"]=="F09"],["ok","ok"])
        self.assertEqual(excluded["delivery_scope"]["annexes"],["d03"])
        self.assertEqual([r["result"]["verdict"] for r in self.bundle["expense_review"]["groups"][0]["lines"]],["pass","reject"])
        sources=self.bundle["delivery_sources"][excluded["id"]]
        origin,clause=sources[:2]
        self.assertEqual((origin["section"],clause["label"],clause["quote"]),("invoice","附件条款","排除项目："+MIGRATION))
        self.assertEqual({s["doc"] for s in sources if s["section"]=="binding"},{"d02","d03"})
        for doc in ("d02","d03"):
            bound={s["quote"] for s in sources if s["section"]=="binding" and s["doc"]==doc}
            self.assertTrue({"采购方："+BUYER,"供应方："+SELLER}<=bound)
        for s in sources:
            page=next(p for p in self.store.pages(self.cid) if p["doc"]==s["doc"] and p["number"]==s["page"])
            self.assertEqual(page["layer"]["lines"][str(s["line"])],s["rects"])
            self.assertEqual(page["text"].splitlines()[s["line"]-1],s["quote"])
        body={"key":"scope-check-CK010","reviewer":"合成财务","sha256":self.bundle["sha256"],"finding":excluded["id"],"action":"review","expected":0,
              "note":"迁移项目金额相符，范围附件明确排除本项。","sources":[{"expense":s["expense"],"ref":s["ref"]} for s in (origin,clause)]}
        other=self.bundle["delivery_sources"][included["id"]][0]
        wrong={**body,"sources":[{"expense":clause["expense"],"ref":other["ref"]}]}
        self.assertEqual(self.client.post(self.api+"/review-log",json=wrong).status_code,404)
        review=self.client.post(self.api+"/review-log",json=body)
        self.assertEqual(review.status_code,201,review.json)
        context={"screen":"case","case_id":self.cid,"rev":1,"dialog":"page-dialog","tab":"report","payrow":"1",
                 "doc":clause["doc"],"page":clause["page"],"line":clause["line"],"expense":clause["expense"],
                 "expense_rule":excluded["id"],"raw_ref":clause["ref"]}
        for ctx,status in [({**context,"expense":other["expense"]},404),(context,201)]:
            note=self.client.post("/api/walkthrough",json={"id":uuid4().hex,"text":"合成走查记录","context":ctx})
            self.assertEqual(note.status_code,status,note.json)
        self.store.review(self.cid,1,"合成财务","合同附件排除迁移服务，请补充该费用的依据。","return")
        self.assertEqual(verify(self.export(),True)[:2],(self.cid,1))

    def test_review_card_rejects_an_invoice_line_from_its_sibling_fee(self):
        from copy import deepcopy
        from payment_review_sources import Originals
        included,excluded=self.example()
        originals=Originals(self.bundle["report"])
        changed=deepcopy(excluded)
        changed["delivery_scope"]["invoice"]=included["delivery_scope"]["invoice"]
        with self.assertRaisesRegex(CaseError,"票面原行"):
            originals.expense(changed["delivery_scope"]["expense"],changed)

    def test_single_printed_subject_can_support_only_its_matching_expense(self):
        quote="采购标的："+SERVICE
        invoice=material("invoice","增值税普通发票",lines=[quote])
        invoice[2]["facts"].append({"field":"subject","quote":quote,"value":SERVICE,"region":"top"})
        service,migration=self.issue(contract("交付范围："+SERVICE+"、"+MIGRATION),invoice=invoice)
        self.assertEqual((service["status"],migration["status"]),("ok","missing"))
        self.assertEqual(service["delivery_scope"]["invoice"]["kind"],"fact")
        source=self.bundle["delivery_sources"][service["id"]][0]
        self.assertEqual((source["section"],source["quote"],source["line"]),("invoice",quote,5))

    def test_missing_foreign_duplicate_and_unsigned_scope_materials_do_not_clear_the_fee(self):
        listed="交付范围："+SERVICE+"、"+MIGRATION
        main=contract(listed,"交付范围附件编号："+ANNEX)
        local=annex("交付项目："+MIGRATION)
        foreign=annex("排除项目："+MIGRATION,seller="其他供应商",parent="HT-OTHER")
        scenarios=[
            ((main,local,foreign),"ok"),((main,foreign),"missing"),((main,local,local),"missing"),
            ((main,annex("排除项目："+MIGRATION,scan=True)),"missing"),((main,),"missing"),
            ((contract(listed),local),"missing"),((contract(listed),contract(listed)),"missing"),
            ((contract(listed,"合同文本：讨论稿"),),"missing"),((contract(listed,partial=True),),"missing"),
            ((material("contract","采购报价单",lines=[listed]),),"missing"),((contract(listed,"订购合同"),),"missing"),
            ((contract(listed,"附件二：具体范围"),),"missing"),((contract("交付范围：详见附件 "+ANNEX+"。"),local),"ok"),
            ((contract(listed,scan=True),),"missing"),((contract(listed,seller="其他供应商"),),"missing"),
            ((contract(listed),material("other","采购往来说明",lines=["交付范围待定"])), "missing"),
            ((contract(listed,"交付范围附件编号："+ANNEX),annex("排除项目："+MIGRATION)), "risk"),
        ]
        for i,(materials,status) in enumerate(scenarios):
            with self.subTest(scenario=i):
                f=self.issue(*materials)[1]
                self.assertEqual(f["status"],status,f)
                if i==0:
                    self.assertNotIn("d04",f["scope"])
                    self.assertFalse(any(s["doc"]=="d04" for s in self.bundle["delivery_sources"][f["id"]]))

    def test_general_description_conditional_and_similar_names_are_never_promoted(self):
        for lines,wanted in [
            (["服务内容：软件实施服务"],["missing","missing"]),
            (["交付项目："+MIGRATION+"（另签订单后）"],["missing","missing"]),
            (["交付项目："+SERVICE,"排除项目："+MIGRATION,"范围说明："+MIGRATION+"另行约定"],["ok","missing"]),
            (["服务内容："+SERVICE,"交付项目："+SERVICE+"。"],["ok","missing"]),
            (["交付项目："+SERVICE,"交付项目："+MIGRATION+"扩展包"],["ok","missing"]),
            (["交付项目："+SERVICE+"、"+MIGRATION,"上述项目以其他清单为准"],["missing","missing"]),
        ]:
            with self.subTest(lines=lines):
                findings=self.issue(contract(*lines))
                self.assertEqual([f["status"] for f in findings],wanted,findings)
        for options in ({"invoice_scan":True},{"duplicate":True},{"fee_name":"实施服务"}):
            with self.subTest(options=options):
                checks=self.issue(contract("交付项目："+SERVICE+"、"+MIGRATION),**options)
                held=checks[0] if "fee_name" not in options else checks[1]
                self.assertEqual(held["status"],"missing")
                self.assertIsNone(held["delivery_scope"]["invoice"])

    def test_expert_receives_the_exact_cited_contract_and_invoice_lines(self):
        self.example()
        paper=self.bundle["report"]
        with patch.object(model,"structured",return_value=({"followups":[]},{})):
            _,trace=model.audit_graph(paper["graph"],paper["findings"])
        packet=trace["input"]
        checks=[p["delivery_scope"] for p in packet["procedures"] if p["rule"]=="F13"]
        self.assertEqual([s["state"] for s in checks],["included","excluded"])
        last=checks[1]
        self.assertIn(MIGRATION,last["invoice"]["quote"])
        self.assertEqual([packet["delivery_scope_lines"][ref] for ref in last["lines"]],["排除项目："+MIGRATION])
        self.assertEqual(set(packet["delivery_scope_lines"]),{ref for s in checks for ref in s["lines"]+s["bindings"]})

    @unittest.skipUnless(os.getenv("SOFFICE_BIN") or shutil.which("soffice"),"本机需要 LibreOffice 转页")
    def test_word_contract_with_recorded_revisions_requires_finance_review(self):
        from docx import Document
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn

        lines=["交付项目："+SERVICE+"、"+MIGRATION]
        _,_,output=contract(*lines)
        for tracked,status in ((False,"ok"),(True,"missing")):
            with self.subTest(tracked=tracked):
                document=Document()
                for text in [*(f["quote"] for f in output["facts"]),*lines]:
                    document.add_paragraph(text)
                if tracked:
                    paragraph=document.add_paragraph()
                    run=paragraph.add_run("范围另议")
                    change=OxmlElement("w:ins")
                    change.set(qn("w:id"),"1")
                    change.set(qn("w:author"),"合成经办")
                    paragraph._p.append(change)
                    change.append(run._r)
                data=io.BytesIO()
                document.save(data)
                findings=self.issue((data.getvalue(),".docx",output))
                self.assertEqual([f["status"] for f in findings],[status,status],findings)
                review=self.bundle["report"]["graph"]["contract_word_reviews"]["documents"][0]
                self.assertEqual(review["coverage"],"partial" if tracked else "complete")

    def test_invoice_correction_accounts_for_the_entire_attributed_annex(self):
        main=contract("交付项目："+SERVICE,"交付范围附件编号："+ANNEX)
        def lookup(*extra):
            self.issue(main,annex("排除项目："+MIGRATION,*extra),number_error=True)
            fee="payment/expense/1/2"
            f=next(f for f in self.bundle["report"]["findings"] if f["rule"]=="F08" and fee in f["evidence"])
            params={"expense":fee,"finding":f["id"],"basis":self.bundle["sha256"]}
            return payment_invoice_review.resolve(self.store,self.cid,1,params)
        original,guard=lookup()
        self.assertEqual(original["kind"],"located")
        self.assertEqual(original["source"]["value"],NUMBER)
        self.assertEqual(original["candidate"]["value"],"0"+NUMBER)
        self.assertIsNotNone(guard.scope_guard)
        path=self.store.files/self.cid/"d03"/"original.pdf"
        path.write_bytes(path.read_bytes()+b"added")
        with self.store.connect() as db,self.assertRaises(CaseError):
            guard.guard(db)
        for line in ("发票号码："+NUMBER,"费用项目：其他项目","未归属的说明","服务范围：税额待核","附件编号：12345678"):
            with self.subTest(line=line):
                result,guard=lookup(line)
                self.assertEqual(result["kind"],"manual")
                self.assertIsNone(guard)

    def test_originals_rebuild_the_result_even_if_a_forged_ledger_and_finding_agree(self):
        self.example()
        archive=self.export()
        def move(files,paper,journal):
            graph=paper["graph"]
            clause=next(l for p in graph[scope.KEY]["pages"] for l in p["lines"] if l["kind"]=="exclude")
            clause["rects"]=[[.1,.1,.9,.15]]
            paper["findings"]=execute(graph,PROFILE)
            paper["result"]=conclusion(paper["findings"])
        with self.assertRaisesRegex(ValueError,"原行|原页"):
            verify(repack(archive,move))
        def omit(files,paper,journal):
            del paper["graph"][scope.KEY]
            paper["findings"]=[f for f in paper["findings"] if f["rule"]!="F13"]
        with self.assertRaisesRegex(ValueError,"交付范围"):
            verify(repack(archive,omit))
        def backdate(files,paper,journal):
            omit(files,paper,journal)
            paper["graph"].pop("payment_fee_acceptance",None)
            paper["policy"]["code_sha256"].pop("payment_fee_acceptance.py",None)
            paper["policy"]["version"]="2026.12.04.04"
        with self.assertRaisesRegex(ValueError,"交付范围"):
            verify(repack(archive,backdate))
        checked=self.store.approval_sources(self.cid,1,None,decision="return")
        path=self.store.files/self.cid/"d03"/"original.pdf"
        path.write_bytes(path.read_bytes()+b"changed")
        with patch.object(self.store,"approval_sources",return_value=checked),self.assertRaises(CaseError):
            self.store.review(self.cid,1,"合成财务","核对中原件发生变化。","return")
        self.assertEqual(self.store.detail(self.cid)["status"],"ready")
