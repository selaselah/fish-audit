import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from PIL import Image

from backup import restore, snapshot, verify_snapshot
from main import create_app
from storage import Store


class ManualContractReview(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.store=Store(self.root/"source")
        self.worker=Mock()
        env=patch.dict(os.environ,{"AUDIT_ACCESS_MODE":"local","OPENAI_API_KEY":""})
        env.start();self.addCleanup(env.stop)
        self.client=create_app(self.store,self.worker).test_client()

    def create(self,title="合成演练 · 服务协议",**more):
        return self.client.post("/api/contract-reviews",headers={"Idempotency-Key":"contract-review-test"},
            data={"title":title,"submitter_name":"登记员","reference":"HT-021","counterparty":"演练乙方",
                  "files":(io.BytesIO(b"%PDF-1.4 synthetic"),"服务协议.pdf"),**more})

    def test_manual_intake_signoff_and_verified_restore_without_a_model(self):
        reply=self.create()
        self.assertEqual(reply.status_code,201,reply.json)
        cid=reply.json["id"];base="/api/contract-reviews/"+cid
        self.assertEqual(self.create().json["id"],cid)
        self.assertEqual(self.create(title="另一份").status_code,409)
        self.assertEqual(self.create(payment_request="{}").status_code,400)
        self.assertEqual(self.client.get("/api/contract-reviews?q=HT-021&status=approve").json["total"],1)
        policy = self.client.get(base).json
        self.assertTrue(policy["automatic"])
        self.assertEqual((policy["reviewer"],policy["registration_policy"]),("系统","contract-registration-pass/v1"))
        self.assertEqual(self.client.get("/api/inbox").json["total"],0)
        self.assertEqual(self.client.get("/api/cases/"+cid).status_code,404)
        self.assertIsNone(self.store.claim())
        self.worker.wakeup.set.assert_not_called()
        detail=self.client.get(base).json
        doc=detail["documents"][0]
        self.assertTrue(detail["can_review"] and doc["preview"])
        source=self.client.get(base+"/documents/d01?view=1",headers={"Range":"bytes=0-3"})
        self.assertEqual((source.status_code,source.data,source.mimetype),(206,b"%PDF","application/pdf"))
        source.close()
        decision={"decision":"return","reviewer":"赵复核","document":"d01","sha256":doc["sha256"],
                  "location":"第 2 条","note":"请补清服务期限。"}
        self.assertEqual(self.client.post(base+"/decision",json={**decision,"sha256":"0"*64}).status_code,409)
        existing=self.store.root/"contracts"/cid/"d01"/"original.pdf"
        original=existing.read_bytes()
        existing.write_bytes(b"changed")
        self.assertEqual(self.client.post(base+"/decision",json=decision).status_code,409)
        existing.write_bytes(original)
        signed=self.client.post(base+"/decision",json=decision)
        self.assertEqual(signed.status_code,200,signed.json)
        self.assertEqual(self.client.post(base+"/decision",json=decision).json,signed.json)
        self.assertEqual(self.client.post(base+"/decision",json={**decision,"decision":"approve"}).status_code,409)
        self.assertEqual(self.client.get("/api/contract-reviews?status=return").json["total"],1)
        final=self.client.get(base).json
        self.assertFalse(final["can_review"])
        self.assertEqual(final["basis"],{"document":"d01","sha256":doc["sha256"],"location":"第 2 条"})
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM model_requests").fetchone()[0],0)
        snapshot(self.store.root,self.root/"snapshot")
        verify_snapshot(self.root/"snapshot")
        restore(self.root/"snapshot",self.root/"restored")
        restored=create_app(Store(self.root/"restored"),self.worker).test_client()
        self.assertEqual(restored.get(base).json,final)
        result=restored.get(base+"/documents/d01")
        self.assertEqual(result.data,original);result.close()

    def test_pdf_preview_is_paged_from_the_verified_original(self):
        pdf=io.BytesIO()
        first=Image.new("RGB",(32,80),"white")
        first.save(pdf,format="PDF",save_all=True,append_images=[Image.new("RGB",(80,32),"black")])
        pdf.seek(0)
        cid=self.create(files=(pdf,"两页合同.pdf")).json["id"]
        base="/api/contract-reviews/"+cid
        checksum=self.client.get(base).json["documents"][0]["sha256"]
        for n,wide in ((1,False),(2,True)):
            reply=self.client.get(base+f"/documents/d01/pages/{n}")
            self.assertEqual((reply.status_code,reply.mimetype),(200,"image/jpeg"))
            self.assertEqual(reply.headers["X-Original-SHA256"],checksum)
            self.assertEqual(reply.headers["X-Document-Pages"],"2")
            with Image.open(io.BytesIO(reply.data)) as page:
                self.assertEqual(page.width>page.height,wide)
        self.assertEqual(self.client.get(base+"/documents/d01/pages/3").status_code,404)
        (self.store.root/"contracts"/cid/"d01"/"original.pdf").write_bytes(b"changed")
        self.assertEqual(self.client.get(base+"/documents/d01/pages/1").status_code,409)
        self.assertIsNone(self.store.claim())
