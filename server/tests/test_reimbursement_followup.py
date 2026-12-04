from copy import deepcopy
from io import BytesIO
import json
import unittest
from uuid import uuid4

from storage import encode
import test_reimbursements as existing


class FollowupTests(unittest.TestCase):
    setUp=existing.ReimbursementFlow.setUp
    submit=existing.ReimbursementFlow.submit

    def start(self,*,specific=True):
        lines=[{'description':'安装耗材','spent_on':'2026-11-27','amount':'7.09','evidence':['new/d0'+str(i)]} for i in (1,2)]
        self.cid=self.submit(lines=json.dumps(lines)).json['id']
        self.mine=self.base+'/mine/'+self.cid
        self.review=self.base+'/review/'+self.cid
        self.assertEqual(self.decide('return',1,**({'line':2} if specific else {})).status_code,200)
        return self.staff.get(self.mine).json

    def decide(self,action,v,**fields):
        return self.finance.post(self.review+'/decision',json={'action':action,'version':v,'note':'请核对现场安装材料。',**fields})

    def resubmit(self,version,rows,origins=None,files=(),key=None):
        body={'version':str(version),'title':'安装报销','department':'实施','lines':json.dumps(rows),'note':'补交现场记录。'}
        if origins is not None:
            body['previous_lines']=json.dumps(origins)
        if files:
            body['files']=[(BytesIO(raw),name) for raw,name in files]
        return self.staff.post(self.mine+'/resubmit',data=body,content_type='multipart/form-data',
                               headers={'Idempotency-Key':key or uuid4().hex})

    def test_identically_named_expenses_can_change_position_and_cite_distinct_additions(self):
        v1=self.start();one,two=v1['lines'];old1,old2=(s['evidence'][0] for s in (one,two))
        self.assertEqual(self.staff.get(self.base+'/mine').json['claims'][0]['current_return'],
                         {'line_no':2,'expense':two['description'],'note':'请核对现场安装材料。'})
        files=[(b'new signed acceptance','补充签认.jpg'),(b'synthetic receipt','同一耗材票改名.jpg')]
        rows=[{**two,'amount':'17.25','evidence':[old2,'new/d01',old1,'new/d02']},one]
        key=uuid4().hex
        self.assertEqual(self.resubmit(1,rows,[2,1],files,key).status_code,201)
        self.assertNotIn('current_return',self.staff.get(self.base+'/mine').json['claims'][0])
        self.assertEqual(self.resubmit(1,rows,[2,1],files,key).status_code,200)
        self.assertEqual(self.resubmit(1,rows,[1,2],files,key).status_code,409)
        staff=self.staff.get(self.mine).json
        result=staff['followup']
        self.assertEqual(self.finance.get(self.review).json['followup'],result)
        self.assertEqual((result['scope'],result['previous']['number'],result['current']['number']),('expense',2,1))
        self.assertEqual(result['changed_fields'],['amount'])
        refs={d['name']:d['ref'] for d in staff['documents']}
        self.assertEqual({item['ref']:item['kind'] for item in result['files']},
                         {old2:'retained',old1:'linked',refs['补充签认.jpg']:'uploaded',refs['同一耗材票改名.jpg']:'same_bytes'})
        self.assertTrue(all(item['rows']==[1] for item in result['files']))
        with self.store.connect() as db:
            receipts=db.execute("SELECT fingerprint FROM reimbursement_events WHERE action IN ('submit','resubmit') ORDER BY seq").fetchall()
        self.assertEqual([result['previous_sha256'],result['sha256']],[r[0] for r in receipts])
        self.assertEqual(self.decide('approve',2).status_code,200)
        self.assertEqual(self.decide('pay',2,note='财务登记回执 P-17').status_code,200)
        self.assertEqual(self.staff.get(self.mine).json['view_stage'],'paid')
        prior=self.staff.get(self.mine+'?v=1').json
        self.assertNotIn('followup',prior);self.assertEqual(prior['view_stage'],'returned')

    def test_removed_untracked_and_whole_return_are_not_guessed_from_same_name_or_file(self):
        v1=self.start();one,two=v1['lines']
        self.assertEqual(self.resubmit(1,[two,one]).status_code,201)
        unknown=self.staff.get(self.mine).json['followup']
        self.assertEqual((unknown['scope'],unknown['current'],unknown['files']),('unknown',None,[]))
        self.assertEqual(self.decide('return',2,line=1).status_code,200)
        self.assertEqual(self.resubmit(2,[one,two],[2,None]).status_code,201)
        removed=self.staff.get(self.mine).json['followup']
        self.assertEqual((removed['scope'],removed['current']),('removed',None))
        self.assertEqual(removed['files'],[{'ref':two['evidence'][0],'version':2,'rows':[1],'kind':'unlinked'}])
        self.assertEqual(self.decide('return',3).status_code,200)
        self.assertEqual(self.resubmit(3,[one,{**two,'evidence':one['evidence']}],[1,2]).status_code,201)
        whole=self.finance.get(self.review).json['followup']
        self.assertEqual((whole['scope'],whole['previous'],whole['current']),('whole',None,None))
        same,other=whole['files']
        self.assertEqual((same['kind'],same['rows'],other['kind']),('retained',[1,2],'unlinked'))
        self.assertEqual(self.finance.get(self.review+'?v=2').json['followup'],unknown)

    def test_bad_correspondence_fails_atomically_and_changed_content_prevents_signoff(self):
        v1=self.start();rows=v1['lines']
        for malformed in ([1],[1,1],[2,3],[True,2],[0,1],{'old':1}):
            with self.subTest(origins=malformed):
                self.assertEqual(self.resubmit(1,rows,malformed).status_code,400)
                self.assertEqual(self.staff.get(self.mine).json['version'],1)
        self.assertEqual(self.resubmit(1,rows,[1,2]).status_code,201)
        for altered in (encode([2,1]),None):
            with self.store.connect(True) as db:
                db.execute('UPDATE reimbursement_versions SET previous_lines=? WHERE claim=? AND version=2',(altered,self.cid))
            self.assertEqual(self.finance.get(self.review).status_code,409)
            self.assertEqual(self.decide('approve',2).status_code,409)
        with self.store.connect(True) as db:
            db.execute('UPDATE reimbursement_versions SET previous_lines=? WHERE claim=? AND version=2',(encode([1,2]),self.cid))
            changed=deepcopy(rows);changed[1]['amount']='90.00'
            db.execute('UPDATE reimbursement_versions SET lines=? WHERE claim=? AND version=1',(encode(changed),self.cid))
        self.assertEqual(self.staff.get(self.mine).status_code,409)
        self.assertEqual(self.decide('return',2).status_code,409)

    def test_payment_registration_requires_the_total_entered_by_employee(self):
        rows=self.start()['lines']
        self.assertEqual(self.resubmit(1,rows,[1,2]).status_code,201)
        self.assertEqual(self.decide('approve',2).status_code,200)
        with self.store.connect(True) as db:
            db.execute('UPDATE reimbursement_versions SET total=? WHERE claim=? AND version=2',('999.00',self.cid))
        self.assertEqual(self.staff.get(self.mine).status_code,409)
        self.assertEqual(self.decide('pay',2).status_code,409)
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT stage FROM reimbursements WHERE id=?",(self.cid,)).fetchone()[0],'approved')

    def test_a_reused_original_must_match_the_version_that_uploaded_it(self):
        rows=self.start()['lines']
        for version in (1,2):
            self.assertEqual(self.resubmit(version,rows,[1,2]).status_code,201)
            if version==1:
                self.assertEqual(self.decide('return',2,line=2).status_code,200)
        with self.store.connect(True) as db:
            batch,doc=rows[1]['evidence'][0].split('/')
            db.execute('UPDATE reimbursement_files SET sha256=? WHERE batch=? AND id=?',('0'*64,batch,doc))
        self.assertEqual(self.finance.get(self.review).status_code,409)
        self.assertEqual(self.decide('approve',3).status_code,409)

    def test_a_missing_finance_return_cannot_be_used_for_resubmission_or_signoff(self):
        rows=self.start()['lines']
        with self.store.connect(True) as db:
            db.execute("UPDATE reimbursement_events SET action='missing' WHERE claim=? AND action='return'",(self.cid,))
        self.assertEqual(self.resubmit(1,rows,[1,2]).status_code,409)
        with self.store.connect(True) as db:
            db.execute("UPDATE reimbursement_events SET action='return' WHERE claim=? AND action='missing'",(self.cid,))
        self.assertEqual(self.resubmit(1,rows,[1,2]).status_code,201)
        with self.store.connect(True) as db:
            db.execute("UPDATE reimbursement_events SET line_no=3 WHERE claim=? AND action='return'",(self.cid,))
        self.assertEqual(self.finance.get(self.review).status_code,409)
        self.assertEqual(self.decide('approve',2).status_code,409)
