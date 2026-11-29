from collections import defaultdict
import unittest

from controls import FULL_ACCEPTANCE, FULL_TERMS
from payment_request import check, normalize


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

    def findings(self, rows):
        request = normalize({"payer":"演练付款主体","currency":"CNY","total":"100","recipients":rows})
        result = defaultdict(dict)
        def record(rule,status,detail,evidence,scope=()):
            for index in range(1,len(rows)+1):
                if "payment/recipient/"+str(index) in evidence:
                    result[rule][index] = (status,evidence,scope)
        check({"payment_request":request,"documents_by_kind":self.kinds},self.linked,record,FULL_TERMS,FULL_ACCEPTANCE)
        return result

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
