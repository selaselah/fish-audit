"""Three synthetic recipients with distinct contractual cutoffs for PPR002."""

from generate import BUYER, SELLER, embedded_font
from itemized_payment import REFERENCE
from service_period_fixture import write_pdf


SECOND = "南桥演练安装中心"
THIRD = "江北演练技术中心"


def add_contracts(docs):
    def identity(seller,ref):
        return [("contract_id","合同编号",ref),("buyer","采购方",BUYER),("seller","供应方",seller)]
    main=identity(SELLER,REFERENCE)
    docs["d02"]=("contract","设备采购合同",[*main,("payment_deadline","付款期限","凭证确认后3个工作日内（按国务院调休安排）")])
    docs["d03"]=("voucher_confirmation","凭证确认单",[*main,("voucher_confirmed_on","凭证确认日期","2026-09-30"),
                                                 ("voucher_confirmation_status","凭证确认状态","已确认")])
    docs["d04"]=("contract","安装采购合同",[*identity(SECOND,"YL-402"),("payment_deadline","最迟付款日","2026-10-11")])
    docs["d05"]=("contract","技术服务合同",[*identity(THIRD,"YL-403"),("payment_deadline","付款截止日","2026-10-12")])


def browser_intake(request,invoice,docs):
    request["application"]={"planned_on":"2026-10-11"}
    request["total"]="5560.00"
    request["recipients"].extend([
        {"name":SECOND,"reference":"YL-402","amount":"180.00","account":"0001800000002002","expenses":[{"description":"安装费","amount":"180.00"}]},
        {"name":THIRD,"reference":"YL-403","amount":"180.00","account":"0001800000003003","expenses":[]},
    ])
    files=[invoice]
    font=embedded_font("PPR002PaymentDates")
    for doc,(_,title,rows) in list(docs.items())[1:]:
        path=invoice.with_name(title+".pdf")
        write_pdf(path,title,rows,font,"第二期：设备调试后支付尾款。" if doc=="d05" else None)
        files.append(path)
    return {"request":request,"files":[str(p.resolve()) for p in files],"title":"合成演练 · 三个收款人的计划付款日"}
