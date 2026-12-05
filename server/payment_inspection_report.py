"""Human-readable views of an issued payment report, using only its archived findings and sources."""

import hashlib
import re
import shlex
from datetime import datetime
from decimal import Decimal
from html import escape
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from flask import Response, g, render_template, request, url_for

from config import CaseError
import payment_mail_files
import payment_expenses
import payment_categories
import payment_rows
import payment_planned_date
import payment_signed_report
from payment_review_sources import FINDING, Originals, period_hold_lines
from payment_request import ATTACHMENT_KINDS


STATUS={"ok":"相符","issue":"问题","risk":"风险","missing":"待补证"}
VERDICT={"pass":"建议通过","review":"建议人工校验","reject":"建议不通过"}
LINE_VERDICT={"pass":"相符","review":"待核验","reject":"发现问题"}
SECTIONS={"report-outcome","report-fees","report-rules","report-originals"}


def allocation_followups(report, paper, rev):
    prior = report.get("supplement") or {}
    follow = prior.get("return_items_followup") or prior.get("peer_return_followup") or {}
    rows = follow.get("items", []) if "expense_followup" not in prior else [prior["expense_followup"]]
    groups = {}
    for change in rows:
        d = change.get("declaration")
        if not d:
            continue
        old = change.get("returned") or change["target"]
        if old["expense"] not in groups:
            fields={"account":"收款账号","reference":"合同编号","invoice_id":"发票号码","service_start":"服务起日",
                    "service_end":"服务止日","payer":"付款主体","category":"费用类别"}
            details=[]
            for c in d["changes"]:
                if c["field"] not in fields:
                    continue
                before,after=c["before"] or "未填",c["after"] or "未填"
                values=f"{before} → {after}"
                if c["field"]=="account":
                    values=f"两版尾号均为 {after}" if before==after else f"尾号 {before} → 尾号 {after}"
                details.append(fields[c["field"]]+"变更 · "+values)
            groups[old["expense"]]={"route":f'原费用 {d["previous_line"]} / 分配 {d["previous_allocation"]} → 本次费用 {d["expense_line"]} / 分配 {d["allocation"]}',
                "before":f'{old["description"]} · {old["payee"]} · {old["amount"]} 元',
                "after":f'{d["description"]} · {d["payee"]} · {d["amount"]} 元',"changes":details,"checks":[]}
        group=groups[old["expense"]]
        old_paper = paper.rsplit("/",1)[0]+"/"+prior["parent"]
        versions=[("退回时",old_paper,follow.get("source_rev",prior["rev"]),old["expense"],old["finding"],old["sources"])]
        if change.get("finding"):
            current = change.get("expense") or change["current"]["expense"]
            versions.append(("本次",paper,rev,current,change["finding"],change["sources"]))
        links=[]
        for label,path,version,key,finding,sources in versions:
            if sources:
                s=sources[0]
                ref=s.get("ref")
                if not ref:
                    prefix={"F08":"expense-item","F09":"expense-item","F13":"delivery-scope","F14":"fee-acceptance","F17":"payment-roster"}[old["rule"]]
                    ref=f'{prefix}/{s["doc"]}/p{s["page"]}/l{s["line"]}'
                source=payment_signed_report.source_link(path,version,finding,{**s,"ref":ref,"expense":key,"payrow":key.split("/")[2]})
                position = f'第 {s["page"]} 页' + (f'第 {s["line"]} 行' if s.get("line") else "")
                links.append({"label":f'{label} · {s["name"]} · {position}',"url":source["url"]})
            else:
                links.append({"label":f'{label} · {finding}',"url":path+"?"+urlencode({"rev":version,"payrow":key.split("/")[2],"walktab":"report","finding":finding})})
        group["checks"].append({"rule":old["rule"],"status":STATUS.get(change.get("status"),"未出具对应检查"),"links":links})
    return list(groups.values())


