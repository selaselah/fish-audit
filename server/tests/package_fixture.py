"""A fictional supplier email and an itemized settlement ZIP, created only in tests."""

import base64
import warnings
from email.message import EmailMessage
from email.policy import SMTP
from io import BytesIO
from zipfile import ZipFile, ZIP_DEFLATED

from PIL import Image
from workbook_fixture import sample_workbook


def package_files():
    pdf = BytesIO()
    with Image.new("RGB",(80,110),"white") as first, Image.new("RGB",(110,80),"#dce9fb") as second:
        first.save(pdf,format="PDF",save_all=True,append_images=[second])
    book = sample_workbook()
    archive = BytesIO()
    with ZipFile(archive,"w",ZIP_DEFLATED) as out:
        out.writestr("验收/","")
        out.writestr("验收/签收单.pdf",pdf.getvalue())
        out.writestr("结算明细.xlsx",book)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore",UserWarning)
            out.writestr("备注.txt","第一份".encode())
            out.writestr("备注.txt","第二份".encode())
    message = EmailMessage()
    message["From"] = "合成供应商 <supplier@example.invalid>"
    message["To"] = "核算组 <finance@example.invalid>"
    message["Subject"] = "现场验收与安装费用"
    message["Date"] = "Thu, 3 Dec 2026 15:20:00 +0800"
    message.set_content("本邮件附现场结算包。\n安装费待项目负责人签收后结算。\n设备款另行核对。",charset="utf-8")
    message.add_alternative('<html><head><title>内部标题</title></head><body><p>现场验收</p>'
                            '<p>安装费待签收。</p><img src="https://mail-image.example.invalid/pixel"></body></html>',
                            subtype="html",charset="utf-8")
    message.add_attachment(archive.getvalue(),maintype="application",subtype="zip",filename="现场结算.zip")
    return message.as_bytes(policy=SMTP), archive.getvalue(), pdf.getvalue(), book


if __name__=="__main__":
    print(base64.b64encode(package_files()[0]).decode("ascii"))
