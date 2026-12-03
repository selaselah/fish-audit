from copy import deepcopy
import unittest

from config import RULE_VERSION
from controls import execute
from graph import build_graph
import payment_expenses as expenses
from payment_request import PROFILE, attach, checksum, normalize, verify
from payment_rows import locations


PAYER, SELLER, INVOICE = "青禾演练采购中心", "云桥演练设备中心", "00000000000000023119"
PRINTED = ["项目名称 | 数量 | 含税金额（人民币元）", "设备款 | 1 台 | 4,000.00", "安装费 | 1 项 | 900.00"]


def paper(*, printed=PRINTED, items=None, total="5200", seller=SELLER, image=False, legacy=False):
    declared = [{"description":"设备款","amount":"4000","invoice_id":INVOICE},
                {"description":"安装费","amount":"1200","invoice_id":INVOICE}] if items is None else items
    payee = {"name":SELLER, "amount":total, "reference":"YL-23119"}
    if not legacy:
        payee["expenses"] = declared
    request = normalize({"payer":PAYER,"currency":"CNY","total":total,"recipients":[payee]})
    facts = [("invoice","采购发票","采购发票"), ("invoice_id",INVOICE,"发票号码："+INVOICE),
             ("buyer",PAYER,"购方："+PAYER), ("seller",seller,"销方："+seller),
             ("contract_id","YL-23119","合同编号：YL-23119"), ("total","4900.00","含税总额：4900.00")]
    raw = "\n".join([f[2] for f in facts]+list(printed))
    data = {"facts":[{"field":f,"value":v,"quote":q,"region":"top"} for f,v,q in facts],"quality":"readable"}
    doc = {"id":"d01","name":"合成发票.pdf","sha256":"1"*64}
    page = {"doc":"d01","number":1,"sha256":"2"*64,"text":raw,"extraction":{"output":data},
            "layer":{"type":"image" if image else "text","lines":{str(n):[[.1,.1,.5,.2]] for n in range(1,len(raw.splitlines())+1)}}}
    graph = build_graph([doc],[page],{})
    graph["profile"] = PROFILE
    attach(graph,request,lambda d,p:raw)
    report = {"graph":graph,"findings":execute(graph,PROFILE)}
    return request, report, raw


class PaymentExpenseTests(unittest.TestCase):
    def test_same_payee_same_invoice_separate_results_and_originals(self):
        request,report,raw = paper()
        findings = report["findings"]
        review = expenses.hierarchy(report, locations(report))
        group, = review["groups"]
        equipment, installation = group["lines"]
        self.assertEqual([l["result"]["verdict"] for l in group["lines"]],["pass","reject"])
        self.assertEqual([l["sources"][0]["line"] for l in group["lines"]],[8,9])
        self.assertEqual(installation["comparison"],{"invoice_amount":"900.00","difference":"300.00"})
        self.assertEqual(installation["sources"][0]["quote"],PRINTED[2])
        self.assertEqual(installation["sources"][0]["header_quote"],PRINTED[0])
        self.assertFalse(set(equipment["checks"]) & set(installation["checks"]))
        by_id = {f["id"]:f for f in findings}
        self.assertEqual([by_id[k]["rule"] for k in installation["checks"]],["F08","F09"])
        self.assertIn("300.00",by_id[installation["checks"][1]]["detail"])
        self.assertEqual(by_id[next(k for k in group["checks"] if k.startswith("F07-"))]["status"],"ok")
        self.assertEqual(set(equipment["checks"]+installation["checks"]+group["checks"]+review["common"]),set(by_id))
        verify(report["graph"],request,RULE_VERSION,findings=findings,read_text=lambda d,p:raw)
        report["graph"][expenses.SOURCE_KEY]["pages"][0]["lines"][1]["quote"] = PRINTED[2].replace("900","999")
        with self.assertRaisesRegex(ValueError,"原文"):
            verify(report["graph"],request,RULE_VERSION,findings=findings,read_text=lambda d,p:raw)

    def test_missing_ambiguous_and_partial_evidence(self):
        for args, wanted in [
            ({"printed":PRINTED+[PRINTED[2]]},["ok","missing"]),
            ({"printed":PRINTED[:2]},["ok","missing"]),
            ({"printed":[PRINTED[0].replace("含税金额（人民币元）","不含税金额"),*PRINTED[1:]]},["missing","missing"]),
            ({"seller":"其他主体"},["missing","missing"]),
            ({"image":True},["missing","missing"]),
            ({"printed":["费用明细：设备款 | 含税金额：人民币 4,000.00 元","费用明细：安装费 | 含税金额：人民币 1,300.00 元"]},["ok","risk"]),
            ({"items":[{"description":"设备款","amount":"3000","invoice_id":INVOICE},{"description":"设备款","amount":"1000","invoice_id":INVOICE}]},["missing","missing"]),
        ]:
            with self.subTest(args):
                _,report,_ = paper(**args)
                self.assertEqual([f["status"] for f in report["findings"] if f["rule"]=="F09"],wanted)

    def test_split_and_history_integrity(self):
        request,report,raw = paper(total="5300")
        self.assertEqual(next(f["status"] for f in report["findings"] if f["rule"]=="F07"),"issue")
        with self.assertRaisesRegex(ValueError,"合计"):
            verify(report["graph"],request,RULE_VERSION,signing=True,findings=report["findings"],read_text=lambda d,p:raw)
        forged = deepcopy(report["findings"])
        last = next(f for f in reversed(forged) if f["rule"]=="F09")
        last["evidence"] = [expenses.expense_id(1,1)]
        with self.assertRaisesRegex(ValueError,"费用行"):
            verify(report["graph"],request,RULE_VERSION,findings=forged)
        legacy,report,raw = paper(legacy=True)
        empty = deepcopy(legacy)
        empty["recipients"][0]["expenses"] = []
        self.assertEqual(checksum(normalize(empty)), checksum(legacy))
        self.assertNotIn(expenses.SOURCE_KEY, report["graph"])
        self.assertFalse(expenses.hierarchy(report,locations(report))["groups"][0]["lines"])
        self.assertFalse(any(f["rule"] in expenses.RULES for f in report["findings"]))
        verify(report["graph"],legacy,"2026.12.01.02",findings=report["findings"],read_text=lambda d,p:raw)
