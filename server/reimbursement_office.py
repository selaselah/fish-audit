"""Paginate employee Office originals locally and retain the source's slide visibility."""

import hashlib
import json
import os
import posixpath
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import zipfile
from collections import OrderedDict
from concurrent.futures import Future
from contextlib import closing
from dataclasses import dataclass
from io import BytesIO, StringIO
from pathlib import Path

import pypdfium2 as pdfium
from defusedxml import ElementTree as xml
from defusedxml.common import DefusedXmlException
from xlrd.compdoc import CompDoc, CompDocError

from config import CaseError
from pdf_execution import PDFIUM_LOCK


WORD = frozenset({".doc", ".docx"})
SLIDES = frozenset({".ppt", ".pptx"})
FORMATS = WORD | SLIDES
MAX_PAGES = 500
CACHE_BYTES = 48 * 1024**2
_cache = OrderedDict()
_pending = {}
_lock = threading.Lock()
_slots = threading.BoundedSemaphore(2)


@dataclass(frozen=True)
class Layout:
    pdf: bytes
    kind: str
    visibility: tuple
    reviews: str

    def page_info(self, number):
        if self.kind == "slides":
            return {"kind": self.kind, "visibility": self.visibility[number-1] if self.visibility else "unknown"}
        return {"kind": self.kind, "reviews": self.reviews}


def part_path(parent, target):
    path = posixpath.normpath(posixpath.join(posixpath.dirname(parent), target)).lstrip("/")
    if not target or path.startswith("../") or "\\" in path:
        raise CaseError("Office 文档内部路径无效。")
    return path


def relations(archive, part, *, optional=False):
    directory, name = posixpath.split(part)
    path = posixpath.join(directory, "_rels", name + ".rels")
    try:
        data = archive.read(path)
    except KeyError:
        if optional:
            return {}
        raise
    return {r.get("Id"): (r.get("Type", ""), part_path(part, r.get("Target", "")))
            for r in xml.fromstring(data) if r.get("TargetMode") != "External"}


