"""Two service fees, two suppliers, two exact invoices and one joint acceptance record."""

import test_payment_batch as batch
from test_payment_delivery_scope import contract


EXTRA = '设备调试费'
CONTRACTS = ('HT-A101', 'HT-B102')
HEADER = '合同编号 | 供应方 | 验收项目 | 验收结论 | 整改事项'


def application():
    request = batch.application()
    for part, ref in zip(request['expense_lines'][0]['allocations'], CONTRACTS):
        part['reference'] = ref
    second = {**request['expense_lines'][0]['allocations'][1], 'amount':'800'}
    request['expense_lines'].append({'description':EXTRA, 'amount':'800', 'allocations':[second]})
    request['total'] = '5800'
    return request


def items(corrected=False):
    a, b = batch.PARTIES
    return [(CONTRACTS[0], a, batch.PROJECT, '合格', '无'),
            (CONTRACTS[1], b, batch.PROJECT, '合格' if corrected else '不合格', '无' if corrected else '接口需复验'),
            (CONTRACTS[1], b, EXTRA, '合格', '无')]


def obscured_contract():
    rows=items()
    rows[1]=('HT-****',*rows[1][1:])
    _,raw,reading,kind,targets=receipt(rows)
    return '合同号待核联合验收单.pdf',raw,reading,kind,targets


def receipt(rows=None, *, header=HEADER, buyer=batch.PAYER, before=(), after=(), corrected=False, scan=False):
    if rows is None:
        rows = items(corrected)
        if corrected:
            rows[1], rows[2] = rows[2], rows[1]
    facts = [{'field':'acceptance','value':'服务验收单','quote':'服务验收单','region':'top'},
             {'field':'buyer','value':buyer,'quote':'采购方：'+buyer,'region':'top'}]
    number = 'YS-2608' if corrected else 'YS-2605'
    text = [*before,'验收单编号：'+number,header,*(' | '.join(row) for row in rows),
            '验收日期：2026-12-04','验收人签字：张宁',*after]
    raw = batch.original([*facts,*({'quote':line} for line in text)], scan)
    name = ('补交联合验收单' if corrected else '联合验收单') + ('.jpg' if scan else '.pdf')
    return name,raw,{'quality':'readable','facts':facts},'acceptance',[{'expense':1},{'expense':2}]


def materials(acceptance=None):
    a,b = batch.PARTIES
    uses = [[{'expense':1,'allocation':1}],[{'expense':1,'allocation':2},{'expense':2}]]
    first, fields = batch.invoice(a,batch.NUMBERS[0],'3000.00')
    _, second = batch.invoice(b,batch.NUMBERS[1],'2000.00')
    lines = ['项目名称 | 数量 | 含税金额（人民币元）',batch.PROJECT+' | 1 项 | 2000.00',EXTRA+' | 1 项 | 800.00']
    other = batch.original([*second['facts'],*({'quote':t} for t in lines)],False)
    docs = [(a+'发票.pdf',first,fields,'invoice',uses[0]),(b+'发票.pdf',other,second,'invoice',uses[1])]
    for i,party in enumerate(batch.PARTIES):
        clauses = ['交付项目：'+batch.PROJECT] + (['交付项目：'+EXTRA] if i else [])
        raw,_,trace = contract(*clauses,payer=batch.PAYER,seller=party,reference=CONTRACTS[i])
        docs.append((party+'合同.pdf',raw,trace,'contract',uses[i]))
    return [*docs, acceptance or receipt()]
