"""Prepare a disposable itemized payment using a real PDF and a deterministic test reader."""

from io import BytesIO
import json
import os
from pathlib import Path
import sys
import time

root=Path(__file__).resolve().parents[2]
os.environ.setdefault("OPENAI_API_KEY","offline-regression")
sys.path[:0]=[str(root/"server"),str(root/"docs"/"samples")]
from itemized_payment import generate, TITLE, REFERENCE, INVOICE
from generate import BUYER, SELLER, draw_pdf_page, embedded_font
from reportlab.pdfgen import canvas
from jobs import Worker
from main import create_app
from storage import Store

parties=[("buyer","采购方",BUYER),("seller","供应方",SELLER),("contract_id","合同编号",REFERENCE),
         ("total","含税总额","4,900.00"),("currency","币种","人民币"),("unit","金额单位","元")]
contract=[*parties,("payment_term","结算条款","验收合格后一次性全额结算"),("effect_clause","生效条件","双方签字盖章后生效"),
          ("buyer_signature","甲方签署栏","已签字盖章"),("seller_signature","乙方签署栏","待盖章"),("other","交付项目","设备款、安装费")]
acceptance=[*parties,("acceptance_result","验收结论","不合格，安装待整改")]
documents={"d01":("invoice","增值税普通发票",[*parties,("invoice_id","发票号码",INVOICE)]),
           "d02":("contract","设备采购合同",contract),"d03":("acceptance","设备验收单",acceptance)}
corrections="--corrections" in sys.argv
planned_date="--planned-date" in sys.argv
service_period="--service-period" in sys.argv
fee_category="--fee-category" in sys.argv
invoice_number="--invoice-number-review" in sys.argv
delivery_scope="--delivery-scope" in sys.argv
payment_mail="--payment-mail" in sys.argv
acceptance_table=payment_mail or "--acceptance-table" in sys.argv
signoff_holds="--signoff-holds" in sys.argv
fee_acceptance=signoff_holds or acceptance_table or "--fee-acceptance" in sys.argv
mail_reply="--mail-reply" in sys.argv
receipt_marks=mail_reply or "--receipt-marks" in sys.argv
run_progress="--run-progress" in sys.argv
workbook_roster="--workbook-roster" in sys.argv
chat_mismatch="--batch-chat-discrepancy" in sys.argv
shared_invoice="--shared-invoice" in sys.argv
prior_invoice="--prior-invoice" in sys.argv
batch_chat=prior_invoice or shared_invoice or chat_mismatch or "--batch-chat-scope" in sys.argv
batch_fields=batch_chat or "--batch-field-history" in sys.argv
acceptance_identity="--acceptance-identity" in sys.argv
supplier_acceptance=acceptance_identity or "--supplier-acceptance" in sys.argv
batch_allocations=batch_fields or supplier_acceptance or workbook_roster or "--batch-allocations" in sys.argv
if batch_fields or supplier_acceptance:
    sys.path.insert(0,str(root/"server"/"tests"))
    from test_payment_batch import sha
    from supplier_receipt_fixture import application,materials,obscured_contract,receipt
    directory=Path(sys.argv[1]).parent
    split_files,split_readings=[],{}
    if batch_fields:
        from batch_field_fixture import application,materials
        receipts=materials(misread=not batch_chat,equipment_price="750.00" if chat_mismatch else "800.00")
        if prior_invoice:
            from test_payment_invoice_history import sample, CODES
            current_request, receipts = sample(CODES[1])
            past_request, past_files = sample(CODES[0])
            receipts += [("前案" + name, raw, reading, kind, targets) for name, raw, reading, kind, targets in past_files]
            if "--invoice-return" in sys.argv:
                from test_payment_invoice_returns import equipment_invoice, NEW_NUMBER
                receipts.append(equipment_invoice())
        if chat_mismatch and "--chat-return" in sys.argv:
            from test_payment_delivery_scope import contract
            name,raw,reading,kind,targets=materials(misread=False)[1]
            receipts.append(("补交"+name,raw,reading,kind,targets))
            request=application()
            service,equipment=request["expense_lines"][1:]
            part=equipment["allocations"][0]
            raw,_,reading=contract("交付项目："+service["description"],"交付项目："+equipment["description"],
                                   payer=request["payer"],seller=part["name"],reference=part["reference"])
            receipts.append(("乙方交付范围合同.pdf",raw,reading,"contract",targets))
    else:
        receipts=[*materials(),receipt(corrected=True)]
    if acceptance_identity:
        receipts.append(obscured_contract())
    for name,raw,reading,kind,targets in receipts:
        path=directory/name
        if "--serve" not in sys.argv:
            path.write_bytes(raw)
        split_files.append(str(path))
        split_readings[sha(path.read_bytes())]=reading
