"""A single receipt records different outcomes for two services in the same contract."""

from delivery_scope_fixture import ANNUAL, MIGRATION, browser_intake as service_intake, configure as service_documents
from generate import BUYER, SELLER, embedded_font
from itemized_payment import REFERENCE
from service_period_fixture import write_pdf


def configure(documents, *, exclude_migration=False):
    service_documents(documents)
    parties=[("buyer","采购方",BUYER),("seller","供应方",SELLER),("contract_id","合同编号",REFERENCE)]
    clauses=[("other","交付项目",ANNUAL),("other","排除项目",MIGRATION)] if exclude_migration else [("other","交付范围",ANNUAL+"、"+MIGRATION)]
    documents["d02"]=("contract","软件服务合同",[*parties,*clauses])
    documents["d03"]=("acceptance","服务验收单",[*parties,("acceptance_number","验收单编号","YS-FW-012"),
        ("other","验收项目",ANNUAL+" | 验收结论：合格"),("other","验收项目",MIGRATION+" | 验收结论：不合格"),
        ("accepted_on","验收日期","2026-11-27"),("acceptance_signer","验收人签字","沈妍（已签字）")])
    documents["d04"]=("acceptance","服务验收单",[*parties,("acceptance_number","验收单编号","YS-FW-013"),
        ("other","验收项目",MIGRATION+" | 验收结论：部分验收"),("accepted_on","验收日期","2026-12-01"),
        ("acceptance_signer","验收人签字","沈妍（已签字）")])


def browser_intake(request, invoice, documents):
    fixture=service_intake(request,invoice,{k:v for k,v in documents.items() if k!="d04"})
    _,title,items=documents["d04"]
    replacement=invoice.with_name("补交的服务验收单.pdf")
    write_pdf(replacement,title,items,embedded_font("ReturnedAcceptance"))
    return {**fixture,"title":"合成演练 · 服务逐项验收与补件","replacement":str(replacement)}
