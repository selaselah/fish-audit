from collections import defaultdict
from copy import deepcopy
import unittest

from controls import FULL_ACCEPTANCE, FULL_TERMS
from acceptance_payments import classify
import payment_identity
from payment_request import ACCOUNT_SINCE, LITERAL_ACCOUNT_SINCE, PROFILE, SCOPE_FORMAT, SCOPE_SINCE, SETTLEMENT_OPINIONS_SINCE, SETTLEMENT_RESERVATIONS_SINCE, attach, check, normalize, shared_accounts, verify
from payment_rows import locations
from performance import Material, applicable


class RecipientEvidenceTests(unittest.TestCase):
    def test_application_dates_and_optional_fields_preserve_existing_request_hashes(self):
        from payment_request import checksum
        base={"payer":"采购方","currency":"CNY","total":"20","recipients":[{"name":"收款方","amount":"20"}]}
        old=normalize(base)
        for empty in ({},{"purpose":"  ","planned_on":""}):
            self.assertEqual(checksum(normalize({**base,"application":empty})),checksum(old))
        details={"purpose":" 本期验收款 ","period_start":"2024-02-29","period_end":"2024-03-01","planned_on":"2024-03-04"}
        request=normalize({**base,"application":details})
        self.assertEqual(request["application"]["purpose"],"本期验收款")
        self.assertEqual(normalize(request),request)
        self.assertNotEqual(checksum(request),checksum(old))
        for invalid in ({"planned_on":"2026-02-29"},{"period_start":"20260201"},{"purpose":"行一\n行二"},
                        {"method":7},{"category":"x"*121},{"accrual_ref":[]},{"period_start":"2026-12-02","period_end":"2026-12-01"},
                        {"budget_verified":True},None):
            with self.subTest(data=invalid),self.assertRaises(ValueError):
                normalize({**base,"application":invalid})

    def setUp(self):
        self.kinds = defaultdict(list)
        self.linked = defaultdict(list)
        self.rows = [{"name":"演练供应方甲","amount":"75.00","account":"000001","reference":"合同01"},
                     {"name":"演练供应方乙","amount":"25.00","account":"000002","reference":"合同01"}]
        for position,row in enumerate(self.rows,1):
            for kind in ("contract","invoice","acceptance"):
                unit = f"{kind}/{position}"
                self.kinds[kind].append(unit)
                printed = {"buyer":"演练付款主体","seller":row["name"],"contract_id":"合同01","currency":"人民币",
                           "unit":"元","total":row["amount"]}
                if kind=="contract":
                    printed.update(contract_account=row["account"],payment_term="验收后一次性全额结算")
                if kind=="acceptance":
                    printed["acceptance_result"]="合格"
                for number,(field,value) in enumerate(printed.items(),1):
                    labels={**payment_identity.LABELS,"contract_account":("合同收款账号",)}
                    quote=labels[field][0]+"："+value if field in labels else value
                    self.linked[unit,field].append({"id":f"{unit}/{field}","field":field,"value":value,"quote":quote,
                                                   "status":"anchored","source_line":{"number":number,"text":quote,"rects":[[.1,.1,.4,.2]]}})

    def graph(self, *, facts=(), **fields):
        graph={"facts":[],"nodes":[],"edges":[],"documents_by_kind":self.kinds,**fields}
        for (unit,field),group in self.linked.items():
            for fact in group:
                if unit.startswith("unit/"):
                    doc, page=unit[5:].rsplit("/p",1)
                    fact.update(unit=unit,doc=doc,page=int(page))
                else:
                    fact.update(doc=unit,page=1)
                graph["facts"].append(fact)
                if fact["status"] in ("anchored","confirmed"):
                    graph["edges"].append({"from":unit,"to":"value/"+fact["id"],"type":field,"evidence":[fact["id"]]})
        graph["facts"].extend(facts)
        return graph

    def findings(self, rows, **graph_fields):
        request = normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":rows})
        result = defaultdict(dict)
        def record(rule,status,detail,evidence,scope=()):
            for index in range(1,len(rows)+1):
                if "payment/recipient/"+str(index) in evidence:
                    result[rule][index] = (status,evidence,scope)
        check(self.graph(payment_request=request,**graph_fields),self.linked,record,FULL_TERMS,FULL_ACCEPTANCE)
        return result

    def test_contract_account_requires_literal_digits_in_the_instruction_quote_and_original(self):
        first=self.rows[0]
        fact,=self.linked["contract/1","contract_account"]
        fact.update(value="０００－００１",quote="合同收款账号：000 001",status="anchored",source_line={"number":1,"text":"合同收款账号：０００－００１"})
        for declared,status in [("０００　００１","ok"),("100001","risk"),("0000001","risk"),("00000①","missing"),
                                ("00000¹","missing"),("00••0001","missing"),("尾号0001","missing"),("","missing")]:
            with self.subTest(declared=declared):
                self.assertEqual(self.findings([{**first,"account":declared}])["F02"][1][0],status)
        for native in ["合同收款账号：00000①","合同收款账号：100001","合同收款账号：***001","付至新账号：000001"]:
            fact["source_line"]["text"]=native
            self.assertEqual(self.findings([first])["F02"][1][0],"missing",native)
        fact["source_line"]["text"]="合同收款账号：000001"
        fact["quote"]="合同收款账号：00000①"
        self.assertEqual(self.findings([first])["F02"][1][0],"missing")
        fact.update(quote="合同收款账号：000001",source_line=None)
        self.assertEqual(self.findings([first])["F02"][1][0],"missing")
        fact.update(status="confirmed",attestation={"decision":"confirm"})
        self.assertEqual(self.findings([first])["F02"][1][0],"ok")

    def test_conflicting_contract_numbers_and_unverified_lines_block_only_their_own_unit(self):
        unit="unit/d01/p2"
        old="contract/1"
        self.kinds["contract"][0]=unit
        for original,field in list(self.linked):
            if original==old:
                self.linked[unit,field]=self.linked.pop((original,field))
        first,=self.linked[unit,"contract_account"]
        second={**first,"id":"d01/p2/f9","quote":"约定收款账号：０００－００１"}
        self.linked[unit,"contract_account"].append(second)
        self.assertEqual(self.findings(self.rows)["F02"][1][0],"ok")
        second.update(value="100001",quote="合同收款账号：100001")
        self.assertEqual(self.findings(self.rows)["F02"][1][0],"missing")
        self.linked[unit,"contract_account"].pop()
        for state in ("visual","disputed","unsupported"):
            pending={"id":"d01/p2/f8","field":"contract_account","doc":"d01","unit":unit,"status":state}
            result=self.findings(self.rows,facts=[pending])["F02"]
            self.assertEqual((result[1][0],result[2][0]),("missing","ok"))
            self.assertIn(pending["id"],result[1][1])
        gap={"id":"d01/p2","doc":"d01","page":2,"field":"contract_account"}
        result=self.findings(self.rows,gaps=[gap])["F02"]
        self.assertEqual(result[1][0],"missing")
        self.assertIn(gap["id"],result[1][1])
        self.assertEqual(self.findings(self.rows,gaps=[{**gap,"id":"d01/p3","page":3}])["F02"][1][0],"ok")

    def test_issued_contract_account_replays_native_line_row_result_and_citations(self):
        request=normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":self.rows})
        graph=self.graph()
        lines=defaultdict(list)
        for f in graph["facts"]:
            lines[f["doc"],1].append(f["source_line"]["text"])
        pages={page:"\n".join(values) for page,values in lines.items()}
        attach(graph,request)
        findings=[]
        def record(rule,status,detail,evidence,scope=()):
            findings.append(dict(rule=rule,status=status,detail=detail,evidence=evidence,scope=list(scope)))
        check(graph,self.linked,record,FULL_TERMS,FULL_ACCEPTANCE)
        def replay(rows,version=payment_identity.SINCE,signing=True):
            paper=graph if version>=payment_identity.SINCE else {**graph,"payment_contract_scope":SCOPE_FORMAT}
            verify(paper,request,version,signing=signing,findings=rows,read_text=lambda doc,page:pages[doc,page])
        replay(findings)
        account=findings.index(next(f for f in findings if f["rule"]=="F02"))
        for edit in ({"status":"missing"},{"scope":["contract/2"]},{"evidence":["payment/recipient/2"]}):
            changed=deepcopy(findings)
            changed[account].update(edit)
            with self.assertRaisesRegex(ValueError,"账号比对结果"):
                replay(changed)
        with self.assertRaisesRegex(ValueError,"账号比对结果"):
            replay(findings[:account]+findings[account+1:])
        pages["contract/1",1]=pages["contract/1",1].replace("合同收款账号：000001","合同收款账号：00000①")
        with self.assertRaisesRegex(ValueError,"原行"):
            replay(findings)
        self.linked["contract/1","contract_account"][0]["source_line"]["text"]="合同收款账号：00000①"
        replay(findings,ACCOUNT_SINCE,signing=False)
        with self.assertRaisesRegex(ValueError,"重新执行"):
            replay(findings,ACCOUNT_SINCE)
        with self.assertRaisesRegex(ValueError,"账号比对结果"):
            replay(findings)

    def test_same_contract_number_keeps_each_payees_account_and_amount_separate(self):
        findings=self.findings(self.rows)
        for pos in (1,2):
            self.assertEqual(findings["F02"][pos][0],"ok")
            self.assertEqual(findings["F03"][pos][0],"ok")
            self.assertEqual(findings["F03"][pos][2],[f"contract/{pos}",f"invoice/{pos}",f"acceptance/{pos}"])
        swapped=[{**self.rows[0],"account":self.rows[1]["account"]},self.rows[1]]
        result=self.findings(swapped)
        self.assertEqual([result["F02"][pos][0] for pos in (1,2)],["risk","ok"])
        self.assertNotIn("contract/2/contract_account",result["F02"][1][1])

    def put(self, unit, field, value):
        fact, = self.linked[unit,field]
        quote = payment_identity.LABELS[field][0] + "：" + value
        fact.update(value=value,quote=quote)
        fact["source_line"]["text"]=quote
        return fact

    def test_literal_parties_and_numbers_do_not_transfer_a_different_rows_contract(self):
        rows=deepcopy(self.rows)
        rows[0].update(name="演练A1",reference="HT-01")
        for kind in self.kinds:
            self.put(kind+"/1","seller","演练Ａ１")
            self.put(kind+"/1","contract_id","ＨＴ－０１")
        self.assertEqual(self.findings(rows)["F03"][1][0],"ok")
        for field, value in (("seller","演练A①"),("seller","演练A¹"),("seller","演练A 1"),
                             ("contract_id","HT-0①"),("contract_id","HT-1"),("buyer","演练付 款主体")):
            with self.subTest(field=field,value=value):
                f,=self.linked["contract/1",field]
                previous=f["value"]
                self.put("contract/1",field,value)
                result=self.findings(rows)
                self.assertEqual([(result[r][1][0],result[r][2][0]) for r in ("F02","F03")],[("missing","ok")]*2)
                self.assertFalse(result["F02"][1][2])
                self.assertNotIn("contract/2/contract_account",result["F02"][1][1])
                if "①" in value or "¹" in value:
                    self.assertIn(f["id"],result["F02"][1][1])
                self.put("contract/1",field,previous)
        contract=self.put("contract/1","contract_id","HT-01")
        contract["source_line"]["text"]="合同编号：HT-0①"
        self.assertEqual(self.findings(rows)["F02"][1][0],"missing")
        request=normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":rows})
        graph=self.graph(documents=[])
        attach(graph,request)
        self.assertEqual([(e["from"],e["to"]) for e in graph["edges"] if e["type"]=="payment_contract_basis"],
                         [("payment/recipient/2","contract/2")])
        self.assertEqual(Material(graph,"contract/1").single("contract_id"),"")
        self.assertEqual(Material(graph,"invoice/1").body("contract_id"),"HT-01")
        for value in ("HT-0①","HT-0*","未编号"):
            rows[0]["reference"]=value
            for kind in self.kinds:
                self.put(kind+"/1","contract_id",value)
            self.assertEqual(self.findings(rows)["F03"][1][0],"ok" if value=="HT-0①" else "missing")

    def test_ambiguous_contracted_unit_invoice_and_acceptance_leave_only_affected_rows_open(self):
        seller=self.put("acceptance/1","seller","演练供应方甲")
        for field,value in (("seller","演练供 应方甲"),("contract_id","合同0①")):
            self.put("acceptance/1",field,value)
            result=self.findings(self.rows)
            self.assertEqual([result["F03"][i][0] for i in (1,2)],["missing","ok"])
            self.assertEqual(result["F02"][1][0],"ok")
            self.put("acceptance/1",field,"合同01" if field=="contract_id" else "演练供应方甲")
        seller["source_line"]["text"]="供方：演练供 应方甲"
        status,refs,scope=self.findings(self.rows)["F03"][1]
        self.assertEqual((status,scope),("missing",["contract/1","invoice/1"]))
        self.assertIn(seller["id"],refs)
        self.put("acceptance/1","seller","演练供应方甲")
        for kind,field in (("contract","contract_id"),("invoice","seller"),("acceptance","buyer")):
            duplicate="unit/d09/p2"
            self.kinds[kind].append(duplicate)
            for role in payment_identity.LABELS:
                fact=deepcopy(self.linked[kind+"/1",role][0])
                fact.update(id=duplicate+"/"+role,status="disputed" if role==field else "anchored")
                self.linked[duplicate,role].append(fact)
            result=self.findings(self.rows)
            self.assertEqual(result["F02"][1][0],"missing" if kind=="contract" else "ok")
            self.assertEqual(result["F03"][1][0],"missing")
            self.assertIn(duplicate+"/"+field,result["F03"][1][1])
            self.assertEqual(result["F03"][2][0],"ok" if field!="seller" else "missing")
            for role in payment_identity.LABELS: del self.linked[duplicate,role]
            self.kinds[kind].remove(duplicate)

    def test_section_gaps_competing_acceptance_results_and_installment_notes_are_local(self):
        unit="unit/d01/p2"
        self.rows[1]["reference"]="合同02"
        for kind in self.kinds:
            self.put(kind+"/2","contract_id","合同02")
        self.kinds["acceptance"][0]=unit
        for previous,field in list(self.linked):
            if previous=="acceptance/1":
                self.linked[unit,field]=self.linked.pop((previous,field))
        gap={"id":"d01/p2","doc":"d01","page":2,"field":None,"quote":"供应方：演练供应方甲"}
        pending={"id":"d01/p2/f99","unit":unit,"doc":"d01","field":"acceptance_result","status":"disputed"}
        caution={"doc":"d01","page_id":"d01/p2","quote":"本批是分期验收。"}
        for kwargs, ref in (({"gaps":[gap]},gap["id"]),({"facts":[pending]},pending["id"]),({"cautions":[caution]},caution["page_id"])):
            result=self.findings(self.rows,**kwargs)
            self.assertEqual([result["F03"][i][0] for i in (1,2)],["missing","ok"])
            self.assertIn(ref,result["F03"][1][1])
        result=self.findings(self.rows,gaps=[{**gap,"id":"d01/p3","page":3}],cautions=[{**caution,"page_id":"d01/p3"}])
        self.assertEqual(result["F03"][1][0],"ok")

    def test_scan_identity_requires_a_review_receipt_for_this_fact_document_and_page(self):
        fact=self.put("contract/1","seller","演练供应方甲")
        fact.update(status="confirmed",source_line=None,source_sha256="a"*64,page_sha256="b"*64)
        receipt=dict(format="field-source-v1",operation="confirm",doc="contract/1",page=1,original_sha256="a"*64,page_sha256="b"*64)
        for edit,expected in ((None,"missing"),({},"ok"),({"page":2},"missing"),({"original_sha256":"c"*64},"missing")):
            fact["attestation"]={"decision":"confirm","fact":fact["id"],"source_check":{**receipt,**edit} if edit is not None else None}
            self.assertEqual(self.findings(self.rows)["F02"][1][0],expected)
        fact["attestation"].update(fact="contract/2/seller",source_check=receipt)
        self.assertEqual(self.findings(self.rows)["F02"][1][0],"missing")

    def test_acceptance_payment_opinion_applies_only_to_its_recipient(self):
        def note(body, line=12):
            quote = "付款意见："+body
            return {"unit":"acceptance/2","doc":"d02","page":3,"line":line,"facts":[],"quote":quote,**classify(quote)}
        hold = note("全部款项暂缓支付")
        assent = note("同意支付全部款项",13)
        cases = [
            ([hold],"risk"), ([hold,assent],"risk"), ([assent],"ok"),
            ([note("第二期验收款暂缓支付")],"missing"), ([note("另行确认")],"missing"),
            ([{**hold,"line":None,"facts":["d02/p3/f12"]}],"missing"),
            ([hold,{**hold,"stance":"qualification","target":None,"line":13}],"missing"),
            ([{**hold,"unit":"another-receipt"}],"ok"),
        ]
        for notes,status in cases:
            with self.subTest(notes=notes):
                result=self.findings(self.rows,acceptance_reservation_sources={"payment_opinions":notes})
                self.assertEqual([result["F03"][i][0] for i in (1,2)],["ok",status])
                self.assertNotIn("d02/p3",result["F03"][1][1])
                self.assertEqual("d02/p3" in result["F03"][2][1],status!="ok")
                self.assertEqual("d02/p3/f12" in result["F03"][2][1],notes[0]["line"] is None)
        self.linked["contract/2","payment_term"][0]["value"]="分期付款"
        self.assertEqual(self.findings(self.rows,acceptance_reservation_sources={"payment_opinions":[assent]})["F03"][2][0],"missing")

    def test_paid_row_rechecks_the_issued_opinion_and_historical_signoff(self):
        request=normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":self.rows})
        note={"unit":"acceptance/2","doc":"d02","page":3,"line":12,"facts":[],
              "quote":"付款意见：全部款项暂缓支付","stance":"hold","target":"all","kind":None,"index":None}
        graph=self.graph(acceptance_reservation_sources={"payment_opinions":[note]})
        attach(graph,request)
        def results(version):
            findings=[]
            def record(rule,status,detail,evidence,scope=()):
                findings.append(dict(rule=rule,status=status,detail=detail,evidence=evidence,scope=list(scope)))
            check(graph,self.linked,record,FULL_TERMS,FULL_ACCEPTANCE,version=version)
            return findings
        current=results(SETTLEMENT_OPINIONS_SINCE)
        verify(graph,request,SETTLEMENT_OPINIONS_SINCE,signing=True,findings=current)
        row=next(f for f in current if f["rule"]=="F03" and "payment/recipient/2" in f["evidence"])
        self.assertIn("暂缓全部款项",row["detail"])
        row["evidence"].remove("d02/p3")
        with self.assertRaisesRegex(ValueError,"结算依据"):
            verify(graph,request,SETTLEMENT_OPINIONS_SINCE,findings=current)
        old=results(payment_identity.SINCE)
        verify(graph,request,payment_identity.SINCE,findings=old)
        with self.assertRaisesRegex(ValueError,"验收单另有付款意见"):
            verify(graph,request,payment_identity.SINCE,signing=True,findings=old)
        graph["acceptance_reservation_sources"]["payment_opinions"]=[]
        verify(graph,request,payment_identity.SINCE,signing=True,findings=old)

    def test_recipient_qualification_uses_its_own_page_and_retains_a_separate_payment_hold(self):
        page={"unit":"acceptance/2","doc":"d02","page":3,"native":True,"text_only":True}
        note={**page,"line":12,"kind":"limited","quote":"验收备注：仅作到货签收","facts":[]}
        ledger={"pages":[page],"lines":[note]}
        def states():
            result=self.findings(self.rows,acceptance_reservation_sources=ledger)["F03"]
            self.assertEqual(result[1][0],"ok")
            self.assertNotIn("d02/p3",result[1][1])
            self.assertIn("d02/p3",result[2][1])
            return result[2][0]
        self.assertEqual(states(),"risk")
        note.update(line=None)
        self.assertEqual(states(),"missing")
        note.update(line=12,kind="unclear")
        self.assertEqual(states(),"missing")
        ledger["lines"]=[]
        page["text_only"]=False
        self.assertEqual(states(),"missing")
        ledger["payment_opinions"]=[{**note,"target":"all","stance":"hold"}]
        self.assertEqual(states(),"risk")

    def test_signing_rechecks_older_full_settlement_while_replay_preserves_the_issued_version(self):
        request=normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":self.rows})
        note={"unit":"acceptance/2","doc":"d02","page":3,"line":12,"kind":"limited","quote":"验收备注：仅作到货签收","facts":[]}
        graph=self.graph(acceptance_reservation_sources={"lines":[note]})
        attach(graph,request)
        def issue(version):
            findings=[]
            def record(rule,status,detail,evidence,scope=()):
                findings.append(dict(rule=rule,status=status,detail=detail,evidence=evidence,scope=list(scope)))
            check(graph,self.linked,record,FULL_TERMS,FULL_ACCEPTANCE,version=version)
            return findings
        old=issue(SETTLEMENT_OPINIONS_SINCE)
        verify(graph,request,SETTLEMENT_OPINIONS_SINCE,findings=old)
        with self.assertRaisesRegex(ValueError,"验收原页有保留意见"):
            verify(graph,request,SETTLEMENT_OPINIONS_SINCE,signing=True,findings=old)
        current=issue(SETTLEMENT_RESERVATIONS_SINCE)
        verify(graph,request,SETTLEMENT_RESERVATIONS_SINCE,signing=True,findings=current)
        limited=next(f for f in current if f["rule"]=="F03" and f["status"]=="risk")
        for edit in ({"status":"ok"},{"evidence":[*limited["evidence"][:-1],"d01/p3"]}):
            changed=[{**f,**edit} if f is limited else f for f in current]
            with self.assertRaisesRegex(ValueError,"结算依据"):
                verify(graph,request,SETTLEMENT_RESERVATIONS_SINCE,findings=changed)

    def test_settlement_findings_replay_their_own_originals_and_stale_positive_cannot_be_signed(self):
        request=normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":self.rows})
        graph=self.graph()
        attach(graph,request)
        findings=[]
        def record(rule,status,detail,evidence,scope=()):
            findings.append(dict(rule=rule,status=status,detail=detail,evidence=evidence,scope=list(scope)))
        check(graph,self.linked,record,FULL_TERMS,FULL_ACCEPTANCE)
        verify(graph,request,payment_identity.SINCE,signing=True,findings=findings)
        settlement=next(i for i,f in enumerate(findings) if f["rule"]=="F03")
        for edit in ({"status":"missing"},{"evidence":["payment/recipient/1","invoice/2/seller"]},{"scope":["contract/2"]}):
            changed=deepcopy(findings)
            changed[settlement].update(edit)
            with self.assertRaisesRegex(ValueError,"结算依据"):
                verify(graph,request,payment_identity.SINCE,findings=changed)
        self.put("invoice/1","contract_id","合同0①")
        with self.assertRaisesRegex(ValueError,"结算依据"):
            verify(graph,request,payment_identity.SINCE,findings=findings)
        graph["payment_contract_scope"]=SCOPE_FORMAT
        verify(graph,request,LITERAL_ACCOUNT_SINCE,findings=findings)
        with self.assertRaisesRegex(ValueError,"重新执行"):
            verify(graph,request,LITERAL_ACCOUNT_SINCE,findings=findings,signing=True)
        self.put("invoice/1","contract_id","合同01")
        verify(graph,request,LITERAL_ACCOUNT_SINCE,findings=findings,signing=True)

    def test_shared_account_uses_the_literal_recipient_names_and_preserves_archived_results(self):
        first,second=self.rows
        rows=[{**first,"name":"演练供应方①"},{**second,"name":"演练供应方1","account":first["account"]}]
        request=normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":rows})
        self.assertEqual(shared_accounts(request),[("0001",[1,2])])
        self.assertEqual(self.findings(rows)["F05"][1][0],"risk")
        rows[0]["name"]="演练供应方１"
        self.assertFalse(self.findings(rows)["F05"])
        graph={"edges":[],"nodes":[],"facts":[],"documents_by_kind":{}}
        attach(graph,request)
        graph["payment_contract_scope"]=SCOPE_FORMAT
        graph["edges"]=[e for e in graph["edges"] if e["type"]!="payment_shared_account"]
        verify(graph,request,ACCOUNT_SINCE,findings=[])
        with self.assertRaisesRegex(ValueError,"重新执行"):
            verify(graph,request,ACCOUNT_SINCE,signing=True,findings=[])

    def test_repeated_payee_and_third_party_require_a_separate_basis(self):
        partition=[{**self.rows[0],"amount":"50.00"},{**self.rows[0],"amount":"25.00"},self.rows[1]]
        result=self.findings(partition)
        self.assertEqual([result["F03"][pos][0] for pos in (1,2,3)],["missing","missing","ok"])
        third_party=self.findings([self.rows[0],{**self.rows[1],"name":"另一代收方"}])
        self.assertEqual(third_party["F02"][2][0],"missing")
        self.assertEqual(third_party["F03"][2][0],"missing")
        self.assertEqual(third_party["F02"][2][2],[])

    def test_shared_account_groups_use_the_entire_declared_number_and_distinct_names(self):
        first, second = self.rows
        rows = [
            {**first,"account":"0012 003456"},
            {**second,"account":"９８－７６３４５６"},
            {**second,"account":"００１２－００３４５６"},
            {**first,"account":"98763456"},
            {**first,"account":"0012003456"},
        ]
        request = normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":rows})
        self.assertEqual(shared_accounts(request), [("3456",[1,3,5]), ("3456",[2,4])])
        for other in ["9876003456","****003456","尾号003456","001②003456","","012003456"]:
            reviewed = self.findings([rows[0],{**second,"account":other}])
            self.assertFalse(reviewed["F05"],other)
        self.assertFalse(self.findings([rows[0],{**rows[0],"reference":"另一合同"}])["F05"])

    def test_shared_account_risk_replays_against_the_instruction_and_only_its_rows(self):
        first, second = self.rows
        request = normalize({"payer":"演练付款主体","currency":"CNY","total":"101","recipients":[
            {**first,"account":"0088 003456"}, {**second,"account":"００８８－００３４５６"},
            {**first,"name":"第三方","amount":"1","account":"0089003456"}]})
        graph={"facts":[],"nodes":[],"edges":[],"documents_by_kind":{}}
        attach(graph,request)
        report={"graph":graph,"findings":[]}
        def record(rule,status,detail,evidence,scope=()):
            report["findings"].append(dict(id=rule+"-"+str(len(report["findings"])+1),
                                           rule=rule,status=status,detail=detail,evidence=evidence,scope=list(scope)))
        check(graph,defaultdict(list),record,FULL_TERMS,FULL_ACCEPTANCE)
        risk, = [f for f in report["findings"] if f["rule"]=="F05"]
        self.assertEqual((risk["status"],risk["evidence"],risk["scope"]),("risk",["payment/recipient/1","payment/recipient/2"],[]))
        self.assertIn("3456",risk["detail"])
        self.assertNotIn("0088",risk["detail"])
        self.assertEqual([risk["id"] in row["checks"] for row in locations(report)],[True,True,False])
        verify(graph,request,payment_identity.SINCE,signing=True,findings=report["findings"])
        bad=deepcopy(graph)
        edge, = [e for e in bad["edges"] if e["type"]=="payment_shared_account"]
        edge["to"]="payment/recipient/3"
        with self.assertRaisesRegex(ValueError,"比对关系"):
            verify(bad,request,payment_identity.SINCE,findings=report["findings"])
        for altered in ([],[{**risk,"status":"ok"}],[{**risk,"evidence":["payment/recipient/3"]}],[{**risk,"scope":["d01"]}]):
            with self.assertRaisesRegex(ValueError,"共用账号风险"):
                verify(graph,request,payment_identity.SINCE,findings=altered)
        previous=deepcopy(graph)
        previous["payment_contract_scope"]=SCOPE_FORMAT
        del previous["payment_account_comparison"]
        previous["edges"]=[e for e in previous["edges"] if e["type"]!="payment_shared_account"]
        verify(previous,request,SCOPE_SINCE,findings=[])
        with self.assertRaisesRegex(ValueError,"重新执行"):
            verify(previous,request,SCOPE_SINCE,findings=[],signing=True)

    def test_one_contract_cannot_supply_conditions_for_a_different_recipient_or_payer(self):
        request=normalize({"payer":"演练付款主体","currency":"CNY","total":"100.00","recipients":self.rows})
        def graph():
            return self.graph(documents_by_kind={"contract":["contract/1"]})
        scoped=graph()
        attach(scoped,request)
        links=lambda g:[e for e in g["edges"] if e["type"]=="payment_contract_basis"]
        self.assertEqual([(e["from"],e["to"]) for e in links(scoped)],[("payment/recipient/1","contract/1")])
        self.assertEqual(links(scoped)[0]["evidence"],["payment/recipient/1","contract/1/buyer","contract/1/seller","contract/1/contract_id"])
        self.assertTrue(applicable(scoped,PROFILE))
        verify(scoped,request,payment_identity.SINCE)
        links(scoped)[0]["from"]="payment/recipient/2"
        with self.assertRaisesRegex(ValueError,"归属"):
            verify(scoped,request,payment_identity.SINCE)
        scoped["edges"]=[e for e in scoped["edges"] if e["type"]!="payment_contract_basis"]
        del scoped["payment_contract_scope"]
        verify(scoped,request,"2026.11.29.15")
        with self.assertRaisesRegex(ValueError,"重新执行"):
            verify(scoped,request,"2026.11.29.15",signing=True)
        for unrelated in ({**request,"payer":"另一付款方"},{**request,"recipients":[self.rows[1]]},
                          {**request,"recipients":[{**self.rows[0],"reference":"另一合同"}]}):
            target=graph()
            attach(target,unrelated)
            self.assertFalse(links(target))
            self.assertFalse(applicable(target,PROFILE))
