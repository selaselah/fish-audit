"""Synthetic contract originals and intake values for the CK006 browser regression."""

from generate import BUYER, SELLER, draw_pdf_page, embedded_font
import pypdfium2 as pdfium
from reportlab.pdfgen import canvas


OTHER_SELLER = "南桥演练维保公司"
OTHER_CONTRACT = "NT-WB-082"
SERVICE = ("contract_service_range", "服务周期", "2026.11.01 — 2027.10.31")
VALIDITY = ("contract_validity_range", "合同有效期", "2026.10.01 — 2027.10.31")
EXPIRY = ("valid_until", "合同有效期至", "2027.10.31")
RENEWAL = "期满则自动续期"


def add_contracts(documents):
    kind, title, rows = documents["d02"]
    documents["d02"] = (kind, title, [*rows, SERVICE, VALIDITY])
    # Each look-alike either shares the contract number or shares both parties.
    # Its very broad period would incorrectly clear the second installer's missing start.
    broad = ("contract_service_range", "服务周期", "2024.01.01 — 2030.12.31")
    alternatives = [
        ("d04", "维保安装合同", BUYER, OTHER_SELLER, OTHER_CONTRACT, EXPIRY),
        ("d05", "另案采购合同", "西港演练采购中心", OTHER_SELLER, OTHER_CONTRACT, broad),
        ("d06", "另案供应合同", BUYER, SELLER, OTHER_CONTRACT, broad),
        ("d07", "维保另期合同", BUYER, OTHER_SELLER, "NT-WB-083", broad),
    ]
    for doc, title, buyer, seller, reference, period in alternatives:
        documents[doc] = (kind, title, [
            ("contract_id", "合同编号", reference), ("buyer", "采购方", buyer),
            ("seller", "供应方", seller), period,
        ])


def write_pdf(path, title, fields, font, clause=None):
    pdf = canvas.Canvas(str(path), pagesize=(595, 842), invariant=1)
    pdf.setTitle(title)
    draw_pdf_page(pdf, title, [(label, value) for _, label, value in fields], font=font, spacing=29)
    if clause:
        pdf.drawString(48, 649 - 29 * len(fields), clause)
    pdf.save()


def browser_intake(request, invoice, documents):
    payee, = request["recipients"]
    boundary, late = payee["expenses"]
    boundary.update(service_start="2026-11-01", service_end="2027-10-31")
    late.update(service_start="2027-10-01", service_end="2027-11-01")
    payee["expenses"].extend([
        {"description": "调试费", "amount": "60.00", "service_start": "2026-10-31", "service_end": "2026-11-01"},
        {"description": "巡检费", "amount": "40.00", "service_start": "2027-06-01"},
    ])
    payee["amount"] = "5300.00"
    request["recipients"].append({
        "name": OTHER_SELLER, "reference": OTHER_CONTRACT, "account": "0001800000002002", "amount": "180.00",
        "expenses": [{"description": "安装费", "amount": "180.00", "service_start": "2026-11-01", "service_end": "2027-10-31"}],
    })
    request["total"] = "5480.00"
    paths = [invoice]
    font = embedded_font("CK006ContractOriginals")
    for _, title, fields in list(documents.values())[1:]:
        path = invoice.with_name(title + ".pdf")
        write_pdf(path, title, fields, font)
        paths.append(path)
    renewal = invoice.parent / "自动续期" / paths[1].name
    renewal.parent.mkdir(exist_ok=True)
    _, title, fields = documents["d02"]
    write_pdf(renewal, title, fields, font, RENEWAL)
    with pdfium.PdfDocument(str(renewal)) as pdf:
        line = pdf[0].get_textpage().get_text_bounded().splitlines().index(RENEWAL) + 1
    renewal_fee = {**boundary, "description": "安装费", "amount": "900.00"}
    end_only = {"description": "复验费", "amount": "50.00", "service_end": "2027-10-31"}
    renewal_request = {**request, "total": "1130.00", "recipients": [
        {**payee, "amount": "950.00", "expenses": [renewal_fee, end_only]}, request["recipients"][1],
    ]}
    return {
        "request": request, "files": [str(path.resolve()) for path in paths],
        "renewal": {"title": "合成演练 · 安装合同自动续期", "request": renewal_request,
                    "files": [str(p.resolve()) for p in [invoice, renewal, paths[2], paths[3]]], "line": line},
    }
