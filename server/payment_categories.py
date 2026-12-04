"""Reconcile an expense's declaration with the company's published invoice-item mapping."""

from collections import Counter, defaultdict
import hashlib
import json
import unicodedata

import payment_expenses as expenses
from payment_identity import literal
from protocol import canonical

KEY = "expense_category_policy"
FORMAT = "company-expense-categories/1"
SINCE = "2026.12.04.03"
ALL_RECIPIENTS_SINCE = "2026.12.04.04"
RULE = ("费用类型准确性", "按本企业发布的归类表，逐项核对已定位的票面项目和提单费用类别。同名多行、票据归属或企业规则不清时交由人工核验。")


def requested(request):
    return bool(request and (request.get("application", {}).get("category") or
                             any(t.get("category") for r in request["recipients"] for t in r.get("expenses",[]))))


def applicable(request, policy, version):
    if requested(request):
        return True
    if not request or not policy or not policy["entries"]:
        return False
    return not version or version >= ALL_RECIPIENTS_SINCE or any(row.get("expenses") for row in request["recipients"])


def clean_entries(rows):
    if not isinstance(rows, list) or len(rows) > 250:
        raise ValueError("每版费用归类表最多可填写 250 项。")
    result, seen = [], set()
    for row in rows:
        if not isinstance(row, dict) or row.keys() != {"item", "category"}:
            raise ValueError("每行须填写票面项目原文和应归费用类别。")
        entry = {}
        for key in ("item", "category"):
            value = row[key]
            if (not isinstance(value, str) or not 1 <= len(value.strip()) <= 120 or
                    any(unicodedata.category(c).startswith("C") or c in "\u2028\u2029" for c in value.strip())):
                raise ValueError("项目原文和类别须为 1 至 120 字的单行文字。")
            entry[key] = value.strip()
        item = literal(entry["item"])
        if item in seen:
            raise ValueError(f"票面项目「{entry['item']}」重复，请保留唯一的归类。")
        seen.add(item)
        result.append(entry)
    return sorted(result, key=lambda row: literal(row["item"]))


def snapshot(workspace, revision=0, entries=None, publisher=None, published_at=None):
    body = {"format":FORMAT, "workspace":workspace, "revision":revision, "entries":entries or [],
            "publisher":publisher, "published_at":published_at}
    return {**body, "sha256":hashlib.sha256(canonical(body).encode()).hexdigest()}


def validate(policy):
    workspace, revision = policy["workspace"], policy["revision"]
    if not isinstance(workspace, str) or not workspace or type(revision) is not int or revision < 0:
        raise ValueError("费用归类表的企业或版本无效。")
    expected = snapshot(workspace)
    if revision:
        publisher = policy["publisher"]
        if (not isinstance(publisher, dict) or publisher.keys() != {"id", "name"} or
                not all(isinstance(v,str) and v for v in publisher.values()) or not policy["published_at"]):
            raise ValueError("费用归类表缺少发布人或发布时间。")
        expected = snapshot(workspace, revision, clean_entries(policy["entries"]), publisher, policy["published_at"])
    if canonical(policy) != canonical(expected):
        raise ValueError("费用归类表原文、版本或摘要不一致。")


def published(db, workspace, revision=None):
    if revision == 0:
        return snapshot(workspace)
    query = "SELECT revision,content FROM expense_category_policies WHERE workspace=?"
    if revision is None:
        row = db.execute(query + " ORDER BY revision DESC LIMIT 1", (workspace,)).fetchone()
    else:
        row = db.execute(query + " AND revision=?", (workspace,revision)).fetchone()
        if row is None:
            raise ValueError("找不到出具时引用的企业费用归类表。")
    policy = json.loads(row["content"]) if row else snapshot(workspace)
    validate(policy)
    if policy["workspace"] != workspace or row and policy["revision"] != row["revision"]:
        raise ValueError("费用归类表与发布企业或版本不一致。")
    return policy


def publish(db, workspace, base, entries, publisher, now):
    from config import CaseError

    if type(base) is not int or base < 0:
        raise CaseError("请提供编辑时的归类表版本。",400)
    current = published(db, workspace)
    if current["revision"] != base:
        raise CaseError("费用归类表已有新版本，请重新载入后再发布。",409)
    try:
        rows = clean_entries(entries)
    except ValueError as exc:
        raise CaseError(str(exc),400) from exc
    if current["entries"] == rows:
        return current
    policy = snapshot(workspace, base+1, rows, publisher, now)
    db.execute("INSERT INTO expense_category_policies VALUES(?,?,?)", (workspace,base+1,canonical(policy)))
    return policy


def pins(db, case_id, through=None):
    query = "SELECT rev,policy_rev,sha256 FROM case_category_policies WHERE case_id=?"
    args = (case_id,)
    if through is not None:
        query += " AND rev<=?"
        args += (through,)
    rows = [dict(row) for row in db.execute(query + " ORDER BY rev", args)]
    if rows:
        workspace = db.execute("SELECT workspace FROM cases WHERE id=?", (case_id,)).fetchone()[0]
        for row in rows:
            if published(db, workspace, row["policy_rev"])["sha256"] != row["sha256"]:
                raise ValueError("本案出具时的归类表摘要与企业发布记录不符。")
    return rows


