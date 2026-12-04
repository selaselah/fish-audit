from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import io
import hashlib

from config import CaseError, RULE_VERSION
from main import create_app
import payment_categories as categories
from payment_expenses import hierarchy
from payment_request import verify
from payment_review_sources import Originals
from payment_rows import locations
from storage import Store
from test_payment_expenses import INVOICE, PRINTED, paper
from test_payment_service_period_signoff import original, repack
from evidence import export_bundle
from jobs import Worker
from payment_request import PROFILE, normalize
from verify import verify as verify_bundle


MAPPINGS = [{"item":"设备款","category":"设备采购"},{"item":"安装费","category":"安装服务"}]
PUBLISHER = {"id":"local-admin","name":"陆宁"}
V1 = categories.snapshot("local",1,categories.clean_entries(MAPPINGS),PUBLISHER,"2026-12-04T01:00:00+00:00")


def line(name, category=None, amount="1200"):
    return {"description":name,"amount":amount,"invoice_id":INVOICE,**({"category":category} if category else {})}


def findings(report):
    return [f for f in report["findings"] if f["rule"]=="F12"]


class CategoryChecks(unittest.TestCase):
    def test_inherited_and_overridden_categories_each_own_their_physical_row(self):
        request,report,raw = paper(application={"category":"设备采购"},category_policy=V1,
                                   items=[line("设备款",amount="4000"),line("安装费","差旅交通")])
        first,other = findings(report)
        self.assertEqual([f["status"] for f in (first,other)],["ok","risk"])
        self.assertEqual([f["fee_category"]["declared_from"] for f in (first,other)],["application","expense"])
        self.assertEqual(other["fee_category"]["mapping"],MAPPINGS[1])
        group, = hierarchy(report,locations(report))["groups"]
        self.assertIn(other["id"],group["lines"][1]["checks"])
        self.assertNotIn(first["id"],group["lines"][1]["checks"])
        originals=Originals(report,locations(report))
        self.assertEqual(originals.expense(group["lines"][0]["key"],other),[])
        self.assertEqual({r["line"] for r in originals.expense(group["lines"][1]["key"],other)},{7,9})
        verify(report["graph"],request,RULE_VERSION,findings=report["findings"],read_text=lambda d,p:raw)
        for key,value in (("origin",first["fee_category"]["origin"]),("declared_from","application"),("mapping",MAPPINGS[0]),("revision",0)):
            with self.subTest(key=key):
                changed=deepcopy(report)
                findings(changed)[1]["fee_category"][key]=value
                with self.assertRaisesRegex(ValueError,"费用类别"):
                    verify(changed["graph"],request,RULE_VERSION,findings=changed["findings"])

    def test_missing_category_or_mapping_stays_visible_and_historical_items_remain_readable(self):
        _,report,_=paper(category_policy=V1)
        self.assertTrue(all(f["status"]=="missing" and "缺少申报" in f["detail"] for f in findings(report)))
        _,report,_=paper(application={"category":"设备采购"})
        self.assertTrue(all(f["status"]=="missing" and f["fee_category"]["revision"]==0 for f in findings(report)))
        request,report,raw=paper(application={"category":"设备采购"},version="2026.12.04.02")
        self.assertNotIn(categories.KEY,report["graph"])
        verify(report["graph"],request,"2026.12.04.02",findings=report["findings"],read_text=lambda d,p:raw)
        _,report,_=paper(legacy=True,application={"category":"设备采购"},category_policy=V1)
        check,=findings(report)
        self.assertEqual(check["status"],"missing")
        self.assertIn(check["id"],hierarchy(report,locations(report))["groups"][0]["checks"])

    def test_ambiguous_same_name_unreadable_and_similar_text_require_review(self):
        for kwargs in ({"printed":[*PRINTED,PRINTED[1]]},{"items":[line("设备款"),line("设备款")]},
                       {"image":True},{"seller":"另一个供应商"},{"items":[line("设备款A")]}):
            with self.subTest(kwargs=kwargs):
                _,report,_=paper(application={"category":"设备采购"},category_policy=V1,**kwargs)
                check=findings(report)[0]
                self.assertEqual(check["status"],"missing")
                self.assertIsNone(check["fee_category"]["origin"])
                self.assertIsNone(check["fee_category"]["mapping"])
        _,report,_=paper(application={"category":"设备采购"},category_policy=V1,printed=[],items=[line("设备款")],
            extra_facts=[("subject","设备款","采购标的：设备款")])
        f,=findings(report)
        self.assertEqual((f["status"],f["fee_category"]["origin"]["kind"]),("ok","fact"))

    def test_published_mapping_covers_fully_unitemized_payments_from_its_release(self):
        request,report,raw=paper(legacy=True,category_policy=V1)
        f,=findings(report)
        self.assertEqual((f["status"],f["evidence"],f["fee_category"]["declared"]),("missing",["payment/recipient/1"],None))
        self.assertIn(f["id"],hierarchy(report,locations(report))["groups"][0]["checks"])
        verify(report["graph"],request,RULE_VERSION,findings=report["findings"],read_text=lambda d,p:raw)
        _,old,_=paper(legacy=True,category_policy=V1,version=categories.SINCE)
        self.assertNotIn(categories.KEY,old["graph"])
        self.assertEqual(findings(old),[])
        _,empty,_=paper(legacy=True)
        self.assertEqual(findings(empty),[])

    def test_policy_pin_uses_the_issuing_workspace_and_peer_source_revision(self):
        _,report,_=paper(category_policy=V1)
        records=[{"rev":1,"policy_rev":1,"sha256":V1["sha256"]}]
        categories.verify_pin({**report,"peer_review":{"source_rev":1}},"local",records,2)
        for company,rows,rev in (("elsewhere",records,1),("local",[],1),("local",records,2)):
            with self.assertRaises(ValueError):
                categories.verify_pin(report,company,rows,rev)
        del report["graph"][categories.KEY]
        with self.assertRaises(ValueError):
            categories.verify_pin(report,"local",records,1)

    def test_publication_is_authorized_versioned_and_company_scoped(self):
        with TemporaryDirectory() as directory:
            store=Store(Path(directory))
            client=create_app(store,None).test_client()
            url="/api/rules/expense-categories"
            def publish(revision,entries):
                return client.put(url,json={"entries":entries,"revision":revision})
            self.assertEqual(client.get("/api/rules").json["expense_categories"]["revision"],0)
            self.assertEqual(publish(0,MAPPINGS).status_code,403)
            self.assertEqual(client.post("/api/local/review-identity",json={"role":"admin"}).status_code,200)
            one=publish(0,MAPPINGS)
            self.assertEqual(one.status_code,200,one.json)
            v1=one.json["expense_categories"]
            self.assertEqual(v1["publisher"],PUBLISHER)
            self.assertEqual(publish(0,[]).status_code,409)
            self.assertEqual(publish(1,[*MAPPINGS,MAPPINGS[0]]).status_code,400)
            self.assertEqual(publish(1,MAPPINGS[::-1]).json["expense_categories"],v1)
            self.assertEqual(publish(1,[]).json["expense_categories"]["revision"],2)
            with store.connect() as db:
                self.assertEqual(categories.published(db,"local",1),v1)
                self.assertEqual(categories.published(db,"company-b")["revision"],0)
                with self.assertRaises(ValueError):
                    categories.published(db,"company-b",1)

    def test_published_revision_survives_changes_peer_signoff_and_offline_source_verification(self):
        cid="category-signed-test"
        with TemporaryDirectory() as directory:
            store=Store(Path(directory))
            with store.connect(True) as db:
                v1=categories.publish(db,"local",0,MAPPINGS,PUBLISHER,V1["published_at"])
            invoice=[("invoice","增值税普通发票","增值税普通发票"),("invoice_id",INVOICE,"发票号码："+INVOICE),
                     ("seller","演练设备公司","销方：演练设备公司"),("buyer","演练采购中心","购方：演练采购中心")]
            facts=[{"field":key,"value":value,"quote":quote,"region":"top"} for key,value,quote in invoice]
            raw=original([*facts,*({"quote":value} for value in PRINTED)],False)
            folder=store.files/cid/"d01"
            folder.mkdir(parents=True)
            (folder/"original.pdf").write_bytes(raw)
            docs=[{"id":"d01","name":"合成发票.pdf","ext":".pdf","size":len(raw),"sha256":hashlib.sha256(raw).hexdigest()}]
            request=normalize({"payer":"演练采购中心","currency":"CNY","total":"5200","application":{"category":"设备采购"},
                "recipients":[{"name":"演练设备公司","amount":"5200","expenses":[line("设备款",amount="4000"),line("安装费","办公用品")]}]})
            store.create(cid,"合成付款",docs,cid,cid,PROFILE,payment_request=request,submitter_name="演练员工",submitter_department="采购")
            def extract(path):
                out={"quality":"readable","facts":facts}
                return out,{"model":"fixture","output":out,"check":{"model":"fixture","output":{"checks":[
                    {"index":str(i),"support":"clear"} for i in range(1,len(facts)+1)]}}}
            Worker(store,extract,lambda g,f:([],{"model":"fixture","output":{"followups":[]}})).run(store.claim())
            bundle=store.report(cid,1)
            first,second=findings(bundle["report"])
            self.assertEqual([first["status"],second["status"]],["ok","risk"])
            with store.connect(True) as db:
                categories.publish(db,"local",1,[],PUBLISHER,"2026-12-04T02:00:00+00:00")
                self.assertEqual(categories.pins(db,cid),[{"rev":1,"policy_rev":1,"sha256":v1["sha256"]}])
            finance=create_app(store,None).test_client()
            boss=create_app(store,None).test_client()
            self.assertEqual(boss.post('/api/local/review-identity',json={'role':'admin'}).status_code,200)
            rule=boss.post('/api/rules',json={'name':'现场安装归类复核','basis':'财务核对施工说明。'}).json['rule']
            updated=boss.put('/api/rules/'+rule['id'],json={'revision':1,'name':rule['name'],'basis':'财务须核对安装复验单。'}).json['rule']
            base='/api/cases/'+cid+'/reports/'
            saved=finance.post(base+'1/review-log',json={'sha256':bundle['sha256'],'key':'category-rule-v2-check',
                'reviewer':'初核员','expected':0,'finding':second['id'],'action':'review','note':'安装费归类依据与票面不符。',
                'rule':{'id':updated['id'],'revision':2}})
            self.assertEqual(saved.status_code,201,saved.json)
            self.assertEqual(boss.delete('/api/rules/'+rule['id'],json={'revision':2}).status_code,200)
            store.review(cid,1,"初核员","安装费归类待复核。","escalate")
            referral,=store.detail(cid)["referrals"]
            store.resolve_referral(cid,1,referral["report_hash"],referral["signoff_hash"],"复核员",
                "按出具时的企业归类表 V1 退回更正。","return",[second["id"]])
            final=finance.get(base+'2').json
            self.assertEqual(set(final['finance_rule_citations']),{second['id']})
            report=finance.get(base+'2/inspection-report',query_string={'basis':final['sha256'],'signoff':final['payment_signoff']['sha256'],'check':second['id']})
            self.assertEqual(report.status_code,200,report.data[:300])
            fee=report.get_data(as_text=True).split('id="check-'+second['id']+'"')[1].split('class="report-rule"',1)[0]
            for value in ['企业归类表 V1','财务引用的企业规定 · V2',updated['basis'],'安装服务','办公用品','费用 2 安装费']:
                self.assertIn(value,fee)
            self.assertNotIn('企业归类表 V2',fee)
            out=io.BytesIO()
            export_bundle(store,cid,2,out)
            self.assertEqual(verify_bundle(out,True)[:2],(cid,2))
            def repin(files,report,journal):
                journal["expense_category_pins"][0]["policy_rev"]=2
            with self.assertRaisesRegex(ValueError,"归类表"):
                verify_bundle(repack(out,repin))
