"""CK010's two service items, with a separately numbered scope annex and a second recipient."""

from generate import BUYER, SELLER, embedded_font
from itemized_payment import INVOICE, REFERENCE
from service_period_fixture import write_pdf

ANNUAL="云端协作系统年度服务"
MIGRATION="实施与数据迁移支持"
ANNEX="FW-010-A"


def configure(documents):
    parties=[("buyer","采购方",BUYER),("seller","供应方",SELLER)]
    documents.clear()
    documents.update({
        "d01":("invoice","增值税普通发票",[*parties,("invoice_id","发票号码",INVOICE),
                ("other","费用项目",ANNUAL+" | 含税金额：人民币 17,700.00 元"),
                ("other","费用项目",MIGRATION+" | 含税金额：人民币 1,060.00 元")]),
        "d02":("contract","软件服务合同",[*parties,("contract_id","合同编号",REFERENCE),
                ("other","交付项目",ANNUAL),("other","交付范围附件编号",ANNEX)]),
        "d03":("other","交付范围附件",[*parties,("other","主合同编号",REFERENCE),
                ("other","附件编号",ANNEX),("other","排除项目",MIGRATION)]),
    })


def browser_intake(request, invoice, documents):
    payee,=request["recipients"]
    payee["amount"]="18760.00"
    payee["expenses"]=[{"description":ANNUAL,"amount":"17700.00","invoice_id":INVOICE},
                       {"description":MIGRATION,"amount":"1060.00","invoice_id":INVOICE}]
    request["total"]="18940.00"
    request["recipients"].append({"name":"南桥演练实施中心","reference":"FW-010-B","account":"0001800000002002","amount":"180.00",
                                  "expenses":[{"description":MIGRATION,"amount":"180.00","invoice_id":"00000000000000812301"}]})
    paths=[]
    font=embedded_font("DeliveryScopeFixture")
    for _,title,items in documents.values():
        path=invoice.with_name(title+".pdf")
        write_pdf(path,title,items,font)
        paths.append(str(path))
    return {"title":"合成演练 · 年度服务与实施交付范围","request":request,"files":paths}
