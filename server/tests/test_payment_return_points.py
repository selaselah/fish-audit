from copy import deepcopy
import hashlib
import io
import json
import unittest
from unittest.mock import patch
from uuid import uuid4

from config import CaseError, MAX_FILES
from evidence import export_bundle
from jobs import Worker
from payment_receipt_marks import reconstruct
from supplements import compare_target, mark_ids, observations, verify_target
import test_payment_receipt_marks as mark_cases
from test_payment_service_period_signoff import repack
from verify import verify, verify_return_seal


@patch.dict("os.environ", {"OPENAI_API_KEY": "offline-return-points-fixture"})
class ReturnPointsTests(unittest.TestCase):
    setUp=mark_cases.ReceiptMarkTests.setUp
    start=mark_cases.ReceiptMarkTests.start
    write=mark_cases.ReceiptMarkTests.write
    issue=mark_cases.ReceiptMarkTests.issue
    export=mark_cases.ReceiptMarkTests.export

    def questions(self):
        page,=self.start()
        project=next(a for a in page['anchors'] if a.get('project')=='历史项目空间迁移')
        signature=next(a for a in page['anchors'] if a['purpose']=='signer')
        date=next(a for a in page['anchors'] if a['purpose']=='date')
        self.qty=self.write(page,project['region'])[1]
        self.signer=self.write(page,signature['region'],'signer')[1]
        self.date=self.write(page,date['region'],'date')[1]
        self.ids=[self.signer['seq'],self.qty['seq']]
        return page

    def sign(self,selection):
        address='/api/cases/'+self.cid+'/signoff'
        return self.client.post(address,json={'rev':1,'decision':'return','reviewer':'合成财务','note':'请补充交付数量和实际签认。','return_target':{**self.query,**selection}})

    def accepted_return(self):
        self.questions()
        signed=self.sign({'entries':self.ids})
        self.assertEqual(signed.status_code,200,signed.json)
        return self.store.detail(self.cid)['decisions'][0]['return_target']

    def supplement(self,replies,key=None):
        values={'title':'合成演练 · 逐处补件','rev':'1','submitter_name':'合成员工','submitter_department':'采购',
                'retain':['d01','d02','d03'],'payment_request':json.dumps(self.bundle['report']['graph']['payment_request'],ensure_ascii=False),
                'point_replies':json.dumps(replies,ensure_ascii=False)}
        return self.client.post('/api/cases/'+self.cid+'/supplements',data=values,content_type='multipart/form-data',
                                headers={'Idempotency-Key':key or uuid4().hex})

    def test_employee_can_attach_the_full_file_allowance_to_a_point_reply(self):
        self.accepted_return()
        original=self.store.documents(self.cid)[0]
        content=(self.store.files/self.cid/original['id']/('original'+original['ext'])).read_bytes()
        retained=['d01','d02','d03']
        files=[(io.BytesIO(content),f'交付清单-{n}.pdf') for n in range(MAX_FILES-len(retained))]
        last={'doc':f'd{MAX_FILES:02d}','sha256':original['sha256']}
        reply={'entry':self.ids[0],'note':'核对最后一份清单。','attachment':last}
        values={'title':'合成演练 · 完整交付资料','profile':self.bundle['report']['policy']['profile'],'rev':'1',
                'submitter_name':'合成员工','submitter_department':'采购','note':'按要求补充明细。','retain':retained,
                'files':files,'payment_request':json.dumps(self.bundle['report']['graph']['payment_request']),
                'point_replies':json.dumps([reply])}
        response=self.client.post('/api/cases/'+self.cid+'/supplements',data=values,content_type='multipart/form-data')
        self.assertEqual(response.status_code,202,response.json)
        child=self.store.detail(response.json['id'])
        self.assertEqual(len(child['documents']),MAX_FILES)
        self.assertEqual(child['supplement_of']['point_replies'],[reply])

    def test_local_employee_payment_portal_uses_the_reimbursement_owner(self):
        self.accepted_return()
        employee=self.client.application.test_client()
        colleague=self.client.application.test_client()
        ledger='/api/employee/cases'
        request=json.dumps(self.bundle['report']['graph']['payment_request'])
        key=uuid4().hex
        source=self.store.documents(self.cid)[0]
        content=(self.store.files/self.cid/source['id']/('original'+source['ext'])).read_bytes()

        def submit(browser,name='林悦'):
            return browser.post('/api/employee/payment-requests',data={'title':'交付申请','submitter_name':name,
                'submitter_department':'采购部','payment_request':request,'files':(io.BytesIO(content),source['name'])},
                headers={'Idempotency-Key':key})

        first=submit(employee);second=submit(colleague)
        self.assertEqual((first.status_code,second.status_code),(202,202))
        own,other=first.json['id'],second.json['id']
        self.assertNotEqual(own,other)
        self.assertEqual(submit(employee).json['id'],own)
        self.assertEqual(submit(employee,'另一位').status_code,400)
        self.assertFalse(employee.get(ledger+'/'+own).json['can_review'])
        self.assertEqual(employee.get(ledger+'/'+other).status_code,404)
        self.assertEqual(employee.get(ledger+'/'+self.cid).status_code,404)
        self.assertEqual(employee.get(ledger+'/'+own+'/reports/1').status_code,403)
        self.assertEqual({c['id'] for c in employee.get(ledger).json['cases']},{own})
        with self.store.connect(True) as db:
            db.execute("UPDATE cases SET submitter=(SELECT submitter FROM cases WHERE id=?) WHERE id=?",(own,self.cid))
        home='/api/reimbursements/mine'
        pending=employee.get(home).json['payment_returns']
        self.assertEqual([(p['id'],p['rev']) for p in pending['items']],[(self.cid,1)])
        requirement=pending['items'][0]
        target=employee.get(ledger+'/'+self.cid).json['decisions'][-1]['return_target']
        self.assertEqual(requirement['allocation_count'],1)
        allocation,=requirement['allocations']
        for field in ('expense','description','payee','amount'):
            self.assertEqual(allocation[field],target[field])
        self.assertNotIn('sources',allocation)
        self.assertEqual(colleague.get(home).json['payment_returns']['total'],0)
        self.assertNotIn('payment_returns',self.client.get('/api/reimbursements/review').json)
        feedback={'id':uuid4().hex,'text':'核对员工退回位置。','context':{'screen':'case','case_id':self.cid,'my_payments':'1'}}
        self.assertEqual(colleague.post('/api/walkthrough',json=feedback).status_code,404)
        self.assertEqual(employee.post('/api/walkthrough',json=feedback).status_code,201)
        self.assertEqual(employee.get(home+'?return_page=0').status_code,400)
        uri=ledger+'/'+self.cid+'/supplements'
        form={'title':'按退回意见补件','rev':'1','retain':['d01','d02','d03'],'submitter_department':'采购部','payment_request':request}
        self.assertEqual(colleague.post(uri,data=form,content_type='multipart/form-data').status_code,404)
        child=employee.post(uri,data=form,content_type='multipart/form-data')
        self.assertEqual(child.status_code,202,child.json)
        self.assertEqual(employee.get(home).json['payment_returns']['total'],0)
        self.assertEqual(employee.get(ledger+'/'+child.json['id']).json['supplement_of']['id'],self.cid)
        self.assertEqual(colleague.get(ledger+'/'+child.json['id']).status_code,404)

    def test_signed_selection_is_ordered_and_excludes_uncited_neighbour_on_same_page(self):
        page=self.questions()
        other={"doc":page["doc"],"page":page["page"],"expense":self.service["fee_acceptance"]["expense"],
               "purpose":"item","region":page["anchors"][0]["region"],"page_sha256":page["page_sha256"]}
        saved=self.client.post(self.api+'/review-log',json={"key":uuid4().hex,"sha256":self.query["basis"],"finding":self.service["id"],
            "action":"note","expected":0,"reviewer":"演练财务","note":"另一项服务的交付核查。","visual":other})
        self.assertEqual(saved.status_code,201,saved.json)
        for bad in ({'entries':[]},{'entries':[self.ids[0]]},{'entries':self.ids*2},{'entries':[True,self.ids[1]]},
                    {'entries':[self.ids[0],999999]},{'entries':self.ids,'entry':self.ids[0]},
                    {'entries':[self.ids[0],saved.json['receipt_entry']]}):
            with self.subTest(bad=bad):
                self.assertEqual(self.sign(bad).status_code,409)
        self.assertEqual(self.sign({'entries':self.ids}).status_code,200)
        signed=self.store.detail(self.cid)['decisions'][0]
        target=signed['return_target'];self.assertNotIn('observation',target)
        obs=observations(target)
        self.assertEqual([o['seq'] for o in obs],self.ids)
        self.assertEqual([o['visual']['purpose'] for o in obs],['signer','item'])
        uri=f'/api/cases/{self.cid}/documents/{page["doc"]}/pages/1'
        for o in obs:
            with self.client.get(uri,query_string={'return_rev':1,'return_mark':o['seq'],'crop':1}) as image:
                self.assertEqual(image.headers['X-Region-RGB-SHA256'],o['visual']['region_rgb_sha256'])
        self.assertEqual(self.client.get(uri,query_string={'return_rev':1,'return_mark':self.date['seq'],'crop':1}).status_code,404)
        case='/api/cases/'+self.cid+'/reports/1'
        signed_bundle=self.client.get(case).json
        report=self.client.get(case+'/inspection-report',query_string={'basis':signed_bundle['sha256'],
                               'signoff':signed_bundle['payment_signoff']['sha256'],'format':'md'})
        self.assertEqual(report.status_code,200,report.data[:300])
        instructions=report.get_data(as_text=True).split('### 指定补件费用')[1].split('出具时的系统建议')[0]
        first,second=self.ids
        self.assertLess(instructions.index(f'receipt_mark={first}&'),instructions.index(f'receipt_mark={second}&'))
        self.assertNotIn(f'receipt_mark={self.date["seq"]}&',instructions)
        self.assertIn('费用 2',instructions)
        for line in target['sources']:
            self.assertIn(f'walkline={line["line"]}&',instructions)
        changed=deepcopy(target);changed['observations'].reverse()
        with self.assertRaises(ValueError):
            verify_target(self.bundle['report'],self.query['basis'],{**signed,'return_target':changed})
        with self.store.connect() as db:
            import payment_review_log
            log=payment_review_log.archive(db,self.cid,1,self.query['basis'])
        altered=deepcopy(log);altered['entries'][0]['note']='另一条与原图无关的回复'
        with self.assertRaisesRegex(ValueError,'核图'):
            verify_return_seal(altered,signed)
        self.assertEqual(verify(self.export(),True)[:2],(self.cid,1))
        self.assertEqual(mark_ids({"entries":list(range(1,13))}),list(range(1,13)))

    def test_employee_reply_file_pins_and_explicit_finance_link_are_reproducible(self):
        target=self.accepted_return()
        report=self.bundle['report'];documents=report['graph']['documents']
        scan=documents[2];attachment={'doc':scan['id'],'sha256':scan['sha256']}
        answer={'entry':self.qty['seq'],'note':'清单在补交文件中。','attachment':attachment}
        other={'entry':self.signer['seq'],'note':'实际授权仍待补交。'}
        for bad in ([{**answer,'entry':self.date['seq']}],[answer,answer],[{**answer,'attachment':{**attachment,'sha256':'0'*64}}],
                    [{'entry':self.ids[0],'note':'  '}],[{**other,'note':'bad\x00'}],{'entry':self.ids[0]},[float('nan')],None):
            with self.subTest(bad=bad):
                self.assertEqual(self.supplement(bad).status_code,400)
        key=uuid4().hex
        created=self.supplement([answer,other],key);self.assertEqual(created.status_code,202,created.json)
        child=created.json['id']
        self.assertEqual(self.supplement([answer,other],key).json['id'],child)
        self.assertEqual(self.supplement([{**answer,'note':'另一说明'},other],key).status_code,409)
        receipt=self.store.detail(child)['supplement_of']
        self.assertEqual(receipt['point_replies'],[other,answer])
        self.assertEqual(len(receipt['point_reply_hash']),64)
        outputs={p['sha256']:p['extraction'] for p in self.store.pages(self.cid)}
        def extract(path):
            trace=deepcopy(outputs[hashlib.sha256(path.read_bytes()).hexdigest()])
            return trace['output'],trace
        worker=Worker(self.store,extract,lambda g,f:([],{'model':'fixture','output':{'followups':[]}}))
        self.assertEqual(self.store.claim(),child);worker.run(child)
        info=self.store.report(child,1);current=info['report']
        self.assertEqual(current['supplement']['point_replies'],[other,answer])
        follow=current['supplement']['expense_followup'];self.assertEqual(follow['state'],'matched')
        new=next(f for f in current['findings'] if f['id']==follow['finding'])
        p=self.qty['visual']
        raw={k:p[k] for k in ('expense','doc','page','purpose','region','page_sha256')}
        image=lambda d,n:(self.store.files/child/d/f'{n}.jpg').read_bytes()
        checked=reconstruct(current,new,{**raw,'return_entry':self.ids[1]},image)
        self.assertEqual(checked['region_rgb_sha256'],p['region_rgb_sha256'])
        for before,seq in [(current,self.date['seq']),(report,self.ids[1])]:
            with self.assertRaisesRegex(CaseError,'前案签收'):
                reconstruct(before,new,{**raw,'return_entry':seq},image)
        unclear=deepcopy(current);unclear['graph']['payment_request']['recipients'][0]['expenses'].append(
            deepcopy(unclear['graph']['payment_request']['recipients'][0]['expenses'][1]))
        unclear['supplement']['expense_followup']=compare_target(unclear,report,target)
        self.assertEqual(unclear['supplement']['expense_followup']['state'],'ambiguous')
        with self.assertRaisesRegex(CaseError,'前案签收'):
            reconstruct(unclear,new,{**raw,'return_entry':self.ids[1]},image)
        endpoint='/api/cases/'+child+'/reports/1'
        def add(visual,key):
            return self.client.post(endpoint+'/review-log',json={'key':key,'sha256':info['sha256'],'finding':new['id'],
                 'action':'note','expected':0,'reviewer':'合成财务','note':'核对原页并留存意见。','visual':visual})
        firstkey=uuid4().hex
        self.assertEqual(add({**raw,'return_entry':self.ids[1]},firstkey).status_code,201)
        self.assertEqual(add({**raw,'return_entry':self.ids[0]},firstkey).status_code,409)
        latest={}
        for seq,visual in [(self.ids[0],self.signer['visual']),(self.ids[1],self.qty['visual'])]:
            current_point={k:visual[k] for k in raw}
            saved=add({**current_point,'return_entry':seq},uuid4().hex)
            self.assertEqual(saved.status_code,201,saved.json);latest[str(seq)]=saved.json['receipt_entry']
        for _ in range(4):
            self.assertEqual(add(raw,uuid4().hex).status_code,201)
        stored=self.client.get(endpoint).json
        self.assertEqual({k:e['seq'] for k,e in stored['receipt_point_marks'].items()},latest)
        self.assertFalse(any('return_entry' in e['visual'] for e in stored['receipt_followup_marks']))
        archive=io.BytesIO();export_bundle(self.store,child,1,archive)
        self.assertEqual(verify(archive,True)[:2],(child,1))
        def swap(files,paper,journal):
            journal['supplement_of']['point_replies'][1]['attachment']['doc']='d02'
        with self.assertRaisesRegex(ValueError,'文件|回复|补件'):
            verify(repack(archive,swap))
        def reassign(files,paper,journal):
            log=json.loads(files['review/entries.json']);log['entries'][0]['visual']['return_entry']=self.date['seq']
            files['review/entries.json']=json.dumps(log,ensure_ascii=False).encode()
        with self.assertRaisesRegex(ValueError,'选区'):
            verify(repack(archive,reassign))
        with self.store.connect(True) as db:
            db.execute("UPDATE case_supplements SET point_replies='[]' WHERE child=?",(child,))
        with self.assertRaisesRegex(CaseError,'逐项回复'):
            self.store.detail(child)
