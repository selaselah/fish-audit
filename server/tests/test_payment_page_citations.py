import unittest

from payment_page_citations import page_citations
import test_payment_batch as batch
import test_payment_delivery_scope as delivery
import test_payment_fee_acceptance as acceptance
import test_payment_service_period_signoff as period


def read(sample, doc, **query):
    return sample.client.get(sample.api + "/documents/" + doc + "/page-citations",
                             query_string={"basis": sample.bundle["sha256"], "page": 1, **query})


def for_rule(group, rule):
    return [p for p in group["sources"] if any(u["finding"].startswith(rule + "-") for u in p["uses"])]


class PageCitationTests(unittest.TestCase):
    setUp = delivery.DeliveryScopeTests.setUp
    issue = delivery.DeliveryScopeTests.issue

    def test_one_shared_page_preserves_project_lines_and_each_issued_rule_reference(self):
        names = [delivery.SERVICE, delivery.MIGRATION]
        rows = [acceptance.item(name, verdict) for name, verdict in zip(names, ["合格", "不合格"])]
        self.issue(delivery.contract(*["交付项目：" + name for name in names]), acceptance.receipt(*rows))
        for doc, rule, quotes in [("d02", "F13", ["交付项目：" + name for name in names]), ("d03", "F14", rows)]:
            with self.subTest(doc=doc):
                response = read(self, doc)
                self.assertEqual(response.status_code, 200, response.json)
                data = response.json
                self.assertEqual((data["source_rev"], data["source_basis"]), (1, self.bundle["sha256"]))
                groups = [g for g in data["groups"] if g["kind"] == "allocation"]
                self.assertEqual([(g["number"], g["description"], g["payee"]) for g in groups],
                                 [(i, name, delivery.SELLER) for i, name in enumerate(names, 1)])
                for i, g in enumerate(groups):
                    points = for_rule(g, rule)
                    self.assertIn(quotes[i], [p.get("quote") for p in points])
                    self.assertNotIn(quotes[1-i], [p.get("quote") for p in points])
                    self.assertEqual(len(points), len({p.get("line") for p in points}))
                    for p in points:
                        uses = [u for u in p["uses"] if u["kind"] in {"delivery_scope_line", "fee_acceptance_line"}]
                        for u in uses:
                            sources = self.bundle["delivery_sources" if rule == "F13" else "acceptance_sources"][u["finding"]]
                            self.assertTrue(any(s["ref"] == u["ref"] and s["expense"] == g["expense"] and s["quote"] == p["quote"] for s in sources))
        invoice = read(self, "d01").json
        for group in (g for g in invoice["groups"] if g["kind"] == "allocation"):
            project = next(p for p in group["sources"] if p.get("quote", "").startswith("费用项目："))
            self.assertIn(group["description"], project["quote"])
            self.assertTrue({"F08", "F09"} <= {u["finding"].split("-")[0] for u in project["uses"]})

    def test_unreferenced_sheet_version_authorization_and_source_integrity(self):
        field = {"field": "invoice_code", "value": "123456789012", "quote": "发票代码：123456789012", "region": "top"}
        raw = batch.original([field], False)
        self.issue((raw, ".pdf", {"quality": "readable", "facts": [field]}),
                   (batch.original([{"quote": "演练封面"}], False), ".pdf", {"quality": "readable", "facts": []}))
        empty = read(self, "d02")
        self.assertEqual(empty.status_code, 200, empty.json)
        self.assertEqual(empty.json["groups"], [])
        coverage, = read(self, "d03").json["groups"]
        self.assertEqual(coverage["kind"], "payment")
        self.assertTrue(all(u["finding"].startswith("E01-") for p in coverage["sources"] for u in p["uses"]))
        for doc, args, status in [("d99", {}, 404), ("d01", {"page": 2}, 404), ("d01", {"page": "01"}, 400),
                                  ("d01", {"basis": "f"*64}, 409), ("d01", {"page": [1, 2]}, 400),
                                  ("d01", {"expense": "payment/expense/1/1"}, 400)]:
            self.assertEqual(read(self, doc, **args).status_code, status)
        employee = self.api.replace("/api/cases/", "/api/employee/cases/") + "/documents/d01/page-citations"
        self.assertEqual(self.client.get(employee, query_string={"page": 1, "basis": self.bundle["sha256"]}).status_code, 403)
        folder = self.store.files / self.cid
        for path in [folder/"d02"/"1.jpg", folder/"d01"/"original.pdf"]:
            original = path.read_bytes()
            path.write_bytes(original + b"x")
            self.assertEqual(read(self, path.parent.name).status_code, 409)
            path.write_bytes(original)
        with self.store.connect(write=True) as db:
            db.execute("UPDATE pages SET text=text || 'x' WHERE case_id=? AND doc='d01'", (self.cid,))
        self.assertEqual(read(self, "d01").status_code, 409)

    def test_scan_has_only_physically_located_support(self):
        self.issue(invoice_scan=True)
        data = read(self, "d01").json
        points = [point for group in data["groups"] for point in group["sources"]]
        self.assertTrue(points)
        self.assertTrue(all("line" not in p and "quote" not in p for p in points))
        self.assertTrue(all(u["kind"] == "page" and u["ref"] == "d01/p1" for p in points for u in p["uses"]))


