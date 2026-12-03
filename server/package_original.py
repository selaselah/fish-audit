"""Read individual members of a verified EML or ZIP by ordinal, entirely in memory."""

import base64
import binascii
import codecs
import hashlib
import quopri
import re
import stat
import zipfile
import zlib
from contextlib import contextmanager
from dataclasses import dataclass
from email import policy
from email.errors import MessageError
from email.parser import BytesHeaderParser
from html.parser import HTMLParser
from io import BytesIO
from pathlib import PurePosixPath

from config import CaseError, MAX_FILE_BYTES
from original_files import verified_stream
from original_preview import PHOTO_FORMATS
import workbook_original
import reimbursement_office


FORMATS = frozenset({".eml", ".zip"})
DEPTH, ENTRY_LIMIT, BODY_ROWS = 3, 400, 40
PART = re.compile(r"[1-9][0-9]{0,2}(?:\.[1-9][0-9]{0,2}){0,2}")
MIME_EXT = {"message/rfc822":".eml", "application/pdf":".pdf", "application/zip":".zip",
            "application/msword":".doc", "application/vnd.ms-powerpoint":".ppt",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document":".docx",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation":".pptx",
            "image/png":".png", "image/jpeg":".jpg", "image/webp":".webp", "image/tiff":".tiff",
            "image/heic":".heic", "image/heif":".heif", "application/vnd.ms-excel":".xls",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":".xlsx",
            "application/vnd.ms-excel.sheet.macroenabled.12":".xlsm"}


def checksum(raw):
    return hashlib.sha256(raw).hexdigest()


def safe_name(name):
    return re.sub(r"[\x00-\x1f\x7f]", "�", str(name))


def file_kind(ext):
    if ext in FORMATS:
        return "mail" if ext==".eml" else "zip"
    if ext in workbook_original.FORMATS:
        return "workbook"
    if ext in reimbursement_office.FORMATS:
        return "word" if ext in reimbursement_office.WORD else "slides"
    if ext==".pdf" or ext in PHOTO_FORMATS:
        return "pdf" if ext==".pdf" else "image"
    return "file"


class ZipStream(BytesIO):
    """Cap the central-directory read before ZipFile builds its entry list."""

    checking_directory = True

    def read(self, size=-1):
        length = len(self.getbuffer())-self.tell() if size<0 else size
        if self.checking_directory and length>2*1024**2:
            raise CaseError("ZIP 目录超过 2 MiB，可下载整包核对。")
        return super().read(size)


@contextmanager
def open_zip(raw):
    with ZipStream(raw) as stream, zipfile.ZipFile(stream) as archive:
        if len(archive.infolist())>ENTRY_LIMIT:
            raise CaseError(f"压缩包超过 {ENTRY_LIMIT} 个条目，可下载整包核对。")
        stream.checking_directory = False
        yield archive


@dataclass
class Entry:
    name: str
    ext: str
    kind: str
    blocked: str = ""
    info: zipfile.ZipInfo | None = None
    payload: bytes = b""
    encoding: str = ""
    charset: str | None = None
    named: bool = True

    def bytes_from(self, parent):
        if self.blocked:
            raise CaseError(self.blocked)
        if self.info is not None:
            try:
                with open_zip(parent) as archive, archive.open(self.info) as src:
                    data = src.read(MAX_FILE_BYTES+1)
                if len(data) != self.info.file_size:
                    raise CaseError("压缩条目的实际大小与目录不符。")
            except (zipfile.BadZipFile, RuntimeError, OSError, EOFError, ValueError, zlib.error) as exc:
                raise CaseError("压缩条目校验失败，可下载整包核对。") from exc
        elif self.encoding == "base64":
            try:
                data = base64.b64decode(self.payload.translate(None,b" \t\r\n"), validate=True)
            except (ValueError,binascii.Error) as exc:
                raise CaseError("邮件附件的 Base64 内容不完整。") from exc
        elif self.encoding == "quoted-printable":
            if re.search(br"=(?![0-9a-fA-F]{2}|\r\n|\r|\n)",self.payload):
                raise CaseError("邮件附件的 quoted-printable 编码不完整。")
            data = quopri.decodestring(self.payload)
        else:
            data = self.payload
        if len(data)>MAX_FILE_BYTES:
            raise CaseError("单个附件的读取上限为 16 MiB。")
        return data


def zip_entries(raw):
    try:
        with open_zip(raw) as archive:
            infos = archive.infolist()
            entries = []
            for info in infos:
                name = safe_name(info.filename)
                blocked = ""
                if info.is_dir():
                    blocked = "目录"
                elif stat.S_ISLNK(info.external_attr >> 16):
                    blocked = "符号链接"
                elif info.flag_bits & 1:
                    blocked = "已加密"
                elif info.file_size > MAX_FILE_BYTES:
                    blocked = "单项超过 16 MiB"
                elif info.compress_type not in {zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED}:
                    blocked = "压缩方式需使用原件打开"
                ext = PurePosixPath(name).suffix.lower()
                entries.append(Entry(name,ext,file_kind(ext),blocked,info))
            return [], entries
    except (zipfile.BadZipFile,UnicodeError,OSError,ValueError) as exc:
        raise CaseError("无法读取 ZIP 原始目录，可下载整包核对。") from exc


