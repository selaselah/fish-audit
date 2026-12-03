"""Render physical pages from the verified bytes of submitted documents and photographs."""

import hashlib
import json
import math
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from contextlib import closing
from functools import cached_property
from io import BytesIO
from pathlib import Path

import pypdfium2 as pdfium
from flask import Response, send_file
from PIL import Image, ImageOps

from config import CaseError
from documents import HEIF_BRANDS, IMAGE_FORMATS, clause_text_only, layer_type, text_geometry
from original_files import verified_stream
from pdf_execution import PDFIUM_LOCK
import reimbursement_office


PREVIEW_TYPES = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg",
                 ".jpeg": "image/jpeg", ".webp": "image/webp"}
PHOTO_FORMATS = frozenset(IMAGE_FORMATS) | {".heic", ".heif"}
SCALE = 10000


def valid_region(box):
    return (isinstance(box,list) and len(box)==4 and all(type(x) is int for x in box)
            and 0<=box[0]<box[2]<=SCALE and 0<=box[1]<box[3]<=SCALE)


def parse_region(value):
    if not isinstance(value,str) or not re.fullmatch(r"[0-9]{1,5}(?:,[0-9]{1,5}){3}",value):
        raise CaseError("票据选区坐标无效。",400)
    box=[int(s) for s in value.split(",")]
    if not valid_region(box):
        raise CaseError("请选择原页内有面积的一处凭证。",400)
    return box


