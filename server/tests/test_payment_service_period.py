from copy import deepcopy
import hashlib
import unittest

from config import CaseError
from controls import conclusion, execute
from graph import build_graph
import payment_expenses
import payment_inspection_report
import payment_request
from payment_review_sources import Originals
import payment_rows
import payment_service_period as period


BUYER="青木演练采购中心"
SELLERS=("云桥演练服务中心","南桥演练服务中心")
RANGE=("contract_service_range","服务周期","2026.11.01 — 2027.10.31")


def attachment(number,party,ref,records,*,extra=(),addendum=False,mixed=False):
    doc=f"d{number:02d}"
    header=("contract_addendum","","采购合同补充协议") if addendum else ("contract","","设备采购合同")
    ident=("base_contract_ref","原合同编号",ref) if addendum else ("contract_id","合同编号",ref)
    fields=[header,ident,("buyer","采购方",BUYER),("seller","供应方",party),*records]
    facts=[{"field":f,"value":value,"quote":(label+"：" if label else "")+value,"region":"top"} for f,label,value in fields]
    lines=[f["quote"] for f in facts]+list(extra)
    text="\n".join(lines)
    digest=hashlib.sha256(text.encode()).hexdigest()
    file={"id":doc,"name":party+header[2]+".pdf","sha256":digest}
    page={"doc":doc,"number":1,"sha256":digest,"text":text,
          "layer":{"type":"text","clause_text_only":not mixed,"lines":{str(i):[[.1,.1,.8,.2]] for i in range(1,len(lines)+1)}},
          "extraction":{"output":{"facts":facts,"quality":"readable"}}}
    return file,page


def fees():
    return [{"name":SELLERS[0],"reference":"YL-401","amount":"100","expenses":[
                {"description":"设备服务","amount":"60","service_start":"2026-11-01","service_end":"2027-10-31"},
                {"description":"安装费","amount":"40","service_start":"2027-10-30","service_end":"2027-11-01"}]},
            {"name":SELLERS[1],"reference":"YL-402","amount":"25","expenses":[
                {"description":"安装费","amount":"25","service_start":"2027-02-01"}]}]


def paper(records=(RANGE,),*,rows=None,extra=(),supplement=None,mixed=False,supplement_mixed=False,duplicate=False,unclassified=None):
    files=[attachment(1,SELLERS[0],"YL-401",records,extra=extra,mixed=mixed),
           attachment(2,SELLERS[1],"YL-402",[("contract_validity_range","合同有效期","2027-02-01 至 2027-02-28")])]
    if supplement:
        files.append(attachment(3,*supplement,addendum=True,mixed=supplement_mixed))
    if duplicate:
        files.append(attachment(4,SELLERS[0],"YL-401",[("contract_validity_range","合同有效期","2028-01-01 至 2028-02-01")]))
    if unclassified:
        files.append(unclassified)
    docs,pages=map(list,zip(*files))
    request=payment_request.normalize({"payer":BUYER,"currency":"CNY","total":"125","recipients":rows or fees()})
    graph=build_graph(docs,pages,{},[])
    originals={(p["doc"],p["number"]):p["text"] for p in pages}
    payment_request.attach(graph,request,lambda d,n:originals[d,n],version=period.SINCE)
    results=execute(graph,payment_request.PROFILE)
    return request,graph,results,originals


