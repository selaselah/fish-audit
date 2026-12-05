from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlencode

from jobs import Worker
from main import create_app
from payment_field_history import comparison
from storage import Store, encode


class PaymentFieldHistoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample=TemporaryDirectory()
        cls.addClassCleanup(cls.sample.cleanup)
        cls.root=Path(cls.sample.name)/"data"
        script=Path(__file__).resolve().parents[2]/"frontend/tests/itemized-fixture.py"
        result=subprocess.run([sys.executable,str(script),str(cls.root),"--corrections"],check=True,capture_output=True,text=True,
                              env={**os.environ,"AUDIT_ACCESS_MODE":"local","AUDIT_PUBLIC_ORIGIN":"","OPENAI_API_KEY":"offline-regression"})
        cls.cid=json.loads(result.stdout)["case"]

    def setUp(self):
        tmp=TemporaryDirectory();self.addCleanup(tmp.cleanup)
        folder=Path(tmp.name)/"data"
        shutil.copytree(self.root,folder)
        self.store=Store(folder)
        self.worker=Worker(self.store,Mock(side_effect=AssertionError("cached pages")),lambda *_:([],{"model":"fixture","output":{"followups":[]}}))
        env=patch.dict(os.environ,{"AUDIT_ACCESS_MODE":"local","AUDIT_PUBLIC_ORIGIN":"","OPENAI_API_KEY":"offline-regression"})
        env.start(); self.addCleanup(env.stop)
        self.client=create_app(self.store,self.worker).test_client()
        self.base="/api/cases/"+self.cid+"/reports/"
        self.first,self.second=(self.store.report(self.cid,n) for n in (1,2))
        self.ref=next(f["id"] for f in self.second["report"]["graph"]["facts"] if f.get("amendment"))

    def history(self,bundle,ref=None,**params):
        return self.client.get(self.base+str(bundle["rev"])+"/field-history",query_string={"fact":ref or self.ref,"basis":bundle["sha256"],**params})

    def amend(self,bundle,ref,value,quote):
        f=next(f for f in bundle["report"]["graph"]["facts"] if f["id"]==ref)
        self.store.amend(self.cid,bundle["rev"],"合成审核员","对照同一原页修正验收读数。",ref,f["doc"],f["page"],f["field"],value,quote,"top")
        self.worker.run(self.store.claim())
        return self.store.report(self.cid,bundle["rev"]+1)

    def test_receipt_scopes_invoice_number_to_each_issued_fee(self):
        data=self.history(self.second).json
        self.assertEqual(data["kind"],"verified")
        old,new=data["change"]["older_reading"],data["change"]["newer_reading"]
        self.assertEqual((old["origin"],new["origin"],old["value"],new["line"]),("model","corrected","0"+new["value"],10))
        self.assertEqual(data["change"]["receipt"]["report_hash"],self.first["sha256"])
        amounts=[p for p in data["change"]["checks"] if (p["after"] or {}).get("rule")=="F09"]
        self.assertEqual([(p["after"]["fee"]["key"],p["before"]["status"],p["after"]["status"]) for p in amounts],
                         [("payment/expense/1/1","missing","ok"),("payment/expense/1/2","missing","issue")])
        self.assertTrue(all(not p["before"]["cites"] and p["after"]["cites"] for p in amounts))
        scope="payment/expense/1/2"
        scoped=self.history(self.second,scope=scope).json
        self.assertEqual(scoped["scope"]["key"],scope)
        self.assertIn("安装费",scoped["scope"]["label"])
        self.assertEqual(sorted((p["after"]["rule"],p["after"]["fee"]["key"]) for p in scoped["change"]["checks"]),[("F08",scope),("F09",scope),("F13",scope)])
        row=self.history(self.second,scope="payment/recipient/1").json
        self.assertEqual({p["after"]["fee"]["key"] for p in row["change"]["checks"] if (p["after"] or {}).get("fee")},
                         {"payment/expense/1/1",scope})
        for wrong in ("payment/expense/2/1","payment/recipient/2","payment/expense/1/100","payment/expense-line/1"):
            self.assertEqual(self.history(self.second,scope=wrong).status_code,404,wrong)
        for malformed in ("","payment/expense/01/2"):
            self.assertEqual(self.history(self.second,scope=malformed).status_code,400)
        original=self.history(self.first).json
        self.assertEqual((original["kind"],original["change"],original["signoff"]),("original",None,None))
        self.assertNotIn("核对发票原行",json.dumps(original,ensure_ascii=False))

    def test_scope_preserves_the_fee_that_cited_a_reading_before_correction(self):
        second=self.history(self.second).json["reading"]
        third=self.amend(self.second,self.ref,second["value"][1:],second["quote"])
        data=self.history(third,scope="payment/expense/1/2").json
        checks=data["change"]["checks"]
        self.assertEqual({p["before"]["rule"] for p in checks},{"F08","F09","F13"})
        self.assertTrue(all(p["before"]["cites"] and not p["after"]["cites"] for p in checks))
        self.assertEqual(self.history(third,scope="payment/expense/2/1").status_code,404)

    def test_report_links_and_manual_addition_have_the_correct_edition(self):
        pinned=urlencode({"rev":2,"field_history":self.ref,"history_basis":self.second["sha256"]})
        for fmt in ("html","md"):
            report=self.client.get(self.base+"2/inspection-report",query_string={"format":fmt,"basis":self.second["sha256"]})
            self.assertEqual(report.status_code,200)
            self.assertIn(pinned.replace("&","&amp;") if fmt=="html" else pinned,report.get_data(as_text=True))
        reference=next(f for f in self.second["report"]["graph"]["facts"] if f["field"]=="acceptance_result")
        new_ref=self.store.amend(self.cid,2,"合成财务","从验收页补录整改结论。",None,reference["doc"],reference["page"],
                                 "acceptance_result","不合格，安装待整改","验收结论：不合格，安装待整改","top")
        self.worker.run(self.store.claim())
        third=self.store.report(self.cid,3)
        change=self.history(third,new_ref).json["change"]
        self.assertIsNone(change["older_reading"])
        self.assertEqual((change["operation"],change["newer_reading"]["origin"]),("add","added"))
        self.assertEqual(self.history(self.second,new_ref).status_code,404)

    def test_adjacent_receipt_versions_and_later_signature(self):
        accept=next(f for f in self.second["report"]["graph"]["facts"] if f["field"]=="acceptance_result")
        quote="验收结论：不合格，安装待整改"
        third=self.amend(self.second,accept["id"],"不合格，安装待整改",quote)
        fourth=self.amend(third,accept["id"],"不合格",quote)
        self.store.review(self.cid,4,"合成财务","待安装整改后提交复验材料。","return")
        data=self.history(fourth,accept["id"]).json
        self.assertEqual(data["signoff"]["decision"],"return")
        ch=data["change"]
        self.assertTrue(ch["older_reading"]["previous"])
        self.assertEqual([ch["before"]["sha256"],ch["after"]["sha256"]],[third["sha256"],fourth["sha256"]])
        older=self.history(third,accept["id"]).json
        self.assertIsNone(older["signoff"])
        self.assertEqual(older["change"]["older_reading"]["value"],"合格")
        self.assertTrue(any((p["after"] or {}).get("rule")=="H02" for p in older["change"]["checks"]))
        carried=self.history(fourth).json
        self.assertEqual((carried["edition"]["rev"],carried["change"]["after"]["sha256"]),(4,self.second["sha256"]))

    def test_changed_journal_mixed_receipt_and_unknown_fields(self):
        self.assertEqual(self.history(self.second,basis=self.first["sha256"]).status_code,409)
        self.assertEqual(self.history(self.second,"d01/p1/f9999").status_code,404)
        self.assertEqual(self.history(self.second,"d01/p1").status_code,400)
        self.assertEqual(self.history(self.second,extra="1").status_code,400)
        with self.store.connect(write=True) as db:
            db.execute("UPDATE amendments SET note='different' WHERE case_id=?",(self.cid,))
        self.assertEqual(self.history(self.second).status_code,409)
        body=deepcopy(self.second["report"])
        fact=next(f for f in body["graph"]["facts"] if f["id"]==self.ref)
        del fact["amendment"]["source_check"]
        raw=encode(body);digest=hashlib.sha256(raw.encode()).hexdigest()
        with self.store.connect(write=True) as db:
            db.execute("UPDATE reports SET content=?,hash=? WHERE case_id=? AND rev=2",(raw,digest,self.cid))
        self.assertEqual(self.history(self.second,basis=digest).status_code,409)
        with self.store.connect(write=True) as db:
            db.execute("UPDATE amendments SET source_check=NULL WHERE case_id=?",(self.cid,))
        self.assertEqual(self.history(self.second,basis=digest).status_code,409)
        with self.store.connect(write=True) as db:
            db.execute("UPDATE amendments SET note=? WHERE case_id=?",(fact["amendment"]["note"],self.cid))
        data=self.history(self.second,basis=digest).json
        self.assertEqual(data["kind"],"legacy");self.assertNotIn("checks",data["change"])

    def test_ambiguous_repeated_rule_does_not_pair_by_number(self):
        after=deepcopy(self.second);report=after["report"];ref=self.ref
        duplicate=deepcopy(next(f for f in report["findings"] if f["rule"]=="F09" and "payment/expense/1/2" in f["evidence"]))
        duplicate["id"]="F09-997";report["findings"].append(duplicate)
        report["graph"]["edges"].append({"type":"supports_result","from":ref,"to":"finding/F09-997","evidence":[ref]})
        rows=comparison(self.first,after,ref)
        matches=[p for p in rows if p["after"] and p["after"]["rule"]=="F09" and p["after"]["fee"]["key"]=="payment/expense/1/2"]
        self.assertEqual(len(matches),2);self.assertTrue(all(p["before"] is None for p in matches))
