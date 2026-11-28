"""Watermarked purchase files with a separate acknowledgement for the inspection report."""

import argparse
from hashlib import sha256

from reportlab.pdfgen.canvas import Canvas

from generate import BUYER, draw_pdf_page, embedded_font, pdf
from inspection_report_samples import NUMBER, REGISTER_FIELDS, generate, procurement_records, sign_acceptance
from contract_milestones import PROFILE
from run import submit, wait


CASES = {"before":"终验所引报告在付款前登记签收", "after":"终验所引报告在付款后登记签收",
         "other_file":"终验所引报告与签收单所列文件摘要不同"}
ROLE_CASES = {"named":"终验所引报告由合同指定的收件人登记",
              "received_by_inspector":"终验所引报告由合同指定的终验人收件",
              "accepted_by_receiver":"终验所引报告的收件人另行签了终验单"}
ROLE_FIELDS = {**REGISTER_FIELDS,"采购方检测报告签收人":"report_receiver","终验签认约定":"acceptance_signing_clause"}


def receipt_files(seed, *, roles=False):
    shared = generate(seed, issuance=True)["before"]
    code = sha256(seed.encode()).hexdigest()[:8].upper()
    records = procurement_records(code,readings=True)
    contract = records["采购合同"][0]
    digest = sha256(shared[-1].read_bytes()).hexdigest()
    font = embedded_font("ReportReceiptCJK")
    if roles:
        terms = [*records["采购合同"],("采购方检测报告签收人","演练林宁"),("终验签认约定","终验须由演练许澄签字确认")]
        pdf(shared[0],"采购合同",terms,font=font,spacing=28)
    result = {}
    for case in ROLE_CASES if roles else CASES:
        folder = shared[-1].parent / case
        folder.mkdir()
        path = folder / "收件记录.pdf"
        page = Canvas(str(path), pagesize=(595,842), invariant=1)
        page.setTitle("检测报告签收单")
        receiver = "演练许澄" if case=="received_by_inspector" else "演练林宁"
        rows = [("报告编号", NUMBER), contract, ("收件单位", BUYER), ("收件人",receiver),
                ("签收状态","已签收"), ("寄出日期","2026年9月20日"),
                ("签收日期","2026年9月20日" if roles or case=="before" else "2026年9月24日")]
        draw_pdf_page(page, "检测报告签收单", rows, font=font)
        page.setFont(font, 10)
        received_hash = sha256(b"other synthetic report").hexdigest() if case=="other_file" else digest
        page.drawString(48, 649-34*len(rows), "报告SHA-256："+received_hash)
        page.save()
        result[case] = [*shared, path]
        if case=="accepted_by_receiver":
            acceptance = folder / "验收报告.pdf"
            pdf(acceptance,"验收报告",[(k,"演练林宁（已签字）" if k=="验收签认" else v) for k,v in records["验收报告"]],font=font)
            sign_acceptance(acceptance)
            result[case][1]=acceptance
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", default="synthetic-report-receipt-v1")
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--roles", action="store_true",help="生成分别约定报告签收人和终验签认人的三案")
    args = parser.parse_args()
    runs = []
    labels=ROLE_CASES if args.roles else CASES
    for case, paths in receipt_files(args.seed,roles=args.roles).items():
        print(case, paths[-1], flush=True)
        if args.run:
            key = sha256(b"".join(sha256(p.read_bytes()).digest() for p in paths)).hexdigest()
            cid = submit("合成演练 · "+labels[case], paths, key, PROFILE)
            runs.append((case,cid,paths))
            print(case,cid,flush=True)
    for case,cid,paths in runs:
        from printed_dates import read_back
        from reinspection_register import prepare
        from generate import WATERMARK

        materials = {}
        for path in paths:
            page, = prepare(path, 1, save_images=False)
            assert page["text"].splitlines()[0]==WATERMARK
            materials[path.name] = sha256(path.read_bytes()).hexdigest(), page
        report = read_back(cid, "合成演练 · "+labels[case], materials, wait(cid),
                           only=set(materials)-{"随附资料.pdf","收件记录.pdf"}, extra_fields=ROLE_FIELDS if args.roles else REGISTER_FIELDS)
        finding, = [f for f in report["findings"] if f["rule"]=="H05"]
        check, = finding["inspection_report_dates"]
        receipt = check["receipt"]
        assert check["days"]==-1 and report["result"]["human_required"]
        if args.roles:
            assert (receipt["state"],receipt["days"])==("same_file",-1)
            assert {k:v["state"] for k,v in receipt["signers"].items()}=={
                "receipt":"different" if case=="received_by_inspector" else "same",
                "acceptance":"different" if case=="accepted_by_receiver" else "same"}
        else:
            assert (receipt["state"],receipt.get("days"))=={
                "before":("same_file",-1),"after":("same_file",3),"other_file":("different_file",None)}[case]
