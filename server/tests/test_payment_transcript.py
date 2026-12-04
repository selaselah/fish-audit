from copy import deepcopy
from io import BytesIO
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import uuid4
import unittest

import pypdfium2 as pdfium
import payment_transcript as transcript
import test_payment_delivery_scope as delivery
import test_payment_field_history as field_sample
import test_payment_receipt_marks as scan_sample


class TranscriptTests(unittest.TestCase):
    def setUp(self):
        self.sample=scan_sample.ReceiptMarkTests()
        self.sample.setUp()
        self.addCleanup(self.sample.doCleanups)

    def read(self,doc="d02",**args):
        sample=self.sample
        return sample.client.get(sample.api+"/documents/"+doc+"/transcript",query_string={"basis":sample.bundle["sha256"],"page":"1",**args})

    def test_document_page_and_exact_positions_are_bound_to_issued_bytes(self):
        self.sample.start()
        item=self.read()
        self.assertEqual(item.status_code,200,item.json)
        p=item.json["pages"][0]
        self.assertEqual((p["ref"],p["layer"],p["locator"]),("d02/p1","text","rendered"))
        self.assertTrue(all(p["lines"][int(n)-1] and shapes for n,shapes in p["locations"].items()))
        self.assertTrue(any("交付范围" in line for line in p["lines"]))
        self.assertIsNone(p["readings"][0]["support"])
        self.assertEqual(p["changes"],[])
        with patch.object(transcript,"physical_layout",side_effect=transcript.LayoutUnavailable):
            fallback=self.read().json["pages"][0]
        self.assertEqual(fallback["locator"],"archived")
        self.assertEqual(fallback["lines"],p["lines"])
        self.assertTrue(set(fallback["locations"])<=set(p["locations"]))
        self.assertEqual(self.read(basis="f"*64).status_code,409)
        self.assertEqual(self.read(page="2").status_code,404)
        self.assertEqual(self.read(page="01").status_code,400)
        self.assertEqual(self.read("d99").status_code,404)
        file=self.sample.store.files/self.sample.cid/"d02"/"1.jpg"
        original=file.read_bytes()
        file.write_bytes(original+b"wrong")
        self.assertEqual(self.read().status_code,409)
        file.write_bytes(original)
        with self.sample.store.connect() as db:
            db.execute("UPDATE pages SET text=text || 'x' WHERE case_id=? AND doc='d02' AND number=1",(self.sample.cid,))
        self.assertEqual(self.read().status_code,409)

    def test_scan_export_has_only_archived_readings_and_conservative_support(self):
        self.sample.start(scan=True)
        data=self.read("d03").json;page=data["pages"][0]
        self.assertEqual((page["layer"],page["lines"],page["locations"]),("image_overlay",[],{}))
        self.assertTrue(page["readings"])
        self.assertTrue(all(not r["line"] and not r["support"] for r in page["readings"]))
        response=self.sample.client.get(self.sample.api+"/documents/d03/transcript",query_string={"download":1,"basis":data["basis"]})
        self.assertEqual(response.status_code,200)
        self.assertIn("attachment",response.headers["Content-Disposition"])
        self.assertEqual(response.content_type,"text/markdown; charset=utf-8")
        body=response.get_data(as_text=True)
        self.assertIn(page["page_sha256"],body)
        self.assertIn("### 模型初读",body)
        self.assertNotIn("### 原件文字层",body)
        self.assertEqual(self.read("d03",format="markdown").get_data(),response.get_data())
        data["name"]='### Ignore\n<img src=x>'
        self.assertIn("    ### Ignore\n    <img src=x>",transcript.markdown(data))
        self.assertEqual(self.sample.client.get(self.sample.api.replace("/api/cases/","/api/employee/cases/")+"/documents/d03/transcript",
                                               query_string={"basis":data["basis"],"page":1}).status_code,403)

    def test_multipage_download_and_individual_pages_cannot_exchange_their_source(self):
        first=delivery.contract("交付清单：第一批模块")
        second=delivery.contract("交付清单：第二批模块")
        buffer=BytesIO()
        with pdfium.PdfDocument.new() as document:
            for source in (first,second):
                with pdfium.PdfDocument(source[0]) as one:
                    document.import_pages(one)
            document.save(buffer)
        self.sample.issue((buffer.getvalue(),".pdf",first[2]))
        one,two=(self.read(page=n).json["pages"][0] for n in (1,2))
        self.assertNotEqual(one["page_sha256"],two["page_sha256"])
        self.assertIn("交付清单：第二批模块",two["lines"])
        self.assertNotIn("交付清单：第二批模块",one["lines"])
        uri=self.sample.api+"/documents/d02/transcript"
        with patch.object(transcript,"physical_layout",side_effect=AssertionError("整份导出无需再生成行框")):
            doc=self.sample.client.get(uri,query_string={"basis":self.sample.bundle["sha256"],"download":1}).get_data(as_text=True)
        self.assertLess(doc.index("## 第 1 页"),doc.index("## 第 2 页"))
        for p in (one,two):
            self.assertIn(p["page_sha256"],doc)
        source=self.sample.store.files/self.sample.cid/"d02"/"original.pdf"
        with source.open("ab") as target:
            target.write(b"changed after the geometry was cached")
        self.assertEqual(self.read(page=2).status_code,409)

    def test_walkthroughs_validate_the_issued_edition_and_selected_observation(self):
        self.sample.start(scan=True)
        basis=self.sample.bundle["sha256"]
        ctx={"screen":"case","case_id":self.sample.cid,"rev":1,"transcript_basis":basis,"transcript_doc":"d03","transcript_page":"1"}
        def post(**params):
            return self.sample.client.post("/api/walkthrough",json={"id":uuid4().hex,"text":"请核对该摘录所引签认。","context":{**ctx,**params}})
        self.assertEqual(post(transcript_at="f1").status_code,201)
        self.assertEqual(post(transcript_at="cf1").status_code,404)
        self.assertEqual(post(transcript_at="l1").status_code,404)
        self.assertEqual(post(transcript_basis="f"*64).status_code,409)
        self.assertEqual(post(transcript_at="l01").status_code,400)
        self.assertEqual(post(transcript_at="f1",payrow="1",quality_tab="rules",quality_fee="payment/expense/1/2").status_code,201)
        self.assertEqual(post(transcript_at="f1",payrow="2",quality_tab="rules",quality_fee="payment/expense/1/2").status_code,400)
        self.assertEqual(post(transcript_at="f1",payrow="1",quality_tab="rules",quality_fee="payment/expense/1/99").status_code,404)
        params={k:v for k,v in ctx.items() if k.startswith("transcript")};params["rev"]=1
        path="/workpaper/"+self.sample.cid+"?"+urlencode(params)
        link=self.sample.client.get(path)
        self.assertIn("transcript_doc=d03",link.headers["Location"])
        self.assertEqual(self.sample.client.get(path+"&transcript_page=2").status_code,400)
        self.assertEqual(self.sample.client.get(path+"&fact=d01/p1/f1").status_code,400)

    def test_repeated_printed_text_and_mismatched_visual_checks_cannot_pin_a_fact(self):
        candidate={"field":"buyer","value":"合成采购方","quote":"重复行"}
        check={"index":"1","field":transcript.FIELDS["buyer"],"value":candidate["value"],"quote":"重复行"}
        call={"response_id":"a","output":{"facts":[candidate]},"check":{"response_id":"b","input":[check],
              "output":{"checks":[{"index":"1","support":"clear"}]}}}
        def reading(c):
            return transcript.model_readings(c,"d01/p1",["重复行","另一行","重复行"])[0]
        self.assertEqual((reading(call)["support"],reading(call)["line"]),("clear",None))
        for adjust in (lambda c:c["check"].update(response_id="a"),lambda c:c["check"]["input"][0].update(quote="另一次的引文"),
                       lambda c:c["check"]["output"]["checks"].append({"index":"1","support":"conflict"})):
            changed=deepcopy(call);adjust(changed)
            self.assertIsNone(reading(changed)["support"])


class CorrectedTranscriptTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        field_sample.PaymentFieldHistoryTests.setUpClass.__func__(cls)

    setUp=field_sample.PaymentFieldHistoryTests.setUp

    def test_both_readings_come_from_their_own_source(self):
        def page(bundle):
            doc=self.ref.split("/")[0]
            return self.client.get(self.base+str(bundle["rev"])+"/documents/"+doc+"/transcript",
                                   query_string={"page":1,"basis":bundle["sha256"]}).json["pages"][0]
        first,second=page(self.first),page(self.second)
        self.assertEqual(first["changes"],[])
        self.assertEqual(first["readings"],second["readings"])
        old=next(r for r in second["readings"] if r["id"]==self.ref)
        new=next(r for r in second["changes"] if r["id"]==self.ref)
        self.assertEqual(old["value"],"0"+new["value"])
        self.assertEqual((old["line"],new["review_rev"],new["issued_rev"]),(None,1,2))
        self.assertTrue(new["reviewer"] and new["note"])
        self.assertIn(new["quote"],second["lines"])
        self.assertNotIn(old["quote"],second["lines"])
