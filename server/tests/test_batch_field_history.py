import unittest

import batch_field_fixture as fixture
import test_payment_attachment_citations as citations
import test_payment_batch as batch


class BatchFieldHistoryTests(unittest.TestCase):
    setUp = batch.PaymentBatchTests.setUp
    issue = citations.DeclaredCitationsTests.issue

    def test_shared_invoice_links_only_its_actual_submitted_expenses_and_allocations(self):
        self.issue(fixture.application(), fixture.materials())
        ref = next(f for f in self.bundle["report"]["graph"]["facts"] if f["doc"]=="d02" and f["field"]=="invoice_id")
        number = batch.NUMBERS[1]
        self.store.amend(self.case, 1, "演练财务", "核对原票第 4 行，模型多读一位零。", ref["id"], "d02", 1,
                         "invoice_id", number, "发票号码："+number, "top")
        self.worker.run(self.store.claim())
        second = self.store.report(self.case, 2)
        def history(scope, rev=2):
            source = self.store.report(self.case, rev)
            return self.client.get(f"/api/cases/{self.case}/reports/{rev}/field-history",
                                   query_string={"basis":source["sha256"], "fact":ref["id"], "scope":scope})
        for n, k, name, key in [(2, 2, batch.PROJECT, "payment/expense/2/1"), (3, 1, fixture.EXTRA, "payment/expense/2/2")]:
            line = f"payment/expense-line/{n}"
            group = history(line)
            self.assertEqual(group.status_code, 200, group.json)
            self.assertEqual(group.json["scope"]["label"], f"费用 {n} · {name}")
            member = history(key).json
            self.assertEqual(group.json["change"]["checks"], member["change"]["checks"])
            self.assertEqual(member["scope"]["label"], f"费用 {n} · {name} / 分配 {k} · {batch.PARTIES[1]}")
            for pair in member["change"]["checks"]:
                for item in pair.values():
                    self.assertEqual((item["fee"]["expense_line"], item["fee"]["allocation"], item["fee"]["key"]), (line, k, key))
            amount, = [p for p in member["change"]["checks"] if p["after"]["rule"]=="F09"]
            self.assertEqual((amount["before"]["status"], amount["after"]["status"]), ("missing", "ok"))
            self.assertEqual((amount["before"]["cites"], amount["after"]["cites"]), (False, True))
            self.assertEqual(member["change"]["receipt"]["report_hash"], self.bundle["sha256"])
            self.assertEqual(history(line, 1).status_code, 404)
        for unrelated in ["payment/expense-line/1", "payment/expense/1/2", "payment/expense-line/4"]:
            self.assertEqual(history(unrelated).status_code, 404)
        self.assertEqual(history("payment/expense-line/02").status_code, 400)
        self.store.amend(self.case, 2, "演练财务", "模拟更正后票号失去匹配，复核旧版本引用。", ref["id"], "d02", 1,
                         "invoice_id", number[1:], "发票号码："+number, "top")
        self.worker.run(self.store.claim())
        for scope in ["payment/expense-line/3", "payment/expense/2/2"]:
            change=history(scope, 3).json["change"]
            amount, = [p for p in change["checks"] if p["after"]["rule"]=="F09"]
            self.assertEqual((amount["before"]["cites"], amount["after"]["cites"]), (True, False))
            self.assertEqual(change["receipt"]["report_hash"], second["sha256"])
