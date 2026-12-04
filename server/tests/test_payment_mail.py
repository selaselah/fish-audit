import io
import json
import os
import unittest
import zipfile
from email.message import EmailMessage
from email.policy import SMTP
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from capacity import storage_bytes
from jobs import Worker
from main import create_app
import payment_mail_files as mails
from storage import Store
from test_payment_service_period_signoff import original, repack
from verify import verify


def email_bytes(attachments, *, alternative=False, body="设备已交付，安装须复验。"):
    msg=EmailMessage()
    msg["Subject"]="设备交付及联调凭据"
    msg.set_content(body,charset="utf-8")
    if alternative:
        msg.add_alternative("<p>设备已交付。</p><script>irrelevant()</script><p>安装须复验。</p>",subtype="html",charset="utf-8")
        msg.set_boundary("text-versions")
    for name, data in attachments:
        msg.add_attachment(data,maintype="application",subtype="octet-stream",filename=name)
    if attachments:
        msg.set_boundary("signed-materials")
    return msg.as_bytes(policy=SMTP)


class PaymentMailTests(unittest.TestCase):
    def setUp(self):
        temp=TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        env=patch.dict(os.environ,{"OPENAI_API_KEY":"offline-mail-fixture","AUDIT_ACCESS_MODE":"local"})
        env.start();self.addCleanup(env.stop)
        self.store=Store(Path(temp.name))
        def extract(_path):
            out={"quality":"readable","facts":[]}
            return out, {"model":"fixture","output":out}
        self.worker=Worker(self.store,extract,lambda g,f:([],{"model":"fixture","output":{"followups":[]}}))
        self.client=create_app(self.store,self.worker).test_client()
        self.invoice=original([{"quote":"演练设备付款依据"}],False)
        self.receipt=original([{"quote":"安装待现场联调复验"}],False)
        self.raw=email_bytes([("付款依据.pdf",self.invoice),("付款依据.pdf",self.receipt)],alternative=True)
        self.sha=sha256(self.raw).hexdigest()
        self.request={"payer":"演练采购方","currency":"CNY","total":"100","recipients":[{"name":"演练服务方","amount":"100"}]}

    def submit(self, raw=None, *, files=None, url="/api/employee/payment-requests", keep=None, key=None):
        data={"title":"演练设备款","submitter_department":"采购","payment_request":json.dumps(self.request)}
        data["files"]=[(io.BytesIO(data),name) for name,data in (files or [("交付.eml",self.raw if raw is None else raw)])]
        if keep is not None:
            data.update(rev="1",retain=keep)
        if "/employee/" not in url:
            data["submitter_name"]="演练财务"
        return self.client.post(url,data=data,headers={"Idempotency-Key":key} if key else {})

    def issue(self, **upload):
        reply=self.submit(**upload)
        self.assertEqual(reply.status_code,202,reply.json)
        self.case=reply.json["id"]
        self.api="/api/cases/"+self.case
        self.employee="/api/employee/cases/"+self.case
        self.worker.run(self.store.claim())
        self.bundle=self.client.get(self.api+"/reports/1").json

    def review(self):
        return self.client.post(self.api+"/signoff",json={"rev":1,"decision":"return","reviewer":"演练财务","note":"请补交现场复验原件。"})

    def test_preview_is_transient_ordinals_survive_idempotent_upload_and_employee_is_scoped(self):
        url="/api/employee/payment-mails/preview"
        preview=self.client.post(url,data={"file":(io.BytesIO(self.raw),"交付.eml")})
        self.assertEqual(preview.status_code,200,preview.json)
        self.assertEqual([(a["part"],a["name"]) for a in preview.json["attachments"]],[("3","付款依据.pdf"),("4","付款依据.pdf")])
        self.assertFalse(list(self.store.files.iterdir()))
        key="employee-mail-deduplication"
        first=self.submit(key=key)
        self.assertEqual(first.status_code,202)
        self.assertEqual(self.submit(key=key).json,first.json)
        cid=first.json["id"]
        self.assertEqual(len(list(self.store.files.iterdir())),1)
        with self.store.connect() as db:
            self.assertEqual(storage_bytes(db,"local"),len(self.invoice)+len(self.receipt)+len(self.raw))
        url="/api/employee/cases/"+cid+"/payment-mails/"+self.sha
        reply=self.client.get(url,query_string={"part":2})
        self.assertEqual(reply.json["passage"]["lines"],["设备已交付。","安装须复验。"])
        for part,data in [(3,self.invoice),(4,self.receipt)]:
            with self.client.get(url,query_string={"attachment":part}) as r:
                self.assertEqual(r.data,data)
                self.assertEqual(r.headers["X-Original-SHA256"],sha256(data).hexdigest())
        with self.client.get(url+"?download=1") as r:
            self.assertEqual(r.data,self.raw)
        for query, code in [("part=1&line=9000",404),("part=4",404),("attachment=2",404),("download=1&line=1",400),("line=1",400),("part=1&part=2",400)]:
            self.assertEqual(self.client.get(url+"?"+query).status_code,code,query)
        foreign=self.submit(url="/api/payment-requests").json["id"]
        self.assertEqual(self.client.get(url.replace(cid,foreign)).status_code,404)
        self.assertEqual(self.client.get("/api/employee/cases/"+cid+"/reports/1").status_code,403)

    def test_unsupported_members_and_expanded_limit_roll_back_whole_submission(self):
        for raw, status in [(email_bytes([]),400),(email_bytes([("附件.zip",b"archive")]),415),
                            (email_bytes([("空.pdf",b"")]),400),(email_bytes([("凭据.pdf",b"x")]*13),400)]:
            response=self.submit(files=[("先上传.pdf",self.invoice),("凭据.eml",raw)])
            self.assertEqual(response.status_code,status,response.json)
            self.assertFalse(list(self.store.files.iterdir()))
        repeat=self.submit(files=[("凭据.eml",self.raw),("凭据.eml",self.raw)])
        self.assertEqual(repeat.status_code,409)
        self.assertFalse(list(self.store.files.iterdir()))

    def test_correspondence_is_review_only_and_tampered_envelope_blocks_decisions_and_reports(self):
        self.issue()
        report=self.bundle["report"]
        check,=[f for f in report["findings"] if f["rule"]=="F15"]
        self.assertEqual((check["mail"],check["status"],check["scope"]),(self.sha,"risk",["d01","d02"]))
        self.assertTrue(report["result"]["human_required"])
        url=self.api+"/reports/1/inspection-report?basis="+self.bundle["sha256"]
        text=self.client.get(url+"&format=md").get_data(as_text=True)
        self.assertIn("安装须复验。",text)
        self.assertIn("source_mail="+self.sha,text)
        address="/workpaper/"+self.case
        jump=self.client.get(address,query_string={"rev":1,"source_mail":self.sha})
        self.assertEqual(jump.status_code,302)
        self.assertIn("source_mail="+self.sha,jump.location)
        for query in [f"source_mail={self.sha}", "rev=1&source_mail=invalid",f"rev=1&source_mail={self.sha}&payrow=1"]:
            self.assertEqual(self.client.get(address+"?"+query).status_code,400)
        path=mails.mail_path(self.store.files/self.case,self.sha)
        path.write_bytes(self.raw+b"changed")
        for target in [url,self.api+"/reports/1/bundle",self.employee+"/payment-mails/"+self.sha+"?rev=1",self.employee+"/documents/d02/original"]:
            self.assertEqual(self.client.get(target).status_code,409,target)
        self.assertEqual(self.review().status_code,409)
        self.assertEqual(self.store.detail(self.case)["decisions"],[])
        path.write_bytes(self.raw)
        self.assertEqual(self.review().status_code,200)
        with self.client.get(self.employee+"/payment-mails/"+self.sha+"?rev=1&attachment=4") as r:
            self.assertEqual(r.data,self.receipt)

    def test_same_name_and_retained_subset_reconstruct_current_and_returned_originals(self):
        self.issue()
        self.assertEqual(self.review().status_code,200)
        replacement=email_bytes([("付款依据.pdf",self.invoice)],body="本次另附复验资料。")
        new_sha=sha256(replacement).hexdigest()
        r=self.submit(replacement,url=self.employee+"/supplements",keep=["d02"])
        self.assertEqual(r.status_code,202,r.json)
        child=r.json["id"];self.worker.run(self.store.claim())
        path="/api/cases/"+child
        docs=self.store.documents(child)
        self.assertEqual([(d["id"],d["mail_source"]["sha256"],d["mail_source"]["part"]) for d in docs],[("d01",self.sha,"4"),("d02",new_sha,"2")])
        members=self.client.get(path+"/payment-mails/"+self.sha+"?rev=1").json["attachments"]
        self.assertEqual([s.get("doc") for s in members],[None,"d01"])
        self.assertEqual(self.client.get(path+"/payment-mails/"+self.sha+"?attachment=3").status_code,404)
        with self.client.get(path+"/reports/1/bundle") as response:
            self.assertEqual(response.status_code,200,response.json)
            archive=io.BytesIO(response.data)
        with zipfile.ZipFile(archive) as z:
            self.assertEqual(z.read("mail-originals/"+new_sha+".eml"),replacement)
            for prefix in ("","supplement/"):
                self.assertEqual(z.read(prefix+"mail-originals/"+self.sha+".eml"),self.raw)
        self.assertEqual(verify(archive)[:2],(child,1))
        def move_part(files,report,journal):
            for docs in [report["graph"]["documents"],journal["documents"]]:
                docs[0]["mail_source"]["part"]="3"
        def change_quote(files,report,journal):
            report["graph"]["payment_mail"]["messages"][0]["bodies"][0]["excerpt"][1]="已验收通过。"
        def strip_original(files,report,journal):
            del files["supplement/mail-originals/"+self.sha+".eml"]
        for mutation in (move_part,change_quote,strip_original):
            with self.subTest(mutation=mutation.__name__),self.assertRaisesRegex(ValueError,"邮件|沿用"):
                verify(repack(archive,mutation))
