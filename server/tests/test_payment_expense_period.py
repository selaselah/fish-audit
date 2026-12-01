import unittest
from copy import deepcopy

from controls import execute
from graph import build_graph
import payment_expense_period as period
from payment_request import PROFILE, attach, normalize, verify
from payment_rows import locations


class ExpensePeriodTests(unittest.TestCase):
    def paper(self, both=False, period_fields=None, references=("A-101","B-102"), same=False,
              original="消费日期：2024年2月29日", date_field="service_on", extra=(), value="2024年2月29日"):
        suppliers=["演练运输甲","演练设备乙" if not same else "演练运输甲"]
        totals=["20","30"]
        docs,pages,raw=[],[],{}
        for i,(seller,price) in enumerate(zip(suppliers,totals),1):
            doc=f"d0{i}"
            docs.append({"id":doc,"name":"演练发票"+str(i),"sha256":str(i)*64})
            contract="A-101" if i==1 or same else "B-102"
            values=[("invoice","采购发票","采购发票"),("invoice_id","YL-2024-0"+str(i),"发票号码：YL-2024-0"+str(i)),
                    ("buyer","演练采购方","采购方：演练采购方"),("seller",seller,"供应方："+seller),
                    ("contract_id",contract,"合同编号："+contract),("total",price,"含税总额："+price)]
            if i==1:
                values.append((date_field,value,original))
            elif both:
                values.append(("service_on","2024-03-01","费用发生日期：2024-03-01"))
            else:
                values.append(("issued_on","2024-02-21","开票日期：2024-02-21"))
            lines=[quote for _,_,quote in values]+(list(extra) if i==1 else [])
            text=raw[doc,1]="\n".join(lines)
            facts=[{"field":key,"value":v,"quote":quote,"region":"top"} for key,v,quote in values]
            pages.append({"doc":doc,"number":1,"sha256":str(i+4)*64,"text":text,
                          "layer":{"type":"text","lines":{str(n):[[.1,.1,.5,.2]] for n in range(1,len(lines)+1)}},
                          "extraction":{"output":{"facts":facts,"quality":"readable"}}})
        request=normalize({"payer":"演练采购方","currency":"CNY","total":"50","application":
            {"period_start":"2024-02-01","period_end":"2024-02-29"} if period_fields is None else period_fields,
            "recipients":[{"name":s,"amount":t,"reference":r} for s,t,r in zip(suppliers,totals,references)]})
        graph=build_graph(docs,pages,{})
        graph["profile"]=PROFILE
        attach(graph,request,lambda doc,n:raw[doc,n])
        return request,graph,raw,execute(graph,PROFILE)

    def test_real_graph_only_links_the_rows_invoice_and_original_date(self):
        request,graph,raw,findings=self.paper(both=True)
        items=[f for f in findings if f["rule"]=="F06"]
        self.assertEqual([f["status"] for f in items],["ok","risk"])
        self.assertIn("2024-03-01",items[1]["detail"])
        self.assertIn("2024-02-29",items[0]["detail"])
        refs,= [f["evidence"] for f in items if f["status"]=="ok"]
        self.assertTrue("d01/p1/f7" in refs and "d02/p1/f7" not in refs)
        rows=locations({"graph":graph,"findings":findings})
        for index,row in enumerate(rows):
            self.assertIn(items[index]["id"],row["checks"])
            self.assertNotIn(items[1-index]["id"],row["checks"])
        verify(graph,request,period.SINCE,signing=True,findings=findings,read_text=lambda d,n:raw[d,n])
        fake=deepcopy(findings)
        next(f for f in fake if f["rule"]=="F06")["evidence"].append("d02/p1/f7")
        with self.assertRaisesRegex(ValueError,"费用期间检查"):
            verify(graph,request,period.SINCE,findings=fake)
        raw["d01",1]+="\n住宿日期：2024-04-10"
        with self.assertRaisesRegex(ValueError,"原行"):
            verify(graph,request,period.SINCE,signing=True,findings=findings,read_text=lambda d,n:raw[d,n])

    def test_missing_labels_partial_periods_and_ambiguous_recipients_remain_unresolved(self):
        cases=[({},["ok","missing"]),({"extra":["乘车日期：2024-03-01"]},["missing","missing"]),
               ({"extra":["住宿日期：待核实"],"original":"消费日期：2024-03-01","value":"2024-03-01"},["risk","missing"]),
               ({"original":"开票日期：2024年2月29日"},["missing","missing"]),
               ({"original":"消费日期：2024-02-30","value":"2024-02-30"},["missing","missing"]),
               ({"period_fields":{"period_start":"2024-02-01"}},["missing","missing"]),
               ({"same":True,"references":("A-101","")},["missing","missing"]),
               ({"same":True,"references":("A-101","A-101")},["missing","missing"])]
        for kwargs,expected in cases:
            with self.subTest(kwargs=kwargs):
                _,_,_,findings=self.paper(**kwargs)
                self.assertEqual([f["status"] for f in findings if f["rule"]=="F06"],expected)

    def test_archived_pre_period_rule_is_viewable_and_needs_rerun_for_new_approval(self):
        request,graph,_,findings=self.paper()
        del graph[period.KEY]
        previous=[f for f in findings if f["rule"]!="F06"]
        verify(graph,request,"2026.12.01.01",findings=previous)
        with self.assertRaisesRegex(ValueError,"重新审核"):
            verify(graph,request,"2026.12.01.01",findings=previous,signing=True)
        with self.assertRaisesRegex(ValueError,"原行"):
            verify(graph,request,period.SINCE,findings=previous)
        _,graph,_,findings=self.paper(period_fields={})
        self.assertNotIn(period.KEY,graph)
        self.assertFalse(any(f["rule"]=="F06" for f in findings))

    def test_scan_needs_a_confirmed_receipt_for_that_original_and_page(self):
        request,graph,raw,_=self.paper()
        node=next(n for n in graph["nodes"] if n["id"]=="d01/p1")
        node["layer"]="image"
        graph[period.KEY]=period.sources(graph,lambda d,n:raw[d,n])
        f=next(f for f in graph["facts"] if f["id"]=="d01/p1/f7")
        f.update(source_line=None,status="visual")
        def first():
            return next(i["status"] for i in execute(graph,PROFILE) if i["rule"]=="F06")
        self.assertEqual(first(),"missing")
        f.update(status="confirmed",attestation={"decision":"confirm","fact":f["id"],"source_check":{
            "format":"field-source-v1","operation":"confirm","doc":"d01","page":1,"original_sha256":f["source_sha256"],
            "page_sha256":f["page_sha256"]}})
        self.assertEqual(first(),"ok")
        f["attestation"]["source_check"]["page"]=2
        self.assertEqual(first(),"missing")
