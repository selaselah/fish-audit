import copy
import unittest

from config import PERFORMANCE
from contract_changes import verify_sources
from controls import VERSION, execute
from performance import compute, verify_findings
from payment_amendments import seal_edges, verify_order_evidence
from test_contract_changes import CHANGE
from test_invoice_conditions import ACK, INVOICE
from test_performance import BANK_DOC, CONTRACT, RECEIPT, WARRANTY, material


OLD = "第二期：最终验收合格后支付60%"
NEW = "第二期：最终验收合格且买方收到本合同对应的发票后支付60%"
AMENDMENT = [
    *CHANGE[:6], ("change_scope","变更范围","仅新增第二期验收款收票前提，其余条款不变"),
    ("previous_payment_stage","原付款条款",OLD), ("revised_payment_stage","变更后付款条款",NEW),
    ("change_timing","变更适用时点","仅适用于本协议生效后支付的第二期验收款"),
    ("change_effect_clause","协议生效条款","本协议自双方盖章之日起生效"),
    ("buyer_sealed_on","甲方盖章日期","2026-09-16"), ("seller_sealed_on","乙方盖章日期","2026-09-18"),
    *CONTRACT[8:10]]
DATED_ACK = [(k,l,"2026-09-22" if k=="invoice_received_on" else v) for k,l,v in ACK]


def fixture(*, ack=DATED_ACK, amendment=AMENDMENT, edit=None, extra=(), omit=(), bank=BANK_DOC, pages=()):
    groups=[CONTRACT,amendment,[*RECEIPT,*ack],WARRANTY,bank,INVOICE,*extra]
    att={f"d03/p1/f{len(RECEIPT)+3}":{"decision":"confirm","source_check":{"fixture":True}}} if ack else {}
    g=material(groups,edit=edit,omissions=omit,attestations=att,extra_pages=pages)
    return g,execute(g,PERFORMANCE)


def by_rule(findings,rule):
    return [f for f in findings if f["rule"]==rule]


