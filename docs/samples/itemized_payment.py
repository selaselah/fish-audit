"""Generate one watermarked payment with two expenses billed by the same supplier."""

import json
from pathlib import Path
from reportlab.pdfgen import canvas
from generate import BUYER, SELLER, ROOT, draw_pdf_page, embedded_font, fields

TITLE = "合成演练 · 同一收款人的设备款与安装费"
REFERENCE = "YL-FY-23119"
INVOICE = "00000000000000023119"


def generate(folder):
    folder.mkdir(parents=True,exist_ok=True)
    request = {"payer":BUYER,"currency":"CNY","total":"5200.00",
               "recipients":[{"name":SELLER,"amount":"5200.00","reference":REFERENCE,"account":"0001900000001001",
                              "expenses":[{"description":"设备款","amount":"4000.00","invoice_id":INVOICE},
                                          {"description":"安装费","amount":"1200.00","invoice_id":INVOICE}]}]}
    (folder/"付款申请.json").write_text(json.dumps(request,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    font = embedded_font("SyntheticItemizedPayment")
    path = folder/"设备与安装费用发票.pdf"
    pdf = canvas.Canvas(str(path),pagesize=(595,842),invariant=1)
    pdf.setTitle("合成演练 · 设备与安装费用发票")
    rows = fields("发票",REFERENCE,"4,900.00",tax="0.00",net="4,900.00",number=INVOICE)
    rows = [(k, "设备及安装" if k=="采购标的" else v) for k,v in rows]
    draw_pdf_page(pdf,"增值税普通发票",rows,font=font,spacing=24)
    pdf.setFont(font,15)
    for y,line in [(340,"项目名称 | 数量 | 含税金额（人民币元）"),(308,"设备款 | 1 台 | 4,000.00"),(276,"安装费 | 1 项 | 900.00")]:
        pdf.drawString(48,y,line)
    pdf.save()
    return request,path


if __name__=="__main__":
    generate(ROOT/"同一收款人的两项费用")
