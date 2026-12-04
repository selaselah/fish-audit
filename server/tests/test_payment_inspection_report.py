from copy import deepcopy
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from conclusions import conclusion
from main import create_app
from payment_inspection_report import issue
from storage import Store, encode
from test_payment_expenses import paper


def digest(data):
    return hashlib.sha256(data).hexdigest()


class InspectionReportTests(unittest.TestCase):
    def test_copied_period_clause_link_preserves_its_revision_finding_payee_and_line(self):
        path="/workpaper/"+self.cid
        params={"rev":"2","payrow":"1","period_finding":"F10-13","walktab":"report",
                "walkdoc":"d02","walkpage":"1","walkline":"15"}
        response=self.client.get(path,query_string=params)
        self.assertEqual(response.status_code,302)
        fragment=urlsplit(response.headers["Location"]).fragment
        self.assertEqual(parse_qs(fragment.split("?",1)[1]),{k:[v] for k,v in params.items()})
        for key,value in (("period_finding","F06-13"),("walkline","0"),("payrow","101"),("walkdoc","d02/p1"),("walktab","activity")):
            with self.subTest(key=key):
                self.assertEqual(self.client.get(path,query_string={**params,key:value}).status_code,400)

    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env=patch.dict(os.environ,{"AUDIT_ACCESS_MODE":"local","AUDIT_PUBLIC_ORIGIN":"","OPENAI_API_KEY":"offline-regression"})
        env.start()
        self.addCleanup(env.stop)
        self.store=Store(Path(tmp.name)/"data")
        self.client=create_app(self.store,Mock()).test_client()
        request,first,_=paper()
        form={"title":"安装复验","submitter_name":"合成员工","submitter_department":"实施组","payment_request":json.dumps(request),
              "files":(BytesIO(b"%PDF-1.4 synthetic original"),"合成发票.pdf")}
        created=self.client.post("/api/payment-requests",data=form)
        self.assertEqual(created.status_code,202,created.json)
        self.cid=created.json["id"]
        first.update(case_id=self.cid,policy={"version":"first"},result=conclusion(first["findings"]))
        self.warning=next(f for f in first["findings"] if f["rule"]=="F09" and f["status"]=="issue")
        self.warning["detail"]+=" 原件标注 [附件](说明) <待核> **核对**。"
        second=deepcopy(first);second["policy"]["version"]="second"
        second["findings"][-1]["detail"]+=" 第二版的补充说明。"
        self.bundles=[]
        for rev,report in enumerate([first,second],1):
            raw=encode(report);hashed=digest(raw.encode())
            moment=f"2026-12-0{rev}T04:35:22+00:00"
            with self.store.connect(write=True) as db:
                db.execute("INSERT INTO reports(case_id,rev,created,hash,content) VALUES(?,?,?,?,?)",(self.cid,rev,moment,hashed,raw))
            self.bundles.append({"report":report,"created":moment,"rev":rev,"sha256":hashed})
        self.url="/api/cases/"+self.cid+"/reports/1/inspection-report"

    def test_report_cites_only_its_expense_and_archived_revision(self):
        first,second=self.bundles
        model=issue(first,"http://localhost/workpaper/"+self.cid)
        self.assertEqual((model["total"],model["verdict"],model["human"]),("5,200.00","建议不通过","需人工校验"))
        self.assertEqual([f["verdict"] for f in model["groups"][0]["fees"]],["待核验","发现问题"])
        selected=next(f for f in model["checks"] if f["id"]==self.warning["id"])
        self.assertEqual(len(selected["refs"]),2)
        self.assertEqual({r["quote"] for r in selected["refs"]},{"安装费 | 1 项 | 900.00","项目名称 | 数量 | 含税金额（人民币元）"})
        for link in selected["refs"]:
            args=parse_qs(urlsplit(link["url"]).query)
            self.assertEqual((args["rev"],args["payrow"],args["expense"],args["expense_rule"]),(["1"],["1"],["payment/expense/1/2"],[self.warning["id"]]))
        for fmt in ["html","md"]:
            q={"basis":first["sha256"],"format":fmt}
            r=self.client.get(self.url,query_string=q)
            self.assertEqual(r.status_code,200,r.json)
            self.assertEqual((r.headers["X-Workpaper-SHA256"],r.headers["X-Content-SHA256"]),(first["sha256"],digest(r.data)))
            body=r.get_data(as_text=True)
            for saved in ("超出票面 300.00 元","2026-12-01 12:35:22 北京时间",first["sha256"]):
                self.assertIn(saved,body)
            self.assertIn("&lt;待核&gt;",body)
            self.assertNotIn("第二版的补充说明",body)
            if fmt=="md":
                self.assertIn(r"\[附件\]\(说明\)",body)
                self.assertIn("attachment",r.headers["Content-Disposition"])
            self.assertEqual(self.client.get(self.url,query_string={**q,"basis":second["sha256"]}).status_code,409)
            self.assertEqual(self.client.get(self.url,query_string=q).data,r.data)

    def test_old_payment_without_expenses_and_missing_or_damaged_basis(self):
        bundle=deepcopy(self.bundles[0])
        _,bundle["report"],_=paper(legacy=True)
        bundle["report"]["result"]=conclusion(bundle["report"]["findings"])
        m=issue(bundle,"http://localhost/workpaper/"+self.cid)
        self.assertEqual(m["groups"][0]["fees"],[])
        self.assertIsNone(m["version"])
        h=self.bundles[0]["sha256"]
        for query in ("?format=md","?basis="+h+"&format=csv","?basis="+h+"&basis="+h):
            self.assertEqual(self.client.get(self.url+query).status_code,400)
        with self.store.connect(write=True) as db:
            db.execute("UPDATE reports SET content=content||' ' WHERE case_id=? AND rev=1",(self.cid,))
        self.assertEqual(self.client.get(self.url+"?basis="+h).status_code,409)

    def test_walkthrough_rejects_crossed_scopes_and_stale_report_chapters(self):
        base={"screen":"case","case_id":self.cid,"rev":1}
        def record(fields):
            note={"id":"b"*32,"text":"合成走查意见","context":{**base,**fields}}
            return self.client.post("/api/walkthrough",json=note)
        self.assertEqual(record({"quality_report":self.bundles[1]["sha256"],"report_section":"report-rules"}).status_code,409)
        self.assertEqual(record({"quality_tab":"rules","payrow":"1","quality_fee":"payment/expense/2/1"}).status_code,400)
        self.assertEqual(record({"quality_tab":"rules","payrow":"1","quality_fee":"payment/expense/1/99"}).status_code,404)
        self.assertEqual(record({"quality_tab":"rules","quality_report":self.bundles[0]["sha256"]}).status_code,400)
        saved=record({"quality_report":self.bundles[0]["sha256"],"report_section":"report-rules"})
        self.assertEqual(saved.status_code,201,saved.json)
