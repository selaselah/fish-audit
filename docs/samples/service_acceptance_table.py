"""Synthetic counterpart to the service-delivery table in the supplied interaction prototype."""

from io import BytesIO

import pypdfium2
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from generate import WATERMARK, embedded_font

TITLE = '服务交付与验收确认单'
FIRST = [('协作平台账号配置','36 个','已完成'),('历史项目空间迁移','12 个','已完成'),('管理员操作培训','2 场','已完成')]
FOLLOWUP = [('历史项目空间迁移','9 个','已完成'),('历史项目空间迁移','3 个','待整改')]


def render(buyer,seller,contract,number,rows,*,scanned=False):
    out=BytesIO(); sheet=Canvas(out,pagesize=(595,842),invariant=1);font=embedded_font('ServiceDeliveryTable')
    sheet.setFont(font,10);sheet.drawString(45,798,WATERMARK)
    sheet.setFont(font,22);sheet.drawString(45,748,TITLE);sheet.setFont(font,14)
    for i,(label,value) in enumerate([('验收单编号',number),('关联合同',contract),('采购单位',buyer),('服务单位',seller)]):
        sheet.drawString(45,697-i*30,label+'：'+value)
    for i,row in enumerate([('验收项目','数量','验收结果'),*rows]):
        for x,value in zip((45,306,428),row):
            sheet.drawString(x,546-i*43,value)
    sheet.drawString(45,332,'验收意见：请逐项核对服务完成情况及验收范围。')
    sheet.drawString(45,276,'验收人：沈妍');sheet.drawString(45,236,'验收日期：2026 年 11 月 27 日' if not scanned else '验收日期：2026 年 12 月 1 日')
    sheet.save()
    if not scanned:
        return out.getvalue()
    scan=BytesIO();flat=Canvas(scan,pagesize=(595,842),invariant=1)
    with pypdfium2.PdfDocument(out.getvalue()) as doc:
        flat.drawImage(ImageReader(doc[0].render(scale=1.6).to_pil().convert('RGB')),0,0,width=595,height=842)
    flat.save();return scan.getvalue()
