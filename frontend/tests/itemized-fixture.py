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
app=create_app(store,worker)
client=submitter=app.test_client()
team="--team" in sys.argv
prefix="/api"
workspace=None
headers={"Idempotency-Key":"single-itemized-payment-browser"}
review_headers={}
def register(login,invite=None):
    account=app.test_client()
    result=account.post("/api/auth/register",json={"login":login,"name":login,"password":"synthetic-expenses-17",
                        "workspace":"费用行验收企业","invite":invite})
    assert result.status_code==201,result.json
    return account,result.json["selected"],{"X-CSRF-Token":result.json["csrf"]}

if team:
    admin,workspace,admin_headers=register("expense-admin")
    prefix+="/w/"+workspace
    members={}
    for role in ("employee","auditor","legal"):
        response=admin.post("/api/workspaces/"+workspace+"/invites",headers=admin_headers,json={"role":role})
        assert response.status_code==201,response.json
        members[role]=register("expense-"+role,response.json["token"])
    submitter,_,employee_headers=members["employee"]
    client,_,review_headers=members["auditor"]
    headers.update(employee_headers)
form={"title":TITLE,"submitter_department":"演练财务部","payment_request":json.dumps(req),
      "files":(BytesIO(path.read_bytes()),path.name)}
if not team:
    form["submitter_name"]="演练人员"
post=submitter.post(prefix+"/payment-requests",headers=headers,data=form)
assert post.status_code==202,post.json
cid=post.json["id"]
worker.run(store.claim())
report_url="/cases/"+cid+"/reports/1"
result=client.get(prefix+report_url).json
assert [l["result"]["verdict"] for l in result["expense_review"]["groups"][0]["lines"]]==["pass","reject"],result["expense_review"]
rerun=client.post(prefix+"/cases/"+cid+"/rerun",headers=review_headers,json={"rev":1})
assert rerun.status_code==202,rerun.json
worker.run(store.claim())
assert client.get(prefix+"/cases/"+cid).json["rev"]==2
if team:
    fee=result["expense_review"]["groups"][0]["lines"][1]
    source=fee["sources"][0]
    context={"screen":"case","case_id":cid,"rev":1,"tab":"report","payrow":"1","expense":fee["key"],
             "expense_rule":fee["checks"][1],"dialog":"page-dialog","doc":source["doc"],"page":source["page"],"line":source["line"],
             "raw_ref":f"expense-item/{source['doc']}/p{source['page']}/l{source['line']}"}
    outside=register("expense-outside")
    for account,wid,csrf in [members["employee"],members["legal"],outside]:
        base="/api/w/"+wid
        expected=403 if wid==workspace else 404
        assert account.get(base+report_url).status_code==expected
        reply=account.post(base+"/walkthrough",headers=csrf,json={"id":"a"*32,"text":"测试费用引文","context":context})
        assert reply.status_code==expected,(reply.status_code,reply.json)
    assert admin.get(prefix+report_url).status_code==200
print(json.dumps({"case":cid,"workspace":workspace}))
