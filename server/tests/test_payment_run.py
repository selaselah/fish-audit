from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from main import create_app
from payment_request import PROFILE, normalize
from storage import Store


class PaymentRunTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name))
        self.request = normalize({"payer":"合成采购方","currency":"CNY","total":"15","recipients":[
            {"name":"合成供货方","amount":"12","expenses":[{"description":"设备款","amount":"10"},
                                                     {"description":"安装费","amount":"2"}]},
            {"name":"合成运输方","amount":"3","expenses":[{"description":"运费","amount":"3"}]}]})

    def create(self, workspace="local", user=None):
        ident = uuid4().hex
        doc = {"id":"d01","name":"合成合同.pdf","ext":".pdf","size":4,"sha256":"a"*64}
        return self.store.create(ident, "合成付款", [doc], ident, ident, PROFILE, workspace, user,
                                 payment_request=self.request)

    def app(self, mode):
        with patch.dict("os.environ",{"AUDIT_ACCESS_MODE":mode,"AUDIT_PUBLIC_ORIGIN":""}):
            return create_app(self.store, Mock())

    def test_snapshots_remember_each_interruption_and_guard_retry_under_writer_lock(self):
        client = self.app("local").test_client()
        ident = self.create()
        path = "/api/cases/"+ident
        self.assertEqual(self.store.claim(), ident)
        self.store.progress(ident,"extract",34,"读取第 1 页",("d01",1,"read"))
        self.store.fail(ident,"模拟中断")
        events = client.get(path).json["events"]
        first = events[-1]["seq"]
        self.assertEqual(events[0]["run"]["target"],1)
        self.assertEqual(events[-1]["run"], {"target":1,"stage":"extract","percent":34,"doc":"d01","page":1,
                         "operation":"read","document_sha256":"a"*64,"page_sha256":None})
        for payload in ({"rev":False,"failure":first},{"rev":0},{"rev":0,"failure":0},{"rev":0,"failure":first,"other":1}):
            self.assertEqual(client.post(path+"/retry",json=payload).status_code,400)
        self.assertEqual(client.post(path+"/retry",json={"rev":0,"failure":first}).status_code,202)
        self.assertEqual(client.post(path+"/retry",json={"rev":0,"failure":first}).status_code,409)
        self.store.claim()
        self.store.progress(ident,"expert",92,"检查本次安装费")
        self.store.fail(ident,"再次中断")
        events = client.get(path).json["events"]
        failures = [e for e in events if e["stage"]=="failed"]
        self.assertEqual([e["run"]["stage"] for e in failures],["extract","expert"])
        self.assertIsNone(failures[-1]["run"]["doc"])
        self.assertEqual(client.post(path+"/retry",json={"rev":0,"failure":first}).status_code,409)
        self.assertEqual(client.post(path+"/retry").status_code,202)
        self.store.claim()
        self.store.fail(ident,"旧客户端重试")
        self.assertEqual(client.post(path+"/retry",json={}).status_code,202)

    def test_walkthrough_checks_revision_expense_event_and_company_roles(self):
        app = self.app("saas")
        def member(login, token=None):
            client = app.test_client()
            res = client.post("/api/auth/register",json={"login":login,"name":login,"password":"synthetic-payment-123",
                              "workspace":"合成企业","invite":token})
            self.assertEqual(res.status_code,201,res.json)
            return client,res.json,{"X-CSRF-Token":res.json["csrf"]}
        admin,account,headers = member("run-admin")
        wid = account["selected"]
        def invite(role):
            res = admin.post("/api/workspaces/"+wid+"/invites",headers=headers,json={"role":role})
            return member("run-"+role,res.json["token"])
        employee,owner,eh = invite("employee")
        finance,_,fh = invite("auditor")
        legal,_,lh = invite("legal")
        outsider,other,oh = member("run-outsider")
        ident = self.create(wid,owner["user"])
        path = "/api/w/"+wid
        evt = finance.get(path+"/cases/"+ident).json["events"][0]
        self.assertEqual(evt["run"]["target"],1)
        self.assertNotIn("run", employee.get(path+"/cases/"+ident).json["events"][0])
        context = {"screen":"case","case_id":ident,"run":"1","run_event":str(evt["seq"]),"payrow":"1","run_fee":"payment/expense/1/2"}
        def save(client,csrf,where=path,**changes):
            return client.post(where+"/walkthrough",headers=csrf,json={
                "id":uuid4().hex,"text":"合成走查","context":{**context,**changes}})
        self.assertEqual(save(finance,fh).status_code,201)
        self.assertEqual(save(admin,headers).status_code,201)
        self.assertEqual(save(employee,eh).status_code,403)
        self.assertEqual(save(legal,lh).status_code,403)
        self.assertEqual(save(outsider,oh,"/api/w/"+other["selected"]).status_code,404)
        other_case = self.create(wid,owner["user"])
        for changes, expected in (({"run":"2"},404),({"case_id":other_case},404),({"payrow":"2"},400),
                                  ({"run_fee":"payment/expense/1/3"},404),({"rev":1},400)):
            self.assertEqual(save(finance,fh,**changes).status_code,expected,changes)
        url = "/w/"+wid+"/workpaper/"+ident
        self.assertEqual(finance.get(url,query_string={"run":"1","run_event":evt["seq"]}).status_code,302)
        for query in ("run_event=1","run=1&run_event=0","run=1&run_event=1&rev=1","run=1&run=1",
                      "run=1&payrow=2&run_fee=payment/expense/1/1"):
            self.assertEqual(finance.get(url+"?"+query).status_code,400,query)

    def test_migration_leaves_legacy_events_without_a_guessed_worker_position(self):
        ident = self.create()
        with self.store.connect(True) as db:
            db.execute("ALTER TABLE events DROP COLUMN run_snapshot")
        upgraded = Store(self.store.root)
        historical = upgraded.detail(ident,with_run_events=True)["events"]
        self.assertNotIn("run",historical[0])
        upgraded.claim()
        upgraded.progress(ident,"prepare",4,"分配原件",("d01",None,"prepare"))
        self.assertEqual(upgraded.detail(ident,with_run_events=True)["events"][-1]["run"]["operation"],"prepare")

    def test_recorded_page_checks_its_event_document_and_image_bytes(self):
        client = self.app("local").test_client()
        ident = self.create()
        self.store.claim()
        folder = self.store.files/ident/"d01"
        folder.mkdir(parents=True)
        raw = b"isolated page bytes"
        digest = sha256(raw).hexdigest()
        (folder/"1.jpg").write_bytes(raw)
        with self.store.connect(True) as db:
            db.execute("INSERT INTO pages(case_id,doc,number,sha256,width,height,text) VALUES(?,'d01',1,?,1,1,'')",
                       (ident,digest))
        self.store.progress(ident,"extract",20,"读入原页",("d01",1,"read"))
        event = self.store.detail(ident,with_run_events=True)["events"][-1]
        page = "/api/cases/"+ident+"/documents/d01/pages/1?run_event="+str(event["seq"])
        self.assertEqual(event["run"]["page_sha256"],digest)
        with client.get(page) as response:
            self.assertEqual(response.data,raw)
            self.assertEqual(response.headers["X-Original-SHA256"],digest)
        self.assertEqual(client.get(page+"&rev=1").status_code,400)
        self.assertEqual(client.get(page+"&run_event=1").status_code,400)
        other = self.create()
        self.assertEqual(client.get(page.replace(ident,other)).status_code,404)
        (folder/"1.jpg").write_bytes(b"changed image")
        self.assertEqual(client.get(page).status_code,409)
        with self.store.connect(True) as db:
            db.execute("UPDATE pages SET sha256=? WHERE case_id=?",(sha256(b"changed image").hexdigest(),ident))
        self.assertEqual(client.get(page).status_code,409)
        (folder/"1.jpg").write_bytes(raw)
        with self.store.connect(True) as db:
            db.execute("UPDATE pages SET sha256=? WHERE case_id=?",(digest,ident))
            db.execute("UPDATE docs SET sha256=? WHERE case_id=?",("f"*64,ident))
        self.assertEqual(client.get(page).status_code,409)
