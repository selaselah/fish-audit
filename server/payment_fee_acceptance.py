"""Locate the acceptance actually recorded for one item on a submitted payment."""

from collections import Counter, defaultdict
import hashlib
import re

from advance_guarantee import literal_day, rectangles
from payment_batch import payment_type
from payment_delivery_scope import IDENTIFIER, Material, VERSION_CUE, line_key, requested
from payment_identity import PREFIX, bound_reading, literal
from quality_references import incomplete_number
from protocol import canonical

KEY = 'payment_fee_acceptance'
FORMAT = 'payment-fee-acceptance/1'
SINCE = '2026.12.04.06'
TABLE_FORMAT = 'payment-fee-acceptance/2'
TABLE_SINCE = '2026.12.04.09'
SUPPLIER_TABLE = 'payment-fee-acceptance/3'
SUPPLIER_SINCE = '2026.12.05.06'
IDENTITY_TABLE = 'payment-fee-acceptance/4'
IDENTITY_SINCE = '2026.12.05.07'
SUPPLIER_FORMATS = {SUPPLIER_TABLE, IDENTITY_TABLE}
RULE = ('本项费用的验收记载', '将本项费用与同一合同、采购方及供应方的验收项目核对。分别查验项目结论、验收阶段、日期与签认原件。')
TITLE = re.compile(r'[\w·（）() -]{0,32}(?:验收单|验收报告|验收记录|验收确认单|验收确认书|复验单|复验报告)')
PARTS = {'subject': {'验收项目','验收标的','采购标的','项目名称','标的名称','服务项目','货物名称'},
         'result': {'验收结果','验收结论','复验结果','复验结论'}, 'number': {'验收单编号','验收单号','验收报告编号','复验单编号'},
         'stage': {'验收阶段','验收范围','验收批次','复验范围'}, 'date': {'验收日期','验收时间','复验日期'},
         'signer': {'验收人','验收人签字','验收人签认','验收签认','验收人员签字','验收签字','签认人','复验签认'},
         'note': {'验收备注','遗留事项','整改事项','保留事项','验收限制','签收说明','验收保留意见'}}
KIND = {label:field for field,labels in PARTS.items() for label in labels}
CLEAN = {'无','无异常','无遗留事项','无保留意见','无整改事项'}
PARTIAL = {'部分验收','部分通过','部分合格','分批验收','初验','仅到货签收','仅作到货签收','待整改','附条件通过'}
FINAL = {'全部','全部交付','全部交付终验','全部交付最终验收','全部标的最终验收','最终验收','整体验收','终验','全量验收'}
PASS = {'通过','合格','验收通过','验收合格','终验合格','最终验收合格'}
FAIL = {'不合格','验收不合格','未通过','验收未通过','拒收','最终验收不合格','终验不合格'}
ITEM_RESULT = re.compile(r'([^|]+?)\s*\|\s*(?:验收结果|验收结论)\s*:\s*([^|]+)')
PENDING = {'待复验','待补验','待验收','未验收','尚未验收','复验中'}
WHOLE_TABLE = re.compile(r'整单|全单|全表|全部项目|所有项目|以上各项|各项均|整体验收')
TABLE_LABELS = {**KIND,'备注':'note','数量':'quantity','验收数量':'quantity','交付数量':'quantity','交付项目':'subject'}
SUPPLIER_LABELS = {**TABLE_LABELS, **dict.fromkeys(('供应方','供应商','供应商名称','服务单位'),'seller'),
                   **dict.fromkeys(('合同编号','合同号','关联合同'),'contract_id')}
COUNT = re.compile(r'([0-9]{1,9}(?:\.[0-9]{1,4})?)\s*(?:个|项|台|件|套|次|场|批|人|份|组|套件|小时)?')


