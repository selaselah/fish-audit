import json
import unittest
from unittest.mock import patch

import batch_field_fixture as fixture
import test_payment_attachment_citations as citations
import test_payment_batch as batch


class ScopedChatTests(unittest.TestCase):
    setUp = batch.PaymentBatchTests.setUp
    issue = citations.DeclaredCitationsTests.issue

    def prepare(self):
        self.issue(fixture.application(),fixture.materials(misread=False))
        self.url+="/chat?thread=payment"
        self.member="payment/expense/2/1"
        self.transcript=[]

    def ask(self,scope,question,kind,refs,**overrides):
        def pick(model,instruction,content,schema,name):
            self.transcript.append(json.loads(content[0]["text"]))
            return {"answer":{"kind":kind,"refs":refs}},{"model":"fixture","response_id":"scope-test"}
        data={"key":f"scope-question-{len(self.transcript):04d}","question":question}
        if scope:
            data.update(scope=scope,basis=self.bundle["sha256"])
        with patch("payment_chat.structured",side_effect=pick):
            return self.client.post(self.url,json={**data,**overrides})

    def test_model_receives_only_the_submitted_split_and_explicit_original_round_trip(self):
        self.prepare()
        scores={f["evidence"][1]:f["id"] for f in self.bundle["report"]["findings"] if f["rule"]=="F09"}
        service,extra=scores[self.member],scores["payment/expense/2/2"]
        result=self.ask(self.member,"这笔分配的票面金额？","invoice_items",[service])
        self.assertEqual(result.status_code,200,result.json)
        turn=result.json["turn"]
        self.assertEqual((turn["payrow"],turn["scope"]),("",self.member))
        self.assertEqual(set(self.transcript[-1]["rows"]),{self.member})
        self.assertNotIn(extra,[f[0] for f in self.transcript[-1]["checks"]])
        self.assertNotIn("result",self.transcript[-1])
        item,=turn["answer"]["items"]
        self.assertEqual((item["invoice_amount"],item["source"]["line"],item["source"]["expense"]),("2000.00",6,self.member))
        response=self.ask("document/d02","这份发票印了哪些费用和金额？","invoice_items",[service,extra])
        self.assertEqual(response.status_code,200,response.json)
        pairs=[(i["description"],i["invoice_amount"],i["source"]["line"]) for i in response.json["turn"]["answer"]["items"]]
        self.assertEqual(pairs,[(batch.PROJECT,"2000.00",6),(fixture.EXTRA,"800.00",7)])
        self.assertEqual({f[0].split("/")[0] for f in self.transcript[-1]["evidence"]},{"d02"})
        self.assertFalse(self.transcript[-1]["history"])
        self.ask(self.member,"这里申报多少？","payment",[self.member])
        self.assertEqual([x["question"] for x in self.transcript[-1]["history"]],["这笔分配的票面金额？"])
        self.ask(None,"整笔付款的结论？","summary",[])
        self.assertFalse(self.transcript[-1]["history"])
        turns=self.client.get(self.url).json["turns"]
        self.assertEqual([t.get("scope") for t in turns],[self.member,"document/d02",self.member,None])
        self.assertEqual(self.client.get(self.url.replace("thread=payment","payrow=2")).json["turns"],[])
        whole=self.ask("payment/request","整单申报金额？","payment",[self.member]).json["turn"]["answer"]
        self.assertEqual(whole["available"],4)
        self.assertEqual(self.transcript[-1]["payment_total"],"6400.00")
        self.assertEqual([h["question"] for h in self.transcript[-1]["history"]],["整笔付款的结论？"])

    def test_conflicting_finding_other_fee_unknown_scope_and_stale_edition(self):
        self.prepare()
        service=next(f["id"] for f in self.bundle["report"]["findings"] if f["rule"]=="F09" and self.member in f["evidence"])
        other=next(f["id"] for f in self.bundle["report"]["findings"] if f["rule"]=="F09" and "payment/expense/2/2" in f["evidence"])
        self.assertEqual(self.ask(self.member,"规则 "+other+" 通过了吗？","findings",[service]).json["turn"]["answer"]["kind"],"unsupported")
        self.assertEqual(self.ask(self.member,"设备调试费是多少钱？","invoice_items",[service]).json["turn"]["answer"]["kind"],"unsupported")
        self.assertEqual(self.ask(self.member,"d01 原票上的金额？","invoice_items",[service]).json["turn"]["answer"]["kind"],"unsupported")
        self.assertEqual(self.ask(self.member,"看这个票面项目","invoice_items",[other]).status_code,502)
        self.assertEqual(self.ask(self.member,"金额？","payment",[self.member],basis="0"*64).status_code,409)
        for key,status in [("document/d03",404),("payment/expense-line/4",404),("payment/expense/3/1",404),("payment/expense-line/01",400)]:
            self.assertEqual(self.ask(key,"给我看看","summary",[]).status_code,status)
        response=self.ask("payment/expense-line/2","两笔申报金额？","payment",["payment/expense/1/2",self.member])
        self.assertEqual([i["amount"] for i in response.json["turn"]["answer"]["items"]],["3000.00","2000.00"])

    def test_explicit_fee_or_payee_within_same_scope_cannot_pick_another_application(self):
        self.prepare()
        scores={f["evidence"][1]:f["id"] for f in self.bundle["report"]["findings"] if f["rule"]=="F09"}
        service,extra=scores[self.member],scores["payment/expense/2/2"]
        question="乙方发票上设备调试费是多少？"
        wrong=self.ask("document/d02",question,"invoice_items",[service]).json["turn"]["answer"]
        self.assertEqual(wrong["kind"],"unsupported")
        matched=self.ask("document/d02",question,"invoice_items",[service,extra]).json["turn"]["answer"]
        self.assertEqual([(i["invoice_amount"],i["source"]["line"]) for i in matched["items"]],[("800.00",7)])
        both=self.ask("document/d02","现场服务费和设备调试费分别多少？","invoice_items",[extra]).json["turn"]["answer"]
        self.assertEqual(both["kind"],"unsupported")
        mixed=self.ask("payment/request","d02 上的会场布置费和现场服务费分别多少？","invoice_items",[scores["payment/expense/1/1"],service]).json["turn"]["answer"]
        self.assertEqual(mixed["kind"],"unsupported")
        split=self.ask("payment/expense-line/2","付给演练乙服务公司多少？","payment",["payment/expense/1/2",self.member]).json["turn"]["answer"]
        self.assertEqual([i["amount"] for i in split["items"]],["2000.00"])

    def test_inventory_covers_four_actual_native_rows_and_keeps_the_amount_discrepancy(self):
        request=fixture.application()
        parts=request["expense_lines"][-1]["allocations"]
        for description,amount in [("试运行费","180"),("巡检费","220")]:
            request["expense_lines"].append({"description":description,"amount":amount,"allocations":[{**parts[0],"amount":amount}]})
        request["total"]="6800"
        documents=fixture.materials(misread=False)
        name,_,reading,kind,targets=documents[1]
        lines=["项目名称 | 数量 | 含税金额（人民币元）",batch.PROJECT+" | 1 项 | 2000.00",fixture.EXTRA+" | 1 项 | 750.00",
               "试运行费 | 1 项 | 180.00","巡检费 | 1 项 | 220.00"]
        raw=batch.original([*reading["facts"],*({"quote":s} for s in lines)],False)
        documents[1]=(name,raw,reading,kind,[*targets,{"expense":4},{"expense":5},{"expense":1}])
        self.issue(request,documents)
        self.url+="/chat?thread=payment"
        self.transcript=[]
        result=self.ask("document/d02","这份原件对应全部哪些费用？","invoice_inventory",[])
        self.assertEqual(result.status_code,200,result.json)
        answer=result.json["turn"]["answer"]
        self.assertEqual(answer["available"],4)
        self.assertEqual([(r["expense_line"],r["source"]["line"]) for r in answer["items"]],[(2,6),(3,7),(4,8),(5,9)])
        extra=answer["items"][1]
        self.assertEqual((extra["amount"],extra["invoice_amount"],extra["difference"]),("800.00","750.00","50.00"))
        self.assertEqual(extra["source"]["source_sha256"],batch.sha(raw))
        summary=self.ask("payment/expense/2/2","这笔分配有哪些检查？","summary",[]).json["turn"]["answer"]
        self.assertIsNone(summary["scope_verdict"])
        self.assertGreater(summary["counts"]["issue"],0)
