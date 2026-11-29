from collections import defaultdict
from copy import deepcopy
import unittest

from controls import FULL_ACCEPTANCE, FULL_TERMS
from payment_request import ACCOUNT_SINCE, LITERAL_ACCOUNT_SINCE, PROFILE, SCOPE_SINCE, attach, check, normalize, shared_accounts, verify
from payment_rows import locations
from performance import applicable


class RecipientEvidenceTests(unittest.TestCase):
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
                for field,value in printed.items():
                    self.linked[unit,field].append({"id":f"{unit}/{field}","value":value,"quote":value})

    def findings(self, rows, **graph_fields):
        request = normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":rows})
        result = defaultdict(dict)
        def record(rule,status,detail,evidence,scope=()):
            for index in range(1,len(rows)+1):
                if "payment/recipient/"+str(index) in evidence:
                    result[rule][index] = (status,evidence,scope)
        check({"payment_request":request,"documents_by_kind":self.kinds,**graph_fields},self.linked,record,FULL_TERMS,FULL_ACCEPTANCE)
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
        graph={"facts":[],"nodes":[],"edges":[],"documents_by_kind":self.kinds}
        pages={}
        for (unit,field),group in self.linked.items():
            for fact in group:
                fact.update(doc=unit,page=1,field=field,status="anchored")
                if field=="contract_account":
                    pages[unit,1]="原件\n合同收款账号："+fact["value"]
                    fact["source_line"]={"number":2,"text":pages[unit,1].splitlines()[1]}
                graph["facts"].append(fact)
                graph["edges"].append({"from":unit,"to":"value/"+fact["id"],"type":field,"evidence":[fact["id"]]})
        attach(graph,request)
        findings=[]
        def record(rule,status,detail,evidence,scope=()):
            findings.append(dict(rule=rule,status=status,detail=detail,evidence=evidence,scope=list(scope)))
        check(graph,self.linked,record,FULL_TERMS,FULL_ACCEPTANCE)
        def replay(rows,version=LITERAL_ACCOUNT_SINCE,signing=True):
            verify(graph,request,version,signing=signing,findings=rows,read_text=lambda doc,page:pages[doc,page])
        replay(findings)
        account=findings.index(next(f for f in findings if f["rule"]=="F02"))
        for edit in ({"status":"missing"},{"scope":["contract/2"]},{"evidence":["payment/recipient/2"]}):
            changed=deepcopy(findings)
            changed[account].update(edit)
            with self.assertRaisesRegex(ValueError,"账号比对结果"):
                replay(changed)
        with self.assertRaisesRegex(ValueError,"账号比对结果"):
            replay(findings[:account]+findings[account+1:])
        pages["contract/1",1]="原件\n合同收款账号：00000①"
        with self.assertRaisesRegex(ValueError,"原行"):
            replay(findings)
        self.linked["contract/1","contract_account"][0]["source_line"]["text"]=pages["contract/1",1].splitlines()[1]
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
        verify(graph,request,ACCOUNT_SINCE,signing=True,findings=report["findings"])
        bad=deepcopy(graph)
        edge, = [e for e in bad["edges"] if e["type"]=="payment_shared_account"]
        edge["to"]="payment/recipient/3"
        with self.assertRaisesRegex(ValueError,"比对关系"):
            verify(bad,request,ACCOUNT_SINCE,findings=report["findings"])
        for altered in ([],[{**risk,"status":"ok"}],[{**risk,"evidence":["payment/recipient/3"]}],[{**risk,"scope":["d01"]}]):
            with self.assertRaisesRegex(ValueError,"共用账号风险"):
                verify(graph,request,ACCOUNT_SINCE,findings=altered)
        previous=deepcopy(graph)
        del previous["payment_account_comparison"]
        previous["edges"]=[e for e in previous["edges"] if e["type"]!="payment_shared_account"]
        verify(previous,request,SCOPE_SINCE,findings=[])
        with self.assertRaisesRegex(ValueError,"重新执行"):
            verify(previous,request,SCOPE_SINCE,findings=[],signing=True)

    def test_one_contract_cannot_supply_conditions_for_a_different_recipient_or_payer(self):
        request=normalize({"payer":"演练付款主体","currency":"CNY","total":"100.00","recipients":self.rows})
        facts=[{**fact,"doc":unit,"field":field,"status":"anchored"} for (unit,field),group in self.linked.items() for fact in group]
        def graph():
            return {"facts":facts,"nodes":[],"edges":[],"documents_by_kind":{"contract":["contract/1"]}}
        scoped=graph()
        attach(scoped,request)
        links=lambda g:[e for e in g["edges"] if e["type"]=="payment_contract_basis"]
        self.assertEqual([(e["from"],e["to"]) for e in links(scoped)],[("payment/recipient/1","contract/1")])
        self.assertEqual(links(scoped)[0]["evidence"],["payment/recipient/1","contract/1/buyer","contract/1/seller","contract/1/contract_id"])
        self.assertTrue(applicable(scoped,PROFILE))
        verify(scoped,request,SCOPE_SINCE)
        links(scoped)[0]["from"]="payment/recipient/2"
        with self.assertRaisesRegex(ValueError,"归属"):
            verify(scoped,request,SCOPE_SINCE)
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