class BatchPageCitationTests(unittest.TestCase):
    setUp = batch.PaymentBatchTests.setUp
    submit = batch.PaymentBatchTests.submit

    def test_two_allocations_only_the_cited_payee_and_its_printed_amount(self):
        cid, self.bundle = self.submit(batch.application())
        self.api = "/api/cases/" + cid + "/reports/1"
        findings = {f["id"]: f for f in self.bundle["report"]["findings"]}
        for i, amount in enumerate(("3000.00", "1700.00")):
            data = read(self, f"d{i+1:02}").json
            group, = (g for g in data["groups"] if g["kind"] == "allocation")
            self.assertEqual((group["number"], group["description"], group["payee"]), (1, batch.PROJECT, batch.PARTIES[i]))
            point, = (p for p in for_rule(group, "F09") if amount in p.get("quote", ""))
            use, = (u for u in point["uses"] if u["finding"].startswith("F09-"))
            self.assertEqual((use["expense"], findings[use["finding"]]["status"]), (group["expense"], ("ok", "issue")[i]))
            self.assertFalse(any(u["finding"].startswith("F16-") for g in data["groups"] for p in g["sources"] for u in p["uses"]))


class HistoricalCitationTests(unittest.TestCase):
    setUp = period.ServicePeriodSignoffTests.setUp
    issue = period.ServicePeriodSignoffTests.issue
    sign = period.ServicePeriodSignoffTests.sign
    peer = period.ServicePeriodSignoffTests.peer

    def test_period_clause_and_second_signature_retain_the_original_check_and_edition(self):
        first = self.issue(condition=True, plan=True)
        data = page_citations(self.store, self.case, 1, "d01", 1, first["sha256"])
        fee, = (g for g in data["groups"] if g["kind"] == "allocation")
        clause, = (p for p in for_rule(fee, "F10") if p.get("quote") == "合同期限附注：续期另议。")
        link, = (u for u in clause["uses"] if u["kind"] == "period_line")
        self.assertEqual((link["payrow"], link["ref"]), ("1", "d01/p1"))
        self.sign(1, "escalate")
        self.peer(1, "return", link["finding"])
        signed = self.store.report(self.case, 2)
        from_second = page_citations(self.store, self.case, 2, "d01", 1, signed["sha256"])
        self.assertEqual((from_second["rev"], from_second["basis"]), (2, signed["sha256"]))
        self.assertEqual((from_second["source_rev"], from_second["source_basis"]), (1, first["sha256"]))
        self.assertEqual(from_second["groups"], data["groups"])