def part(quote):
    text = literal(quote)
    if TITLE.fullmatch(text):
        return 'title', text
    if VERSION_CUE.search(text):
        return 'version', text
    for field in ('buyer','seller','contract_id'):
        prefix = PREFIX[field].match(text)
        if prefix:
            return field, text[prefix.end():].strip()
    label, sep, value = text.partition(':')
    if sep and label.strip() in {'关联合同','服务单位'}:
        return {'关联合同':'contract_id','服务单位':'seller'}[label.strip()],value.strip()
    if sep and label.strip() in KIND:
        return KIND[label.strip()],value.strip()
    if re.search(r"仅作|仅限|暂收|不作为|不代表|不得|未完成|未交付|未合格|待整改|待复验|待补验|尚未|另行终验|代为交付|第三方供货|不予结算|撤回|除外|附条件|另有约定",text):
        return 'note',text
    return 'other',text


def table_cells(line):
    text = literal(line['quote'])
    if '|' in text:
        if text.startswith('|') and text.endswith('|'):
            text = text[1:-1]
        return 'pipe', [cell.strip() for cell in text.split('|')]
    return 'position', text.split()


def measured_row(line, mode, cells):
    rects = line['rects']
    if not rectangles(rects) or max(r[1] for r in rects)>=min(r[3] for r in rects):
        return False
    if mode=='pipe':
        return True
    return len(rects)==len(cells) and all(a[2]<b[0] for a,b in zip(rects,rects[1:]))


def read_tables(lines, *, suppliers=False):
    """Bind consecutive original rows to their printed headings. A broken table requires review."""
    header = previous = None
    labels = SUPPLIER_LABELS if suppliers else TABLE_LABELS
    allowed = {'subject','result','note','quantity'} | ({'seller','contract_id'} if suppliers else set())
    for line in lines:
        if line['kind']=='version':
            if header and header is previous:
                header['kind'] = 'table_issue'
            header = None
            continue
        mode,cells = table_cells(line)
        label,sep,value = literal(line['quote']).partition(':')
        if mode!='pipe' and sep and label.strip()=='验收意见':
            line.update(kind='table_opinion',value=value.strip())
        fields = [labels.get(cell) for cell in cells]
        if 'subject' in fields and 'result' in fields:
            if header is previous and header:
                header['kind'] = 'table_issue'
            header = previous = line
            columns,layout = fields,mode
            supported = len(set(fields))==len(fields) and set(fields)<=allowed
            line['kind'] = 'table_header' if supported and measured_row(line,mode,cells) else 'table_issue'
            continue
        if not header:
            continue
        # An independently labelled field ends the table, including an explicit whole-receipt reservation.
        if mode!='pipe' and sep and (label.strip() in KIND or line['kind'] in {'buyer','seller','contract_id','number','table_opinion'}):
            if header is previous:
                header['kind'] = 'table_issue'
            header = None
            continue
        if header['kind']=='table_issue':
            line['kind'] = 'table_unresolved'
            continue
        if mode=='position' and 'quantity' in columns and len(cells)==len(columns)+1:
            i=columns.index('quantity')
            if re.fullmatch(r'[0-9]+(?:\.[0-9]+)?',cells[i]) and COUNT.fullmatch(cells[i]+' '+cells[i+1]):
                cells[i:i+2]=[' '.join(cells[i:i+2])]
        ordered = (measured_row(line,mode,cells) and
                   0 < min(r[1] for r in line['rects']) - max(r[3] for r in previous['rects']) <= .12)
        empty = any(not value and not (suppliers and mode=='pipe' and key=='note') for key,value in zip(columns,cells))
        if (mode!=layout or len(cells)!=len(columns) or empty or not ordered or
                mode=='position' and any(abs(r[0]-h[0])>.025 for r,h in zip(line['rects'],header['rects']))):
            header['kind'] = 'table_issue'
            line['kind'] = 'table_unresolved'
            continue
        item = dict(zip(columns,cells))
        count=COUNT.fullmatch(item['quantity']) if 'quantity' in item else None
        if ('quantity' in item and (not count or not re.search('[1-9]',count[1])) or
                item['subject'] in {'合计','总计','全部','汇总'} or WHOLE_TABLE.search(' '.join(item.values()))):
            header['kind'],line['kind'] = 'table_issue','table_unresolved'
            continue
        line.update(kind='subject', table={**item,'header':header['line']})
        previous = line
    if header is previous and header:
        header['kind'] = 'table_issue'


