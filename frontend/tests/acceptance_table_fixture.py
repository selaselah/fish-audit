"""One equipment payment, two installers and a shared, ruled acceptance sheet."""

from generate import BUYER, SELLER, draw_pdf_page, embedded_font
from itemized_payment import REFERENCE
from reportlab.pdfgen import canvas
from service_period_fixture import write_pdf


def configure(documents):
    parties=[("buyer","采购方",BUYER),("seller","供应方",SELLER),("contract_id","合同编号",REFERENCE)]
    documents["d02"]=("contract","设备采购合同",[*parties,("other","交付项目","设备款"),("other","交付项目","安装费")])
    for key,number,day in [("d03","YS-FW-012","2026-11-27"),("d04","YS-FW-013","2026-12-01")]:
        documents[key]=("acceptance","设备验收单",[*parties,("acceptance_number","验收单编号",number),
            ("accepted_on","验收日期",day),("acceptance_signer","验收人签字","沈妍（已签字）")])


def receipt_pdf(path, data, font, result, reservation):
    _,title,fields=data
    pdf=canvas.Canvas(str(path),pagesize=(595,842),invariant=True)
    pdf.setTitle(title)
    draw_pdf_page(pdf,title,[(label,value) for _,label,value in fields[:4]],font=font,spacing=29)
    rows=[("验收项目","验收结论","整改事项"),("设备款","合格","无"),("安装费",result,reservation)]
    pdf.setLineWidth(.5)
    for x in (48,213,333,551):
        pdf.line(x,420,x,516)
    for i in range(4):
        pdf.line(48,516-32*i,551,516-32*i)
    for i,row in enumerate(rows):
        for x,cell in zip((58,223,343),row):
            pdf.drawString(x,494-32*i,cell)
    for i,(_,label,value) in enumerate(fields[4:]):
        pdf.drawString(48,380-29*i,label+"："+value)
    pdf.save()


def browser_intake(request,invoice,documents):
    payee,=request["recipients"]
    payee["amount"]="4900.00"
    payee["expenses"][1]["amount"]="900.00"
    request["recipients"].append({"name":"南桥演练维保公司","reference":REFERENCE,"account":"0001800000002002",
                                  "amount":"180.00","expenses":[{"description":"安装费","amount":"180.00"}]})
    request["total"]="5080.00"
    font=embedded_font("EquipmentReceiptTable")
    contract=invoice.with_name("设备采购合同.pdf")
    _,title,fields=documents["d02"]
    write_pdf(contract,title,fields,font)
    first=invoice.with_name("设备安装验收单.pdf")
    revised=invoice.with_name("设备安装复验记录.pdf")
    receipt_pdf(first,documents["d03"],font,"待复验","现场联调未完成")
    receipt_pdf(revised,documents["d04"],font,"部分验收","操作培训记录待补")
    return {"title":"合成演练 · 设备交货与安装复验","request":request,"files":[str(p) for p in (invoice,contract,first)],
            "replacement":str(revised),"acceptanceTable":True}
