"""Generate the two-recipient, look-alike contract number exercise."""

import json
from pathlib import Path

from reportlab.pdfgen import canvas

from generate import BUYER, draw_pdf_page, embedded_font, fields


def generate(folder):
    folder.mkdir(parents=True, exist_ok=True)
    font = embedded_font("SyntheticPaymentParties")
    rows = [
        {"name":"云桥演练设备中心", "reference":"YL-01", "amount":"3200.00", "account":"0001900000001001"},
        {"name":"玉禾演练服务中心", "reference":"YL-002", "amount":"5000.00", "account":"0002900000001002"},
    ]
    instruction = {"payer":BUYER, "currency":"CNY", "total":"8200.00", "recipients":rows}
    (folder/"付款申请.json").write_text(json.dumps(instruction, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    for index, row in enumerate(rows, 1):
        number = "YL-0①" if index == 1 else row["reference"]
        total = "3,200.00" if index == 1 else "5,000.00"
        account = " ".join(row["account"][i:i+4] for i in range(0,len(row["account"]),4))
        pages = [("合同","采购合同")]
        if index == 2:
            pages.extend([("发票","增值税普通发票"),("验收","采购验收单")])
        pdf = canvas.Canvas(str(folder/f"合成演练{index}.pdf"),pagesize=(595,842),invariant=1)
        for kind, title in pages:
            printed = [(key,row["name"] if key=="供应方" else value) for key,value in
                       fields(kind,number,total,tax="0.00",net=total,number="00000000000000022346")]
            if kind == "合同":
                printed.append(("合同收款账号",account))
            draw_pdf_page(pdf,title,printed,font=font)
            pdf.showPage()
        pdf.save()


if __name__ == "__main__":
    generate(Path(__file__).parent/"generated"/"相似合同编号的两方分款")