def invoice_history_refs(finding, prior_invoices, paper, cases):
    refs, signed = [], set()
    for candidate in finding.get("invoice_lookup", {}).get("candidates", ()):
        past = prior_invoices.get(candidate["id"])
        if not past or past["id"] not in finding["evidence"] or past.get("source", {}).get("format") != "signed-invoice-v1":
            continue
        prior = past["case_id"]
        edition = past["rev"]
        page = past["page"]
        line = past["source"]["line"]
        label = f'{past["title"]} · R{edition}'
        comparison = {"same": "完整标识相同", "uncertain": "标识或归属待核", "different": "同号异代码，已排除"}[candidate["comparison"]]
        origin = paper.rsplit("/", 1)[0] + "/" + prior + "?"
        refs.append({"name": f"{label} · {comparison} · 第 {page} 页" + (f"第 {line} 行" if line else ""),
                     "url": origin + urlencode({"rev": edition, "fact": past["fact"]}), "quote": past["quote"]})
        for code in past.get("code_evidence", ()):
            refs.append({"name": f'{label} · 前案发票代码 · 第 {code["page"]} 页',
                         "url": origin + urlencode({"rev": edition, "fact": code["fact"]}), "quote": code["quote"]})
        if (prior, edition) in signed:
            continue
        signed.add((prior, edition))
        pins = urlencode({"basis": past["report_hash"], "signoff": past["signoff_hash"]})
        refs.append({"name": label + " · 前案签收意见 · " + payment_signed_report.DECISIONS[past["decision"]],
                     "url": f"{cases}/{prior}/reports/{edition}/signed-decision?{pins}", "quote": None})
    return refs


