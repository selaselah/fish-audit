import tempfile
import unittest
from pathlib import Path

from config import CaseError
from storage import Store
from workbench import inbox, project, search_evidence


class SearchProjection(unittest.TestCase):
    def test_archived_examples_remain_searchable_and_new_payments_remain_visible(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(Path(folder))
            for cid in ("archived","visible","subsequent"):
                store.create(cid,"合成演练 "+cid,[],cid,cid)
            with store.connect(True) as db:
                db.execute("INSERT INTO archived_demo_cases VALUES('archived')")
            for view in ("list","board"):
                self.assertEqual(inbox(store,"local",None,{"view":view})["counts"]["all"],2)
            self.assertEqual([r["id"] for r in inbox(store,"local",None,{"q":"archived"})["cases"]],["archived"])
            self.assertEqual(inbox(store,"unrelated",None,{"q":"archived"})["total"],0)
            self.assertEqual(store.detail("archived")["title"],"合成演练 archived")

    def test_ledger_column_order_and_combined_filters(self):
        with tempfile.TemporaryDirectory() as folder:
            store = Store(Path(folder))
            before = "2026-11-28T15:59:59.999+00:00"
            start = "2026-11-28T16:00:00.000+00:00"
            end = "2026-11-29T15:59:59.999+00:00"
            after = "2026-11-29T16:00:00.000+00:00"
            rows = []
            for i in range(18):
                cid = f"case-{i:02}"
                title = ["Invoice Z","invoice a_10%","Batch B"][i % 3]
                store.create(cid,title,[],cid,cid,submitter_name="演练组",payment_request={"payer":"合成单位"})
                state = ["queued","ready","closed","closed"][i % 4]
                verdict = ["review",None,"pass","reject"][i % 4]
                created = [before,start,end,after][i % 4]
                updated = [start,after,before,end][i % 4]
                with store.connect(True) as db:
                    owner = "owner" if i<17 else "other"
                    db.execute("UPDATE cases SET submitter=?,status=?,created=?,updated=?,rev=1 WHERE id=?",
                               (owner,state,created,updated,cid))
                    if verdict:
                        db.execute("INSERT INTO case_stats VALUES(?,?,0,0,0)",(cid,verdict))
                    if state=="closed":
                        db.execute("INSERT INTO reports VALUES(?,1,?,'fixture','{}')",(cid,updated))
                        db.execute("""INSERT INTO signoffs(case_id,rev,decision,reviewer,note,time)
                                      VALUES(?,1,?,'演练员','走查',?)""",(cid,"return" if i%4==2 else "approve",updated))
                if i<17:
                    rows.append(dict(id=cid,title=title.lower(),status=i%4,verdict=verdict,created=created,updated=updated))

            def query(**params):
                return inbox(store,"local","owner",dict(object="payment",**params))

            ranks = {"reject":1,"review":2,"pass":3}
            for key in ("title","status","verdict","created","updated"):
                for direction in ("asc","desc"):
                    with self.subTest(key=key,direction=direction):
                        ranked = rows if key!="verdict" else [r for r in rows if r["verdict"]]
                        order = sorted(ranked,key=lambda r:ranks[r[key]] if key=="verdict" else r[key],reverse=direction=="desc")
                        if key=="verdict":
                            order.extend(r for r in rows if not r["verdict"])
                        pages = [query(sort=key,dir=direction,page=n) for n in (1,2)]
                        actual = [r["id"] for page in pages for r in page["cases"]]
                        self.assertEqual(actual,[r["id"] for r in order])
                        self.assertEqual([len(p["cases"]) for p in pages],[12,5])

            day = {"from":"2026-11-29","to":"2026-11-29"}
            for field in ("created","updated"):
                matching = {r["id"] for r in rows if r[field] in (start,end)}
                self.assertEqual({r["id"] for r in query(time=field,**day)["cases"]},matching)
            filters = dict(q="演练组",title="_10%",status="pending_review",verdict="pending",time="created",**day)
            selected = query(**filters)
            self.assertEqual([r["id"] for r in selected["cases"]],["case-01","case-13"])
            board=query(view="board",**filters)
            self.assertEqual(board["total"],selected["total"])
            self.assertEqual(board["lanes"]["pending"]["cases"],selected["cases"])
            self.assertEqual(sum(lane["total"] for lane in board["lanes"].values()),2)
            self.assertEqual(query(title="演练组")["total"],0)
            self.assertEqual(inbox(store,"unrelated",None,filters)["total"],0)
            for invalid in ({"sort":"unknown"},{"dir":"unknown"},{"time":"signed"},{"from":"2026-02-30"},
                            {"to":"20261129"},{"from":"2026-11-30","to":"2026-11-29"}):
                with self.subTest(invalid=invalid), self.assertRaises(CaseError) as error:
                    query(**invalid)
                self.assertEqual(error.exception.status,400)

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
