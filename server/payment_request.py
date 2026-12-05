"""The submitted instruction and its recipients are distinct from evidence extracted from attachments."""

import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from datetime import date
from decimal import Decimal

import payment_identity
import payment_batch
import payment_roster
import payment_expense_period
import payment_expenses
import payment_categories
import payment_delivery_scope
import payment_mail
import payment_fee_acceptance
import payment_service_period
import payment_planned_date

PROFILE = "cn-payment-request/v1"
REQUEST = "payment/request"
ATTACHMENT_USES_SINCE = "2026.12.05.01"
ALLOCATION_LINKS_SINCE = "2026.12.05.09"
ATTACHMENT_KINDS = {"contract": "合同", "invoice": "发票", "acceptance": "验收资料", "roster": "具名清单",
                    "voucher": "汇总凭证", "authorization": "收款授权", "combined": "组合资料", "other": "其他凭证"}
SCOPE_FORMAT = "payment-recipient-contract/1"
SCOPE_SINCE = "2026.11.29.16"
ACCOUNT_FORMAT = "payment-declared-accounts/1"
ACCOUNT_SINCE = "2026.11.29.17"
LITERAL_ACCOUNT_SINCE = "2026.11.29.18"
SETTLEMENT_OPINIONS_SINCE = "2026.11.29.20"
SETTLEMENT_RESERVATIONS_SINCE = "2026.11.29.21"
RULES = {
    "F01": ("付款申请分款合计", "一笔申请使用一个付款主体和币种，各收款行金额按分加总后与独立填写的申请总额核对。"),
    "F02": ("收款对象与账户依据", "逐行比对已核原件中的付款主体、收款主体与约定账户。第三方代收需核对其授权依据。"),
    "F03": ("本笔付款的结算依据", "按收款行核对本次金额、合同编号、发票和验收。分期、部分付款和代收金额需有本期依据。"),
    "F04": ("付款前提逐项核实", "合同生效、履约和分期条件须能归属至本次申请的收款行；跨合同或其他付款依据由审核人逐项核实。"),
    "F05": ("不同收款人填报相同账号", "逐行比较本次提单的收款人全称和所填账号。名称不同而账号相同时，核查账户户名及收款授权。"),
    "F06": payment_expense_period.RULE,
    "F10": payment_service_period.RULE,
    "F11": payment_planned_date.RULE,
    "F12": payment_categories.RULE,
    "F13": payment_delivery_scope.RULE,
    "F14": payment_fee_acceptance.RULE,
    "F15": payment_mail.RULE,
    "F16": payment_batch.RULE,
    "F17": payment_roster.RULE,
    **payment_expenses.RULES,
}
MONEY = re.compile(r"(?:0|[1-9][0-9]{0,12})(?:\.[0-9]{1,2})?")
ACCOUNT_NUMBER = re.compile(r"[0-9０-９]+(?:[ 　－-]+[0-9０-９]+)*")
ACCOUNT_LABEL = re.compile(r"^\s*(?:合同约定收款账号|约定收款账号|合同收款账号)\s*[:：]\s*")
PARTIES_AND_ACCOUNT = (*payment_identity.LABELS,"contract_account")
SETTLEMENT_FIELDS = ("contract_id","buyer","seller","total","currency","unit","payment_term","acceptance_result","adjustment")


def amount(value):
    if not isinstance(value, str) or not MONEY.fullmatch(value) or Decimal(value) <= 0:
        raise ValueError("请填写大于零、最多两位小数的付款金额。")
    return format(Decimal(value), ".2f")


def name(value, label, *, required=True):
    if not isinstance(value,str) or not value.strip() and required or len(value.strip())>120:
        raise ValueError(f"请填写有效的{label}，最多 120 字。")
    cleaned=value.strip()
    if any(unicodedata.category(c).startswith("C") or c in "\u2028\u2029" for c in cleaned):
        raise ValueError(f"{label}须为单行文字。")
    return cleaned


def calendar_date(value,label):
    try:
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}",value):
            raise ValueError
        date.fromisoformat(value)
    except ValueError:
        raise ValueError(f"{label}须为有效的年月日。") from None
    return value


def application_details(raw):
    labels={"purpose":"付款事由","category":"费用类别","cost_center":"成本中心","method":"计划结算方式",
            "accrual_ref":"关联预提单号","planned_on":"计划付款日","period_start":"费用期间起日","period_end":"费用期间止日"}
    if not isinstance(raw,dict) or raw.keys()-labels.keys():
        raise ValueError("申请信息含有未知字段或格式不符。")
    details={}
    for key,value in raw.items():
        value=name(value,labels[key],required=False)
        if not value:
            continue
        if key in ("planned_on","period_start","period_end"):
            calendar_date(value,labels[key])
        details[key]=value
    if "period_start" in details and "period_end" in details and details["period_start"]>details["period_end"]:
        raise ValueError("费用期间止日早于起日。")
    return details


def normalize_fee(item):
    if not isinstance(item,dict) or not {"description","amount"}<=item.keys() or item.keys()-{"description","amount","invoice_id","service_start","service_end","category"}:
        raise ValueError("每条费用明细须填写费用项目和金额。")
    line = {"description":name(item["description"],"费用项目"), "amount":amount(item["amount"])}
    number = name(item.get("invoice_id",""),"费用行发票号码",required=False)
    if number:
        line["invoice_id"] = number
    category = name(item.get("category",""),"费用行申报类别",required=False)
    if category:
        line["category"] = category
    for field,label in (("service_start","服务起日"),("service_end","服务止日")):
        value=name(item.get(field,""),label,required=False)
        if value:
            line[field]=calendar_date(value,label)
    if "service_start" in line and "service_end" in line and line["service_start"]>line["service_end"]:
        raise ValueError("费用行的服务止日早于服务起日。")
    return line


