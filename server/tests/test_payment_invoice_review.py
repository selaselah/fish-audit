import hashlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from uuid import uuid4

from config import CaseError
from evidence import export_bundle
from jobs import Worker
from main import create_app
import payment_categories
import payment_invoice_review
from payment_request import PROFILE, normalize
from storage import Store
from test_payment_categories import MAPPINGS, PUBLISHER, V1
from test_payment_expenses import INVOICE, PAYER, SELLER, PRINTED
from test_payment_service_period_signoff import original
from verify import verify


def invoice(*, number=INVOICE, candidate=None, payer=PAYER, seller=SELLER, items=PRINTED, notes=(), extra=(), scan=False, code=None):
    facts = [("invoice","增值税普通发票","增值税普通发票"), ("buyer",payer,"购方："+payer), ("seller",seller,"销方："+seller)]
    if code:
        facts.append(("invoice_code",code,"发票代码："+code))
    rows = [quote for _,_,quote in facts] + ["发票号码："+number, *items, *notes]
    model = candidate if candidate is not None else "0"+number
    facts.extend([("invoice_id",model,"发票号码："+model), *extra])
    raw = original([{"quote":quote} for quote in rows],scan)
    return raw, ".jpg" if scan else ".pdf", [{"field":k,"value":v,"quote":q,"region":"top"} for k,v,q in facts]