def issue(bundle, paper, cases="/api/cases"):
    report=bundle["report"]
    request_data=report["graph"].get("payment_request")
    if not request_data:
        raise CaseError("该版底稿没有付款申请。",404)
    rev=bundle["rev"]
    def link(**params):
        return paper+"?"+urlencode({"rev":rev,**params})
    findings={f["id"]:f for f in report["findings"]}
    prior_invoices = {r["id"]: r for r in report["graph"].get("prior_invoices", ())}
    originals=Originals(report,payment_rows.locations(report))
    hierarchy=originals.expense_review
    owners={}
    groups=[]
    for i,recipient in enumerate(request_data["recipients"],1):
        row=str(i)
        group=next((group for group in (hierarchy or {}).get("groups",[]) if group["row"]==row),None)
        fees=[]
        for fee in group["lines"] if group else []:
            for fid in fee["checks"]:
                owners[fid]=(row,fee)
            fees.append({"name":fee["description"],"amount":format(Decimal(fee["amount"]),",f"),"key":fee["key"],
                         "verdict":LINE_VERDICT.get((fee.get("result") or {}).get("verdict"),"未出具费用行结论") if fee["checks"] else "未出具费用行结论",
                         "url":link(payrow=row,quality_fee=fee["key"],quality_tab="rules")})
        groups.append({"name":recipient["name"],"row":row,"amount":format(Decimal(recipient["amount"]),",f"),"fees":fees,"url":link(payrow=row,quality_tab="rules")})
    line_reports=[]
    allocation_labels={}
    if "expense_lines" in request_data:
        for line in hierarchy["expense_lines"]:
            members=[]
            for part in line["allocations"]:
                members.append({**part,"url":link(payrow=part["row"],quality_fee=part["key"],quality_tab="rules")})
                allocation_labels[part["key"]]=f'费用 {line["number"]} · {line["description"]} · {part["name"]} · {part["amount"]} 元'
            line_reports.append({**line,"verdict":LINE_VERDICT[line["result"]["verdict"]],"allocations":members,
                                 "url":link(expense_line=line["number"],quality_tab="rules")})
    checks=[]
    for f in findings.values():
        row,fee=owners.get(f["id"],(None,None))
        invoice_allocations = [allocation_labels[key] for key in f["evidence"] if key in allocation_labels] if f["rule"] == "I02" else []
        if len(invoice_allocations) > 1:
            row, fee = None, None
        planned=f.get("planned_date") if f["rule"]=="F11" else None
        if planned:
            owners_for_date=[r["key"] for r in originals.locations if f["id"] in r["checks"]
                             and planned["recipient"]=="payment/recipient/"+r["key"]]
            if len(owners_for_date)!=1:
                raise CaseError("计划付款日与本版收款行不一致。",409)
            row=owners_for_date[0]
        category=f.get("fee_category") if f["rule"]=="F12" else None
        category_lines=[]
        if category:
            policy=report["graph"][payment_categories.KEY]
            row=category["recipient"].rsplit("/",1)[-1]
            if (fee["key"] if fee else None)!=category["expense"] or policy["sha256"]!=category["sha256"]:
                raise CaseError("费用类别与本版归类表或费用行不一致。",409)
            mapping=category["mapping"] or {}
            declared="整单申报" if category["declared_from"]=="application" else "本行申报"
            category_lines=[declared+" · "+(category["declared"] or "未填写"),"企业应归类别 · "+mapping.get("category","待核")]
            if mapping:
                category_lines.append("匹配项目 · "+mapping["item"])
            category_lines.append("企业归类表 V"+str(policy["revision"])+" · "+(policy["publisher"] or {}).get("name","尚未发布"))
        source=(category or {}).get("origin") or {}
        sources=(originals.expense(fee["key"],f) if fee and f["rule"] in payment_expenses.INVOICE_RULES and source.get("kind")!="fact"
                 else originals.choices(f).values())
        if f["rule"] in {"F13","F14","F17"} and fee:
            sources=originals.expense(fee["key"],f) or sources
        pages_with_lines={(s["doc"],s["page"]) for s in sources if "line" in s}
        refs=[]
        for s in sources:
            if s["kind"]=="page" and (s["doc"],s["page"]) in pages_with_lines:
                continue
            position=f'{s["name"]} · {s["page"]} 页'
            if "line" in s:
                position+=f' {s["line"]} 行'
            if s.get("expense"):
                label=s.get("label") or ("费用原行" if s["kind"]=="expense_line" else "项目表头" if category else "金额表头")
                url=link(payrow=row,expense=fee["key"],expense_rule=f["id"],walktab="report",
                         walkdoc=s["doc"],walkpage=s["page"],walkline=s["line"],walkraw=s["ref"])
            else:
                label=s.get("label","原页")
                url=link(review_finding=f["id"],review_ref=s["ref"],**({"payrow":s["payrow"]} if s.get("payrow") else {}))
            refs.append({"name":position+" · "+label,"quote":s.get("quote"),"url":url})
        refs.extend(invoice_history_refs(f, prior_invoices, paper, cases))
        if mail_sha := f.get("mail"):
            mail = next(m for m in report["graph"]["payment_mail"]["messages"] if m["sha256"] == mail_sha)
            body = next((b for b in mail["bodies"] if b["excerpt"]),None)
            refs.append({"name":mail["name"]+(f' · {body["name"]}第 {body["excerpt"][0]} 行' if body else ""),
                         "quote":body["excerpt"][1] if body else None, "url":link(source_mail=mail_sha)})
        other_holds=[]
        if planned or fee and f["rule"]=="F10":
            period=planned or f["service_period"]
            if not planned and period["expense"]!=fee["key"]:
                raise CaseError("服务期间检查与费用行不一致。",409)
            seen={(s["doc"],s["page"],s["line"]) for s in sources if "line" in s}
            other_holds=[h["reason"] for h in period["holds"] if h["reason"] not in f["detail"]]
            for s in period_hold_lines(originals,f,row):
                doc,page,line=s["doc"],s["page"],s["line"]
                if (doc,page,line) not in seen:
                    refs.append({"name":f'{s["name"]} · {page} 页 {line} 行 · {s["label"]}',"quote":s["quote"],
                                 "url":link(payrow=row,period_finding=f["id"],walktab="report",walkdoc=doc,walkpage=page,walkline=line)})
        calculation=[]
        if planned:
            term=planned.get("term")
            if term:
                if term["trigger"]=="fixed":
                    calculation.append("合同直接列明截止日 "+term["fixed"])
                else:
                    base=(planned["base"] or {}).get("date")
                    unit="工作日" if term["basis"]=="working" else "自然日"
                    calculation.append(payment_planned_date.TRIGGER_NAMES[term["trigger"]]+" "+(base or "待核")+f" ＋ {term['count']} 个{unit}")
                if term["calendar"] and planned["days"]:
                    notice=report["policy"]["sources"][term["calendar"]]
                    calculation.append(notice["edition"]+" · "+notice["title"])
                    calculation.extend(d["date"]+" · "+d["kind"]+(" · 第 "+str(d["total"])+" 天" if d["counted"] else " · 跳过") for d in planned["days"])
        checks.append({"id":f["id"],"title":f["title"],"status":STATUS.get(f["status"],"状态待核"),"key":f["status"],
                       "version":f.get("version"),"detail":f["detail"],"holds":other_holds,"date_calculation":calculation,
                       "categories":category_lines,"basis":f.get("basis"),"refs":refs,"fee":fee["key"] if fee else None,
                       "scope_label":"、".join(invoice_allocations) or (allocation_labels.get(fee["key"]) or f'收款行 {row} · {request_data["recipients"][int(row)-1]["name"]} · 费用 {fee["number"]} {fee["description"]}' if fee else None),
                       "url":link(walktab="report",finding=f["id"],**({"payrow":row} if row else {}))})
    result=report["result"]
    corrected=[{"name":(f.get("label") or f["field"])+" · "+originals.docs[f["doc"]]["name"]+f' 第 {f["page"]} 页',
                "url":link(field_history=f["id"],history_basis=bundle["sha256"])}
               for f in report["graph"]["facts"] if f.get("amendment")]
    issued_at=datetime.fromisoformat(bundle["created"]).astimezone(ZoneInfo("Asia/Shanghai"))
    docs = {k: dict(v) for k, v in originals.docs.items()}
    for use in request_data.get("attachment_uses", ()):
        doc = docs[use["doc"]]
        if doc["sha256"] != use["sha256"]:
            raise CaseError("申报用途与该版付款附件摘要不一致。", 409)
        locations = []
        for target in use["targets"]:
            line = hierarchy["expense_lines"][target["expense"]-1]
            where = f'费用 {line["number"]} · {line["description"]}'
            if "allocation" in target:
                part = line["allocations"][target["allocation"]-1]
                where += f' / {part["name"]} · {part["amount"]} 元'
            locations.append(where)
        doc["declared_use"] = ATTACHMENT_KINDS[use["kind"]] + " · " + "、".join(locations or ["整张付款单"])
    return {"rev":rev,"sha256":bundle["sha256"],"created":bundle["created"],"issued_at":issued_at.strftime("%Y-%m-%d %H:%M:%S 北京时间"),"payer":request_data["payer"],
            "total":format(Decimal(request_data["total"]),",f"),"currency":request_data["currency"],"groups":groups,"checks":checks,
            "expense_lines":line_reports,"fee_heading":"费用与收款分配" if line_reports else "收款与费用",
            "allocation_followups":allocation_followups(report,paper,rev),
            "type_label":"批量付款" if hierarchy["payment_type"]=="batch" else "通用付款",
            "verdict":VERDICT.get(result.get("verdict"),"本版未留存建议"),
            "human":{True:"需人工校验",False:"无专项待核项"}.get(result.get("human_required"),"人工校验要求待核"),
            "version":report.get("policy",{}).get("version"),"docs":list(docs.values()),"corrected":corrected,
            "counts":[(label,result.get("counts",{}).get(key,"未留存")) for key,label in STATUS.items()]}


