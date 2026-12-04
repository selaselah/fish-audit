"""A finance reviewer's selection on an archived acceptance page, pinned to one expense."""

from collections import defaultdict
import hashlib
import math
import re

from advance_guarantee import rectangles
from config import CaseError
from field_sources import check_cited_files
from page_pixels import crop, valid_region
from payment_delivery_scope import Material
from payment_fee_acceptance import KEY,TITLE
from payment_identity import literal
from supplements import observations

PURPOSES = {'item':'项目与数量','result':'验收结果','date':'验收日期','signer':'签认位置','reservation':'保留事项'}
FORMAT = 'payment-receipt-region/v1'
ROW = re.compile(r'([^|:：]{1,90}?)\s+(\d{1,8}(?:\.\d{1,3})?\s*(?:个|场|台|套|件|次|人日|人天|批|项|份|小时))\s+(已完成|已交付|已签收|不合格|未通过|部分验收|部分合格|待整改|合格|通过)')
INPUT = {'doc','page','expense','purpose','region','page_sha256'}


def recorded_point(mark):
    return {k:mark[k] for k in INPUT | ({'return_entry'} if 'return_entry' in mark else set())}


def row_columns(line):
    rects=line['rects']
    if len(rects)!=3 or not rectangles(rects):
        return None
    if max(r[1] for r in rects)>=min(r[3] for r in rects) or any(a[2]>=b[0] for a,b in zip(rects,rects[1:])):
        return None
    return [r[0] for r in rects]


def area(line):
    rects=line['rects']
    left,top=min(r[0] for r in rects),min(r[1] for r in rects)
    right,bottom=max(r[2] for r in rects),max(r[3] for r in rects)
    margin=min(.003,(bottom-top)/5)
    return [max(0,math.floor((left-margin)*10000)),max(0,math.floor((top-margin)*10000)),
            min(10000,math.ceil((right+margin)*10000)),min(10000,math.ceil((bottom+margin)*10000))]


def anchors(page):
    if not page['native'] or not page['complete']:
        return []
    result=[]
    columns=None
    last_bottom=0
    for line in page['lines']:
        quote=' '.join(line['quote'].split())
        if quote in ('验收项目 数量 验收结果','验收项目 数量 验收结论'):
            columns=row_columns(line)
            if columns:
                last_bottom=max(r[3] for r in line['rects'])
            continue
        if columns:
            cells=row_columns(line)
            match=ROW.fullmatch(quote)
            if (cells and match and all(abs(a-b)<=.035 for a,b in zip(columns,cells))
                    and 0<=min(r[1] for r in line['rects'])-last_bottom<=.12):
                result.append({'purpose':'item','line':line['line'],'quote':line['quote'],'region':area(line),
                               'project':match[1],'quantity':match[2],'result':match[3]})
                last_bottom=max(r[3] for r in line['rects'])
                continue
            columns=None
        if line['kind'] in {'date','signer'} and rectangles(line['rects']):
            result.append({'purpose':line['kind'],'line':line['line'],'quote':line['quote'],'region':area(line)})
    return result


