"""Resolve expense review and walkthrough locations against one immutable source."""

import json
import re
from io import BytesIO

from config import CaseError
from original_files import verified_stream
from original_preview import VisualPage, read_page, valid_region
import package_original
import workbook_original


def validate(point):
    if not isinstance(point,dict) or not isinstance(point.get("document"),str) or not re.fullmatch(r"[a-f0-9]{32}/d[0-9]{2}",point["document"]):
        raise CaseError("请选择该费用行关联的原件。",400)
    location = set(point)-{"document"}
    if "page" in location:
        if location-{"part","region"}!={"page","page_sha256"} or type(point["page"]) is not int or not 1<=point["page"]<=9999999:
            raise CaseError("请选择具体的原页。",400)
        if not isinstance(point["page_sha256"],str) or not re.fullmatch(r"[a-f0-9]{64}",point["page_sha256"]):
            raise CaseError("原页凭证缺少有效的页图摘要。",400)
        if "region" in point and not valid_region(point["region"]):
            raise CaseError("请选择原页内有面积的一处凭证。",400)
    elif location not in ({"sheet","cell"},{"part"},{"part","body_line"},{"part","sheet","cell"}):
        raise CaseError("原件定位信息不完整。",400)
    if "part" in point and (not isinstance(point["part"],str) or not package_original.PART.fullmatch(point["part"])):
        raise CaseError("邮件或压缩包条目编号无效。",400)
    if "body_line" in point and (type(point["body_line"]) is not int or not 1<=point["body_line"]<=40000):
        raise CaseError("邮件正文行号无效。",400)
    if "sheet" in point:
        if type(point["sheet"]) is not int or not 1<=point["sheet"]<=1024:
            raise CaseError("工作表编号无效。",400)
        workbook_original.coordinate(point["cell"])


def archived_page(db,batch,doc,part,page,expected,original_hash):
    row=db.execute("""SELECT jpeg,pages,original_sha256,office_layout FROM reimbursement_page_proofs
        WHERE batch=? AND doc=? AND part=? AND page=? AND sha256=?""",(batch,doc,part or "",page,expected)).fetchone()
    if row:
        if row["original_sha256"]!=original_hash:
            raise CaseError("已归档页图与该原件的摘要不符。",409)
        try:
            office=json.loads(row["office_layout"]) if row["office_layout"] is not None else None
            if office is not None and (not isinstance(office,dict) or office.get("kind") not in ("word","slides")
                    or office["kind"]=="slides" and office.get("visibility") not in ("shown","hidden","unknown")
                    or office["kind"]=="word" and office.get("reviews") not in ("none","comments","changes","both","unknown")
                    or not isinstance(office.get("lines"),list)
                    or any(not isinstance(line,dict) or not isinstance(line.get("text"),str) or not valid_region(line.get("region"))
                           for line in office["lines"])):
                raise ValueError
        except (TypeError,ValueError) as exc:
            raise CaseError("已归档的 Office 排版记录无效。",409) from exc
        visual=VisualPage(row["jpeg"],row["pages"],office)
        visual.check(expected)
        return visual


def resolve(doc,path,point,*,signing=False,archived=None):
    validate(point)
    result = {**point,"name":doc["name"],"sha256":doc["sha256"]}
    item = None
    visual = None
    if "part" in point:
        item = package_original.resolve(doc,path,point["part"])
        result.update(package_format="claim-package/v1",members=item.chain)
    if "page" in point:
        stream = BytesIO(item.raw) if item else verified_stream(path,doc["sha256"])
        with stream:
            visual = archived or read_page(stream,(item.meta if item else doc)["ext"],point["page"])
        visual.check(point["page_sha256"])
        result["visual"] = visual.proof(point.get("region"))
    if "body_line" in point:
        body = item.body(point["body_line"])
        if signing and body["quote"] is None:
            raise CaseError("请选择有文字记录的邮件正文行。",400)
        result["body"] = {k:body[k] for k in ("format","html","charset","text_sha256","line","quote")}
    if "sheet" in point:
        book = (workbook_original.read_workbook(item.meta,point["sheet"],point["cell"],input=item.raw) if item else
                workbook_original.read_original(doc,path,point["sheet"],point["cell"]))
        if signing and not book["focus"]:
            raise CaseError("请选择工作表内有记录的单元格。",400)
        result.update(sheet_name=book["sheets"][point["sheet"]-1]["name"],reading=book["focus"])
    return result,visual


def snapshot(doc,path,point,*,signing=False,archived=None):
    return resolve(doc,path,point,signing=signing,archived=archived)[0]
