import io
import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from backup import restore, snapshot, verify_snapshot
from identity import Directory
from main import create_app
from storage import Store


class ReimbursementFlow(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = Store(self.root/"data")
        self.env = patch.dict(os.environ, {"AUDIT_ACCESS_MODE":"local","AUDIT_PUBLIC_ORIGIN":"","OPENAI_API_KEY":""})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.app = create_app(self.store,Mock())
        self.staff,self.finance = self.app.test_client(),self.app.test_client()
        self.base = "/api/reimbursements"

    def submit(self,client=None,base=None,headers=None,**extra):
        rows = [
            {"description":"去程车票","spent_on":"2026-11-26","amount":"13.40","evidence":["new/d01"]},
            {"description":"安装耗材","spent_on":"2026-11-27","amount":"7.09","evidence":["new/d02"]},
        ]
        body = {"title":"项目现场费用","department":"实施组","lines":json.dumps(rows),"files":[
            (io.BytesIO(b"%PDF-1.4 synthetic ticket"),"车票.pdf"),(io.BytesIO(b"synthetic receipt"),"耗材.jpg")],**extra}
        return (client or self.staff).post((base or self.base)+"/mine",data=body,
                                          headers={"Idempotency-Key":"submit-claim-0001",**(headers or {})})

    def test_local_expenses_are_separate_and_decisions_round_trip(self):
        self.assertEqual(self.staff.get(self.base+"/mine").json["actor"],{"name":"林悦","role":"employee"})
        self.assertEqual(self.finance.get(self.base+"/review").json["actor"],{"name":"陈珂","role":"auditor"})
        created = self.submit()
        self.assertEqual(created.status_code,201,created.json)
        cid = created.json["id"]
        self.assertEqual(self.submit().json,created.json)
        self.assertEqual(self.submit(title="不同报销").status_code,409)
        mine,review = (self.base+"/"+p+"/"+cid for p in ("mine","review"))
        self.assertEqual(self.staff.get(mine).json["total"],"20.49")
        self.assertEqual(self.app.test_client().get(mine).status_code,404)
        v1 = self.finance.get(review).json
        self.assertEqual(v1["lines"][1]["evidence"],[v1["documents"][1]["ref"]])
        self.assertEqual(self.finance.get(self.base+"/review?stage=submitted").json["counts"],{"submitted":1})
        ledger = self.finance.get("/api/inbox?object=finance&status=pending_review").json
        self.assertEqual((ledger["total"],ledger["cases"][0]["task_kind"],ledger["cases"][0]["files"]),(1,"reimbursement",2))
        self.assertEqual(self.finance.get("/api/inbox?object=payment").json["total"],0)
        def decide(action,note="",v=1,key=None):
            return self.finance.post(review+"/decision",json={"action":action,"version":v,"note":note},
                                     headers={"Idempotency-Key":key} if key else {})
        self.assertEqual(decide("pay","回执1").status_code,409)
        self.assertEqual(decide("return").status_code,400)
        self.assertEqual(decide("return","请补耗材凭证").status_code,200)
        returned = self.staff.get(mine).json
        self.assertEqual((returned["stage"],returned["history"][-1]["note"]),("returned","请补耗材凭证"))
        body = {"version":"1","title":"项目现场费用（补件）","department":"实施组",
                "lines":json.dumps([{**row,"evidence":[d["ref"]]} for row,d in zip(v1["lines"],v1["documents"])]),
                "note":"已核对原件并更正事由"}
        self.assertEqual(self.staff.post(mine+"/resubmit",data={**body,"lines":body["lines"].replace(v1["documents"][0]["batch"],"a"*32)},
                                         content_type="multipart/form-data").status_code,400)
        self.assertEqual(self.staff.post(mine+"/resubmit",data=body,content_type="multipart/form-data").status_code,201)
        self.assertEqual(self.finance.get(review+"?v=1").json["title"],"项目现场费用")
        self.assertEqual(decide("approve",v=1).status_code,409)
        doc = v1["documents"][0]
        path = self.store.root/"reimbursements"/doc["ref"]/("original"+doc["ext"])
        source = path.read_bytes()
        path.write_bytes(b"damaged")
        self.assertEqual(decide("approve",v=2).status_code,409)
        self.assertEqual(self.finance.get(review+"/documents/"+doc["ref"]).status_code,409)
        path.write_bytes(source)
        self.assertEqual(decide("approve",v=2,key="decision-000001").status_code,200)
        self.assertEqual(decide("approve",v=2,key="decision-000001").status_code,200)
        self.assertEqual(self.staff.get(mine).json["stage"],"approved")
        self.assertEqual(decide("pay","回执 BX2026-01",v=2).status_code,200)
        final = self.staff.get(mine).json
        self.assertEqual(final["stage"],"paid")
        self.assertEqual(self.finance.get("/api/inbox?object=finance&status=approved").json["total"],1)
        self.assertEqual([h["action"] for h in final["history"]],["submit","return","resubmit","approve","pay"])
        self.assertEqual([h["person"] for h in final["history"][:2]],["林悦","陈珂"])
        snapshot(self.store.root,self.root/"backup")
        verify_snapshot(self.root/"backup")
        restore(self.root/"backup",self.root/"restored")
        restored = create_app(Store(self.root/"restored"),Mock()).test_client()
        reply=restored.get(review+"/documents/"+doc["ref"])
        self.assertEqual(reply.data,source);reply.close()
        self.assertIsNone(self.store.claim())

    def test_enterprise_role_separation_and_ownership_survives_role_change(self):
        os.environ["AUDIT_ACCESS_MODE"]="saas"
        app = create_app(self.store,Mock())
        def register(login,invite=None):
            c=app.test_client()
            result=c.post("/api/auth/register",json={"login":login,"name":"同名人员","password":"synthetic-password",
                                                     "workspace":"同一家公司","invite":invite})
            self.assertEqual(result.status_code,201,result.json)
            s=result.json
            return c,s["workspaces"][0]["id"],{"X-CSRF-Token":s["csrf"]},s["user"]["id"]
        lead,wid,lh,_=register("company-lead")
        def invite(login,role):
            res=lead.post(f"/api/workspaces/{wid}/invites",json={"role":role},headers=lh)
            return register(login,res.json["token"])
        staff,_,sh,uid=invite("first-staff","employee")
        other,_,oh,_=invite("second-staff","employee")
        finance,_,fh,_=invite("finance-person","auditor")
        legal,_,jh,_=invite("legal-person","legal")
        outsider,w2,xh,_=register("outsider-user")
        base=f"/api/w/{wid}/reimbursements"
        self.assertEqual(staff.post("/api/local/review-identity",json={"role":"admin"}).status_code,404)
        self.assertEqual(self.submit(staff,base).status_code,403)
        self.assertEqual(self.submit(staff,base,sh,owner="forged").status_code,400)
        result=self.submit(staff,base,sh)
        self.assertEqual(result.status_code,201,result.json)
        cid=result.json["id"]
        mine,review=base+"/mine/"+cid,base+"/review/"+cid
        doc=staff.get(mine).json["documents"][0]
        self.assertEqual(other.get(base+"/mine").json["total"],0)
        for url in (mine,mine+"/documents/"+doc["ref"]):
            self.assertEqual(other.get(url).status_code,404)
        self.assertEqual(staff.get(review).status_code,403)
        self.assertEqual(finance.get(mine).status_code,403)
        self.assertEqual(legal.get(review).status_code,403)
        self.assertEqual(outsider.get(review).status_code,404)
        self.assertEqual(outsider.get(review.replace(wid,w2)).status_code,404)
        feedback={"id":"c"*32,"text":"请保留费用行","context":{"screen":"reimbursements","portal":"mine","claim_id":cid,"version":"1"}}
        self.assertEqual(staff.post(f"/api/w/{wid}/walkthrough",json=feedback,headers=sh).status_code,201)
        self.assertEqual(other.post(f"/api/w/{wid}/walkthrough",json=feedback,headers=oh).status_code,404)
        self.assertEqual(finance.post(f"/api/w/{wid}/walkthrough",json=feedback,headers=fh).status_code,403)
        self.assertFalse(finance.get(f"/api/w/{wid}/rules").json["can_manage"])
        self.assertTrue(lead.get(f"/api/w/{wid}/rules").json["can_manage"])
        decision={"version":1,"action":"approve","note":"核对两份原件"}
        self.assertEqual(lead.post(f"/api/workspaces/{wid}/members/{uid}",headers=lh,json={"role":"admin"}).status_code,200)
        self.assertFalse(staff.get(review).json["can_decide"])
        self.assertEqual(staff.post(review+"/decision",json=decision,headers=sh).status_code,403)
        self.assertEqual(finance.post(review+"/decision",json=decision,headers=fh).status_code,200)
        usage=lead.get(f"/api/workspaces/{wid}/team").json["usage"]
        self.assertEqual(usage["storage_bytes"],len(b"%PDF-1.4 synthetic ticket")+len(b"synthetic receipt"))
        self.assertEqual(usage["monthly_cases"],0)

    def test_local_auditor_needs_explicit_lead_identity_to_manage_rules(self):
        self.assertFalse(self.finance.get("/api/rules").json["can_manage"])
        rule={"name":"合成报销核对","basis":"按凭证复核"}
        self.assertEqual(self.finance.post("/api/rules",json=rule).status_code,403)
        self.assertEqual(self.finance.post("/api/local/review-identity",json={"role":"admin"}).status_code,200)
        self.assertEqual(self.finance.post("/api/rules",json=rule).status_code,201)
        self.assertFalse(self.staff.get("/api/rules").json["can_manage"])
        self.assertEqual(self.finance.post("/api/local/review-identity",json={"role":"auditor"}).status_code,200)
        self.assertFalse(self.finance.get("/api/rules").json["can_manage"])

    def test_existing_enterprise_memberships_migrate_atomically(self):
        with self.store.connect(True) as db:
            db.execute("INSERT INTO accounts VALUES('u','old-login','历史员工','fixture')")
            db.execute("INSERT INTO workspaces VALUES('w','老企业',1)")
            db.execute("DROP TABLE members")
            db.execute("""CREATE TABLE members(workspace TEXT NOT NULL REFERENCES workspaces(id),account TEXT NOT NULL REFERENCES accounts(id),
                          role TEXT NOT NULL CHECK(role IN ('admin','auditor','employee')),PRIMARY KEY(workspace,account))""")
            db.execute("INSERT INTO members VALUES('w','u','employee')")
        directory=Directory(self.store)
        self.assertEqual(directory.member("u","w"),"employee")
        with self.store.connect(True) as db:
            db.execute("UPDATE members SET role='legal' WHERE account='u'")
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(),[])
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("UPDATE members SET role='unknown'")
        self.assertEqual(Directory(self.store).member("u","w"),"legal")