def native_layout(data, ext):
    if ext in (".doc", ".ppt"):
        if not data.startswith(bytes.fromhex("d0cf11e0a1b11ae1")):
            raise CaseError("资料与所选的旧版 Office 格式不符。")
        try:
            file = CompDoc(data, logfile=StringIO())
            if any(e.name.casefold() in {"vba", "macros", "_vba_project_cur", "objectpool", "encryptedpackage"} for e in file.dirlist):
                raise CaseError("此原件含宏、嵌入对象或加密内容，请下载原件核对或另交 PDF。")
            _, _, length = file.locate_named_stream("WordDocument" if ext in WORD else "PowerPoint Document")
            if not length:
                raise CaseError("资料内容与 Word 或演示文稿后缀不符。")
        except (CompDocError, ValueError, IndexError, KeyError, struct.error, UnicodeError, RecursionError, AssertionError) as exc:
            raise CaseError("无法辨认旧版 Office 文件结构。") from exc
        return (), "unknown", set()
    try:
        with zipfile.ZipFile(BytesIO(data)) as archive:
            files = archive.infolist()
            if len(files) > 2000 or sum(f.file_size for f in files) > 80*1024**2:
                raise CaseError("Office 原件的展开大小或条目数超出预览范围。")
            names = {f.filename for f in files}
            if len(names) != len(files) or any(f.flag_bits & 1 for f in files):
                raise CaseError("Office 包内有重名或加密的条目。")
            for name in names:
                lower = "/" + name.lower()
                if any(key in lower for key in ("vbaproject", "/embeddings/", "/activex/")):
                    raise CaseError("原件含宏或嵌入对象，请下载原件核对或另交 PDF。")
                if name.endswith(".rels"):
                    if any(r.get("TargetMode") == "External" and not r.get("Type", "").endswith("/hyperlink")
                           for r in xml.fromstring(archive.read(name))):
                        raise CaseError("原件依赖外部文件，请提供自包含文档。")
            roots = [path for kind, path in relations(archive, "").values() if kind.endswith("/officeDocument")]
            if len(roots) != 1:
                raise CaseError("Office 包缺少唯一的主文档。")
            main = roots[0]
            xml_root = xml.fromstring(archive.read(main))
            content_types = {el.get("PartName", "").lstrip("/"): el.get("ContentType") for el in xml.fromstring(archive.read("[Content_Types].xml"))}
            mime = "wordprocessingml.document" if ext in WORD else "presentationml.presentation"
            if content_types.get(main) != f"application/vnd.openxmlformats-officedocument.{mime}.main+xml":
                raise CaseError("Office 主文档类型与上传后缀不一致。")
            if ext in WORD:
                if not xml_root.tag.endswith("}document"):
                    raise CaseError("无法辨认 Word 正文。")
                revisions = {"ins", "del", "moveFrom", "moveTo", "pPrChange", "rPrChange", "tblPrChange", "sectPrChange"}
                namespace = xml_root.tag.rsplit("}",1)[0] + "}"
                change_tags = {namespace + tag for tag in revisions}
                changed = any(node.tag in change_tags for node in xml_root.iter())
                comment_parts = [path for kind,path in relations(archive,main,optional=True).values() if kind.endswith("/comments")
                                 and (content_types.get(path) or "").endswith("comments+xml")]
                comments = any(xml.fromstring(archive.read(path)).find(namespace+"comment") is not None for path in comment_parts)
                review = "both" if comments and changed else "comments" if comments else "changes" if changed else "none"
                return (), review, chinese_text(xml_root)
            listing = xml_root.find("{*}sldIdLst")
            if listing is None or not 1 <= len(listing) <= MAX_PAGES:
                raise CaseError("演示文稿缺少有效的幻灯片清单，或超出可预览张数。")
            targets = relations(archive, main)
            flags, letters, seen = [], set(), set()
            for item in listing:
                rid = next((value for key, value in item.attrib.items() if key.endswith("}id")), None)
                kind, path = targets.get(rid, ("", ""))
                if not kind.endswith("/slide") or path in seen:
                    raise CaseError("幻灯片清单无法对应到唯一原页。")
                seen.add(path)
                slide = xml.fromstring(archive.read(path))
                value = slide.get("show", "1")
                if not slide.tag.endswith("}sld") or value not in {"1","0","true","false"}:
                    raise CaseError("无法核对幻灯片的放映状态。")
                flags.append("hidden" if value in {"0", "false"} else "shown")
                letters.update(chinese_text(slide))
            return tuple(flags), "", letters
    except (zipfile.BadZipFile, KeyError, OSError, RuntimeError, ValueError, xml.ParseError, DefusedXmlException) as exc:
        raise CaseError("Office 文件结构不完整，无法生成可核验的排版页。") from exc


def chinese_text(root):
    return {c for node in root.iter() if node.tag.endswith("}t") for c in node.text or "" if "\u3400" <= c <= "\u9fff"}


def mac_converter(command, root, font):
    user_directory = Path.home().resolve()
    binary = Path(command[0]).resolve()
    rules = ["(version 1)(allow default)(deny network-outbound (remote tcp) (remote udp))"]
    def subpath(path):
        return "(subpath "+json.dumps(str(path),ensure_ascii=False)+")"
    rules.append("(deny file-read-data file-write* "+subpath(user_directory)+")")
    if binary.is_relative_to(user_directory):
        runtime = next((p for p in binary.parents if p.suffix==".app"),binary.parent)
        if binary.parent.parts[-3:]==("dependencies","bin","override"):
            runtime=binary.parents[2]
        if runtime==user_directory:
            runtime=binary
        rules.append("(allow file-read-data "+subpath(runtime)+")")
    rules.append("(allow file-read-data "+subpath(user_directory/"Library"/"Fonts")+" "+subpath(font.resolve())+")")
    rules.append("(allow file-read-data file-write* "+subpath(root)+")")
    return ["/usr/bin/sandbox-exec","-p","".join(rules),*command]