def source_format(graph, version):
    if version is None or version >= SUPPLIER_SINCE:
        if payment_type((graph.get('payment_request') or {}).get('recipients', ())) == 'batch':
            return IDENTITY_TABLE if version is None or version >= IDENTITY_SINCE else SUPPLIER_TABLE
    return TABLE_FORMAT if version is None or version >= TABLE_SINCE else FORMAT


def sources(graph, read_text, read_layout=None, version=None):
    form = source_format(graph,version)
    units = {n['id'] for n in graph['nodes'] if n['type']=='document_section'}
    kinds = defaultdict(set)
    for kind, ids in graph['documents_by_kind'].items():
        for unit in ids:
            kinds[unit].add(kind)
    docs = {d['id']:d for d in graph['documents']}
    gaps = {g['id'] for g in graph['gaps'] if g.get('quality') in {'unreadable','partial','uncovered_title','section_unresolved'}}
    word_ok = {w['doc'] for w in graph.get('acceptance_word_reviews',{}).get('documents',()) if
               w['coverage']=='complete' and not w['count'] and not w['limitations'] and w['original_sha256']==docs[w['doc']]['sha256']}
    confirmed = defaultdict(list)
    for fact in graph['facts']:
        if fact['field']=='acceptance_signer' and fact['status']=='confirmed' and bound_reading(fact):
            source = fact.get('source_line') or {}
            if source.get('text')==fact['quote'] and rectangles(source.get('rects')):
                confirmed[fact['doc'],fact['page'],source['number'],source['text']].append(fact['id'])
    pages=[]
    for node in graph['nodes']:
        if node['type']!='page':
            continue
        doc, page_number = node['id'].split('/p')
        number = int(page_number)
        unit='unit/'+node['id'] if 'unit/'+node['id'] in units else doc
        native=node.get('layer')=='text'
        text=read_text(doc,number) if native else ''
        if native and (not isinstance(text,str) or hashlib.sha256(text.encode()).hexdigest()!=node.get('text_sha256')):
            raise ValueError('验收单原页文字与底稿摘要不符。')
        raw=text.splitlines()
        typed=bool(kinds[unit] & {'acceptance','reinspection'})
        titled=any(TITLE.fullmatch(literal(line)) for line in raw)
        if not (typed or titled or not kinds[unit] and (not native or any('验收' in s or '复验' in s for s in raw))):
            continue
        layout=(read_layout(doc,number) or {}).get('lines',{}) if read_layout and native else {}
        lines=[]
        for n,quote in enumerate(raw,1):
            if not quote.strip():
                continue
            field, value=part(quote)
            line={'line':n,'quote':quote,'kind':field,'value':value,'rects':layout.get(str(n),[])}
            if field=='signer':
                line['confirmed']=confirmed.get((doc,number,n,quote),[])
            lines.append(line)
        if form != FORMAT and native:
            read_tables(lines, suppliers=form in SUPPLIER_FORMATS)
        complete=(native and node.get('clause_text_only') is True and node['id'] not in gaps and
                  (docs[doc]['ext'] not in {'.doc','.docx'} or doc in word_ok))
        pages.append({'unit':unit,'doc':doc,'page':number,'native':native,'complete':complete,'kinds':sorted(kinds[unit]),
                      'source_sha256':docs[doc]['sha256'],'page_sha256':node['sha256'],'text_sha256':node.get('text_sha256'),'lines':lines})
    return {'format':form,'pages':pages}


def printed_receipt(material, *, shared=False):
    """Resolve an omitted title only from a self-contained receipt with an accounted-for body."""
    if len(material.pages)!=1 or not material.complete or len(material.by_kind['title'])!=1:
        return False
    title=material.by_kind['title'][0][1]
    if title['value'] not in {'服务验收单','验收单','设备验收单','采购验收单','服务验收报告','服务交付与验收确认单'} or not rectangles(title['rects']):
        return False
    if not any(rect[1]<.36 for rect in title['rects']):
        return False
    headers={'合成演练资料 仅供系统测试 无交易效力','仅供演示','测试样本'}
    for _,line in material.lines:
        if not rectangles(line['rects']) or line['kind'] in {'version','table_issue'}:
            return False
        if line['kind']=='other' and not (line['line']<title['line'] and literal(line['quote']) in headers):
            return False
        if re.search(r'发票号码|价税合计|发票代码|交付范围|范围变更|范围附件|交付清单|不含项目|补充协议|另附|续页|原验收单|复验编号',line['quote']):
            return False
    fields = ('buyer','number') if shared else ('buyer','seller','contract_id','number')
    return all(len(material.by_kind[k])==1 for k in fields) and bool(material.by_kind['subject'])


