"""Prospective changes to the second installment in a watermarked purchase agreement."""

import argparse
import hashlib

from contract_milestones import PROFILE, confirm_printed_records, documents
from generate import BUYER, ROOT, SELLER, embedded_font, pdf
from quality_addenda import FIELDS as AGREEMENT_FIELDS, TITLE
from quality_reinspection import reconcile_training_pages
from receipt_before_payment import FIELDS as RECEIPT_FIELDS
from run import BASE, get, submit
from stage_transfers import LABELS as BANK_FIELDS, TITLES as BANK_TITLES


CASES = {"later":"付款后补充收票前提", "earlier":"变更已生效，实付早于收票",
         "same_day":"补充协议生效与实付同日", "unsigned":"第二期变更乙方尚待盖章",
         "split":"两笔验收款分别支付在补充协议生效前后",
         "dated_pending":"验收款补充协议乙方列有日期且注明待盖章"}
FIELDS = {**AGREEMENT_FIELDS, **RECEIPT_FIELDS, "原付款条款":"previous_payment_stage",
          "变更后付款条款":"revised_payment_stage"}
OLD_TERM = "第二期：最终验收合格后支付60%"
NEW_TERM = "第二期：最终验收合格且买方收到本合同对应的发票后支付60%"


def materials(seed, mode):
    digest = hashlib.sha256((seed + mode).encode()).hexdigest()
    code = digest[:8].upper()
    number = "99" + str(int(digest[8:24], 16)).zfill(20)[-18:]
    records = documents(code, "complete")
    common = records["采购合同"][:4]
    records["采购发票"] = [*common,("发票号码",number),("开票日期","2026年9月18日")]
    if mode in ("earlier","same_day","split"):
        received = "2026年9月24日" if mode=="split" else "2026年9月22日"
        records["验收报告"].extend([("签收发票号码",number),("收票日期",received),("收票方签章",BUYER+"（已盖章）")])
    change = [("补充协议编号","YL-BG-"+code),("原合同编号",common[0][1]),*common[1:],
              ("变更范围","仅新增第二期验收款收票前提，其余条款不变"),
              ("原付款条款",OLD_TERM),("变更后付款条款",NEW_TERM),
              ("变更适用时点","仅适用于本协议生效后支付的第二期验收款"),
              ("协议生效条款","本协议自双方盖章之日起生效"),("甲方签章",BUYER+"（已盖章）"),
              ("甲方盖章日期","2026年9月16日")]
    if mode in ("unsigned","dated_pending"):
        change.append(("乙方签章","待盖章"))
        if mode=="dated_pending":
            change.append(("乙方盖章日期","2026年9月22日"))
    else:
        day={"earlier":18,"same_day":21,"later":22,"split":22}[mode]
        change.extend([("乙方签章",SELLER+"（已盖章）"),("乙方盖章日期",f"2026年9月{day}日")])
    records[TITLE]=change
    if mode=="split":
        records["采购合同"].extend([("币种","人民币"),("金额单位","元")])
        bank=records.pop("银行付款回单")
        for i,(name,amount,paid) in enumerate(zip(BANK_TITLES,("25,000.00","35,000.00"),("2026年9月21日","2026年9月23日")),1):
            values={"付款金额":amount,"付款日期":paid}
            records[name]=[(label,values.get(label,value)) for label,value in bank]+[
                ("交易流水号",f"YL-{code}-{i}"),("币种","人民币"),("金额单位","元")]
    folder=ROOT / "验收款条款变更" / code
    folder.mkdir(parents=True,exist_ok=True)
    font=embedded_font("ProspectivePaymentChangeCJK")
    for title,rows in records.items():
        pdf(folder/(title+".pdf"),BANK_TITLES.get(title,title),rows,font=font)
    return folder,records