def normalize_lines(lines):
    if not isinstance(lines,list) or not 1<=len(lines)<=100:
        raise ValueError("请填写 1 至 100 条费用行。")
    result=[]
    count=0
    for row in lines:
        if not isinstance(row,dict) or "invoice_id" in row:
            raise ValueError("费用行须列明费用项目、金额与收款分配。")
        parts=row.get("allocations")
        if not isinstance(parts,list) or not 1<=len(parts)<=100:
            raise ValueError("每条费用须至少填写一笔收款分配。")
        count+=len(parts)
        if count>100:
            raise ValueError("一笔付款最多填写 100 笔收款分配。")
        line=normalize_fee({k:v for k,v in row.items() if k!="allocations"})
        allocations=[]
        for part in parts:
            if (not isinstance(part,dict) or not {"name","amount"}<=part.keys() or
                    part.keys()-{"name","amount","account","reference","invoice_id"}):
                raise ValueError("每笔收款分配须列明收款人和金额。")
            member={"name":name(part["name"],"收款人"),"amount":amount(part["amount"]),
                    "account":name(part.get("account",""),"收款账号",required=False),
                    "reference":name(part.get("reference",""),"合同编号",required=False)}
            invoice=name(part.get("invoice_id",""),"发票号码",required=False)
            if invoice:
                member["invoice_id"]=invoice
            allocations.append(member)
        result.append({**line,"allocations":allocations})
    return result


def attachment_uses(values, request):
    from config import MAX_FILES
    if not isinstance(values, list) or len(values) > MAX_FILES:
        raise ValueError("材料用途须对应本次提交的原件。")
    counts = ([len(line["allocations"]) for line in request["expense_lines"]] if "expense_lines" in request
              else [1 for row in request["recipients"] for _ in row.get("expenses", ())])
    by_doc = {}
    for use in values:
        if (not isinstance(use, dict) or set(use) != {"doc", "sha256", "kind", "targets"}
                or not isinstance(use["doc"], str) or not re.fullmatch(r"d[0-9]{2,8}", use["doc"])
                or not isinstance(use["sha256"], str) or not re.fullmatch(r"[a-f0-9]{64}", use["sha256"])
                or not isinstance(use["kind"], str) or use["kind"] not in ATTACHMENT_KINDS
                or not isinstance(use["targets"], list) or len(use["targets"]) > 100 or use["doc"] in by_doc):
            raise ValueError("请为每份原件选择一种申报用途和有效的归属。")
        positions = set()
        for target in use["targets"]:
            if not isinstance(target, dict) or set(target) not in ({"expense"}, {"expense", "allocation"}):
                raise ValueError("附件归属须指向本单的费用或收款分配。")
            line, part = target["expense"], target.get("allocation", 0)
            if (type(line) is not int or not 1 <= line <= len(counts) or type(part) is not int
                    or "allocation" in target and not 1 <= part <= counts[line-1] or (line, part) in positions):
                raise ValueError("附件引用了重复或不存在的费用或收款分配。")
            positions.add((line, part))
        if any(part and (line, 0) in positions for line, part in positions):
            raise ValueError("同一条费用请选择整条费用或其中的收款分配。")
        targets = [{"expense": line, **({"allocation": part} if part else {})} for line, part in sorted(positions)]
        by_doc[use["doc"]] = {**use, "targets": targets}
    return [by_doc[doc] for doc in sorted(by_doc)]


def check_attachment_uses(request, documents):
    if request and request.get("attachment_uses"):
        digests = {d["id"]: d["sha256"] for d in documents}
        if any(digests.get(u["doc"]) != u["sha256"] for u in request["attachment_uses"]):
            raise ValueError("申报用途所指的附件与本次提交的原件摘要不符。")


def retained_attachment_uses(previous, current, retained):
    if not previous or previous["payer"] != current["payer"] or not previous.get("attachment_uses"):
        return []
    remap = {r["parent_doc"]: r["doc"] for r in retained}
    same = (previous.get("expense_lines") == current.get("expense_lines") and previous["recipients"] == current["recipients"])
    return [{**u, "doc": remap[u["doc"]]} for u in previous["attachment_uses"]
            if u["doc"] in remap and (same or not u["targets"])]


def allocation_links(value, request):
    if (not isinstance(value, dict) or set(value) != {"parent","rev","basis","items"}
            or not isinstance(value["parent"], str) or not re.fullmatch(r"[0-9a-f]{32}", value["parent"])
            or type(value["rev"]) is not int or not 1 <= value["rev"] <= 999999999
            or not isinstance(value["basis"], str) or not re.fullmatch(r"[0-9a-f]{64}", value["basis"])
            or not isinstance(value["items"], list) or not 1 <= len(value["items"]) <= 100):
        raise ValueError("补件分配须引用已签收的退回版本。")
    addresses = payment_batch.allocation_addresses(request)
    rows, taken = {}, set()
    for row in value["items"]:
        if (not isinstance(row, dict) or set(row) != {"previous","expense","allocation"}
                or not isinstance(row["previous"], str) or not re.fullmatch(r"payment/expense/[1-9][0-9]{0,2}/[1-9][0-9]{0,2}", row["previous"])
                or type(row["expense"]) is not int or type(row["allocation"]) is not int):
            raise ValueError("请为退回的分配选择本次费用和收款分配。")
        address = row["expense"], row["allocation"]
        if address not in addresses or address in taken or row["previous"] in rows:
            raise ValueError("同一分配只能对应一次，请选择本单中有效的收款分配。")
        rows[row["previous"]] = dict(row)
        taken.add(address)
    return {**value, "items": sorted(rows.values(), key=lambda row: (row["expense"], row["allocation"]))}