def project_rows(material):
    rows=[]
    for page,line in material.by_kind['subject']:
        if 'table' in line:
            item=line['table']
            rows.append((item['subject'],item['result'],page,line))
            continue
        match=ITEM_RESULT.fullmatch(line['value'])
        project,outcome=(match[1].strip(),match[2].strip()) if match else (line['value'],None)
        rows.append((project,outcome,page,line))
    return rows


def row_identity(material, table, field):
    """Return an explicit identity only when row and document-wide markings agree."""
    values = material.values(field)
    if not all(rectangles(line['rects']) for _,line in material.by_kind[field]):
        return None
    if field in table:
        values = values | {table[field]}
    if len(values) != 1:
        return None
    value, = values
    if (not value or value in {'同上','同前','合计','小计','待定','未知','见附件','无'} or
            re.search(r'某某|某$|[*•●■□…]|\.{3}|等单位$',value) or incomplete_number(value)):
        return None
    if field == 'contract_id' and not IDENTIFIER.fullmatch(value):
        return None
    return value


def supplier_projects(material, rows, expected, known_pairs, explain=False):
    """Partition a shared receipt by its printed supplier and contract, without rewriting the source lines."""
    if not material.agrees({'buyer':expected['buyer']}):
        if material.complete and len(material.values('buyer')) == 1 and all(
                rectangles(line['rects']) for _,line in material.by_kind['buyer']) and expected['buyer'] not in material.values('buyer'):
            return [], set(), {}
        return [], {None}, {}
    if (not material.complete or material.by_kind['table_issue'] or material.by_kind['version']
            or any('|' in line['quote'] for _,line in material.by_kind['other'])):
        return [], {None}, {}
    pair = (expected['seller'],expected['contract_id'])
    known_sellers={seller for seller,_ in known_pairs}
    known_contracts={contract for _,contract in known_pairs}
    selected, uncertain = [], set()
    questions = defaultdict(list)
    for row in rows:
        project, _, page, line = row
        if project in {'同上','同前','合计','待定','未知'} or incomplete_number(project):
            uncertain.add(None)
            continue
        table = line.get('table', {})
        seller = row_identity(material,table,'seller')
        contract = row_identity(material,table,'contract_id')
        if not rectangles(line['rects']):
            uncertain.add(project)
            continue
        if (seller,contract) == pair:
            selected.append(row)
            continue
        if (seller,contract) in known_pairs or seller and contract and seller!=pair[0] and contract!=pair[1]:
            continue
        if explain and all(key in table and material.values(key)<={table[key]} and
                           all(rectangles(mark['rects']) for _,mark in material.by_kind[key]) for key in ('seller','contract_id')):
            # A conflict between two legible identifiers may concern either allocation.
            # An obscured identifier supplies no positive match of its own.
            if seller==pair[0] or contract==pair[1]:
                field='contract_id' if seller==pair[0] else 'seller'
                questions[project].append({'row':line_key(page,line),'header':line_key(page,{'line':table['header']}),
                    'field':field,'declared':expected[field],'printed':table[field]})
            elif seller in known_sellers or contract in known_contracts:
                continue
        uncertain.add(project)
    return selected, uncertain, questions


def identity_requirement(questions):
    fields={q['field'] for q in questions}
    field={'contract_id':'合同号','seller':'供应方'}
    names='和'.join(name for key,name in field.items() if key in fields)
    return f'请核实验收表的{names}，补交能将本项目、供应方全称与完整合同号对应的验收记录。'