elif batch_allocations:
    sys.path.insert(0,str(root/"server"/"tests"))
    from test_payment_batch import application,invoice,original,PARTIES,NUMBERS,sha
    from test_payment_attachment_citations import invoice_with_detail_page, joined_pages
    directory=Path(sys.argv[1]).parent
    split_files,split_readings=[],{}
    for i,(party,number,amount) in enumerate(zip((*PARTIES,PARTIES[1],PARTIES[0]),(*NUMBERS,NUMBERS[1],NUMBERS[0]),
                                                ("3000.00","1700.00","2000.00","2800.00")),1):
        raw,reading=(invoice_with_detail_page if i==2 else invoice)(party,number,amount)
        pdf=directory/f"演练发票{i}.pdf"
        if "--serve" not in sys.argv:
            pdf.write_bytes(raw)
        split_files.append(str(pdf))
        split_readings[sha(pdf.read_bytes())]=reading
    roster=directory/"合成具名分配清单.pdf"
    field={"field":"other","value":"FK-TEST-01","quote":"清单编号：FK-TEST-01","region":"top"}
    short_roster=directory/"合成现场服务费分配清单.pdf"
    duplicate_roster=directory/"待核具名分配清单.pdf"
    header={"quote":"收款人 | 本次金额（人民币元）"}
    if "--serve" not in sys.argv:
        front=original([field,header,{"quote":PARTIES[0]+" | 3000.00"}],False)
        back=original([{"quote":"现场服务费 · 续页"},header,{"quote":PARTIES[1]+" | 1700.00"}],False)
        short_roster.write_bytes(joined_pages(front,back))
        duplicate_roster.write_bytes(original([field,header,{"quote":PARTIES[0]+" | 3000.00"},{"quote":PARTIES[0]+" | 2000.00"}],False))
        roster.write_bytes(original([field,header,
                                     {"quote":PARTIES[0]+" | 3000.00"},{"quote":PARTIES[1]+" | 2000.00"}], False))
    split_readings[sha(roster.read_bytes())]={"facts":[field],"quality":"readable"}
    split_readings[sha(duplicate_roster.read_bytes())]=split_readings[sha(roster.read_bytes())]
    split_readings[sha(short_roster.read_bytes())]=(split_readings[sha(roster.read_bytes())],{"facts":[],"quality":"readable"})
    if workbook_roster:
        from test_payment_workbook import roster_book
        roster, short_roster, duplicate_roster = (p.with_suffix(".xlsx") for p in (roster, short_roster, duplicate_roster))
        if "--serve" not in sys.argv:
            def corrected(book, sheet):
                sheet.title = "更正分配"
                sheet.move_range("A4:D6", rows=3)
            roster.write_bytes(roster_book(2000, setup=corrected))
            short_roster.write_bytes(roster_book())
            duplicate_roster.write_bytes(roster_book(2000, setup=lambda b,s:setattr(s["B6"],"value",PARTIES[0])))
        for path in (roster, short_roster, duplicate_roster):
            split_readings[sha(path.read_bytes())]={"facts":[],"quality":"readable"}
if receipt_marks:
    from receipt_marks_fixture import configure,browser_intake
    configure(documents)
    if mail_reply:
        from payment_mail_fixture import return_intake as browser_intake
        documents["transmittal"]=("other","资料递送清单",[("other","送达说明","本次共两份文件")])
elif payment_mail:
    from acceptance_table_fixture import configure
    from payment_mail_fixture import browser_intake
    configure(documents)
elif acceptance_table:
    from acceptance_table_fixture import configure,browser_intake
    configure(documents)
elif fee_acceptance:
    from fee_acceptance_fixture import configure,browser_intake
    configure(documents, exclude_migration=signoff_holds)
elif delivery_scope:
    from delivery_scope_fixture import configure, browser_intake
    configure(documents)
elif service_period:
    from service_period_fixture import add_contracts, browser_intake
    add_contracts(documents)
elif planned_date:
    from planned_date_fixture import add_contracts, browser_intake
    add_contracts(documents)