def normalize(raw):
    if (not isinstance(raw,dict) or not {"payer","currency","total"}<=raw.keys()
            or not raw.keys() & {"recipients","expense_lines"} or raw.keys()-{"payer","currency","total","recipients","expense_lines","payment_type","scope","application","attachment_uses","allocation_links"}):
        raise ValueError("一笔付款申请须填写一个付款主体、币种、总额和收款明细。")
    if raw["currency"]!="CNY":
        raise ValueError("当前支持人民币付款申请。")
    lines=None
    if "expense_lines" in raw:
        lines=normalize_lines(raw["expense_lines"])
        rows,_=payment_batch.distribute(lines)
        if "recipients" in raw and raw["recipients"]!=rows:
            raise ValueError("收款汇总与费用行申报的收款分配不一致。")
    else:
        rows=raw["recipients"]
    if not isinstance(rows,list) or not 1<=len(rows)<=100:
        raise ValueError("请填写 1 至 100 行收款明细。")
    recipients=[]
    for row in rows:
        if not isinstance(row,dict) or not {"name","amount"}<=row.keys() or row.keys()-{"name","amount","account","reference","expenses"}:
            raise ValueError("每行须填写收款人和本次付款金额。")
        recipients.append({"name":name(row["name"],"收款人"),"amount":amount(row["amount"]),
                           "account":name(row.get("account",""),"收款账号",required=False),
                           "reference":name(row.get("reference",""),"合同编号",required=False)})
        items = row.get("expenses", [])
        if not isinstance(items,list) or len(items)>100:
            raise ValueError("单个收款行最多填写 100 条费用明细。")
        if items:
            recipients[-1]["expenses"] = [normalize_fee(item) for item in items]
    if sum(len(r.get("expenses",[])) for r in recipients)>100:
        raise ValueError("一笔付款最多填写 100 条费用明细。")
    from config import PROFILES, PROFILE as PURCHASE
    scope=raw.get("scope",PURCHASE)
    if not isinstance(scope,str) or scope==PROFILE or scope not in PROFILES:
        raise ValueError("请选择付款依据的核对范围。")
    request={"payer":name(raw["payer"],"付款主体"),"currency":"CNY","total":amount(raw["total"]),"recipients":recipients,"scope":scope}
    kind=payment_batch.payment_type(recipients)
    if "payment_type" in raw and raw["payment_type"]!=kind:
        raise ValueError("付款单类型与提单所列收款人不符。")
    if lines is not None:
        request["expense_lines"]=lines
        request["payment_type"]=kind
    if "attachment_uses" in raw:
        uses = attachment_uses(raw["attachment_uses"], request)
        if uses:
            request["attachment_uses"] = uses
    if "allocation_links" in raw:
        request["allocation_links"] = allocation_links(raw["allocation_links"], request)
    details=application_details(raw.get("application",{}))
    if details:
        request["application"]=details
    return request


