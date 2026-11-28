"""Watermarked attachments for a signed acceptance that refers to a numbered inspection report."""

import argparse
from hashlib import sha256
from pathlib import Path
from tempfile import mkdtemp

from contract_milestones import PROFILE, documents
from generate import ROOT, WATERMARK, embedded_font, pdf
from pdf_signing import signed_copy
from run import submit, wait
from supplier_annotations import REASON


NUMBER = "JC-2026-018"
REQUIRED = f"终验质量结论以正式检测报告（编号：{NUMBER}）为准。"
SCENARIOS = {"different":"验收签名所引检测报告与附件编号不同", "matched":"验收签名所引检测报告已定位"}
SCOPE_CASES = {"one":"四台逐台测温合同随附一台样机报告", "four":"四台逐台测温合同随附四台汇总报告"}
READING_CASES = {"over":"四台逐台测温合同所引报告末台超限","equal":"四台逐台测温合同所引报告末台达上限",
                 "foreign":"四台逐台测温合同所引报告末行编号不同"}
PAIRED_CASES = {"numbered":"终验所引检测报告与付款后复测附件并存","same_number":"终验所引编号对应两份相反读数的报告"}
ISSUE_DAYS = {"after":24,"same_day":21,"before":20}
ISSUANCE_CASES = {"after":"终验所引报告日期晚于验收款","same_day":"终验所引报告日期与验收款同日","before":"终验所引报告日期早于验收款"}
REGISTER_FIELDS = {"约定设备编号":"ordered_serials","验收设备编号":"delivered_serials","约定验收标准":"acceptance_criteria",
                   "检验依据":"inspection_basis","性能检测要求":"inspection_requirement","验收范围":"acceptance_scope",
                   "实际验收数量":"quantity_accepted","约定交付数量":"quantity_agreed"}


def scenarios(scope,readings,paired,issuance):
    if issuance:
        return ISSUANCE_CASES
    if paired:
        return PAIRED_CASES
    return READING_CASES if readings else SCOPE_CASES if scope else SCENARIOS


def procurement_records(code, *, scope=False, readings=False):
    records = documents(code, "complete")
    if scope or readings:
        records["采购合同"].insert(12, ("性能检测要求","全部交付设备逐台测温"))
    if readings:
        serials = "QC-01、QC-02、QC-03、QC-04"
        records["采购合同"].insert(11, ("约定设备编号",serials))
        records["验收报告"].insert(8, ("验收设备编号",serials))
    return records


def sign_acceptance(path):
    quantity = signed_copy(path.read_bytes(), "DeliveryCount", reason=REASON)
    path.write_bytes(signed_copy(quantity, "InspectionReview", reason=REQUIRED))


