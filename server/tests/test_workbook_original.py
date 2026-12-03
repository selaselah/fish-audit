import hashlib
import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from config import CaseError
from main import create_app
from storage import Store
from workbook_original import read_original
from workbook_fixture import sample_workbook


class WorkbookReadings(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def reader(self, raw, ext):
        path = self.root / ("original"+ext)
        path.write_bytes(raw)
        doc = {"sha256":hashlib.sha256(raw).hexdigest(), "ext":ext}
        return lambda sheet, address: read_original(doc,path,sheet,address)

    def test_windows_follow_sheet_coordinates_and_original_cached_values(self):
        read = self.reader(sample_workbook(),".xlsx")
        date = read(1,"C2")["focus"]
        self.assertEqual((date["display"], date["value"]), ("2026-12-02","46358"))
        selected = read(2,"C7")
        self.assertEqual(selected["sheets"][1],{"name":"现场明细","state":"hidden"})
        self.assertEqual((selected["focus"]["formula"],selected["focus"]["value"]),("=18.02*2","36.0400"))
        self.assertEqual(selected["cells"]["B7"],"000728")
        self.assertIsNone(read(2,"D7")["focus"]["value"])
        self.assertIsNone(read(2,"A7")["focus"])
        far = read(2,"AA27")
        self.assertEqual((far["height"],far["width"],far["top"],far["columns"],far["cells"]),
                         (27,27,21,["Y","Z","AA"],{"AA27":"跨区凭据"}))
        for s, point, status in ((1,"XFE1",400),(1,"A1048577",400),(3,"A1",404),(1,"A20",404)):
            with self.subTest(s=s,point=point), self.assertRaises(CaseError) as error:
                read(s,point)
            self.assertEqual(error.exception.status,status)
        shared = self.reader(sample_workbook(macro_enabled=True),".xlsm")(2,"B7")["focus"]
        self.assertEqual((shared["kind"],shared["value"]),("s","000728"))
        with self.assertRaises(CaseError) as damaged:
            self.reader(b"incomplete workbook",".xlsx")(1,"A1")
        self.assertEqual(damaged.exception.status,422)

    def test_binary_xls_keeps_recorded_text_and_saved_formula_result(self):
        raw = (Path(__file__).parent/"fixtures/legacy-expense.xls").read_bytes()
        read = self.reader(raw,".xls")
        data = read(1,"D2")
        self.assertTrue(data["legacy"])
        self.assertEqual(data["focus"]["value"],"36.04")
        self.assertNotIn("formula",data["focus"])
        self.assertEqual(data["cells"]["B2"],"000728")
        self.assertEqual(read(2,"A7")["focus"]["value"],"虚构验收")

    def test_signed_location_stays_with_its_line_and_submission(self):
        import os
        with patch.dict(os.environ, {"AUDIT_ACCESS_MODE":"local"}):
            store = Store(self.root/"data")
            app = create_app(store,Mock())
        staff, finance, other = (app.test_client() for _ in range(3))
        lines = [{"description":"耗材","spent_on":"2026-12-02","amount":"18.02","evidence":["new/d01"]},
                 {"description":"车票","spent_on":"2026-12-02","amount":"5.00","evidence":["new/d02"]}]
        raw = sample_workbook()
        form = {"title":"现场报销","department":"项目组","lines":json.dumps(lines),
                "files":[(io.BytesIO(raw),"现场账簿.xlsx"),(io.BytesIO(b"synthetic"),"车票.pdf")]}
        base = "/api/reimbursements"
        submitted = staff.post(base+"/mine",data=form)
        self.assertEqual(submitted.status_code,201,submitted.json)
        cid = submitted.json["id"]
        mine, review = (base+"/"+p+"/"+cid for p in ("mine","review"))
        doc, other_doc = staff.get(mine).json["documents"]
        link = "/documents/"+doc["ref"]
        query = link+"/workbook?sheet=2&cell=C7"
        self.assertEqual(other.get(mine+query).status_code,404)
        self.assertEqual(staff.get(mine+query).json,finance.get(review+query).json)
        with staff.get(mine+link+"?view=1") as download:
            self.assertEqual(download.data,raw)
            self.assertIn("attachment",download.headers["Content-Disposition"])
        point = {"document":doc["ref"],"sheet":2,"cell":"C7"}
        context = {"screen":"reimbursements","portal":"mine","claim_id":cid,"version":"1","row":"1",
                   "source":doc["ref"],"sheet":"2","cell":"C7"}
        feedback = {"id":"e"*32,"text":"现场原表走查","context":context}
        self.assertEqual(other.post("/api/walkthrough",json=feedback).status_code,404)
        self.assertEqual(staff.post("/api/walkthrough",json={**feedback,"context":{**context,"row":"2"}}).status_code,400)
        self.assertEqual(staff.post("/api/walkthrough",json={**feedback,"context":{**context,"sheet":"3"}}).status_code,404)
        saved = staff.post("/api/walkthrough",json=feedback)
        self.assertEqual(saved.status_code,201,saved.json)
        self.assertEqual(saved.json["note"]["context"],context)
        action = {"action":"return","version":1,"line":1,"note":"核对末栏缓存值","source":point}
        def decide(body, key=None):
            return finance.post(review+"/decision",json=body,headers={"Idempotency-Key":key} if key else {})
        for changes in ({"action":"approve"},{"line":2},{"line":None},{"source":{**point,"cell":"A7"}},
                        {"source":{**point,"sheet":True}},{"source":{**point,"value":"forged"}}):
            self.assertEqual(decide({**action,**changes}).status_code,400,changes)
        source = store.root/"reimbursements"/doc["ref"]/"original.xlsx"
        source.write_bytes(b"changed")
        self.assertEqual(finance.get(review+query).status_code,409)
        self.assertEqual(decide(action).status_code,409)
        self.assertEqual(staff.get(mine).json["stage"],"submitted")
        source.write_bytes(raw)
        def alter_after_read(*args):
            book = read_original(*args)
            db = sqlite3.connect(store.path,timeout=0.2)
            try:
                db.execute("BEGIN IMMEDIATE")
                db.rollback()
            finally:
                db.close()
            source.write_bytes(b"replaced between preview and signature")
            return book
        with patch("workbook_original.read_original",side_effect=alter_after_read):
            self.assertEqual(decide(action).status_code,409)
        self.assertEqual(staff.get(mine).json["stage"],"submitted")
        source.write_bytes(raw)
        self.assertEqual(decide(action,"signed-cell-once").status_code,200)
        self.assertEqual(decide(action,"signed-cell-once").status_code,200)
        self.assertEqual(decide({**action,"source":{**point,"cell":"B7"}},"signed-cell-once").status_code,409)
        original = staff.get(mine).json
        entry = original["history"][-1]["source"]
        self.assertEqual((entry["sha256"],entry["sheet_name"],entry["reading"]["formula"],entry["reading"]["value"]),
                         (doc["sha256"],"现场明细","=18.02*2","36.0400"))
        for line, previous in zip(lines,(doc,other_doc)):
            line["evidence"] = [previous["ref"]]
        updated = staff.post(mine+"/resubmit",data={"title":"补齐资料","version":"1","department":"项目组",
                            "lines":json.dumps(lines)},content_type="multipart/form-data")
        self.assertEqual(updated.status_code,201,updated.json)
        self.assertEqual(staff.get(mine+"?v=1").json["history"][1]["source"],entry)
        self.assertIsNone(store.claim())
