import copy
import unittest

from payment_rows import locations


class PaymentRowLocations(unittest.TestCase):
    def setUp(self):
        self.graph={"documents_by_kind":{"bank_receipt":[]}, "documents":[], "nodes":[], "edges":[], "facts":[]}
        self.paper={"graph":self.graph,"findings":[]}
        self.graph["documents"].append({"id":"d01","sha256":"a"*64})
        self.graph["nodes"].append({"id":"d01","type":"document","sha256":"a"*64})
        for page in (1,2):
            unit=f"unit/d01/p{page}"
            self.graph["documents_by_kind"]["bank_receipt"].append(unit)
            self.graph["nodes"].extend([{"id":f"d01/p{page}","type":"page","sha256":str(page)*64},
                                        {"id":unit,"type":"document_section","source":"d01","page":page}])
            for index,(field,value) in enumerate([("bank_receipt","回单"),("payee","设备商"),("transfer_amount","30.00")],1):
                ref=f"d01/p{page}/f{index}"
                self.graph["facts"].append({"id":ref,"doc":"d01","page":page,"unit":unit,"field":field,
                   "value":value,"status":"anchored","source_sha256":"a"*64,"page_sha256":str(page)*64})
                self.graph["edges"].append({"from":unit,"type":field,"evidence":[ref]})
            self.paper["findings"].append({"id":f"H05-{page}","rule":"H05","scope":[unit],"evidence":[f"d01/p{page}/f1"]})

    def test_unextracted_page_on_acceptance_sheet_is_limited_to_the_recipient_that_cites_it(self):
        self.graph.update(payment_request={"recipients":[{},{}]},acceptance_reservation_sources={"pages":[
            {"doc":"d03","page":2,"unit":"d03"},{"doc":"d04","page":2,"unit":"unit/d04/p2"}]})
        self.graph["documents_by_kind"]["acceptance"]=["d03","unit/d04/p2"]
        self.paper["findings"]=[
            {"id":"F03-1","rule":"F03","scope":["d03"],"evidence":["payment/recipient/1","d03/p2","d04/p2"]},
            {"id":"F03-2","rule":"F03","scope":["unit/d04/p2"],"evidence":["payment/recipient/2","d04/p2"]}]
        a,b=locations(self.paper)
        self.assertEqual((a["cited_pages"], b["cited_pages"]),(["d03/p2"],["d04/p2"]))
        self.assertEqual((a["facts"],b["facts"]),([],[]))

    def test_two_receipts_with_the_same_payee_and_amount_stay_separate(self):
        self.paper["findings"][0]["evidence"].append("d01/p2/f2")
        self.paper["findings"].append({"id":"H05-3","rule":"H05","scope":self.graph["documents_by_kind"]["bank_receipt"],
                                      "evidence":["d01/p1/f1","d01/p2/f1"]})
        rows=locations(self.paper)
        self.assertEqual([(r["key"],r["checks"]) for r in rows],[("unit/d01/p1",["H05-1"]),("unit/d01/p2",["H05-2"])])
        self.assertEqual(rows[1]["fields"]["transfer_amount"],"d01/p2/f3")
        self.assertNotIn("currency",rows[0]["fields"])
        self.assertEqual(set(rows[0]["facts"]),{f"d01/p1/f{i}" for i in (1,2,3)})

    def test_only_matching_original_page_field_and_unambiguous_value_can_be_shown(self):
        self.graph["facts"].append({**self.graph["facts"][2],"id":"d01/p1/f9","value":"80.00","status":"disputed"})
        self.graph["edges"]=[e for e in self.graph["edges"] if e["evidence"]!=["d01/p2/f2"]]
        rows=locations(self.paper)
        self.assertNotIn("transfer_amount",rows[0]["fields"])
        self.assertNotIn("payee",rows[1]["fields"])
        self.graph["facts"][0]["page_sha256"]="changed"
        self.assertEqual([r["key"] for r in locations(self.paper)],["unit/d01/p2"])
        self.graph["facts"][3]["page"]=1
        self.assertEqual(locations(self.paper),[])

    def test_unsegmented_packet_and_ambiguous_checks_stay_at_report_level(self):
        self.paper["findings"][0]["scope"] = list(self.graph["documents_by_kind"]["bank_receipt"])
        self.assertEqual(locations(self.paper)[0]["checks"],[])
        self.graph["documents_by_kind"]["bank_receipt"] = ["d01"]
        for fact in self.graph["facts"]:
            fact["unit"] = "d01"
        for edge in self.graph["edges"]:
            edge["from"] = "d01"
        self.assertEqual(locations(self.paper),[])

    def test_declared_recipients_take_precedence_over_receipts_and_planned_installments(self):
        self.graph["payment_request"]={"recipients":[{},{}]}
        self.graph["documents_by_kind"]["contract"]=["d02"]
        for number,field in ((2,"buyer"),(3,"payment_term")):
            self.graph["facts"].append({"id":f"d02/p1/f{number}","doc":"d02","field":field})
        self.graph["edges"].append({"from":"payment/recipient/1","to":"d02","type":"payment_contract_basis",
                                    "evidence":["payment/recipient/1","d02/p1/f2"]})
        self.paper["findings"].append({"id":"H04-3","rule":"H04","scope":["d02"],
                                      "evidence":["d02/p1/f3","d01/p2/f3"]})
        for i in (1,2):
            self.paper["findings"].append({"id":f"F02-{i}","rule":"F02","evidence":[f"payment/recipient/{i}"]})
        self.paper["findings"].append({"id":"F04-4","rule":"F04","evidence":["payment/recipient/1","payment/recipient/2"]})
        before=copy.deepcopy(self.paper)
        self.assertEqual(locations(self.paper),[{"key":"1","checks":["F02-1"],"terms":["H04-3"],
                                               "sources":["d02/p1/f2"],"facts":["d02/p1/f2","d02/p1/f3"]},
                                               {"key":"2","checks":["F02-2"],"terms":[],"sources":[],"facts":[]}])
        self.assertEqual(self.paper,before)
        self.graph["edges"].append({"from":"payment/recipient/2","to":"d02","type":"payment_contract_basis",
                                    "evidence":["payment/recipient/2","d02/p1/f2"]})
        self.assertTrue(all(not row["terms"] for row in locations(self.paper)))
        del self.graph["payment_request"]
        self.graph["documents_by_kind"]={"contract":["d02"]}
        self.assertEqual(locations(self.paper),[])