def headers_body(wire):
    if wire.startswith((b"\r\n",b"\n",b"\r")):
        cut = 2 if wire.startswith(b"\r\n") else 1
        return BytesHeaderParser(policy=policy.default).parsebytes(b""), wire[cut:]
    sep = re.search(br"\r\n\r\n|\n\r?\n|\r\r", wire[:65536])
    if sep is None:
        if len(wire)>65535:
            raise CaseError("邮件信头超出读取范围。")
        header, body = wire, b""
    else:
        header, body = wire[:sep.start()], wire[sep.end():]
    parsed = BytesHeaderParser(policy=policy.default).parsebytes(header)
    if parsed.defects:
        raise CaseError("邮件信头格式不完整，请下载原始邮件核对。")
    return parsed, body


def mime_children(body, boundary):
    if not boundary or len(boundary)>70 or not boundary.isascii() or any(ord(c)<32 for c in boundary):
        raise CaseError("邮件的分段标记无效。")
    # The line break preceding a MIME delimiter belongs to the delimiter, not the enclosed bytes.
    pattern = re.compile(br"(?:\A|(?<=[\r\n]))--"+re.escape(boundary.encode("ascii"))+br"(--)?[ \t]*(?:\r\n|\n|\r|\Z)")
    start = None
    for marker in pattern.finditer(body):
        if start is not None:
            part = body[start:marker.start()]
            if part.endswith(b"\r\n"):
                part = part[:-2]
            elif part.endswith((b"\r",b"\n")):
                part = part[:-1]
            yield part
        if marker[1]:
            return
        start = marker.end()
    raise CaseError("邮件缺少完整的分段结束标记。")


def mail_entries(raw):
    entries, scanned, nodes = [], 0, 0

    def collect(msg, body, depth=0, attachment=False):
        nonlocal scanned,nodes
        scanned += len(body)
        nodes += 1
        if depth>12 or scanned>64*1024**2 or len(entries)>=ENTRY_LIMIT or nodes>2*ENTRY_LIMIT+1:
            raise CaseError("邮件的分段数量或嵌套超出预览范围。")
        kind = msg.get_content_type().lower()
        filename = msg.get_filename()
        attachment = attachment or bool(filename) or msg.get_content_disposition()=="attachment"
        if kind.startswith("multipart/"):
            for piece in mime_children(body,msg.get_boundary()):
                sub, payload = headers_body(piece)
                if kind=="multipart/digest":
                    sub.set_default_type("message/rfc822")
                collect(sub,payload,depth+1,attachment)
            return
        is_body = not attachment and kind in {"text/plain","text/html"}
        ext = MIME_EXT.get(kind,"")
        if is_body:
            ext = ".html" if kind=="text/html" else ".txt"
        body_name = "HTML 正文" if kind=="text/html" else "纯文本正文"
        name = safe_name(filename or (body_name if is_body else f"未命名附件 {len(entries)+1}"))
        ext = PurePosixPath(name).suffix.lower() or ext
        transfer = str(msg.get("Content-Transfer-Encoding","7bit")).strip().lower()
        blocked = "" if transfer in {"7bit","8bit","binary","base64","quoted-printable"} else "未支持的邮件传输编码"
        entries.append(Entry(name,ext,"body" if is_body else file_kind(ext),blocked,
                             payload=body,encoding=transfer,charset=msg.get_content_charset(),named=bool(filename)))
    try:
        msg, body = headers_body(raw)
        if not msg.keys():
            raise CaseError("无法辨认邮件信头，请下载原始邮件核对。")
        headers = []
        for key,raw_header in msg.raw_items():
            if key.lower() not in {"from","to","cc","date","subject"}:
                continue
            value = (re.sub(r"[\r\n]+(?=[ \t])","",raw_header) if key.lower()=="date" else
                     str(policy.default.header_fetch_parse(key,raw_header)))
            headers.append((key,safe_name(value)))
        collect(msg,body)
        return headers, entries
    except (MessageError,ValueError,LookupError,TypeError,OverflowError,RecursionError) as exc:
        raise CaseError("无法读取这封邮件的信头或正文结构。") from exc