def literal(value):
    # A supplier's text stays literal when the exported file is opened by a Markdown reader.
    value=escape(str(value),quote=False).replace("\r\n","\n").replace("\r","\n")
    value=re.sub(r"([\\`*_{}\[\]()|~$])",r"\\\1",value)
    return re.sub(r"(?m)^(\s{0,3})([#>+-]|\d+[.)])(?=\s)",r"\1\\\2",value).replace("\n","  \n")


def review_markdown(entry):
    lines=[f'**{literal(entry["label"])}** · {literal(entry["reviewer"])} · {literal(entry["display_time"])}',"",literal(entry["note"]),""]
    rule=entry["rule"]
    if rule:
        lines.extend([f'财务引用的企业规定 · {literal(rule["name"])} · V{rule["revision"]}',"",literal(rule["basis"]),"",
                      f'规则编号 `{rule["id"]}` · SHA-256 `{rule["sha256"]}`',""])
    for source in entry["sources"]:
        where=source.get("location") or source["name"]+f' · 第 {source["page"]} 页'+(f'第 {source["line"]} 行' if source.get("line") else "")
        lines.extend([f'[{literal(where)}]({source["url"]})',""])
        if source.get("quote"):
            lines.extend(["> "+literal(source["quote"]).replace("\n","\n> "),""])
    if visual:=entry.get("visual"):
        lines.extend([f'[{literal(visual["name"])} · 第 {visual["page"]} 页 · {visual["purpose"]}]({visual["url"]})',"",
                      f'选区像素 SHA-256 `{visual["sha256"]}`',""])
    return lines


