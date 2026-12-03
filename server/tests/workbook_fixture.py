"""Synthetic two-sheet reimbursement record shared by HTTP and browser tests."""

import base64
from datetime import date
from io import BytesIO
from zipfile import ZipFile, ZIP_DEFLATED

from openpyxl import Workbook


def sample_workbook(*, macro_enabled=False):
    book = Workbook()
    book.properties.creator = "Fish Audit fixture"
    sheet = book.active
    sheet.title = "费用汇总"
    sheet.append(["费用项目", "金额", "发生日期"])
    sheet.append(["合成设备耗材", 18.02, date(2026, 12, 2)])
    sheet["B2"].number_format = "0.00"
    source = book.create_sheet("现场明细")
    source["A1"] = "合成验收"
    source["B7"] = "000728"
    source["C7"] = "=18.02*2"
    source["D7"] = "=C7+1"
    source["AA27"] = "跨区凭据"
    source.sheet_state = "hidden"
    data, saved = BytesIO(), BytesIO()
    book.save(data)
    with ZipFile(data) as old, ZipFile(saved, "w", ZIP_DEFLATED) as new:
        for name in old.namelist():
            raw = old.read(name)
            if name == "xl/worksheets/sheet2.xml":
                raw = raw.replace(b"<f>18.02*2</f><v></v>", b"<f>18.02*2</f><v>36.0400</v>")
                raw = raw.replace(b'<c r="B7" t="inlineStr"><is><t>000728</t></is></c>', b'<c r="B7" t="s"><v>0</v></c>')
            elif name == "xl/_rels/workbook.xml.rels":
                raw = raw.replace(b"</Relationships>", b'<Relationship Id="strings" Target="sharedStrings.xml" '
                                  b'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings"/></Relationships>')
            elif name == "[Content_Types].xml":
                raw = raw.replace(b"</Types>", b'<Override PartName="/xl/sharedStrings.xml" '
                                  b'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>')
                if macro_enabled:
                    raw = raw.replace(b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
                                      b"application/vnd.ms-excel.sheet.macroEnabled.main+xml")
            new.writestr(name, raw)
        new.writestr("xl/sharedStrings.xml", b'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                     b'count="1" uniqueCount="1"><si><r><t>000</t></r><r><t>728</t></r></si></sst>')
    return saved.getvalue()


if __name__ == "__main__":
    print(base64.b64encode(sample_workbook()).decode("ascii"))