def assess(material, project, contract, performance, rows=None):
    """A document-wide result can bind only to a single, explicitly named item."""
    if rows is None:
        rows=project_rows(material)
    selected=[r for r in rows if r[0]==project]
    fields=['number','date','signer','stage','note']
    if material.by_kind['table_opinion']:
        fields.append('table_opinion')
    refs=[line_key(p,r) for _,_,p,r in selected]
    for _,_,p,r in selected:
        if 'table' in r:
            ref=line_key(p,{'line':r['table']['header']})
            if ref not in refs:
                refs.append(ref)
    standalone=bool(len(rows)==1 and selected and selected[0][1] is None)
    if standalone or material.by_kind['result']:
        fields.append('result')
    refs.extend(line_key(p,line) for k in fields for p,line in material.by_kind[k])
    if material.by_kind['table_issue']:
        return 'risk','table_unclear','表格有缺列、错位或跨行内容，请在原件核对本项目的结论和备注。',refs
    if len(selected)!=1 or not rectangles(selected[0][3]['rects']):
        return 'missing','unclear','验收项目原行重复或位置待核，请确认这条费用的验收记录。',refs
    outcome=selected[0][1]
    results=material.values('result')
    if standalone and len(results)==1:
        outcome=next(iter(results))
    if (len(results)>1 or not standalone and results and results!={outcome} or
            not all(rectangles(line['rects']) for k in fields for _,line in material.by_kind[k])):
        return 'risk','conflict','项目记录与整单结论存在歧义，请核对验收原页。',refs
    if outcome in FAIL:
        return 'issue','failed','验收单逐项记载未通过，请核实整改及复验结果。',refs
    stages=material.values('stage'); notes=material.values('note')-CLEAN
    item=selected[0][3].get('table',{})
    if item.get('result') in PENDING:
        return 'missing','pending','本项表内记载“'+outcome+'”，请补充该项目的验收或复验记录。',refs
    if item.get('note') and item['note'] not in CLEAN:
        notes.add(item['note'])
    if outcome in PARTIAL or stages & PARTIAL or notes:
        return 'risk','partial','验收记载存在部分验收、保留意见或待整改事项，请核对本项实际交付。',refs
    if outcome in {'已完成','已交付','已签收'}:
        return 'missing','delivery','项目栏记载“'+outcome+'”，请核实本项验收标准、结论和签认。',refs
    if outcome not in PASS:
        return 'missing','unclear','本项尚缺单独、明确的验收结论。',refs
    if material.values('table_opinion')-CLEAN:
        return 'risk','opinion','项目栏记载合格，原件另列整体验收意见，请核对是否影响本项付款。',refs
    dates=material.values('date'); signed=material.by_kind['signer']
    if len(dates)!=1 or not literal_day(next(iter(dates))) or not signed or not all(s['confirmed'] for _,s in signed):
        return 'missing','confirmation','项目栏记载合格，验收日期或签认仍需核对原件。',refs
    verified=any(f['rule']=='H02' and f['status']=='ok' and {material.unit,contract}.issubset(f['scope']) for f in performance)
    if len(stages)!=1 or not stages.issubset(FINAL) or not verified:
        return 'missing','confirmation','项目栏记载合格，终验范围及合同约定的签认条件仍待复核。',refs
    return 'ok','accepted','原件逐项记载合格，终验范围、日期和签认已由本版履约检查核实。',refs