def extract(page):
    if batch_allocations:
        deadline=time.monotonic()+45
        while not (directory/"release-allocations").exists():
            if time.monotonic()>deadline: raise RuntimeError("browser did not release the batch payment")
            time.sleep(.05)
        source, = page.parent.glob("original.*")
        out=split_readings[sha(source.read_bytes())]
        if isinstance(out, tuple):
            out = out[int(page.stem) - 1]
        return out,{"model":"fixture","output":out,"check":{"model":"fixture","output":{"checks":[
            {"index":str(i),"support":"clear"} for i in range(1,len(out["facts"])+1)]}}}
    key=page.parent.name
    if fee_acceptance or receipt_marks:
        import pypdfium2
        with pypdfium2.PdfDocument(page.parent/"original.pdf") as source:
            text=source[0].get_textpage().get_text_bounded().strip()
            if mail_reply and "资料递送清单" in text:
                key="transmittal"
            elif "YS-FW-013" in text or receipt_marks and key=="d03" and not text:
                key="d04"
    kind,title,items=documents[key]
    readings=[(kind,title,title),*((field,value,label+"："+value) for field,label,value in items)]
    facts=[{"field":k,"value":v,"quote":q,"region":"top"} for k,v,q in readings]
    if corrections or invoice_number:
        for fact in facts:
            if fact["field"]=="invoice_id":
                fact.update(value="0"+INVOICE,quote="发票号码：0"+INVOICE)
            if corrections and fact["field"]=="acceptance_result":
                fact.update(value="合格",quote="验收结论：合格")
    out={"quality":"readable","facts":facts}
    return out, {"model":"fixture","output":out,"check":{"model":"fixture","output":{"checks":[
        {"index":str(n),"support":"clear"} for n in range(1,len(facts)+1)]}}}

folder=Path(sys.argv[1])
if run_progress:
    from payment_run_fixture import RunStore
    store=RunStore(folder)
else:
    store=Store(folder)
def audit(graph,findings):
    if "--serve" in sys.argv and (corrections or (invoice_number or batch_fields) and any(f.get("amendment") for f in graph["facts"])):
        deadline=time.monotonic()+30
        while not (folder.parent/"release-recalculation").is_file():
            if time.monotonic()>deadline: raise RuntimeError("browser did not observe recalculation")
            time.sleep(.05)
    return [],{"model":"fixture","output":{"followups":[]}}
worker=Worker(store,extract,audit)
app=create_app(store,worker)
if "--serve" in sys.argv:
    from waitress import serve
    assert (corrections or service_period or planned_date or fee_category or invoice_number or delivery_scope or fee_acceptance or receipt_marks or run_progress or batch_allocations) and folder.resolve()==Path(os.environ["AUDIT_DATA_DIR"]).resolve() and int(os.environ["PORT"]) not in (8000,8010)
    if batch_chat:
        import payment_chat
        def select_answer(model,instruction,content,schema,name):
            assert name=="payment_chat_sources"
            data=json.loads(content[0]["text"])
            if prior_invoice:
                matches = list(data.get("invoice_history", {}))
                return {"requested_record":"invoice_history", "answer":{"kind":"findings","refs":matches}}, {"model":"fixture","response_id":"signed-browser-qa"}
            if "整笔" in data["question"]:
                answer={"kind":"payment","refs":list(data["rows"])[:3]}
            elif shared_invoice and "重复引用" in data["question"]:
                answer={"kind":"findings","refs":list(data["invoice_items"])}
            elif "全部" in data["question"]:
                answer={"kind":"invoice_inventory"}
            elif "合同" in data["question"]:
                answer={"kind":"findings","refs":[k for k,*_ in data["checks"] if k.startswith("F13-")]}
            else:
                deadline=time.monotonic()+45
                while not (directory/"release-chat").is_file():
                    if time.monotonic()>deadline: raise RuntimeError("browser did not release the answer")
                    time.sleep(.05)
                answer={"kind":"invoice_items","refs":list(data["invoice_items"])}
            return {"answer":answer},{"model":"fixture","response_id":"scoped-browser-qa"}
        payment_chat.structured=select_answer
    worker.start()
    serve(app,host="127.0.0.1",port=int(os.environ["PORT"]))
    raise SystemExit
req,path=generate(folder.parent/"invoice")
if "--inspection" in sys.argv or corrections or run_progress:
    req["recipients"].append({"name":"南桥演练维保公司","amount":"180.00","reference":"NT-WB-082","account":"0001800000002002",
                              "expenses":[{"description":"安装费","amount":"180.00"}]})
    req["total"]="5380.00"
