"""Resolve a finance citation to an exact body line and optional submitted MIME attachment."""

import re

from config import CaseError
from field_sources import check_file
import payment_mail_files as files
from package_original import BODY_ROWS


REF = re.compile(r"mail-line/([a-f0-9]{64})/b([1-9][0-9]{0,2})/l([1-9][0-9]{0,4})(?:/a([1-9][0-9]{0,2}))?")
KIND = "mail_line"


class Reader:
    def __init__(self, graph, read_mail):
        self.graph = graph
        self.read_mail = read_mail
        self.chunks = {}

    def resolve(self, finding, ref):
        address = REF.fullmatch(ref)
        if not address or finding.get("rule") != "F15" or finding.get("mail") != address[1]:
            raise CaseError("所选邮件原行未归属这项付款检查。", 404)
        digest, part, line, attachment = address.groups()
        number = int(line)
        message = next((m for m in self.graph.get("payment_mail",{}).get("messages",[]) if m["sha256"] == digest),None)
        body = next((b for b in (message or {}).get("bodies",[]) if b["part"] == part),None)
        if not body or number > body["total"] or "mail/"+digest not in finding["evidence"]:
            raise CaseError("此版检查没有引用该邮件或正文位置。",404)
        member = None
        if attachment:
            member = next((a for a in message["attachments"] if a["part"]==attachment and a.get("doc") in finding["scope"]),None)
            if not member or not member.get("doc"):
                raise CaseError("这份附件未随本次来信进入该项检查。",404)
        start = (number-1)//BODY_ROWS*BODY_ROWS+1
        key = (digest,part,start)
        if key not in self.chunks:
            if self.read_mail is None:
                raise CaseError("缺少核对邮件原行所需的原始来信。",409)
            sources=files.groups(self.graph["documents"])
            if digest not in sources:
                raise CaseError("受理原件缺少邮件来源。",409)
            meta,selected=sources[digest]
            raw=self.read_mail(digest)
            current,_,passage=files.inspect_mail(meta["name"],raw,selected,body_part=part,line=start)
            if current!=message or current["size"]!=meta["size"] or passage["text_sha256"]!=body["text_sha256"]:
                raise CaseError("邮件正文或随附原件与出具的底稿不一致。",409)
            self.chunks[key]=passage["lines"]
        quote=self.chunks[key][number-start]
        if not quote.strip():
            raise CaseError("请选择含有原文的邮件行。",400)
        return {"format":"payment-mail-citation/v1","kind":KIND,"ref":ref,"name":message["name"],"body":body["name"],
                "part":part,"line":number,"quote":quote,"source_sha256":digest,"body_sha256":body["sha256"],
                "text_sha256":body["text_sha256"],**({"attachment":dict(member)} if member else {})}


def check_attachments(folder, graph, sources):
    selected={a["doc"]:a["sha256"] for s in sources if s.get("kind")==KIND and (a:=s.get("attachment"))}
    for doc in graph["documents"]:
        if doc["id"] in selected:
            check_file(folder/doc["id"]/("original"+doc["ext"]),selected[doc["id"]])


def location(source):
    where=f'{source["name"]} · {source["body"]}（第 {source["part"]} 项）第 {source["line"]} 行'
    if member:=source.get("attachment"):
        where+=f' · 第 {member["part"]} 项 {member["name"]}'
    return where
