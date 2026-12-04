import io
import json
import unittest
from hashlib import sha256
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import test_payment_mail as fixture
from payment_mail_files import mail_path
from protocol import canonical
from test_payment_service_period_signoff import repack
from verify import verify


class MailLineReviewTests(unittest.TestCase):
    def setUp(self):
        self.t=fixture.PaymentMailTests()
        self.t.setUp()
        self.addCleanup(self.t.doCleanups)

    def issue(self, **kwargs):
        self.t.issue(**kwargs)
        self.root=self.t.api+"/reports/1"
        self.basis=self.t.bundle["sha256"]
        self.f=next(f for f in self.t.bundle["report"]["findings"] if f.get("mail")==self.t.sha)
        self.ref="mail-line/"+self.t.sha+"/b2/l2/a4"

    def source(self, ref=None, **overrides):
        return self.t.client.get(self.root+"/review-sources",query_string={
            "mail_ref":ref or self.ref,"finding":self.f["id"],"basis":self.basis,**overrides})

    def save(self, refs=None, **kwargs):
        return self.t.client.post(self.root+"/review-log",json={
            "finding":self.f["id"],"sha256":self.basis,"expected":0,"key":uuid4().hex,"action":"note",
            "reviewer":"演练财务","note":"请补交安装复验的原始凭证。","sources":[{"ref":s} for s in refs or [self.ref]],**kwargs})

    def sign(self, seq, **kwargs):
        return self.t.client.post(self.t.api+"/signoff",json={"rev":1,"decision":"return","reviewer":"财务签收人",
            "note":"请就邮件核实后补件。","return_target":{"basis":self.basis,"finding":self.f["id"],"mail_entry":seq,**kwargs}})

    def supplement(self, response):
        return self.t.client.post(self.t.employee+"/supplements",data={
            "title":"复验补件","submitter_department":"采购","payment_request":json.dumps(self.t.request),
            "rev":"1","retain":["d01"],"point_replies":json.dumps([response]),"note":"补交复验附件",
            "files":(io.BytesIO(self.t.receipt),"复验.pdf")})

    def test_distinct_versions_attachment_ordinals_nonblank_lines_and_boundaries(self):
        t=self.t
        body="\n".join(["设备和安装须分别核实。"]*40+["","现场联调仍待复验。"])
        t.raw=fixture.email_bytes([("付款依据.pdf",t.invoice),("付款依据.pdf",t.receipt)],alternative=True,body=body)
        t.sha=sha256(t.raw).hexdigest()
        other=fixture.email_bytes([("另一份.pdf",t.invoice)],body="另一项目已验收。")
        self.issue(files=[("交付.eml",t.raw),("另案来信.eml",other)])
        quoted=self.source().json["sources"][0]
        self.assertEqual((quoted["kind"],quoted["quote"],quoted["attachment"]["doc"]),("mail_line","安装须复验。","d02"))
        self.assertEqual(quoted["attachment"]["sha256"],sha256(t.receipt).hexdigest())
        plain="mail-line/"+t.sha+"/b1/l42"
        late=self.source(plain).json["sources"][0]
        self.assertEqual((late["line"],late["quote"]),(42,"现场联调仍待复验。"))
        self.assertNotIn("attachment",late)
        self.assertNotEqual(quoted["text_sha256"],late["text_sha256"])
        sibling=self.source(self.ref[:-1]+"3").json["sources"][0]
        self.assertEqual(sibling["attachment"]["name"],quoted["attachment"]["name"])
        self.assertNotEqual(sibling["attachment"]["sha256"],quoted["attachment"]["sha256"])
        for ref,status in [(plain[:-2]+"41",400),(plain[:-2]+"43",404),(self.ref[:-1]+"2",404),
                           (self.ref.replace("/b2/","/b4/"),404),(self.ref.replace("/l2/","/l0/"),400)]:
            self.assertEqual(self.source(ref).status_code,status,ref)
        second=next(f for f in t.bundle["report"]["findings"] if f["rule"]=="F15" and f["id"]!=self.f["id"])
        other_rule=next(f for f in t.bundle["report"]["findings"] if f["rule"]!="F15")
        for f in (second,other_rule):
            self.assertEqual(self.source(finding=f["id"]).status_code,404)
            self.assertEqual(self.save(finding=f["id"]).status_code,404)
        self.assertEqual(self.source(basis="0"*64).status_code,409)
        self.assertEqual(self.save([plain]*9).status_code,400)
        self.assertEqual(self.save([plain,plain]).status_code,400)
        self.assertEqual(self.save(sources=[{"ref":plain,"quote":"已验收"}]).status_code,400)
        self.assertEqual(self.save(sources=[{"ref":plain,"expense":"payment/expense/1/1"}]).status_code,400)
        key=uuid4().hex
        self.assertEqual(self.save([plain,self.ref],key=key).status_code,201)
        self.assertEqual(self.save([self.ref,plain],key=key).status_code,200)
        self.assertEqual(self.save([plain],key=key).status_code,409)

    def test_signoff_employee_reply_and_next_filing_share_exact_source(self):
        self.issue()
        t=self.t
        r=self.save();self.assertEqual(r.status_code,201,r.json)
        entry=r.json["entries"][0];seq=entry["seq"];source=entry["sources"][0]
        for change in [{"finding":"F15-999"},{"expense":"payment/expense/1/1"},{"mail_entry":True},{"basis":"0"*64}]:
            self.assertEqual(self.sign(seq,**change).status_code,409,change)
        self.assertEqual(self.sign(seq).status_code,200)
        target=t.client.get(t.employee).json["decisions"][0]["return_target"]
        self.assertEqual((target["sources"],target["reviewer"],target["note"]),([source],entry["reviewer"],entry["note"]))
        self.assertNotIn("expense",target)
        self.assertEqual(t.client.get(t.employee+"/reports/1/review-sources").status_code,403)
        r=t.client.get(t.employee+"/payment-mails/"+t.sha,query_string={"rev":"1","part":source["part"],"line":source["line"]})
        self.assertEqual(r.json["passage"]["quote"],source["quote"])
        self.assertEqual(t.client.get(t.employee+"/documents/d02/pages/1?return_rev=1&return_line=2").status_code,404)
        seal=t.client.get(self.root).json["payment_signoff"]["sha256"]
        for fmt in ("html","md"):
            text=t.client.get(self.root+"/inspection-report",query_string={"basis":self.basis,"signoff":seal,"format":fmt}).get_data(as_text=True)
            self.assertIn("需核实的付款邮件",text);self.assertIn(source["quote"],text);self.assertIn("mail_ref=",text)
            self.assertIn("第 4 项",text)
        link=t.client.get("/workpaper/"+t.case,query_string={"rev":"1","mail_finding":self.f["id"],"mail_ref":self.ref})
        self.assertEqual(link.status_code,302)
        self.assertEqual(parse_qs(urlparse(link.location).fragment.split("?",1)[1])["mail_ref"],[self.ref])
        self.assertEqual(self.save().status_code,409)
        wrong={"entry":seq,"note":"补交复验单","attachment":{"doc":"d02","sha256":sha256(t.invoice).hexdigest()}}
        self.assertEqual(self.supplement(wrong).status_code,400)
        reply={**wrong,"attachment":{"doc":"d02","sha256":sha256(t.receipt).hexdigest()}}
        self.assertEqual(self.supplement({**reply,"entry":seq+1}).status_code,400)
        filing=self.supplement(reply);self.assertEqual(filing.status_code,202,filing.json)
        child=filing.json["id"];t.worker.run(t.store.claim())
        detail=t.client.get("/api/employee/cases/"+child).json
        self.assertEqual(detail["submitted_mail_question"],target)
        self.assertEqual(detail["supplement_of"]["point_replies"],[reply])
        child_root="/api/cases/"+child+"/reports/1"
        report=t.client.get(child_root).json["report"]
        self.assertEqual(report["supplement"]["mail_followup"],target)
        self.assertNotIn("expense_followup",report["supplement"])
        check=next(f for f in report["findings"] if f["rule"]=="F15")
        self.assertEqual(check["status"],"risk")
        self.assertEqual(t.client.get(child_root+"/review-sources",query_string={
            "finding":check["id"],"basis":t.client.get(child_root).json["sha256"],"mail_ref":self.ref}).status_code,404)
        for path,cid in [(self.root,t.case),(child_root,child)]:
            with t.client.get(path+"/bundle") as response:
                self.assertEqual(response.status_code,200,response.json)
                self.assertEqual(verify(io.BytesIO(response.data))[:2],(cid,1))

    def test_review_reopen_and_general_note_keep_their_distinct_meaning(self):
        self.issue()
        review=self.save(action="review")
        self.assertEqual(review.status_code,201)
        seq=review.json["entries"][0]["seq"]
        self.assertEqual(review.json["states"][self.f["id"]]["action"],"review")
        self.assertEqual(self.t.client.get(self.root).json["report"]["findings"],self.t.bundle["report"]["findings"])
        reopened=self.save(action="reopen",expected=seq)
        self.assertEqual(reopened.status_code,201)
        self.assertEqual(self.sign(reopened.json["entries"][0]["seq"]).status_code,409)
        general=self.save(sources=[])
        self.assertEqual(general.status_code,201)
        self.assertEqual(self.sign(general.json["entries"][0]["seq"]).status_code,409)
        path="/workpaper/"+self.t.case
        clean={"mail_finding":self.f["id"],"rev":"1","mail_ref":self.ref}
        for extra in ({"payrow":"1"},{"rev":"0"},{"mail_finding":"F14-1"},{"mail_ref":"invalid"}):
            self.assertEqual(self.t.client.get(path,query_string={**clean,**extra}).status_code,400)
        self.assertEqual(self.sign(seq).status_code,200)

    def test_both_originals_required_and_rehashed_forgery_is_detected(self):
        self.issue()
        t=self.t;folder=t.store.files/t.case
        leaf=folder/"d02"/"original.pdf"
        leaf.write_bytes(t.invoice)
        self.assertEqual(self.source().status_code,409);self.assertEqual(self.save().status_code,409)
        leaf.write_bytes(t.receipt)
        path=mail_path(folder,t.sha);path.write_bytes(t.raw+b"changed")
        self.assertEqual(self.source().status_code,409);self.assertEqual(self.save().status_code,409)
        path.write_bytes(t.raw)
        seq=self.save().json["entries"][0]["seq"]
        self.assertEqual(self.sign(seq).status_code,200)
        with t.client.get(self.root+"/bundle") as response:
            archive=io.BytesIO(response.data)
        def forge(files,report,journal):
            log=json.loads(files["review/entries.json"]);target=journal["decisions"][0]["return_target"]
            log["entries"][0]["sources"][0]["quote"]="已完成复验"
            target["sources"][0]["quote"]="已完成复验"
            log["return_target_sha256"]=sha256(canonical(target).encode()).hexdigest()
            files["review/entries.json"]=canonical(log).encode()
            journal["decisions"][0]["review_log_hash"]=sha256(files["review/entries.json"]).hexdigest()
        with self.assertRaisesRegex(ValueError,"引文|原文"):
            verify(repack(archive,forge))
        path.write_bytes(t.raw+b"changed")
        self.assertEqual(t.client.get(self.root+"/bundle").status_code,409)