def decision_basis(sign,currency):
    lines=[]
    def check_link(check):
        return f'[{check["id"]} · {literal(check["title"])}]({check["url"]})'
    if target:=sign.get("return_target"):
        check=target["check"]
        if target.get("kind")=="mail_lines":
            lines.extend(["### 需核实的付款邮件","",literal(target["note"]),"",check_link(check),""])
        else:
            lines.extend(["### 指定补件费用","",f'{literal(check["scope"])} · {literal(target["amount"])} {literal(currency)}',"",check_link(check),""])
        for note in target["requests"]:
            visual=note["visual"]
            lines.append(f'- {literal(note["note"])} · [{visual["purpose"]}原图]({visual["url"]})')
        lines.append("")
        for source in target["sources"]:
            where=source.get("location") or f'{source["name"]} · 第 {source["page"]} 页第 {source["line"]} 行'
            lines.extend([f'[{literal(where)}]({source["url"]})',"",
                          '> '+literal(source['quote']).replace('\n','\n> '),""])
    if first:=sign.get("referral"):
        lines.extend(["### 第二人复核","",f'{literal(first["reviewer"])} · {first["time"]} · [R{first["rev"]} 转交意见]({first["url"]})',"",
                      literal(first["note"]),"","第二人所引检查",""])
        for check in first["checks"]:
            lines.append("- "+check_link(check)+(" · "+literal(check["scope"]) if check["scope"] else ""))
        lines.append("")
    if items:=sign.get("return_items"):
        lines.extend(["### 发给提单人的补件事项",""])
        for item in items:
            lines.extend([f'费用 {item["expense_line"]} · {literal(item["description"])} · {literal(item["payee"])} · {literal(item["amount"])} {currency}',
                          "",literal(item["requirement"])+" "+check_link(item["check"]),""])
            for source in item["sources"]:
                position = f'第 {source["page"]} 页' + (f'第 {source["line"]} 行' if source.get("line") else "")
                lines.extend([f'[{literal(source["name"])} · {position}]({source["url"]})', ""])
                if source.get("quote"):
                    lines.extend([literal(source["quote"]), ""])
    return lines


