from hashlib import sha256
from io import BytesIO
import json
import unittest
from urllib.parse import urlencode
from uuid import uuid4

from main import create_app
from payment_review_log import PAGE_SIZE
from payment_inspection_report import literal
from payment_review_sources import Originals
from storage import encode, source_hashes
from verify import verify
import test_payment_field_history as field_sample


class SignedReportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        field_sample.PaymentFieldHistoryTests.setUpClass.__func__(cls)

    def setUp(self):
        field_sample.PaymentFieldHistoryTests.setUp(self)
        self.url=self.base+'2'
        self.api=self.url+'/inspection-report'
        self.hash=self.second['sha256']
        self.fee='payment/expense/1/2'
        self.install=next(f for f in self.second['report']['findings'] if f['rule']=='F09' and self.fee in f['evidence'])
        self.equipment=next(f for f in self.second['report']['findings'] if f['rule']=='F09' and 'payment/expense/1/1' in f['evidence'])
        self.boss=create_app(self.store,self.worker).test_client()
        self.boss.post('/api/local/review-identity',json={'role':'admin'})

    def get(self,**query):
        return self.client.get(self.api,query_string={'basis':self.hash,**query})

    def save(self,action,note,expected=0,**extra):
        body={'sha256':self.hash,'key':uuid4().hex,'finding':self.install['id'],'action':action,'expected':expected,
              'reviewer':'演练财务陈珂','note':note,**extra}
        result=self.client.post(self.url+'/review-log',json=body)
        self.assertEqual(result.status_code,201,result.json)
        return result.json['entries'][0]['seq']

    def journal(self):
        rule=self.boss.post('/api/rules',json={'name':'安装复验说明','basis':'安装费必须补交复验原页。'}).json['rule']
        r=self.boss.put('/api/rules/'+rule['id'],json={'name':rule['name'],'basis':'核实到场人员与实际验收项。','revision':1}).json['rule']
        self.rule=r
        sources=Originals(self.second['report']).choices(self.install)
        self.src=next(s for s in sources.values() if s.get('expense')==self.fee and s['kind']=='expense_line')
        seq=self.save('review','核对安装费后，仍须确认实际验收。',rule={'id':r['id'],'revision':2},
                      sources=[{'expense':self.fee,'ref':self.src['ref']}])
        self.save('reopen','签认凭证有疑问，重新打开安装费。',seq)
        self.save('note','两项费用随同一笔付款退回。',finding='')
        self.assertEqual(self.boss.delete('/api/rules/'+r['id'],json={'revision':2}).status_code,200)

    def sign(self):
        self.store.review(self.cid,2,'演练签收人','请补安装复验签认后重新申请。','return')
        data=self.client.get(self.url).json
        with self.store.connect() as db:
            content,record=self.store.signed_version(db,self.cid,2)
        self.assertEqual(source_hashes(content,record),(self.hash,data['payment_signoff']['sha256']))
        return data,record

    def test_signed_report_distinguishes_archived_requests_system_results_and_human_decision(self):
        issued=self.get(format='md').data
        self.assertNotIn('payment_signoff',self.client.get(self.url).json)
        self.journal()
        live=self.client.get(self.url).json['finance_rule_citations']
        self.assertEqual(set(live),{self.install['id']})
        self.assertEqual((live[self.install['id']]['revision'],live[self.install['id']]['count']),(2,1))
        self.assertEqual(self.get(signoff='f'*64).status_code,404)
        data,record=self.sign();pin=data['payment_signoff']['sha256']
        response=self.get(signoff=pin,format='md')
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.headers['X-Signoff-SHA256'],pin)
        self.assertEqual(sha256(response.data).hexdigest(),response.headers['X-Content-SHA256'])
        text=response.get_data(as_text=True)
        for value in [record['note'],'财务签收 · 退回补件','演练签收人',record['review_log_hash'],pin,self.rule['basis'],
                      '安装复验说明 · V2',literal(self.src['quote']),self.rule['id'],'财务复核 · 重新打开','两项费用随同一笔付款退回。']:
            self.assertIn(value,text)
        self.assertNotIn('安装费必须补交复验原页。',text)
        html=self.get(signoff=pin,check=self.install['id']).get_data(as_text=True)
        install=html.split('id="check-'+self.install['id']+'"')[1].split('</summary>',1)[1].split('class="report-rule"',1)[0]
        equipment=html.split('id="check-'+self.equipment['id']+'"')[1].split('class="report-rule"',1)[0]
        self.assertIn('data-signed-rule="'+self.rule['id']+'"',install)
        self.assertIn('费用 2 安装费',install)
        self.assertIn('重新打开',install)
        self.assertNotIn(self.rule['basis'],equipment)
        self.assertIn('签收时未留存本项逐项处置。',equipment)
        self.assertIn('--payment-report '+self.hash+' '+pin,text)
        self.assertIn(self.url+'/bundle',text)
        with self.client.get(self.url+'/bundle') as download:
            package=BytesIO(download.data)
        self.assertEqual(verify(package,expected_payment_report=(self.hash,pin))[:2],(self.cid,2))
        for stale in [(self.hash,'e'*64),('e'*64,pin)]:
            with self.assertRaisesRegex(ValueError,'签收摘要与报告不符'):
                verify(package,expected_payment_report=stale)
        self.assertEqual(self.get(format='md').data,issued)
        self.assertNotIn('X-Signoff-SHA256',self.get().headers)
        self.assertEqual(self.get(signoff='e'*64).status_code,409)
        self.assertEqual(self.get(check=self.install['id']).status_code,400)
        self.assertEqual(self.get(signoff=pin,check='F09-999').status_code,404)
        self.assertEqual(self.client.get(self.api.replace('/api/cases/','/api/employee/cases/'),query_string={'signoff':pin,'basis':self.hash}).status_code,403)

    def test_altered_signature_rule_text_page_and_journal_are_detected(self):
        self.journal();data,_=self.sign();pin=data['payment_signoff']['sha256']
        path=self.store.files/self.cid/self.src['doc']/(str(self.src['page'])+'.jpg')
        original=path.read_bytes();path.write_bytes(original+b'different captured page')
        self.assertEqual(self.get(signoff=pin).status_code,409)
        path.write_bytes(original)
        with self.store.connect(True) as db:
            db.execute('UPDATE signoffs SET reviewer=? WHERE case_id=? AND rev=2',('其他人',self.cid))
        self.assertEqual(self.get(signoff=pin).status_code,409)
        with self.store.connect(True) as db:
            db.execute('UPDATE signoffs SET reviewer=? WHERE case_id=? AND rev=2',('演练签收人',self.cid))
            row=db.execute('SELECT seq,rule_snapshot FROM payment_review_entries WHERE rule_snapshot IS NOT NULL').fetchone()
            changed=json.loads(row['rule_snapshot']);changed['basis']='新发布的其他规定'
            db.execute('UPDATE payment_review_entries SET rule_snapshot=? WHERE seq=?',(encode(changed),row['seq']))
        self.assertEqual(self.get(signoff=pin).status_code,409)

    def test_archived_walkthrough_requires_same_signoff_and_finding(self):
        self.journal();data,_=self.sign();pin=data['payment_signoff']['sha256']
        params={'rev':2,'quality_report':self.hash,'report_signoff':pin,'report_check':self.install['id'],'report_section':'report-rules'}
        def opinion(extra):
            return self.client.post('/api/walkthrough',json={'id':uuid4().hex,'text':'核对此项制度和原页。',
                                    'context':{'screen':'case','case_id':self.cid,**params,**extra}})
        self.assertEqual(opinion({}).status_code,201)
        self.assertEqual(opinion({'report_signoff':'a'*64}).status_code,409)
        self.assertEqual(opinion({'report_check':'F09-999'}).status_code,404)
        self.assertEqual(opinion({'report_section':'report-outcome'}).status_code,400)
        link='/workpaper/'+self.cid+'?'+urlencode(params)
        self.assertIn('report_signoff='+pin,self.client.get(link).headers['Location'])
        self.assertEqual(self.client.get(link+'&report_check=F09-2').status_code,400)

    def test_oldest_whole_rule_and_second_review_remain_attached_to_the_correct_revision(self):
        whole=self.boss.post('/api/rules',json={'name':'整笔付款材料要求','basis':'整笔附上财务交接单。'}).json['rule']
        self.save('note','整笔付款交接记录。',finding='',rule={'id':whole['id'],'revision':1})
        self.journal()
        for i in range(PAGE_SIZE):
            self.save('note',f'整单材料核对记录 {i+1}',finding='')
        snapshot=self.client.get(self.url+'/review-log').json
        self.assertTrue(snapshot['older'])
        self.assertFalse(any(e.get('rule') for e in snapshot['entries']))
        self.assertEqual(set(snapshot['finance_rule_citations']),{self.install['id']})
        self.store.review(self.cid,2,'初核员','请由另一名财务核对安装复验凭据。','escalate')
        source=self.client.get(self.url).json
        first_pin=source['payment_signoff']['sha256']
        first=self.get(signoff=first_pin,format='md').get_data(as_text=True)
        self.assertIn('财务签收 · 转交第二人复核',first)
        self.store.resolve_referral(self.cid,2,self.hash,first_pin,'第二位财务','核对安装行后退回补齐。','return',[self.install['id']])
        final_url=self.base+'3'
        final=self.client.get(final_url).json
        self.assertEqual(set(final['finance_rule_citations']),{self.install['id']})
        params={'basis':final['sha256'],'signoff':final['payment_signoff']['sha256'],'check':self.install['id']}
        html=self.client.get(final_url+'/inspection-report',query_string=params).get_data(as_text=True)
        self.assertIn('data-reviewed-revision="2"',html)
        self.assertIn('data-signed-jump="'+self.install['id']+'"',html)
        self.assertNotIn('data-signed-jump="'+self.equipment['id']+'"',html)
        text=self.client.get(final_url+'/inspection-report',query_string={**params,'format':'md'}).get_data(as_text=True)
        for expected in ['财务签收 · 退回补件','第二位财务','整笔附上财务交接单。','安装复验说明 · V2','初核员',
                         '请由另一名财务核对安装复验凭据。','R2 转交意见','report_signoff='+first_pin,'?rev=2&payrow=1&expense=']:
            self.assertIn(expected,text)
        self.assertNotIn('整笔付款材料要求',text.split('## 规则与依据')[1])

    def test_legacy_signature_displays_only_the_sealed_decision(self):
        self.journal();data,_=self.sign()
        with self.store.connect(True) as db:
            db.execute('UPDATE signoffs SET review_log_hash=NULL WHERE case_id=? AND rev=2',(self.cid,))
        legacy=self.client.get(self.url).json
        self.assertFalse(legacy['payment_signoff']['sealed_reviews'])
        self.assertFalse(legacy.get('finance_rule_citations'))
        self.assertEqual(self.client.get(self.url+'/review-log').json['finance_rule_citations'],{})
        self.assertEqual(self.get(signoff=data['payment_signoff']['sha256']).status_code,409)
        text=self.get(signoff=legacy['payment_signoff']['sha256'],format='md').get_data(as_text=True)
        self.assertIn('财务签收 · 退回补件',text)
        self.assertIn('历史签收未封存逐项处理记录。',text)
        self.assertNotIn('安装复验说明',text)

    def test_signed_approval_keeps_system_issues_and_human_review_identifiable(self):
        for item in self.second['report']['findings']:
            if item['status']!='ok':
                self.save('review','合成演练已核对此项原件。',finding=item['id'])
        self.store.review(self.cid,2,'独立演练财务','完成逐项核对并签收整笔。','approve')
        data=self.client.get(self.url).json
        self.assertEqual(data['payment_signoff']['decision'],'approve')
        html=self.get(signoff=data['payment_signoff']['sha256'],check=self.install['id']).get_data(as_text=True)
        for value in ['data-final-decision="approve"','通过付款','完成逐项核对并签收整笔。','出具时的系统建议','系统检查 · 问题','财务复核 · 完成复核']:
            self.assertIn(value,html)