class HtmlText(HTMLParser):
    blocks = {"br","p","div","li","tr","section","blockquote","h1","h2","h3","pre","hr"}
    ignored = {"head","script","style","template","noscript","svg"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.pieces, self.skipped = [], []

    def handle_starttag(self,tag,attrs):
        if tag in self.ignored:
            self.skipped.append(tag)
        elif not self.skipped and tag in self.blocks:
            self.pieces.append("\n")

    def handle_startendtag(self,tag,attrs):
        self.handle_starttag(tag,attrs)
        self.handle_endtag(tag)

    def handle_endtag(self,tag):
        if self.skipped:
            if self.skipped[-1]==tag:
                self.skipped.pop()
        elif tag in self.blocks:
            self.pieces.append("\n")
        elif tag in {"td","th"}:
            self.pieces.append("\t")

    def handle_data(self,text):
        if not self.skipped:
            self.pieces.append(text)


@dataclass
class Item:
    meta: dict
    raw: bytes
    chain: list
    charset: str | None = None

    def entries(self):
        if self.meta["kind"]=="mail":
            return mail_entries(self.raw)
        if self.meta["kind"]=="zip":
            return zip_entries(self.raw)
        raise CaseError("该附件没有下级目录。",400)

    def body(self, number):
        if self.meta["kind"]!="body":
            raise CaseError("请选择邮件正文。",400)
        if len(self.raw)>2*1024**2:
            raise CaseError("正文超过 2 MiB，可下载正文原文核对。")
        try:
            codec = codecs.lookup(self.charset or "utf-8").name
            if not re.fullmatch(r"ascii|utf-(?:8(?:-sig)?|16(?:-[bl]e)?|32(?:-[bl]e)?)|gb2312|gbk|gb18030|big5(?:hkscs)?|"
                                r"iso8859-\d+|cp(?:125\d|950|932|949)|shift_jis|iso2022_jp|euc_(?:jp|kr)|koi8_[ru]",codec):
                raise ValueError
            text = self.raw.decode(codec, errors="strict")
        except (UnicodeError,LookupError,ValueError) as exc:
            raise CaseError("无法按邮件所载字符集解码，请下载正文原文核对。") from exc
        text = text.replace("\r\n","\n").replace("\r","\n")
        html = self.meta["ext"]==".html"
        if html:
            reader = HtmlText()
            try:
                reader.feed(text)
                reader.close()
            except (ValueError,AssertionError) as exc:
                raise CaseError("HTML 正文结构无效，可下载原文核对。") from exc
            lines = [s.strip() for s in "".join(reader.pieces).split("\n") if s.strip()]
        else:
            lines = text.split("\n")
            if lines and lines[-1]=="":
                lines.pop()
        if len(lines)>40000 or any(len(s)>16384 for s in lines):
            raise CaseError("正文的行数或单行长度超出预览范围，可下载原文核对。")
        if type(number) is not int or not 1<=number<=max(len(lines),1):
            raise CaseError("正文没有这一行。",404)
        start = (number-1)//BODY_ROWS*BODY_ROWS
        return {"format":"mail-text/v1","html":html,"charset":self.charset or "UTF-8",
                "text_sha256":checksum("\n".join(lines).encode("utf-8")),"total":len(lines),
                "first":start+1,"lines":lines[start:start+BODY_ROWS],"line":number,"quote":lines[number-1] if lines else None}


def resolve(doc,path,part=""):
    if doc["ext"] not in FORMATS or part and (not isinstance(part,str) or not PART.fullmatch(part)):
        raise CaseError("请选择有效的邮件或压缩包条目。",400)
    with verified_stream(path,doc["sha256"]) as stream:
        raw = stream.read()
    item = Item({"part":"","name":doc["name"],"ext":doc["ext"],"kind":file_kind(doc["ext"]),
                 "size":len(raw),"sha256":doc["sha256"]},raw,[])
    for token in part.split(".") if part else ():
        _, entries = item.entries()
        n = int(token)
        if n>len(entries):
            raise CaseError("原件没有这个条目。",404)
        entry = entries[n-1]
        raw = entry.bytes_from(item.raw)
        address = ((item.meta["part"]+".") if item.chain else "")+token
        meta = {"part":address,"name":entry.name,"named":entry.named,"ext":entry.ext,"kind":entry.kind,"size":len(raw),"sha256":checksum(raw)}
        item = Item(meta,raw,[*item.chain,meta],entry.charset)
    return item


def describe(item, root_sha, line=1):
    result = {"sha256":root_sha,"item":item.meta,"chain":item.chain}
    if item.meta["kind"] in {"zip","mail"}:
        headers, entries = item.entries()
        prefix = item.meta["part"]+"." if item.chain else ""
        result.update(headers=headers,entries=[{"part":prefix+str(i),"name":entry.name,"kind":entry.kind,
                     "size":entry.info.file_size if entry.info else None,"ext":entry.ext,
                     "blocked":entry.blocked or ("已达展开层数，可下载" if len(item.chain)>=DEPTH else "")}
                     for i,entry in enumerate(entries,1)])
    elif item.meta["kind"]=="body":
        result["body"] = item.body(line)
    return result
