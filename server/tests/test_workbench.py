import tempfile
import unittest
from pathlib import Path

from storage import Store
from workbench import inbox, project, search_evidence


class SearchProjection(unittest.TestCase):
    def test_workflow_queues_partition_cases_by_current_human_decision(self):
        cases = [
            ("queued","queued",None,None,"processing"), ("running","running",None,None,"processing"),
            ("interrupted","failed",None,"pass","processing"), ("unsigned","ready",None,"reject","pending_review"),
            ("suggest_pass","ready",None,"pass","pending_review"),
            ("referred","in_review","escalate","review","pending_review"),
            ("old_archive","closed",None,"pass","pending_review"),
            ("peer_return","closed","return","pass","returned"), ("override","closed","approve","reject","approved"),
        ]
        with tempfile.TemporaryDirectory() as folder:
            store=Store(Path(folder))
            for cid, status, decision, verdict, _ in cases:
                store.create(cid,"采购 "+cid,[],cid,"digest-"+cid)
                with store.connect(True) as db:
                    db.execute("UPDATE cases SET rev=2,status=?,submitter='owner' WHERE id=?", (status,cid))
                    for rev, signed in ((1,"approve"),(2,decision)):
                        if signed:
                            db.execute("INSERT INTO reports VALUES(?,?,'now','fixture','{}')", (cid,rev))
                            db.execute("""INSERT INTO signoffs(case_id,rev,decision,reviewer,note,time)
                                          VALUES(?,?,?,'演练员','演练','now')""", (cid,rev,signed))
                    if verdict:
                        db.execute("INSERT INTO case_stats VALUES(?,?,0,0,0)",(cid,verdict))
            store.create("other","其他提交者",[],"other-key","other-digest")
            params={"q":"采购"}
            all_rows=inbox(store,"local","owner",params)
            counts=all_rows["counts"]
            expected={row[0]:row[-1] for row in cases}
            self.assertEqual({c["id"]:c["workflow_status"] for c in all_rows["cases"]},expected)
            self.assertEqual(counts["all"],sum(counts[key] for key in set(expected.values())))
            for queue in set(expected.values()):
                subset={cid for cid,group in expected.items() if group==queue}
                rows=inbox(store,"local","owner",{"status":queue})
                board=inbox(store,"local","owner",dict(params,status=queue,view="board"))
                self.assertEqual({c["id"] for c in rows["cases"]},subset)
                self.assertEqual((counts[queue],rows["total"],sum(lane["total"] for lane in board["lanes"].values())),
                                 (len(subset),)*3)
            self.assertEqual(inbox(store,"local","owner",dict(params,verdict="pass",status="returned"))["total"],1)

    def test_verdict_board_and_drilldown_use_all_matching_tasks_at_one_scope(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(Path(folder))
            for i in range(19):
                store.create(str(i),f"采购 {i}",[],f"key-{i}",f"digest-{i}")
            with store.connect(True) as db:
                for i in range(19):
                    cid=str(i)
                    db.execute("UPDATE cases SET status='ready',submitter=? WHERE id=?",('other' if i==18 else 'owner',cid))
                    if i<17:
                        db.execute("INSERT INTO case_stats VALUES(?,?,0,0,0)",(cid,'reject' if i<15 else 'review'))
            params={"q":"采购","status":"ready"}
            board=inbox(store,"local","owner",dict(params,view="board"))
            self.assertEqual({k:v["total"] for k,v in board["lanes"].items()},{"reject":15,"review":2,"pending":1,"pass":0})
            self.assertEqual(len(board["lanes"]["reject"]["cases"]),3)
            pages=[inbox(store,"local","owner",dict(params,verdict="reject",page=i)) for i in (1,2)]
            self.assertEqual(board["lanes"]["reject"]["cases"],pages[0]["cases"][:3])
            self.assertEqual(len({c["id"] for p in pages for c in p["cases"]}),15)
            self.assertEqual(inbox(store,"another",None,dict(params,view="board"))["total"],0)

    def test_literal_queries_paging_and_replaced_revisions(self):
        with tempfile.TemporaryDirectory() as folder:
            store = Store(Path(folder))
            for i in range(15):
                store.create(str(i), f"采购 {i}", [], f"key-{i}", f"digest-{i}")
            result = {"verdict":"pass","counts":{"risk":0,"issue":0,"missing":0}}
            fact = {"id":"d01/p1/f1","doc":"d01","page":1,"name":"合同.pdf","field":"subject","label":"采购标的",
                    "value":"一号档案柜","quote":"采购标的：一号档案柜","status":"anchored"}
            def save(rev, fact):
                with store.connect(True) as db:
                    db.execute("UPDATE cases SET rev=? WHERE id='1'", (rev,))
                    project(db,"1",rev,{"result":result,"graph":{"facts":[fact]}})
            save(1,fact)
            for indexed in (store.fts_enabled, False):
                store.fts_enabled = indexed
                for query in ("柜","档案","档案柜","档案 标的","一号档案柜"):
                    self.assertEqual(search_evidence(store,"local",{"q":query})["total"],1)
                self.assertEqual(search_evidence(store,"local",{"q":'%"'})["total"],0)
            page = inbox(store,"local",None,{"page":"2"})
            self.assertEqual((page["pages"],page["total"],len(page["cases"])),(2,15,3))
            self.assertEqual(inbox(store,"local",None,{"q":"采购 14"})["total"],1)
            save(2,dict(fact,value="档案盒",quote="采购标的：档案盒",status="visual"))
            self.assertEqual(search_evidence(store,"local",{"q":"档案柜","status":"all"})["total"],0)
            self.assertEqual(search_evidence(store,"local",{"q":"档案盒"})["total"],0)
            self.assertEqual(search_evidence(store,"local",{"q":"档案盒","status":"pending"})["hits"][0]["rev"],2)
