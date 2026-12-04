"""Issued payment-mail relationships and deterministic review of correspondence."""

KEY = "payment_mail"
FORMAT = "payment-mail/1"
RULE = ("随附邮件的付款说明", "将来信和其中提交的各份原件逐一对应。涉及付款、变更或验收的来信说明须由财务核对发件身份、授权和相应凭证。")


def topology(messages):
    nodes, edges = [], []
    for message in messages:
        ref = "mail/" + message["sha256"]
        nodes.append({"id":ref, "type":"payment_mail", "label":message["name"], "sha256":message["sha256"]})
        for item in message["attachments"]:
            if item.get("doc"):
                edges.append({"from":ref, "to":item["doc"], "type":"mail_attachment", "part":item["part"], "evidence":[ref,item["doc"]]})
    return nodes, edges


def expert_sources(graph):
    return [{"name":m["name"], "sha256":m["sha256"], "body_count":len(m["bodies"]), "body_samples":m["bodies"][:2],
             "attachments":[a for a in m["attachments"] if "doc" in a]} for m in graph[KEY]["messages"]]


def issued(graph):
    for mail in graph.get(KEY, {}).get("messages", []):
        ref = "mail/" + mail["sha256"]
        docs = [a["doc"] for a in mail["attachments"] if a.get("doc")]
        yield {"rule":"F15", "status":"risk", "scope":docs, "evidence":[ref,*docs], "mail":mail["sha256"],
               "detail":f"《{mail['name']}》随本次付款提交了 {len(docs)} 份附件。请核对邮件来源、授权及正文与合同和验收凭证的对应关系。"}