def markdown(model):
    m=model
    sign=m.get("signoff")
    title="付款签收报告" if sign else "付款审核报告"
    output=[f'# {title} · R{m["rev"]}',"",f'{literal(m["payer"])} · {literal(m["total"])} {literal(m["currency"])}',
            "",f'出具时间 {literal(m["issued_at"])}',"","## 整单结论",""]
    if sign:
        output.extend([f'**财务签收 · {sign["decision"]}**',"",literal(sign["note"]),"",
                       literal(sign["reviewer"])+" · "+literal(sign["display_time"]),""])
        output.extend(decision_basis(sign,m["currency"]))
        for note in sign["whole"]:
            output.extend(review_markdown(note))
        output.extend(["出具时的系统建议",""])
    output.extend([m["verdict"]+" · "+m["human"],""," · ".join(f"{label} {count}" for label,count in m["counts"]),"","## "+m["fee_heading"],""])
    for line in m["expense_lines"]:
        output.extend([f'### 费用 {line["number"]} · [{literal(line["description"])}]({line["url"]})',"",
                       f'{m["type_label"]} · {line["amount"]} {m["currency"]} · {line["verdict"]}',""])
        for part in line["allocations"]:
            output.append(f'- [{literal(part["name"])}]({part["url"]}) · {part["amount"]} {m["currency"]}')
        output.append("")
    for group in ([] if m["expense_lines"] else m["groups"]):
        output.extend([f'### 收款行 {group["row"]} · {literal(group["name"])}',"",
                       f'{literal(group["amount"])} {literal(m["currency"])} · [本行检查]({group["url"]})',""])
        for fee in group["fees"]:
            verdict=("系统检查 · " if sign else "")+fee["verdict"]
            output.append(f'- [{literal(fee["name"])}]({fee["url"]}) · {literal(fee["amount"])} {literal(m["currency"])} · {verdict}')
        if not group["fees"]:
            output.append("原提单未拆分费用。")
        output.append("")
    if m.get("allocation_followups"):
        output.extend(["### 提单人指定的补件分配",""])
        for row in m["allocation_followups"]:
            output.extend([literal(row["route"]),"","退回时申报 · "+literal(row["before"]),"","本次申报 · "+literal(row["after"]),""])
            for detail in row["changes"]:
                output.extend([literal(detail),""])
            for check in row["checks"]:
                links=" · ".join(f'[{literal(a["label"])}]({a["url"]})' for a in check["links"])
                output.extend([f'- {check["rule"]} 本次检查 · {check["status"]} · '+links,""])
    output.extend(["## 规则与依据",""])
    for f in m["checks"]:
        output.extend([f'### {literal(f["id"])} · {literal(f["title"])} · {f["status"]}',""])
        if not sign and f["id"].startswith("I02-") and f["scope_label"]:
            output.extend(["本单涉及 · " + literal(f["scope_label"]), ""])
        if sign:
            if f["scope_label"]:
                output.extend([literal(f["scope_label"]),""])
            output.extend(["财务复核"+(" · "+f["review_state"] if f.get("review_state") else ""),""])
            if f.get("reviews"):
                for note in f["reviews"]:
                    output.extend(review_markdown(note))
            else:
                output.extend(["签收时未留存本项逐项处置。" if sign["journal_hash"] else "历史签收未封存逐项处理记录。",""])
            output.extend(["系统检查 · "+f["status"],""])
        output.extend([literal(f["detail"]),""])
        if f.get("categories"):
            output.extend("- "+literal(text) for text in f["categories"])
            output.append("")
        for step in f.get("date_calculation",()):
            output.append("- "+literal(step))
        if f.get("date_calculation"):
            output.append("")
        for reason in f.get("holds",()):
            output.extend(["- "+literal(reason),""])
        output.extend(["执行依据 · "+literal(f["basis"] or "本版未归档"),"",
                       "规则版本 "+literal(f["version"] or "未留存")+f' · [查看检查与原件]({f["url"]})',""])
        for ref in f["refs"]:
            output.extend([f'[{literal(ref["name"])}]({ref["url"]})',""])
            if ref["quote"]:
                output.extend(["> "+literal(ref["quote"]).replace("\n","\n> "),""])
    output.extend(["## 原件与版本","",f'底稿 SHA-256 `{m["sha256"]}`',"","规则版本 "+literal(m["version"] or "未留存"),""])
    if sign:
        output.extend([f'财务签收 SHA-256 `{sign["sha256"]}`',""])
        if sign["journal_hash"]:
            output.extend([f'逐项处理记录 · R{sign["source_rev"]} · {sign["count"]} 条 · SHA-256 `{sign["journal_hash"]}`',""])
        output.extend([f'[下载 R{m["rev"]} 签收证据包]({sign["bundle_url"]})',"","将证据包放在项目目录，运行下方命令核对原件、底稿和财务签收。","",
                       '```sh',sign['verify_command'],'```',""])
    if m["corrected"]:
        output.extend(["### 本版采用的字段更正",""])
        for field in m["corrected"]:
            output.extend([f'- [{literal(field["name"])}]({field["url"]})',""])
    for d in m["docs"]:
        source=d.get("mail_source")
        origin=f' · {literal(source["name"])} 第 {source["part"]} 项' if source else ""
        output.extend([f'- {literal(d["name"])}{origin} · `{d["sha256"]}`',""])
        if d.get("declared_use"):
            output.extend(["  提单人申报用途 · "+literal(d["declared_use"]),""])
    return "\n".join(output)


