"""Bind direct payment documents to their exact MIME parts in the original EML."""

import re
from io import BytesIO
from pathlib import Path

from config import CaseError, FORMATS, MAX_FILE_BYTES, MAX_FILES, PAYMENT_EXTRA_FORMATS
from original_files import save_original, text_field, verified_stream
from package_original import Item, checksum, mail_entries
import payment_mail


def filename(name):
    return text_field((name or "").replace("\\", "/").split("/")[-1], "邮件或附件名称", 200)


def read_upload(stream):
    raw = stream.read(MAX_FILE_BYTES + 1)
    if len(raw) > MAX_FILE_BYTES:
        raise CaseError("单封邮件上限为 16 MiB。", 413)
    return raw


def inspect_mail(name, raw, selected=None, *, body_part=None, line=1):
    """A missing selection means intake of every attachment. Ordinals include body alternatives."""
    name = filename(name)
    if Path(name).suffix.lower() != ".eml":
        raise CaseError("请选择 EML 原始邮件。", 415)
    headers, entries = mail_entries(raw)
    message = {"name":name, "sha256":checksum(raw), "size":len(raw), "headers":[list(h) for h in headers],
               "bodies":[], "attachments":[]}
    contents = {}
    passage = None
    for ordinal, entry in enumerate(entries, 1):
        part = str(ordinal)
        data = entry.bytes_from(raw)
        if entry.kind == "body":
            item = Item({"kind":"body","ext":entry.ext}, data, [], entry.charset)
            chunk = item.body(line if part == body_part else 1)
            if part == body_part:
                passage = chunk
            first = chunk if chunk["first"] == 1 else item.body(1)
            sample = next(((i, s[:320]) for i,s in enumerate(first["lines"], 1) if s.strip()), None)
            message["bodies"].append({"part":part,"name":entry.name,"sha256":checksum(data),"text_sha256":first["text_sha256"],
                                      "total":first["total"],"excerpt":list(sample) if sample else None})
            continue
        if entry.ext not in FORMATS | PAYMENT_EXTRA_FORMATS:
            raise CaseError(f"邮件第 {part} 项《{entry.name}》的格式暂不支持付款审核，请将所需业务原件分别提交。", 415)
        leaf_name = filename(entry.name)
        if not Path(leaf_name).suffix:
            leaf_name = filename(leaf_name + entry.ext)
        if not data:
            raise CaseError(f"邮件第 {part} 项《{leaf_name}》为空。", 400)
        leaf = {"part":part, "name":leaf_name, "size":len(data), "sha256":checksum(data)}
        if selected is not None and part in selected:
            doc = selected[part]
            if any(leaf[k] != doc.get(k) for k in ("name","size","sha256")) or doc.get("ext") != entry.ext:
                raise CaseError("付款附件与原始邮件中登记位置的文件不一致。", 409)
            leaf["doc"] = doc["id"]
        message["attachments"].append(leaf)
        contents[part] = data
    if not contents or len(contents) > MAX_FILES:
        raise CaseError(f"付款邮件须含 1 至 {MAX_FILES} 份 PDF、Word、XLSX 或图片附件。", 400)
    if selected is not None and not selected.keys() <= contents.keys():
        raise CaseError("付款附件所指邮件位置不存在。", 409)
    if body_part is not None and passage is None:
        raise CaseError("没有这段邮件正文。", 404)
    return message, contents, passage


def mail_path(folder, digest):
    if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        raise CaseError("邮件原件摘要无效。", 400)
    return folder / "mails" / (digest + ".eml")


def read_leaf(folder, doc):
    with verified_stream(folder/doc["id"]/("original"+doc["ext"]), doc["sha256"]) as stream:
        return stream.read()


def read_saved(folder, digest):
    with verified_stream(mail_path(folder,digest), digest) as source:
        return read_upload(source)


