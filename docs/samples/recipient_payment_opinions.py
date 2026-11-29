"""Generate two watermarked payment packets. Only the second acceptance sheet requests a hold."""

import json
from pathlib import Path

from reportlab.pdfgen import canvas

from generate import ROOT, draw_pdf_page, embedded_font, fields


def generate(folder):
    folder.mkdir(parents=True, exist_ok=True)
    font = embedded_font("SyntheticRecipientOpinions")
    payer = "青杉演练采购中心"
    rows = [
        {"name":"栖云演练设备中心","amount":"3200.00","account":"0001900000001101","reference":"YL-A71"},
        {"name":"禾川演练服务中心","amount":"5000.00","account":"0002900000001102","reference":"YL-B72"},
    ]
    request = {"payer":payer,"currency":"CNY","total":"8200.00","recipients":rows}
    (folder/"付款申请.json").write_text(json.dumps(request,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    for i, row in enumerate(rows, 1):
        pdf = canvas.Canvas(str(folder/f"合成演练{i}.pdf"),pagesize=(595,842),invariant=1)
        for kind, title in (("合同","采购合同"),("发票","增值税普通发票"),("验收","采购验收单")):
            material = fields(kind,row["reference"],row["amount"],net=row["amount"],tax="0.00",number=f"9267100{i}")
            replacements = {"采购方":payer,"供应方":row["name"]}
            lines = [(label,replacements.get(label,value)) for label,value in material if label!="结算条款"]
            if kind=="合同":
                lines.extend([("付款方式","验收合格后一次性支付全款"),("合同收款账号",row["account"])])
            if i==2 and kind=="验收":
                lines.append(("付款意见","全部款项暂缓支付"))
            draw_pdf_page(pdf,title,lines,font=font)
            pdf.showPage()
        pdf.save()


if __name__ == "__main__":
    generate(ROOT/"两家收款人的验收付款意见")
