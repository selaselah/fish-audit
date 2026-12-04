"""Read a coordinate window from verified workbook bytes, without running Excel."""

import json
import posixpath
import re
import subprocess
import sys

from config import CaseError
from original_files import verified_stream


FORMATS = frozenset({".xlsx", ".xlsm", ".xls"})
ROWS, COLUMNS = 20, 6
CELL = re.compile(r"([A-Z]{1,3})([1-9][0-9]{0,6})")


def coordinate(value):
    match = CELL.fullmatch(value) if isinstance(value, str) else None
    if match:
        col = 0
        for char in match[1]:
            col = col * 26 + ord(char) - 64
        row = int(match[2])
        if col <= 16384 and row <= 1048576:
            return row, col
    raise CaseError("请输入有效的 Excel 单元格地址，如 B7。", 400)


def read_original(doc, path, sheet, address):
    with verified_stream(path, doc["sha256"]) as stream:
        return read_workbook(doc,sheet,address,stdin=stream)


def read_workbook(doc, sheet, address, **source):
    if doc["ext"] not in FORMATS:
        raise CaseError("请选择 Excel 工作簿。", 400)
    if type(sheet) is not int or not 1 <= sheet <= 1024:
        raise CaseError("工作表编号无效。", 400)
    coordinate(address)
    try:
        run = subprocess.run([sys.executable, __file__, doc["ext"], str(sheet), address], **source,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=12)
    except subprocess.TimeoutExpired:
        raise CaseError("工作表读取超时，可下载原件核对。") from None
    if run.returncode:
        raise CaseError("工作簿超出预览范围，可下载原件核对。")
    data = json.loads(run.stdout)
    if "error" in data:
        raise CaseError(data["error"], data["status"])
    return {**data, "sha256": doc["sha256"]}


def book_window(stream, ext, sheet_index, address):
    from openpyxl.utils.cell import get_column_letter

    row, col = coordinate(address)
    top, left = (row-1)//ROWS*ROWS+1, (col-1)//COLUMNS*COLUMNS+1
    cells = {}
    focus = None

    def visible(r, c):
        return top <= r < top+ROWS and left <= c < left+COLUMNS

    def record(r, c, cell):
        nonlocal focus
        if any(len(v) > 32767 for v in cell.values() if isinstance(v, str)):
            raise CaseError("单元格内容过长，可下载原件核对。")
        key = get_column_letter(c) + str(r)
        if key in cells:
            raise CaseError("同一工作表出现重复坐标，可下载原件核对。")
        display = cell.get("display") or cell["value"]
        if display is None:
            display = cell.get("formula") or "公式"
        cells[key] = display[:160]
        if key == address:
            focus = {"address": key, **cell}

    reader = legacy_sheet if ext == ".xls" else xml_sheet
    sheets, height, width = reader(stream, sheet_index, visible, record)
    if (row > max(height, 1) or col > max(width, 1)) and address != "A1":
        raise CaseError("此坐标超出了本表有记录的区域。", 404)
    return {"sheets": sheets, "sheet": sheet_index, "height": height, "width": width, "address": address,
            "top": top, "left": left, "rows": list(range(top, min(height+1, top+ROWS))),
            "columns": [get_column_letter(c) for c in range(left, min(width+1, left+COLUMNS))],
            "cells": cells, "focus": focus, "legacy": ext == ".xls"}


def value_details(kind, value, fmt, epoch):
    from datetime import time
    from openpyxl.styles.numbers import is_date_format, is_timedelta_format
    from openpyxl.utils.datetime import from_excel, WINDOWS_EPOCH

    cell = {"kind": kind, "value": value, "format": fmt}
    if value is None:
        return cell
    if kind == "b" and value in {"0", "1"}:
        cell["display"] = "TRUE" if value == "1" else "FALSE"
    if kind == "n" and fmt and is_date_format(fmt):
        try:
            serial = float(value)
            if not (epoch == WINDOWS_EPOCH and 60 <= serial < 61):
                derived = from_excel(serial, epoch, timedelta=is_timedelta_format(fmt))
                cell["display"] = derived.isoformat() if hasattr(derived, "isoformat") else str(derived)
                if not isinstance(derived, time):
                    cell["display"] = cell["display"].removesuffix("T00:00:00")
        except (ValueError, OverflowError):
            pass
    if kind == "n" and fmt and re.fullmatch(r"0{2,64}", fmt) and re.fullmatch(r"[0-9]{1,64}", value):
        cell["display"] = value.zfill(len(fmt))
    return cell