def issued(graph,performance):
    ledger=graph.get(KEY)
    if not ledger:
        return []
    request=graph['payment_request']; pages=defaultdict(list)
    for page in ledger['pages']:
        pages[page['unit']].append(page)
    materials=[Material(unit,rows) for unit,rows in pages.items()]
    links=defaultdict(list)
    for edge in graph['edges']:
        if edge['type']=='payment_contract_basis':
            links[edge['from']].append(edge)
    shared = {}
    if ledger['format'] in SUPPLIER_FORMATS:
        for m in materials:
            rows = project_rows(m)
            if any({'seller','contract_id'}.intersection(line.get('table',{})) for _,_,_,line in rows):
                shared[m.unit] = rows
    known_pairs = {(literal(r['name']),literal(r.get('reference',''))) for i,r in enumerate(request['recipients'],1)
                   if len(links[f'payment/recipient/{i}'])==1}
    conditional={f.get('unit') or f['doc'] for f in graph['facts'] if f['field']=='payment_term' and '验收' in f['quote'] and bound_reading(f)}
    uses=Counter((literal(r['name']),literal(r.get('reference','')),literal(e['description'])) for r in request['recipients'] for e in r.get('expenses',()))
    findings=[]
    for i,row in enumerate(request['recipients'],1):
        parent=f'payment/recipient/{i}'
        link=links[parent][0] if len(links[parent])==1 else None
        contract=link['to'] if link else None
        if not materials and contract not in conditional:
            continue
        expected={'buyer':literal(request['payer']),'seller':literal(row['name']),'contract_id':literal(row.get('reference',''))}
        scoped = {m.unit:supplier_projects(m,shared[m.unit],expected,known_pairs,ledger['format']==IDENTITY_TABLE)
                  for m in materials if m.unit in shared}
        relevant=[m for m in materials if (any(scoped[m.unit]) if m.unit in scoped else not m.belongs_elsewhere(expected))]
        numbers=Counter(n for m in relevant for n in m.values('number') if n)
        for j,fee in enumerate(row.get('expenses',()),1):
            expense=f'payment/expense/{i}/{j}'; name=literal(fee['description']); matches=[]; uncertain=False
            pending={}
            for m in relevant:
                props=m.by_kind
                questions=[]
                if m.unit in scoped:
                    rows, unresolved, by_project = scoped[m.unit]
                    questions=by_project.get(name,[])
                    uncertain |= None in unresolved or name in unresolved
                    if not rows and not questions:
                        continue
                else:
                    rows = project_rows(m)
                if (len(m.pages)!=1 or not m.complete or (m.kinds!={'acceptance'} and (m.kinds or not printed_receipt(m,shared=m.unit in scoped))) or len(props['title'])!=1 or not rectangles(props['title'][0][1]['rects'])
                        or props['version'] or (m.unit not in scoped and not m.agrees(expected)) or len(props['number'])!=1 or not IDENTIFIER.fullmatch(props['number'][0][1]['value'])
                        or incomplete_number(props['number'][0][1]['value']) or not re.search(r'[0-9]',props['number'][0][1]['value'])
                        or not rectangles(props['number'][0][1]['rects'])):
                    uncertain=True;continue
                if questions:
                    pending[m.unit]=questions
                if any(label==name for label,_,_,_ in rows):
                    matches.append((m,rows))
                elif not rows or props['table_issue'] or any(not rectangles(r['rects']) or '|' in label for label,_,_,r in rows):
                    uncertain=True
            evidence=[parent,expense,*(link['evidence'] if link else [])]; scope=[contract] if contract else []
            status,state,detail='missing','absent','尚无能逐项对应的验收原件，请补充本费用的验收单或交付记录。'
            lines=[]; bindings=[]; receipts=[]
            if not contract or not expected['contract_id']:
                state,detail='identity','请先核对本费用的合同号、付款主体和收款人。'
            elif uses[expected['seller'],expected['contract_id'],name]!=1:
                state,detail='ambiguous','同一合同有多条同名费用，请分别注明各自验收范围。'
            else:
                for m,rows in matches:
                    s,st,message,locations=assess(m,name,contract,performance,rows)
                    lines.extend(locations); receipts.append(m.unit); scope.append(m.unit)
                    bindings.extend(line_key(p,r) for k in ('title','contract_id','buyer','seller') for p,r in m.by_kind[k])
                    evidence.extend(fid for _,r in m.by_kind['signer'] for fid in r['confirmed'])
                    status,state,detail=s,st,message
                duplicate=any(numbers[n]>1 for m,_ in matches for n in m.values('number'))
                if len(matches)>1 or uncertain or duplicate:
                    status,state,detail=('risk','conflict','有多份同项记录、重复单号或另有待核材料，请核对适用版本及复验关系。') if matches else ('missing','unclear','验收材料的归属、版本或影像尚待核对，请补充可定位的逐项记录。')
            meta={'recipient':parent,'expense':expense,'state':state,'contract':contract,'receipts':receipts,'lines':lines,'bindings':bindings}
            if pending and state in {'unclear','conflict'}:
                questions=[q for group in pending.values() for q in group]
                meta['identity_questions']=questions
                refs=[q[key] for key in ('row','header') for q in questions]
                meta['lines']=list(dict.fromkeys([*refs,*lines]))
                meta['receipts']=list(dict.fromkeys([*receipts,*pending]))
                scope.extend(pending)
                detail=identity_requirement(questions) if state=='unclear' else detail+identity_requirement(questions)
            evidence.extend(ref.rsplit('/l',1)[0] for ref in meta['lines']+bindings)
            findings.append({'rule':'F14','status':status,'detail':detail,'scope':list(dict.fromkeys(scope)),
                             'evidence':list(dict.fromkeys(evidence)),'fee_acceptance':meta})
    return findings


