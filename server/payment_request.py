"""The submitted instruction and its recipients are distinct from evidence extracted from attachments."""

import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from decimal import Decimal


PROFILE = "cn-payment-request/v1"
REQUEST = "payment/request"
SCOPE_FORMAT = "payment-recipient-contract/1"
SCOPE_SINCE = "2026.11.29.16"
ACCOUNT_FORMAT = "payment-declared-accounts/1"
ACCOUNT_SINCE = "2026.11.29.17"
RULES = {
    "F01": ("付款申请分款合计", "一笔申请使用一个付款主体和币种，各收款行金额按分加总后与独立填写的申请总额核对。"),
    "F02": ("收款对象与账户依据", "逐行比对已核原件中的付款主体、收款主体与约定账户。第三方代收需核对其授权依据。"),
    "F03": ("本笔付款的结算依据", "按收款行核对本次金额、合同编号、发票和验收。分期、部分付款和代收金额需有本期依据。"),
    "F04": ("付款前提逐项核实", "合同生效、履约和分期条件须能归属至本次申请的收款行；跨合同或其他付款依据由审核人逐项核实。"),
    "F05": ("不同收款人填报相同账号", "逐行比较本次提单的收款人全称和所填账号。名称不同而账号相同时，核查账户户名及收款授权。"),
}
MONEY = re.compile(r"(?:0|[1-9][0-9]{0,12})(?:\.[0-9]{1,2})?")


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


def normalize(raw):
    if not isinstance(raw,dict) or not {"payer","currency","total","recipients"}<=raw.keys() or raw.keys()-{"payer","currency","total","recipients","scope"}:
        raise ValueError("一笔付款申请须填写一个付款主体、币种、总额和收款明细。")
    if raw["currency"]!="CNY":
        raise ValueError("当前支持人民币付款申请。")
    rows=raw["recipients"]
    if not isinstance(rows,list) or not 1<=len(rows)<=100:
        raise ValueError("请填写 1 至 100 行收款明细。")
    recipients=[]
    for row in rows:
        if not isinstance(row,dict) or not {"name","amount"}<=row.keys() or row.keys()-{"name","amount","account","reference"}:
            raise ValueError("每行须填写收款人和本次付款金额。")
        recipients.append({"name":name(row["name"],"收款人"),"amount":amount(row["amount"]),
                           "account":name(row.get("account",""),"收款账号",required=False),
                           "reference":name(row.get("reference",""),"合同编号",required=False)})
    from config import PROFILES, PROFILE as PURCHASE
    scope=raw.get("scope",PURCHASE)
    if not isinstance(scope,str) or scope==PROFILE or scope not in PROFILES:
        raise ValueError("请选择付款依据的核对范围。")
    return {"payer":name(raw["payer"],"付款主体"),"currency":"CNY","total":amount(raw["total"]),"recipients":recipients,"scope":scope}