def render_pdf(data, ext):
    visibility, reviews, cjk = native_layout(data, ext)
    kind = "word" if ext in WORD else "slides"
    binary = os.getenv("SOFFICE_BIN") or shutil.which("soffice")
    if not binary:
        raise CaseError("本机缺少 LibreOffice，可下载原件核对。")
    with tempfile.TemporaryDirectory(prefix="claim-office-") as work:
        root = Path(work).resolve()
        source = root/("original" + ext)
        source.write_bytes(data)
        profile = root/"profile"
        settings = profile/"user"
        settings.mkdir(parents=True)
        font = Path(os.getenv("AUDIT_CJK_FONT", "/System/Library/Fonts/Supplemental/Songti.ttc"))
        if font.is_file():
            fonts = settings/"fonts"
            fonts.mkdir()
            (fonts/font.name).symlink_to(font.resolve())
        (settings/"registrymodifications.xcu").write_text(
            '<oor:items xmlns:oor="http://openoffice.org/2001/registry">'
            '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
            '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>',
            encoding="utf-8")
        options = {"ExportNotes": False, "ExportNotesInMargin": False}
        if kind == "slides":
            options.update(ExportHiddenSlides=True, ExportNotesPages=False, ExportOnlyNotesPages=False)
        pdf_filter = "writer_pdf_Export" if kind == "word" else "impress_pdf_Export"
        properties = {k: {"type":"boolean","value":str(v).lower()} for k,v in options.items()}
        command = [binary, "-env:UserInstallation="+profile.as_uri(), "--headless", "--nologo", "--norestore",
                   "--convert-to", "pdf:"+pdf_filter+":"+json.dumps(properties), "--outdir", str(root), str(source)]
        if sys.platform == "darwin":
            command = mac_converter(command,root,font)
        env = {k:os.environ[k] for k in ("PATH","HOME","LANG","LC_ALL","TMPDIR","SYSTEMROOT") if k in os.environ}
        try:
            subprocess.run(command, cwd=root, env=env, timeout=75, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError) as exc:
            raise CaseError("本地 Office 排版未完成，可重试或下载原件。") from exc
        output = root/"original.pdf"
        if not output.is_file() or not 0 < output.stat().st_size <= 64*1024**2:
            raise CaseError("未能生成可核对的 Office 排版页，可下载原件。")
        pdf = output.read_bytes()
    with PDFIUM_LOCK, pdfium.PdfDocument(pdf) as result:
        if not 1 <= len(result) <= MAX_PAGES or visibility and len(result) != len(visibility):
            raise CaseError("排版页数超过范围或与原始幻灯片清单不符。")
        if len(cjk) >= 8:
            found = set()
            for page in result:
                with closing(page), closing(page.get_textpage()) as text:
                    if text.count_chars()>160000:
                        raise CaseError("Office 单页文字超过预览范围，请拆分资料。")
                    found.update(cjk.intersection(text.get_text_bounded()))
                if len(found) >= len(cjk)*.6:
                    break
            if len(found) < len(cjk)*.6:
                raise CaseError("排版后缺少原件中的中文，请核对字体或另交带字体的 PDF。")
    return Layout(pdf, kind, visibility, reviews)


def layout(data, ext):
    """Share only successful layouts of identical verified bytes, with bounded memory and converters."""
    key = (ext, hashlib.sha256(data).digest())
    with _lock:
        if key in _cache:
            _cache.move_to_end(key)
            return _cache[key]
        future = _pending.get(key)
        leader = future is None
        if leader:
            future = _pending[key] = Future()
    if not leader:
        return future.result()
    try:
        if not _slots.acquire(timeout=8):
            raise CaseError("本地 Office 排版繁忙，请稍后重试。",503)
        try:
            result = render_pdf(data, ext)
        finally:
            _slots.release()
        with _lock:
            _cache[key] = result
            while len(_cache) > 8 or sum(len(item.pdf) for item in _cache.values()) > CACHE_BYTES:
                _cache.popitem(last=False)
        future.set_result(result)
        return result
    except BaseException as exc:
        future.set_exception(exc)
        raise
    finally:
        with _lock:
            _pending.pop(key, None)
