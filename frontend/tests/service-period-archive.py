"""Recompute CK006 from the submitted fee dates and the original PDFs in a Chrome download."""

from datetime import date
from hashlib import sha256
import json
from pathlib import Path
import sys
from zipfile import ZipFile

import pypdfium2 as pdfium


def printed_contracts(archive, graph):
    contracts = {}
    for doc in graph["documents"]:
        data = archive.read("originals/" + doc["id"] + ".pdf")
        assert sha256(data).hexdigest() == doc["sha256"]
        with pdfium.PdfDocument(data) as pdf:
            page = pdf[0]
            text = page.get_textpage().get_text_bounded().splitlines()
        if not any(line.endswith("合同") for line in text):
            continue
        fields = dict(line.split("：", 1) for line in text if "：" in line)
        key = fields["合同编号"], fields["采购方"], fields["供应方"]
        assert key not in contracts, key
        contracts[key] = doc["id"], fields, text
    return contracts


def day(value):
    return date.fromisoformat(value.replace(".", "-"))


def compare(fee, fields):
    intervals = {}
    for kind, label in (("service", "服务周期"), ("validity", "合同有效期")):
        if label in fields:
            start, end = fields[label].split(" — ")
            intervals[kind] = day(start), day(end)
    if not intervals:
        intervals["validity"] = None, day(fields["合同有效期至"])
    offsets = {kind: {} for kind in intervals}
    if not (fee.get("service_start") and fee.get("service_end")):
        return "missing", offsets
    first, last = day(fee["service_start"]), day(fee["service_end"])
    for kind, (left, right) in intervals.items():
        if left is None or right is None:
            return "missing", offsets
        if first < left:
            offsets[kind]["days_before"] = (left - first).days
        if last > right:
            offsets[kind]["days_after"] = (last - right).days
    return ("risk" if any(offsets.values()) else "ok"), offsets


def verify(path, basis, note, return_note):
    with ZipFile(path) as archive:
        raw = archive.read("report.json")
        assert sha256(raw).hexdigest() == basis
        report = json.loads(raw)
        journal = json.loads(archive.read("journal.json"))
        log_raw = archive.read("review/entries.json")
        log = json.loads(log_raw)
        graph = report["graph"]
        request = journal["payment_request"]
        assert request == graph["payment_request"]
        rev = log["rev"]
        assert log["sha256"] == basis and log["case_id"] == journal["id"] == report["case_id"]
        assert path.name.endswith(f"-R{rev}.zip")
        contracts = printed_contracts(archive, graph)
        assert len(contracts) == 5
        issued = {f["service_period"]["expense"]: f for f in report["findings"] if f["rule"] == "F10"}
        actual = {}
        for i, row in enumerate(request["recipients"], 1):
            doc, fields, lines = contracts[row["reference"], request["payer"], row["name"]]
            for j, fee in enumerate(row["expenses"], 1):
                key = f"payment/expense/{i}/{j}"
                f = issued[key]
                actual[key], offsets = compare(fee, fields)
                assert (f["status"], f["service_period"]["contract"]) == (actual[key], doc)
                saved = {span["kind"]: {k: span[k] for k in ("days_before", "days_after") if k in span}
                         for span in f["service_period"]["ranges"]}
                assert saved == offsets, (key, saved, offsets)
                for span in f["service_period"]["ranges"]:
                    for ref in span["refs"]:
                        fact = next(item for item in graph["facts"] if item["id"] == ref)
                        assert fact["doc"] == doc and fact["id"] in f["evidence"]
                        number = fact["source_line"]["number"]
                        assert lines[number - 1] == fact["quote"] == fact["source_line"]["text"]
                        assert fact["value"] == fact["quote"].split("：", 1)[1]
        assert actual.keys() == issued.keys()
        review, = log["entries"]
        receipt, = review["sources"]
        late = issued["payment/expense/1/2"]
        assert (review["action"], review["note"], review["finding"]) == ("review", note, late["id"])
        assert receipt["ref"] in late["evidence"] and receipt["field"] == "contract_service_range"
        assert receipt["quote"] == "服务周期：2026.11.01 — 2027.10.31"
        assert receipt["source_sha256"] == sha256(archive.read("originals/" + receipt["doc"] + ".pdf")).hexdigest()
        decision = [d for d in journal["decisions"] if d["rev"] == rev]
        if rev == 2:
            signed, = decision
            assert signed["decision"] == "return" and signed["note"] == return_note
            assert signed["review_log_hash"] == sha256(log_raw).hexdigest()
        else:
            assert rev == 1 and not decision
        print(f"R{rev} · 五条费用逐一从 PDF 原件复算", " / ".join(actual.values()))


if __name__ == "__main__":
    verify(Path(sys.argv[1]), *sys.argv[2:])
