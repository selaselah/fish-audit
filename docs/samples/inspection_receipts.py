"""Watermarked purchase files with a separate acknowledgement for the inspection report."""

import argparse
from hashlib import sha256

from reportlab.pdfgen.canvas import Canvas

from generate import BUYER, draw_pdf_page, embedded_font
from inspection_report_samples import NUMBER, REGISTER_FIELDS, generate
from contract_milestones import PROFILE, documents
from run import submit, wait


CASES = {"before":"终验所引报告在付款前登记签收", "after":"终验所引报告在付款后登记签收",
         "other_file":"终验所引报告与签收单所列文件摘要不同"}


def receipt_files(seed):
    shared = generate(seed, issuance=True)["before"]
    code = sha256(seed.encode()).hexdigest()[:8].upper()
    contract = documents(code, "complete")["采购合同"][0]
    digest = sha256(shared[-1].read_bytes()).hexdigest()
    font = embedded_font("ReportReceiptCJK")
    result = {}
    for case in CASES:
        folder = shared[-1].parent / case
        folder.mkdir()
        path = folder / "收件记录.pdf"
        page = Canvas(str(path), pagesize=(595,842), invariant=1)
        page.setTitle("检测报告签收单")
        rows = [("报告编号", NUMBER), contract, ("收件单位", BUYER), ("收件人","演练林宁"),
                ("签收状态","已签收"), ("寄出日期","2026年9月20日"),
                ("签收日期","2026年9月20日" if case=="before" else "2026年9月24日")]
        draw_pdf_page(page, "检测报告签收单", rows, font=font)
        page.setFont(font, 10)
        received_hash = sha256(b"other synthetic report").hexdigest() if case=="other_file" else digest
        page.drawString(48, 649-34*len(rows), "报告SHA-256："+received_hash)
        page.save()
        result[case] = [*shared, path]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", default="synthetic-report-receipt-v1")
    parser.add_argument("--run", action="store_true")
    args = parser.parse_args()
    runs = []
    for case, paths in receipt_files(args.seed).items():
        print(case, paths[-1], flush=True)
        if args.run:
            key = sha256(b"".join(sha256(p.read_bytes()).digest() for p in paths)).hexdigest()
            cid = submit("合成演练 · "+CASES[case], paths, key, PROFILE)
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
        report = read_back(cid, "合成演练 · "+CASES[case], materials, wait(cid),
                           only=set(materials)-{"随附资料.pdf","收件记录.pdf"}, extra_fields=REGISTER_FIELDS)
        finding, = [f for f in report["findings"] if f["rule"]=="H05"]
        check, = finding["inspection_report_dates"]
        receipt = check["receipt"]
        assert check["days"]==-1 and report["result"]["human_required"]
        assert (receipt["state"],receipt.get("days"))=={
            "before":("same_file",-1),"after":("same_file",3),"other_file":("different_file",None)}[case]
