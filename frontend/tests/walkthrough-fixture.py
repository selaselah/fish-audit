"""Make a disposable workpaper with a synthetic field for browser navigation."""

from io import BytesIO
from pathlib import Path
import json
import sys

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
from jobs import Worker
from main import create_app
from storage import Store


def extract(_):
    output = {"quality":"readable","facts":[{"field":"invoice_id","value":"TEST-17","quote":"TEST-17","region":"top"}]}
    return output, {"model":"fixture","output":output,"check":{"model":"fixture","output":{"checks":[{"index":"1","support":"clear"}]}}}


store = Store(Path(sys.argv[1]))
worker = Worker(store, extract, lambda graph, findings: ([], {"model":"fixture","output":{"followups":[]}}))
client = create_app(store, worker).test_client()
image = BytesIO()
Image.new("RGB",(48,48),"white").save(image,"JPEG")
photo=image.getvalue()
image.seek(0)
prefix="/api"
headers={"Idempotency-Key":"walkthrough-test-fixture"}
team=len(sys.argv)>2 and sys.argv[2]=="--team"
if team:
    account=client.post("/api/auth/register",json={"login":"point-walker","name":"影像走查员","password":"synthetic-point-17","workspace":"影像走查企业"})
    assert account.status_code==201, account.json
    workspace=account.json["selected"]
    prefix+="/w/"+workspace
    headers["X-CSRF-Token"]=account.json["csrf"]
filename = "合成　页.jpg" if team else "合成页.jpg"
form={"title":"合成演练 · 走查","submitter_department":"演练财务部","files":(image,filename),"payment_request":json.dumps(
    {"payer":"走查演练单位","total":"30.00","currency":"CNY","application":{"purpose":"演练设备尾款","planned_on":"2026-12-01",
    "period_start":"2026-11-01","period_end":"2026-11-30"},"recipients":[
        {"name":"演练设备方","amount":"20.00","account":"0000 0000 0000 7314"},
        {"name":"演练运输方","amount":"10.00","account":"００００－００００－００００－７３１４"}]})}
if not team:
    form["submitter_name"]="走查演练员"
reply = client.post(prefix+"/payment-requests",headers=headers,data=form)
assert reply.status_code == 202, reply.json
worker.run(store.claim())
case = reply.json["id"]
assert store.report(case,1)["report"]["case_id"] == case
if "--row-tabs" in sys.argv:
    payee="合成演练"+"同名"*56+"收款单位"
    rows=[{"name":payee,"amount":str(i),"reference":"演练合同"+str(i)} for i in range(1,101)]
    form.update(title="合成演练 · 百行分款",files=(BytesIO(photo),filename),payment_request=json.dumps(
        {"payer":"走查演练单位","total":"5050.00","currency":"CNY","recipients":rows}))
    reply=client.post(prefix+"/payment-requests",headers={**headers,"Idempotency-Key":"row-tabs-limit"},data=form)
    assert reply.status_code==202, reply.json
    worker.run(store.claim())
    print(json.dumps({"case":case,"many_rows":reply.json["id"]}))
else:
    print(json.dumps({"case":case,"workspace":workspace}) if team else case)