def pages(report,finding,expense):
    graph=report['graph']
    meta=(finding or {}).get('fee_acceptance',{})
    if (not finding or finding['rule']!='F14' or meta.get('expense')!=expense or expense not in finding['evidence']):
        raise CaseError('请选择本费用的逐项验收检查。',404)
    if not meta['contract']:
        return []
    request=graph['payment_request']
    payee=request['recipients'][int(meta['recipient'].split('/')[-1])-1]
    expected={'buyer':literal(request['payer']),'seller':literal(payee['name']),'contract_id':literal(payee['reference'])}
    docs={d['id']:d for d in graph['documents']}
    nodes={n['id']:n for n in graph['nodes']}
    units=defaultdict(list)
    for page in graph[KEY]['pages']:
        units[page['unit']].append(page)
    facts=defaultdict(list)
    observed=defaultdict(set)
    for fact in graph['facts']:
        unit=fact.get('unit') or fact['doc']
        if fact.get('status')=='disputed':
            continue
        if fact['field'] in expected:
            facts[unit].append(fact)
        elif fact['field'] in {'invoice','contract'} or fact['field'] in {'acceptance','reinspection'} and TITLE.fullmatch(literal(fact['value'])):
            observed[unit].add(fact['field'])
    result=[]
    for unit,sheets in units.items():
        material=Material(unit,sheets)
        doc=docs[sheets[0]['doc']]
        if material.kinds and not material.kinds.issubset({'acceptance','reinspection'}):
            continue
        if not material.kinds and (observed[unit] & {'invoice','contract'} or not (
                material.by_kind['title'] or observed[unit] & {'acceptance','reinspection'} or re.search('验收|复验|交付确认',doc['name']))):
            continue
        if any(material.values(k)-{v} for k,v in expected.items()) or any(literal(f['value'])!=expected[f['field']] for f in facts[unit]):
            continue
        status='identified' if material.complete and material.agrees(expected) else 'manual'
        for p in sheets:
            if p['source_sha256']!=doc['sha256'] or p['page_sha256']!=nodes[f"{p['doc']}/p{p['page']}"]['sha256']:
                raise CaseError('验收单来源与本版页图不一致。',409)
            result.append({'doc':p['doc'],'page':p['page'],'name':doc['name'],'source_sha256':doc['sha256'],
                           'page_sha256':p['page_sha256'],'identity':status,'anchors':anchors(p)})
    return result


def point(value):
    if (not isinstance(value,dict) or set(value) not in (INPUT,INPUT|{'return_entry'}) or not isinstance(value['purpose'],str) or value['purpose'] not in PURPOSES
            or not isinstance(value['doc'],str) or not isinstance(value['expense'],str) or type(value['page']) is not int
            or 'return_entry' in value and (type(value['return_entry']) is not int or value['return_entry']<=0)
            or not isinstance(value['page_sha256'],str) or not valid_region(value['region'])):
        raise CaseError('请选择费用、验收原页、核对项目和有效选区。',400)
    return dict(value)


def reconstruct(report,finding,value,read_image):
    p=point(value)
    if 'return_entry' in p:
        follow=(report.get('supplement') or {}).get('expense_followup') or {}
        if (not finding or follow.get('state')!='matched' or follow.get('finding')!=finding['id']
                or follow['current']['expense']!=p['expense']
                or not any(o['seq']==p['return_entry'] for o in observations(follow['target']))):
            raise CaseError('复查选区须对应本费用在前案签收时的一项退回要求。',409)
    page=next((row for row in pages(report,finding,p['expense']) if (row['doc'],row['page'])==(p['doc'],p['page'])),None)
    if not page or page['page_sha256']!=p['page_sha256']:
        raise CaseError('选区所据验收单、费用归属或页图已变化。',409)
    data=read_image(p['doc'],p['page'])
    if hashlib.sha256(data).hexdigest()!=page['page_sha256']:
        raise CaseError('验收选区的页图摘要不一致。',409)
    box,pixels=crop(data,p['region'])
    with pixels:
        pixel_hash=hashlib.sha256(pixels.tobytes()).hexdigest()
    mark={**p,'format':FORMAT,'finding':finding['id'],'name':page['name'],'source_sha256':page['source_sha256'],
          'identity':page['identity'],'pixel_box':list(box),'region_rgb_sha256':pixel_hash}
    printed=[a for a in page['anchors'] if a['region']==p['region'] and a['purpose']==p['purpose']]
    if len(printed)==1:
        mark['printed']=printed[0]
    return mark


def verify(report,finding,mark,read_image):
    if not isinstance(mark,dict) or not INPUT.issubset(mark) or mark!=reconstruct(report,finding,recorded_point(mark),read_image):
        raise CaseError('财务标记的费用、原页位置、印字或选区像素与底稿不符。',409)


def from_files(db,folder,report,finding,raw):
    try:
        mark=reconstruct(report,finding,raw,lambda d,n:(folder/d/f'{n}.jpg').read_bytes())
    except OSError as exc:
        raise CaseError('无法读取这版验收单的原页影像。',409) from exc
    check_cited_files(db,report['case_id'],folder,report['graph'],[mark])
    return mark