def groups(docs):
    grouped = {}
    for doc in docs:
        if "mail_source" not in doc:
            continue
        src = doc["mail_source"]
        if not isinstance(src, dict) or set(src) != {"sha256","size","name","part"}:
            raise CaseError("受理时登记的邮件来源不完整。", 409)
        digest, part = src["sha256"], src["part"]
        if (not isinstance(digest,str) or not re.fullmatch("[0-9a-f]{64}",digest) or type(src["size"]) is not int
                or not 0 < src["size"] <= MAX_FILE_BYTES or not isinstance(src["name"],str)
                or not isinstance(part,str) or not re.fullmatch("[1-9][0-9]{0,2}",part)):
            raise CaseError("付款附件的原始邮件摘要、大小或位置无效。",409)
        common = {k:src[k] for k in ("sha256","name","size")}
        meta, selected = grouped.setdefault(digest, (common, {}))
        if common != meta or part in selected:
            raise CaseError("同封邮件的名称或附件位置重复，请核对所选资料。", 409)
        selected[part] = doc
    return grouped


def manifest(docs, read):
    messages = []
    for digest, (meta, selected) in groups(docs).items():
        raw = read(digest)
        if len(raw) != meta["size"] or checksum(raw) != digest:
            raise CaseError("邮件原件与提交时留存的摘要不符。", 409)
        message, _, _ = inspect_mail(meta["name"], raw, selected)
        messages.append(message)
    return messages


def attach(graph, folder):
    messages = manifest(graph["documents"], lambda sha:read_saved(folder,sha))
    if messages:
        graph[payment_mail.KEY] = {"format":payment_mail.FORMAT, "messages":messages}
        nodes, edges = payment_mail.topology(messages)
        graph["nodes"].extend(nodes)
        graph["edges"].extend(edges)


def has_source(report, docs):
    graph = report.get("graph", {})
    return (payment_mail.KEY in graph or any("mail_source" in d for d in docs)
            or any("mail_source" in d for d in graph.get("documents", ()))
            or any(f["rule"] == "F15" for f in report.get("findings", ())))


def check(report, docs, read, read_leaf=None):
    graph = report["graph"]
    messages = manifest(docs, read)
    nodes, edges = payment_mail.topology(messages)
    expected = {"format":payment_mail.FORMAT, "messages":messages} if messages else None
    issued = list(payment_mail.issued(graph))
    actual = [{k:f.get(k) for k in ("rule","status","scope","evidence","mail","detail")} for f in report["findings"] if f["rule"] == "F15"]
    if ((messages or payment_mail.KEY in graph) and graph["documents"] != docs or graph.get(payment_mail.KEY) != expected
            or nodes != [n for n in graph["nodes"] if n["type"] == "payment_mail"]
            or edges != [e for e in graph["edges"] if e["type"] == "mail_attachment"] or issued != actual):
        raise CaseError("邮件来源、原件目录或人工核验事项与付款底稿不一致。", 409)
    expert = report.get("calls",{}).get("expert",{})
    if messages and (graph.get("profile") != "cn-payment-request/v1" or
            "request_format" in expert and expert.get("input",{}).get("submitted_mail") != payment_mail.expert_sources(graph)):
        raise CaseError("邮件原文与付款专家实际收到的资料不一致。",409)
    if read_leaf:
        for doc in docs:
            if "mail_source" in doc and checksum(read_leaf(doc)) != doc["sha256"]:
                raise CaseError("付款附件与邮件存证中的原件不一致。", 409)


class Intake:
    def __init__(self, folder, budget, *, extra_formats=()):
        self.folder, self.remaining = folder, budget
        self.extra_formats = extra_formats
        self.docs, self.saved = [], set()

    def envelope(self, sha, raw):
        if sha in self.saved:
            return
        if len(raw) > self.remaining:
            raise CaseError("整案原件和邮件合计超过 48 MiB。", 413)
        path = mail_path(self.folder, sha)
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(raw)
        self.saved.add(sha)
        self.remaining -= len(raw)

    def leaf(self, name, stream, source=None):
        if len(self.docs) >= MAX_FILES:
            raise CaseError(f"展开邮件后每案最多 {MAX_FILES} 份业务原件。", 400)
        doc = save_original(self.folder, f"d{len(self.docs)+1:02d}", name, stream, self.remaining,
                            extra_formats=self.extra_formats)
        if source is not None:
            doc["mail_source"] = source
        self.docs.append(doc)
        self.remaining -= doc["size"]
        return doc

    def add_mail(self, name, stream):
        raw = read_upload(stream)
        message, contents, _ = inspect_mail(name, raw)
        meta = {k:message[k] for k in ("name","sha256","size")}
        self.envelope(meta["sha256"], raw)
        for item in message["attachments"]:
            self.leaf(item["name"], BytesIO(contents[item["part"]]), {**meta,"part":item["part"]})
