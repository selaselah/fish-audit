from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from documents import render
import inspection_report_readings as readings
from inspection_report_scope import comparison
from inspection_reports import attachment, native_page
from test_inspection_reports import REASON, sheet, signed_copy


LINK = {"contract_id":"合同编号：HT-100", "buyer":"采购方：甲企业", "seller":"供应方：乙企业", "subject":"采购标的：四门冷藏柜"}


class ReportScopeTests(unittest.TestCase):
    def test_extracted_contract_roster_has_a_native_graph_field(self):
        from graph import labelled
        from model import FIELDS
        value = "QC-01、QC-02"
        self.assertIn("ordered_serials",FIELDS)
        self.assertTrue(labelled("ordered_serials",value,"约定设备编号："+value))
        self.assertFalse(labelled("inspection_required_serials",value,"约定设备编号："+value))
        self.assertFalse(labelled("ordered_serials",value,"必检设备编号："+value))

    def material(self, kind, doc, fields, *, signed=False, graphic=False, extra=()):
        raw = sheet(kind, *fields.values(), *extra, graphic=graphic)
        if signed:
            raw = signed_copy(raw, "QualityReview", reason=REASON)
        page = native_page(raw, report=True, basis=True)
        with TemporaryDirectory() as directory:
            path = Path(directory) / "source.pdf"
            path.write_bytes(raw)
            render(path, path.parent, 1)
            manifest, = json.loads((path.parent / "manifest.json").read_text())
        digest = sha256(raw).hexdigest()
        node = {"id":doc+"/p1", "type":"page", "sha256":manifest["sha256"]}
        source = {"id":doc, "sha256":digest}
        facts = []
        for field, quote in fields.items():
            n = page[0].index(quote)+1
            facts.append({"id":f"{doc}/p1/f{n}", "doc":doc, "page":1, "field":field, "value":quote.split("：",1)[1],
                          "quote":quote, "source_sha256":digest, "page_sha256":node["sha256"], "status":"anchored",
                          "source_line":{"number":n,"text":quote,"rects":manifest["layer"]["lines"][str(n)]}})
        return (source,page), node, facts

    def evaluate(self, *, quantity="1台", scope="送检样机", metric="四门冷藏柜柜温", result="送检样机柜温符合约定值",
                 clause="全部交付设备逐台测温", accepted="4台", receipt_id="HT-100", contract_extra=(), report_extra=(),
                 graphic=False, mutate=None, standard=None, receipt_standard=None, roster=None, ordered_roster=None):
        terms = {**LINK, "quantity_agreed":"约定交付数量：4台"}
        if clause:
            terms["inspection_requirement"]="性能检测要求："+clause
        if standard:
            terms["acceptance_criteria"]="约定验收标准："+standard
        if ordered_roster:
            terms["other"]="约定设备编号："+ordered_roster
        contract, cp, cf = self.material("采购合同","d01",terms,extra=contract_extra)
        signed = {**LINK, "contract_id":"合同编号："+receipt_id,
                  "quantity_accepted":"实际验收数量："+accepted, "acceptance_scope":"验收范围：全部交付终验"}
        if receipt_standard:
            signed["inspection_basis"]="检验依据："+receipt_standard
        if roster:
            signed["delivered_serials"]="验收设备编号："+roster
        receipt, ap, af = self.material("验收报告","d02",signed,signed=True,graphic=graphic)
        fields = {"number":"报告编号：JC-2026-018","contract_id":"合同编号："+receipt_id,"metric":"检测项目："+metric}
        if scope:
            fields["scope"]="检测范围："+scope
        if quantity:
            fields["tested_quantity"]="实际测温台数："+quantity
        fields["conclusion"]="检测结论："+result
        (doc, report), rp, rf = self.material("检测报告","d05",fields,extra=report_extra)
        graph = {"facts":cf+af+rf, "nodes":[cp,ap,rp], "documents_by_kind":{"contract":["d01"],"acceptance":["d02"]}}
        if mutate:
            mutate(graph)
        linked = attachment(doc,rp,report)
        citation = {"state":"matched", "candidates":[linked], "signed_contract":{"fact":af[0]["id"]}}
        c = comparison(graph, {"doc":"d02","role":"acceptance"}, citation, receipt, contract, report)
        if c and (result:=readings.assess(graph,citation,c,receipt,contract,report)):
            c["readings"] = result
        return c

    def test_number_in_a_separately_referenced_report(self):
        c = self.evaluate()
        self.assertEqual([c[k] for k in ("state","received","reported","required","difference")], ["short",4,1,4,3])
        self.assertEqual(c["report_rows"]["count"]["quote"],"实际测温台数：1台")
        self.assertEqual(c["basis"]["clause"]["quote"],"性能检测要求：全部交付设备逐台测温")
        self.assertEqual(len(c["basis"]),12)
        c = self.evaluate(scope="本合同全部交付设备", quantity="4台", result="所检设备柜温符合约定值")
        self.assertEqual((c["state"],c["difference"]),("count_only",0))
        c = self.evaluate(clause="至少抽检2台测温")
        self.assertEqual((c["mode"],c["required"],c["difference"]),("minimum",2,1))
        c = self.evaluate(scope=None, quantity=None, clause=None)
        self.assertEqual((c["state"], c["received"], c["reported"],c["required"]),("sample",4,None,None))

    def test_ambiguous_fields_changes_and_conflicts_never_give_an_arithmetic_conclusion(self):
        def dispute(g):
            next(f for f in g["facts"] if f["doc"]=="d05" and f["field"]=="tested_quantity")["status"]="disputed"
        def moved(g):
            fact = next(f for f in g["facts"] if f["field"]=="quantity_agreed")
            fact["source_line"]=deepcopy(fact["source_line"])
            fact["source_line"]["rects"]=[[0.1,0.1,0.2,0.2]]
        examples = ({"accepted":"3台"}, {"receipt_id":"HT-101"}, {"metric":"冷库气温"}, {"quantity":"5台"},
                    {"quantity":"约1台"}, {"scope":"本合同全部交付设备"}, {"report_extra":["检测台数：2台"]},
                    {"contract_extra":["检测备注：其中一台免测"]}, {"report_extra":["台数按测次折算"]},
                    {"mutate":dispute}, {"mutate":moved}, {"mutate":lambda g:g["documents_by_kind"].update(contract_addendum=["d06"])})
        for args in examples:
            with self.subTest(args=args):
                c = self.evaluate(**args)
                self.assertNotIn(c["state"],("short","count_only"))
                self.assertIsNone(c["difference"])

    def test_drawings_on_the_signed_receipt_require_visual_review(self):
        c = self.evaluate(graphic=True)
        self.assertEqual((c["received"],c["reported"],c["required"],c["state"]),(None,1,None,"review"))

    def recorded(self, codes=("QC-01","QC-02","QC-03","QC-04"), values=("2","3","4","8"), *, extra=(), **options):
        roster = "QC-01、QC-02、QC-03、QC-04"
        params = {"standard":"柜温不高于4℃","receipt_standard":"柜温不高于4℃","scope":"本合同全部交付设备",
                  "quantity":"4台","roster":roster,"ordered_roster":roster,"result":"所检设备柜温符合约定值"}
        rows = ["单机测温："+code+"，柜温"+value+"℃" for code,value in zip(codes,values)]
        return self.evaluate(report_extra=[*rows,*extra],**{**params,**options})

    def test_readings_from_report_include_exact_serials_bounds_and_inclusive_equality(self):
        c = self.recorded()
        r = c["readings"]
        self.assertEqual((r["state"],r["limit"]["operator"],r["conclusion_conflict"]),("outside","≤",True))
        self.assertEqual([(x["serial"],x["within"]) for x in r["rows"]],[("QC-01",True),("QC-02",True),("QC-03",True),("QC-04",False)])
        self.assertIn("QC-04",readings.detail(r))
        self.assertEqual(c["basis"]["ordered_serials"]["value"],c["basis"]["received_serials"]["value"])
        for standard,values,state in (("柜温不高于4℃",("2","3","4","4.0000"),"within"),
                ("柜温不低于-4.25℃",("-4.2501","4","3","2"),"outside")):
            c=self.recorded(values=values,standard=standard,receipt_standard=standard,ordered_roster=None)
            self.assertEqual(c["readings"]["state"],state)
        c=self.recorded(extra=["检测依据：柜温至多4.000℃"])
        self.assertEqual(c["readings"]["state"],"outside")
        self.assertTrue(c["report_rows"]["criterion"]["rects"])

    def test_foreign_repeated_and_incomplete_equipment_cannot_establish_a_batch_defect(self):
        for codes, state in ((("QC-01","QC-02","QC-03","QC-99"),"identity"),(("QC-01","QC-02","QC-03","QC-03"),"repeated"),
                             (("QC-01","QC-02","QC-03"),"records")):
            with self.subTest(codes=codes):
                r=self.recorded(codes=codes)["readings"]
                self.assertEqual(r["state"],state)
                self.assertTrue(all(x["within"] is None for x in r["rows"]))
                self.assertFalse(r["conclusion_conflict"])

    def test_ambiguous_unit_criterion_and_context_require_review(self):
        def challenge(graph):
            graph["facts"].append({"doc":"d05","page":1,"field":"unit_temperature","quote":"单机测温：QC-04，柜温8℃","status":"disputed"})
        for options in ({"receipt_standard":"柜温不低于4℃"}, {"roster":None}, {"ordered_roster":"QC-01、QC-02"},
                        {"extra":["检测依据：柜温不高于5℃"]}, {"extra":["附注：以上均为上一期数据"]},
                        {"extra":["单机测温：QC-04，柜温8℉"]}, {"extra":["检测机构：草稿，仅供参考"]},
                        {"contract_extra":["测量方法：以稳定后的平均值为准"]}, {"mutate":challenge}):
            with self.subTest(options=options):
                r=self.recorded(**options)["readings"]
                self.assertEqual(r["state"],"review")
                self.assertTrue(all(x["within"] is None for x in r["rows"]))