class InvoiceNumberReviewTests(unittest.TestCase):
    def setUp(self):
        directory=TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.store=Store(Path(directory.name))
        with self.store.connect(True) as db:
            payment_categories.publish(db,"local",0,MAPPINGS,PUBLISHER,V1["published_at"])

    def issue(self, *files, number=INVOICE, second_name="安装费"):
        self.cid=uuid4().hex
        docs, outputs = [], {}
        for i,(raw,ext,facts) in enumerate(files or [invoice()],1):
            doc=f"d{i:02d}"
            folder=self.store.files/self.cid/doc
            folder.mkdir(parents=True)
            (folder/("original"+ext)).write_bytes(raw)
            docs.append({"id":doc,"name":"合成发票"+str(i)+ext,"ext":ext,"size":len(raw),"sha256":hashlib.sha256(raw).hexdigest()})
            outputs[doc]=facts
        req=normalize({"payer":PAYER,"currency":"CNY","total":"5380","application":{"category":"设备采购"},"recipients":[
            {"name":SELLER,"amount":"5200","expenses":[{"description":"设备款","amount":"4000","invoice_id":number},
                {"description":second_name,"amount":"1200","invoice_id":number,"category":"办公用品"}]},
            {"name":"演练收款方乙","amount":"180","expenses":[{"description":"安装费","amount":"180","invoice_id":"00000000000000090001"}]}]})
        self.store.create(self.cid,"合成付款",docs,self.cid,self.cid,PROFILE,payment_request=req,submitter_name="演练员工",submitter_department="采购")
        def extract(path):
            out={"quality":"readable","facts":outputs[path.parent.name]}
            return out,{"model":"fixture","output":out,"check":{"model":"fixture","output":{"checks":[
                {"index":str(n),"support":"clear"} for n in range(1,len(out["facts"])+1)]}}}
        self.worker=Worker(self.store,extract,lambda g,f:([],{"model":"fixture","output":{"followups":[]}}))
        self.worker.run(self.store.claim())
        self.client=create_app(self.store,self.worker).test_client()
        self.bundle=self.store.report(self.cid,1)
        self.base="/api/cases/"+self.cid
        self.url=self.base+"/reports/1/invoice-number-review"

    def params(self, key="payment/expense/1/2", rule="F12"):
        f,=[f for f in self.bundle["report"]["findings"] if f["rule"]==rule and key in f["evidence"]]
        return {"basis":self.bundle["sha256"],"expense":key,"finding":f["id"]}

    def lookup(self, params=None):
        return self.client.get(self.url,query_string=params or self.params())

    def correction(self, result, params):
        return {**{k:result["source"][k] for k in ("doc","page","quote","value","region")},"rev":1,"field":"invoice_id",
                "target":result["candidate"]["id"],"reviewer":"初核财务","note":"已按原票影像逐字核对前导零。","invoice_review":params}

    def test_scoped_correction_preserves_original_and_separate_fee_results_and_signed_copy(self):
        self.issue()
        params=self.params()
        res=self.lookup(params)
        self.assertEqual(res.status_code,200,res.json)
        result=res.json
        self.assertEqual((result["kind"],result["source"]["value"],result["candidate"]["value"]),("located",INVOICE,"0"+INVOICE))
        source=result["source"]
        self.assertEqual(source["line"],4)
        self.assertEqual(source["rects"],self.store.pages(self.cid)[0]["layer"]["lines"]["4"])
        body=self.correction(result,params)
        for change in [{"target":"d01/p1/f1"},{"page":2},{"field":"contract_id"},{"value":INVOICE[1:]},
                       {"quote":"发票号码："+INVOICE+"0"},{"region":"bottom"},
                       {"invoice_review":{**params,"expense":"payment/expense/1/1"}}]:
            with self.subTest(change=change):
                self.assertIn(self.client.post(self.base+"/amend",json=body|change).status_code,[404,409])
                self.assertEqual(self.store.amendments(self.cid),[])
        self.assertEqual(self.client.post(self.base+"/amend",json=body).status_code,202)
        self.assertEqual(self.client.post(self.base+"/amend",json=body).status_code,409)
        self.worker.run(self.store.claim())
        second=self.store.report(self.cid,2)
        self.assertEqual([f["status"] for f in second["report"]["findings"] if f["rule"]=="F12"],["ok","risk","missing"])
        after=next(f for f in second["report"]["graph"]["facts"] if f["id"]==body["target"])
        self.assertEqual(after["source_line"]["number"],4)
        self.assertEqual(after["original_candidate"]["value"],"0"+INVOICE)
        self.assertEqual(after["amendment"]["source_check"]["report_hash"],params["basis"])
        self.store.review(self.cid,2,"财务","安装费类别与企业规则不同。","return")
        archive=io.BytesIO()
        export_bundle(self.store,self.cid,2,archive)
        archive.seek(0)
        self.assertEqual(verify(archive,True)[:2],(self.cid,2))
        self.assertEqual(self.lookup().json,result)
        self.assertEqual(self.client.post(self.base+"/amend",json=body).status_code,409)

    def test_ambiguous_numbers_projects_parties_and_scans_remain_manual(self):
        for label,files,opts in [
            ("duplicate printed invoice",[invoice(),invoice()],{}),
            ("second number on same invoice",[invoice(notes=["发票号码：00000000000000023118"])],{}),
            ("masked printed number",[invoice(number="0000000000*****23119")],{}),
            ("masked inventory",[invoice(),invoice(number="*****23118")],{}),
            ("partial number annotation",[invoice(notes=["发票号码仅显示末八位"])],{}),
            ("model masked",[invoice(candidate="****23119")],{}),
            ("image only",[invoice(scan=True)],{}),
            ("duplicate model number",[invoice(extra=[("invoice_id","123456789","发票号码：123456789")])],{}),
            ("same model reading on two originals",[invoice(),invoice(number="00000000000000023118",candidate="0"+INVOICE)],{}),
            ("unrelated buyer",[invoice(payer="其他演练采购中心")],{}),
            ("unrelated seller",[invoice(seller="其他演练收款中心")],{}),
            ("same amount different project",[invoice()],{"second_name":"安装服务"}),
            ("duplicate printed item",[invoice(items=[*PRINTED,PRINTED[-1]])],{}),
            ("same project claimed twice",[invoice()],{"second_name":"设备款"}),
            ("partial declaration",[invoice()],{"number":"23119"}),
            ("short number missing code",[invoice(number="00023119")],{"number":"00023119"})]:
            with self.subTest(label=label):
                self.issue(*files,**opts)
                res=self.lookup()
                self.assertEqual(res.status_code,200,res.json)
                self.assertEqual(res.json["kind"],"manual",res.json)
                self.assertTrue(res.json["reason"])
                self.assertFalse({"source","candidate"} & set(res.json))

    def test_eight_digits_require_a_same_page_verified_code(self):
        self.issue(invoice(number="00023119",code="012345678901"),number="00023119")
        res=self.lookup().json
        self.assertEqual((res["kind"],res.get("source",{}).get("value")),("located","00023119"))

    def test_request_keys_evidence_and_original_inventory_are_checked(self):
        self.issue(invoice(),invoice(number="00000000000000023118"))
        params=self.params()
        self.assertEqual(self.lookup({**params,"expense":"payment/expense/1/1"}).status_code,404)
        self.assertEqual(self.lookup({**params,"basis":"0"*64}).status_code,409)
        self.assertEqual(self.lookup({**params,"doc":"d02"}).status_code,400)
        self.assertEqual(self.lookup([*params.items(),("expense",params["expense"])]).status_code,400)
        self.assertEqual(self.lookup(self.params("payment/expense/2/1","F08")).json["kind"],"manual")
        result=self.lookup().json
        self.assertEqual(result["kind"],"located")
        body=self.correction(result,params)
        inventory=payment_invoice_review.require_amendment(self.store,self.cid,1,body)
        # A different invoice might have acquired a competing number after the reviewer opened the original.
        path=self.store.files/self.cid/"d02"/"original.pdf"
        raw=path.read_bytes()
        path.write_bytes(raw+b"changed")
        self.assertEqual(self.lookup().status_code,409)
        keys=("rev","reviewer","note","target","doc","page","field","value","quote","region")
        with self.assertRaises(CaseError):
            self.store.amend(self.cid,*(body[k] for k in keys),invoice_sources=inventory)
        self.assertEqual(self.store.amendments(self.cid),[])
        path.write_bytes(raw)
        self.assertEqual(self.lookup().json["kind"],"located")
        with self.store.connect(True) as db:
            db.execute("UPDATE pages SET text=text||'0' WHERE case_id=? AND doc='d02'",(self.cid,))
        self.assertEqual(self.lookup().status_code,409)

    def test_edited_layout_or_a_candidate_outside_the_archived_call_cannot_be_used(self):
        self.issue()
        res=self.lookup().json
        with self.store.connect() as db:
            saved=db.execute("SELECT layer FROM pages WHERE case_id=?",(self.cid,)).fetchone()[0]
        body=self.correction(res,self.params())
        inventory=payment_invoice_review.require_amendment(self.store,self.cid,1,body)
        with self.store.connect(True) as db:
            db.execute("UPDATE pages SET layer=? WHERE case_id=?", (json.dumps({"type":"text","lines":{"4":[[0,0,.1,.1]]}}),self.cid))
        self.assertEqual(self.lookup().status_code,409)
        with self.store.connect() as db, self.assertRaises(CaseError):
            inventory.guard(db)
        with self.store.connect(True) as db:
            db.execute("UPDATE pages SET layer=? WHERE case_id=?",(saved,self.cid))
        from unittest.mock import patch
        with patch.object(self.store,"report",return_value=self.bundle):
            self.bundle["report"]["calls"]["pages"][0]["output"]["facts"][-1]["value"]="different"
            self.assertEqual(self.lookup().json["kind"],"manual")

    def test_shareable_origins_and_walkthroughs_require_one_matching_revision_fee_and_finding(self):
        self.issue()
        params=self.params()
        link={"invoice_basis":params["basis"],"invoice_fee":params["expense"],"invoice_finding":params["finding"],"invoice_tab":"rules"}
        path="/workpaper/"+self.cid
        good=self.client.get(path,query_string={"rev":"1",**link})
        self.assertEqual(good.status_code,302)
        self.assertIn("invoice_finding="+params["finding"],good.headers["Location"])
        for query in [list(link.items()),[("rev","1"),*link.items(),("invoice_fee",link["invoice_fee"])],
                      {"rev":"1",**link,"preview":"d01/p1"},{"rev":"1",**link,"invoice_tab":"other"}]:
            self.assertEqual(self.client.get(path,query_string=query).status_code,400)
        context={"screen":"case","case_id":self.cid,"rev":1,**link}
        def feedback(c):
            return self.client.post("/api/walkthrough",json={"id":uuid4().hex,"context":c,"text":"核对本行原票。"})
        self.assertEqual(feedback(context).status_code,201)
        self.assertEqual(feedback(context|{"invoice_fee":"payment/expense/1/1"}).status_code,404)
        self.assertEqual(feedback(context|{"invoice_basis":"0"*64}).status_code,409)
        self.assertEqual(feedback(context|{"doc":"d02","page":1}).status_code,400)