def checksum(request):
    data=json.dumps(request,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()
    return hashlib.sha256(data).hexdigest()


def allocated(request):
    return sum((Decimal(row["amount"]) for row in request["recipients"]),Decimal("0.00"))


def balanced(request):
    return allocated(request)==Decimal(request["total"])


def recipient_id(index):
    return f"payment/recipient/{index}"


def shared_accounts(request, name_key=payment_identity.literal):
    rows = request["recipients"]
    by_number = defaultdict(list)
    for index, row in enumerate(rows, 1):
        number = account_key(row["account"])
        if number:
            by_number[number].append(index)
    return [(number[-4:], indexes) for number, indexes in by_number.items()
            if len({name_key(rows[i-1]["name"]) for i in indexes}) > 1]


def shared_account_edges(groups):
    edges = []
    for _, indexes in groups:
        first = recipient_id(indexes[0])
        for index in indexes[1:]:
            other = recipient_id(index)
            edges.append({"from":first, "to":other, "type":"payment_shared_account", "evidence":[first, other]})
    return edges


def shared_account_finding(suffix, indexes):
    lines = "、".join(map(str, indexes))
    detail = f"第 {lines} 行填报同一账号（尾号 {suffix}），涉及多个收款人名称。请核对账户户名及本笔付款的收款授权。"
    return "risk", detail, [recipient_id(i) for i in indexes]


def entries(request):
    nodes=[{"id":REQUEST,"type":"payment_request","label":request["payer"],"total":request["total"],"currency":request["currency"]}]
    edges=[]
    for index,row in enumerate(request["recipients"],1):
        ident=recipient_id(index)
        nodes.append({"id":ident,"type":"payment_recipient","label":row["name"],"amount":row["amount"],"line":index})
        edges.append({"from":REQUEST,"to":ident,"type":"allocates_payment","evidence":[REQUEST,ident]})
        if "expense_lines" in request:
            continue
        for number,item in enumerate(row.get("expenses",[]),1):
            ref=payment_expenses.expense_id(index,number)
            nodes.append({"id":ref,"type":"payment_expense","label":item["description"],"amount":item["amount"],"recipient":index,"line":number,
                          **{k:item[k] for k in ("service_start","service_end","category") if k in item}})
            edges.append({"from":ident,"to":ref,"type":"itemizes_payment","evidence":[ident,ref]})
    if "expense_lines" in request:
        additional,links=payment_batch.entries(request)
        nodes.extend(additional)
        edges.extend(links)
    return nodes,edges


def contracts_for(contracts, value, payer, row):
    return [unit for unit in contracts
            if value(unit,"buyer")==key(payer) and value(unit,"seller")==key(row["name"]) and
            (not row["reference"] or value(unit,"contract_id")==key(row["reference"]))]


def legacy_contract_links(graph, request):
    contracts=graph["documents_by_kind"].get("contract",[])
    by_field=defaultdict(list)
    for fact in graph["facts"]:
        unit=fact.get("unit") or fact.get("doc")
        if unit in contracts and fact["field"] in ("buyer","seller","contract_id") and fact["status"] in ("anchored","confirmed"):
            by_field[unit,fact["field"]].append(fact)

    def value(unit,field):
        values={key(f["value"]) for f in by_field[unit,field]}
        return next(iter(values)) if len(values)==1 else ""

    links=[]
    for number,row in enumerate(request["recipients"],1):
        matches=contracts_for(contracts,value,request["payer"],row)
        if len(matches)==1:
            contract=matches[0]
            fields=("buyer","seller","contract_id") if row["reference"] else ("buyer","seller")
            citations=[f["id"] for field in fields for f in by_field[contract,field]]
            recipient=recipient_id(number)
            links.append({"from":recipient,"to":contract,"type":"payment_contract_basis","evidence":[recipient,*citations]})
    return links


def contract_links(graph, request, identities):
    contracts = graph["documents_by_kind"].get("contract", [])
    links = []
    for index, row in enumerate(request["recipients"], 1):
        matches, _ = identities.resolve(contracts, request["payer"], row["name"], row["reference"])
        if len(matches) == 1:
            contract = matches[0]
            fields = payment_identity.LABELS if row["reference"] else ("buyer", "seller")
            citations = [ref for field in fields for ref in identities.refs[contract, field]]
            recipient = recipient_id(index)
            links.append({"from":recipient, "to":contract, "type":"payment_contract_basis", "evidence":[recipient, *citations]})
    return links


def attach(graph,request,read_text=None,*,version=None,category_policy=None,read_layout=None,read_original=None):
    check_attachment_uses(request, graph.get("documents", ()))
    graph["payment_request"]=request
    graph["payment_request_sha256"]=checksum(request)
    nodes,edges=entries(request)
    graph["nodes"].extend(nodes)
    graph["edges"].extend(edges)
    graph["payment_contract_scope"]=payment_identity.FORMAT
    graph["edges"].extend(contract_links(graph,request,payment_identity.PaymentIdentities(graph)))
    graph["payment_account_comparison"]=ACCOUNT_FORMAT
    graph["edges"].extend(shared_account_edges(shared_accounts(request)))
    if payment_roster.requested(request) and (not version or version >= payment_roster.SINCE):
        word = payment_roster.word_reviews(graph, read_original)
        graph[payment_roster.KEY] = payment_roster.sources(graph, read_text, read_layout, word)
    if any(row.get("expenses") for row in request["recipients"]):
        graph[payment_expenses.SOURCE_KEY] = payment_expenses.sources(graph,read_text)
    if payment_categories.applicable(request,category_policy,version) and (version is None or version>=payment_categories.SINCE):
        graph[payment_categories.KEY] = category_policy if category_policy is not None else payment_categories.snapshot("local")
    if payment_delivery_scope.requested(request) and (version is None or version>=payment_delivery_scope.SINCE):
        graph[payment_delivery_scope.KEY]=payment_delivery_scope.sources(graph,read_text,read_layout)
    if payment_fee_acceptance.requested(request) and (version is None or version>=payment_fee_acceptance.SINCE):
        graph[payment_fee_acceptance.KEY]=payment_fee_acceptance.sources(graph,read_text,read_layout,version)
    if payment_expense_period.requested(request):
        graph[payment_expense_period.KEY]=payment_expense_period.sources(graph,read_text)
    if payment_planned_date.requested(request) and (version is None or version>=payment_planned_date.SINCE):
        graph[payment_planned_date.KEY]=payment_planned_date.sources(graph,read_text)
    if payment_service_period.requested(request):
        graph[payment_service_period.KEY]=payment_service_period.sources(graph,read_text)


def verify(graph,request,version="",*,signing=False,findings=None,read_text=None,read_layout=None):
    payment_roster.verify(graph,findings,version,read_text,read_layout)
    payment_categories.verify(graph,findings,version)
    payment_delivery_scope.verify(graph,findings,version,read_text)
    payment_fee_acceptance.verify(graph,findings,version,read_text)
    if signing:
        payment_fee_acceptance.check_legacy_approval(graph,findings)
    payment_planned_date.verify(graph,findings,version,read_text)
    if request!=graph.get("payment_request"):
        raise ValueError("签收所据付款申请与提单原记录不一致。")
    nodes=[n for n in graph["nodes"] if n["type"] in {"payment_request","payment_recipient","payment_expense"} | payment_batch.NODE_TYPES]
    edges=[e for e in graph["edges"] if e["type"] in {"allocates_payment","itemizes_payment"} | payment_batch.EDGE_TYPES]
    links=[edge for edge in graph["edges"] if edge["type"]=="payment_contract_basis"]
    shared=[e for e in graph["edges"] if e["type"]=="payment_shared_account"]
    issued=[f for f in (findings or []) if f["rule"]=="F05"]
    if request is None:
        payment_service_period.verify(graph,findings,version,read_text=read_text)
        if (nodes or edges or shared or issued or links or any(f["rule"] in ("F06","F16",*payment_expenses.RULES) for f in findings or []) or
                any(k in graph for k in ("payment_request_sha256","payment_account_comparison","payment_contract_scope",payment_expense_period.KEY,payment_expenses.SOURCE_KEY))):
            raise ValueError("付款节点缺少提单原记录。")
        return
    if version and version<payment_batch.SINCE and "expense_lines" in request:
        raise ValueError("所选规则版本无法核对费用行的收款分配。")
    if version and version < ATTACHMENT_USES_SINCE and "attachment_uses" in request:
        raise ValueError("所选底稿版本未支持付款附件用途申报。")
    if version and version < ALLOCATION_LINKS_SINCE and "allocation_links" in request:
        raise ValueError("所选底稿版本未支持补件分配对应。")
    if normalize(request)!=request or checksum(request)!=graph.get("payment_request_sha256") or entries(request)!=(nodes,edges):
        raise ValueError("付款申请、收款行或其摘要与所据记录不一致。")
    check_attachment_uses(request, graph.get("documents", ()))
    if findings is not None:
        actual=[(f["rule"],f["status"],f["detail"],f["evidence"],f["scope"]) for f in findings if f["rule"]=="F16"]
        if actual!=list(payment_batch.checks(request)):
            raise ValueError("费用行收款分配检查与原始申报不符。")
        if signing and any(row[1]!="ok" for row in actual):
            raise ValueError("费用行金额与收款分配合计不符，请退回更正。")
        if signing and payment_batch.approval_holds(request,findings,version):
            raise ValueError("批量付款的收款分配仍有已查明的问题，请整单退回补件。")
    payment_expenses.verify_sources(graph,read_text)
    if findings is not None:
        archived=[(f["rule"],f["status"],f["detail"],f["evidence"],f["scope"]) for f in findings if f["rule"] in payment_expenses.RULES]
        amount_version=version or next((f.get("version","") for f in findings if f["rule"]=="F09"),"")
        shared_rows={} if amount_version>=payment_expenses.SHARED_ROW_SINCE else None
        if archived!=payment_expenses.issued(graph,shared_rows):
            raise ValueError("费用行的核对结果或所引凭证与本版不一致。")
        for finding in findings:
            shared_row=payment_expenses.shared_finding_row(shared_rows,finding["rule"],finding["evidence"])
            if finding.get("shared_invoice")!=shared_row:
                raise ValueError("共用票面行、关联分配或合计与原始申报不一致。")
        if signing and shared_rows is None and payment_batch.payment_type(request["recipients"])=="batch":
            legacy_shares={}
            payment_expenses.issued(graph,legacy_shares)
            if any(Decimal(s["difference"])>0 for s in legacy_shares.values()):
                raise ValueError("旧版未列出多笔分配合计超出票面的差额，请重新执行付款审核后整单处理。")
    if signing and any(r.get("expenses") and payment_expenses.split_total(r["expenses"])!=Decimal(r["amount"]) for r in request["recipients"]):
        raise ValueError("费用明细合计与对应收款行金额不符，请退回更正。")
    scope=graph.get("payment_contract_scope")
    strict=version>=payment_identity.SINCE if version else scope==payment_identity.FORMAT
    identities=payment_identity.PaymentIdentities(graph) if strict or signing or payment_expense_period.requested(request) else None
    if strict or signing:
        literal_links=contract_links(graph,request,identities)
    if version>=SCOPE_SINCE or "payment_contract_scope" in graph or links:
        expected_scope=payment_identity.FORMAT if strict else SCOPE_FORMAT
        expected_links=literal_links if strict else legacy_contract_links(graph,request)
        if scope!=expected_scope or links!=expected_links:
            raise ValueError("合同与各收款行的归属及所引原件不一致。")
        if signing and not strict and links!=literal_links:
            raise ValueError("旧版合同归属与主体或合同号原文不一致，请重新执行付款审核。")
    elif signing and len(graph["documents_by_kind"].get("contract",[]))==1 and len(literal_links)<len(request["recipients"]):
        raise ValueError("旧版底稿未逐行区分该合同适用的收款人，请重新执行付款审核。")
    groups=shared_accounts(request, payment_identity.literal if strict else key)
    if signing and not strict and groups!=shared_accounts(request):
        raise ValueError("旧版相同账号的收款人名称与提单原字不一致，请重新执行付款审核。")
    if version>=ACCOUNT_SINCE or "payment_account_comparison" in graph or shared or issued:
        if graph.get("payment_account_comparison")!=ACCOUNT_FORMAT or shared!=shared_account_edges(groups):
            raise ValueError("收款账号比对关系与本版原始付款行不一致。")
        if findings is not None:
            expected=[(*shared_account_finding(suffix, rows), []) for suffix, rows in groups]
            saved=[(f["status"],f["detail"],f["evidence"],f["scope"]) for f in issued]
            if saved!=expected:
                raise ValueError("共用账号风险或所引付款行与提单原记录不一致。")
    elif signing and groups:
        raise ValueError("该付款申请中不同收款人填报了相同账号，请重新执行审核后核对账户归属。")
    payment_expense_period.verify(graph,findings,version,identities,signing=signing,read_text=read_text)
    payment_service_period.verify(graph,findings,version,read_text=read_text)
    if findings is not None:
        if not strict and (version>=LITERAL_ACCOUNT_SINCE or signing):
            verify_contract_accounts(graph,request,findings,version,read_text)
        if strict or signing:
            verify_row_basis(graph,findings,read_text,identities,version,legacy=not strict,signing=signing)


def key(value):
    return unicodedata.normalize("NFKC",value).strip()


def account_key(value):
    if not ACCOUNT_NUMBER.fullmatch(value):
        return None
    digits=re.sub(r"[ -]","",key(value))
    return digits if re.fullmatch(r"[0-9]{6,34}",digits) else None


def printed_account(fact):
    number = account_key(fact["value"])
    source = fact.get("source_line")
    if not number or (fact.get("status") == "anchored" and not source):
        return None
    if fact.get("status") == "confirmed" and (fact.get("attestation") or {}).get("decision") != "confirm":
        return None
    lines = [fact["quote"]]
    if source:
        lines.append(source["text"])
    for line in lines:
        raw = ACCOUNT_LABEL.sub("",line.strip(),count=1).rstrip("。;；").strip()
        if account_key(raw) != number:
            return None
    return number


def account_finding(graph, linked, index, row, contracts, review_refs=()):
    ref=recipient_id(index)
    prefix=f"第 {index} 行 · {row['name']} · {Decimal(row['amount']):,.2f} 元。"
    refs=[REQUEST,ref,*dict.fromkeys(f["id"] for u in contracts for field in PARTIES_AND_ACCOUNT for f in linked[u,field])]
    if len(contracts)!=1:
        if review_refs:
            return "missing",prefix+"未能唯一对应本行与合同。请逐字核对所引原件的付款主体、收款人和合同编号。",[*refs,*review_refs],contracts
        return "missing",prefix+"未唯一定位双方及本行收款依据；代收、分付或报销需另核原件。",refs,contracts
    unit=contracts[0]
    entries=linked[unit,"contract_account"]
    printed={printed_account(f) for f in entries}
    cited={f["id"] for f in entries}
    pending=[f["id"] for f in graph.get("facts",[]) if f["field"]=="contract_account" and
             (f.get("unit") or f["doc"])==unit and (f["id"] not in cited or f["status"] not in ("anchored","confirmed"))]
    gaps=[g["id"] for g in graph.get("gaps",[]) if g.get("field")=="contract_account" and
          unit in (g["doc"],f"unit/{g['doc']}/p{g['page']}")]
    declared=account_key(row["account"])
    if pending or gaps or not declared or len(printed)!=1 or None in printed:
        reason="双方名称可定位。请核对提单和合同原件中唯一、完整的收款账号。"
        return "missing",prefix+reason,list(dict.fromkeys([*refs,*pending,*gaps])),contracts
    if declared in printed:
        return "ok",prefix+"双方名称和完整收款账号与约定相符。",refs,contracts
    return "risk",prefix+"申请收款账号与该合同约定账号不同，需核对变更或授权原件。",refs,contracts


def verify_contract_accounts(graph, request, findings, version, read_text):
    issued=[f for f in findings if f["rule"]=="F02"]
    current=version>=LITERAL_ACCOUNT_SINCE
    if not current and not any(f["status"] in ("ok","risk") for f in issued):
        return
    facts={f["id"]:f for f in graph["facts"]}
    linked=defaultdict(list)
    texts={}
    contracts=graph["documents_by_kind"].get("contract",[])
    for edge in graph["edges"]:
        unit,field=edge["from"],edge["type"]
        if field not in PARTIES_AND_ACCOUNT or unit not in contracts:
            continue
        for ref in edge["evidence"]:
            f=facts.get(ref)
            if not f or (f.get("unit") or f["doc"],f["field"])!=(unit,field) or f["status"] not in ("anchored","confirmed"):
                raise ValueError("本行合同账户依据与已核字段不符。")
            if field=="contract_account" and read_text and f.get("source_line"):
                page=(f["doc"],f["page"])
                if page not in texts:
                    texts[page]=(read_text(*page) or "").splitlines()
                line=f["source_line"]
                n=line["number"]
                if type(n) is not int or not 1<=n<=len(texts[page]) or texts[page][n-1]!=line["text"]:
                    raise ValueError("合同收款账号所引原行与本版页文不一致。")
            linked[unit,field].append(f)
    def value(unit,field):
        values={key(f["value"]) for f in linked[unit,field]}
        return next(iter(values)) if len(values)==1 else ""
    by_row={ref:f for f in issued for ref in f["evidence"] if ref.startswith("payment/recipient/")}
    expected=[]
    for i,row in enumerate(request["recipients"],1):
        matches=contracts_for(contracts,value,request["payer"],row)
        result=account_finding(graph,linked,i,row,matches)
        old=by_row.get(recipient_id(i))
        if not current and old and old["status"] in ("ok","risk") and old["status"]!=result[0]:
            raise ValueError("旧版账号结论缺少完整、无歧义的原文依据，请重新执行付款审核。")
        expected.append(result)
    if current and [(f["status"],f["detail"],f["evidence"],f["scope"]) for f in issued]!=expected:
        raise ValueError("收款行的账号比对结果或原件引文与提单、合同不一致。")


def verify_row_basis(graph, findings, read_text, identities, version, *, legacy, signing):
    from controls import FULL_ACCEPTANCE, FULL_TERMS

    issued = [f for f in findings if f["rule"] in ("F02", "F03")]
    if legacy and not any(f["status"] in ("ok","risk") for f in issued):
        return
    facts = {f["id"]:f for f in graph["facts"]}
    fields = {*SETTLEMENT_FIELDS, "contract_account"}
    units = {u for kind in ("contract","invoice","acceptance") for u in graph["documents_by_kind"].get(kind, [])}
    linked = defaultdict(list)
    for edge in graph["edges"]:
        unit, field = edge["from"], edge["type"]
        if field not in fields or unit not in units:
            continue
        for ref in edge["evidence"]:
            f = facts.get(ref)
            if not f or (f.get("unit") or f["doc"], f["field"]) != (unit, field) or f["status"] not in ("anchored","confirmed"):
                raise ValueError("付款依据的图谱关系与所引字段或所属单据不一致。")
            linked[unit,field].append(f)
    if read_text:
        pages = {}
        for f in facts.values():
            line = f.get("source_line")
            if not line or f["field"] not in fields or (f.get("unit") or f["doc"]) not in units:
                continue
            page = (f["doc"], f["page"])
            if page not in pages:
                pages[page] = (read_text(*page) or "").splitlines()
            n = line["number"]
            if type(n) is not int or not 1 <= n <= len(pages[page]) or pages[page][n-1] != line["text"]:
                raise ValueError("付款依据所引原行与本版页文不一致。")
    expected = []
    def collect(rule, status, detail, evidence, scope=(), **_):
        if rule in ("F02","F03"):
            expected.append((rule, status, detail, list(dict.fromkeys(evidence)), list(scope)))
    check(graph, linked, collect, FULL_TERMS, FULL_ACCEPTANCE, identities=identities,version=version)
    actual = [(f["rule"], f["status"], f["detail"], f["evidence"], f["scope"]) for f in issued]
    if signing and version and version < SETTLEMENT_RESERVATIONS_SINCE:
        for rule,status,_,_,scope in actual:
            if rule!="F03" or status!="ok":
                continue
            if version < SETTLEMENT_OPINIONS_SINCE and settlement_opinion(graph,scope):
                raise ValueError("该行所据验收单另有付款意见，请重新执行付款审核后签收。")
            if settlement_reservation(graph,scope):
                raise ValueError("该行所据验收原页有保留意见或影像待核，请重新执行付款审核后签收。")
    if not legacy:
        if actual != expected:
            raise ValueError("收款行的账号比对结果、结算依据或原件引文与该行不一致。")
        return
    approved = {(rule, ref):(status, set(evidence), set(scope)) for rule,status,_,evidence,scope in expected
                for ref in evidence if ref.startswith("payment/recipient/")}
    for rule,status,_,evidence,scope in actual:
        if status in ("ok","risk"):
            row_refs = [ref for ref in evidence if ref.startswith("payment/recipient/")]
            if len(row_refs)!=1 or approved.get((rule,row_refs[0]))!=(status,set(evidence),set(scope)):
                raise ValueError("旧版收款行的结论缺少对应主体与合同号的原文依据，请重新执行付款审核。")


def settlement_holds(graph):
    kinds = graph["documents_by_kind"]
    fields = {unit:{"total","currency","unit","adjustment"} for kind in ("contract","invoice","acceptance")
              for unit in kinds.get(kind, [])}
    for field, kind in (("payment_term","contract"), ("acceptance_result","acceptance")):
        for unit in kinds.get(kind, []):
            fields[unit].add(field)
    holds = defaultdict(list)
    for fact in graph["facts"]:
        unit = fact.get("unit") or fact["doc"]
        if fact["field"] in fields.get(unit, ()) and fact["status"] not in ("anchored","confirmed"):
            holds[unit].append(fact["id"])
    for gap in graph.get("gaps", []):
        for unit in (gap["doc"], f"unit/{gap['doc']}/p{gap['page']}"):
            if unit in fields and (not gap.get("field") or gap["field"] in fields[unit]):
                holds[unit].append(gap["id"])
    for caution in graph.get("cautions", []):
        for unit in (caution["doc"], "unit/" + caution["page_id"]):
            holds[unit].append(caution["page_id"])
    return holds


def settlement_opinion(graph, scope):
    acceptance = set(scope).intersection(graph["documents_by_kind"].get("acceptance", []))
    notes = [n for n in graph.get("acceptance_reservation_sources", {}).get("payment_opinions", [])
             if n["unit"] in acceptance]
    stances = {n["stance"] for n in notes}
    if not stances or stances == {"assent"}:
        return None
    refs = list(dict.fromkeys(ref for n in notes for ref in (f"{n['doc']}/p{n['page']}", *n["facts"])))
    if len(acceptance)==1 and all(n["line"] and n["target"]=="all" for n in notes):
        if stances == {"hold"}:
            return "risk", "验收单的付款意见载明暂缓全部款项。请核对签发权限及后续放行凭据。", refs
        if stances == {"hold","assent"}:
            return "risk", "同一验收单对全部款项同时记载暂缓与同意支付。请核对最终有效的付款意见。", refs
    return "missing", "验收单另有付款意见，需核对原页、所指期款及后续放行凭据。", refs


def settlement_reservation(graph, scope):
    acceptance = set(scope).intersection(graph["documents_by_kind"].get("acceptance", ()))
    ledger = graph.get("acceptance_reservation_sources", {})
    lines = [r for r in ledger.get("lines", ()) if r["unit"] in acceptance]
    mixed = [p for p in ledger.get("pages", ()) if p["unit"] in acceptance and not (p["native"] and p["text_only"])]
    if not lines and not mixed:
        return None
    refs = [f"{p['doc']}/p{p['page']}" for p in (*lines, *mixed)]
    refs.extend(ref for line in lines for ref in line["facts"])
    if len(acceptance)==1 and any(r["kind"]=="limited" and r["line"] for r in lines):
        return "risk", "验收原页载明检查范围或终验限制。请核实本期要求的项目及后续正式验收记录。", refs
    return "missing", "需核对本行验收原页上的保留意见或影像，确认完整验收范围。", refs


def check(graph, linked, record, full_terms, accepted, *, identities=None, version=""):
    from calculations import in_yuan, money

    request=graph["payment_request"]
    rows=request["recipients"]
    summed=allocated(request)
    total=Decimal(request["total"])
    refs=[recipient_id(i) for i in range(1,len(rows)+1)]
    record("F01","ok" if total==summed else "issue",
           f"付款主体为{request['payer']}。申请 {total:,.2f} 元，{len(rows)} 行合计 {summed:,.2f} 元，差额 {total-summed:,.2f} 元。",
           [REQUEST,*refs])
    kinds=graph["documents_by_kind"]
    identities=identities or payment_identity.PaymentIdentities(graph)
    holds=settlement_holds(graph)
    def unique(unit,field):
        facts=linked[unit,field]
        values={key(f["value"]) for f in facts}
        return facts[0] if len(values)==1 else None
    def val(unit,field):
        fact=unique(unit,field)
        return key(fact["value"]) if fact else ""
    def facts_for(units,fields):
        return list(dict.fromkeys(f["id"] for unit in units for field in fields for f in linked[unit,field]))
    for idx,row in enumerate(rows,1):
        ref=recipient_id(idx)
        prefix=f"第 {idx} 行 · {row['name']} · {Decimal(row['amount']):,.2f} 元。"
        contracts,review=identities.resolve(kinds.get("contract",[]),request["payer"],row["name"],row["reference"])
        record("F02",*account_finding(graph,linked,idx,row,contracts,review))
        if len(contracts)!=1:
            record("F03","missing",prefix+"待核本行应付金额、对应期次和付款条件。",[ref,*review],contracts)
            continue
        contract=contracts[0]
        number=identities.values.get((contract,"contract_id"),"")
        units=[contract]
        evidence_ok=bool(number)
        for kind in ("invoice","acceptance"):
            matches,disputed=identities.resolve(kinds.get(kind,[]),request["payer"],row["name"],number) if number else ([],[])
            review.extend(disputed)
            units.extend(matches)
            evidence_ok=evidence_ok and len(matches)==1
        unresolved=[ref for unit in units for ref in holds[unit]]
        basis=[ref,*facts_for(units,SETTLEMENT_FIELDS),*review,*unresolved]
        repeated=sum(payment_identity.literal(other["name"])==payment_identity.literal(row["name"]) and
                     (not other["reference"] or payment_identity.literal(other["reference"])==number) for other in rows)>1
        comparable=evidence_ok and not repeated and val(contract,"payment_term").rstrip("。") in full_terms and not unresolved and not any(
            linked[u,"adjustment"] for u in units)
        if comparable:
            amounts=[]
            for u in units:
                currency=unique(u,"currency")
                original=unique(u,"total")
                amounts.append(money(original) if original and currency and in_yuan(currency) and val(u,"unit") in ("元","人民币元") else None)
            comparable=(all(v==Decimal(row["amount"]) for v in amounts) and val(units[-1],"acceptance_result").rstrip("。") in accepted)
        explanation=("同号合同、发票与验收单金额相符，合同载明一次全额结算，验收记载合格。" if comparable else
                     "请逐字核对所引原件的主体与合同号；发票或验收单尚未唯一归属此行。" if review else
                     "全额结算对应关系尚未成立。请逐笔核实分期、部分付款、共同分摊或尚待满足的验收条件。")
        status="ok" if comparable else "missing"
        conditions = []
        if not version or version >= SETTLEMENT_OPINIONS_SINCE:
            conditions.append(settlement_opinion(graph, units))
        if not version or version >= SETTLEMENT_RESERVATIONS_SINCE:
            conditions.append(settlement_reservation(graph, units))
        for condition in conditions:
            if condition:
                assessment,detail,refs=condition
                if status!="risk":
                    status=assessment
                explanation=detail+" "+explanation
                basis.extend(refs)
        basis=list(dict.fromkeys(basis))
        record("F03",status,prefix+explanation,basis,units)
    for suffix, indexes in shared_accounts(request):
        record("F05", *shared_account_finding(suffix, indexes))
    payment_expense_period.check(graph,identities,record)
    for finding in payment_batch.checks(request):
        record(*finding)
    shared_rows={} if version>=payment_expenses.SHARED_ROW_SINCE else None
    for rule,status,detail,evidence,scope in payment_expenses.issued(graph,shared_rows):
        row=payment_expenses.shared_finding_row(shared_rows,rule,evidence)
        if row:
            record(rule,status,detail,evidence,scope,shared_invoice=row)
        else:
            record(rule,status,detail,evidence,scope)