def verify_pin(report, workspace, records, revision):
    source_rev = report.get("peer_review",{}).get("source_rev",revision)
    pins_for_report = [row for row in records if row["rev"]==source_rev]
    policy = report["graph"].get(KEY)
    if policy is None and not pins_for_report:
        return
    if policy is None or policy["workspace"] != workspace or pins_for_report != [
            {"rev":source_rev,"policy_rev":policy["revision"],"sha256":policy["sha256"]}]:
        raise ValueError("费用归类表的发布企业、版本或摘要与出具本版时的登记不一致。")


def original(item, project_check, pages, facts, uses):
    _, state, _, refs, scope = project_check
    if state != "ok" or len(scope) != 1:
        return None, "票号、购销双方或项目原文尚未唯一对应。"
    key = literal(item["description"])
    if uses[literal(item.get("invoice_id","")),key] != 1:
        return None, "同一票号及项目名称关联了多条申报费用，请核实分摊。"
    invoice = pages[scope[0]]
    matches = [(p,r) for p in invoice for r in p["lines"] if expenses.read_row(r)[0] == key]
    if len(matches) == 1 and all(p["readable"] for p in invoice):
        page,row = matches[0]
        return {"kind":"line","doc":page["doc"],"page":page["page"],**row}, ""
    if matches:
        return None, "票面同名项目重复或有待核原页。"
    subjects = [facts[ref] for ref in refs if ref in facts and facts[ref]["field"]=="subject"
                and expenses.printed_field(facts[ref]) and literal(facts[ref]["value"])==key]
    if len(subjects)==1 and (all(p["readable"] for p in invoice) or
                             len(invoice)==1 and subjects[0]["status"]=="confirmed"):
        fact = subjects[0]
        return {"kind":"fact","ref":fact["id"],"doc":fact["doc"],"page":fact["page"],"quote":fact["quote"]}, ""
    return None, "需要可定位的发票项目原行或已核图的项目字段。"


def issued(graph, project_checks=None):
    policy = graph.get(KEY)
    if policy is None:
        return []
    request = graph["payment_request"]
    header = request.get("application", {}).get("category")
    recipients = request["recipients"]
    if not (policy["entries"] or header or any(t.get("category") for r in recipients for t in r.get("expenses",[]))):
        return []
    checks = expenses.issued(graph) if project_checks is None else project_checks
    project = {ref:f for f in checks if f[0]=="F08" for ref in f[3] if ref.startswith("payment/expense/")}
    mapping = {literal(row["item"]):row for row in policy["entries"]}
    uses = Counter((literal(t.get("invoice_id","")),literal(t["description"])) for r in recipients for t in r.get("expenses",[]))
    facts = {f["id"]:f for f in graph["facts"]}
    pages = defaultdict(list)
    for page in graph.get(expenses.SOURCE_KEY,{}).get("pages",[]):
        pages[page["unit"]].append(page)
    findings = []
    for i, row in enumerate(recipients, 1):
        parent = f"payment/recipient/{i}"
        for j, item in enumerate(row.get("expenses") or [{}], 1):
            fee = expenses.expense_id(i,j) if item else None
            value = item.get("category") or header
            origin, expected, state = None, None, "missing"
            refs, scope = [parent], []
            reason = "请拆分本收款行的费用项目并关联票号。"
            if fee:
                check = project[fee]
                origin, reason = original(item, check, pages, facts, uses)
                refs, scope = list(check[3]), list(check[4])
                if origin:
                    expected = mapping.get(literal(item["description"]))
                    if not expected:
                        reason = "企业归类表尚未收录该票面项目。"
                    elif not value:
                        reason = "该项缺少申报费用类别。"
                    elif literal(value) == literal(expected["category"]):
                        state, reason = "ok", "申报类别与本企业归类一致。"
                    else:
                        state, reason = "risk", "申报类别与本企业归类不同，请复核。"
            data = {"recipient":parent,"expense":fee,"declared":value,
                    "declared_from":"expense" if item.get("category") else "application" if header else None,
                    "origin":origin,"mapping":expected,"revision":policy["revision"],"sha256":policy["sha256"]}
            findings.append({"rule":"F12","status":state,"detail":reason,"evidence":refs,"scope":scope,"fee_category":data})
    return findings


def verify(graph, findings, version):
    expected = applicable(graph.get("payment_request"), graph.get(KEY), version) and (version or SINCE) >= SINCE
    if (KEY in graph) != expected:
        raise ValueError("费用类别检查与该版付款申请或企业归类表不一致。")
    if expected:
        validate(graph[KEY])
    if findings is not None:
        actual = [{k:f.get(k) for k in ("rule","status","detail","evidence","scope","fee_category")} for f in findings if f["rule"]=="F12"]
        if canonical(actual) != canonical(issued(graph)):
            raise ValueError("费用类别结论与申报费用、票面原行或企业归类不一致。")