def xml_sheet(stream, index, visible, record, *, audit_flags=None):
    from zipfile import ZipFile
    from defusedxml import ElementTree as xml
    from openpyxl.styles.numbers import BUILTIN_FORMATS
    from openpyxl.utils.datetime import MAC_EPOCH, WINDOWS_EPOCH

    def xml_part(archive, name):
        with archive.open(name) as part:
            return xml.parse(part, forbid_dtd=True).getroot()

    def relations(archive, source):
        folder, filename = posixpath.split(source)
        rels = xml_part(archive, posixpath.join(folder, "_rels", filename+".rels"))
        result = {}
        for rel in rels.findall("{*}Relationship"):
            if rel.get("TargetMode", "Internal") != "Internal":
                continue
            target = rel.attrib["Target"]
            part = posixpath.normpath(posixpath.join(folder, target)).lstrip("/")
            if not part.startswith("../") and ":" not in part and "\\" not in part:
                if rel.attrib["Id"] in result:
                    raise ValueError
                result[rel.attrib["Id"]] = (rel.attrib["Type"].rsplit("/", 1)[-1], part)
        return result

    def rich_text(item):
        if audit_flags is not None and item.find("{*}r/{*}rPr/{*}strike") is not None:
            audit_flags.add("含删除线标记")
        return "".join(t.text or "" for t in list(item.findall("{*}t")) + list(item.findall("{*}r/{*}t")))

    with ZipFile(stream) as archive:
        parts = archive.infolist()
        if (len(parts) > 1500 or len({p.filename for p in parts}) != len(parts)
                or sum(p.file_size for p in parts) > 32*1024**2 or any(p.file_size > 12*1024**2 for p in parts)):
            raise CaseError("工作簿解包后超出预览范围，可下载原件核对。")
        if audit_flags is not None:
            content_types = xml_part(archive, "[Content_Types].xml")
            types = [p.get("ContentType", "").lower() for p in content_types]
            if any("macroenabled" in t or "vbaproject" in t for t in types):
                raise CaseError("请将含宏的清单另存为无宏 XLSX 或 PDF。")
            if any(any(k in t for k in ("comments", "drawing", "externallink", "oleobject", "pivot", "chartsheet", "revision", "querytable")) for t in types):
                audit_flags.add("含批注、图形或其他附加内容")
        workbook = next(p for typ,p in relations(archive, "").values() if typ == "officeDocument")
        root = xml_part(archive, workbook)
        paths = relations(archive, workbook)
        sheets, files = [], []
        for sh in root.findall("{*}sheets/{*}sheet"):
            rid = next(v for k,v in sh.attrib.items() if k.endswith("}id"))
            kind, path = paths[rid]
            if kind == "worksheet":
                if not 1 <= len(sh.attrib["name"]) <= 31:
                    raise ValueError
                sheets.append({"name": sh.attrib["name"], "state": sh.get("state", "visible")})
                files.append(path)
        if len(sheets) > 1024:
            raise CaseError("工作表过多，可下载原件核对。")
        if not 1 <= index <= len(sheets):
            raise CaseError("找不到该数据工作表。", 404)
        if audit_flags is not None:
            if sheets[index-1]["state"] != "visible":
                audit_flags.add("隐藏工作表")
            if len({s["name"].casefold() for s in sheets}) != len(sheets):
                audit_flags.add("工作表名称重复")
        props = root.find("{*}workbookPr")
        epoch = MAC_EPOCH if props is not None and props.get("date1904") in {"1","true"} else WINDOWS_EPOCH
        styles, numbers, struck_styles = [], dict(BUILTIN_FORMATS), set()
        for typ, path in paths.values():
            if typ == "styles":
                styles_root = xml_part(archive, path)
                for spec in styles_root.findall("{*}numFmts/{*}numFmt"):
                    numbers[int(spec.attrib["numFmtId"])] = spec.attrib["formatCode"]
                formats = styles_root.findall("{*}cellXfs/{*}xf")
                styles = [int(s.get("numFmtId", 0)) for s in formats]
                if audit_flags is not None:
                    struck_fonts = {i for i,f in enumerate(styles_root.findall("{*}fonts/{*}font"))
                                    if f.find("{*}strike") is not None and f.find("{*}strike").get("val") not in {"0","false"}}
                    struck_styles = {i for i,s in enumerate(formats) if int(s.get("fontId", 0)) in struck_fonts}
        shared_cells = {}
        height = width = last_row = 0
        with archive.open(files[index-1]) as src:
            parser = xml.iterparse(src, events=("start", "end"), forbid_dtd=True)
            _, worksheet = next(parser)
            namespace = worksheet.tag.removesuffix("worksheet")
            if namespace == worksheet.tag:
                raise ValueError
            in_data = False
            for event, node in parser:
                if audit_flags is not None and event == "start":
                    tag = node.tag.removeprefix(namespace)
                    if tag in {"row", "col"} and (node.get("hidden") in {"1", "true"} or
                            node.get("width") in {"0", "0.0"} or node.get("ht") in {"0", "0.0"}):
                        audit_flags.add("含隐藏行列")
                    if (tag == "sheetFormatPr" and node.get("zeroHeight") in {"1", "true"} or
                            tag in {"filterColumn", "mergeCell", "conditionalFormatting", "drawing", "oleObject", "extLst"}):
                        audit_flags.add("含筛选、合并或特殊显示")
                if node.tag == namespace+"sheetData":
                    in_data = event == "start"
                if event != "end" or not in_data or node.tag != namespace+"row":
                    continue
                row_number = int(node.get("r", last_row+1))
                if audit_flags is not None and row_number <= last_row:
                    raise CaseError("工作表中的行号重复或顺序异常，请核对原件。")
                last_row, last_col = row_number, 0
                for item in node.findall(namespace+"c"):
                    r, c = coordinate(item.attrib["r"]) if "r" in item.attrib else (last_row, last_col+1)
                    if r != last_row or c <= last_col or c > 16384 or not 1 <= r <= 1048576:
                        raise ValueError
                    last_col = c
                    f, inline, v = (item.find(namespace+k) for k in ("f", "is", "v"))
                    if f is None and inline is None and (v is None or v.text is None):
                        continue
                    height, width = max(height,r), max(width,c)
                    if not visible(r,c):
                        continue
                    kind = item.get("t", "n")
                    raw = v.text if v is not None else None
                    if inline is not None:
                        raw = rich_text(inline)
                    shared_index = None
                    if kind == "s" and raw is not None:
                        if not re.fullmatch(r"[0-9]{1,9}", raw):
                            raise ValueError
                        shared_index, raw = int(raw), None
                    style = int(item.get("s", 0))
                    if style < 0 or style and style >= len(styles):
                        raise ValueError
                    if audit_flags is not None and style in struck_styles:
                        audit_flags.add("含删除线标记")
                    fmt = numbers.get(styles[style]) if styles else None
                    cell = value_details(kind, raw, fmt, epoch)
                    if f is not None:
                        cell["formula"] = "="+f.text if f.text else None
                        cell["formula_type"] = f.get("t", "normal")
                        cell["formula_group"] = f.get("si")
                        cell["formula_range"] = f.get("ref")
                        if audit_flags is not None and (f.get("t", "normal") != "normal" or f.get("ref")):
                            audit_flags.add("含数组或共享公式")
                    if shared_index is None:
                        record(r,c,cell)
                    else:
                        shared_cells.setdefault(shared_index,[]).append((r,c,cell))
                node.clear()
        if shared_cells:
            path = next(p for t,p in paths.values() if t == "sharedStrings")
            with archive.open(path) as part:
                parser = xml.iterparse(part, events=("start","end"), forbid_dtd=True)
                _, strings = next(parser)
                string_tag = strings.tag.removesuffix("sst")+"si"
                i = 0
                for event, node in parser:
                    if event != "end" or node.tag != string_tag:
                        continue
                    for r,c,cell in shared_cells.pop(i,[]):
                        cell["value"] = rich_text(node)
                        record(r,c,cell)
                    strings.remove(node)
                    i += 1
                    if not shared_cells:
                        break
                if shared_cells:
                    raise ValueError
        return sheets, height, width


