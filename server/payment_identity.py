"""Resolve the parties and contract number for a particular payment from cited original lines."""

from collections import defaultdict
import re
import unicodedata

from quality_references import incomplete_number

FORMAT = "payment-recipient-contract/2"
SINCE = "2026.11.29.19"
LABELS = {
    "buyer": ("采购方", "购方", "购买方", "甲方", "买方", "需方", "采购单位", "验收单位"),
    "seller": ("供应方", "销方", "销售方", "乙方", "卖方", "供方", "供应商", "供货单位"),
    "contract_id": ("合同编号", "合同号"),
}
BANK_LABELS = {
    "payer": ("付款户名", "付款人名称", "付款人户名"),
    "payee": ("收款户名", "收款人名称", "收款人户名"),
}
WIDTH = {**{i: i - 0xFEE0 for i in range(0xFF01, 0xFF5F)}, 0x3000: 0x20}
PREFIX = {field: re.compile(r"^(?:" + "|".join(labels) + r")(?:[ \t]*:[ \t]*|[ \t]+)")
          for field, labels in (LABELS | BANK_LABELS).items()}


def literal(value):
    return value.translate(WIDTH).strip()


def printed_value(field, fact):
    value = literal(fact["value"])
    if (not value or value in {"无","未知","待定","未填写","未编号","不详"} or
            (field == "contract_id" and incomplete_number(value)) or re.search(r"[*•●■□…]",value)):
        return ""
    source = fact.get("source_line")
    if fact["status"] == "anchored":
        if not source or not source.get("rects"):
            return ""
    elif fact["status"] == "confirmed":
        decision = fact.get("attestation") or {}
        receipt = decision.get("source_check") or {}
        if (decision.get("decision") != "confirm" or decision.get("fact") != fact["id"] or
                receipt.get("format") != "field-source-v1" or receipt.get("operation") not in ("confirm","correct","add") or
                not fact.get("source_sha256") or not fact.get("page_sha256") or
                (receipt.get("doc"),receipt.get("page"),receipt.get("original_sha256"),receipt.get("page_sha256")) !=
                (fact["doc"],fact["page"],fact["source_sha256"],fact["page_sha256"])):
            return ""
    else:
        return ""
    for line in [fact["quote"]] + ([source["text"]] if source else []):
        body, count = PREFIX[field].subn("", literal(line), count=1)
        if count != 1 or body.strip() != value:
            return ""
    return value


def agreed(field, facts):
    values = {printed_value(field, fact) for fact in facts}
    return next(iter(values)) if len(values) == 1 else ""


class PaymentIdentities:
    def __init__(self, graph):
        fields = defaultdict(list)
        self.refs = defaultdict(list)
        self.values = {}
        owned = {(e["from"], e["type"], ref) for e in graph["edges"] if e["type"] in LABELS for ref in e["evidence"]}
        held = set()
        for fact in graph["facts"]:
            field = fact["field"]
            if field in LABELS:
                unit = fact.get("unit") or fact["doc"]
                fields[unit, field].append(fact)
                self.refs[unit, field].append(fact["id"])
                if (unit, field, fact["id"]) not in owned:
                    held.add((unit, field))
        for gap in graph.get("gaps", []):
            field = gap.get("field")
            if not field and gap.get("quote"):
                field = next((f for f, prefix in PREFIX.items() if prefix.match(literal(gap["quote"]))), None)
            if field in LABELS:
                for unit in (gap["doc"], f"unit/{gap['doc']}/p{gap['page']}"):
                    held.add((unit, field))
                    self.refs[unit, field].append(gap["id"])
        for key, facts in fields.items():
            if key not in held:
                self.values[key] = agreed(key[1], facts)

    def resolve(self, units, payer, payee, reference):
        expected = {"buyer": literal(payer), "seller": literal(payee)}
        if reference:
            expected["contract_id"] = literal(reference)
        matched, uncertain, disputed, similar = [], [], [], []
        for unit in units:
            different, missing = [], []
            for field, wanted in expected.items():
                value = self.values.get((unit, field))
                if not value:
                    missing.append(field)
                elif value != wanted:
                    different.append(field)
            if different:
                # A look-alike may explain a failed lookup. It can never supply a payment basis.
                if not missing and len(different) == 1:
                    field = different[0]
                    if unicodedata.normalize("NFKC", self.values[unit, field]) == unicodedata.normalize("NFKC", expected[field]):
                        similar.extend(self.refs[unit, field])
                continue
            if not reference and self.refs.get((unit, "contract_id")) and not self.values.get((unit, "contract_id")):
                missing.append("contract_id")
            if missing:
                uncertain.append(unit)
                disputed.extend([ref for field in missing for ref in self.refs[unit, field]] or [unit])
            else:
                matched.append(unit)
        if uncertain:
            for unit in matched:
                for field in expected:
                    disputed.extend(self.refs[unit, field])
            return [], list(dict.fromkeys(disputed))
        return matched, [] if matched else list(dict.fromkeys(similar))
