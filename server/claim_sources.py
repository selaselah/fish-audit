"""Resolve expense review and walkthrough locations against one immutable source."""

import re

from config import CaseError
import package_original
import workbook_original


def validate(point):
    if not isinstance(point,dict) or not isinstance(point.get("document"),str) or not re.fullmatch(r"[a-f0-9]{32}/d[0-9]{2}",point["document"]):
        raise CaseError("请选择该费用行关联的原件。",400)
    location = set(point)-{"document"}
    if location not in ({"sheet","cell"},{"part"},{"part","body_line"},{"part","sheet","cell"}):
        raise CaseError("原件定位信息不完整。",400)
    if "part" in point and (not isinstance(point["part"],str) or not package_original.PART.fullmatch(point["part"])):
        raise CaseError("邮件或压缩包条目编号无效。",400)
    if "body_line" in point and (type(point["body_line"]) is not int or not 1<=point["body_line"]<=40000):
        raise CaseError("邮件正文行号无效。",400)
    if "sheet" in point:
        if type(point["sheet"]) is not int or not 1<=point["sheet"]<=1024:
            raise CaseError("工作表编号无效。",400)
        workbook_original.coordinate(point["cell"])


def snapshot(doc,path,point,*,signing=False):
    validate(point)
    result = {**point,"name":doc["name"],"sha256":doc["sha256"]}
    item = None
    if "part" in point:
        item = package_original.resolve(doc,path,point["part"])
        result.update(package_format="claim-package/v1",members=item.chain)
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
    return result