client=submitter=app.test_client()
team="--team" in sys.argv
prefix="/api"
workspace=None
headers={"Idempotency-Key":"single-itemized-payment-browser"}
review_headers={}
def register(login,name,invite=None):
    account=app.test_client()
    result=account.post("/api/auth/register",json={"login":login,"name":name,"password":"synthetic-expenses-17",
                        "workspace":"费用行验收企业","invite":invite})
    assert result.status_code==201,result.json
    return account,result.json["selected"],{"X-CSRF-Token":result.json["csrf"]}

if team:
    admin,workspace,admin_headers=register("expense-admin","演练负责人陆宁")
    prefix+="/w/"+workspace
    members={}
    for role,name in (("employee","演练员工林悦"),("auditor","演练财务陈珂"),("legal","演练法务许衡")):
        response=admin.post("/api/workspaces/"+workspace+"/invites",headers=admin_headers,json={"role":role})
        assert response.status_code==201,response.json
        members[role]=register("expense-"+role,name,response.json["token"])
    submitter,_,employee_headers=members["employee"]
    client,_,review_headers=members["auditor"]
    headers.update(employee_headers)
if batch_fields:
    request=application()
    if prior_invoice:
        from prior_invoice_fixture import signed_parent
        (directory/"release-allocations").touch()
        prior = signed_parent(store, worker, prefix, review_headers, client, admin if team else app.test_client(),
                              admin_headers if team else {}, past_request, past_files, approve=team and "--invoice-return" in sys.argv)
        if team:
            register("expense-outside","外部演练财务")
        correction = {"replacement": split_files[-1], "number": NEW_NUMBER} if "--invoice-return" in sys.argv else {}
        print(json.dumps({"workspace":workspace, "request":current_request, "files":split_files[:2], "prior":prior, **correction}))
        raise SystemExit
    if shared_invoice:
        service,extra=request["expense_lines"][1:]
        extra["description"]=service["description"]
        if "--balanced" in sys.argv:
            service["allocations"][1]["amount"]="1200"
            service["amount"]="4200"
            request["total"]="5600"
    print(json.dumps({"workspace":workspace,"request":request,"files":split_files[:2],"supplement_files":split_files[2:]}))
    raise SystemExit
if supplier_acceptance:
    print(json.dumps({"workspace":workspace,"request":application(),"files":split_files[:5],"corrected_receipt":split_files[5],
                      "obscured_receipt":split_files[6] if acceptance_identity else None}))
    raise SystemExit
if batch_allocations:
    print(json.dumps({"workspace":workspace,"request":application(),"files":split_files[:3],"short_first":split_files[3],"roster":str(roster),"short_roster":str(short_roster),"duplicate_roster":str(duplicate_roster)}))
    raise SystemExit
if invoice_number:
    if not team:
        admin,admin_headers=app.test_client(),{}
        assert admin.post("/api/local/review-identity",json={"role":"admin"}).status_code==200
    else:
        register("expense-outside","外部演练财务")
    publish=admin.put(prefix+"/rules/expense-categories",headers=admin_headers,json={"revision":0,"entries":[
        {"item":"设备款","category":"设备采购"},{"item":"安装费","category":"安装服务"}]})
    assert publish.status_code==200,publish.json
if fee_category or invoice_number:
    req["application"]={"category":"设备采购"}
    req["recipients"][0]["expenses"][1]["category"]="办公用品"
    req["recipients"].append({"name":"南桥演练维保公司","amount":"180.00","reference":"NT-WB-082","account":"0001800000002002",
                              "expenses":[{"description":"安装费","amount":"180.00","invoice_id":"00000000000000812301"}]})
    req["total"]="5380.00"
    print(json.dumps({"workspace":workspace,"request":req,"files":[str(path.resolve())],"title":"合成演练 · PPR003 同票设备与安装费用类别"}))
    raise SystemExit
if service_period or planned_date or delivery_scope or fee_acceptance or receipt_marks:
    print(json.dumps({"workspace":workspace,**browser_intake(req,path,documents)}))
    raise SystemExit
files=[(BytesIO(path.read_bytes()),path.name)]
for _,title,items in (documents["d02"],documents["d03"]):
    pdf=BytesIO()
    sheet=canvas.Canvas(pdf,pagesize=(595,842),invariant=1)
    draw_pdf_page(sheet,title,[(label,value) for _,label,value in items],font=embedded_font("ExpenseReviewSources"),spacing=29)
    sheet.save()
    pdf.seek(0)
    files.append((pdf,title+".pdf"))
