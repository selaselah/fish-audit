from pathlib import Path

from fee_acceptance_fixture import configure as service_setup
from delivery_scope_fixture import browser_intake as intake
from generate import BUYER,SELLER
from itemized_payment import REFERENCE
from service_acceptance_table import FIRST,FOLLOWUP,TITLE,render


def configure(documents):
    service_setup(documents)
    parties=[('buyer','采购单位',BUYER),('seller','服务单位',SELLER),('contract_id','关联合同',REFERENCE)]
    for doc,number in [('d03','YS-M-012'),('d04','YS-M-013')]:
        documents[doc]=('acceptance',TITLE,[*parties,('acceptance_number','验收单编号',number),('acceptance_signer','验收人','沈妍')])


def browser_intake(request,invoice,documents):
    fixture=intake(request,invoice,{k:v for k,v in documents.items() if k!='d04'})
    original=Path(fixture['files'][-1]);original.write_bytes(render(BUYER,SELLER,REFERENCE,'YS-M-012',FIRST))
    replacement=invoice.with_name('迁移完成情况复验扫描件.pdf');replacement.write_bytes(render(BUYER,SELLER,REFERENCE,'YS-M-013',FOLLOWUP,scanned=True))
    return {**fixture,'title':'合成演练 · 迁移服务验收表与签认核图','replacement':str(replacement)}
