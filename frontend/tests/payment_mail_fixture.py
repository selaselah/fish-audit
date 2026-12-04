"""A source email with two identically named business documents, and a replacement email."""
from email.message import EmailMessage
from email.policy import SMTP
from pathlib import Path

from acceptance_table_fixture import browser_intake as table_intake


def envelope(path, attachments, replacement=False):
    msg = EmailMessage()
    msg["From"] = "演练经办 <purchasing@example.invalid>"
    msg["To"] = "finance@example.invalid"
    msg["Subject"] = "安装复验补件" if replacement else "设备交付及安装复验"
    msg["Date"] = "Fri, 4 Dec 2026 09:20:00 +0800"
    msg.set_content("操作培训记录待补。" if replacement else "设备已交付，安装费须经现场联调复验。",charset="utf-8")
    if not replacement:
        msg.add_alternative('<p>设备已交付。</p><p>安装费须经现场联调复验。</p>',subtype="html",charset="utf-8")
        msg.set_boundary("audit-mail-alternatives")
    for file in attachments:
        msg.add_attachment(Path(file).read_bytes(),maintype="application",subtype="pdf",filename="付款依据.pdf")
    msg.set_boundary("audit-mail-materials")
    path.write_bytes(msg.as_bytes(policy=SMTP))
    return str(path)


def browser_intake(request,invoice,documents):
    fixture=table_intake(request,invoice,documents)
    invoice_path,*attachments=fixture["files"]
    message=envelope(invoice.with_suffix(".eml"),attachments)
    replacement=envelope(invoice.with_name("安装复验补件.eml"),[fixture["replacement"]],True)
    return {**fixture,"paymentMail":True,"files":[invoice_path,message],"replacement":replacement}


def return_intake(request,invoice,documents):
    from receipt_marks_fixture import browser_intake as receipt_intake
    from service_period_fixture import write_pdf
    from generate import embedded_font

    fixture=receipt_intake(request,invoice,{k:v for k,v in documents.items() if k!="transmittal"})
    transmittal=invoice.with_name("随附清单.pdf")
    write_pdf(transmittal,"资料递送清单",[("other","送达说明","本次共两份文件")],embedded_font("MailReplyList"))
    corrected=fixture["replacement"]
    message=envelope(invoice.with_name("复验邮件.eml"),[transmittal,corrected],True)
    return {**fixture,"replacement":message,"replyLeaf":corrected}