def generate(seed, *, scope=False, readings=False, paired=False, issuance=False):
    selected = scenarios(scope,readings,paired,issuance)
    readings = readings or paired or issuance
    code = sha256(seed.encode()).hexdigest()[:8].upper()
    parent = ROOT / "签名所引检测报告"
    parent.mkdir(parents=True, exist_ok=True)
    folder = Path(mkdtemp(prefix=code+"-", dir=parent))
    font = embedded_font("InspectionReferenceCJK")
    records = procurement_records(code,scope=scope,readings=readings)
    shared = []
    for title, fields in records.items():
        path = folder / (title+".pdf")
        pdf(path, title, fields, font=font)
        if title == "验收报告":
            sign_acceptance(path)
        shared.append(path)
    sets = {}
    for mode in selected:
        target = folder / mode
        target.mkdir()
        path = target / "随附资料.pdf"
        fields = [("报告编号", NUMBER if mode=="matched" else "JC-2026-081"),
                  records["验收报告"][0], ("检测项目","四门冷藏柜柜温"), ("检测结论","送检样机柜温符合约定值")]
        if scope or readings:
            fields[0] = ("报告编号", NUMBER)
            fields[3:] = [("检测范围","送检样机" if mode=="one" else "本合同全部交付设备"),
                          ("实际测温台数","1台" if mode=="one" else "4台"),
                          ("检测结论","送检样机柜温符合约定值" if mode=="one" else "所检设备柜温符合约定值")]
        if readings:
            units = [("QC-01","2"),("QC-02","3"),("QC-03","4"),("QC-99" if mode=="foreign" else "QC-04","4" if mode=="equal" or issuance else "8")]
            fields.extend(("单机测温",f"{serial}，柜温{value}℃") for serial,value in units)
        if issuance:
            fields.extend([("检测日期","2026年9月19日"),("出具日期",f"2026年9月{ISSUE_DAYS[mode]}日")])
        pdf(path, "检测报告", fields, font=font)
        attachments = []
        if paired:
            later = target / "复测附件.pdf"
            followup = [("报告编号",NUMBER if mode=="same_number" else "JC-2026-021"), *((k,v) for k,v in fields[1:] if k!="单机测温"),
                        ("报告日期","2026年9月24日"),("检测说明","整改后复测")]
            followup.extend(("单机测温",f"QC-0{i}，柜温3℃") for i in range(1,5))
            pdf(later,"检测报告",followup,font=font)
            attachments.append(later)
        sets[mode] = [*shared, *attachments, path]
    return sets


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", default="synthetic-inspection-reference-v1")
    parser.add_argument("--run", action="store_true")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--scope", action="store_true", help="生成逐台测温合同与不同检测台数的报告")
    group.add_argument("--readings", action="store_true", help="对照所引报告的逐台读数、合同限值和验收设备编号")
    group.add_argument("--paired", action="store_true", help="提交同一合同下两份异号或同号的检测报告")
    group.add_argument("--issuance", action="store_true", help="比较签名所引报告的出具日期与本期回单的付款日期")
    args = parser.parse_args()
    cases = []
    labels = scenarios(args.scope,args.readings,args.paired,args.issuance)
    for mode, paths in generate(args.seed, scope=args.scope, readings=args.readings, paired=args.paired,issuance=args.issuance).items():
        print(mode, paths[-1], flush=True)
        if args.run:
            key = sha256(b"".join(sha256(p.read_bytes()).digest() for p in paths)).hexdigest()
            cid = submit("合成演练 · "+labels[mode], paths, key, PROFILE)
            cases.append((cid, mode, paths))
            print(mode, cid, flush=True)
    for cid, mode, paths in cases:
        report = wait(cid)
        if args.scope or args.readings or args.paired or args.issuance:
            from printed_dates import read_back
            from reinspection_register import prepare

            originals = {}
            for path in paths:
                page, = prepare(path, 1, save_images=False)
                assert page["text"].splitlines()[0] == WATERMARK
                originals[path.name] = (sha256(path.read_bytes()).hexdigest(), page)
            report = read_back(cid, "合成演练 · "+labels[mode], originals, report,
                               only=set(originals)-{"随附资料.pdf","复测附件.pdf"}, extra_fields=REGISTER_FIELDS if args.readings or args.paired or args.issuance else None)
        rows = report["graph"]["signature_purposes"]["rows"]
        receipt, = [r["report_reference"] for r in rows if "report_reference" in r]
        expected = {"numbered":"matched","same_number":"multiple"}[mode] if args.paired else "matched" if args.scope or args.readings or args.issuance else mode
        assert receipt["state"]==expected and receipt["number"]==NUMBER
        if args.paired and mode=="numbered":
            assert receipt["coverage"]["readings"]["state"]=="outside"
        if args.scope:
            assert receipt["coverage"]["state"] == ("short" if mode=="one" else "count_only")
        if args.readings:
            assert receipt["coverage"]["readings"]["state"] == {"over":"outside","equal":"within","foreign":"identity"}[mode]
        if args.issuance:
            payment, = [f for f in report["findings"] if f["rule"]=="H05"]
            check, = payment["inspection_report_dates"]
            assert check["days"]==ISSUE_DAYS[mode]-21 and receipt["coverage"]["readings"]["state"]=="within"
        assert report["result"]["human_required"]