class ServicePeriodTests(unittest.TestCase):
    def test_two_contracts_same_fee_and_inclusive_cross_month_boundaries(self):
        request,graph,results,texts=paper()
        findings=[f for f in results if f["rule"]=="F10"]
        self.assertEqual([f["status"] for f in findings],["ok","risk","missing"])
        first,last=findings[0]["service_period"],findings[2]["service_period"]
        self.assertEqual([first["contract"],first["start"],first["end"],last["contract"],last["end"]],
                         ["d01","2026-11-01","2027-10-31","d02",None])
        self.assertEqual(first["ranges"],[{"kind":"service","start":first["start"],"end":first["end"],"refs":["d01/p1/f5"]}])
        self.assertEqual(last["ranges"][0]["kind"],"validity")
        self.assertEqual(findings[1]["service_period"]["ranges"][0]["days_after"],1)
        self.assertNotIn("days_before",findings[1]["service_period"]["ranges"][0])
        report={"graph":graph,"findings":results}
        rows=payment_rows.locations(report)
        groups=payment_expenses.hierarchy(report,rows)["groups"]
        self.assertEqual([f["id"] for f in findings],[line["checks"][-1] for g in groups for line in g["lines"]])
        choices=Originals(report,rows).choices(findings[1]).values()
        self.assertTrue(any(s.get("line")==5 and s.get("quote")=="服务周期："+RANGE[2] for s in choices))
        self.assertEqual({s["doc"] for s in choices},{"d01"})
        payment_request.verify(graph,request,period.SINCE,findings=results,read_text=lambda d,n:texts[d,n])

    def test_missing_or_ambiguous_endpoints_and_source_text_hold_for_review(self):
        effective=("effect_on","实际生效日期","2026-11-01")
        until=("valid_until","合同有效截止日","2027-10-31")
        self.assertEqual([f["status"] for f in paper((effective,until))[2] if f["rule"]=="F10"],["ok","risk","missing"])
        for records,extra,mixed in [
                ((effective,),(),False),
                ((RANGE,("contract_service_range","服务周期","2026-11-01 至 2026-12-31")),(),False),
                ((RANGE,),("服务周期：2026.06.01 至 2026.11.30",),False),
                ((("contract_service_range","服务期限","自初验日计算十二个月"),),(),False),
                ((RANGE,),("期满如无异议则自动续期。",),False),
                ((RANGE,),(),True)]:
            with self.subTest(records=records,extra=extra,mixed=mixed):
                _,_,results,_=paper(records,extra=extra,mixed=mixed)
                first=next(f for f in results if f["rule"]=="F10")
                self.assertEqual(first["status"],"missing")
                self.assertTrue(first["service_period"]["holds"])

    def test_extension_only_references_its_own_contract(self):
        for party,ref,expected in [(SELLERS[0],"YL-401","missing"),(SELLERS[0],"YL-009","ok"),(SELLERS[1],"YL-402","ok")]:
            with self.subTest(party=party,ref=ref):
                _,_,results,_=paper(supplement=(party,ref,[("contract_service_range","服务期限","2027-11-01 至 2027-12-31")]))
                finding=next(f for f in results if f["rule"]=="F10")
                self.assertEqual(finding["status"],expected)
                self.assertEqual("d03" in finding["scope"],expected=="missing")
                self.assertEqual(any(r.startswith("d03/") for r in finding["evidence"]),expected=="missing")

    def test_split_dates_and_competing_periods(self):
        service=(("contract_service_start","服务开始日期","2026-11-01"),("contract_service_end","服务结束日期","2027-10-31"))
        fs=[f for f in paper(service)[2] if f["rule"]=="F10"]
        self.assertEqual([f["status"] for f in fs],["ok","risk","missing"])
        self.assertEqual(fs[0]["service_period"]["ranges"],[{"kind":"service","start":"2026-11-01","end":"2027-10-31",
                                                             "refs":["d01/p1/f5","d01/p1/f6"]}])
        validity=("contract_validity_range","合同有效期","2026-11-02 至 2027-10-31")
        confirm=("contract_valid_from","合同有效起始日","2026-11-02")
        f=next(f for f in paper((RANGE,validity,confirm))[2] if f["rule"]=="F10")
        self.assertEqual(f["status"],"risk")
        self.assertEqual([(r["kind"],r["refs"]) for r in f["service_period"]["ranges"]],
                         [("service",["d01/p1/f5"]),("validity",["d01/p1/f6","d01/p1/f7"])])
        self.assertEqual(f["service_period"]["ranges"][1]["days_before"],1)
        # 2028 has a February 29. Differences count calendar days in the source ranges.
        rows=fees()
        rows[0]["expenses"][0].update(service_start="2028-02-28",service_end="2028-03-02")
        f=next(f for f in paper((("contract_service_range","服务周期","2028-03-01 至 2028-03-01"),),rows=rows)[2] if f["rule"]=="F10")
        self.assertEqual((f["service_period"]["ranges"][0]["days_before"],f["service_period"]["ranges"][0]["days_after"]),(2,1))
        for records in [(RANGE,validity,(*confirm[:2],"2026-10-15")),
                        (("signed_on","签订日期","2026-11-01"),),
                        (service[0],)]:
            with self.subTest(records=records):
                f=next(f for f in paper(records)[2] if f["rule"]=="F10")
                self.assertEqual(f["status"],"missing")

    def test_unread_addendum_and_native_clause_remain_auditable(self):
        agreement=(SELLERS[0],"YL-009",[("contract_service_range","服务期限","2027-11-01 至 2027-12-31")])
        fs=[f for f in paper(supplement=agreement,supplement_mixed=True)[2] if f["rule"]=="F10"]
        self.assertEqual(fs[1]["status"],"missing")
        self.assertIn("超出其中所列期间",fs[1]["detail"])
        self.assertIn("d03",fs[0]["scope"])
        for clause in ("如双方无异议，合同自动续期一年。","服务止日以最终交付时为准。"):
            _,g,results,texts=paper(extra=(clause,))
            f=next(f for f in results if f["rule"]=="F10")
            self.assertEqual(f["status"],"missing")
            hold=next(h for h in f["service_period"]["holds"] if h.get("lines"))
            self.assertEqual(hold["lines"],[{"doc":"d01","page":1,"line":6,"quote":clause}])
            self.assertIn("d01/p1",hold["refs"])
            hold["lines"][0]["line"]=5
            with self.assertRaises(ValueError):
                period.verify(g,results,period.SINCE,read_text=lambda d,n:texts[d,n])

    def test_duplicate_contract_shows_both_identity_sources_and_does_not_pick_dates(self):
        f=next(f for f in paper(duplicate=True)[2] if f["rule"]=="F10")
        self.assertEqual(f["status"],"missing")
        self.assertIsNone(f["service_period"]["contract"])
        self.assertFalse(f["service_period"]["ranges"])
        self.assertEqual(set(f["scope"]),{"d01","d04"})
        self.assertTrue({"d01/p1/f2","d04/p1/f2"}.issubset(f["evidence"]))
        self.assertFalse({"d01/p1/f5","d04/p1/f5"}.intersection(f["evidence"]))

    def test_unclassified_attachment_can_hold_a_fee_and_never_supply_its_dates(self):
        for mode in ("renewal","unreadable","unrelated","other_payee"):
            with self.subTest(mode=mode):
                file,page=attachment(5,SELLERS[1] if mode=="other_payee" else SELLERS[0],"YL-X",[])
                page["text"]={"renewal":"期间变更说明\n合同有效期：2028-01-01 至 2028-10-31",
                              "unreadable":"","unrelated":"物品清单\n设备一台","other_payee":"供应方："+SELLERS[1]+"\n服务期限：另行约定"}[mode]
                file["sha256"]=page["sha256"]=hashlib.sha256(page["text"].encode()).hexdigest()
                facts=[page["extraction"]["output"]["facts"][3]] if mode=="other_payee" else []
                page["extraction"]["output"]={"quality":"unreadable" if mode=="unreadable" else "readable","facts":facts}
                if mode=="unreadable":
                    page["layer"]={"type":"image","lines":{}}
                _,g,fs,_=paper(unclassified=(file,page))
                finding=next(f for f in fs if f["rule"]=="F10")
                pending=mode in ("renewal","unreadable")
                self.assertEqual(finding["status"],"missing" if pending else "ok")
                self.assertEqual("d05/p1" in finding["evidence"],pending)
                self.assertEqual(finding["service_period"]["ranges"][0]["refs"],["d01/p1/f5"])
                if pending:
                    self.assertTrue(any(p.get("unclassified") and p["doc"]=="d05" for p in g[period.KEY]["pages"]))
                if mode=="renewal":
                    candidate=finding["service_period"]["holds"][0]["lines"][0]
                    self.assertEqual((candidate["doc"],candidate["line"],candidate["quote"]),("d05",2,page["text"].splitlines()[1]))

    def test_printed_report_links_verbatim_condition_to_signed_revision_and_physical_line(self):
        clause="续期须经双方书面确认。"
        _,graph,results,_=paper(extra=(clause,))
        bundle={"rev":3,"sha256":"0"*64,"created":"2026-12-04T00:00:00+00:00",
                "report":{"graph":graph,"findings":results,"result":conclusion(results)}}
        view=payment_inspection_report.issue(bundle,"/workpaper/example")
        check=next(c for c in view["checks"] if c["id"].startswith("F10"))
        ref=next(r for r in check["refs"] if r["quote"]==clause)
        self.assertIn("1 页 6 行",ref["name"])
        for key in ("rev=3","payrow=1","walkdoc=d01","walkline=6"):
            self.assertIn(key,ref["url"])
        self.assertIn("> "+clause,payment_inspection_report.markdown(view))
        finding=next(f for f in results if f["rule"]=="F10")
        finding["service_period"]["holds"][0]["lines"][0]["quote"]="续期已通过。"
        with self.assertRaises(CaseError):
            payment_inspection_report.issue(bundle,"/workpaper/example")

    def test_incorrect_contract_no_borrowing_and_incompatible_archive(self):
        rows=fees();rows[0]["reference"]="YL-402"
        _,_,fs,_=paper(rows=rows)
        bad=next(f for f in fs if f["rule"]=="F10")
        self.assertIsNone(bad["service_period"]["contract"]);self.assertEqual(bad["status"],"missing")
        request,g,results,texts=paper()
        altered=deepcopy(results)
        next(f for f in altered if f["rule"]=="F10")["service_period"]["ranges"][0]["refs"]=["d02/p1/f5"]
        with self.assertRaises(ValueError):
            payment_request.verify(g,request,period.SINCE,findings=altered)
        texts["d01",1]+="\n服务周期：另行约定"
        with self.assertRaisesRegex(ValueError,"原页"):
            payment_request.verify(g,request,period.SINCE,findings=results,read_text=lambda d,n:texts[d,n])

    def test_request_rejects_invalid_fee_dates_and_preserves_older_fees(self):
        request,_,_,_=paper()
        for invalid in ("2027-02-29","27-10-12","2027/10/12","2027-11-01",False):
            row=deepcopy(request)
            row["recipients"][0]["expenses"][0]["service_start"]=invalid
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):
                payment_request.normalize(row)
        rows=fees()
        for r in rows:
            for fee in r["expenses"]:
                fee.pop("service_start");fee.pop("service_end",None)
        request,g,fs,_=paper(rows=rows)
        self.assertNotIn(period.KEY,g)
        self.assertFalse(any(f["rule"]=="F10" for f in fs))
        payment_request.verify(g,request,"2026.12.03.01",findings=fs)
