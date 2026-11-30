import hashlib
import json
import os
import tempfile
import threading
import unittest
from io import BytesIO
from pathlib import Path
from urllib.error import HTTPError
from unittest.mock import Mock, patch

from main import create_app
from payment_chat import selection
from payment_request import PROFILE, normalize
from storage import Store, encode


class PaymentChatTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env=patch.dict(os.environ,{"AUDIT_ACCESS_MODE":"local","OPENAI_API_KEY":""})
        env.start();self.addCleanup(env.stop)
        self.store=Store(Path(tmp.name))
        self.app=create_app(self.store,Mock())
        self.client=self.app.test_client()
        self.base=self.paper("synthetic")+"/reports/1/chat"
        self.ask={"key":"synthetic-question-01","question":"第一行为什么要核对收款账号？"}
        self.trace={"model":"fixture","response_id":"synthetic-reply"}
        self.answer={"kind":"findings","rows":[],"findings":["F02-1"],"facts":[]}
        self.selected={"answer":{"kind":"findings","refs":["F02-1"]}}

    def paper(self,cid,workspace="local",user=None):
        rows=[{"name":name,"amount":"1.00","account":"000000123456","reference":"合同"+str(i)} for i,name in enumerate(("演练甲","演练乙"),1)]
        instruction=normalize({"payer":"演练采购方","currency":"CNY","total":"2.00","recipients":rows})
        self.store.create(cid,"合成演练",[],cid,cid,PROFILE,workspace,user,payment_request=instruction)
        facts=[{"id":f"d0{i}/p1/f1","doc":f"d0{i}","page":1,"field":"contract_account","status":"anchored",
                "label":"收款账号","quote":"合同收款账号：000000123456","value":"000000123456"} for i in (1,2)]
        findings=[{"id":f"F02-{i}","rule":"F02","title":"收款依据","status":"missing","detail":f"第 {i} 行待核",
                   "evidence":[f"payment/recipient/{i}",f"d0{i}/p1/f1"]} for i in (1,2)]
        report={"case_id":cid,"result":{"verdict":"review"},"findings":findings,
                "graph":{"payment_request":instruction,"documents_by_kind":{},"facts":facts,"edges":[]}}
        with self.store.connect(True) as db:
            for rev in (1,2):
                text=encode({**report,"edition":rev})
                db.execute("INSERT INTO reports VALUES(?,?,'2026-11-29',?,?)",(cid,rev,hashlib.sha256(text.encode()).hexdigest(),text))
        return ("/api" if workspace=="local" else "/api/w/"+workspace)+"/cases/"+cid

    def test_answers_stay_with_their_row_version_and_subsequent_questions_carry_context(self):
        url=self.base+"?payrow=1"
        with patch("payment_chat.structured",return_value=(self.selected,self.trace)) as model:
            response=self.client.post(url,json=self.ask)
            self.assertEqual(response.status_code,200,response.json)
            args=model.call_args.args
            payload=json.loads(args[2][0]["text"])
            self.assertEqual(payload["scope"],"1")
            self.assertEqual(set(payload["rows"]),{"1"})
            self.assertEqual([c[0] for c in payload["checks"]],["F02-1"])
            self.assertEqual([f[0] for f in payload["evidence"]],["d01/p1/f1"])
            self.assertNotIn("000000123456",args[2][0]["text"])
            self.assertEqual(self.client.post(url,json=self.ask).json,response.json)
            self.assertEqual(model.call_count,1)
            self.assertEqual(self.client.post(url,json={**self.ask,"question":"别的问题"}).status_code,409)
            self.client.post(url,json={"key":"synthetic-question-02","question":"刚才那条要补什么资料？"})
            follow=json.loads(model.call_args.args[2][0]["text"])
            self.assertEqual(follow["history"],[{"question":self.ask["question"],"selection":self.answer}])
        self.assertEqual(len(self.client.get(url).json["turns"]),2)
        for other in (self.base,self.base+"?payrow=2",url.replace("/1/chat","/2/chat")):
            self.assertEqual(self.client.get(other).json["turns"],[])
        self.assertEqual(self.client.get(self.base+"?payrow=99").status_code,404)

    def test_payment_conversation_includes_older_row_questions_once_and_pins_its_revision(self):
        url=self.base+"?thread=payment"
        with patch("payment_chat.structured",return_value=({"answer":{"kind":"summary","refs":[]}},self.trace)) as model:
            for key in ("1","2"):
                self.assertEqual(self.client.post(self.base+"?payrow="+key,json=self.ask).status_code,200)
            question={**self.ask,"question":"整笔付款的审核建议是什么？"}
            saved=self.client.post(url,json=question)
            self.assertEqual(saved.status_code,200)
            history=json.loads(model.call_args.args[2][0]["text"])["history"]
            self.assertEqual([p["payrow"] for p in history],["1","2"])
            self.assertEqual(self.client.post(url,json=question).json,saved.json)
            self.assertEqual(model.call_count,3)
        turns=self.client.get(url).json["turns"]
        self.assertEqual([t["payrow"] for t in turns],["1","2",""])
        self.assertEqual(self.client.get(url+"&before="+str(turns[-1]["seq"])).json["turns"],turns[:2])
        self.assertFalse(self.client.get(url.replace("/1/chat","/2/chat")).json["turns"])
        self.assertEqual(self.client.get(url+"&payrow=1").status_code,400)

    def test_named_and_recent_sources_survive_large_candidate_windows(self):
        facts = [{"id":f"d01/p1/f{i}", "doc":"d01", "label":"验收结论", "field":"acceptance_result",
                  "quote":"相同的识别引文", "status":"anchored", "source_line":{"number":i, "text":"原行 "+str(i)}}
                 for i in range(1, 205)]
        checks = [{"id":f"F03-{i}", "title":"付款依据", "detail":"验收情况待核", "status":"missing", "evidence":[f["id"]]}
                  for i,f in enumerate(facts, 1)]
        report = {"graph":{"facts":facts, "documents":[{"id":"d01", "ext":".pdf"}]}, "findings":checks, "result":{}}
        history = [{"question":"上一条", "selection":{"kind":"evidence", "facts":["d01/p1/f203"], "findings":[]}}]
        answer = {"answer":{"kind":"evidence", "refs":["d01/p1/f202"]}}
        with patch("payment_chat.structured", return_value=(answer,self.trace)) as model:
            saved = selection(report,None,history,"请打开字段 D01/P1/F202 的原行。")
            payload = json.loads(model.call_args.args[2][0]["text"])
        self.assertEqual(saved["facts"],["d01/p1/f202"])
        self.assertEqual(len(payload["evidence"]),100)
        self.assertEqual(payload["evidence"][0],["d01/p1/f202","验收结论","anchored","原行 202"])
        self.assertIn("d01/p1/f203",[r[0] for r in payload["evidence"]])
        self.assertEqual(len(payload["checks"]),180)
        self.assertEqual(payload["checks"][0][0],"F03-202")
        with patch("payment_chat.structured",return_value=(answer,self.trace)) as model:
            result = selection(report,None,[],"检查 F03-202 直接引用了哪个原件字段？")
            payload = json.loads(model.call_args.args[2][0]["text"])
            self.assertEqual(result["facts"],["d01/p1/f202"])
            self.assertEqual(payload["evidence"][0][0],"d01/p1/f202")
            self.assertEqual(payload["cited_fields"],{"F03-202":["d01/p1/f202"]})
        report["graph"]["documents"][0]["ext"] = ".jpg"
        with patch("payment_chat.structured", return_value=(answer,self.trace)) as model:
            selection(report,None,history,"给我 d01/p1/f202 的识别引文。")
            self.assertEqual(json.loads(model.call_args.args[2][0]["text"])["evidence"][0][-1],"相同的识别引文")

    def test_named_field_never_returns_an_unrelated_source_or_check(self):
        report = self.store.report("synthetic",1)["report"]
        for selected,question,row in [
                ({"kind":"evidence","refs":["d02/p1/f1"]},"d01/p1/f1 的字段原文？",None),
                ({"kind":"findings","refs":["F02-2"]},"d01/p1/f1 影响哪项检查？",None),
                ({"kind":"summary"},"帮我看 d01/p1/f11。",None),
                ({"kind":"evidence","refs":["d01/p1/f1"]},"请对照 d01/p1/f1 与 d02/p1/f1。",
                 {"key":"1","checks":["F02-1"],"facts":["d01/p1/f1"]})]:
            with self.subTest(selected=selected,question=question), patch("payment_chat.structured",return_value=({"answer":selected},self.trace)):
                result = selection(report,row,[],question)
                self.assertEqual((result["kind"],result["facts"],result["findings"]),("unsupported",[],[]))
        with patch("payment_chat.structured",return_value=({"answer":{"kind":"findings","refs":["F02-2","F02-1"]}},self.trace)):
            result = selection(report,None,[],"哪项检查引用 d01/p1/f1？")
            self.assertEqual(result["findings"],["F02-1"])

    def test_named_check_can_only_return_its_archived_basis_or_cited_fields(self):
        report = self.store.report("synthetic",1)["report"]
        for check in report["findings"]:
            check["basis"] = "本版归档的收款依据，核对合同所列收款方。"
        report["policy"] = {"version":"合成旧版", "rule_sources":{"F02":["payment"],"H07":["follow-up"]},
                            "sources":{"payment":{"title":"演练付款制度","locator":"第八节"},"follow-up":{"title":"另一程序的制度"}}}
        row = {"key":"1","checks":["F02-1"],"facts":["d01/p1/f1"]}
        for kind, refs, question, scope, expected in [
                ("basis",["F02-1","F02-2"],"按 finding/f02-1，只看本版的执行依据。",None,["F02-1"]),
                ("basis",["F02-1"],"F02-2 的依据是什么？",row,[]),
                ("basis",["F02-1"],"对照 F02-1/F02-2 的执行依据。",row,[]),
                ("findings",["F02-1"],"请解释检查 F02-11。",row,[]),
                ("basis",["F02-1"],"Z99-0 的执行依据是什么？",None,[]),
                ("evidence",["d02/p1/f1","d01/p1/f1"],"F02-1 引用了哪一项原文？",None,["d01/p1/f1"]),
                ("basis",["F02-1"],"F02-1 与 d02/p1/f1 如何对应？",None,[]),
                ("summary",[],"为什么 F02-2 是待核？",row,[])]:
            with self.subTest(question=question), patch("payment_chat.structured",return_value=({"answer":{"kind":kind,"refs":refs}},self.trace)) as model:
                result = selection(report,scope,[],question)
                self.assertEqual(result["kind"],kind if expected else "unsupported")
                self.assertEqual(result["facts"]+result["findings"],expected)
                payload = json.loads(model.call_args.args[2][0]["text"])
                if expected:
                    self.assertEqual(payload["cited_fields"]["F02-1"],["d01/p1/f1"])
                    self.assertEqual(payload["checks"][0][-1],report["findings"][0]["basis"])
                    self.assertEqual(payload["policy"],{"version":"合成旧版","rule_sources":{"F02":["payment"]},
                                                        "sources":{"payment":["演练付款制度","第八节",None]}})

    def test_procedure_answers_require_archived_basis_and_preserve_contract_numbers(self):
        report = self.store.report("synthetic",1)["report"]
        report["graph"]["payment_request"]["recipients"][0]["reference"] = "F02-75"
        with patch("payment_chat.structured",return_value=({"answer":{"kind":"payment","refs":["1"]}},self.trace)) as model:
            result = selection(report,None,[],"合同号 F02-75 的收款行是哪一行？")
            self.assertEqual(result["rows"],["1"])
            schema = model.call_args.args[3]["properties"]["answer"]["anyOf"]
            self.assertFalse(any("basis" in choice["properties"]["kind"]["enum"] for choice in schema))

    def test_invalid_model_references_and_duplicate_in_flight_questions(self):
        url=self.base+"?payrow=1"
        with patch("payment_chat.structured",return_value=({"answer":{"kind":"findings","refs":["F02-2"]}},self.trace)):
            self.assertEqual(self.client.post(url,json=self.ask).status_code,502)
        self.assertEqual(self.client.get(url).json["turns"][0]["status"],"failed")
        started,finish=threading.Event(),threading.Event()
        def model(*_):
            started.set()
            self.assertTrue(finish.wait(10))
            return {"answer":{"kind":"evidence","refs":["d01/p1/f1"]}},self.trace
        with patch("payment_chat.structured",side_effect=model) as request_model:
            response=[]
            def submit():
                response.append(self.app.test_client().post(url,json=self.ask).status_code)
            worker=threading.Thread(target=submit)
            worker.start()
            try:
                self.assertTrue(started.wait(5))
                duplicate=self.client.post(url,json=self.ask)
                self.assertEqual((duplicate.status_code,duplicate.json["turn"]["status"]),(202,"pending"))
                self.assertEqual(self.client.post(url,json={**self.ask,"key":"synthetic-question-02"}).status_code,409)
            finally:
                finish.set();worker.join()
            self.assertEqual(response,[200])
            self.assertEqual(request_model.call_count,1)
        turns=self.client.get(url).json["turns"]
        self.assertEqual([(t["status"],t["answer"]["facts"]) for t in turns],[("done",["d01/p1/f1"])])

    def test_expired_service_key_keeps_the_question_and_issued_workpaper(self):
        url=self.base+"?payrow=1"
        before=self.client.get(url).json["sha256"]
        for code,reason in (("expired_secret_key","密钥已过期"),("token_invalidated","凭据已失效"),("invalid_api_key","凭据验证失败")):
            with self.subTest(code=code):
                body=BytesIO(json.dumps({"error":{"code":code,"message":"private-provider-detail"}}).encode())
                failure=HTTPError("https://api.openai.com/v1/responses",401,"Unauthorized",{},body)
                with patch.dict(os.environ,{"OPENAI_API_KEY":"synthetic-test"}), patch("model.urlopen",side_effect=failure) as upstream:
                    response=self.client.post(url,json=self.ask)
                self.assertEqual(response.status_code,503)
                self.assertIn(reason,response.json["error"])
                self.assertNotIn("private-provider-detail",response.json["error"])
                upstream.assert_called_once()
        saved=self.client.get(url).json["turns"][0]
        self.assertEqual((saved["status"],saved["answer"],saved["error"]),("failed",None,response.json["error"]))
        with patch("payment_chat.structured",return_value=(self.selected,self.trace)):
            success=self.client.post(url,json=self.ask).json
        self.assertEqual((success["turn"]["seq"],success["turn"]["status"],success["sha256"]),(saved["seq"],"done",before))

    def test_private_workspace_history_and_employee_permissions(self):
        def register(login,token=None):
            client=self.app.test_client()
            res=client.post("/api/auth/register",json={"login":login,"name":login,"password":"synthetic-password-17",
                                                      "workspace":"合成企业","invite":token})
            self.assertEqual(res.status_code,201,res.json)
            return client,res.json,{"X-CSRF-Token":res.json["csrf"]}
        admin,account,csrf=register("chat-owner")
        wid=account["selected"]
        def join(login,role):
            token=admin.post("/api/workspaces/"+wid+"/invites",headers=csrf,json={"role":role}).json["token"]
            return register(login,token)
        auditor,_,auditor_csrf=join("chat-reviewer","auditor")
        employee,staff,_=join("chat-employee","employee")
        base=self.paper("private",wid,staff["user"])+"/reports/1/chat"
        with patch("payment_chat.structured",return_value=(self.selected,self.trace)):
            self.assertEqual(admin.post(base,json=self.ask,headers=csrf).status_code,200)
            self.assertEqual(auditor.get(base).json["turns"],[])
            self.assertEqual(auditor.get(base+"?thread=payment").json["turns"],[])
            self.assertEqual(auditor.post(base,json=self.ask,headers=auditor_csrf).status_code,200)
        self.assertEqual(len(admin.get(base).json["turns"]),1)
        self.assertEqual(employee.get(base).status_code,403)
        self.assertEqual(employee.get(base+"?thread=payment").status_code,403)
        self.assertEqual(self.client.get(base).status_code,401)
        foreign,_,_=register("chat-outsider")
        self.assertIn(foreign.get(base).status_code,(403,404))
