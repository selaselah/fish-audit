import hashlib
import io
import json
import subprocess
import sys
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import pypdfium2
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas

import payment_request
import payment_delivery_scope as delivery_scope
import payment_review_log
import payment_service_period as period
import payment_planned_date as planned_dates
from config import CaseError, SERVER
from conclusions import conclusion
from controls import execute
from evidence import export_bundle
from identity import Directory
from jobs import Worker
from storage import Store, encode
from verify import verify


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def original(rows, scan):
    pdf = io.BytesIO()
    sheet = canvas.Canvas(pdf, pagesize=(595,842), invariant=True)
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    sheet.setFont("STSong-Light",14)
    for n,row in enumerate(rows):
        sheet.drawString(42,780-35*n,row["quote"])
    sheet.save()
    if not scan:
        return pdf.getvalue()
    picture = io.BytesIO()
    with pypdfium2.PdfDocument(pdf.getvalue()) as document:
        document[0].render(scale=1.5).to_pil().save(picture,"JPEG",quality=90)
    return picture.getvalue()


def repack(stream, change):
    """Update the manifest and revision pin so the independent source check is exercised."""
    with zipfile.ZipFile(stream) as bundle:
        files = {p:bundle.read(p) for p in bundle.namelist()}
    report, journal = (json.loads(files[p]) for p in ("report.json","journal.json"))
    manifest = json.loads(files.pop("manifest.json"))
    change(files,report,journal)
    files["report.json"] = encode(report).encode()
    fingerprint = sha(files["report.json"])
    next(r for r in journal["revisions"] if r["rev"]==manifest["revision"])["hash"] = fingerprint
    files["journal.json"] = encode(journal).encode()
    manifest.update(report_sha256=fingerprint,files=[{"path":p,"sha256":sha(v),"bytes":len(v)} for p,v in files.items()])
    out = io.BytesIO()
    with zipfile.ZipFile(out,"w",zipfile.ZIP_DEFLATED) as bundle:
        for p,data in files.items():
            bundle.writestr(p,data)
        bundle.writestr("manifest.json",encode(manifest))
    return out


