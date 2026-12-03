"""Prepare a disposable itemized payment using a real PDF and a deterministic test reader."""

from io import BytesIO
import json
from pathlib import Path
import sys

root=Path(__file__).resolve().parents[2]
sys.path[:0]=[str(root/"server"),str(root/"docs"/"samples")]
from itemized_payment import generate, TITLE, REFERENCE, INVOICE
from generate import BUYER, SELLER
from jobs import Worker
from main import create_app
from storage import Store

def extract(_):
    readings=[("invoice","增值税普通发票","增值税普通发票"),("invoice_id",INVOICE,"发票号码："+INVOICE),
              ("buyer",BUYER,"采购方："+BUYER),("seller",SELLER,"供应方："+SELLER),("contract_id",REFERENCE,"合同编号："+REFERENCE),
              ("total","4,900.00","含税总额：4,900.00")]
    facts=[{"field":k,"value":v,"quote":q,"region":"top"} for k,v,q in readings]
    out={"quality":"readable","facts":facts}
    return out, {"model":"fixture","output":out,"check":{"model":"fixture","output":{"checks":[
        {"index":str(n),"support":"clear"} for n in range(1,len(facts)+1)]}}}

folder=Path(sys.argv[1])
req,path=generate(folder.parent/"invoice")
store=Store(folder)
worker=Worker(store,extract,lambda graph,findings:([],{"model":"fixture","output":{"followups":[]}}))
client=create_app(store,worker).test_client()
post=client.post("/api/payment-requests",headers={"Idempotency-Key":"single-itemized-payment-browser"},
    data={"title":TITLE,"submitter_name":"演练人员","submitter_department":"演练财务部","payment_request":json.dumps(req),
          "files":(BytesIO(path.read_bytes()),path.name)})
assert post.status_code==202,post.json
cid=post.json["id"]
worker.run(store.claim())
result=client.get("/api/cases/"+cid+"/reports/1").json
assert [l["result"]["verdict"] for l in result["expense_review"]["groups"][0]["lines"]]==["pass","reject"],result["expense_review"]
print(cid)
