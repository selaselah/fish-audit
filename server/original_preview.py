"""Read individual physical PDF pages only after verifying the uploaded original."""

import math
from io import BytesIO

import pypdfium2 as pdfium
from flask import Response

from config import CaseError
from original_files import verified_stream
from pdf_execution import PDFIUM_LOCK


PREVIEW_TYPES = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg",
                 ".jpeg": "image/jpeg", ".webp": "image/webp"}


def pdf_page(doc,path,number):
    if doc["ext"] != ".pdf":
        raise CaseError("请选择 PDF 原件页。",400)
    with verified_stream(path,doc["sha256"]) as stream:
        return pdf_stream_page(stream,doc["sha256"],number)


def pdf_stream_page(stream, sha256, number):
    try:
        with PDFIUM_LOCK, pdfium.PdfDocument(stream) as pdf:
            count = len(pdf)
            if not 1 <= number <= count:
                raise CaseError("原件没有这一页。",404)
            page = pdf[number-1]
            try:
                width,height = page.get_size()
                if not all(math.isfinite(v) and v>0 for v in (width,height)):
                    raise CaseError("原页尺寸无效，请下载原件核对。")
                bitmap = page.render(scale=min(2,1500/max(width,height)))
                try:
                    output = BytesIO()
                    bitmap.to_pil().convert("RGB").save(output,"JPEG",quality=86)
                finally:
                    bitmap.close()
            finally:
                page.close()
    except (pdfium.PdfiumError,OSError,ValueError,OverflowError) as error:
        raise CaseError("无法显示此页，可下载原件核对。") from error
    return Response(output.getvalue(), mimetype="image/jpeg", headers={
        "X-Document-Pages":str(count), "X-Original-SHA256":sha256})
