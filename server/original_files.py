"""Shared intake and checksum-verified delivery of immutable originals."""

import hashlib
import os
import tempfile
from pathlib import Path

from flask import request, send_file

from config import CaseError, FORMATS, MAX_FILE_BYTES


def text_field(value, name, limit):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or any(
            ord(char) < 32 and char not in "\n\t" for char in value):
        raise CaseError(f"请填写有效的{name}，最多 {limit} 字。", 400)
    return value.strip()


def verified_stream(path, expected):
    stream = tempfile.SpooledTemporaryFile(max_size=2*1024**2)
    try:
        hasher = hashlib.sha256()
        try:
            with path.open("rb") as source:
                while chunk := source.read(128*1024):
                    hasher.update(chunk)
                    stream.write(chunk)
        except FileNotFoundError as exc:
            raise CaseError("存证文件缺失，请核对本机资料或备份。", 409) from exc
        if hasher.hexdigest() != expected:
            raise CaseError("存证文件与记录的摘要不符，无法提供此原件或页图。", 409)
        stream.seek(0)
        return stream
    except BaseException:
        stream.close()
        raise


def verified_download(path, expected, name, mimetype, *, attachment):
    stream = verified_stream(path, expected)
    try:
        size = stream.seek(0, os.SEEK_END)
        stream.seek(0)
        response = send_file(stream, download_name=name, mimetype=mimetype, as_attachment=attachment,
                             conditional=False, etag=expected)
        response.content_length = size
        response.headers["X-Original-SHA256"] = expected
        return response.make_conditional(request, accept_ranges=True, complete_length=size)
    except BaseException:
        stream.close()
        raise


def save_original(folder, doc, name, stream, remaining, *, extra_formats=()):
    name = text_field((name or "").replace("\\", "/").split("/")[-1], "文件名", 200)
    ext = Path(name).suffix.lower()
    if ext not in FORMATS and ext not in extra_formats:
        accepted = "、".join(["PDF", "Word", "图片", *sorted(extra_formats)])
        raise CaseError(f"不支持 {ext or '无后缀'} 文件。可上传 {accepted}。", 415)
    target = folder / doc
    target.mkdir()
    hasher, size = hashlib.sha256(), 0
    with (target / ("original" + ext)).open("xb") as output:
        while chunk := stream.read(128 * 1024):
            size += len(chunk)
            if size > MAX_FILE_BYTES or size > remaining:
                raise CaseError("单份资料上限 16 MiB，整案上限 48 MiB。", 413)
            output.write(chunk)
            hasher.update(chunk)
    if not size:
        raise CaseError("资料为空，请重新选择文件。", 400)
    return {"id": doc, "name": name, "ext": ext, "sha256": hasher.hexdigest(), "size": size}
