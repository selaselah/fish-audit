"""Generate paired watermarked payment packets with a qualification on the second acceptance sheet."""

import argparse
import json

from reportlab.pdfgen import canvas

from generate import ROOT, draw_pdf_page, embedded_font, fields


def generate(folder, *, inspection_limit=False):
    folder.mkdir(parents=True, exist_ok=True)
    font = embedded_font("SyntheticRecipientOpinions")
    payer = "青杉演练采购中心"
    references = ("YL-C83","YL-D84") if inspection_limit else ("YL-A71","YL-B72")
    invoice_prefix = "9278300" if inspection_limit else "9267100"
    note = ("验收备注","仅作到货签收，整机性能尚未检验，最终验收另行办理") if inspection_limit else ("付款意见","全部款项暂缓支付")
    rows = [
        {"name":"栖云演练设备中心","amount":"3200.00","account":"0001900000001101","reference":references[0]},
        {"name":"禾川演练服务中心","amount":"5000.00","account":"0002900000001102","reference":references[1]},
    ]
    request = {"payer":payer,"currency":"CNY","total":"8200.00","recipients":rows}
    (folder/"付款申请.json").write_text(json.dumps(request,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    for i, row in enumerate(rows, 1):
        pdf = canvas.Canvas(str(folder/f"合成演练{i}.pdf"),pagesize=(595,842),invariant=1)
        for kind, title in (("合同","采购合同"),("发票","增值税普通发票"),("验收","采购验收单")):
            material = fields(kind,row["reference"],row["amount"],net=row["amount"],tax="0.00",number=invoice_prefix+str(i))
            replacements = {"采购方":payer,"供应方":row["name"]}
            lines = [(label,replacements.get(label,value)) for label,value in material if label!="结算条款"]
            if kind=="合同":
                lines.extend([("付款方式","验收合格后一次性支付全款"),("合同收款账号",row["account"])])
            if i==2 and kind=="验收":
                lines.append(note)
            draw_pdf_page(pdf,title,lines,font=font)
            pdf.showPage()
        pdf.save()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inspection-limit", action="store_true", help="在第二份验收单写入到货签收限制")
    limited = parser.parse_args().inspection_limit
    generate(ROOT/("两家收款人的到货签收" if limited else "两家收款人的验收付款意见"),inspection_limit=limited)