class ServicePeriodSignoffTests(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.store = Store(Path(root.name))
        self.case = "period-signoff"

    def issue(self, *, scan=False, dates=True, partial=False, addendum=False, unclassified=False, condition=False,
              supplement=None, workspace="local", user=None, plan=False):
        fee = {"description":"设备维护","amount":"30"}
        if dates:
            fee["service_start"] = "2026-09-01"
            if not partial:
                fee["service_end"] = "2026-09-30"
        request = payment_request.normalize({"payer":"演练采购方","currency":"CNY","total":"30",
            **({"application":{"planned_on":"2026-10-11"}} if plan else {}),"recipients":[
            {"name":"演练服务方","amount":"30","reference":"HT-17","expenses":[fee]}]})
        base = [("contract","采购合同","采购合同"), ("buyer","演练采购方","甲方：演练采购方"),
                ("seller","演练服务方","乙方：演练服务方"), ("contract_id","HT-17","合同编号：HT-17"),
                ("contract_service_start","2026-09-01","服务起日：2026-09-01"),
                ("contract_service_end","2026-09-30","服务止日：2026-09-30")]
        rider = [("contract_addendum","补充协议","补充协议"),("base_contract_ref","OTHER-18","原合同编号：OTHER-18"),
                 ("contract_validity_range","2026-01-01 至 2026-12-31","合同有效期：2026-01-01 至 2026-12-31")]
        if plan:
            base.extend([("payment_deadline","合同签订后3个工作日内（按国务院调休安排）","付款期限：合同签订后3个工作日内（按国务院调休安排）"),
                         ("signed_on","2026-09-30","签订日期：2026-09-30")])
        materials = [base]
        if addendum:
            materials.append(rider)
        if unclassified:
            materials.append([("other","续期另议","服务期限：续期另议")])
        docs, outputs = [], {}
        for i, rows in enumerate(materials, 1):
            ident = f"d{i:02d}"
            observations = [{"field":k,"value":v,"quote":q,"region":"top"} for k,v,q in rows]
            unread = unclassified and i == len(materials)
            outputs[ident] = {"facts":[],"quality":"unreadable"} if unread else {"facts":observations,"quality":"readable"}
            ext = ".jpg" if scan or unread else ".pdf"
            printed = [*observations,{"quote":"合同期限附注：续期另议。"}] if condition and i==1 else observations
            raw = original(printed,ext == ".jpg")
            directory = self.store.files/self.case/ident
            directory.mkdir(parents=True)
            (directory/("original"+ext)).write_bytes(raw)
            docs.append({"id":ident,"name":ident+ext,"ext":ext,"size":len(raw),"sha256":sha(raw)})
        self.store.create(self.case,"服务费核图演练",docs,self.case,self.case,payment_request.PROFILE,workspace,user,supplement,
                          payment_request=request,submitter_name="演练经办",submitter_department="采购")
        def extract(path):
            output = outputs[path.parent.name]
            checks = [{"index":str(n),"support":"clear"} for n in range(1,len(output["facts"])+1)]
            return output,{"model":"fixture","output":output,"check":{"model":"fixture","output":{"checks":checks}}}
        self.worker = Worker(self.store,extract,lambda g,f: ([],{"model":"fixture","output":{"followups":[]}}))
        self.worker.run(self.store.claim())
        return self.store.report(self.case,1)

    def sign(self, rev, decision, *, actor=None):
        self.store.review(self.case,rev,"初核员","已对照当时的合同页。",decision,actor=actor)

    def peer(self, rev, decision, finding):
        pin, = self.store.detail(self.case)["referrals"]
        return self.store.resolve_referral(self.case,rev,pin["report_hash"],pin["signoff_hash"],"复核员",
                                           "已核对所引期间条款。",decision,[finding])

    def review_open(self, bundle):
        for f in bundle["report"]["findings"]:
            if f["status"] != "ok":
                payment_review_log.save(self.store,self.case,bundle["rev"],{
                    "key":"period-review-sign-"+f["id"],"sha256":bundle["sha256"],"finding":f["id"],
                    "action":"review","expected":0,"note":"核对该项所引原件。"},"复核员",None)

    def export(self, rev):
        out = io.BytesIO()
        export_bundle(self.store,self.case,rev,out)
        return out

    def test_signed_native_endpoints_reproduce_from_the_pdf_and_the_archived_code(self):
        bundle = self.issue(addendum=True)
        finding, = [f for f in bundle["report"]["findings"] if f["rule"]=="F10"]
        self.assertEqual(finding["status"],"ok",finding)
        archive = self.export(1)
        with zipfile.ZipFile(archive) as z:
            self.assertEqual(z.read("methods/payment_service_period.py"),(SERVER/"payment_service_period.py").read_bytes())
        def moved(files,report,journal):
            fact = next(f for f in report["graph"]["facts"] if f["field"]=="contract_service_end")
            fact["source_line"]["rects"] = [[.01,.02,.3,.09]]
        with self.assertRaisesRegex(ValueError,"行坐标|字段引文"):
            verify(repack(archive,moved),True)
        with self.assertRaisesRegex(CaseError,"待人工复核"):
            self.sign(1,"approve")
        self.review_open(bundle)
        self.sign(1,"approve")
        with TemporaryDirectory() as tmp:
            path = Path(tmp)/"service.zip"
            path.write_bytes(self.export(1).getvalue())
            result = subprocess.run([sys.executable,"-B",str(SERVER/"verify.py"),"--rules",str(path)],capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn("规则复算一致",result.stdout)

    def test_return_checks_unmatched_addendum_and_guards_files_until_the_decision(self):
        self.issue(partial=True,addendum=True)
        image = self.store.files/self.case/"d02"/"1.jpg"
        data = image.read_bytes()
        image.write_bytes(data+b"changed")
        for decision in ("approve","return","escalate"):
            with self.subTest(decision=decision), self.assertRaisesRegex(CaseError,"页图"):
                self.sign(1,decision)
        image.write_bytes(data)
        checked = self.store.approval_sources(self.case,1,None,decision="return")
        with patch.object(self.store,"approval_sources",return_value=checked):
            image.write_bytes(data+b"changed after preflight")
            with self.assertRaisesRegex(CaseError,"变更"):
                self.sign(1,"return")
        image.write_bytes(data)
        self.sign(1,"return")
        self.assertEqual(verify(self.export(1),True)[:2],(self.case,1))

    def test_scan_requires_the_confirmed_reading_and_real_image_on_peer_approval(self):
        first = self.issue(scan=True)
        facts = first["report"]["graph"]["facts"]
        self.store.review(self.case,1,"核图员","逐项核对扫描图。","confirm",[f["id"] for f in facts])
        self.worker.run(self.store.claim())
        current = self.store.report(self.case,2)
        finding, = [f for f in current["report"]["findings"] if f["rule"]=="F10"]
        end = next(f for f in current["report"]["graph"]["facts"] if f["field"]=="contract_service_end")
        self.assertEqual(end["status"],"confirmed")
        archive = self.export(2)
        def remove_action(files,report,journal):
            journal["attestations"] = [a for a in journal["attestations"] if a["fact"] != end["id"]]
        with self.assertRaisesRegex(ValueError,"核图"):
            verify(repack(archive,remove_action),True)
        def change_reading(files,report,journal):
            observation = next(f for f in report["graph"]["facts"] if f["id"]==end["id"])
            model = next(f for f in report["calls"]["pages"][0]["output"]["facts"] if f["field"]==end["field"])
            for f in (observation,model):
                f["value"] = f["value"].replace("-","/")
                f["quote"] = f["quote"].replace("-","/")
        with self.assertRaisesRegex(ValueError,"核图时所见"):
            verify(repack(archive,change_reading),True)
        def change_image(files,report,journal):
            key = "pages/d01/1.jpg"
            previous = sha(files[key])
            files[key] += b"changed"
            report.update(json.loads(encode(report).replace(previous,sha(files[key]))))
            journal.update(json.loads(encode(journal).replace(previous,sha(files[key]))))
        with self.assertRaisesRegex(ValueError,"页图|服务期"):
            verify(repack(archive,change_image),True)
        self.sign(2,"escalate")
        source = self.store.files/self.case/"d01"/"original.jpg"
        data = source.read_bytes()
        source.write_bytes(data+b"changed")
        for decision in ("approve","return"):
            with self.subTest(decision=decision), self.assertRaisesRegex(CaseError,"服务期"):
                self.peer(2,decision,finding["id"])
        source.write_bytes(data)
        with self.assertRaisesRegex(CaseError,"待人工复核"):
            self.peer(2,"approve",finding["id"])
        self.review_open(current)
        self.assertEqual(self.peer(2,"approve",finding["id"]),3)
        self.assertEqual(verify(self.export(3),True)[:2],(self.case,3))

    def test_peer_can_return_an_incomplete_period_without_closing_all_findings(self):
        bundle = self.issue(partial=True)
        f10, = [f for f in bundle["report"]["findings"] if f["rule"]=="F10"]
        self.assertEqual(f10["status"],"missing")
        self.sign(1,"escalate")
        self.assertEqual(self.peer(1,"return",f10["id"]),2)
        self.assertEqual(verify(self.export(2),True)[:2],(self.case,2))

    def test_forged_stored_line_geometry_and_stripped_ledger_block_return_and_export(self):
        bundle = self.issue()
        page = self.store.pages(self.case)[0]
        end = next(f for f in bundle["report"]["graph"]["facts"] if f["field"]=="contract_service_end")
        line = str(end["source_line"]["number"])
        layer = json.loads(encode(page["layer"]))
        layer["lines"][line] = [[0,.1,.8,.2]]
        with self.store.connect(True) as db:
            db.execute("UPDATE pages SET layer=? WHERE case_id=?",(encode(layer),self.case))
        with self.assertRaisesRegex(CaseError,"行坐标"):
            self.sign(1,"return")
        with self.assertRaisesRegex(CaseError,"行坐标"):
            self.export(1)
        report = bundle["report"]
        report["graph"].pop(period.KEY)
        report["findings"] = [f for f in report["findings"] if f["rule"]!="F10"]
        data = encode(report)
        with self.store.connect(True) as db:
            db.execute("UPDATE pages SET layer=? WHERE case_id=?",(encode(page["layer"]),self.case))
            db.execute("UPDATE reports SET content=?,hash=? WHERE case_id=? AND rev=1",(data,sha(data.encode()),self.case))
        with self.assertRaisesRegex(CaseError,"服务期"):
            self.sign(1,"return")
        with self.assertRaisesRegex(CaseError,"服务期"):
            self.export(1)
        self.assertEqual(self.store.detail(self.case)["status"],"ready")

    def test_cannot_omit_an_unclassified_scan_by_relabelling_it_and_reissuing_a_passing_finding(self):
        bundle = self.issue(unclassified=True)
        paper = bundle["report"]
        f10, = [f for f in paper["findings"] if f["rule"]=="F10"]
        self.assertEqual(f10["status"],"missing")
        self.assertTrue(any(p.get("unclassified") and p["doc"]=="d02" for p in paper["graph"][period.KEY]["pages"]))
        archive = self.export(1)
        texts = {(p["doc"],p["number"]):p["text"] for p in self.store.pages(self.case)}
        def hide_scan(files,report,journal):
            graph = report["graph"]
            graph["documents_by_kind"]["claim"] = ["d02"]
            lookup={(p["doc"],p["number"]):p["layer"] for p in self.store.pages(self.case)}
            graph[delivery_scope.KEY]=delivery_scope.sources(graph,lambda d,n:texts[d,n],lambda d,n:lookup[d,n])
            graph[period.KEY] = period.sources(graph,lambda d,n:texts[d,n])
            self.assertEqual([p["doc"] for p in graph[period.KEY]["pages"]],["d01"])
            report["findings"] = execute(graph,payment_request.PROFILE)
            fake, = [f for f in report["findings"] if f["rule"]=="F10"]
            self.assertEqual(fake["status"],"ok")
            report["result"] = conclusion(report["findings"])
            period.verify(graph,report["findings"],report["policy"]["version"],read_text=lambda d,n:texts[d,n])
        with self.assertRaisesRegex(ValueError,"费用服务期的原页|逐项验收的引文"):
            verify(repack(archive,hide_scan),True)
        hide_scan(None,paper,None)
        data = encode(paper)
        with self.store.connect(True) as db:
            db.execute("UPDATE reports SET content=?,hash=? WHERE case_id=? AND rev=1",(data,sha(data.encode()),self.case))
        with self.assertRaisesRegex(CaseError,"费用服务期的原页|逐项验收的引文"):
            self.sign(1,"return")

    def test_removing_a_native_renewal_line_from_both_page_text_and_ledger_fails_original_replay(self):
        first = self.issue(condition=True)
        saved, = [f for f in first["report"]["findings"] if f["rule"]=="F10"]
        self.assertEqual(saved["status"],"missing")
        def remove_line(files,report,journal):
            graph = report["graph"]
            path = "pages/d01/1.txt"
            lines = files[path].decode().splitlines(keepends=True)
            self.assertIn("续期",lines[-1])
            patched = "".join(lines[:-1])
            files[path] = patched.encode()
            next(n for n in graph["nodes"] if n["id"]=="d01/p1")["text_sha256"] = sha(files[path])
            layer=self.store.pages(self.case)[0]["layer"]
            graph[delivery_scope.KEY]=delivery_scope.sources(graph,lambda d,n:patched,lambda d,n:layer)
            graph[period.KEY] = period.sources(graph,lambda d,n:patched)
            report["findings"] = execute(graph,payment_request.PROFILE)
            self.assertEqual(next(f["status"] for f in report["findings"] if f["rule"]=="F10"),"ok")
            report["result"] = conclusion(report["findings"])
        with self.assertRaisesRegex(ValueError,"文字或行坐标与原件"):
            verify(repack(self.export(1),remove_line),True)

    def test_returned_workpaper_keeps_its_company_and_replays_retained_and_removed_originals(self):
        accounts = Directory(self.store)
        auth, workspace = accounts.register({"login":"reviewer-one","name":"财务甲","password":"period-test-only",
                                            "workspace":"演练甲企业"})
        stranger, _ = accounts.register({"login":"reviewer-two","name":"财务乙","password":"period-test-only",
                                         "workspace":"演练乙企业"})
        reviewer, other = accounts.user(auth), accounts.user(stranger)
        self.issue(partial=True,addendum=True,workspace=workspace,user=reviewer)
        with self.assertRaises(CaseError) as denied:
            self.sign(1,"return",actor=other["id"])
        self.assertEqual(denied.exception.status,403)
        self.sign(1,"return",actor=reviewer["id"])
        supplement = {"parent":self.case,"rev":1,"note":"已补齐费用止日。","retained":[{"parent_doc":"d01","doc":"d01"}]}
        self.case = "period-supplement"
        self.issue(supplement=supplement,workspace=workspace,user=reviewer)
        archive = self.export(1)
        with zipfile.ZipFile(archive) as z:
            self.assertIn("supplement/originals/d02.pdf",z.namelist())
            self.assertEqual(json.loads(z.read("supplement/journal.json"))["workspace"],workspace)
        self.assertEqual(verify(archive,True)[:2],(self.case,1))
        def foreign(files,report,journal):
            history = json.loads(files["supplement/journal.json"])
            files["supplement/journal.json"] = encode({**history,"workspace":"other"}).encode()
        with self.assertRaisesRegex(ValueError,"企业"):
            verify(repack(archive,foreign),True)

    def test_planned_payment_signoff_and_offline_source_replay(self):
        bundle=self.issue(dates=False,plan=True)
        (f,)=[f for f in bundle["report"]["findings"] if f["rule"]=="F11"]
        self.assertEqual((f["status"],f["planned_date"]["delta_days"]),("risk",1))
        archive=self.export(1)
        with zipfile.ZipFile(archive) as zipped:
            self.assertEqual(zipped.read("methods/payment_planned_date.py"),(SERVER/"payment_planned_date.py").read_bytes())
        def change(files,r,j):
            next(f for f in r["findings"] if f["rule"]=="F11")["planned_date"]["days"][0]["counted"]=True
        with self.assertRaisesRegex(ValueError,"计划付款日"):
            verify(repack(archive,change),True)
        def remove_ledger(files,r,j):
            del r["graph"][planned_dates.KEY]
            r["findings"]=[f for f in r["findings"] if f["rule"]!="F11"]
        with self.assertRaisesRegex(ValueError,"计划付款日"):
            verify(repack(archive,remove_ledger),True)
        def move_original(files,r,j):
            name=next(k for k in files if k.startswith("originals/"))
            files[name]+=b"changed"
        with self.assertRaises(ValueError):
            verify(repack(archive,move_original),True)
        self.review_open(bundle)
        self.sign(1,"approve")
        self.assertEqual(verify(self.export(1),True)[:2],(self.case,1))
        self.assertTrue(any(e["stage"]=="planned_date_sources" for e in self.store.detail(self.case)["events"]))

    def test_plan_only_uses_originals_on_return_and_peer_review(self):
        bundle=self.issue(dates=False,plan=True,scan=True)
        (f,)=[f for f in bundle["report"]["findings"] if f["rule"]=="F11"]
        self.assertEqual((f["status"],f["planned_date"]["due_on"]),("missing",None))
        doc,=self.store.detail(self.case)["documents"]
        path=self.store.files/self.case/doc["id"]/("original"+doc["ext"])
        raw=path.read_bytes()
        path.write_bytes(raw+b"changed")
        with self.assertRaisesRegex(CaseError,"摘要"):
            self.sign(1,"return")
        path.write_bytes(raw)
        self.sign(1,"escalate")
        path.write_bytes(raw+b"peer")
        with self.assertRaisesRegex(CaseError,"摘要"):
            self.peer(1,"return",f["id"])
        path.write_bytes(raw)
        self.peer(1,"return",f["id"])
        self.assertEqual(verify(self.export(2),True)[:2],(self.case,2))

    def test_expenses_without_dates_recheck_only_the_applicable_originals_on_return(self):
        bundle = self.issue(dates=False)
        self.assertNotIn(period.KEY,bundle["report"]["graph"])
        self.assertIn(delivery_scope.KEY,bundle["report"]["graph"])
        self.assertFalse(any(f["rule"]=="F10" for f in bundle["report"]["findings"]))
        self.sign(1,"return")
        self.assertEqual(verify(self.export(1),True)[:2],(self.case,1))
