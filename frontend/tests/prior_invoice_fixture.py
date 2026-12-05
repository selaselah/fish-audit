"""Prepare a previous signed edition in the same disposable company as the browser scenario."""
from io import BytesIO
import json
from uuid import uuid4


def signed_parent(store, worker, prefix, headers, auditor, second, second_headers, request, materials, *, approve=False):
    files = [(BytesIO(raw), name) for name, raw, _, _, _ in materials]
    data = {"title": "前案 · 现场服务结算", "submitter_department": "运营", "payment_request": json.dumps(request), "files":files}
    local = prefix == "/api"
    if local:
        data["submitter_name"] = "前案经办人"
    submitted = auditor.post(prefix + "/payment-requests", data=data, headers=headers)
    assert submitted.status_code == 202, submitted.json
    prior = submitted.json["id"]
    worker.run(store.claim())
    path = prefix + "/cases/" + prior
    original = auditor.get(path + "/reports/1").json
    signer = {"reviewer":"初核财务"} if local else {}
    if approve:
        for finding in original["report"]["findings"]:
            if finding["status"] == "ok":
                continue
            record = auditor.post(path + "/reports/1/review-log", headers=headers, json={
                "sha256": original["sha256"], "key": uuid4().hex, "finding": finding["id"], "expected": 0,
                "action": "review", "note": "前案财务已核对该项合成材料。", **signer})
            assert record.status_code == 201, record.json
    response = auditor.post(path + "/signoff", headers=headers, json={
        "rev":1,"decision":"escalate","note":"请第二位财务核对验收资料。",**signer})
    assert response.status_code == 200, response.json
    pin, = store.detail(prior)["referrals"]
    check = next(f["id"] for f in original["report"]["findings"] if f["status"] != "ok")
    reviewer = {"reviewer":"复核财务"} if local else {}
    outcome = second.post(path + "/peer-review", headers=second_headers, json={
        **{k:pin[k] for k in ("rev","report_hash","signoff_hash")}, "decision":"approve" if approve else "return","findings":[check],
        "note":"前案经办已说明服务范围，复核本版资料后同意签收。" if approve else "补交现场服务验收记录后再核。", **reviewer})
    assert outcome.status_code == 200, outcome.json
    return prior
