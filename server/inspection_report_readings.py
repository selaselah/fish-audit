"""Compare the equipment readings printed in a signed acceptance's cited report."""

from decimal import Decimal
import re

from contract_changes import SOURCE_LABELS
from inspection_coverage import AUXILIARY, LABELS, LIMIT, READING, SERIAL_LABELS, population, serial, split
from inspection_report_scope import fact_for_line
from inspection_reports import one_field


SINCE = (2026, 11, 29, 3)
FORMAT = "inspection-report-readings-v1"
REGISTERS = {kind:tuple(k for k,v in {**AUXILIARY,**SERIAL_LABELS}.items() if v==kind)
             for kind in ("ordered_serials","population")}
REPORT_LIMIT = ("检测依据","检验依据","判定标准","检测标准","判定依据")
ACCEPTED = {"所检设备柜温符合约定值","所检设备柜温均符合约定值","全部所检设备柜温合格","各台设备柜温均符合要求"}
QUALIFIED = re.compile(r"复测|复检|初测|初检|历史读数|上次读数|参考读数|示例读数|节选|校正|修正值|"
                       r"允许偏差|允差|公差|平均值|取平均|稳态|稳定后|以.{0,20}为准|另(?:见|附|有)|"
                       r"仅供参考|仅作参考|草稿|作废|撤销|修订前|不作为|不用于|不得用于|"
                       r"(?:设备|柜温|温度|读数|限值).{0,15}(?:豁免|除外|调整|待定|无效|不适用)")
THERMAL = re.compile(r"测温|测量|检测|检验|性能|温度|柜温|限值|单机|设备编号|读数|允许偏差|允差|公差")
METADATA = {"检测机构","检验机构","出具单位","检测人","复核人","报告日期","出具日期","检测日期","检验日期","页码"}


def limit(value):
    m = LIMIT.fullmatch(value or "")
    if m:
        return {"operator":"≤" if m[1] in ("不高于","不超过","至多","≤") else "≥","value":m[2],"unit":"℃"}


def same_limit(actual, expected):
    return bool(actual and expected and actual["operator"]==expected["operator"]
                and Decimal(actual["value"])==Decimal(expected["value"]))


def assess(graph, ref, coverage, receipt, contract, page):
    candidate, = ref["candidates"]
    records, unlocated = [], False
    for n, quote in enumerate(page[0],1):
        label, value = split(quote)
        if label not in LABELS["unit_temperature"]:
            continue
        rects = page[2].get(str(n))
        if not rects or len(quote)>256:
            unlocated = True
            continue
        m = READING.fullmatch(value)
        code = m[1].strip() if m and serial(m[1].strip()) else None
        records.append({"line":n,"quote":quote,"rects":rects,"serial":code,"value":m[2] if code else None,
                        "on_receipt":None,"within":None})
    if not records:
        return None
    result = {"format":FORMAT,"state":"review","rows":records,"limit":None,"conclusion_conflict":False}
    if not receipt or not contract or coverage["state"] not in ("count_only","short"):
        return result

    def bind(key, material, field, labels):
        doc, original = material
        line = fact_for_line(graph, doc, original, field, labels)
        if line:
            coverage["basis"][key] = line
            return line["value"]

    spec = limit(bind("contract_limit",contract,"acceptance_criteria",SOURCE_LABELS["acceptance_criteria"]))
    basis = limit(bind("receipt_limit",receipt,"inspection_basis",(*SOURCE_LABELS["inspection_basis"],"验收依据")))
    roster = population(bind("received_serials",receipt,"delivered_serials",REGISTERS["population"]) or "")
    # Older workpapers stored the ordered roster under a generic field. Its exact label identifies it.
    ordered = bind("ordered_serials",contract,None,REGISTERS["ordered_serials"])
    contract_has_list = any(split(line)[0] in REGISTERS["ordered_serials"] for line in contract[1][0])
    if (not same_limit(basis,spec) or not roster or len(roster)!=coverage["received"]
            or contract_has_list and set(population(ordered or "") or ())!=set(roster)):
        return result
    reported_standard = one_field(page[0],REPORT_LIMIT)
    if any(split(line)[0] in REPORT_LIMIT for line in page[0]):
        if not reported_standard or not same_limit(limit(reported_standard["value"]),spec):
            return result
        rects = page[2].get(str(reported_standard["line"]))
        if not rects:
            return result
        coverage["report_rows"]["criterion"] = {**reported_standard,"rects":rects}

    cited = {r["quote"] for r in (*coverage["report_rows"].values(), *records)}
    cited.update(r["quote"] for k in ("title","number","contract","conclusion") if (r:=candidate[k]))
    report_body = page[0][candidate["title"]["line"]:]
    unknown_row = any(s.strip() and s not in cited and split(s)[0] not in METADATA for s in report_body)
    disputed = any(f["doc"]==candidate["doc"] and f["status"]=="disputed" and
                   (f["quote"] in cited or f["field"] in ("unit_temperature","tested_quantity","measured_result","inspection_basis"))
                   for f in graph["facts"])
    if (unlocated or unknown_row or disputed or any(not r["serial"] for r in records)
            or any(QUALIFIED.search(s) for s in page[0])
            or any(THERMAL.search(s) and QUALIFIED.search(s) for material in (contract[1],receipt[1]) for s in material[0])):
        return result
    result["limit"] = spec
    for r in records:
        r["on_receipt"] = r["serial"] in roster
    if any(not r["on_receipt"] for r in records):
        result["state"] = "identity"
    elif len({r["serial"] for r in records})!=len(records):
        result["state"] = "repeated"
    elif len(records)!=coverage["reported"]:
        result["state"] = "records"
    else:
        bound = Decimal(spec["value"])
        for r in records:
            val = Decimal(r["value"])
            r["within"] = val<=bound if spec["operator"]=="≤" else val>=bound
        result["state"] = "outside" if any(not r["within"] for r in records) else "within"
        conclusion = candidate.get("conclusion")
        result["conclusion_conflict"] = bool(result["state"]=="outside" and conclusion and conclusion["value"].rstrip("。") in ACCEPTED)
    return result


def detail(r):
    state = r["state"]
    if state=="outside":
        unit = next(item for item in r["rows"] if item["within"] is False)
        limit = r["limit"]
        direction = "高于合同上限" if limit["operator"]=="≤" else "低于合同下限"
        discrepancy = "与报告所列合格结论冲突。" if r["conclusion_conflict"] else "请核对异常设备的整改和复验。"
        return f"报告第 {unit['line']} 行的 {unit['serial']} 柜温 {unit['value']} ℃，{direction} {limit['value']} ℃。"+discrepancy
    if state=="within":
        return f"报告列出的 {len(r['rows'])} 台设备均可对应验收编号，所列读数符合合同限值。终验签认与付款前提仍需核实。"
    if state=="identity":
        unit = next(item for item in r["rows"] if item["on_receipt"] is False)
        return f"报告第 {unit['line']} 行的 {unit['serial']} 未对应本批验收清单，请核实设备归属后比对读数。"
    if state=="repeated":
        return "报告的多条测温记录使用同一设备编号，请核对测次与实际设备。"
    if state=="records":
        return "独立设备读数行数与报告自报检测台数不同，请核实记录是否完整。"
    return "报告含逐台测温行，设备、限值、有效测次或原件适用范围仍待人工核对。"
