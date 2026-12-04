from copy import deepcopy
import hashlib
import unittest

from controls import execute
from graph import build_graph
import payment_planned_date as plans
import payment_request
import payment_rows
from payment_review_sources import Originals
from test_payment_service_period import attachment, BUYER, SELLERS


VOUCHER = "凭证确认后3个工作日内（按国务院调休安排）"


def receipt(number,company,ref,when="2026-09-30",state="已确认",extra=()):
    fields = [("voucher_confirmed_on","凭证确认日期",when),("voucher_confirmation_status","凭证确认状态",state)]
    doc,p = attachment(number,company,ref,fields,extra=extra)
    title = "凭证确认单"
    fact = p["extraction"]["output"]["facts"][0]
    fact.update(field=plans.TITLE,value=title,quote=title)
    p["text"] = p["text"].replace("设备采购合同",title)
    doc["sha256"] = p["sha256"] = hashlib.sha256(p["text"].encode()).hexdigest()
    return doc,p


def issued(files,*,planned="2026-10-10",rows=None,version=plans.SINCE):
    rows = rows or [{"name":SELLERS[0],"reference":"YL-401","amount":"10","expenses":[{"description":"安装费","amount":"10"}]}]
    request = payment_request.normalize({"payer":BUYER,"currency":"CNY","total":str(10*len(rows)),"recipients":rows,
                                         "application":{"planned_on":planned}})
    docs,pages = map(list,zip(*files))
    graph=build_graph(docs,pages,{},[])
    texts={(p["doc"],p["number"]):p["text"] for p in pages}
    payment_request.attach(graph,request,lambda d,n:texts[d,n],version=version)
    findings=execute(graph,payment_request.PROFILE)
    return graph,findings,texts