@dataclass
class VisualPage:
    data: bytes
    count: int
    office: dict | None = None

    @cached_property
    def sha256(self):
        return hashlib.sha256(self.data).hexdigest()

    def check(self, expected):
        if expected and expected!=self.sha256:
            raise CaseError("这张页图与所选凭证的摘要不符，请重新核对原件。",409)

    def response(self, source_hash):
        headers={"X-Document-Pages":str(self.count),"X-Original-SHA256":source_hash,
                 "X-Page-SHA256":self.sha256,"Cache-Control":"private, no-store"}
        if self.office:
            headers["X-Office-Page"]=json.dumps(self.office_reference,ensure_ascii=True)
        return Response(self.data,mimetype="image/jpeg",headers=headers)

    @cached_property
    def office_reference(self):
        lines=json.dumps(self.office["lines"],ensure_ascii=False,separators=(",",":"),sort_keys=True)
        return {**{k:v for k,v in self.office.items() if k!="lines"},"line_count":len(self.office["lines"]),
                "text_map_sha256":hashlib.sha256(lines.encode()).hexdigest()}

    def crop(self,region):
        with Image.open(BytesIO(self.data)) as page:
            w,h=page.size
            left,top,right,bottom=region
            box=(left*w//SCALE,top*h//SCALE,(right*w+SCALE-1)//SCALE,(bottom*h+SCALE-1)//SCALE)
            return box,page.crop(box).convert("RGB")

    def proof(self, region):
        with Image.open(BytesIO(self.data)) as page:
            values={"format":"claim-visual-page/v1","width":page.width,"height":page.height,"pages":self.count}
        if region is not None:
            box,pixels=self.crop(region)
            with pixels:
                values.update(pixel_box=list(box),region_rgb_sha256=hashlib.sha256(pixels.tobytes()).hexdigest())
        if self.office:
            values["office"]=self.office_reference
            quotes=[line["text"] for line in self.office["lines"] if line["region"]==region]
            if len(quotes)==1:
                values["printed_text"]=quotes[0]
        return values

    def download_region(self, region, number, source_hash):
        _,pixels=self.crop(region)
        with pixels:
            output=BytesIO()
            pixels.save(output,"PNG")
            checksum=hashlib.sha256(pixels.tobytes()).hexdigest()
        output.seek(0)
        response=send_file(output,mimetype="image/png",as_attachment=True,download_name=f"凭证第{number}页-选区.png")
        response.headers.update({"X-Region-RGB-SHA256":checksum,"X-Page-SHA256":self.sha256,
                                 "X-Original-SHA256":source_hash,"Cache-Control":"private, no-store"})
        return response


def jpeg(picture, count):
    output = BytesIO()
    picture.convert("RGB").save(output,"JPEG",quality=86)
    return VisualPage(output.getvalue(),count)


def check_number(number,count):
    if not 1<=number<=count:
        raise CaseError("原件没有这一页。",404)


def printed_lines(page,bitmap):
    if layer_type(page)!="text" or not clause_text_only(page):
        return []
    with closing(page.get_textpage()) as native:
        if native.count_chars()>16000:
            return []
        text="\n".join(native.get_text_bounded().splitlines()[:120])
        parts=text.splitlines()
        lines=[]
        for index,rects in text_geometry(native,text,bitmap,page).items():
            if len(rects)!=1:
                continue
            region=[round(c*SCALE) for c in rects[0]]
            if valid_region(region):
                lines.append({"text":parts[int(index)-1].strip(),"region":region})
        return lines


def heic_page(stream):
    header=stream.read(64)
    if header[4:8]!=b"ftyp" or not any(brand in header[8:] for brand in HEIF_BRANDS):
        raise CaseError("资料与 HEIC/HEIF 照片格式不符。")
    if header[8:12] in {b"msf1",b"hevc",b"hevx"}:
        raise CaseError("请将照片序列逐张导出后核对。")
    binary=shutil.which("sips")
    if not binary:
        raise CaseError("本机缺少 HEIC 转换组件，可下载原件核对。")
    with tempfile.TemporaryDirectory() as tmp:
        source=Path(tmp)/"original.heic"
        png=Path(tmp)/"preview.png"
        source.write_bytes(header+stream.read())
        meta=subprocess.run([binary,"-g","pixelWidth","-g","pixelHeight",str(source)],
                            check=True,capture_output=True,timeout=20).stdout
        dimensions=[int(v) for v in re.findall(rb"pixel(?:Width|Height): (\d+)",meta)]
        if len(dimensions)!=2 or min(dimensions)<=0:
            raise CaseError("无法读取 HEIC 原件的像素尺寸。")
        resize=["-Z","1500"] if max(dimensions)>1500 else []
        subprocess.run([binary,"-s","format","png",*resize,str(source),"--out",str(png)],
                       check=True,capture_output=True,timeout=45)
        with png.open("rb") as data:
            return read_page(data,".png",1)


def read_page(stream, ext, number):
    try:
        if ext==".pdf" or ext in reimbursement_office.FORMATS:
            layout=reimbursement_office.layout(stream.read(),ext) if ext!=".pdf" else None
            with PDFIUM_LOCK, pdfium.PdfDocument(layout.pdf if layout else stream) as pdf:
                check_number(number,len(pdf))
                page = pdf[number-1]
                try:
                    w,h = page.get_size()
                    if not all(math.isfinite(v) and v>0 for v in (w,h)):
                        raise CaseError("原页尺寸无效，请下载原件核对。")
                    bitmap = page.render(scale=min(2,1500/max(w,h)))
                    try:
                        visual=jpeg(bitmap.to_pil(),len(pdf))
                        if layout:
                            visual.office={**layout.page_info(number),"lines":printed_lines(page,bitmap)}
                        return visual
                    finally:
                        bitmap.close()
                finally:
                    page.close()
        if ext in {".heic",".heif"}:
            check_number(number,1)
            return heic_page(stream)
        if ext not in IMAGE_FORMATS:
            raise CaseError("请选择 PDF、照片或扫描件的原页。",400)
        with Image.open(stream) as source:
            if IMAGE_FORMATS[ext]!=source.format:
                raise CaseError("图片格式与文件后缀不一致。")
            count = getattr(source,"n_frames",1)
            check_number(number,count)
            source.seek(number-1)
            picture = ImageOps.exif_transpose(source)
            picture.thumbnail((1500,1500),Image.Resampling.LANCZOS)
            if "A" in picture.getbands() or "transparency" in picture.info:
                rgba = picture.convert("RGBA")
                picture = Image.new("RGB",rgba.size,"white")
                picture.paste(rgba,mask=rgba.getchannel("A"))
            return jpeg(picture,count)
    except (pdfium.PdfiumError,OSError,ValueError,OverflowError,Image.DecompressionBombError,
            Image.DecompressionBombWarning,subprocess.SubprocessError) as error:
        raise CaseError("无法显示此页，可下载原件核对。") from error


def pdf_page(doc,path,number):
    if doc["ext"]!=".pdf":
        raise CaseError("请选择 PDF 原件页。",400)
    with verified_stream(path,doc["sha256"]) as stream:
        return read_page(stream,".pdf",number).response(doc["sha256"])
