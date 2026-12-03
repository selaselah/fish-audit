import hashlib
import io
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from zipfile import ZIP_BZIP2, ZIP_DEFLATED, ZipFile

from PIL import Image

from config import CaseError
from claim_sources import snapshot
from main import create_app
from original_preview import read_page
from package_fixture import package_files
from package_original import describe, resolve
from storage import Store


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


class PackageOriginals(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.mail,self.zip,self.pdf,self.book = package_files()

    def original(self, raw, ext):
        p = self.root/("fixture"+ext)
        p.write_bytes(raw)
        return {"name":"合成附件"+ext,"ext":ext,"sha256":digest(raw)},p

    def test_nested_pdf_region_and_oriented_phone_photo(self):
        doc,path=self.original(self.mail,".eml")
        with io.BytesIO(self.pdf) as stream:
            preview=read_page(stream,".pdf",2)
        point={"document":"a"*32+"/d01","part":"3.2","page":2,"page_sha256":preview.sha256,"region":[0,0,5000,10000]}
        sealed=snapshot(doc,path,point,signing=True)
        self.assertEqual([m["sha256"] for m in sealed["members"]],[digest(self.zip),digest(self.pdf)])
        self.assertEqual(sealed["visual"],preview.proof(point["region"]))
        with self.assertRaises(CaseError):
            snapshot(doc,path,{**point,"part":"3.3"})
        photo=Image.new("RGB",(120,60),"white")
        photo.paste((0,50,180),(0,0,60,60))
        exif=photo.getexif();exif[274]=6
        output=io.BytesIO();photo.save(output,"JPEG",exif=exif)
        jpg,jpath=self.original(output.getvalue(),".jpg")
        preview=read_page(io.BytesIO(output.getvalue()),".jpg",1)
        full=snapshot(jpg,jpath,{"document":point["document"],"page":1,"page_sha256":preview.sha256})
        self.assertEqual(full["visual"],{"format":"claim-visual-page/v1","width":60,"height":120,"pages":1})
        box,pixels=preview.crop([0,0,10000,5000])
        with pixels:
            self.assertEqual(box,(0,0,60,60))
            self.assertGreater(pixels.getpixel((30,30))[2],150)
            self.assertLess(pixels.getpixel((30,30))[0],20)

    @unittest.skipUnless(shutil.which("sips"),"Apple HEIC converter unavailable")
    def test_heic_photo_renders_a_verifiable_page(self):
        png,heic=self.root/"photo.png",self.root/"photo.heic"
        Image.new("RGB",(96,72),"#a9c6d6").save(png)
        subprocess.run(["sips","-s","format","heic",str(png),"--out",str(heic)],check=True,capture_output=True)
        doc,path=self.original(heic.read_bytes(),".heic")
        with path.open("rb") as stream:
            view=read_page(stream,doc["ext"],1)
        point={"document":"c"*32+"/d01","page":1,"page_sha256":view.sha256,"region":[2500,2500,7500,7500]}
        proof=snapshot(doc,path,point,signing=True)["visual"]
        self.assertEqual((proof["width"],proof["height"],proof["pixel_box"]),(96,72,[24,18,72,54]))

    def test_mail_headers_decoded_body_and_byte_exact_nested_originals(self):
        doc,p = self.original(self.mail,".eml")
        listing = describe(resolve(doc,p),doc["sha256"])
        self.assertEqual(dict(listing["headers"])["Subject"],"现场验收与安装费用")
        self.assertEqual([e["kind"] for e in listing["entries"]],["body","body","zip"])
        self.assertEqual(resolve(doc,p,"1").body(2)["quote"],"安装费待项目负责人签收后结算。")
        html = resolve(doc,p,"2").body(2)
        self.assertEqual((html["html"],html["lines"]),(True,["现场验收","安装费待签收。"]))
        item = resolve(doc,p,"3.2")
        self.assertEqual(item.raw,self.pdf)
        self.assertEqual([m["sha256"] for m in item.chain],[digest(self.zip),digest(self.pdf)])
        self.assertEqual(resolve(doc,p,"3.3").raw,self.book)
        self.assertEqual(resolve(doc,p,"3.4").raw.decode(),"第一份")
        self.assertEqual(resolve(doc,p,"3.5").raw.decode(),"第二份")
        for part in ("0","1.0","01","3.2.1.2","3.1","3.6"):
            with self.subTest(part=part),self.assertRaises(CaseError):
                resolve(doc,p,part)

    def test_forwarded_message_preserves_original_headers_and_terminal_bytes(self):
        inner = (b"From: sender@example.invalid\r\nSubject: exact\r\n\t folded value\r\n"
                 b"Content-Type: text/plain; charset=gb18030\r\nContent-Transfer-Encoding: 8bit\r\n\r\n"+
                 "验收通过\r\n".encode("gb18030"))
        outer = (b"From: a@example.invalid\r\nContent-Type: multipart/mixed; boundary=finance\r\n\r\n"
                 b"--finance\r\nContent-Type: message/rfc822\r\nContent-Disposition: attachment; filename=proof.eml\r\n\r\n"+
                 inner+b"\r\n--finance--\r\n")
        doc,p = self.original(outer,".eml")
        self.assertEqual(resolve(doc,p,"1").raw,inner)
        self.assertEqual(resolve(doc,p,"1.1").body(1)["quote"],"验收通过")
        bare = b"From: a@example.invalid\nContent-Type: text/plain; charset=unknown-mail-encoding\n\nabc"
        doc,p = self.original(bare,".eml")
        with self.assertRaises(CaseError):
            resolve(doc,p,"1").body(1)
        self.assertEqual(resolve(doc,p,"1").raw,b"abc")

    def test_zip_root_pagination_and_unreadable_catalog(self):
        doc,p = self.original(self.zip,".zip")
        listing = describe(resolve(doc,p),doc["sha256"])
        self.assertEqual(listing["entries"][0]["blocked"],"目录")
        self.assertEqual(listing["entries"][1]["name"],"验收/签收单.pdf")
        self.assertEqual(resolve(doc,p,"2").raw,self.pdf)
        folder = io.BytesIO()
        with ZipFile(folder,"w",ZIP_DEFLATED) as out:
            out.writestr("意见.eml",b"Subject: sample\nContent-Type: text/plain; charset=utf-8\n\n"+
                         "\n".join(f"第 {i} 行" for i in range(1,87)).encode())
        doc,p = self.original(folder.getvalue(),".zip")
        body = resolve(doc,p,"1.1").body(82)
        self.assertEqual((body["first"],body["total"],body["quote"]),(81,86,"第 82 行"))
        doc,p = self.original(b"incomplete zip",".zip")
        with self.assertRaises(CaseError):
            describe(resolve(doc,p),doc["sha256"])

    def test_same_name_members_sign_by_ordinal_and_unreadable_methods_stay_in_directory(self):
        doc,p = self.original(self.zip,".zip")
        point = {"document":"a"*32+"/d01","part":"4"}
        first = snapshot(doc,p,point,signing=True)
        second = snapshot(doc,p,{**point,"part":"5"},signing=True)
        self.assertEqual(first["members"][0]["name"],second["members"][0]["name"])
        self.assertNotEqual(first["members"][0]["sha256"],second["members"][0]["sha256"])
        mixed = io.BytesIO()
        with ZipFile(mixed,"w") as out:
            out.writestr("归档记录.txt","合成数据",compress_type=ZIP_BZIP2)
            out.writestr("普通条目.txt","可核对",compress_type=ZIP_DEFLATED)
        doc,p = self.original(mixed.getvalue(),".zip")
        info = describe(resolve(doc,p),doc["sha256"])
        self.assertTrue(info["entries"][0]["blocked"])
        self.assertEqual(resolve(doc,p,"2").raw.decode(),"可核对")

    def test_scoped_member_download_inline_page_and_immutable_return(self):
        store = Store(self.root/"db")
        with patch.dict(os.environ,{"AUDIT_ACCESS_MODE":"local"}):
            app = create_app(store,Mock())
        staff,finance,other = (app.test_client() for _ in range(3))
        lines = [{"description":"安装费","spent_on":"2026-12-02","amount":"18.02","evidence":["new/d01"]},
                 {"description":"设备款","spent_on":"2026-12-02","amount":"1200","evidence":["new/d02"]}]
        base = "/api/reimbursements"
        def submit(key):
            res = staff.post(base+"/mine",headers={"Idempotency-Key":key},data={"title":"合成现场费用","department":"实施",
                "lines":json.dumps(lines),"files":[(io.BytesIO(self.mail),"结算往来.eml"),(io.BytesIO(self.zip),"现场.zip")]})
            self.assertEqual(res.status_code,201,res.json)
            return res.json["id"]
        cid = submit("package-return-001")
        mine,review = (base+"/"+p+"/"+cid for p in ("mine","review"))
        doc,zip_doc = staff.get(mine).json["documents"]
        path = "/documents/"+doc["ref"]
        for relative in ("/package?part=3.2","/members/3.2","/members/3.2/pages/2","/members/3.3/workbook?sheet=2&cell=C7"):
            self.assertEqual(other.get(mine+path+relative).status_code,404)
        self.assertEqual(finance.get(review+path+"/package?part=3").json["item"]["sha256"],digest(self.zip))
        with staff.get(mine+path+"/members/3.2") as download:
            self.assertEqual(download.data,self.pdf)
            self.assertEqual(download.headers["X-Container-SHA256"],doc["sha256"])
        with finance.get(review+path+"/members/2?view=1") as html:
            self.assertEqual(html.mimetype,"application/octet-stream")
            self.assertIn("attachment",html.headers["Content-Disposition"])
        page = finance.get(review+path+"/members/3.2/pages/2")
        self.assertEqual((page.headers["X-Original-SHA256"],page.headers["X-Document-Pages"]),(digest(self.pdf),"2"))
        with Image.open(io.BytesIO(page.data)) as picture:
            self.assertGreater(picture.width,picture.height)
        cell = staff.get(mine+path+"/members/3.3/workbook?sheet=2&cell=C7").json
        self.assertEqual((cell["sha256"],cell["focus"]["value"]),(digest(self.book),"36.0400"))
        point = {"document":doc["ref"],"part":"1","body_line":2}
        result = {"action":"return","line":1,"version":1,"note":"请补安装签收记录","source":point}
        def decide(payload):
            return finance.post(review+"/decision",json=payload,headers={"Idempotency-Key":"sign-email-once"})
        for mistake in ({"line":2},{"source":{**point,"part":"3.2"}},{"source":{**point,"body_line":20}},
                        {"source":{**point,"document":zip_doc["ref"]}},{"source":{**point,"quote":"client value"}}):
            self.assertIn(decide({**result,**mistake}).status_code,(400,404,422))
        location=store.root/"reimbursements"/doc["ref"]/"original.eml"
        location.write_bytes(b"changed")
        self.assertEqual(staff.get(mine+path+"/members/3.2").status_code,409)
        self.assertEqual(decide(result).status_code,409)
        self.assertEqual(staff.get(mine).json["stage"],"submitted")
        location.write_bytes(self.mail)
        self.assertEqual(decide(result).status_code,200)
        self.assertEqual(decide(result).status_code,200)
        entry=staff.get(mine).json["history"][-1]["source"]
        self.assertEqual((entry["body"]["quote"],entry["sha256"],entry["members"][0]["part"]),
                         ("安装费待项目负责人签收后结算。",digest(self.mail),"1"))
        for line,file in zip(lines,(doc,zip_doc)):
            line["evidence"]=[file["ref"]]
        resubmit=staff.post(mine+"/resubmit",data={"title":"补件","department":"实施","version":"1","lines":json.dumps(lines)},
                            content_type="multipart/form-data")
        self.assertEqual(resubmit.status_code,201,resubmit.json)
        result.update(version=2,source={"document":doc["ref"],"part":"3.3","sheet":2,"cell":"C7"})
        second=finance.post(review+"/decision",json=result)
        self.assertEqual(second.status_code,200,second.json)
        history=staff.get(mine+"?v=1").json["history"]
        self.assertEqual(history[1]["source"],entry)
        self.assertEqual((history[-1]["source"]["reading"]["formula"],history[-1]["source"]["members"][-1]["sha256"]),
                         ("=18.02*2",digest(self.book)))
        context={"screen":"reimbursements","portal":"mine","claim_id":cid,"version":"2","row":"1","source":doc["ref"],
                 "part":"3.3","sheet":"2","cell":"C7"}
        feedback={"id":"a"*32,"text":"按费用行核对邮件里的工作簿","context":context}
        self.assertEqual(other.post("/api/walkthrough",json=feedback).status_code,404)
        saved=staff.post("/api/walkthrough",json=feedback)
        self.assertEqual((saved.status_code,saved.json["note"]["context"]),(201,context))
        resubmit=staff.post(mine+"/resubmit",data={"title":"原页复核","department":"实施","version":"2","lines":json.dumps(lines)},
                            content_type="multipart/form-data")
        self.assertEqual(resubmit.status_code,201,resubmit.json)
        point={"document":doc["ref"],"part":"3.2","page":2,"page_sha256":digest(page.data)}
        third=finance.post(review+"/decision",json={**result,"version":3,"source":point})
        self.assertEqual(third.status_code,200,third.json)
        sealed=staff.get(mine).json["history"][-1]["source"]
        self.assertEqual([m["sha256"] for m in sealed["members"]],[digest(self.zip),digest(self.pdf)])
        self.assertNotIn("region",sealed)
        receipt=mine+path+"/members/3.2/pages/2?receipt=3&row=1&basis="+digest(page.data)
        with patch("reimbursements.read_page",side_effect=AssertionError("must open the filed member page")):
            self.assertEqual(staff.get(receipt).data,page.data)
        self.assertEqual(staff.get(receipt+"&region=0,0,5000,5000&crop=1").status_code,404)
        self.assertEqual(other.get(receipt).status_code,404)
        self.assertIsNone(store.claim())
