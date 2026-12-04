"""Paginate original XLSX cells for payment review. Cell addresses survive pagination."""

import json
import os
import subprocess
import sys
import tempfile
from math import ceil
from collections import defaultdict
from pathlib import Path

SINCE = "2026.12.05.05"
ROWS, COLUMNS = 16, 8


def fonts():
    from PIL import ImageFont
    from config import CaseError

    paths = (os.getenv("AUDIT_CJK_FONT"), "/System/Library/Fonts/Supplemental/Songti.ttc",
             "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
             "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc")
    path = next((p for p in paths if p and Path(p).is_file()), None)
    if not path:
        raise CaseError("生成工作表原件视图需要中文字体，请配置 AUDIT_CJK_FONT。")
    return tuple(ImageFont.truetype(path, size) for size in (34, 24, 18))


def display(cell):
    value = cell.get("display") or cell.get("value") or ""
    if "formula_type" in cell:
        formula = cell.get("formula") or "公式"
        value = formula + (f"（缓存 {value}）" if value else "")
    return " ".join(value.split())


def sheet_page(target, page, sheet, index, flags, columns, rows, styles, save_page):
    from PIL import Image, ImageDraw
    from openpyxl.utils.cell import get_column_letter

    title, font, small = styles
    left, top, step = 96, 156, 65
    height = top + step * max(4, len(rows)) + 40
    widths = {}
    for col in columns:
        values = (display(cells[col])[:32] for _,cells in rows if col in cells)
        widths[col] = min(410,max(80,ceil(max((font.getlength(v) for v in values), default=0))+28))
    heading = f"工作表 {index} · {sheet['name']}"
    description = "单元格原值" + (" · 待核：" + "、".join(flags) if flags else "")
    width = max(720, left+sum(widths.values())+40, ceil(title.getlength(heading))+80, ceil(small.getlength(description))+84)
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    draw.text((40, 20), heading, font=title, fill="#172a46")
    draw.text((42, 74), description, font=small, fill="#475569")
    draw.rectangle((36, 110, width-36, top), fill="#e9eef5")
    positions, x = {}, left
    for col in columns:
        positions[col] = x
        draw.text((x+10, 121), get_column_letter(col), font=small, fill="#475569")
        x += widths[col]
    text, locations, records = [heading, description], {}, []
    for pos, (row_number, cells) in enumerate(rows):
        y = top + pos*step
        draw.text((40,y+15), str(row_number), font=small, fill="#475569")
        quotes, typed = [], {}
        for col in columns:
            x, column_width = positions[col], widths[col]
            draw.rectangle((x, y, x+column_width, y+step), outline="#d6dfe9", width=1)
            if col not in cells:
                continue
            c = cells[col]
            raw = display(c)
            # Limit work for long notes before measuring. A clipped field cannot support a roster comparison.
            shown = raw[:64]
            while shown and font.getlength(shown + ("…" if shown != raw else "")) > column_width-22:
                shown = shown[:-1]
            clipped = shown != raw
            shown += "…" if clipped else ""
            draw.text((x+10,y+13), shown, font=font, fill="#192d47")
            address = get_column_letter(col) + str(row_number)
            quotes.append(address + " " + shown)
            rect = [round((x+5)/width,6), round((y+4)/height,6),
                    round((x+column_width-5)/width,6), round((y+step-4)/height,6)]
            typed[col] = {"address": address, "kind": c["kind"], "value": (c.get("value") or "")[:512],
                          "format": c.get("format"), "formula": "formula_type" in c,
                          "clipped": clipped or len(c.get("value") or "") > 512,
                          "rect": rect}
        text.append("  |  ".join(quotes))
        line = len(text)
        locations[str(line)] = [c["rect"] for c in typed.values()]
        records.append({"line": line, "number": row_number, "cells": typed})
    meta = save_page(image, "\n".join(text), page, target)
    meta["layer"] = {"type": "text", "clause_text_only": False, "lines": locations,
                     "worksheet": {"index": index, "name": sheet["name"], "limits": flags, "rows": records}}
    return meta


def render(source, target, limit, save_page):
    from config import CaseError, MAX_PAGES
    from workbook_original import xml_sheet

    pages, styles = [], fonts()
    index, total = 1, 1
    while index <= total:
        if len(pages) >= limit:
            raise CaseError(f"工作表单元格分页超过本案 {MAX_PAGES} 页上限，请拆分资料。")
        rows, columns, flags = defaultdict(dict), set(), set()
        count = 0

        def record(r, c, cell):
            nonlocal count
            count += 1
            if c in rows[r]:
                raise CaseError("同一工作表出现重复单元格，请核对原件。")
            rows[r][c] = cell
            columns.add(c)
            remaining = limit-len(pages)
            if count > ROWS*COLUMNS*remaining or len(rows) > ROWS*remaining or len(columns) > COLUMNS*remaining:
                raise CaseError(f"工作表单元格分页超过本案 {MAX_PAGES} 页上限，请拆分资料。")

        with source.open("rb") as stream:
            sheets, _, _ = xml_sheet(stream, index, lambda r,c: True, record, audit_flags=flags)
        total = len(sheets)
        ordered = sorted(columns)
        if len(ordered) > COLUMNS:
            flags.add("列已分至多页")
        for start in range(0, max(len(ordered), 1), COLUMNS):
            band = ordered[start:start+COLUMNS]
            selected = sorted((r, cells) for r,cells in rows.items() if not set(band).isdisjoint(cells))
            for pos in range(0, max(len(selected), 1), ROWS):
                if len(pages) >= limit:
                    raise CaseError(f"工作表单元格分页超过本案 {MAX_PAGES} 页上限，请拆分资料。")
                pages.append(sheet_page(target,len(pages)+1,sheets[index-1],index,sorted(flags),band,
                                        selected[pos:pos+ROWS],styles,save_page))
        index += 1
    return pages


def prepare(source, limit, save_images=True):
    from config import CaseError
    from documents import prepare as prepare_document

    if source.suffix != ".xlsx":
        return prepare_document(source, limit, save_images=save_images)
    with tempfile.TemporaryDirectory(dir=source.parent) as directory:
        target = Path(directory)
        try:
            run = subprocess.run([sys.executable, __file__, str(source), str(target), str(limit)],
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=90)
        except subprocess.TimeoutExpired as error:
            raise CaseError("工作簿分页超时，请按费用拆分清单。") from error
        if run.returncode:
            raise CaseError("无法生成工作簿单元格视图，请检查文件格式、密码或完整性。")
        data = json.loads(run.stdout)
        if "error" in data:
            raise CaseError(data["error"])
        pages = data["pages"]
        if save_images:
            for page in pages:
                name = f"{page['number']}.jpg"
                (target/name).replace(source.parent/name)
        return pages


if __name__ == "__main__":
    from config import CaseError
    from documents import save_page

    try:
        result = {"pages": render(Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3]), save_page)}
    except CaseError as error:
        result = {"error": str(error)}
    print(json.dumps(result, ensure_ascii=True))
