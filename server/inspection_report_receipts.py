"""Read the receiving party's printed acknowledgement for a cited inspection attachment."""

import re

from inspection_reports import calendar_day, one_field


SINCE = (2026,11,29,7)
TITLES = {"检测报告签收单":"检测报告","检验报告签收单":"检验报告"}
FIELDS = {"number":{"报告编号","检测报告编号","检验报告编号"}, "contract":{"合同编号"},
          "recipient":{"收件单位","签收单位"}, "signer":{"收件人","签收人"}, "status":{"收件状态","签收状态"},
          "received":{"收件日期","签收日期"}, "digest":{"报告SHA-256","报告文件SHA-256"}}
PASSIVE_DATES = {"寄出日期","打印日期","上传日期","登记日期"}
LABELS = set().union(*FIELDS.values(),PASSIVE_DATES)
QUALIFIED = re.compile(r"作废|撤销|撤回|拒收|退件|退回|代收|转交|待核|待签|暂定|补录|补签|更正|草稿|预计|未签收|未收件|仅供参考")
UNIDENTIFIED = {"无","不详","不清","未知","见附件","见备注","见签章","待填","待定","模糊","未填","未填写","未签","未签字",
                "未签名","未注明","待辨认","无法辨认"}
EDGE_TYPES = {"contains_inspection_receipt_line","inspection_receipt_basis","inspection_receipt_party"}


def original(doc, node, page, kind):
    if not page[1]:
        return None
    lines, _, locations, _ = page
    headings = [(n,s) for n,s in enumerate(lines,1) if s.strip() in TITLES]
    if len(headings)!=1 or any(QUALIFIED.search(s) for s in lines):
        return None
    n, title = headings[0]
    if (n>4 or not locations.get(str(n)) or
            any(re.split("[：:]",s,1)[0].strip() not in LABELS for s in lines[n:] if s.strip())):
        return None
    fields = {"title":{"line":n,"quote":title,"rects":locations[str(n)]}}
    for key,labels in FIELDS.items():
        if key=="digest" and not any(re.split("[：:]",s,1)[0].strip() in labels for s in lines):
            continue
        item = one_field(lines,labels,identifier=key in ("number","contract"))
        if not item or not (rects:=locations.get(str(item["line"]))):
            return None
        fields[key] = {**item,"rects":rects}
    name = fields["signer"]["value"]
    received = calendar_day(fields["received"]["value"])
    recipient = fields["recipient"]["value"]
    if (fields["status"]["value"] not in ("已签收","已收件") or not received or
            not re.fullmatch(r"[\u3400-\u9fff·]{2,24}",name) or name in UNIDENTIFIED or
            recipient in UNIDENTIFIED or re.search(r"[＊*？?×□]",recipient) or
            ("digest" in fields and not re.fullmatch("[a-fA-F0-9]{64}",fields["digest"]["value"]))):
        return None
    if any(re.split("[：:]",s,1)[0].strip()=="寄出日期" for s in lines):
        dispatch = one_field(lines,{"寄出日期"})
        sent = dispatch and calendar_day(dispatch["value"])
        if not sent or sent>received:
            return None
    return {"doc":doc["id"],"page":1,"kind":kind,"original_sha256":doc["sha256"],"page_sha256":node["sha256"],"fields":fields}


