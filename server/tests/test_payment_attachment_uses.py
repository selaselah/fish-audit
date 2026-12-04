from copy import deepcopy
from io import BytesIO
import json
import unittest
import zipfile
from uuid import uuid4

from config import RULE_VERSION
from evidence import export_bundle
import payment_request
from verify import verify
import test_payment_batch as sample
from test_payment_mail import email_bytes
from test_payment_service_period_signoff import repack


def assigned_request():
    raw = sample.application()
    raw["expense_lines"].append({"description": "交付费", "amount": "100", "allocations": [{"name": sample.PARTIES[0], "amount": "100"}]})
    raw["total"] = "5100"
    pdf, _ = sample.invoice(sample.PARTIES[0], sample.NUMBERS[0], "3000.00")
    raw["attachment_uses"] = [{"doc": "d01", "sha256": sample.sha(pdf), "kind": "contract",
                               "targets": [{"expense": 2}, {"expense": 1, "allocation": 2}]}]
    return raw


class AttachmentUsesTests(unittest.TestCase):
    setUp = sample.PaymentBatchTests.setUp
    submit = sample.PaymentBatchTests.submit

    def test_only_actual_materials_and_declared_targets_can_be_assigned(self):
        request = assigned_request()
        record = request["attachment_uses"][0]
        normalized = payment_request.normalize(request)
        self.assertEqual(normalized, payment_request.normalize(normalized))
        self.assertEqual(normalized["attachment_uses"][0]["targets"], list(reversed(record["targets"])))
        for values in (None, [record, record], [{**record, "pass": True}], [{**record, "kind": []}],
                       [{**record, "sha256": "0"}], [{**record, "doc": "d01/p1"}], [{**record, "targets": {}}],
                       *([{**record, "targets": t}] for t in ([{"expense": 0}], [{"expense": 3}], [{"expense": True}],
                             [{"expense": 1, "allocation": True}], [{"expense": 1, "allocation": 0}],
                             [{"expense": 2, "allocation": 2}], [{"expense": 1}, {"expense": 1, "allocation": 2}],
                             [{"expense": 2}, {"expense": 2}]))):
            with self.subTest(values=values), self.assertRaises(ValueError):
                payment_request.normalize({**request, "attachment_uses": values})
        whole = payment_request.normalize({**request, "attachment_uses": [{**record, "targets": []}]})
        self.assertEqual(whole["attachment_uses"][0]["targets"], [])
        old = {k: v for k, v in normalized.items() if k not in {"expense_lines", "payment_type", "attachment_uses"}}
        self.assertNotIn("attachment_uses", payment_request.normalize(old))
        legacy = payment_request.normalize({**old, "attachment_uses": [{**record, "targets": [{"expense": 2, "allocation": 1}]}]})
        self.assertEqual(legacy["attachment_uses"][0]["targets"], [{"expense": 2, "allocation": 1}])

    def test_wrong_bytes_and_reused_submission_keys_cannot_reassign_a_file(self):
        request = assigned_request()
        pdf, fields = sample.invoice(sample.PARTIES[0], sample.NUMBERS[0], "3000.00")
        self.outputs[sample.sha(pdf)] = fields
        headers={"Idempotency-Key": uuid4().hex}
        def send(raw):
            return self.client.post("/api/employee/payment-requests", headers=headers, data={"title": "合成资料归属",
                "submitter_department": "采购", "payment_request": json.dumps(raw), "files": (BytesIO(pdf), "采购附件.pdf")})
        for patch in ({"doc": "d02"}, {"sha256": "0"*64}):
            wrong = deepcopy(request);wrong["attachment_uses"][0].update(patch)
            self.assertEqual(send(wrong).status_code, 400)
        self.assertEqual(list(self.store.files.iterdir()), [])
        first=send(request);self.assertEqual(first.status_code, 202, first.json)
        self.assertEqual(send(request).json, first.json)
        request["attachment_uses"][0]["kind"]="acceptance"
        self.assertEqual(send(request).status_code, 409)

    def test_employee_claim_survives_export_without_becoming_an_audit_fact(self):
        request = assigned_request()
        cid,bundle = self.submit(request)
        declared = bundle["report"]["graph"]["payment_request"]["attachment_uses"]
        self.assertEqual(declared,self.client.get("/api/employee/cases/"+cid).json["payment_request"]["attachment_uses"])
        plain=deepcopy(request);plain.pop("attachment_uses")
        _,without=self.submit(plain)
        self.assertEqual(bundle["report"]["findings"],without["report"]["findings"])
        self.assertEqual(bundle["report"]["result"],without["report"]["result"])
        expense = "payment/expense/2/1"
        reverse = self.client.get("/api/cases/"+cid+"/reports/1/documents/d01/page-citations",query_string={"basis":bundle["sha256"],"page":1}).json
        self.assertNotIn(expense,[g.get("expense") for g in reverse["groups"]])
        for fmt in ("html", "md"):
            rendered = self.client.get("/api/cases/"+cid+"/reports/1/inspection-report", query_string={"basis":bundle["sha256"],"format":fmt})
            self.assertEqual(rendered.status_code, 200)
            for name in ("提单人申报用途", "费用 1", sample.PARTIES[1], "交付费"):
                self.assertIn(name,rendered.get_data(as_text=True))
        raw=BytesIO();export_bundle(self.store,cid,1,raw)
        self.assertEqual(verify(raw,True)[:2],(cid,1))
        graph=deepcopy(bundle["report"]["graph"])
        with self.assertRaises(ValueError):
            payment_request.verify(graph,graph["payment_request"],"2026.12.04.11")
        graph["payment_request"]["attachment_uses"][0]["sha256"]="a"*64
        graph["payment_request_sha256"]=payment_request.checksum(graph["payment_request"])
        with self.assertRaisesRegex(ValueError,"原件摘要"):
            payment_request.verify(graph,graph["payment_request"],RULE_VERSION)

    def test_retained_uses_follow_the_bytes_and_the_signed_parent_in_the_supplement_archive(self):
        old = {"currency":"CNY", "payer":sample.PAYER, "total":"2000", "recipients":[{"name":sample.PARTIES[1], "amount":"2000"}]}
        b, _ = sample.invoice(sample.PARTIES[1], sample.NUMBERS[1], "1700.00")
        use = {"doc":"d02", "sha256":sample.sha(b), "kind":"voucher", "targets":[]}
        cid, parent = self.submit({**old,"attachment_uses":[use]})
        self.assertEqual(self.client.post("/api/cases/"+cid+"/signoff",json={
            "rev":1, "decision":"return", "reviewer":"演练财务", "note":"仅保留本次支付所用材料。"}).status_code,200)
        resp = self.client.post("/api/employee/cases/"+cid+"/supplements",content_type="multipart/form-data",data={"rev":"1","note":"沿用第二份原件。",
            "retain":"d02","title":"合成补件","submitter_department":"运营","payment_request":json.dumps(old)})
        self.assertEqual(resp.status_code, 202, resp.json)
        child = resp.json["id"]
        self.worker.run(self.store.claim())
        current = self.store.report(child,1)["report"]["graph"]["payment_request"]
        self.assertEqual(current["attachment_uses"], [{**use,"doc":"d01"}])
        self.assertEqual(self.store.report(cid,1)["sha256"],parent["sha256"])
        out=BytesIO();export_bundle(self.store,child,1,out)
        with zipfile.ZipFile(out) as archive:
            prior=json.loads(archive.read("supplement/journal.json"))
            self.assertEqual(prior["payment_request"]["attachment_uses"],[use])
        self.assertEqual(verify(out,True)[:2],(child,1))
        def swap(files, report, journal):
            del journal["documents"]
        with self.assertRaisesRegex(ValueError,"原件清单"):
            verify(repack(out,swap))
        tagged=payment_request.normalize(assigned_request())
        moved=deepcopy(tagged);moved["expense_lines"][0]["allocations"].reverse()
        self.assertEqual(payment_request.retained_attachment_uses(tagged,moved,[{"parent_doc":"d01","doc":"d01"}]),[])

    def test_same_named_mail_parts_take_separate_declarations(self):
        items=[]
        for party,num,price in zip(sample.PARTIES,sample.NUMBERS,("3000.00","1700.00")):
            raw,output=sample.invoice(party,num,price);items.append(("业务材料.pdf",raw));self.outputs[sample.sha(raw)]=output
        mail=email_bytes(items,alternative=True)
        request=sample.application()
        request["attachment_uses"]=[{"doc":"d02","sha256":sample.sha(items[1][1]),"kind":"invoice",
                                     "targets":[{"expense":1,"allocation":2}]}]
        accepted=self.client.post("/api/employee/payment-requests",data={"title":"邮件内同名附件","submitter_department":"采购",
            "payment_request":json.dumps(request),"files":(BytesIO(mail),"往来.eml")})
        self.assertEqual(accepted.status_code,202,accepted.json)
        cid=accepted.json["id"];self.worker.run(self.store.claim())
        graph=self.store.report(cid,1)["report"]["graph"]
        self.assertEqual([d["name"] for d in graph["documents"]],["业务材料.pdf","业务材料.pdf"])
        self.assertEqual([d["mail_source"]["part"] for d in graph["documents"]],["3","4"])
        self.assertEqual(graph["payment_request"]["attachment_uses"],request["attachment_uses"])

    def test_labeling_the_disputed_allocation_cannot_clear_it_before_the_whole_payment_is_returned(self):
        request = sample.application()
        second = request["expense_lines"][0]["allocations"][1]
        wrong_invoice, _ = sample.invoice(second["name"], second["invoice_id"], "1700.00")
        use = {"doc": "d02", "sha256": sample.sha(wrong_invoice), "kind": "invoice",
               "targets": [{"expense": 1, "allocation": 2}]}
        request["attachment_uses"] = [use]
        case, parent = self.submit(request)
        issue = next(f for f in parent["report"]["findings"] if f["rule"] == "F09" and f["status"] == "issue")
        root = "/api/cases/" + case
        sample.PaymentBatchTests.record_fixture_reviews(self, case, parent)
        approval = {"rev": 1, "decision": "approve", "reviewer": "演练财务", "note": "已逐项核对本版底稿。"}
        self.assertEqual(self.client.post(root + "/signoff", json=approval).status_code, 409)
        returned = self.client.post(root + "/signoff", json={
            **approval, "decision": "return", "note": "乙方的票面少了 300 元。",
            "return_target": {"basis": parent["sha256"], "finding": issue["id"], "expense": "payment/expense/2/1"}})
        self.assertEqual(returned.status_code, 200, returned.json)

        corrected, _ = sample.invoice(second["name"], second["invoice_id"], "2000.00")
        revised = {**request, "attachment_uses": [{**use, "sha256": sample.sha(corrected)}]}
        child_id, child = self.submit(revised, ("3000.00", "2000.00"), case)
        self.assertEqual(child["report"]["supplement"]["expense_followup"]["status"], "ok")
        sample.PaymentBatchTests.record_fixture_reviews(self, child_id, child)
        child_root = "/api/cases/" + child_id
        signed = self.client.post(child_root + "/signoff", json=approval)
        self.assertEqual(signed.status_code, 200, signed.json)
        for url, bundle in ((root, parent), (child_root, child)):
            signoff = self.client.get(url + "/reports/1").json["payment_signoff"]["sha256"]
            pins = (bundle["sha256"], signoff)
            rendered = self.client.get(url + "/reports/1/inspection-report",
                                       query_string={"basis": pins[0], "signoff": pins[1], "format": "md"})
            self.assertEqual(rendered.status_code, 200, rendered.get_data(as_text=True)[:300])
            self.assertIn("提单人申报用途", rendered.get_data(as_text=True))
            if url == root:
                self.assertIn("1700.00", rendered.get_data(as_text=True))
                self.assertIn("expense-item", rendered.get_data(as_text=True))
            with self.client.get(url + "/reports/1/bundle") as receipt:
                self.assertEqual(verify(BytesIO(receipt.data), True, expected_payment_report=pins)[1], 1)
        receipt = self.client.get(root + "/reports/1").json["payment_signoff"]
        original = self.store.files / case / "d02" / "original.pdf"
        original.write_bytes(corrected)
        altered = self.client.get(root + "/reports/1/inspection-report",
                                  query_string={"basis": parent["sha256"], "signoff": receipt["sha256"]})
        self.assertEqual(altered.status_code, 409)
