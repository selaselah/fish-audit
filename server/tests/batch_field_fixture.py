"""One supplier invoice supports two of three submitted expenses."""

from supplier_receipt_fixture import EXTRA
import test_payment_batch as batch


FIRST = "会场布置费"


def application():
    request = batch.application()
    a, b = request["expense_lines"][0]["allocations"]
    request["expense_lines"].insert(0, {"description": FIRST, "amount": "600",
                                       "allocations": [{**a, "amount": "600"}]})
    request["expense_lines"].append({"description": EXTRA, "amount": "800",
                                     "allocations": [{**b, "amount": "800"}]})
    request["total"] = "6400"
    return request


def materials(*,misread=True,equipment_price="800.00"):
    documents = []
    for i, (name, number) in enumerate(zip(batch.PARTIES, batch.NUMBERS)):
        _, reading = batch.invoice(name, number, "0")
        entries = [(FIRST, "600.00"), (batch.PROJECT, "3000.00")] if i == 0 else [(batch.PROJECT, "2000.00"), (EXTRA, equipment_price)]
        lines = ["项目名称 | 数量 | 含税金额（人民币元）", *(f"{desc} | 1 项 | {value}" for desc, value in entries)]
        raw = batch.original([*reading["facts"], *({"quote": text} for text in lines)], False)
        if i == 1 and misread:
            model_number = next(f for f in reading["facts"] if f["field"] == "invoice_id")
            model_number.update(value="0" + number, quote="发票号码：0" + number)
        targets = [{"expense": 2, "allocation": i + 1}, {"expense": 3 if i else 1}]
        documents.append((name + "发票.pdf", raw, reading, "invoice", targets))
    return documents