def response(store,case_id,rev):
    basis=request.args.get("basis","")
    fmt=request.args.get("format","html")
    signoff=request.args.get("signoff")
    check=request.args.get("check")
    if (set(request.args)-{"basis","format","signoff","check"} or any(len(request.args.getlist(k))!=1 for k in request.args)
            or not re.fullmatch(r"[a-f0-9]{64}",basis) or fmt not in {"html","md"}
            or signoff is not None and not re.fullmatch(r"[a-f0-9]{64}",signoff)
            or check is not None and (not signoff or not FINDING.fullmatch(check))):
        raise CaseError("查看报告需要本版底稿摘要及有效的阅读格式。",400)
    bundle=store.report(case_id,rev)
    if bundle["sha256"]!=basis:
        raise CaseError("报告与所选底稿版本的摘要不一致。",409)
    params={"case_id":case_id,"_external":True}
    if g.workspace!="local":
        params["wid"]=g.workspace
    paper=url_for("workpaper",**params)
    docs = store.documents(case_id)
    if payment_mail_files.has_source(bundle["report"],docs):
        folder = store.files/case_id
        payment_mail_files.check(bundle["report"],docs,lambda sha:payment_mail_files.read_saved(folder,sha),
                                 lambda d:payment_mail_files.read_leaf(folder,d))
    cases = url_for(".cases", **{key:value for key,value in params.items() if key != "case_id"})
    model=issue(bundle,paper,cases)
    if signoff:
        payment_signed_report.attach(store,bundle,model,paper,signoff,g.workspace)
        model['signoff']['bundle_url']=url_for('.export',rev=rev,**params)
        model['signoff']['verify_command']=shlex.join(['server/.venv/bin/python','server/verify.py','--rules-from-git','HEAD','--payment-report',basis,signoff,
                                                      f'fish-audit-{case_id[:10]}-R{rev}.zip'])
    if check:
        if not any(f["id"]==check for f in model["checks"]):
            raise CaseError("该项检查未列入所选付款签收报告。",404)
        model["initial_check"]=check
    if fmt=="md":
        result=Response(markdown(model),mimetype="text/markdown")
        suffix="-signed" if signoff else ""
        result.headers.set("Content-Disposition","attachment",filename=f"fish-audit-{case_id[:10]}-R{rev}{suffix}.md")
    else:
        result=Response(render_template("payment-inspection-report.html",report=model),mimetype="text/html")
    result.headers.update({"Cache-Control":"private, no-store","X-Workpaper-SHA256":basis,"X-Workpaper-Revision":str(rev),
                           "X-Content-SHA256":hashlib.sha256(result.get_data()).hexdigest()})
    if signoff:
        result.headers["X-Signoff-SHA256"]=signoff
    return result
