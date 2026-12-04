import hashlib
import io
import json
import os
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode
from unittest.mock import Mock, patch
from PIL import Image

from backup import restore, snapshot, verify_snapshot
from identity import Directory
from main import create_app
from receipt_photo_fixture import receipt_scan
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
        earlier=self.staff.get(mine+"?v=1").json
        self.assertEqual((earlier["stage"],earlier["view_stage"]),("paid","returned"))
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
        for url in (mine,mine+"/documents/"+doc["ref"],mine+"/documents/"+doc["ref"]+"/package?part=1",
                    mine+"/documents/"+doc["ref"]+"/members/1/pages/1"):
            self.assertEqual(other.get(url).status_code,404)
        self.assertEqual(staff.get(review).status_code,403)
        self.assertEqual(finance.get(mine).status_code,403)
        self.assertEqual(legal.get(review).status_code,403)
        self.assertEqual(outsider.get(review).status_code,404)
        self.assertEqual(outsider.get(review.replace(wid,w2)).status_code,404)
        for path in ("/package?part=3.2","/members/3.2","/members/3.3/workbook?sheet=1&cell=B2",
                     "/pages/1?row=1&receipt=1&basis="+"a"*64+"&region=0,0,2500,2500&crop=1"):
            target=review+"/documents/"+doc["ref"]+path
            self.assertEqual(staff.get(target).status_code,403)
            self.assertEqual(legal.get(target).status_code,403)
            self.assertEqual(outsider.get(target.replace(wid,w2)).status_code,404)
        feedback={"id":"c"*32,"text":"请保留费用行","context":{"screen":"reimbursements","portal":"mine","claim_id":cid,"version":"1"}}
        self.assertEqual(staff.post(f"/api/w/{wid}/walkthrough",json=feedback,headers=sh).status_code,201)
        self.assertEqual(other.post(f"/api/w/{wid}/walkthrough",json=feedback,headers=oh).status_code,404)
        self.assertEqual(finance.post(f"/api/w/{wid}/walkthrough",json=feedback,headers=fh).status_code,403)
        located={**feedback,"id":"d"*32,"context":{**feedback["context"],"row":"2","source":doc["ref"]}}
        self.assertEqual(staff.post(f"/api/w/{wid}/walkthrough",json=located,headers=sh).status_code,400)
        located["context"]["row"]="1"
        self.assertEqual(staff.post(f"/api/w/{wid}/walkthrough",json=located,headers=sh).status_code,201)
        self.assertFalse(finance.get(f"/api/w/{wid}/rules").json["can_manage"])
        self.assertTrue(lead.get(f"/api/w/{wid}/rules").json["can_manage"])
        ret={"version":1,"action":"return","line":2,"note":"请补实施组现场耗材用途。"}
        self.assertEqual(finance.post(review+"/decision",json=ret,headers=fh).status_code,200)
        visible=staff.get(base+"/mine?stage=returned").json["claims"]
        self.assertEqual(visible[0]["current_return"],{"line_no":2,"expense":"安装耗材","note":ret["note"]})
        self.assertEqual(other.get(base+"/mine?stage=returned").json["claims"],[])
        body={"version":"1","title":"项目现场费用","department":"实施组","lines":json.dumps(staff.get(mine).json["lines"]),
              "previous_lines":"[1,2]","note":"已说明项目用途。"}
        self.assertEqual(staff.post(mine+"/resubmit",data=body,content_type="multipart/form-data",headers=sh).status_code,201)
        self.assertEqual(finance.get(review).json["followup"]["scope"],"expense")
        for client,url,status in [(other,mine,404),(legal,review,403),(outsider,review.replace(wid,w2),404)]:
            self.assertEqual(client.get(url+"?v=2").status_code,status)
        decision={"version":2,"action":"approve","note":"核对两份原件"}
        self.assertEqual(lead.post(f"/api/workspaces/{wid}/members/{uid}",headers=lh,json={"role":"admin"}).status_code,200)
        self.assertFalse(staff.get(review).json["can_decide"])
        self.assertEqual(staff.post(review+"/decision",json=decision,headers=sh).status_code,403)
        self.assertEqual(finance.post(review+"/decision",json=decision,headers=fh).status_code,200)
        usage=lead.get(f"/api/workspaces/{wid}/team").json["usage"]
        self.assertEqual(usage["storage_bytes"],len(b"%PDF-1.4 synthetic ticket")+len(b"synthetic receipt"))
        self.assertEqual(usage["monthly_cases"],0)
        other_space=base.replace(wid,w2)
        invite2=outsider.post(f"/api/workspaces/{w2}/invites",headers=xh,json={"role":"employee"})
        visitor,_,vh,_=register("other-company-staff",invite2.json["token"])
        other_claim=self.submit(visitor,other_space,vh).json["id"]
        self.assertEqual(outsider.get(other_space+"/review/"+other_claim).json["checks"]["matches"],[])

    def test_local_auditor_needs_explicit_lead_identity_to_manage_rules(self):
        self.assertFalse(self.finance.get("/api/rules").json["can_manage"])

        rule={"name":"合成报销核对","basis":"按凭证复核"}
        self.assertEqual(self.finance.post("/api/rules",json=rule).status_code,403)
        self.assertEqual(self.finance.post("/api/local/review-identity",json={"role":"admin"}).status_code,200)
        self.assertEqual(self.finance.post("/api/rules",json=rule).status_code,201)
        self.assertFalse(self.staff.get("/api/rules").json["can_manage"])
        self.assertEqual(self.finance.post("/api/local/review-identity",json={"role":"auditor"}).status_code,200)
        self.assertFalse(self.finance.get("/api/rules").json["can_manage"])

    def test_same_original_checks_are_company_scoped_and_frozen_on_decision(self):
        first=self.submit().json["id"]
        def another(key):
            return self.submit(headers={"Idempotency-Key":key}).json["id"]
        second=another("duplicate-claim-02")
        def review(cid):
            return self.base+"/review/"+cid
        observed=self.finance.get(review(second)).json["checks"]
        self.assertEqual((observed["matches"],observed["original_count"]),([],2))
        approve={"version":1,"action":"approve"}
        self.assertEqual(self.finance.post(review(first)+"/decision",json=approve).status_code,200)
        stale=self.finance.post(review(second)+"/decision",json={**approve,"check_signature":observed["signature"]})
        self.assertEqual(stale.status_code,409)
        updated=self.finance.get(review(second)).json["checks"]
        prior=updated["matches"][1]["prior"][0]
        self.assertEqual((prior["id"],prior["line"],prior["version"]),(first,2,1))
        self.assertTrue(prior["document"].endswith("/d02"))
        self.assertNotIn("checks",self.staff.get(self.base+"/mine/"+second).json)
        returned={"version":1,"action":"return","line":2,"note":"请核实第二条费用是否重复","check_signature":updated["signature"]}
        self.assertEqual(self.finance.post(review(second)+"/decision",json={**returned,"line":3}).status_code,400)
        self.assertEqual(self.finance.post(review(second)+"/decision",json=returned).status_code,200)
        history=self.staff.get(self.base+"/mine/"+second).json["history"]
        self.assertEqual((history[-1]["line_no"],history[-1]["version"]),(2,1))
        third=another("duplicate-claim-03")
        self.assertEqual(self.finance.post(review(third)+"/decision",json=approve).status_code,200)
        signed=self.finance.get(review(second)).json
        self.assertTrue(signed["checks_signed"])
        self.assertEqual(signed["checks"]["signature"],updated["signature"])
        self.assertEqual(signed["checks"]["matches"][0]["prior_count"],1)
        fourth=another("duplicate-claim-04")
        self.assertEqual(self.finance.get(review(fourth)).json["checks"]["matches"][0]["prior_count"],2)

    def test_preview_reads_verified_physical_pages_and_checks_owner(self):
        pdf=io.BytesIO()
        Image.new("RGB",(32,64),"white").save(pdf,"PDF",save_all=True,append_images=[Image.new("RGB",(64,32),"white")])
        pdf.seek(0)
        row={"description":"来回车票","amount":"20.00","spent_on":"2026-12-02","evidence":["new/d01"]}
        cid=self.submit(lines=json.dumps([row]),files=(pdf,"双页车票.pdf")).json["id"]
        source=self.staff.get(self.base+"/mine/"+cid).json["documents"][0]
        suffix="/"+cid+"/documents/"+source["ref"]+"/pages/2"
        self.assertEqual(self.app.test_client().get(self.base+"/mine"+suffix).status_code,404)
        result=self.staff.get(self.base+"/mine"+suffix)
        self.assertEqual(result.headers["X-Document-Pages"],"2")
        self.assertEqual(result.headers["X-Original-SHA256"],source["sha256"])
        with Image.open(io.BytesIO(result.data)) as frame:
            self.assertGreater(frame.width,frame.height)
        (self.store.root/"reimbursements"/source["ref"]/"original.pdf").write_bytes(b"changed")
        self.assertEqual(self.finance.get(self.base+"/review"+suffix).status_code,409)

    def test_two_receipts_on_one_scan_keep_the_signed_pixels_and_fee(self):
        rows=[{"description":name,"amount":amount,"spent_on":"2026-12-02","evidence":["new/d01"]}
              for name,amount in (("车票","52.50"),("耗材","18.02"))]
        raw=receipt_scan()
        cid=self.submit(lines=json.dumps(rows),files=(io.BytesIO(raw),"同页双票.tif")).json["id"]
        mine,review=(self.base+"/"+p+"/"+cid for p in ("mine","review"))
        doc=self.staff.get(mine).json["documents"][0]
        self.assertTrue(doc["preview"])
        path="/documents/"+doc["ref"]+"/pages/"
        page=self.finance.get(review+path+"2")
        sha=hashlib.sha256(page.data).hexdigest()
        self.assertEqual((page.headers["X-Page-SHA256"],page.headers["X-Document-Pages"]),(sha,"2"))
        self.assertNotEqual(self.finance.get(review+path+"1").data,page.data)
        self.assertEqual(self.staff.get(mine+path+"3").status_code,404)
        area=[5200,600,9750,9250]
        point={"document":doc["ref"],"page":2,"page_sha256":sha,"region":area}
        headers={"Idempotency-Key":"return-photo-region-0001"}
        def sign(source):
            return self.finance.post(review+"/decision",json={"version":1,"line":2,"action":"return",
                                     "note":"请补右侧耗材收据的项目用途。","source":source},headers=headers)
        for wrong,status in (({"region":[300,0,300,75]},400),({"region":[0,False,9,10]},400),
                             ({"region":[-1,0,99,66]},400),({"quote":"虚构金额"},400),({"page":True},400),
                             ({"part":"3.2"},400),({"page":1},409),({"page_sha256":"0"*64},409)):
            self.assertEqual(sign({**point,**wrong}).status_code,status,wrong)
        result=sign(point)
        self.assertEqual(result.status_code,200,result.json)
        self.assertEqual(sign(point).status_code,200)
        self.assertEqual(sign({**point,"region":[0,0,3000,3000]}).status_code,409)
        record=self.staff.get(mine).json["history"][-1]
        proof=record["source"]["visual"]
        self.assertEqual((record["line_no"],proof["pages"],proof["width"],proof["height"]),(2,2,1000,600))
        self.assertEqual(proof["pixel_box"],[520,36,975,555])
        with Image.open(io.BytesIO(page.data)) as image:
            expected=image.crop(tuple(proof["pixel_box"])).convert("RGB").tobytes()
        self.assertEqual(hashlib.sha256(expected).hexdigest(),proof["region_rgb_sha256"])
        query={"receipt":1,"row":2,"basis":sha,"region":",".join(map(str,area))}
        def get(client,portal,**params):
            return client.get(portal+path+"2?"+urlencode({**query,**params}))
        with patch("reimbursements.read_page",side_effect=AssertionError("must use signed page")):
            self.assertEqual(get(self.staff,mine).data,page.data)
            crop=get(self.staff,mine,crop=1)
            self.assertEqual(crop.headers["X-Region-RGB-SHA256"],proof["region_rgb_sha256"])
            with Image.open(io.BytesIO(crop.data)) as img:
                self.assertEqual(img.tobytes(),expected)
        for altered in ({"receipt":2},{"row":1},{"region":"0,0,4000,5000"},{"basis":"0"*64}):
            self.assertEqual(get(self.staff,mine,**altered).status_code,404)
        self.assertEqual(get(self.app.test_client(),mine).status_code,404)
        snapshot(self.store.root,self.root/"signed-backup")
        restore(self.root/"signed-backup",self.root/"restored")
        other=create_app(Store(self.root/"restored"),Mock()).test_client()
        self.assertEqual(get(other,review,crop=1).data,crop.data)
        source=self.store.root/"reimbursements"/doc["ref"]/"original.tif"
        source.write_bytes(b"other scan")
        self.assertEqual(get(self.staff,mine).status_code,409)
        with self.store.connect(True) as db:
            db.execute("UPDATE reimbursement_files SET sha256=? WHERE batch=? AND id=?",
                       (hashlib.sha256(b"other scan").hexdigest(),*doc["ref"].split("/")))
        self.assertEqual(get(self.staff,mine).status_code,409)
        self.assertEqual(self.staff.get(mine+path+"2?basis="+sha).status_code,409)
        with self.store.connect(True) as db:
            db.execute("UPDATE reimbursement_files SET sha256=? WHERE batch=? AND id=?",(doc["sha256"],*doc["ref"].split("/")))
        source.write_bytes(raw)
        with self.store.connect(True) as db:
            db.execute("UPDATE reimbursement_page_proofs SET jpeg=?",(b"wrong archived bytes",))
        self.assertEqual(get(self.staff,mine,crop=1).status_code,409)

    def test_signed_manual_rule_keeps_its_exact_company_text(self):
        boss=self.app.test_client()
        boss.post("/api/local/review-identity",json={"role":"admin"})
        rule=boss.post("/api/rules",json={"name":"项目耗材","basis":"核对费用归属和签收人。"}).json["rule"]
        cid=self.submit().json["id"]
        base=self.base+"/review/"+cid
        info=self.finance.get(base).json
        self.assertEqual(info["available_rules"][0]["id"],rule["id"])
        updated=boss.put("/api/rules/"+rule["id"],json={"name":"项目耗材","basis":"核对安装项目签收记录。","revision":1})
        self.assertEqual(updated.status_code,200)
        decision={"action":"return","version":1,"line":2,"rule":{"id":rule["id"],"revision":1},"note":"请补签收记录。"}
        self.assertEqual(self.finance.post(base+"/decision",json=decision).status_code,409)
        decision["rule"]["revision"]=2
        self.assertEqual(self.finance.post(base+"/decision",json=decision).status_code,200)
        self.assertEqual(boss.delete("/api/rules/"+rule["id"],json={"revision":2}).status_code,200)
        signed=self.staff.get(self.base+"/mine/"+cid).json["history"][-1]["rule"]
        self.assertEqual(signed,{"id":rule["id"],"revision":2,"name":"项目耗材","basis":"核对安装项目签收记录。"})

    def test_concurrent_signatures_see_other_committed_claims(self):
        urls=[self.base+"/review/"+self.submit(headers={"Idempotency-Key":"parallel-claim-0"+str(i)}).json["id"] for i in (1,2)]
        decisions=[{"version":1,"action":"approve","check_signature":self.finance.get(url).json["checks"]["signature"]} for url in urls]
        def sign(i):
            return self.app.test_client().post(urls[i]+"/decision",json=decisions[i]).status_code
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(sign,(0,1))),[200,409])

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