def reissued(graph):
    performance = []
    if any(line.get('confirmed') for page in graph.get(KEY,{}).get('pages',()) for line in page['lines']):
        from performance import applicable, compute
        if applicable(graph, graph['profile']):
            performance = compute(graph)
    return issued(graph,performance)


def check_legacy_approval(graph, findings):
    """A newly signed approval must account for an adverse row the issued parser could not see."""
    ledger=graph.get(KEY,{})
    form = ledger.get('format')
    shared = source_format(graph,None) in SUPPLIER_FORMATS
    if form != FORMAT and not (form in {TABLE_FORMAT,SUPPLIER_TABLE} and shared):
        return
    old={f['fee_acceptance']['expense']:f for f in findings or () if f['rule']=='F14'}
    if not old:
        return
    pages=[]
    for page in ledger['pages']:
        lines=[]
        for line in page['lines']:
            kind,value=part(line['quote'])
            lines.append({**{k:v for k,v in line.items() if k!='table'},'kind':kind,'value':value})
        read_tables(lines,suppliers=shared)
        pages.append({**page,'lines':lines})
    if not any(line['kind'] in {'table_header','table_issue','table_opinion'} for p in pages for line in p['lines']):
        return
    if form in {TABLE_FORMAT,SUPPLIER_TABLE} and not any({'seller','contract_id'}.intersection(r.get('table',{})) for p in pages for r in p['lines']):
        return
    updated=reissued({**graph,KEY:{'format':IDENTITY_TABLE if shared else TABLE_FORMAT,'pages':pages}})
    for f in updated:
        meta=f['fee_acceptance']
        prior=old.get(meta['expense'])
        if prior and (prior['status']=='ok' and f['status']!='ok' or meta['state']!=prior['fee_acceptance']['state']
                      and meta['state'] in {'failed','partial','pending','conflict','table_unclear','opinion'}):
            raise ValueError('旧版底稿有尚未逐项核对的表格验收结论，请重新执行付款审核后签收。')


def verify(graph,findings,version,read_text=None):
    enabled=requested(graph.get('payment_request')) and (version or SINCE)>=SINCE
    if (KEY in graph)!=enabled:
        raise ValueError('逐项验收原件与付款申请或规则版本不符。')
    if enabled:
        ledger=graph[KEY]
        method=version or {IDENTITY_TABLE:IDENTITY_SINCE,SUPPLIER_TABLE:SUPPLIER_SINCE,TABLE_FORMAT:TABLE_SINCE}.get(ledger.get('format'),SINCE)
        if ledger.get('format')!=source_format(graph,method):
            raise ValueError('逐项验收的原件格式不符。')
        if read_text:
            layouts={(p['doc'],p['page']):{'lines':{str(r['line']):r['rects'] for r in p['lines']}} for p in ledger['pages']}
            if ledger!=sources(graph,read_text,lambda d,n:layouts.get((d,n)),method):
                raise ValueError('逐项验收的引文与本版原件不符。')
    if findings is not None:
        keys=('rule','status','detail','scope','evidence','fee_acceptance')
        actual=[{k:f.get(k) for k in keys} for f in findings if f['rule']=='F14']
        if canonical(actual)!=canonical(reissued(graph)):
            raise ValueError('费用的验收结果、签认或原件归属与本版记录不符。')