class PlannedDates(unittest.TestCase):
    def test_same_plan_different_contracts_and_originals(self):
        second={"name":SELLERS[1],"reference":"YL-402","amount":"10"}
        first={"name":SELLERS[0],"reference":"YL-401","amount":"10"}
        files=[attachment(1,SELLERS[0],"YL-401",[("payment_deadline","付款期限",VOUCHER)]),
               attachment(2,SELLERS[1],"YL-402",[("payment_deadline","最迟付款日","2026-10-09")]),
               receipt(3,SELLERS[0],"YL-401")]
        g,all_checks,texts=issued(files,rows=[first,second])
        checks=[f for f in all_checks if f["rule"]=="F11"]
        self.assertEqual([f["status"] for f in checks],["ok","risk"],checks)
        voucher,fixed=(f["planned_date"] for f in checks)
        self.assertEqual([voucher["base"]["date"],voucher["due_on"],voucher["delta_days"]],["2026-09-30","2026-10-10",0])
        self.assertEqual(len(voucher["days"]),10)
        self.assertEqual(voucher["days"][-1],{"date":"2026-10-10","kind":"调休上班","counted":True,"total":3})
        self.assertEqual((fixed["base"],fixed["due_on"],fixed["delta_days"]),(None,"2026-10-09",1))
        report={"graph":g,"findings":all_checks}
        rows=payment_rows.locations(report)
        for f,row,wanted in zip(checks,rows,({"d01","d03"},{"d02"})):
            self.assertIn(f["id"],row["checks"])
            choices=Originals(report,rows).choices(f).values()
            self.assertEqual({s["doc"] for s in choices},wanted)
            self.assertTrue(all(s["payrow"]==row["key"] for s in choices))
        payment_request.verify(g,g["payment_request"],plans.SINCE,findings=all_checks,read_text=lambda d,n:texts[d,n])

    def test_missing_different_or_withdrawn_confirmation_no_price_or_invoice_substitution(self):
        contract=attachment(1,SELLERS[0],"YL-401",[("payment_deadline","付款期限",VOUCHER)])
        for extra in ([],[receipt(2,SELLERS[1],"YL-403")],[receipt(2,SELLERS[0],"YL-401",state="待确认")],
                      [receipt(2,SELLERS[0],"YL-401"),receipt(3,SELLERS[0],"YL-401")],
                      [receipt(2,SELLERS[0],"YL-401",extra=("次日撤销凭证确认",))]):
            with self.subTest(count=len(extra)):
                g,findings,_=issued([contract,*extra])
                f=next(f for f in findings if f["rule"]=="F11")
                self.assertEqual((f["status"],f["planned_date"]["due_on"],f["planned_date"]["delta_days"]),("missing",None,None),f)
                if extra and extra[0][1]["extraction"]["output"]["facts"][3]["value"]==SELLERS[1]:
                    self.assertNotIn("d02",f["scope"])

    def test_signed_date_and_inclusive_deadline(self):
        data=[("payment_deadline","付款期限","合同签订后2个自然日内（届满日不顺延）"),("signed_on","签订日期","2028年02月28日")]
        for planned,status,diff in [("2028-02-27","risk",-3),("2028-02-29","ok",-1),("2028-03-01","ok",0),("2028-03-02","risk",1)]:
            with self.subTest(planned=planned):
                _,fs,_=issued([attachment(1,SELLERS[0],"YL-401",data)],planned=planned)
                f=next(f for f in fs if f["rule"]=="F11")
                self.assertEqual((f["status"],f["planned_date"]["due_on"],f["planned_date"]["delta_days"]),(status,"2028-03-01",diff),f)

    def test_calendar_limits_stage_conflicts_and_amendments(self):
        for term,start,extra,supplement,passes in [
            ("凭证确认后15个工作日内","2026-09-30",(),None,False),
            (VOUCHER,"2026-12-31",(),None,False),
            (VOUCHER,"2026-09-30",("第二期：验收后支付50%",),None,False),
            (VOUCHER,"2026-09-30",("付款截止日：2026-09-30",),None,False),
            (VOUCHER,"2026-09-30",(),("YL-401",SELLERS[0]),False),
            (VOUCHER,"2026-09-30",(),("YL-402",SELLERS[1]),True),
            (VOUCHER,"2026-09-30",(),("YL-403",SELLERS[0]),True),
        ]:
            files=[attachment(1,SELLERS[0],"YL-401",[("payment_deadline","付款期限",term)],extra=extra),receipt(2,SELLERS[0],"YL-401",start)]
            if supplement:
                ref,who=supplement
                files.append(attachment(3,who,ref,[("payment_deadline","最迟付款日","2026-12-18")],addendum=True))
            with self.subTest(term=term,start=start,extra=extra,supplement=supplement):
                g,fs,_=issued(files)
                f=next(f for f in fs if f["rule"]=="F11")
                self.assertEqual(f["status"],"ok" if passes else "missing",f)
                if not passes:
                    self.assertIsNone(f["planned_date"]["due_on"])
                if extra:
                    self.assertTrue(any(h.get("lines") for h in f["planned_date"]["holds"]))

    def test_written_calendar_interval_and_same_day_event(self):
        data=[("payment_deadline","付款期限","合同签订后2个自然日内"),("signed_on","签订日期","2028-02-28")]
        for plan,status,delta in [("2028-02-28","missing",-2),("2028-02-29","ok",-1),("2028-03-02","missing",1)]:
            with self.subTest(plan=plan):
                _,fs,_=issued([attachment(1,SELLERS[0],"YL-401",data)],planned=plan)
                f=next(f for f in fs if f["rule"]=="F11")
                p=f["planned_date"]
                self.assertEqual((f["status"],p["nominal_on"],p["nominal_delta_days"],p["due_on"]),(status,"2028-03-01",delta,None))
                if delta>0:
                    self.assertIn("顺延",f["detail"])
                if plan=="2028-02-28":
                    self.assertIn("先后",f["detail"])

    def test_scope_changes_and_complete_acceptance_precede_the_clock(self):
        from test_performance import material, CONTRACT, RECEIPT
        req=payment_request.normalize(dict(payer="演练甲",currency="CNY",total="30",recipients=[
            dict(name="演练乙",reference="YL-121",amount="30")],application=dict(planned_on="2026-09-23")))
        for event,change,status,due in [("验收合格",None,"ok","2026-09-23"),("验收合格","不合格","missing",None),
                                       ("合同生效",None,"risk","2026-09-04")]:
            with self.subTest(event=event,change=change):
                terms=[f for f in CONTRACT if f[0] not in ("payment_stage","payment_term")]
                terms.append(("payment_deadline","付款期限",event+"后3个自然日内付款（届满日不顺延）"))
                g=material([terms,RECEIPT],lambda i,k,l,v: change if change and k=="acceptance_result" else v)
                g["profile"]=payment_request.PROFILE
                texts={d["id"]:"\n".join(f["quote"] for f in g["facts"] if f["doc"]==d["id"]) for d in g["documents"]}
                payment_request.attach(g,req,lambda d,n:texts[d])
                fs=execute(g,g["profile"])
                f=next(f for f in fs if f["rule"]=="F11")
                self.assertEqual((f["status"],f["planned_date"]["due_on"]),(status,due),f)
                if due:
                    upstream="H02" if event=="验收合格" else "H01"
                    supports=next(f for f in fs if f["rule"]==upstream)["evidence"]
                    self.assertTrue(set(supports)<=set(f["evidence"]))
                plans.verify(g,fs,plans.SINCE)

    def test_parent_number_and_own_number_on_an_addendum_are_distinct(self):
        c=attachment(1,SELLERS[0],"YL-401",[("payment_deadline","付款截止日","2026-10-11")])
        addon=attachment(2,SELLERS[0],"YL-401",[("contract_id","合同编号","BD-44"),
                    ("payment_deadline","付款截止日","2026-10-18")],addendum=True)
        _,checks,_=issued([c,addon])
        f=next(f for f in checks if f["rule"]=="F11")
        self.assertEqual((f["status"],f["scope"]),("missing",["d01","d02"]))

    def test_current_removed_or_forged_ledger_and_legacy_plan(self):
        files=[attachment(1,SELLERS[0],"YL-401",[("payment_deadline","付款截止日","2026-10-10")])]
        graph,findings,texts=issued(files)
        g=deepcopy(graph)
        del g[plans.KEY]
        with self.assertRaises(ValueError):
            payment_request.verify(g,g["payment_request"],plans.SINCE,findings=[])
        f=next(f for f in findings if f["rule"]=="F11")
        f["planned_date"]["delta_days"]=42
        with self.assertRaises(ValueError):
            payment_request.verify(graph,graph["payment_request"],plans.SINCE,findings=findings)
        with self.assertRaises(ValueError):
            plans.verify(graph,None,plans.SINCE,lambda d,n:texts[d,n].replace("10-10","10-11"))
        previous,old,_=issued(files,version="2026.12.04.01")
        self.assertNotIn(plans.KEY,previous)
        self.assertFalse(any(f["rule"]=="F11" for f in old))
        payment_request.verify(previous,previous["payment_request"],"2026.12.04.01",findings=old)
