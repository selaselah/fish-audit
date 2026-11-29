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
import inspection_report_receipts as delivery
import inspection_receipt_signers as signer_roles
import inspection_receipt_mandates as mandates
import inspection_reports as inspection
from pdf_execution import inspect_original
import signature_purposes as purposes
from test_pdf_execution import signed_copy


REASON = "终验质量结论以正式检测报告（编号：JC-2026-018）为准。"
GRANT_ROWS = [("委托书编号","WT-JC-018"),("合同编号","HT-100"),("委托单位","青禾演练中心"),("受托人","演练李宁"),
              ("代理事项","办理检测报告JC-2026-018交接"),("授权权限","仅限签收该报告"),("附加限制","不含终验签认和付款审批"),
              ("授权出具日期","2026年9月17日"),("授权起始日","2026年9月18日"),("授权截止日","2026年9月22日"),
              ("授权状态","有效"),("委托单位签章","青禾演练中心（已盖章）")]


def sheet(title, *lines, graphic=False, watermark="虚构演练"):
    data = BytesIO()
    c = canvas.Canvas(data, invariant=True)
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    c.setFont("STSong-Light",16)
    for i, line in enumerate((watermark, title, *lines)):
        c.setFont("STSong-Light", 9 if "SHA-256" in line else 16)
        c.drawString(45, 795-i*40, line)
    if graphic:
        c.circle(260,480,13)
    c.save()
    return data.getvalue()


class InspectionReportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        signing = ("验收报告","合同编号：HT-100","采购方：青禾演练中心","验收签认：演练许澄（已签字）")
        cls.signed = signed_copy(sheet(*signing,"验收范围：全部交付终验"),"QualityReview",reason=REASON)
        cls.documents = {"receipt": cls.signed}
        cls.documents["signed_by_agent"] = signed_copy(sheet(*signing[:3],"验收签认：演练李宁（已签字）","验收范围：全部交付终验"),
                                                       "QualityReview",reason=REASON)
        cls.documents["arrival_only"] = signed_copy(sheet(*signing,"验收范围：仅核对到货数量"),"QualityReview",reason=REASON)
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
        for name,dates in (("dated",["出具日期：2026年9月24日"]),("same_day",["报告日期：2026年9月21日"]),
                           ("prior",["签发日期：2026-09-20"]),("twice",["报告日期：2026年9月20日","签发日期：2026年9月24日"]),
                           ("reprint",["出具日期：2026年9月24日","说明：补发件"]),("test_only",[]),
                           ("notation",["出具日期：2026/9月24日"]),("tentative",["出具日期：2026年9月24日","说明：该日期暂定"])):
            cls.documents[name] = sheet("检测报告","报告编号：JC-2026-018","合同编号：HT-100","检测日期：2026年9月19日",*dates)
        terms = ("合同编号：HT-100","第二期：最终验收合格后支付60%","采购方：青禾演练中心")
        cls.documents["terms"] = sheet("采购合同",*terms)
        designated = "采购方检测报告签收人：演练李宁"
        final = "终验签认约定：终验须由演练许澄签字确认"
        for name,clauses in {"named":(designated,final),"other_receiver":("采购方检测报告签收人：演练许澄",final),
                "other_final":(designated,"终验签认约定：终验须由演练李宁签字确认"),"goods":("采购方设备收货人：演练许澄",final),
                "wrong_kind":("采购方检验报告签收人：演练许澄",final),"qualified":(designated,final,"附注：采购方另行指定代收人"),
                "second_receiver":(designated,final,"报告接收人：张勇"),"job_title":("采购方检测报告签收人：设备主管",final),
                "alternate":(designated,final,"特殊安排：收件人缺席时可由许澄签收"),
                "in_person":("采购方检测报告签收人：演练许澄",final,"办理限制：须本人到场"),
                "both_different":("采购方检测报告签收人：演练许澄","终验签认约定：终验须由演练周岚签字确认"),
                "joint_final":(designated,"终验签认约定：终验由许澄与李宁共同签字确认"),
                "only_receiver":(designated,),"only_final":(final,)}.items():
            cls.documents[name]=sheet("采购合同",*terms,*clauses)
        cls.documents["payment"] = sheet("银行付款回单","合同编号：HT-100","款项用途：第二期","交易状态：交易成功","付款日期：2026年9月21日")
        arrival = ["报告编号：JC-2026-018","合同编号：HT-100","收件单位：青禾演练中心","收件人：演练李宁","签收状态：已签收",
                   "寄出日期：2026年9月18日","签收日期：2026年9月24日","报告SHA-256："+sha256(cls.documents["prior"]).hexdigest()]
        variations = {"ack_late":arrival,"ack_before":[*arrival[:6],"收件日期：2026年9月20日",arrival[-1]],
                      "ack_same":[*arrival[:6],"签收日期：2026年9月21日",arrival[-1]],
                      "pre_issue":[*arrival[:6],"收件日期：2026年9月19日",arrival[-1]],
                      "wrong_file":[*arrival[:-1],"报告SHA-256："+("f"*64)],"by_number":arrival[:-1],
                      "supplier":[*arrival[:2],"收件单位：水印供方",*arrival[3:]],
                      "other_id":["报告编号：JC-2026-019",*arrival[1:]],"other_ht":[arrival[0],"合同编号：HT-200",*arrival[2:]],
                      "refused":[*arrival[:4],"签收状态：拒收",*arrival[5:]], "sent_only":[*arrival[:6],arrival[-1]],
                      "two_dates":[*arrival,"收件日期：2026年9月20日"],"revoked":[*arrival,"备注：该记录已撤回"],
                      "unnamed":[*arrival[:3],"收件人：未签字",*arrival[4:]],"later_dispatch":[*arrival[:5],"寄出日期：2026年9月25日",*arrival[6:]],
                      "partial_hash":[*arrival[:-1],"报告SHA-256：a1b2"],"amount_only":["款项用途：第二期"]}
        for name,lines in variations.items():
            cls.documents[name]=sheet("检测报告签收单",*lines)
        cls.documents["dispatch"]=sheet("检测报告寄送清单",*arrival)
        cls.documents["image_ack"]=sheet("检测报告签收单",*arrival,graphic=True)
        grant_variants = {"written":{},"expired":{"授权截止日":"2026年9月19日"},"dispatch":{"授权权限":"仅限递送该报告"},
                          "other_agent":{"受托人":"演练许澄"},"before":{"授权起始日":"2026年9月21日"},
                          "later":{"授权出具日期":"2026年9月21日"},"boundary":{"授权截止日":"2026年9月20日"},
                          "supplier":{"委托单位":"演练供方"},"unknown_scope":{"授权权限":"可代收，须经另行审批"},
                          "other_report":{"代理事项":"办理检测报告JC-2026-019交接"},"wrong_contract":{"合同编号":"HT-101"},
                          "revoked":{"授权状态":"已撤销"},"qualified":{"附加限制":"需二次签批方可收件"},
                          "different_seal":{"委托单位签章":"演练供方（已盖章）"},"bad_date":{"授权截止日":"2026年2月30日"},
                          "extra":{"备注":"收件授权已经撤回"},"joint":{"受托人":"林宁、许澄"},"graphic":{}}
        for key,edits in grant_variants.items():
            pairs = {**dict(GRANT_ROWS),**edits}
            cls.documents["grant_"+key] = sheet("授权委托书",*(k+"："+v for k,v in pairs.items()),
                    watermark="合成演练资料　仅供系统测试　无交易效力",graphic=key=="graphic")
        cls.pages = {}
        import json
        with TemporaryDirectory() as folder:
            for name, raw in cls.documents.items():
                path = Path(folder) / (name+".pdf")
                path.write_bytes(raw)
                render(path,Path(folder),1)
                cls.pages[name], = json.loads((Path(folder)/"manifest.json").read_text())

    def paper(self, attachments, *, value="HT-100", version=config.RULE_VERSION, payment=False, terms="terms", receipt="receipt"):
        graph = {"documents":[], "facts":[], "documents_by_kind":{"acceptance":["d01"]}, "nodes":[], "edges":[]}
        originals = {}
        names = [receipt,*attachments]
        if payment:
            names.extend([terms,"payment"])
        for i, name in enumerate(names,1):
            doc, page = f"d{i:02d}", self.pages[name]
            originals[doc] = raw = self.documents[name]
            digest = sha256(raw).hexdigest()
            graph["documents"].append({"id":doc,"ext":".pdf","name":"检测报告.pdf","sha256":digest,"pages":1,"size":len(raw)})
            graph["nodes"].append({"type":"page","id":doc+"/p1","sha256":page["sha256"],
                                   "text_sha256":sha256(page["text"].encode()).hexdigest(),
                                   "layer":page["layer"]["type"],"clause_text_only":page["layer"]["clause_text_only"]})
        origin = graph["documents"][0]
        state, signatures = inspect_original(originals["d01"])
        parent = "acceptance-pdf/d01"
        graph["acceptance_pdf_sources"] = {"records":[{"id":parent,"doc":"d01","unit":"d01","state":state,
            "signatures":signatures,"original_sha256":origin["sha256"]}]}
        graph["facts"] = [{"id":"d01/p1/f1","field":"contract_id","doc":"d01","page":1,"status":"anchored",
                           "source_sha256":origin["sha256"],"value":value,"quote":"合同编号：HT-100",
                           "source_line":{"number":3,"text":"合同编号：HT-100","rects":self.pages["receipt"]["layer"]["lines"]["3"]}}]
        payment_evidence = []
        grant_labels={label:field for field,labels in mandates.FIELDS.items() for label in labels}
        for i,name in enumerate(names):
            if not name.startswith("grant_"):
                continue
            doc=graph["documents"][i];page=self.pages[name];unit=doc["id"];pid=unit+"/p1"
            graph["documents_by_kind"].setdefault("power_of_attorney",[]).append(unit)
            for n,quote in enumerate(page["text"].splitlines()[2:],3):
                key,_,value=quote.partition("：");ref=f"{pid}/f{n}"
                graph["facts"].append({"id":ref,"field":grant_labels.get(key,"other"),"value":value,"quote":quote,
                    "page":1,"doc":unit,"status":"anchored","source_sha256":doc["sha256"],"page_sha256":page["sha256"],
                    "source_line":{"number":n,"text":quote,"rects":page["layer"]["lines"][str(n)]}})
                graph["edges"].append({"from":pid,"to":ref,"type":"records","evidence":[ref]})
        if payment:
            page = self.pages[receipt]
            graph["facts"].append({"id":"d01/p1/f2","field":"buyer","doc":"d01","page":1,"status":"anchored",
                                   "source_sha256":origin["sha256"],"page_sha256":page["sha256"],"value":"青禾演练中心",
                                   "quote":"采购方：青禾演练中心","source_line":{"number":4,"text":"采购方：青禾演练中心","rects":page["layer"]["lines"]["4"]}})
            graph["edges"].append({"from":"d01/p1","to":"d01/p1/f2","type":"records","evidence":["d01/p1/f2"]})
            quote = page["text"].splitlines()[4]
            graph["facts"].append({"id":"d01/p1/f3","field":"acceptance_signer","doc":"d01","page":1,"status":"confirmed",
                "source_sha256":origin["sha256"],"page_sha256":page["sha256"],"value":quote.split("：",1)[1],"quote":quote,
                "source_line":{"number":5,"text":quote,"rects":page["layer"]["lines"]["5"]}})
            graph["edges"].append({"from":"d01/p1","to":"d01/p1/f3","type":"records","evidence":["d01/p1/f3"]})
            scope=page["text"].splitlines()[5]
            graph["facts"].append({"id":"d01/p1/f4","field":"acceptance_scope","doc":"d01","page":1,"status":"anchored",
                "source_sha256":origin["sha256"],"page_sha256":page["sha256"],"value":scope.split("：",1)[1],"quote":scope,
                "source_line":{"number":6,"text":scope,"rects":page["layer"]["lines"]["6"]}})
            graph["edges"].append({"from":"d01/p1","to":"d01/p1/f4","type":"records","evidence":["d01/p1/f4"]})
            extra = ["acceptance_signing_clause" if s.startswith("终验签认约定") else "other" for s in self.pages[terms]["text"].splitlines()[5:]]
            for name,kind,fields in ((terms,"contract",("contract_id","payment_stage","buyer",*extra)),
                                     ("payment","bank_receipt",("contract_id","payment_designation","transfer_status","paid_on"))):
                doc=graph["documents"][names.index(name)]
                page=self.pages[name]
                graph["documents_by_kind"][kind]=[doc["id"]]
                for n,field in enumerate(fields,3):
                    quote=page["text"].splitlines()[n-1]
                    pid=doc["id"]+"/p1"; fid=f"{pid}/f{n}"
                    graph["facts"].append({"id":fid,"field":field,"doc":doc["id"],"page":1,"status":"anchored",
                        "source_sha256":doc["sha256"],"page_sha256":page["sha256"],"value":quote.split("：",1)[1],"quote":quote,
                        "source_line":{"number":n,"text":quote,"rects":page["layer"]["lines"][str(n)]}})
                    graph["edges"].append({"from":pid,"to":fid,"type":"records","evidence":[fid]})
                    payment_evidence.append(fid)
        read = lambda d: originals[d["id"]]
        rows = purposes.sources(graph,read)
        edition = tuple(map(int,version.split(".")))
        if edition >= purposes.REFERENCE_SINCE:
            inspection.attach(graph,rows,read,compare_scope=edition>=inspection_report_scope.SINCE,
                              compare_readings=edition>=inspection_report_readings.SINCE,
                              distinguish=edition>=inspection.SELECTION_SINCE,compare_dates=edition>=inspection.ISSUANCE_SINCE,
                              compare_receipts=edition>=delivery.SINCE,compare_signers=edition>=signer_roles.SINCE,
                              compare_mandates=edition>=mandates.SINCE,compare_terminal_limits=edition>=mandates.FINAL_SINCE)
        graph[purposes.KEY] = purposes.ledger(rows)
        policy = {"version":version, purposes.KEY:graph[purposes.KEY]["format"],
                  "code_sha256":{"signature_purposes.py":"a"*64,"inspection_reports.py":"b"*64,
                                 "inspection_report_scope.py":"c"*64,"inspection_report_readings.py":"d"*64,"inspection_report_receipts.py":"e"*64,
                                 "inspection_receipt_signers.py":"f"*64,"inspection_receipt_mandates.py":"9"*64}}
        nodes, edges = purposes.source_graph(rows)
        graph["nodes"].extend(nodes)
        graph["edges"].extend(edges)
        findings = []
        for i, (rule, depends) in enumerate((("H01",False),("H02",True),("H04",False),("H05",True)),1):
            f = {"id":f"{rule}-{i}","rule":rule,"scope":["d01"],"status":"ok","detail":"演练核对",
                 "evidence":[parent] if depends else []}
            if rule in ("H04","H05"):
                f["stage"]={"name":"第二期" if depends else "第一期"}
            if payment and rule=="H05":
                contract,bank=graph["documents_by_kind"]["contract"][0],graph["documents_by_kind"]["bank_receipt"][0]
                f["scope"].extend([contract,bank]);f["evidence"].extend(payment_evidence)
                f["stage"].update(clause="最终验收合格后支付60%",share="60",clause_ref=contract+"/p1/f4")
            findings.append(f)
        purposes.apply(graph,findings)
        procedures = []
        for f in findings:
            graph["edges"].extend({"type":"supports_result","from":r,"to":"finding/"+f["id"],"evidence":[r]} for r in f["evidence"])
            if purposes.KEY in f:
                procedures.append({**{k:deepcopy(f[k]) for k in ("rule","stage","status","evidence",inspection.DATES_KEY) if k in f},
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

    def test_report_issuance_date_is_bound_to_one_acceptance_installment(self):
        for label,days in (("dated",3),("same_day",0),("prior",-1)):
            p,read=self.paper([label],payment=True)
            purposes.verify(p,read,signing=True)
            f=p["findings"][-1]; check,=f[inspection.DATES_KEY]
            self.assertEqual((check["days"],f["status"]),(days,"risk" if days>0 else "missing"))
            self.assertEqual((check["report_ref"],check["paid_ref"],check["clause_ref"]),("inspection-report-line/d02/p1/l6","d04/p1/f6","d03/p1/f4"))
            self.assertEqual([s["rule"] for s in p["findings"] if check["report_ref"] in s["evidence"]],["H05"])
            old,read=self.paper([label],version="2026.11.29.05",payment=True)
            self.assertNotIn(inspection.DATES_KEY,old["findings"][-1])
            purposes.verify(old,read)
            if days>0:
                with self.assertRaisesRegex(ValueError,"出具日期晚于"):
                    purposes.verify(old,read,signing=True)
            else:
                purposes.verify(old,read,signing=True)
        for label in ("test_only","notation","reprint","tentative","twice"):
            p,read=self.paper([label],payment=True);purposes.verify(p,read,signing=True)
            self.assertNotIn(inspection.DATES_KEY,p["findings"][-1],label)

    def test_cited_dates_cannot_be_transferred_to_another_document_or_stage(self):
        p,read=self.paper(["dated"],payment=True)
        for edit in ("date","graph","expert","extra","status","clause","bank","proof"):
            test=deepcopy(p); g=test["graph"];f=test["findings"][-1];ref=g[purposes.KEY]["rows"][0]["report_reference"]
            if edit=="date": f[inspection.DATES_KEY][0]["report_on"]="2026-09-19"
            if edit=="graph": g["edges"]=[e for e in g["edges"] if e["type"]!="inspection_date_basis"]
            if edit=="expert": del test["calls"]["expert"]["input"]["procedures"][-1][inspection.DATES_KEY]
            if edit=="extra": test["findings"][1]["evidence"].append(ref["issued_ref"])
            if edit=="status": f["status"]="missing"
            if edit=="clause": f["stage"]["clause"]="合同生效后支付60%"
            if edit=="bank": next(q for q in g["facts"] if q["field"]=="transfer_status")["status"]="disputed"
            if edit=="proof": g["payment_execution_sources"]={"units":[{"unit":"d04","state":"return_noted"}]}
            with self.subTest(edit=edit),self.assertRaises(ValueError):
                purposes.verify(test,read)

    def test_buyer_receipt_belongs_to_the_cited_report_and_one_actual_payment(self):
        for label,state,days in (("ack_late","same_file",3),("ack_same","same_file",0),("ack_before","same_file",-1),
                                 ("by_number","by_number",3),("wrong_file","different_file",None),("pre_issue","before_issue",None)):
            with self.subTest(label=label):
                paper,read = self.paper(["prior",label],payment=True)
                purposes.verify(paper,read,signing=True)
                finding = paper["findings"][-1]
                check, = finding[inspection.DATES_KEY]
                receipt = check["receipt"]
                self.assertEqual((check["days"],receipt["state"],receipt.get("days")),(-1,state,days))
                self.assertEqual("received_on" in receipt,days is not None)
                self.assertEqual(finding["status"],"missing" if days in (-1,0) else "risk")
                ref = paper["graph"][purposes.KEY]["rows"][0]["report_reference"]
                self.assertEqual(receipt["source_ref"],delivery.line_id(ref["receipt_record"],"digest" if state=="different_file" else "received"))
                for node in delivery.nodes(ref):
                    self.assertEqual(node["label"],self.pages[label]["text"].splitlines()[node["line"]-1])
                    self.assertEqual([f["rule"] for f in paper["findings"] if node["id"] in f["evidence"]],["H05"])
                legacy,read = self.paper(["prior",label],version="2026.11.29.06",payment=True)
                self.assertNotIn("receipt",legacy["findings"][-1][inspection.DATES_KEY][0])
                purposes.verify(legacy,read)
                if days in (0,-1):
                    purposes.verify(legacy,read,signing=True)
                else:
                    with self.assertRaisesRegex(ValueError,"签收单"):
                        purposes.verify(legacy,read,signing=True)

    def test_receipt_date_is_never_substituted_from_other_people_files_or_timestamps(self):
        for extra in (["supplier"],["other_id"],["other_ht"],["refused"],["sent_only"],["two_dates"],["dispatch"],["revoked"],
                      ["partial_hash"],["amount_only"],["ack_late","ack_before"],["ack_late","two_dates"],["image_ack"],["unnamed"],["later_dispatch"]):
            with self.subTest(extra=extra):
                p,read = self.paper(["prior",*extra],payment=True)
                purposes.verify(p,read)
                ref = p["graph"][purposes.KEY]["rows"][0]["report_reference"]
                self.assertNotIn("receipt_record",ref)
                self.assertFalse(any("receipt" in c for c in p["findings"][-1].get(inspection.DATES_KEY,[])))

    def test_receipt_claim_and_walkthrough_source_must_reproduce_from_the_same_bytes(self):
        import json
        from walkthrough import cited_inspection_line

        p,read = self.paper(["prior","ack_late"],payment=True)
        graph = p["graph"]
        ref = graph[purposes.KEY]["rows"][0]["report_reference"]
        receipt = ref["receipt_record"]
        f = p["findings"][-1]
        evidence = f[inspection.DATES_KEY][0]["receipt"]["source_ref"]
        source = {"content":json.dumps(p),"text":self.pages["ack_late"]["text"],"original_hash":receipt["original_sha256"],"page_hash":receipt["page_sha256"]}
        context = {"doc":"d03","page":1,"line":receipt["fields"]["received"]["line"]}
        self.assertTrue(cited_inspection_line(source,context))
        self.assertFalse(cited_inspection_line(source,{**context,"line":context["line"]-1}))
        self.assertFalse(cited_inspection_line({**source,"original_hash":ref["candidates"][0]["original_sha256"]},context))
        for change in ("payment","digest","exception","basis","source","method","expert","other_finding"):
            paper = deepcopy(p)
            g = paper["graph"]
            claimant = paper["findings"][-1]
            record = g[purposes.KEY]["rows"][0]["report_reference"]["receipt_record"]
            if change=="payment": claimant[inspection.DATES_KEY][0]["receipt"]["days"]=-1
            if change=="digest": record["fields"]["digest"]["value"]="f"*64
            if change=="exception": claimant["status"]="missing"
            if change=="basis": g["edges"]=[e for e in g["edges"] if e["type"]!="inspection_receipt_party"]
            if change=="source": g["edges"]=[e for e in g["edges"] if e["from"]!=evidence or e["type"]!="supports_result"]
            if change=="method": del paper["policy"]["code_sha256"]["inspection_report_receipts.py"]
            if change=="expert": del paper["calls"]["expert"]["input"]["procedures"][-1][inspection.DATES_KEY][0]["receipt"]
            if change=="other_finding": paper["findings"][1]["evidence"].append(evidence)
            with self.subTest(change=change),self.assertRaises(ValueError):
                purposes.verify(paper,read)

    def test_receiving_and_final_acceptance_compare_their_own_two_originals(self):
        for terms in ("named","other_receiver","other_final"):
            with self.subTest(terms=terms):
                p,read=self.paper(["prior","ack_before"],payment=True,terms=terms)
                purposes.verify(p,read,signing=True)
                h02,h05=p["findings"][1],p["findings"][-1]
                check,=h05[inspection.DATES_KEY]
                pairs=check["receipt"]["signers"]
                for role,c in pairs.items():
                    differs=terms==("other_receiver" if role=="receipt" else "other_final")
                    self.assertEqual(c["state"],"different" if differs else "same")
                    self.assertIn(signer_roles.detail(role,c),h05["detail"])
                    self.assertEqual(signer_roles.detail(role,c) in h02["detail"],role=="acceptance")
                    edge,=[e for e in p["graph"]["edges"] if e["type"]==signer_roles.EDGES[role]]
                    self.assertEqual((edge["from"],edge["to"]),(c["clause_ref"],c["signed_ref"]))
                self.assertEqual(pairs["receipt"]["signed_ref"],"inspection-report-line/d03/p1/l6")
                self.assertEqual(pairs["acceptance"]["signed_ref"],"d01/p1/f3")
                self.assertEqual((h02["status"],h05["status"]),("risk" if terms=="other_final" else "missing",
                                                                 "risk" if terms!="named" else "missing"))
                old,read=self.paper(["prior","ack_before"],payment=True,terms=terms,version="2026.11.29.07")
                self.assertNotIn("signers",old["findings"][-1][inspection.DATES_KEY][0]["receipt"])
                purposes.verify(old,read)
                if terms=="named":
                    purposes.verify(old,read,signing=True)
                else:
                    with self.assertRaisesRegex(ValueError,"指定的报告收件人或终验签认人"):
                        purposes.verify(old,read,signing=True)

    def test_legacy_receiver_fact_covers_only_its_complete_confirmed_original_line(self):
        from graph import build_graph

        text = "采购方检测报告签收人：演练林宁"
        doc = {"id":"d01","name":"采购合同","sha256":"original"}
        for decision,value,duplicate,located,covered in (
                ("confirm","演练林宁",False,True,True),("confirm",text,False,True,True),
                ("confirm","林宁",False,True,False),("dispute","演练林宁",False,True,False),
                (None,"演练林宁",False,True,False),("confirm","演练林宁",True,True,False),
                ("confirm","演练林宁",False,False,False)):
            with self.subTest(decision=decision,value=value,duplicate=duplicate,located=located):
                fact = {"field":"other","value":value,"quote":text,"region":"top"}
                page = {"doc":"d01","number":1,"sha256":"page","text":text+("\n"+text if duplicate else ""),
                        "layer":{"type":"text","lines":{"1":[[0,.1,.9,.2]]} if located else {}},
                        "extraction":{"output":{"quality":"readable","facts":[fact]}}}
                attestations = {"d01/p1/f1":{"decision":decision,"source_check":{"fixture":True}}} if decision else {}
                g = build_graph([doc],[page],attestations)
                self.assertEqual([v["field"] for v in g["facts"]],["other"])
                self.assertEqual(any(v.get("field")=="report_receiver" for v in g["gaps"]),not covered)

    def test_alternative_receiving_authority_and_joint_final_are_not_borrowed(self):
        for terms,expected in (("goods",{"acceptance"}),("wrong_kind",{"acceptance"}),("qualified",set()),
                ("second_receiver",{"acceptance"}),("alternate",{"acceptance"}),("job_title",{"acceptance"}),("joint_final",{"receipt"}),
                ("only_receiver",{"receipt"}),("only_final",{"acceptance"})):
            with self.subTest(terms=terms):
                p,read=self.paper(["prior","ack_before"],payment=True,terms=terms);purposes.verify(p,read,signing=True)
                check=p["findings"][-1][inspection.DATES_KEY][0]["receipt"]
                self.assertEqual(set(check.get("signers",{})),expected)
        for attachments in (["prior","wrong_file"],["prior","ack_before","renamed"]):
            p,read=self.paper(attachments,payment=True,terms="named");purposes.verify(p,read)
            self.assertNotIn("signers",p["findings"][-1][inspection.DATES_KEY][0]["receipt"])
        p,read=self.paper(["prior","ack_before"],payment=True,terms="other_final",receipt="arrival_only")
        purposes.verify(p,read,signing=True)
        self.assertEqual(set(p["findings"][-1][inspection.DATES_KEY][0]["receipt"]["signers"]),{"receipt"})

    def test_issued_name_check_cannot_change_duty_party_or_expert_evidence(self):
        p,read=self.paper(["prior","ack_before"],payment=True,terms="other_receiver")
        for edit in ("swap","method","source","report","expert","status","other_person","final_observation"):
            case=deepcopy(p)
            f=case["findings"][-1];pairs=f[inspection.DATES_KEY][0]["receipt"]["signers"];graph=case["graph"]
            if edit=="swap": pairs["receipt"]["signed_ref"]=pairs["acceptance"]["signed_ref"]
            if edit=="method": del case["policy"]["code_sha256"]["inspection_receipt_signers.py"]
            if edit=="source": graph["edges"]=[e for e in graph["edges"] if e["type"]!=signer_roles.EDGES["receipt"]]
            if edit=="report": del f[inspection.DATES_KEY][0]["receipt"]["signers"]
            if edit=="expert": del case["calls"]["expert"]["input"]["procedures"][-1][inspection.DATES_KEY][0]["receipt"]["signers"]
            if edit=="status": f["status"]="missing"
            if edit=="other_person": next(i for i in graph["facts"] if i["id"]==pairs["receipt"]["clause_ref"])["status"]="disputed"
            if edit=="final_observation": case["findings"][1]["detail"]=""
            with self.subTest(edit=edit),self.assertRaises(ValueError):
                purposes.verify(case,read)

    def test_mandate_checks_task_person_and_registered_day_independently(self):
        for name,timing in (("written","inside"),("expired","expired"),("dispatch","inside"),("other_agent","inside"),
                            ("before","before"),("later","issued_later"),("boundary","same_day"),("revoked","inside")):
            with self.subTest(name=name):
                docs=["prior","ack_before","grant_"+name]
                paper,read=self.paper(docs,payment=True,terms="other_receiver")
                purposes.verify(paper,read,signing=True)
                h02,h05=paper["findings"][1],paper["findings"][-1]
                receipt=h05[inspection.DATES_KEY][0]["receipt"];pair=receipt["signers"]["receipt"];m=pair["mandate"]
                self.assertEqual((pair["state"],receipt["signers"]["acceptance"]["state"]),("different","same"))
                self.assertEqual((m["timing"],m["scope"],m["same_agent"]),(timing,"dispatch" if name=="dispatch" else "receipt",name!="other_agent"))
                self.assertEqual(h05["status"],"missing" if name=="written" else "risk")
                self.assertEqual(m["recorded_state"],"已撤销" if name=="revoked" else "有效")
                self.assertTrue(set(mandates.evidence(m))<=set(h05["evidence"]))
                self.assertIn(mandates.detail(m),h05["detail"]);self.assertNotIn(mandates.detail(m),h02["detail"])
                self.assertFalse(set(mandates.evidence(m))&set(h02["evidence"]))
                edge,=[e for e in paper["graph"]["edges"] if e["type"]==mandates.EDGE]
                self.assertEqual((edge["from"],edge["to"]),(m["basis"]["grant_scope"],pair["signed_ref"]))
                self.assertIn(receipt["source_ref"],edge["evidence"])
                old,read=self.paper(docs,payment=True,terms="other_receiver",version="2026.11.29.09")
                purposes.verify(old,read);self.assertNotIn("signers",old["findings"][-1][inspection.DATES_KEY][0]["receipt"])
                if name=="written":
                    purposes.verify(old,read,signing=True)
                else:
                    with self.assertRaisesRegex(ValueError,"代收委托书"):
                        purposes.verify(old,read,signing=True)
    def test_final_signer_who_received_the_report_is_bound_to_the_written_exclusion(self):
        files=["prior","ack_before","grant_written"]
        p,read=self.paper(files,payment=True,terms="both_different",receipt="signed_by_agent")
        purposes.verify(p,read,signing=True)
        h02,h05=p["findings"][1],p["findings"][-1]
        pairs=h05[inspection.DATES_KEY][0]["receipt"]["signers"];final=pairs["acceptance"];limit=final["mandate_limit"]
        self.assertEqual((h02["status"],h05["status"]),("risk","risk"))
        self.assertTrue(mandates.covers_receipt(pairs["receipt"]["mandate"]))
        self.assertIn(limit["quote"],h02["detail"])
        self.assertEqual(h05["detail"].count(limit["quote"]),1)
        self.assertTrue(set(mandates.final_evidence(limit))<=set(h02["evidence"]))
        edge,=[e for e in p["graph"]["edges"] if e["type"]==mandates.FINAL_EDGE]
        self.assertEqual((edge["from"],edge["to"]),(limit["basis"]["grant_conditions"],final["signed_ref"]))
        for change in ("edge","source","text","scope","note"):
            forged=deepcopy(p);item=forged["findings"][1]
            if change=="edge":forged["graph"]["edges"].remove(edge)
            elif change=="scope":item["scope"].remove(limit["doc"])
            elif change=="text":item["detail"]=item["detail"].replace(limit["quote"],"另有权限")
            elif change=="source":item["evidence"].remove(limit["basis"]["grant_conditions"])
            else:forged["calls"]["expert"]["input"]["procedures"][0]["observation"]="终验已通过"
            with self.assertRaises(ValueError):purposes.verify(forged,read,signing=True)
        old,read=self.paper(files,payment=True,terms="both_different",receipt="signed_by_agent",version="2026.11.29.10")
        purposes.verify(old,read,signing=True)
        self.assertNotIn("mandate_limit",old["findings"][-1][inspection.DATES_KEY][0]["receipt"]["signers"]["acceptance"])
        p,read=self.paper(["prior","ack_before","grant_other_agent"],payment=True,terms="both_different",receipt="signed_by_agent")
        purposes.verify(p,read);self.assertNotIn("mandate_limit",p["findings"][-1][inspection.DATES_KEY][0]["receipt"]["signers"]["acceptance"])

    def test_unrelated_or_qualified_mandates_remain_for_review(self):
        for name in ("supplier","other_report","unknown_scope","wrong_contract","different_seal","bad_date",
                     "qualified","extra","graphic","joint"):
            with self.subTest(name=name):
                p,read=self.paper(["prior","ack_before","grant_"+name],payment=True,terms="other_receiver")
                purposes.verify(p,read)
                self.assertNotIn("signers",p["findings"][-1][inspection.DATES_KEY][0]["receipt"])
        for files,term in ((["prior","ack_before","grant_written","grant_expired"],"other_receiver"),
                           (["prior","by_number","grant_written"],"other_receiver"),
                           (["prior","ack_before","grant_written"],"in_person")):
            p,read=self.paper(files,payment=True,terms=term);purposes.verify(p,read)
            self.assertNotIn("signers",p["findings"][-1][inspection.DATES_KEY][0]["receipt"])

    def test_tampered_mandate_page_fact_edge_or_expert_input_is_rejected(self):
        source,read=self.paper(["prior","ack_before","grant_expired"],payment=True,terms="other_receiver")
        for edit in ("grant","scope","ref","hash","position","edge","expert","method","status","evidence"):
            with self.subTest(edit=edit):
                p=deepcopy(source);g=p["graph"];f=p["findings"][-1]
                row=next(r for r in g[purposes.KEY]["rows"] if r.get("report_reference"))
                m=row["report_reference"]["receipt_record"]["signers"]["receipt"]["mandate"]
                fact=next(v for v in g["facts"] if v["id"]==m["basis"]["grant_scope"])
                if edit=="grant":m["ends_on"]="2026-09-30"
                elif edit=="scope":f[inspection.DATES_KEY][0]["receipt"]["signers"]["receipt"]["mandate"]["scope"]="receipt-only"
                elif edit=="ref":m["basis"]["grant_scope"]=m["basis"]["grant_conditions"]
                elif edit=="hash":fact["source_sha256"]="a"*64
                elif edit=="position":fact["source_line"]["rects"]=[]
                elif edit=="expert":p["calls"]["expert"]["input"]["procedures"][-1]["observation"]="已通过"
                elif edit=="edge":g["edges"]=[e for e in g["edges"] if e["type"]!=mandates.EDGE]
                elif edit=="method":del p["policy"]["code_sha256"]["inspection_receipt_mandates.py"]
                elif edit=="status":f["status"]="missing"
                else:f["evidence"].remove(m["basis"]["grant_until"])
                with self.assertRaises(ValueError):purposes.verify(p,read)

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