class PaymentAmendmentTests(unittest.TestCase):
    def test_prospective_versions(self):
        for seal,ack,condition,timing,edition in [("18",DATED_ACK,"ok","risk","amended"),("22",[],"missing","ok","original"),
                                                   ("21",DATED_ACK,"ok","missing","same_day")]:
            with self.subTest(seal=seal):
                g,fs=fixture(ack=ack,edit=lambda i,k,l,v:"2026-09-"+seal if i==2 and k=="seller_sealed_on" else v)
                self.assertEqual([f["status"] for f in fs if f["rule"] in ("H01","H02","H03")],["ok"]*3)
                stages=by_rule(fs,"H04"); pay,=by_rule(fs,"H05")
                self.assertEqual([f["status"] for f in stages],["ok",condition,"ok"])
                self.assertEqual(pay["status"],timing)
                change=stages[1]["payment_change"]
                self.assertTrue(change["scope_clear"])
                self.assertEqual(change["effective_on"],"2026-09-"+seal)
                self.assertEqual(pay["payment_change"]["applies"],edition)
                self.assertEqual(pay["payment_change"]["paid_on"],"2026-09-21")
                for key in ("original_ref","previous_ref","revised_ref","scope_ref","timing_ref","buyer_date_ref","seller_date_ref"):
                    self.assertIn(change[key],stages[1]["evidence"])
                    self.assertIn(change[key],pay["evidence"])
                self.assertNotIn("payment_change",stages[0])
                self.assertNotIn("payment_change",stages[2])
                if edition!="amended":
                    self.assertNotIn("invoice_receipt",pay)

    def test_unsigned_or_undated_only_holds_this_installment(self):
        for field,value in (("seller_signature","待盖章"),("seller_sealed_on","2026-09-1 8"),("buyer_sealed_on",None)):
            g,fs=fixture(edit=lambda i,k,l,v:value if i==2 and k==field else v)
            self.assertEqual([f["status"] for f in by_rule(fs,"H04")],["ok","risk" if field=="seller_signature" else "missing","ok"])
            self.assertEqual(by_rule(fs,"H02")[0]["status"],"ok")
            self.assertEqual(by_rule(fs,"H05")[0]["payment_change"]["applies"],"pending")
            self.assertNotIn("invoice_receipt",by_rule(fs,"H05")[0])

    def test_unclear_scope_and_source_identity_keep_unrelated_claims_open(self):
        for options in (
            {"edit":lambda i,k,l,v:"YL-999" if i==2 and k=="base_contract_ref" else v},
            {"edit":lambda i,k,l,v:"合同成立之日起适用" if i==2 and k=="change_timing" else v},
            {"edit":lambda i,k,l,v:NEW.replace("60%","65%") if i==2 and k=="revised_payment_stage" else v},
            {"edit":lambda i,k,l,v:OLD.replace("最终","") if i==2 and k=="previous_payment_stage" else v},
            {"omit":[(2,"备注：另行提高终验质量标准")]}, {"extra":[AMENDMENT]},
            {"omit":[(1,"验收款支付前提：买方收到供应方就本合同开具的发票")]},
            {"omit":[(2,"甲方盖章日期：2026-09-25"),(2,"原付款条款："+OLD)]}):
            with self.subTest(options=options):
                _,fs=fixture(**options)
                self.assertEqual(by_rule(fs,"H03")[0]["status"],"missing")
                self.assertFalse(by_rule(fs,"H03")[0]["payment_change"]["scope_clear"])
                self.assertNotEqual(by_rule(fs,"H05")[0]["status"],"ok")

    def test_original_clause_does_not_clear_an_independent_acceptance_failure(self):
        def edit(i,k,l,v):
            if i==2 and k=="seller_sealed_on": return "2026-09-22"
            return "柜温8℃" if k=="measured_result" else v
        _,fs=fixture(ack=[],edit=edit)
        self.assertEqual(by_rule(fs,"H02")[0]["status"],"issue")
        pay=by_rule(fs,"H05")[0]
        self.assertEqual(pay["payment_change"]["applies"],"original")
        self.assertNotEqual(pay["status"],"ok")

    def test_image_only_continuation_prevents_a_definitive_version(self):
        page={"doc":"d02","number":2,"sha256":"scan","text":"","layer":{"type":"image","clause_text_only":False,"lines":{}},
              "extraction":{"output":{"quality":"readable","facts":[{"field":"other","value":"另见附件","quote":"另见附件","region":"top"}]}}}
        _,fs=fixture(pages=[page])
        self.assertFalse(by_rule(fs,"H03")[0]["payment_change"]["scope_clear"])
        self.assertEqual(by_rule(fs,"H05")[0]["status"],"missing")

    def test_each_receipt_uses_its_own_date(self):
        later=[(k,l,"2026-09-24" if k=="paid_on" else v) for k,l,v in BANK_DOC]
        _,fs=fixture(ack=[],edit=lambda i,k,l,v:"2026-09-22" if i==2 and k=="seller_sealed_on" else v,extra=[later])
        self.assertEqual([(p["payment_change"]["applies"],p["status"]) for p in by_rule(fs,"H05")],
                         [("original","ok"),("amended","missing")])

    def test_reported_seal_dates_remain_distinct_from_effectiveness(self):
        later=[(k,l,"2026-09-24" if k=="paid_on" else v) for k,l,v in BANK_DOC]
        def edit(i,k,l,v):
            if i==2 and k=="seller_signature": return "签章信息待核"
            if i==2 and k=="seller_sealed_on": return "2026-09-22"
            return v
        graph,findings=fixture(edit=edit,extra=[later])
        payments=by_rule(findings,"H05")
        for pay,delta in zip(payments,(-1,2),strict=True):
            change=pay["payment_change"]
            self.assertEqual((change["applies"],change["effective_on"],pay["status"]),("pending",None,"missing"))
            self.assertEqual(change["recorded_order"],{"latest_on":"2026-09-22","days":delta,
                  "evidence":[change["buyer_date_ref"],change["seller_date_ref"],change["paid_ref"]]})
            self.assertIn("所列较晚盖章日",pay["detail"])
        self.assertNotEqual(payments[0]["payment_change"]["paid_ref"],payments[1]["payment_change"]["paid_ref"])
        report={"graph":graph,"findings":findings,"policy":{**VERSION,"profile":PERFORMANCE}}
        verify_findings(report)
        procedures=[{**{k:p[k] for k in ("rule","stage","status","evidence","payment_change")},"observation":p["detail"]} for p in payments]
        report["calls"]={"expert":{"response_id":"synthetic-response","input":{"procedures":copy.deepcopy(procedures)}}}
        for p in payments:
            graph["edges"].extend({"type":"supports_result","from":r,"to":"finding/"+p["id"],"evidence":[r]} for r in p["payment_change"]["recorded_order"]["evidence"])
        verify_order_evidence(report)
        swapped=copy.deepcopy(report);swapped["calls"]["expert"]["input"]["procedures"]=[procedures[0],procedures[0]]
        with self.assertRaises(ValueError):verify_order_evidence(swapped)
        disconnected=copy.deepcopy(report);disconnected["graph"]["edges"].pop()
        with self.assertRaises(ValueError):verify_order_evidence(disconnected)
        payments[0]["payment_change"]["recorded_order"]["days"]=2
        with self.assertRaises(ValueError):verify_findings(report)

    def test_missing_seal_date_has_no_order_and_equal_days_have_no_time_sequence(self):
        for field,value,delta in (("seller_sealed_on",None,None),("seller_sealed_on","2026-09-21",0),
                                  ("buyer_sealed_on","2026-09-23",-2)):
            _,findings=fixture(edit=lambda i,k,l,v:value if i==2 and k==field else v)
            pay,=by_rule(findings,"H05")
            self.assertEqual(pay["payment_change"].get("recorded_order",{}).get("days"),delta)
            if delta==0:self.assertIn("日内先后待核",pay["detail"])

    def test_pending_seal_with_date_is_scoped_to_that_party_and_stage(self):
        for side,notation in (("buyer","未盖章"),("seller","待盖章")):
            with self.subTest(side=side):
                graph,findings=fixture(edit=lambda i,k,l,v:notation if i==2 and k==side+"_signature" else v)
                cited=[f for f in findings if f.get("payment_change",{}).get("seal_notices")]
                self.assertEqual([f["rule"] for f in cited],["H04","H05"])
                phase,payment=cited
                c=phase["payment_change"];notice,=c["seal_notices"]
                self.assertEqual(notice,{"side":side,"notation":notation,"signature_ref":next(f["id"] for f in graph["facts"]
                                 if f["doc"]=="d02" and f["field"]==side+"_signature"),"date_ref":c[side+"_date_ref"],"stated_on":c[side+"_on"]})
                self.assertEqual([f["status"] for f in cited],["risk","risk"])
                self.assertEqual((c["applies"],c["effective_on"]),("pending",None))
                self.assertEqual(payment["payment_change"]["seal_notices"],[notice])
                self.assertEqual([p["status"] for p in by_rule(compute(graph,review_seal_columns=False),"H05")],["missing"])
                procedures=[{**{k:f[k] for k in ("rule","stage","status","evidence","payment_change")},"observation":f["detail"]} for f in cited]
                report={"graph":graph,"findings":findings,"calls":{"expert":{"response_id":"test","input":{"procedures":copy.deepcopy(procedures)}}}}
                for f in cited:
                    graph["edges"].extend({"type":"supports_result","from":ref,"to":"finding/"+f["id"],"evidence":[ref]} for ref in f["evidence"])
                links=seal_edges(findings)
                self.assertEqual(links,[{"type":"compares_amendment_seal_date","from":notice["signature_ref"],"to":notice["date_ref"],
                                        "evidence":[c["effect_ref"],notice["signature_ref"],notice["date_ref"]]}])
                graph["edges"].extend(links)
                verify_order_evidence(report)
                graph["edges"][-1]["to"]=c["buyer_date_ref" if side=="seller" else "seller_date_ref"]
                with self.assertRaises(ValueError):verify_order_evidence(report)
                graph["edges"][-1]["to"]=notice["date_ref"]
                report["calls"]["expert"]["input"]["procedures"][1]["payment_change"]["seal_notices"][0]["signature_ref"]=c["effect_ref"]
                with self.assertRaises(ValueError):verify_order_evidence(report)

    def test_other_party_date_and_duplicate_signing_columns_do_not_establish_a_conflict(self):
        def unsigned(i,k,l,v):
            if i==2 and k=="seller_signature":return "尚未盖章"
            if i==2 and k=="seller_sealed_on":return None
            return v
        _,findings=fixture(edit=unsigned)
        p,=by_rule(findings,"H05");notice,=p["payment_change"]["seal_notices"]
        self.assertEqual((p["status"],notice["side"],notice["date_ref"],notice["stated_on"]),("missing","seller",None,None))
        self.assertFalse(seal_edges(findings))
        _,findings=fixture(edit=unsigned,omit=[(2,"乙方签章：演练乙（已盖章）")])
        self.assertFalse(any(f.get("payment_change",{}).get("seal_notices") for f in findings))

    def test_walkthrough_draft_requires_the_party_and_stage_in_the_issued_report(self):
        from hashlib import sha256
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from uuid import uuid4
        from graph import link_procedures
        from main import create_app
        from storage import Store,encode,stamp

        g,findings=fixture(edit=lambda i,k,l,v:"待盖章" if i==2 and k=="seller_signature" else v)
        pay,=by_rule(findings,"H05");cid="d"*32
        cited=[f for f in findings if f.get("payment_change",{}).get("seal_notices")]
        procedures=[{**{k:f[k] for k in ("rule","stage","status","evidence","payment_change")},"observation":f["detail"]} for f in cited]
        calls={"pages":[],"expert":{"response_id":"example","model":"example","input":{"procedures":procedures}}}
        link_procedures(g,findings,calls)
        paper={"case_id":cid,"policy":VERSION,"findings":findings,"calls":calls,"graph":g}
        with TemporaryDirectory() as temp:
            store=Store(Path(temp));store.create(cid,"签章补件走查",[],cid,cid,PERFORMANCE)
            with store.connect(True) as db:
                for rev in (1,2):
                    if rev==2:
                        g["edges"]=[e for e in g["edges"] if e["type"]!="compares_amendment_seal_date"]
                    payload=encode(paper)
                    db.execute("INSERT INTO reports VALUES(?,?,?,?,?)",(cid,rev,stamp(),sha256(payload.encode()).hexdigest(),payload))
            client=create_app(store,None).test_client()
            def note(side,stage,rev=1,**extra):
                context={"screen":"case","case_id":cid,"rev":rev,"tab":"report","params":{"view":"payment-checks","stage":stage},
                         "anchor":"amendment-seal-"+stage+"-"+side,**extra}
                return client.post("/api/walkthrough",json={"id":uuid4().hex,"text":"请保留补件依据","context":context}).status_code
            self.assertEqual(note("seller",pay["id"]),201)
            self.assertEqual(note("buyer",pay["id"]),404)
            self.assertEqual(note("seller",by_rule(findings,"H04")[0]["id"]),404)
            self.assertEqual(note("seller",pay["id"],2),409)
            self.assertEqual(note("seller",pay["id"],params={"view":"payment-checks","stage":cited[0]["id"]}),400)
            self.assertEqual(len(client.get("/api/walkthrough").json["notes"]),1)

    def test_preserve_disputed_or_ambiguous_bank_records(self):
        g,fs=fixture(omit=[(5,"回单备注：交易已撤销")])
        self.assertNotEqual(by_rule(fs,"H05")[0]["status"],"ok")
        g,fs=fixture(edit=lambda i,k,l,v:"2026-09-2 1" if i==5 and k=="paid_on" else v)
        self.assertEqual(by_rule(fs,"H05")[0]["status"],"missing")

    def test_reconstruct_native_sources_and_decision(self):
        g,fs=fixture()
        report={"graph":g,"findings":fs,"policy":{**VERSION,"profile":PERFORMANCE}}
        source=[CONTRACT,AMENDMENT,[*RECEIPT,*DATED_ACK],WARRANTY,BANK_DOC,INVOICE]
        texts={f"d{i:02d}":"\n".join(l+"："+v if l else v for _,l,v in group) for i,group in enumerate(source,1)}
        read=lambda doc,p:texts[doc]
        verify_sources(report,read);verify_findings(report)
        altered=copy.deepcopy(report)
        by_rule(altered["findings"],"H05")[0]["payment_change"]["applies"]="original"
        with self.assertRaises(ValueError): verify_findings(altered)
        altered=copy.deepcopy(report);altered["graph"]["quality_addenda"]["payments"]["lines"].pop()
        with self.assertRaises(ValueError): verify_sources(altered,read)
        altered=copy.deepcopy(report)
        altered["graph"]["edges"].remove(next(e for e in altered["graph"]["edges"] if e["type"]=="payment_amendment_basis"))
        with self.assertRaises(ValueError): verify_sources(altered,read)
