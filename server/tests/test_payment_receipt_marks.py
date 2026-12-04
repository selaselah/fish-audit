from copy import deepcopy
import hashlib
import io
from pathlib import Path
import sys
import unittest
from uuid import uuid4

from PIL import Image
from config import CaseError
import payment_review_log
from payment_receipt_marks import anchors
import test_payment_delivery_scope as sample
from verify import verify

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'docs'/'samples'))
from service_acceptance_table import FIRST, FOLLOWUP, TITLE, render


class ReceiptMarkTests(unittest.TestCase):
    setUp=sample.DeliveryScopeTests.setUp
    issue=sample.DeliveryScopeTests.issue
    export=sample.DeliveryScopeTests.export

    def start(self,scan=False,other=False):
        seller='另一家公司' if other else sample.SELLER
        rows=FOLLOWUP if scan else FIRST
        data=render(sample.BUYER,seller,sample.CONTRACT,'YS-M-012',rows,scanned=scan)
        facts=[{'field':k,'value':v,'quote':q,'region':'top'} for k,v,q in [('acceptance',TITLE,TITLE),('buyer',sample.BUYER,'采购单位：'+sample.BUYER),
               ('seller',seller,'服务单位：'+seller),('contract_id',sample.CONTRACT,'关联合同：'+sample.CONTRACT)]]
        self.issue(sample.contract('交付范围：'+sample.SERVICE+'、'+sample.MIGRATION),(data,'.pdf',{'quality':'readable','facts':facts}))
        self.service,self.migration=[f for f in self.bundle['report']['findings'] if f['rule']=='F14']
        self.query={'basis':self.bundle['sha256'],'finding':self.migration['id'],'expense':self.migration['fee_acceptance']['expense']}
        listing=self.client.get(self.api+'/receipt-marks',query_string=self.query)
        self.assertEqual(listing.status_code,200,listing.json)
        return listing.json['pages']

    def write(self,page,region,purpose='item'):
        visual={'doc':page['doc'],'page':page['page'],'page_sha256':page['page_sha256'],'expense':self.query['expense'],'purpose':purpose,'region':region}
        request={'key':uuid4().hex,'sha256':self.query['basis'],'finding':self.query['finding'],'action':'note','expected':0,'note':'请核对迁移的实际数量和验收签认。','reviewer':'演练财务','visual':visual}
        post=self.client.post(self.api+'/review-log',json=request)
        self.assertEqual(post.status_code,201,post.json)
        return request,post.json['entries'][0]

    def test_native_table_selection_return_and_independent_pixel_proof(self):
        page,=self.start()
        self.assertEqual(page['identity'],'identified')
        rows=[p for p in page['anchors'] if 'quantity' in p]
        self.assertEqual([(r['project'],r['quantity'],r['result']) for r in rows],FIRST)
        self.assertEqual({p['purpose'] for p in page['anchors']},{'item','date','signer'})
        request,entry=self.write(page,rows[1]['region']);seq=entry['seq']
        self.assertEqual(self.client.post(self.api+'/review-log',json=request).json['receipt_entry'],seq)
        self.assertEqual(self.client.post(self.api+'/review-log',json={**request,'visual':{**request['visual'],'region':rows[0]['region']}}).status_code,409)
        marked=entry['visual'];self.assertEqual(marked['printed']['project'],'历史项目空间迁移')
        doc=marked['doc'];raw=(self.store.files/self.cid/doc/'1.jpg').read_bytes()
        with Image.open(io.BytesIO(raw)) as image:
            self.assertEqual(hashlib.sha256(image.crop(marked['pixel_box']).convert('RGB').tobytes()).hexdigest(),marked['region_rgb_sha256'])
        address=self.api+'/receipt-marks/'+str(seq)
        self.assertEqual(self.client.get(address,query_string=self.query).json['entry'],entry)
        self.assertEqual(self.client.get(address,query_string={**self.query,'basis':'0'*64}).status_code,409)
        with self.client.get(address,query_string={**self.query,'download':'1'}) as cut:
            self.assertEqual(cut.mimetype,'image/png');self.assertEqual(cut.headers['X-Region-RGB-SHA256'],marked['region_rgb_sha256'])
        sign='/api/cases/'+self.cid+'/signoff';body={'rev':1,'decision':'return','reviewer':'演练财务','note':'请补专门的迁移验收凭证。'}
        wrong={**self.query,'finding':self.service['id'],'expense':self.service['fee_acceptance']['expense'],'entry':seq}
        self.assertEqual(self.client.post(sign,json={**body,'return_target':wrong}).status_code,409)
        self.assertEqual(self.client.post(sign,json={**body,'return_target':{**self.query,'entry':seq}}).status_code,200)
        signed=self.store.detail(self.cid)['decisions'][0]['return_target']
        self.assertEqual((signed['observation']['note'],signed['observation']['visual']),(entry['note'],marked))
        uri=f'/api/cases/{self.cid}/documents/{doc}/pages/1'
        self.assertEqual(self.client.get(uri,query_string={'return_rev':1,'return_mark':seq+1}).status_code,404)
        with self.client.get(uri,query_string={'return_rev':1,'return_mark':seq,'download':'1'}) as cropped:
            self.assertEqual(cropped.status_code,200,cropped.json);self.assertEqual(cropped.mimetype,'image/png')
        self.assertEqual(verify(self.export(),True)[:2],(self.cid,1))

    def test_scan_marks_are_observations_and_forged_pixels_fail_replay(self):
        page,=self.start(scan=True)
        self.assertEqual(page['anchors'],[])
        request,entry=self.write(page,[700,3690,8660,4160])
        self.assertNotIn('printed',entry['visual'])
        self.assertNotEqual(self.migration['status'],'ok')
        for patch in ({'region':[1,0,1,4]},{'quote':'已通过'},{'region':[False,0,1,2]},{'purpose':'approve'}):
            response=self.client.post(self.api+'/review-log',json={**request,'key':uuid4().hex,'visual':{**request['visual'],**patch}})
            self.assertEqual(response.status_code,400,response.json)
        with self.store.connect() as db:
            log=payment_review_log.archive(db,self.cid,1,self.bundle['sha256'])
        log['entries'][0]['visual']['region_rgb_sha256']='0'*64
        with self.assertRaisesRegex(ValueError,'选区'):
            payment_review_log.verify_archive(log,self.bundle['report'],1,self.bundle['sha256'],read_image=lambda d,n:(self.store.files/self.cid/d/f'{n}.jpg').read_bytes())
        path=self.store.files/self.cid/page['doc']/'1.jpg';path.write_bytes(b'wrong scan')
        self.assertEqual(self.client.get(self.api+'/receipt-marks/'+str(entry['seq']),query_string=self.query).status_code,409)
        with self.assertRaisesRegex(CaseError,'选区'):
            self.export()

    def test_another_supplier_cannot_be_offered_or_cited(self):
        self.assertEqual(self.start(other=True),[])
        issued=self.bundle['report']['graph']['payment_fee_acceptance']['pages'][0]
        bad={'doc':issued['doc'],'page':1,'page_sha256':issued['page_sha256'],'purpose':'item','region':[25,710,8940,1220],'expense':self.query['expense']}
        request={'key':uuid4().hex,'sha256':self.query['basis'],'action':'note','expected':0,'reviewer':'演练财务','note':'核对该项资料','finding':self.query['finding'],'visual':bad}
        self.assertEqual(self.client.post(self.api+'/review-log',json=request).status_code,409)

    def test_collapsed_columns_or_rows_outside_the_table_have_no_printed_shortcut(self):
        self.start()
        source=next(p for p in self.bundle['report']['graph']['payment_fee_acceptance']['pages'] if p['doc']=='d03')
        for change in ('reversed','gap','overlap'):
            with self.subTest(change=change):
                page=deepcopy(source)
                row=next(l for l in page['lines'] if '协作平台账号配置' in l['quote'])
                if change=='overlap':
                    row['rects'][1]=row['rects'][0]
                else:
                    for r in row['rects']:
                        delta=-.1 if change=='reversed' else .2
                        r[1]+=delta
                        r[3]+=delta
                self.assertFalse(any('quantity' in a for a in anchors(page)))

    def test_unreadable_stored_observation_stops_historical_access(self):
        page,=self.start()
        _,entry=self.write(page,page['anchors'][0]['region'])
        with self.store.connect(True) as db:
            db.execute("UPDATE payment_review_entries SET visual_receipt='null' WHERE seq=?",(entry['seq'],))
        response=self.client.get(self.api+'/receipt-marks/'+str(entry['seq']),query_string=self.query)
        self.assertEqual(response.status_code,409)
        self.assertIn('已损坏',response.json['error'])