form={"title":TITLE,"submitter_department":"演练财务部","payment_request":json.dumps(req),
      "files":files}
if not team:
    form["submitter_name"]="演练人员"
post=submitter.post(prefix+"/payment-requests",headers=headers,data=form)
assert post.status_code==202,post.json
cid=post.json["id"]
if run_progress:
    print(json.dumps({"case":cid,"workspace":workspace,"request":req,"title":TITLE}))
    raise SystemExit
worker.run(store.claim())
report_url="/cases/"+cid+"/reports/1"
result=client.get(prefix+report_url).json
if corrections:
    invoice=next(f for f in result["report"]["graph"]["facts"] if f["field"]=="invoice_id")
    rerun=client.post(prefix+"/cases/"+cid+"/amend",headers=review_headers,json={"rev":1,"doc":invoice["doc"],"page":1,"target":invoice["id"],
                      "field":"invoice_id","value":INVOICE,"quote":"发票号码："+INVOICE,"region":"top","reviewer":"演练财务陈珂","note":"核对发票原行，原识别多录一位零。"})
else:
    assert [l["result"]["verdict"] for l in result["expense_review"]["groups"][0]["lines"]]==["review","reject"],result["expense_review"]
    rerun=client.post(prefix+"/cases/"+cid+"/rerun",headers=review_headers,json={"rev":1})
assert rerun.status_code==202,rerun.json
worker.run(store.claim())
assert client.get(prefix+"/cases/"+cid).json["rev"]==2
if team and corrections:
    second=client.get(prefix+report_url[:-1]+"2").json
    params={"basis":second["sha256"],"fact":invoice["id"],"scope":"payment/expense/1/2"}
    context={"screen":"case","case_id":cid,"rev":2,"field_history":invoice["id"],"history_basis":second["sha256"],"history_scope":params["scope"]}
    outside=register("expense-outside","演练外部账号")
    for account,wid,csrf in [members["employee"],members["legal"],outside]:
        path="/api/w/"+wid+"/cases/"+cid+"/reports/2/field-history"
        expected=403 if wid==workspace else 404
        assert account.get(path,query_string=params).status_code==expected
        denied=account.post("/api/w/"+wid+"/walkthrough",headers=csrf,json={"id":"d"*32,"text":"合成费用更正记录","context":context})
        assert denied.status_code==expected,(denied.status_code,denied.json)
    assert admin.get(prefix+report_url[:-1]+"2/field-history",query_string=params).status_code==200
    invalid={**context,"history_scope":"payment/expense/2/1"}
    assert client.post(prefix+"/walkthrough",headers=review_headers,json={"id":"e"*32,"text":"合成范围混用","context":invalid}).status_code==404
elif team:
    fee=result["expense_review"]["groups"][0]["lines"][1]
    source=fee["sources"][0]
    context={"screen":"case","case_id":cid,"rev":1,"tab":"report","payrow":"1","expense":fee["key"],
             "expense_rule":fee["checks"][1],"dialog":"page-dialog","doc":source["doc"],"page":source["page"],"line":source["line"],
             "raw_ref":f"expense-item/{source['doc']}/p{source['page']}/l{source['line']}"}
    outside=register("expense-outside","演练外部账号")
    for account,wid,csrf in [members["employee"],members["legal"],outside]:
        base="/api/w/"+wid
        expected=403 if wid==workspace else 404
        assert account.get(base+report_url).status_code==expected
        assert account.get(base+report_url+"/review-sources",query_string={"finding":fee["checks"][1]}).status_code==expected
        assert account.get(base+report_url+"/documents/d01/page-citations",query_string={"basis":result["sha256"],"page":1}).status_code==expected
        assert account.get(base+report_url+"/inspection-report",query_string={"basis":result["sha256"],"format":"md"}).status_code==expected
        mark={"key":"restricted-source-review","sha256":result["sha256"],"finding":fee["checks"][1],"action":"note","expected":0,
              "note":"合成凭证","sources":[{"expense":fee["key"],"ref":context["raw_ref"]}]}
        assert account.post(base+report_url+"/review-log",headers=csrf,json=mark).status_code==expected
        reply=account.post(base+"/walkthrough",headers=csrf,json={"id":"a"*32,"text":"测试费用引文","context":context})
        assert reply.status_code==expected,(reply.status_code,reply.json)
    assert admin.get(prefix+report_url).status_code==200
print(json.dumps({"case":cid,"workspace":workspace}))