def check(report, mode):
    def statuses(rule):
        return [f["status"] for f in report["findings"] if f["rule"]==rule]
    phases=[f for f in report["findings"] if f["rule"]=="H04"]
    payments=[f for f in report["findings"] if f["rule"]=="H05"]
    agreements=report["graph"].get("addendum_pdf_sources",{}).get("records",[])
    if any(r["state"]=="typeset" for r in agreements):
        # These generated PDFs contain printed signature columns. The title supplied at intake is a claim.
        by_day={f["payment_change"]["paid_on"]:f for f in payments}
        expected={"split":{"2026-09-21":-1,"2026-09-23":1},
                  "earlier":{"2026-09-21":3},"later":{"2026-09-21":-1},"dated_pending":{"2026-09-21":-1},
                  "same_day":{"2026-09-21":0},"unsigned":{"2026-09-21":None}}[mode]
        assert len(payments)==len(by_day) and by_day.keys()==expected.keys()
        seal_risk=mode=="dated_pending" and report["policy"]["version"]>="2026.11.29.13"
        for when,days in expected.items():
            pay=by_day[when]
            change=pay["payment_change"]
            assert change["applies"]=="pending" and change["effective_on"] is None and pay["status"]==("risk" if seal_risk else "missing")
            if report["policy"]["version"]>="2026.11.29.13" and mode in ("dated_pending","unsigned"):
                notice,=change["seal_notices"]
                fact,=[f for f in report["graph"]["facts"] if f["id"]==notice["signature_ref"]]
                assert notice["side"]=="seller" and notice["notation"]=="待盖章" and fact["field"]=="seller_signature"
                assert fact["quote"]==fact["source_line"]["text"]=="乙方签章：待盖章"
                assert notice["date_ref"]==change["seller_date_ref"] and notice["stated_on"]==("2026-09-22" if seal_risk else None)
                links=[e for e in report["graph"]["edges"] if e["type"]=="compares_amendment_seal_date" and e["from"]==fact["id"]]
                assert links==([{"type":"compares_amendment_seal_date","from":fact["id"],"to":notice["date_ref"],
                                 "evidence":[change["effect_ref"],fact["id"],notice["date_ref"]]}] if seal_risk else [])
            else:
                assert "seal_notices" not in change
            if days is None or report["policy"]["version"]<"2026.11.29.12":
                assert "recorded_order" not in change
            else:
                assert change["recorded_order"]=={"latest_on":max(change["buyer_on"],change["seller_on"]),"days":days,
                        "evidence":[change["buyer_date_ref"],change["seller_date_ref"],change["paid_ref"]]}
        assert len({p["payment_change"]["paid_ref"] for p in payments})==len(payments)
        assert phases[1]["payment_change"]["applies"]=="pending" and phases[1]["status"]==("risk" if seal_risk else "missing")
        assert report["result"]["human_required"]
        return
    payment,=payments
    condition, timing, edition = {"later":("missing","ok","original"),"earlier":("ok","risk","amended"),
                                  "same_day":("ok","missing","same_day"),"unsigned":("missing","missing","pending")}[mode]
    assert statuses("H01")==statuses("H02")==statuses("H03")==["ok"], [(f['rule'],f['detail']) for f in report['findings'] if f['status']!='ok']
    assert statuses("H04")==["ok",condition,"ok"] and payment["status"]==timing
    assert phases[1]["payment_change"]["scope_clear"] and payment["payment_change"]["applies"]==edition
    assert all("payment_change" not in f for f in (phases[0],phases[2]))
    if edition=="original":
        assert "invoice_receipt" not in payment and phases[1]["invoice_receipt"]["receipt"]["status"]=="missing"


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run",action="store_true")
    parser.add_argument("--run-id",default="prospective-payment-change-v1")
    parser.add_argument("--cases",nargs="+",choices=CASES,default=list(CASES))
    args=parser.parse_args()
    queue=[]
    for mode in args.cases:
        folder,records=materials(args.run_id,mode)
        if args.run:
            cid=submit("合成演练 · "+CASES[mode],sorted(folder.glob("*.pdf")),args.run_id+"-"+mode,PROFILE)
            queue.append((cid,mode,folder,records)); print(mode,BASE+"/workpaper/"+cid,flush=True)
        else:
            print(folder)
    for cid,mode,folder,records in queue:
        reconcile_training_pages(cid,folder,records,case_titles=CASES.values(),
                                 field_labels={**BANK_FIELDS,**FIELDS} if mode=="split" else FIELDS,printed_titles=BANK_TITLES,
                                 document_types={TITLE:"contract_addendum","采购发票":"invoice"})
        report=confirm_printed_records(cid,folder,records)
        check(report,mode)
        print(mode,"R"+str(get("/api/cases/"+cid)["rev"]),report["result"]["verdict"],flush=True)