def checksum(request):
    data=json.dumps(request,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()
    return hashlib.sha256(data).hexdigest()


def allocated(request):
    return sum((Decimal(row["amount"]) for row in request["recipients"]),Decimal("0.00"))


def balanced(request):
    return allocated(request)==Decimal(request["total"])


def recipient_id(index):
    return f"payment/recipient/{index}"


def shared_accounts(request):
    rows = request["recipients"]
    by_number = defaultdict(list)
    for index, row in enumerate(rows, 1):
        raw = row["account"]
        if re.fullmatch(r"[0-9０-９]+(?:[ 　－-]+[0-9０-９]+)*", raw):
            number = account_key(raw)
            if number:
                by_number[number].append(index)
    return [(number[-4:], indexes) for number, indexes in by_number.items()
            if len({key(rows[i-1]["name"]) for i in indexes}) > 1]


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
    return nodes,edges


def contracts_for(contracts, value, payer, row):
    return [unit for unit in contracts
            if value(unit,"buyer")==key(payer) and value(unit,"seller")==key(row["name"]) and
            (not row["reference"] or value(unit,"contract_id")==key(row["reference"]))]


def contract_links(graph, request):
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


def attach(graph,request):
    graph["payment_request"]=request
    graph["payment_request_sha256"]=checksum(request)
    nodes,edges=entries(request)
    graph["nodes"].extend(nodes)
    graph["edges"].extend(edges)
    graph["payment_contract_scope"]=SCOPE_FORMAT
    graph["edges"].extend(contract_links(graph,request))
    graph["payment_account_comparison"]=ACCOUNT_FORMAT
    graph["edges"].extend(shared_account_edges(shared_accounts(request)))


def verify(graph,request,version="",*,signing=False,findings=None):
    if request!=graph.get("payment_request"):
        raise ValueError("签收所据付款申请与提单原记录不一致。")
    nodes=[n for n in graph["nodes"] if n["type"] in ("payment_request","payment_recipient")]
    edges=[e for e in graph["edges"] if e["type"]=="allocates_payment"]
    shared=[e for e in graph["edges"] if e["type"]=="payment_shared_account"]
    issued=[f for f in (findings or []) if f["rule"]=="F05"]
    if request is None:
        if nodes or edges or shared or issued or "payment_request_sha256" in graph or "payment_account_comparison" in graph:
            raise ValueError("付款节点缺少提单原记录。")
        return
    if normalize(request)!=request or checksum(request)!=graph.get("payment_request_sha256") or entries(request)!=(nodes,edges):
        raise ValueError("付款申请、收款行或其摘要与所据记录不一致。")
    links=[edge for edge in graph["edges"] if edge["type"]=="payment_contract_basis"]
    if version>=SCOPE_SINCE or "payment_contract_scope" in graph or links:
        if graph.get("payment_contract_scope")!=SCOPE_FORMAT or links!=contract_links(graph,request):
            raise ValueError("合同与各收款行的归属及所引原件不一致。")
    elif signing and len(graph["documents_by_kind"].get("contract",[]))==1 and len(contract_links(graph,request))<len(request["recipients"]):
        raise ValueError("旧版底稿未逐行区分该合同适用的收款人，请重新执行付款审核。")
    groups=shared_accounts(request)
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


def key(value):
    return unicodedata.normalize("NFKC",value).strip()


def account_key(value):
    digits=re.sub(r"[ -]","",key(value))
    return digits if re.fullmatch(r"[0-9]{6,34}",digits) else None


def check(graph, linked, record, full_terms, accepted):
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
    def unique(unit,field):
        facts=linked[unit,field]
        values={key(f["value"]) for f in facts}
        return facts[0] if len(values)==1 else None
    def val(unit,field):
        fact=unique(unit,field)
        return key(fact["value"]) if fact else ""
    def same_parties(unit,row):
        return val(unit,"buyer")==key(request["payer"]) and val(unit,"seller")==key(row["name"])
    def facts_for(units,fields):
        return list(dict.fromkeys(f["id"] for unit in units for field in fields for f in linked[unit,field]))
    for idx,row in enumerate(rows,1):
        ref=recipient_id(idx)
        prefix=f"第 {idx} 行 · {row['name']} · {Decimal(row['amount']):,.2f} 元。"
        contracts=contracts_for(kinds.get("contract",[]),val,request["payer"],row)
        refs=[REQUEST,ref,*facts_for(contracts,("buyer","seller","contract_id","contract_account"))]
        if len(contracts)!=1:
            record("F02","missing",prefix+"未唯一定位双方及本行收款依据；代收、分付或报销需另核原件。",refs,contracts)
            record("F03","missing",prefix+"待核本行应付金额、对应期次和付款条件。",[ref],contracts)
            continue
        contract=contracts[0]
        wanted=account_key(row["account"])
        printed=account_key(val(contract,"contract_account"))
        if wanted and printed:
            same=wanted==printed
            record("F02","ok" if same else "risk",prefix+("双方名称和完整收款账号与约定相符。" if same else
                   "申请收款账号与该合同约定账号不同，需核对变更或授权原件。"),refs,contracts)
        else:
            record("F02","missing",prefix+"双方名称可定位，待补全或核实双方账户比对所需的完整账号。",refs,contracts)
        number=val(contract,"contract_id")
        units=[contract]
        evidence_ok=bool(number)
        for kind in ("invoice","acceptance"):
            matches=[u for u in kinds.get(kind,[]) if same_parties(u,row) and number and val(u,"contract_id")==number]
            units.extend(matches)
            evidence_ok=evidence_ok and len(matches)==1
        basis=[ref,*facts_for(units,("contract_id","buyer","seller","total","currency","unit","payment_term","acceptance_result","adjustment"))]
        repeated=sum(key(other["name"])==key(row["name"]) and
                     (not other["reference"] or key(other["reference"])==number) for other in rows)>1
        comparable=evidence_ok and not repeated and val(contract,"payment_term").rstrip("。") in full_terms and not graph.get("cautions") and not any(
            linked[u,"adjustment"] for u in units)
        if comparable:
            amounts=[]
            for u in units:
                currency=unique(u,"currency")
                original=unique(u,"total")
                amounts.append(money(original) if original and currency and in_yuan(currency) and val(u,"unit") in ("元","人民币元") else None)
            comparable=(all(v==Decimal(row["amount"]) for v in amounts) and val(units[-1],"acceptance_result").rstrip("。") in accepted)
        record("F03","ok" if comparable else "missing",prefix+("同号合同、发票与验收单金额相符，合同载明一次全额结算，验收记载合格。" if comparable else
               "全额结算对应关系尚未成立。请逐笔核实分期、部分付款、共同分摊或尚待满足的验收条件。"),basis,units)
    for suffix, indexes in shared_accounts(request):
        record("F05", *shared_account_finding(suffix, indexes))
