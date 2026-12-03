import hashlib
import io
import json
import os
import shutil
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import Mock, patch
from xml.etree import ElementTree
from zipfile import ZipFile

import pypdfium2 as pdfium

import reimbursement_office as office
import reimbursements
from config import CaseError
from main import create_app
from original_preview import read_page
from package_original import mail_entries
from storage import Store


FIXTURES = Path(__file__).parent/"fixtures"
WORD = (FIXTURES/"acceptance-minutes.docx").read_bytes()
SLIDES = (FIXTURES/"acceptance-slides.pptx").read_bytes()
QUOTE = "第二条　安装未通过，整改后复验。"
HAS_OFFICE = os.getenv("SOFFICE_BIN") or shutil.which("soffice")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def slide_order(sequence):
    output=io.BytesIO()
    with ZipFile(io.BytesIO(SLIDES)) as origin, ZipFile(output,"w") as new:
        for file in origin.infolist():
            body=origin.read(file)
            if file.filename=="ppt/presentation.xml":
                root=ElementTree.fromstring(body)
                listing=root.find("{*}sldIdLst")
                listing[:]=[listing[x-1] for x in sequence]
                body=ElementTree.tostring(root,encoding="utf-8")
            new.writestr(file,body)
    return output.getvalue()


class OfficeSources(unittest.TestCase):
    def test_type_detection_and_unnamed_email_attachments(self):
        for raw,ext in ((SLIDES,".docx"),(WORD,".pptx"),((FIXTURES/"legacy-expense.xls").read_bytes(),".ppt"),
                        (b"not an office document",".doc"),(slide_order([1,1,3]),".pptx")):
            with self.subTest(ext=ext), self.assertRaises(CaseError):
                office.native_layout(raw,ext)
        msg=EmailMessage()
        msg.set_content("验收附件")
        msg.add_attachment(SLIDES,maintype="application",subtype="vnd.openxmlformats-officedocument.presentationml.presentation")
        _,parts=mail_entries(msg.as_bytes())
        self.assertEqual((parts[-1].kind,parts[-1].ext),("slides",".pptx"))

    def test_previous_database_adds_optional_layout_without_changing_receipt_bytes(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.row_factory=sqlite3.Row
            db.execute("""CREATE TABLE reimbursement_page_proofs(batch,doc,part,page,sha256,original_sha256,pages,jpeg,
                       PRIMARY KEY(batch,doc,part,page,sha256))""")
            db.execute("INSERT INTO reimbursement_page_proofs VALUES('old','d01','',2,'page','original',2,?)",(b"archived",))
            reimbursements.install(db)
            reimbursements.install(db)
            self.assertEqual(tuple(db.execute("SELECT office_layout,jpeg FROM reimbursement_page_proofs").fetchone()),(None,b"archived"))

    def test_conversion_of_identical_verified_bytes_is_shared_and_failure_can_retry(self):
        data=b"isolated-render-cache"
        started=threading.Event()
        finish=threading.Event()
        result=office.Layout(b"rendered","word",(),"none")
        def render(*_):
            started.set()
            self.assertTrue(finish.wait(4))
            return result
        with patch.object(office,"render_pdf",side_effect=render) as convert, ThreadPoolExecutor(max_workers=4) as pool:
            futures=[pool.submit(office.layout,data,".docx") for _ in range(4)]
            self.assertTrue(started.wait(4))
            finish.set()
            self.assertTrue(all(f.result() is result for f in futures))
            self.assertEqual(convert.call_count,1)
        with patch.object(office,"render_pdf",side_effect=[CaseError("retry"),result]) as convert:
            with self.assertRaises(CaseError):
                office.layout(b"retry fixture",".ppt")
            self.assertIs(office.layout(b"retry fixture",".ppt"),result)
            self.assertEqual(convert.call_count,2)

    @unittest.skipUnless(HAS_OFFICE,"LibreOffice unavailable")
    def test_modern_and_binary_office_keep_page_order_visibility_and_chinese_clauses(self):
        for ext in (".docx",".doc",".pptx",".ppt"):
            name="acceptance-minutes" if ext in office.WORD else "acceptance-slides"
            raw=(FIXTURES/(name+ext)).read_bytes()
            with self.subTest(ext=ext):
                second=read_page(io.BytesIO(raw),ext,2)
                if ext in office.WORD:
                    self.assertEqual(second.count,2)
                    self.assertEqual(second.office["reviews"],"comments" if ext==".docx" else "unknown")
                    region=next(x["region"] for x in second.office["lines"] if x["text"]==QUOTE)
                    self.assertEqual(second.proof(region)["printed_text"],QUOTE)
                    self.assertNotIn("printed_text",second.proof([0,0,10000,10000]))
                else:
                    self.assertEqual((second.count,second.office["visibility"]),(3,"hidden" if ext==".pptx" else "unknown"))
                with self.assertRaises(CaseError):
                    read_page(io.BytesIO(raw),ext,second.count+1)
        reordered=office.layout(slide_order([3,1,2]),".pptx")
        self.assertEqual(reordered.visibility,("shown","shown","hidden"))
        bodies=[]
        with pdfium.PdfDocument(reordered.pdf) as document:
            for page in document:
                with closing(page),closing(page.get_textpage()) as text:
                    bodies.append(text.get_text_bounded())
        for text,phrase in zip(bodies,("安装未通过","设备进场登记","安装验收通过")):
            self.assertIn(phrase,text)
            self.assertNotIn("内部排练用",text)

    @unittest.skipUnless(HAS_OFFICE,"LibreOffice unavailable")
    def test_archived_clause_and_hidden_slide_remain_with_fee_and_submission(self):
        archive=io.BytesIO()
        with ZipFile(archive,"w") as bundle:
            bundle.writestr("安装复验.pptx",SLIDES)
        mail=EmailMessage()
        mail.set_content("参见验收会议资料。")
        mail.add_attachment(archive.getvalue(),maintype="application",subtype="zip",filename="会议资料.zip")
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ,{"AUDIT_ACCESS_MODE":"local","AUDIT_PUBLIC_ORIGIN":""}):
            store=Store(Path(tmp)/"data")
            app=create_app(store,Mock())
            staff,finance,other=(app.test_client() for _ in range(3))
            lines=[{"description":"设备款","amount":"320","spent_on":"2026-12-02","evidence":["new/d02"]},
                   {"description":"安装费","amount":"18","spent_on":"2026-12-02","evidence":["new/d01","new/d02"]}]
            submitted=staff.post("/api/reimbursements/mine",data={"title":"安装复验","department":"实施组","lines":json.dumps(lines),
                                 "files":[(io.BytesIO(WORD),"复验纪要.docx"),(io.BytesIO(mail.as_bytes()),"验收会议.eml")]})
            self.assertEqual(submitted.status_code,201,submitted.json)
            mine,review=("/api/reimbursements/"+portal+"/"+submitted.json["id"] for portal in ("mine","review"))
            word,email=staff.get(mine).json["documents"]
            path="/documents/"+word["ref"]+"/pages/2"
            page=finance.get(review+path)
            self.assertEqual(page.status_code,200)
            self.assertEqual(page.headers["X-Original-SHA256"],digest(WORD))
            pg_hash=digest(page.data)
            query="?basis="+pg_hash
            reading=finance.get(review+path+query+"&text=1").json
            self.assertEqual(reading["office"],json.loads(page.headers["X-Office-Page"]))
            selected=next(x["region"] for x in reading["lines"] if x["text"]==QUOTE)
            point={"document":word["ref"],"page":2,"page_sha256":pg_hash,"region":selected}
            returned={"action":"return","line":2,"version":1,"source":point,"note":"请补第二条所需复验记录"}
            self.assertEqual(finance.post(review+"/decision",json={**returned,"line":1}).status_code,400)
            self.assertEqual(finance.post(review+"/decision",json={**returned,"source":{**point,"printed_text":"错误摘录"}}).status_code,400)
            self.assertEqual(finance.post(review+"/decision",json=returned).status_code,200)
            receipt=path+query+"&row=2&receipt=1&region="+",".join(map(str,selected))
            sealed=staff.get(mine).json["history"][-1]["source"]
            self.assertEqual(sealed["visual"]["printed_text"],QUOTE)
            for line in lines:
                line["evidence"]=[ref.replace("new/d01",word["ref"]).replace("new/d02",email["ref"]) for ref in line["evidence"]]
            self.assertEqual(staff.post(mine+"/resubmit",data={"version":"1","department":"实施组","title":"会议资料","lines":json.dumps(lines)},
                                        content_type="multipart/form-data").status_code,201)
            slide_path="/documents/"+email["ref"]+"/members/2.1/pages/2"
            slide=finance.get(review+slide_path)
            self.assertEqual(json.loads(slide.headers["X-Office-Page"])["visibility"],"hidden")
            point={"document":email["ref"],"part":"2.1","page":2,"page_sha256":digest(slide.data)}
            self.assertEqual(finance.post(review+"/decision",json={**returned,"version":2,"source":point}).status_code,200)
            history=staff.get(mine).json["history"]
            self.assertEqual(history[1]["source"],sealed)
            filed=history[-1]["source"]
            self.assertEqual([m["sha256"] for m in filed["members"]],[digest(archive.getvalue()),digest(SLIDES)])
            self.assertEqual(filed["visual"]["office"]["visibility"],"hidden")
            context={"screen":"reimbursements","portal":"mine","claim_id":submitted.json["id"],"version":"2","row":"2",
                     "source":email["ref"],"part":"2.1","page":"2","page_sha256":digest(slide.data)}
            feedback={"id":"a"*32,"text":"该页是隐藏草稿。","context":context}
            self.assertEqual(staff.post("/api/walkthrough",json={**feedback,"context":{**context,"slide_visibility":"shown"}}).status_code,409)
            recorded=staff.post("/api/walkthrough",json=feedback)
            self.assertEqual(recorded.status_code,201,recorded.json)
            self.assertEqual(recorded.json["note"]["context"],{**context,"office_kind":"slides","slide_visibility":"hidden"})
            slide_receipt=slide_path+"?basis="+digest(slide.data)+"&row=2&receipt=2"
            with patch.object(office,"layout",side_effect=AssertionError("signed receipt must survive a renderer change")):
                self.assertEqual(staff.get(mine+receipt+"&text=1").json,reading)
                self.assertEqual(staff.get(mine+receipt+"&crop=1").mimetype,"image/png")
                self.assertEqual(staff.get(mine+slide_receipt).data,slide.data)
                self.assertEqual(staff.get(mine+slide_receipt.replace("row=2","row=1")).status_code,404)
                self.assertEqual(other.get(mine+receipt+"&text=1").status_code,404)
                self.assertEqual(other.get(mine+slide_receipt).status_code,404)
                with store.connect(write=True) as db:
                    meta=db.execute("SELECT office_layout FROM reimbursement_page_proofs WHERE doc='d01'").fetchone()[0]
                    db.execute("UPDATE reimbursement_page_proofs SET office_layout=? WHERE doc='d01'",(meta.replace("整改后复验","整改已完成"),))
                self.assertEqual(staff.get(mine+receipt+"&text=1").status_code,409)
                (store.root/"reimbursements"/email["ref"]/"original.eml").write_bytes(b"changed")
                self.assertEqual(staff.get(mine+slide_receipt).status_code,409)
            self.assertIsNone(store.claim())