def identify(graph, ref, records, signed, contract):
    from contract_changes import SOURCE_LABELS
    from inspection_report_scope import fact_for_line

    if len(records)!=1 or not records[0] or not contract or not signed[1] or not signed[1][3] or not contract[1] or not contract[1][1]:
        return None
    record, = records
    fields = record["fields"]
    if fields["number"]["value"]!=ref["number"] or fields["contract"]["value"]!=ref["signed_contract"]["value"]:
        return None
    touched = {i["line"] for i in fields.values()}
    quotes = {i["quote"] for i in fields.values()}
    if any(f["doc"]==record["doc"] and f["status"]=="disputed" and
           ((f.get("source_line") or {}).get("number") in touched or f["quote"] in quotes)
           for f in graph["facts"]):
        return None
    buyer = fields["recipient"]["value"]
    parties = [fact_for_line(graph,doc,page,"buyer",SOURCE_LABELS["buyer"]) for doc,page in (contract,signed)]
    agreement = fact_for_line(graph,*contract,"contract_id",SOURCE_LABELS["contract_id"])
    if not agreement or agreement["value"]!=fields["contract"]["value"] or not all(p and p["value"]==buyer for p in parties):
        return None
    target, = ref["candidates"]
    digest = fields.get("digest")
    if digest and digest["value"].lower()!=target["original_sha256"]:
        state = "different_file"
    elif calendar_day(fields["received"]["value"])<calendar_day(target["issued"]["value"]):
        state = "before_issue"
    else:
        state = "same_file" if digest else "by_number"
    return {**record, "state":state, "parties":[p["fact"] for p in parties], "agreement":agreement["fact"]}


def line_id(record, field):
    return f"inspection-report-line/{record['doc']}/p1/l{record['fields'][field]['line']}"


def nodes(ref):
    if record:=ref.get("receipt_record"):
        for key,item in sorted(record["fields"].items(),key=lambda pair:pair[1]["line"]):
            yield {"id":line_id(record,key),"type":"inspection_receipt_line","label":item["quote"],
                   "doc":record["doc"],"page":1,"line":item["line"]}


def relations(ref):
    import inspection_receipt_signers as signers
    if record:=ref.get("receipt_record"):
        for fact in (*record["parties"],record["agreement"]):
            yield {"from":fact,"to":ref["id"],"type":"inspection_receipt_party","evidence":[fact]}
        for source in nodes(ref):
            yield {"from":source["id"],"to":ref["id"],"type":"inspection_receipt_basis","evidence":[source["id"]]}
        yield from signers.relations(ref)


def evidence(ref):
    import inspection_receipt_signers as signers
    import inspection_receipt_mandates as mandates
    record = ref["receipt_record"]
    mandate = record.get("signers",{}).get("receipt",{}).get("mandate")
    return [record["doc"],record["doc"]+"/p1",record["agreement"],*record["parties"],*(n["id"] for n in nodes(ref)),
            *signers.evidence(record.get("signers",{})),*(mandates.evidence(mandate) if mandate else [])]


def compare(record, paid):
    state = record["state"]
    check = {"state":state,"doc":record["doc"],"source_ref":line_id(record,"digest" if state=="different_file" else "received")}
    if state in ("same_file","by_number"):
        received = calendar_day(record["fields"]["received"]["value"])
        check.update(received_on=received.isoformat(),days=(received-paid).days)
    if record.get("signers"):
        check["signers"] = record["signers"]
    return check


def adverse(check):
    from inspection_receipt_mandates import covers_receipt
    receipt = check.get("receipt",{})
    return (check["days"]>0 or receipt.get("days",0)>0 or receipt.get("state") in ("before_issue","different_file") or
            any(p["state"]=="different" and not (role=="receipt" and covers_receipt(p.get("mandate")))
                for role,p in receipt.get("signers",{}).items()))


def detail(check):
    import inspection_receipt_signers as signers
    state = check["state"]
    if state=="different_file":
        return " 同号签收单所列报告文件摘要与本版报告原件不同，请核实付款前所收版本及终验签认。"
    if state=="before_issue":
        return " 同号签收单记载的收件日早于所引报告出具日，请核实版本、日期及终验签认。"
    days = check["days"]
    order = f"晚于本期付款 {days} 天" if days>0 else f"早于本期付款 {-days} 天" if days<0 else "与本期付款同日，日内先后待核"
    version = "所列文件摘要与本版报告一致" if state=="same_file" else "合同号和报告号一致，所收文件版本待核"
    text = f" 采购方签收单记载收件日为 {check['received_on']}，{order}。{version}，请核实签收人身份和终验签认。"
    return text+"".join(signers.detail(role,check["signers"][role],cite_limit=False) for role in signers.EDGES if role in check.get("signers",{}))
