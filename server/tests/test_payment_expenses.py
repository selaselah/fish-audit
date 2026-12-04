from copy import deepcopy
import hashlib
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from config import CaseError, RULE_VERSION
from controls import execute
from graph import build_graph
import payment_expenses as expenses
import payment_review_log
from payment_request import PROFILE, attach, checksum, normalize, verify
from payment_rows import locations
from walkthrough import verify_expense_line


PAYER, SELLER, INVOICE = "青禾演练采购中心", "云桥演练设备中心", "00000000000000023119"
PRINTED = ["项目名称 | 数量 | 含税金额（人民币元）", "设备款 | 1 台 | 4,000.00", "安装费 | 1 项 | 900.00"]


def paper(*, printed=PRINTED, items=None, total="5200", seller=SELLER, image=False, legacy=False, hashes=("1"*64,"2"*64),
          application=None, category_policy=None, extra_facts=(), version=None):
    declared = [{"description":"设备款","amount":"4000","invoice_id":INVOICE},
                {"description":"安装费","amount":"1200","invoice_id":INVOICE}] if items is None else items
    payee = {"name":SELLER, "amount":total, "reference":"YL-23119"}
    if not legacy:
        payee["expenses"] = declared
    request = normalize({"payer":PAYER,"currency":"CNY","total":total,"recipients":[payee],"application":application or {}})
    facts = [("invoice","采购发票","采购发票"), ("invoice_id",INVOICE,"发票号码："+INVOICE),
             ("buyer",PAYER,"购方："+PAYER), ("seller",seller,"销方："+seller),
             ("contract_id","YL-23119","合同编号：YL-23119"), ("total","4900.00","含税总额：4900.00"),*extra_facts]
    raw = "\n".join([f[2] for f in facts]+list(printed))
    data = {"facts":[{"field":f,"value":v,"quote":q,"region":"top"} for f,v,q in facts],"quality":"readable"}
    doc = {"id":"d01","name":"合成发票.pdf","ext":".pdf","sha256":hashes[0]}
    page = {"doc":"d01","number":1,"sha256":hashes[1],"text":raw,"extraction":{"output":data},
            "layer":{"type":"image" if image else "text","lines":{str(n):[[.1,.1,.5,.2]] for n in range(1,len(raw.splitlines())+1)}}}
    graph = build_graph([doc],[page],{})
    graph["profile"] = PROFILE
    attach(graph,request,lambda d,p:raw,version=version,category_policy=category_policy,read_layout=lambda d,n:page["layer"])
    report = {"graph":graph,"findings":execute(graph,PROFILE)}
    return request, report, raw


class PaymentExpenseTests(unittest.TestCase):
    def test_legacy_review_entries_retain_their_signed_bytes_after_upgrade(self):
        from storage import encode
        db=sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory=sqlite3.Row
        db.execute("""CREATE TABLE payment_review_entries(seq INTEGER PRIMARY KEY,case_id,rev,report_hash,request_key,
                   finding,action,note,reviewer,actor,created)""")
        fingerprint="a"*64
        db.execute("INSERT INTO payment_review_entries VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                   (1,"case",1,fingerprint,"old-entry-key","","note","已核对原件","经办人",None,"2026-11-01T00:00:00+00:00"))
        rows=db.execute("SELECT seq,finding,action,note,reviewer,actor,created FROM payment_review_entries").fetchall()
        previous={"case_id":"case","rev":1,"sha256":fingerprint,"entries":[dict(r) for r in rows]}
        signed=hashlib.sha256(encode(previous).encode()).hexdigest()
        for _ in range(2):
            payment_review_log.install(db)
            restored=payment_review_log.archive(db,"case",1,fingerprint)
            self.assertEqual(hashlib.sha256(encode(restored).encode()).hexdigest(),signed)
            self.assertNotIn("sources",restored["entries"][0])

    def test_feedback_checks_the_issued_fee_and_original_page_digest(self):
        originals = {"original.pdf":b"original document","1.jpg":b"rendered invoice page"}
        hashes = [hashlib.sha256(data).hexdigest() for data in originals.values()]
        _, report, raw = paper(hashes=hashes)
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        folder = Path(directory.name)
        (folder/"d01").mkdir()
        for filename,data in originals.items():
            (folder/"d01"/filename).write_bytes(data)
        rows = locations(report)
        equipment, installation = expenses.hierarchy(report,rows)["groups"][0]["lines"]
        source = installation["sources"][0]
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        db.execute("CREATE TABLE docs(case_id,id,ext,sha256)")
        db.execute("CREATE TABLE pages(case_id,doc,number,sha256,text)")
        db.execute("INSERT INTO docs VALUES ('case','d01','.pdf',?)",(hashes[0],))
        db.execute("INSERT INTO pages VALUES ('case','d01',1,?,?)",(hashes[1],raw))
        context = {"case_id":"case","payrow":"1","expense":installation["key"],"expense_rule":installation["checks"][1],
                   "doc":"d01","page":1,"line":source["line"],"raw_ref":f"expense-item/d01/p1/l{source['line']}"}
        verify_expense_line(db,folder,report,rows,context)
        for fee in (equipment,installation):
            verify_expense_line(db,folder,report,rows,{**context,"expense":fee["key"],"expense_rule":fee["checks"][0],"line":source["header_line"],
                                                         "raw_ref":f"expense-item/d01/p1/l{source['header_line']}"})
        with self.assertRaises(CaseError) as other_fee:
            verify_expense_line(db,folder,report,rows,{**context,"expense":equipment["key"],"expense_rule":equipment["checks"][1]})
        self.assertEqual(other_fee.exception.status,404)
        for statement, value in [("UPDATE pages SET text=?",raw.replace("设备款","材料款")),
                                 ("UPDATE docs SET sha256=?","3"*64),("UPDATE pages SET sha256=?","4"*64)]:
            with self.subTest(statement=statement):
                db.execute("SAVEPOINT changed")
                db.execute(statement,(value,))
                with self.assertRaises(CaseError) as changed:
                    verify_expense_line(db,folder,report,rows,context)
                self.assertEqual(changed.exception.status,409)
                db.execute("ROLLBACK TO changed")
                db.execute("RELEASE changed")
        for filename,data in originals.items():
            with self.subTest(filename=filename):
                path = folder/"d01"/filename
                path.write_bytes(b"changed")
                with self.assertRaises(CaseError) as changed:
                    verify_expense_line(db,folder,report,rows,context)
                self.assertEqual(changed.exception.status,409)
                path.write_bytes(data)

    def test_same_payee_same_invoice_separate_results_and_originals(self):
        request,report,raw = paper()
        findings = report["findings"]
        review = expenses.hierarchy(report, locations(report))
        group, = review["groups"]
        equipment, installation = group["lines"]
        self.assertEqual([l["result"]["verdict"] for l in group["lines"]],["review","reject"])
        self.assertEqual([l["sources"][0]["line"] for l in group["lines"]],[8,9])
        self.assertEqual(installation["comparison"],{"invoice_amount":"900.00","difference":"300.00"})
        self.assertEqual(installation["sources"][0]["quote"],PRINTED[2])
        self.assertEqual(installation["sources"][0]["header_quote"],PRINTED[0])
        self.assertFalse(set(equipment["checks"]) & set(installation["checks"]))
        by_id = {f["id"]:f for f in findings}
        self.assertEqual([by_id[k]["rule"] for k in installation["checks"]],["F08","F09","F13"])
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