def legacy_sheet(stream, index, visible, record):
    import io
    import xlrd
    from openpyxl.utils.datetime import WINDOWS_EPOCH, MAC_EPOCH

    with xlrd.open_workbook(file_contents=stream.read(), on_demand=True, ragged_rows=True,
                            formatting_info=True, logfile=io.StringIO()) as book:
        if not 1 <= index <= book.nsheets:
            raise CaseError("找不到该数据工作表。", 404)
        visibility = ("visible", "hidden", "veryHidden")
        sheets = [{"name": name, "state": visibility[state]} for name,state in
                  zip(book.sheet_names(), book._sheet_visibility, strict=True)]
        page = book.sheet_by_index(index-1)
        epoch = MAC_EPOCH if book.datemode else WINDOWS_EPOCH
        height = width = 0
        kinds = {xlrd.XL_CELL_NUMBER:"n", xlrd.XL_CELL_DATE:"n", xlrd.XL_CELL_BOOLEAN:"b",
                 xlrd.XL_CELL_ERROR:"e", xlrd.XL_CELL_TEXT:"s"}
        for i in range(page.nrows):
            for j, ctype in enumerate(page.row_types(i)):
                if ctype not in kinds:
                    continue
                height, width = i+1, max(width, j+1)
                if not visible(i+1, j+1):
                    continue
                val = page.cell_value(i,j)
                number = book.xf_list[page.cell_xf_index(i,j)].format_key
                fmt = book.format_map.get(number)
                if ctype == xlrd.XL_CELL_ERROR:
                    val = xlrd.error_text_from_code.get(val, str(val))
                elif isinstance(val,float) and val.is_integer():
                    val = int(val)
                record(i+1, j+1, value_details(kinds[ctype], str(val), fmt.format_str if fmt else None, epoch))
        return sheets, height, width


if __name__ == "__main__":
    import resource
    from io import BytesIO

    resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    try:
        with BytesIO(sys.stdin.buffer.read()) as original:
            result = book_window(original, sys.argv[1], int(sys.argv[2]), sys.argv[3])
    except CaseError as exc:
        result = {"error": str(exc), "status": exc.status}
    except Exception:
        result = {"error": "无法读取这份工作簿，请检查格式、密码或文件完整性。原件可供下载。", "status": 422}
    print(json.dumps(result, ensure_ascii=True))
