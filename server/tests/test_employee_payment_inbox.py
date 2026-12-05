"""Employee payment to-dos and submitted supplements follow the issued whole-payment decision."""

import json
import unittest
from urllib.parse import urlencode

import peer_payment_returns
import test_payment_invoice_returns as invoice


class EmployeePaymentInboxTests(unittest.TestCase):
    def setUp(self):
        self.scenario = invoice.PaymentInvoiceReturnTests()
        self.scenario.setUp()
        self.addCleanup(self.scenario.doCleanups)
        self.client = self.scenario.client
        self.home = "/api/reimbursements/mine"

    def test_home_groups_only_signed_allocations_and_keeps_whole_note(self):
        s = self.scenario
        s.current()
        options = peer_payment_returns.options(s.report)
        selected = [i for i in options if i["expense"] in (invoice.SERVICE, invoice.EQUIPMENT)]
        signed = s.initial([peer_payment_returns.selector(i) for i in selected])
        self.assertEqual(signed.status_code, 200, signed.json)
        result = self.client.get(self.home).json
        rows = {r["id"]: r for r in result["payment_returns"]["items"]}
        row = rows[s.case]
        self.assertEqual((row["rev"], row["requirement_count"], row["allocation_count"]), (1, 4, 2))
        self.assertEqual({(g["expense_line"], g["amount"], g["requirement_count"]) for g in row["allocations"]},
                         {(2, "2000.00", 2), (3, "800.00", 2)})
        for g in row["allocations"]:
            self.assertEqual(set(g), {"expense", "expense_line", "description", "payee", "amount", "requirement_count"})
        whole = rows[s.prior]
        self.assertEqual((whole["allocations"], whole["allocation_count"], whole["requirement_count"]), ([], 0, 0))
        decision = self.client.get("/api/employee/cases/" + s.prior).json["decisions"][-1]
        self.assertEqual((whole["note"], whole["basis"], whole["signoff"]),
                         (decision["note"], decision["return_basis"], decision["return_signoff"]))
        colleague = self.client.application.test_client()
        self.assertEqual(colleague.get(self.home).json["payment_returns"]["total"], 0)
        for key in ("payment_returns", "payment_supplements"):
            self.assertNotIn(key, self.client.get("/api/reimbursements/review").json)
        # A damaged archived copy cannot lend its fee, note or hash to the employee list.
        with s.store.connect(True) as db:
            db.execute("UPDATE expense_return_targets SET target='[' WHERE case_id=? AND rev=1", (s.case,))
        rows = {r["id"]: r for r in self.client.get(self.home).json["payment_returns"]["items"]}
        self.assertTrue(rows[s.case]["unavailable"])
        self.assertTrue(set(rows[s.case]).isdisjoint({"note", "allocations", "basis", "signoff"}))
        self.assertEqual(rows[s.prior], whole)
        self.assertEqual(self.client.get(s.own).status_code, 409)

    def test_peer_link_uses_second_signature_and_excludes_transfer_note(self):
        s = self.scenario
        s.current()
        private = "财务二人之间的交接说明"
        s.store.review(s.case, 1, "初核财务", private, "escalate")
        self.assertNotIn(private, json.dumps(self.client.get(s.own).json, ensure_ascii=False))
        pin, = s.store.detail(s.case)["referrals"]
        body = {**{k:pin[k] for k in ("rev","report_hash","signoff_hash")}, "reviewer":"复核财务",
                "decision":"return", "note":"请按所列事项补件。", "findings":[s.hit["id"]], "return_findings":[s.keys[1]]}
        self.assertEqual(self.client.post(s.root + "/peer-review", json=body).status_code, 200)
        row = next(r for r in self.client.get(self.home).json["payment_returns"]["items"] if r["id"] == s.case)
        decision = self.client.get(s.own).json["decisions"][-1]
        self.assertEqual((row["rev"], row["basis"], row["signoff"]), (2, decision["return_basis"], decision["return_signoff"]))
        self.assertNotEqual(row["basis"], pin["report_hash"])
        self.assertEqual([a["expense"] for a in row["allocations"]], [invoice.EQUIPMENT])
        self.assertNotIn("2000.00", json.dumps(row))
        self.assertNotIn(private, json.dumps(self.client.get(s.own).json, ensure_ascii=False))
        path = "/workpaper/" + s.case
        params = {"return_rev":"2", "return_basis":row["basis"], "return_signoff":row["signoff"], "return_expense":invoice.EQUIPMENT}
        self.assertIn("/app#employee/case/" + s.case, self.client.get(path, query_string=params).location)
        for invalid in ({**params, "return_expense":"invalid"}, {**params,"rev":"1"}, {**params,"return_signoff":"short"}):
            self.assertEqual(self.client.get(path, query_string=invalid).status_code, 400)
        self.assertEqual(self.client.get(path + "?" + urlencode(params) + "&return_rev=1").status_code, 400)

    def test_long_return_previews_two_allocations_and_paginates_whole_payments(self):
        s = self.scenario
        s.current()
        options = peer_payment_returns.options(s.report)
        response = s.initial([peer_payment_returns.selector(i) for i in options])
        self.assertEqual(response.status_code, 200, response.json)
        current = s.case
        s.sign_parent()
        s.sign_parent()
        first = self.client.get(self.home).json["payment_returns"]
        second = self.client.get(self.home + "?return_page=2").json["payment_returns"]
        self.assertEqual((first["pages"], first["total"], len(first["items"]), len(second["items"])), (2, 4, 3, 1))
        items = first["items"] + second["items"]
        self.assertEqual(len({r["id"] for r in items}), 4)
        row = next(r for r in items if r["id"] == current)
        self.assertEqual((row["allocation_count"], row["requirement_count"], len(row["allocations"])), (4, 6, 2))
        detail = self.client.get("/api/employee/cases/" + current).json
        self.assertEqual(len(detail["decisions"][-1]["return_items"]), 6)

    def test_submitted_leaf_moves_to_finance_and_returns_to_employee(self):
        s = self.scenario
        child, *_ = s.supplement(True)
        data = self.client.get(self.home).json
        submitted, = data["payment_supplements"]["items"]
        self.assertEqual((submitted["id"], submitted["parent"], submitted["status"]), (child, s.case, "ready"))
        self.assertNotIn(s.case, [r["id"] for r in data["payment_returns"]["items"]])
        finance = self.client.get("/api/inbox?object=finance&status=pending_review").json["cases"]
        self.assertEqual([(r["id"],r["supplement_parent"],r["parent_rev"]) for r in finance], [(child,s.case,1)])
        self.assertEqual((finance[0]["parent_basis"], finance[0]["parent_signoff"]),
                         (submitted["parent_hash"], submitted["signoff_hash"]))
        self.assertEqual(self.client.application.test_client().get(self.home).json["payment_supplements"]["total"], 0)
        # A separate employee's work can never complete or identify a submission of this employee.
        with s.store.connect(True) as db:
            owner = db.execute("SELECT submitter FROM cases WHERE id=?", (child,)).fetchone()[0]
            db.execute("UPDATE cases SET submitter='other-employee' WHERE id=?", (child,))
        data = self.client.get(self.home).json
        self.assertIn(s.case, [r["id"] for r in data["payment_returns"]["items"]])
        self.assertEqual(data["payment_supplements"]["total"], 0)
        self.assertEqual(self.client.get(s.own).json["supplements"], [])
        with s.store.connect(True) as db:
            db.execute("UPDATE cases SET submitter=? WHERE id=?", (owner,child))
        response = self.client.post("/api/cases/" + child + "/signoff", json={
            "rev":1,"reviewer":"经办财务","decision":"return","note":"另补一份验收签认。"})
        self.assertEqual(response.status_code, 200, response.json)
        data = self.client.get(self.home).json
        again, = data["payment_supplements"]["items"]
        self.assertEqual((again["id"], again["decision"]), (child, "return"))
        new_decision = self.client.get("/api/employee/cases/" + child).json["decisions"][-1]
        self.assertEqual((again["basis"], again["signoff"]), (new_decision["return_basis"], new_decision["return_signoff"]))
        self.assertNotEqual(again["signoff"], again["signoff_hash"])
        self.assertIn(child, [r["id"] for r in data["payment_returns"]["items"]])
        self.assertEqual(self.client.get(s.own).json["supplements"][0]["decision"], "return")
        self.assertEqual(self.client.get("/api/inbox?object=finance&status=pending_review").json["total"], 0)
        self.assertEqual(self.client.get(self.home + "?supplement_page=0").status_code, 400)

    def test_damaged_closed_supplement_does_not_present_an_approval(self):
        s = self.scenario
        child, bundle, *_ = s.supplement(True)
        invoice.batch.PaymentBatchTests.record_fixture_reviews(s, child, bundle)
        response = self.client.post("/api/cases/" + child + "/signoff", json={
            "rev":1,"reviewer":"经办财务","decision":"approve","note":"已核对本次付款和补充原件。"})
        self.assertEqual(response.status_code, 200, response.json)
        submitted, = self.client.get(self.home).json["payment_supplements"]["items"]
        self.assertEqual(submitted["decision"], "approve")
        with s.store.connect(True) as db:
            db.execute("UPDATE reports SET hash=? WHERE case_id=? AND rev=1", ("0" * 64, child))
        damaged, = self.client.get(self.home).json["payment_supplements"]["items"]
        self.assertTrue(damaged["unavailable"])
        self.assertNotIn("decision", damaged)
        self.assertEqual(self.client.get("/api/employee/cases/" + child).status_code, 409)
