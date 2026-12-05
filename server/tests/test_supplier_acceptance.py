from io import BytesIO
import unittest
from unittest.mock import patch

import model
import peer_payment_returns
import payment_fee_acceptance as acceptance
import supplier_receipt_fixture as fixture
import test_payment_attachment_citations as citations
import test_payment_batch as batch
from test_payment_service_period_signoff import repack
from verify import verify


class SupplierAcceptanceTests(unittest.TestCase):
    setUp = batch.PaymentBatchTests.setUp
    issue = citations.DeclaredCitationsTests.issue
    read = citations.DeclaredCitationsTests.read

    def report(self, **options):
        self.issue(fixture.application(), fixture.materials(fixture.receipt(**options)))
        return [f for f in self.bundle['report']['findings'] if f['rule']=='F14']

    def test_one_adverse_recipient_in_a_shared_fee_links_to_its_contract_and_acceptance_row(self):
        first, bad, other_fee = self.report()
        report = self.bundle['report']
        self.assertEqual([f['status'] for f in report['findings'] if f['rule'] in ('F09','F13')], ['ok']*6)
        self.assertEqual([f['fee_acceptance']['state'] for f in (first,bad,other_fee)], ['confirmation','failed','confirmation'])
        self.assertEqual(self.bundle['expense_review']['approval_holds'], [bad['id']])
        for i,f in enumerate((first,bad,other_fee),5):
            meta=f['fee_acceptance']
            row,head=[s for s in self.bundle['acceptance_sources'][f['id']] if s['section'] in ('subject','table_header')]
            self.assertEqual((row['doc'],row['line'],row['table']['seller'],head['line']), ('d05',i,batch.PARTIES[int(i>5)],4))
            self.assertEqual(row['table']['contract_id'],fixture.CONTRACTS[int(i>5)])
            self.assertEqual((meta['contract'],meta['receipts']),('d04' if i>5 else 'd03',['d05']))
            self.assertEqual([r for r in meta['lines'] if r in {'d05/p1/l5','d05/p1/l6','d05/p1/l7'}],['d05/p1/l'+str(i)])
            positions=self.read(expense_line=2 if i==7 else 1,expense=meta['expense']).json['files']
            self.assertEqual(next(d for d in positions if d['doc']=='d05')['positions'][0]['line'],i)
        page=self.client.get(self.url+'/documents/d05/page-citations',query_string={'basis':self.bundle['sha256'],'page':1}).json
        owners=[g for g in page['groups'] if any(p.get('line')==6 and any(u['finding']==bad['id'] for u in p['uses']) for p in g['sources'])]
        self.assertEqual([(g['number'],g['payee'],g['expense']) for g in owners],[(1,batch.PARTIES[1],bad['fee_acceptance']['expense'])])
        with patch.object(model,'structured',return_value=({'followups':[]},{})):
            _,trace=model.audit_graph(report['graph'],report['findings'])
        self.assertIn(fixture.CONTRACTS[1],trace['input']['fee_acceptance_lines']['d05/p1/l6'])
        batch.PaymentBatchTests.record_fixture_reviews(self,self.case,self.bundle)
        sign='/api/cases/'+self.case+'/signoff'
        body={'rev':1,'reviewer':'合成财务','note':'请补交乙方现场服务费的合格复验记录。'}
        self.assertEqual(self.client.post(sign,json={**body,'decision':'approve'}).status_code,409)
        target={'basis':self.bundle['sha256'],'kind':'expense_items','findings':[bad['id']]}
        returned=self.client.post(sign,json={**body,'decision':'return','return_target':target})
        self.assertEqual(returned.status_code,200,returned.json)
        item,=self.client.get('/api/employee/cases/'+self.case).json['decisions'][-1]['return_items']
        self.assertEqual((item['payee'],item['expense_line'],item['sources'][0]['line']), (batch.PARTIES[1],1,6))
        self.assertEqual(item['sources'][0]['quote'],' | '.join(fixture.items()[1]))
        with self.client.get(self.url+'/bundle') as payload:
            self.assertEqual(payload.status_code,200)
            self.assertEqual(verify(BytesIO(payload.data),True,render_addenda=True)[:2],(self.case,1))

    def test_role_and_contract_can_change_columns_but_unproven_ownership_needs_review(self):
        base=fixture.items();a,b=batch.PARTIES
        order=(2,4,1,0,3)
        ordered=lambda row:tuple(row[i] for i in order)
        rows=[ordered(r) for r in base]
        checks=self.report(rows=rows,header=' | '.join(ordered(fixture.HEADER.split(' | '))))
        self.assertEqual(checks[1]['fee_acceptance']['state'],'failed')
        cases=[
            ({'rows':[base[0],(fixture.CONTRACTS[0],b,*base[1][2:]),base[2]]},'unclear'),
            ({'rows':[base[0],(fixture.CONTRACTS[1],'同上',*base[1][2:]),base[2]]},'unclear'),
            ({'rows':base+[base[1]]},'unclear'),
            ({'before':['供应方：'+a]},'unclear'),
            ({'buyer':'另一家演练采购单位'},'absent'),
            ({'header':'合同编号 | 收款账号 | 验收项目 | 验收结论 | 整改事项'},'unclear'),
            ({'scan':True},'unclear')]
        for opts,state in cases:
            with self.subTest(opts=opts):
                middle=self.report(**opts)[1]
                self.assertNotEqual(middle['status'],'ok')
                self.assertEqual(middle['fee_acceptance']['state'],state)
        # A missing receipt contract may be supplied by a single, explicitly printed document-wide contract.
        rows=[v[1:] for v in base[1:]]
        a,b,c=self.report(rows=rows,header='供应方 | 验收项目 | 验收结论 | 整改事项',before=['合同编号：'+fixture.CONTRACTS[1]])
        self.assertEqual([f['fee_acceptance']['state'] for f in (a,b,c)],['absent','failed','confirmation'])

    def test_submitted_scope_does_not_override_the_supplier_printed_on_a_shared_original(self):
        doc=list(fixture.receipt())
        doc[-1]=[{'expense':1,'allocation':1}]
        self.issue(fixture.application(),fixture.materials(tuple(doc)))
        bad,=[f for f in self.bundle['report']['findings'] if f['rule']=='F14' and f['status']=='issue']
        self.assertEqual(bad['fee_acceptance']['expense'],'payment/expense/2/1')
        with self.client.get(self.url+'/bundle') as response:
            self.assertEqual(response.status_code,200)
            def swap(_,report,journal):
                rows=report['graph'][acceptance.KEY]['pages'][0]['lines']
                next(r for r in rows if r['line']==6)['table']['seller']=batch.PARTIES[0]
            with self.assertRaisesRegex(ValueError,'验收'):
                verify(repack(BytesIO(response.data),swap))

    def test_historical_receipt_replays_but_pending_approval_requires_the_newly_visible_failure(self):
        with patch.dict('jobs.VERSION',{'version':'2026.12.05.05'}), patch('controls.RULE_VERSION','2026.12.05.05'):
            old=self.report()
        report=self.bundle['report']
        self.assertEqual(report['graph'][acceptance.KEY]['format'],acceptance.TABLE_FORMAT)
        self.assertTrue(all(f['status']=='missing' for f in old))
        with self.assertRaisesRegex(ValueError,'旧版底稿'):
            acceptance.check_legacy_approval(report['graph'],report['findings'])
        with self.client.get(self.url+'/bundle') as response:
            self.assertEqual(response.status_code,200)
            self.assertEqual(verify(BytesIO(response.data))[:2],(self.case,1))

    def test_obscured_contract_identifies_the_printed_difference_without_assigning_a_verdict(self):
        self.issue(fixture.application(),fixture.materials(fixture.obscured_contract()))
        report=self.bundle['report']
        first, second, extra=[f for f in report['findings'] if f['rule']=='F14']
        self.assertEqual([f['fee_acceptance']['state'] for f in (first,second,extra)],['confirmation','unclear','confirmation'])
        self.assertEqual(self.bundle['expense_review']['approval_holds'],[])
        meta=second['fee_acceptance']
        self.assertEqual(meta['identity_questions'],[{'row':'d05/p1/l6','header':'d05/p1/l4','field':'contract_id',
                                                     'declared':fixture.CONTRACTS[1],'printed':'HT-****'}])
        self.assertNotIn('identity_questions',first['fee_acceptance'])
        src,header=self.bundle['acceptance_sources'][second['id']]
        self.assertEqual((src['section'],src['label'],header['line']),('identity_row','合同号待核原行',4))
        self.assertTrue(src['rects'] and '不合格' in src['quote'])
        file=next(d for d in self.read(expense_line=1,expense=meta['expense']).json['files'] if d['doc']=='d05')
        self.assertEqual(file['positions'][0]['line'],6)
        page=self.client.get(self.url+'/documents/d05/page-citations',query_string={'basis':self.bundle['sha256'],'page':1}).json
        uses=[(g['payee'],u['section']) for g in page['groups'] for p in g['sources'] if p.get('line')==6
              for u in p['uses'] if u['finding']==second['id']]
        self.assertEqual(uses,[(batch.PARTIES[1],'identity_row')])
        with patch.object(model,'structured',return_value=({'followups':[]},{})):
            _,trace=model.audit_graph(report['graph'],report['findings'])
        self.assertEqual(trace['input']['fee_acceptance_lines']['d05/p1/l6'],src['quote'])
        choice,=peer_payment_returns.options(report,{second['id']})
        self.assertEqual([s['section'] for s in choice['sources']],['identity_row','table_header'])
        self.assertEqual(choice['sources'][0]['identity_question'],meta['identity_questions'][0])
        self.assertIn('合同号',choice['requirement'])
        body={'rev':1,'reviewer':'演练财务','note':choice['requirement'],'decision':'return','return_target':{
            'basis':self.bundle['sha256'],'kind':'expense_items','findings':[second['id']]}}
        self.assertEqual(self.client.post('/api/cases/'+self.case+'/signoff',json=body).status_code,200)
        item,=self.client.get('/api/employee/cases/'+self.case).json['decisions'][-1]['return_items']
        self.assertEqual(item,choice)
        with self.client.get(self.url+'/bundle') as response:
            self.assertEqual(verify(BytesIO(response.data),True,render_addenda=True)[:2],(self.case,1))
            def misattribute(_,data,journal):
                question=next(f for f in data['findings'] if f['id']==second['id'])['fee_acceptance']['identity_questions'][0]
                question['printed']=fixture.CONTRACTS[1]
            with self.assertRaises(ValueError):
                verify(repack(BytesIO(response.data),misattribute))

    def test_crossed_identifiers_show_two_possible_owners_and_unreadable_rows_remain_unassigned(self):
        rows=fixture.items()
        rows[1]=(fixture.CONTRACTS[0],*rows[1][1:])
        a,b,c=self.report(rows=rows)
        self.assertEqual([(q['field'],q['row']) for f in (a,b) for q in f['fee_acceptance']['identity_questions']],
                         [('seller','d05/p1/l6'),('contract_id','d05/p1/l6')])
        self.assertEqual([f['status'] for f in (a,b,c)],['risk','missing','missing'])
        self.assertNotIn('identity_questions',c['fee_acceptance'])
        for changed in [('HT-****','同上'),('HT-X999','其他供应商')]:
            rows[1]=(*changed,*rows[1][2:])
            checks=self.report(rows=rows)
            self.assertTrue(all('identity_questions' not in f['fee_acceptance'] for f in checks))
        for opts in ({'scan':True},{'buyer':'其他采购单位'},{'before':['供应方：'+batch.PARTIES[0]]}):
            rows[1]=('HT-****',batch.PARTIES[1],*rows[1][2:])
            self.assertNotIn('identity_questions',self.report(rows=rows,**opts)[1]['fee_acceptance'])

    def test_replaying_v3_keeps_its_ambiguity_and_new_signoff_catches_a_newly_isolated_failure(self):
        rows=fixture.items()
        rows[0]=(*rows[0][:3],'不合格','待整改')
        rows[1]=('HT-****',*rows[1][1:])
        with patch.dict('jobs.VERSION',{'version':acceptance.SUPPLIER_SINCE}), patch('controls.RULE_VERSION',acceptance.SUPPLIER_SINCE):
            old=self.report(rows=rows)
        report=self.bundle['report']
        self.assertEqual(report['graph'][acceptance.KEY]['format'],acceptance.SUPPLIER_TABLE)
        self.assertEqual(old[0]['fee_acceptance']['state'],'conflict')
        self.assertFalse(any('identity_questions' in f['fee_acceptance'] for f in old))
        with self.assertRaisesRegex(ValueError,'旧版底稿'):
            acceptance.check_legacy_approval(report['graph'],report['findings'])
        with self.client.get(self.url+'/bundle') as response:
            verify(BytesIO(response.data))
        fresh=self.report(rows=rows)
        self.assertEqual(self.bundle['expense_review']['approval_holds'],[fresh[0]['id']])
        self.assertEqual(fresh[0]['fee_acceptance']['state'],'failed')
