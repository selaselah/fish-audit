from copy import deepcopy
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas

import config
from documents import render
import inspection_report_scope
import inspection_report_readings
import inspection_reports as inspection
from pdf_execution import inspect_original
import signature_purposes as purposes
from test_pdf_execution import signed_copy


REASON = "终验质量结论以正式检测报告（编号：JC-2026-018）为准。"


def sheet(title, *lines, graphic=False):
    data = BytesIO()
    c = canvas.Canvas(data, invariant=True)
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    c.setFont("STSong-Light",16)
    for i, line in enumerate(("虚构演练", title, *lines)):
        c.drawString(45, 795-i*40, line)
    if graphic:
        c.circle(260,480,13)
    c.save()
    return data.getvalue()


class InspectionReportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.signed = signed_copy(sheet("验收报告","合同编号：HT-100"),"QualityReview",reason=REASON)
        cls.documents = {"receipt": cls.signed}
        for name, number, contract in (("matched","JC-2026-018","HT-100"), ("different","JC-2026-081","HT-100"),
                                       ("other_contract","JC-2026-018","HT-101")):
            cls.documents[name] = sheet("检测报告","报告编号："+number,"合同编号："+contract,"检测结论：仅送检样品合格")
        cls.documents["graphic"] = sheet("检测报告","报告编号：JC-2026-018","合同编号：HT-100",graphic=True)
        cls.documents["readings"] = sheet("检测报告","报告编号：JC-2026-018","合同编号：HT-100",
                                          "检测范围：本合同全部交付设备","实际测温台数：1台","单机测温：QC-04，柜温8℃")
        cls.documents["followup"] = sheet("检测报告","报告编号：JC-2026-021","合同编号：HT-100","报告日期：2026年9月24日",
                                          "检测结论：所检设备柜温符合约定值","单机测温：QC-04，柜温3℃")
        cls.documents["partial"] = sheet("检测报告","报告编号：JC-***","合同编号：HT-100")
        cls.documents["replaces"] = sheet("检测报告","报告编号：JC-2026-021","合同编号：HT-100","说明：本报告替代原检测报告")
        cls.documents["renamed"] = sheet("随附清单","所引文件：检测报告","报告编号：JC-2026-018")
        cls.pages = {}
        import json
        with TemporaryDirectory() as folder:
            for name, raw in cls.documents.items():
                path = Path(folder) / (name+".pdf")
                path.write_bytes(raw)
                render(path,Path(folder),1)
                cls.pages[name], = json.loads((Path(folder)/"manifest.json").read_text())

    def paper(self, attachments, *, value="HT-100", version=config.RULE_VERSION):
        graph = {"documents":[], "facts":[], "documents_by_kind":{"acceptance":["d01"]}, "nodes":[], "edges":[]}
        originals = {}
        for i, name in enumerate(("receipt", *attachments),1):
            doc, page = f"d{i:02d}", self.pages[name]
            originals[doc] = raw = self.documents[name]
            digest = sha256(raw).hexdigest()
            graph["documents"].append({"id":doc,"ext":".pdf","name":"检测报告.pdf","sha256":digest,"pages":1,"size":len(raw)})
            graph["nodes"].append({"type":"page","id":doc+"/p1","sha256":page["sha256"],
                                   "text_sha256":sha256(page["text"].encode()).hexdigest(),
                                   "layer":page["layer"]["type"],"clause_text_only":page["layer"]["clause_text_only"]})
        origin = graph["documents"][0]
        state, signatures = inspect_original(self.signed)
        parent = "acceptance-pdf/d01"
        graph["acceptance_pdf_sources"] = {"records":[{"id":parent,"doc":"d01","unit":"d01","state":state,
            "signatures":signatures,"original_sha256":origin["sha256"]}]}
        graph["facts"] = [{"id":"d01/p1/f1","field":"contract_id","doc":"d01","page":1,"status":"anchored",
                           "source_sha256":origin["sha256"],"value":value,"quote":"合同编号：HT-100",
                           "source_line":{"number":3,"text":"合同编号：HT-100","rects":self.pages["receipt"]["layer"]["lines"]["3"]}}]
        read = lambda d: originals[d["id"]]
        rows = purposes.sources(graph,read)
        edition = tuple(map(int,version.split(".")))
        if edition >= purposes.REFERENCE_SINCE:
            inspection.attach(graph,rows,read,compare_scope=edition>=inspection_report_scope.SINCE,
                              compare_readings=edition>=inspection_report_readings.SINCE,
                              distinguish=edition>=inspection.SELECTION_SINCE)
        graph[purposes.KEY] = purposes.ledger(rows)
        policy = {"version":version, purposes.KEY:graph[purposes.KEY]["format"],
                  "code_sha256":{"signature_purposes.py":"a"*64,"inspection_reports.py":"b"*64,
                                 "inspection_report_scope.py":"c"*64,"inspection_report_readings.py":"d"*64}}
        nodes, edges = purposes.source_graph(rows)
        graph["nodes"].extend(nodes)
        graph["edges"].extend(edges)
        findings = []
        for i, (rule, depends) in enumerate((("H01",False),("H02",True),("H04",False),("H05",True)),1):
            f = {"id":f"{rule}-{i}","rule":rule,"scope":["d01"],"status":"ok","detail":"演练核对",
                 "evidence":[parent] if depends else []}
            if rule in ("H04","H05"):
                f["stage"]={"name":"第二期" if depends else "第一期"}
            findings.append(f)
        purposes.apply(graph,findings)
        procedures = []
        for f in findings:
            graph["edges"].extend({"type":"supports_result","from":r,"to":"finding/"+f["id"],"evidence":[r]} for r in f["evidence"])
            if purposes.KEY in f:
                procedures.append({**{k:f[k] for k in ("rule","stage","status","evidence") if k in f},
                                   "observation":f["detail"],purposes.KEY:deepcopy(rows)})
        return {"policy":policy, "graph":graph, "findings":findings,
                "calls":{"expert":{"response_id":"exercise","input":{"procedures":procedures}}}}, read

    def test_number_contract_and_original_scope(self):
        for files, expected in (([], "unlocated"), (["renamed","graphic"], "unlocated"), (["different"], "different"),
                                (["matched"], "matched"), (["other_contract"], "other_contract"), (["matched","matched"], "multiple")):
            with self.subTest(files=files):
                paper, read = self.paper(files)
                purposes.verify(paper,read,signing=True)
                row, = paper["graph"][purposes.KEY]["rows"]
                ref = row["report_reference"]
                self.assertEqual(ref["state"],expected)
                self.assertEqual(ref["signed_contract"]["fact"],"d01/p1/f1")
                self.assertEqual([f["rule"] for f in paper["findings"] if ref["id"] in f["evidence"]],["H02","H05"])
                self.assertEqual([f["status"] for f in paper["findings"]][::2],["ok","ok"])
                self.assertTrue(all(f["status"]!="ok" for f in paper["findings"] if purposes.KEY in f))
                if expected=="matched":
                    original, = ref["candidates"]
                    self.assertEqual(original["conclusion"]["quote"],"检测结论：仅送检样品合格")
                    self.assertEqual(original["number"]["rects"],self.pages["matched"]["layer"]["lines"]["3"])
                    self.assertEqual((ref["coverage"]["state"],ref["coverage"]["reported"]),("sample",None))
                else:
                    self.assertNotIn("coverage",ref)
        moved, read = self.paper(["matched"], value="HT-999")
        purposes.verify(moved,read)
        self.assertEqual(moved["graph"][purposes.KEY]["rows"][0]["report_reference"]["state"],"uncertain")

    def test_ambiguity_and_explicit_reference(self):
        for reason in ("无需检测报告","终验质量结论不以正式检测报告为准。",REASON+"该项已撤回。"):
            self.assertIsNone(inspection.requirement({"role":"acceptance","reason":reason}))
        self.assertIsNone(inspection.requirement({"role":"contract","reason":REASON}))
        self.assertEqual(inspection.requirement({"role":"reinspection","reason":REASON.replace("JC-2026-018","018***")}),("检测报告",None))
        self.assertEqual(inspection.requirement({"role":"acceptance","reason":"已收到检测资料，终验质量结论以正式检测报告为准。"}),("检测报告",None))
        for lines in (["报告编号：JC-018","报告编号：JC-019"], ["报告编号：JC-018","报告编号说明：仅显示后三位"]):
            self.assertIsNone(inspection.one_field(lines,{"报告编号"},identifier=True))

    def test_exact_signed_pair_identifies_readings_independently_of_upload_order(self):
        for files in (["followup","readings"],["readings","followup"]):
            with self.subTest(files=files):
                p,read=self.paper(files)
                purposes.verify(p,read,signing=True)
                row,=p["graph"][purposes.KEY]["rows"]
                ref=row["report_reference"]
                selected,=ref["candidates"]; other,=ref["other_reports"]
                self.assertEqual((ref["state"],selected["doc"],other["doc"]),("matched","d0"+str(2+files.index("readings")),"d0"+str(2+files.index("followup"))))
                self.assertEqual(other["issued"]["quote"],"报告日期：2026年9月24日")
                nodes=inspection.reading_nodes(ref)
                self.assertEqual([(n["doc"],n["label"]) for n in nodes],[(selected["doc"],"单机测温：QC-04，柜温8℃")])
                edge,=[e for e in p["graph"]["edges"] if e["type"]=="distinguishes_inspection_report"]
                self.assertEqual(edge["evidence"],[row["id"],ref["signed_contract"]["fact"],other["doc"],other["doc"]+"/p1"])
                changed=deepcopy(p)
                changed["graph"][purposes.KEY]["rows"][0]["report_reference"]["other_reports"][0]["issued"]["line"]+=1
                with self.assertRaises(ValueError):
                    purposes.verify(changed,read)
                edge["from"]=selected["doc"]+"/p1"
                with self.assertRaises(ValueError):
                    purposes.verify(p,read)
        old,read=self.paper(["readings","followup"],version="2026.11.29.04")
        ref=old["graph"][purposes.KEY]["rows"][0]["report_reference"]
        self.assertEqual(ref["state"],"multiple")
        self.assertNotIn("other_reports",ref)
        self.assertTrue(all("issued" not in c for c in ref["candidates"]))
        purposes.verify(old,read)

    def test_ambiguous_replacement_and_unreadable_reports_remain_for_review(self):
        for files in (["readings","matched"],["readings","partial"],["readings","replaces"],
                      ["readings","followup","graphic"],["different","other_contract"]):
            p,read=self.paper(files)
            purposes.verify(p,read,signing=True)
            ref=p["graph"][purposes.KEY]["rows"][0]["report_reference"]
            self.assertEqual(ref["state"],"multiple",files)
            self.assertNotIn("coverage",ref)
            self.assertNotIn("other_reports",ref)
        old,read=self.paper(["readings","replaces"],version="2026.11.29.04")
        purposes.verify(old,read)
        with self.assertRaisesRegex(ValueError,"待辨认的附件"):
            purposes.verify(old,read,signing=True)

    def test_later_report_date_uses_only_the_scoped_receipt_and_anchored_calendar_day(self):
        p,_=self.paper(["readings","followup"])
        graph=p["graph"]; ref=graph[purposes.KEY]["rows"][0]["report_reference"]
        paid={"doc":"d04","page":1,"id":"d04/p1/f1","field":"paid_on","status":"anchored","value":"2026年9月21日","quote":"付款日期：2026年9月21日",
              "source_line":{"text":"付款日期：2026年9月21日","number":8,"rects":[[0,0,.2,.1]]}}
        graph["documents_by_kind"]["bank_receipt"]=["d04"];graph["facts"].append(paid)
        f={"rule":"H05","stage":{"name":"第二期"},"scope":["d02","d03","d04"],"evidence":[paid["id"]],"payment_window":{"paid_on":"2026-09-21","paid_ref":paid["id"]}}
        compare=lambda:inspection.selection_detail(graph,f,ref)
        self.assertIn("付款日 2026-09-21 晚 3 天",compare())
        for change in ({"rule":"H04"},{"stage":{}},{"scope":["d03"]},{"evidence":[]},{"payment_window":{"paid_on":"2026-09-20","paid_ref":paid["id"]}}):
            self.assertNotIn("付款日",inspection.selection_detail(graph,{**f,**change},ref))
        for date in ("2026年9月21日","2026年9月20日","预计2026年9月24日","2026-09/24","2026年9月31日"):
            ref["other_reports"][0]["issued"]["value"]=date
            self.assertNotIn("付款日",compare())
        ref["other_reports"][0]["issued"]["value"]="2026年9月24日"
        paid["value"]="2026年9月20日";self.assertNotIn("付款日",compare())
        paid["value"]="2026年9月21日"
        paid["status"]="disputed";self.assertNotIn("付款日",compare())

    def test_feedback_on_other_attachment_only_accepts_its_own_cited_lines(self):
        import json
        from walkthrough import cited_inspection_line

        p,_=self.paper(["followup","readings"])
        ref=p["graph"][purposes.KEY]["rows"][0]["report_reference"]
        for candidate,name in ((ref["other_reports"][0],"followup"),(ref["candidates"][0],"readings")):
            source={"content":json.dumps(p),"text":self.pages[name]["text"],"original_hash":candidate["original_sha256"],
                    "page_hash":candidate["page_sha256"]}
            context={"doc":candidate["doc"],"page":1,"line":7}
            self.assertEqual(cited_inspection_line(source,context),name=="readings")
            self.assertTrue(cited_inspection_line(source,{**context,"line":3}))
            if name=="followup":
                self.assertTrue(cited_inspection_line(source,{**context,"line":5}))
                self.assertFalse(cited_inspection_line({**source,"original_hash":ref["candidates"][0]["original_sha256"]},context))

    def test_individual_rows_are_bound_to_the_original_and_only_the_relevant_findings(self):
        current, read = self.paper(["readings"])
        purposes.verify(current,read,signing=True)
        graph = current["graph"]
        source, = [n for n in graph["nodes"] if n["type"]=="inspection_report_reading"]
        self.assertEqual((source["id"],source["label"]),("inspection-report-line/d02/p1/l7","单机测温：QC-04，柜温8℃"))
        self.assertEqual([f["rule"] for f in current["findings"] if source["id"] in f["evidence"]],["H02","H05"])
        for edit in ("edge","unrelated","method","expert"):
            paper = deepcopy(current)
            if edit=="edge":
                paper["graph"]["edges"]=[e for e in paper["graph"]["edges"] if e["type"]!="contains_inspection_reading"]
            elif edit=="unrelated":
                paper["findings"][0]["evidence"].append(source["id"])
            elif edit=="method":
                del paper["policy"]["code_sha256"]["inspection_report_readings.py"]
            else:
                recorded=paper["calls"]["expert"]["input"]["procedures"][0][purposes.KEY][0]
                recorded["report_reference"]["coverage"]["readings"]["rows"][0]["value"]="4"
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                purposes.verify(paper,read)
        old,read = self.paper(["readings"],version="2026.11.29.02")
        self.assertNotIn("readings",old["graph"][purposes.KEY]["rows"][0]["report_reference"]["coverage"])
        purposes.verify(old,read,signing=True)

    def test_legacy_and_modified_evidence(self):
        prior,read = self.paper(["different"],version="2026.11.28.28")
        purposes.verify(prior,read)
        with self.assertRaisesRegex(ValueError,"重新审计"):
            purposes.verify(prior,read,signing=True)
        same,read = self.paper(["matched"],version="2026.11.29.01")
        self.assertNotIn("coverage",same["graph"][purposes.KEY]["rows"][0]["report_reference"])
        purposes.verify(same,read,signing=True)
        current,read = self.paper(["matched"])
        for target in ("page","edges","scope","expert","status","geometry","tested","method","expert_scope"):
            paper = deepcopy(current)
            ref = paper["graph"][purposes.KEY]["rows"][0]["report_reference"]
            if target=="page":
                paper["graph"]["nodes"][1]["text_sha256"]="c"*64
            elif target=="edges":
                paper["graph"]["edges"]=[e for e in paper["graph"]["edges"] if e["type"]!="inspection_attachment_page"]
            elif target=="scope":
                paper["findings"][0]["evidence"].append(ref["id"])
            elif target=="expert":
                paper["calls"]["expert"]["input"]["procedures"][0][purposes.KEY][0].pop("report_reference")
            elif target=="status":
                ref["state"]="different"
            elif target=="tested":
                ref["coverage"]["reported"]=1
            elif target=="method":
                del paper["policy"]["code_sha256"]["inspection_report_scope.py"]
            elif target=="expert_scope":
                del paper["calls"]["expert"]["input"]["procedures"][0][purposes.KEY][0]["report_reference"]["coverage"]
            else:
                ref["candidates"][0]["number"]["rects"]=[]
            with self.subTest(target=target), self.assertRaises(ValueError):
                purposes.verify(paper,read)
        with self.assertRaisesRegex(ValueError,"提交件摘要"):
            purposes.verify(current,lambda doc: self.documents["different"] if doc["id"]=="d02" else read(doc))
