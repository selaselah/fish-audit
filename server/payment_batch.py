"""Expense lines declared by the employee, and the individual transfers that fund each one."""

from decimal import Decimal

from conclusions import conclusion

RULE = ("费用行收款分配合计", "按分加总费用行下的各项收款分配，与提单人填写的本行金额核对。")
NODE_TYPES = {"payment_expense_line", "payment_allocation"}
EDGE_TYPES = {"declares_expense", "splits_expense", "pays_recipient"}
SINCE = "2026.12.04.11"
INVOICE_RETURN_SINCE = "2026.12.05.11"


def line_id(number):
    return f"payment/expense-line/{number}"

def payment_type(recipients):
    """Classify by the distinct names on the instruction, even if one payee has several accounts."""
    return "batch" if len({row["name"] for row in recipients}) > 1 else "general"

def allocation_returns(request, version):
    return bool(request) and ("expense_lines" in request or
                              version >= SINCE and payment_type(request["recipients"]) == "batch")


def approval_holds(request, findings, version):
    if not allocation_returns(request, version):
        return []
    batch = payment_type(request["recipients"]) == "batch"
    return [f["id"] for f in findings if f["status"]=="issue" and (f["rule"]=="F16" or batch)
            and any(ref.startswith(("payment/recipient/","payment/expense/","payment/expense-line/")) for ref in f["evidence"])]


def distribute(lines):
    """Keep the original expense order and every split. Share a payment destination only on an exact match."""
    recipients, addresses, index = [], [], {}
    for line in lines:
        members = []
        for part in line["allocations"]:
            identity = tuple(part[key] for key in ("name", "account", "reference"))
            if identity not in index:
                index[identity] = len(recipients)
                recipients.append({"name": part["name"], "account": part["account"], "reference": part["reference"],
                                   "amount": Decimal("0.00"), "expenses": []})
            i = index[identity]
            recipient = recipients[i]
            fee = {key: value for key, value in line.items() if key not in ("allocations", "amount")}
            fee["amount"] = part["amount"]
            if part.get("invoice_id"):
                fee["invoice_id"] = part["invoice_id"]
            recipient["expenses"].append(fee)
            recipient["amount"] += Decimal(part["amount"])
            members.append((i+1, len(recipient["expenses"])))
        addresses.append(members)
    for recipient in recipients:
        recipient["amount"] = format(recipient["amount"], ".2f")
    return recipients, addresses


def parent_lines(request):
    if "expense_lines" not in request:
        return {}
    _, groups = distribute(request["expense_lines"])
    return {address: n for n, members in enumerate(groups, 1) for address in members}


def allocation_addresses(request):
    """Map the submitted fee and split numbers to the corresponding workpaper expense."""
    if "expense_lines" in request:
        _, groups = distribute(request["expense_lines"])
    else:
        groups = [[(i, j)] for i, row in enumerate(request["recipients"], 1)
                  for j, _ in enumerate(row.get("expenses", ()), 1)]
    return {(line, part): f"payment/expense/{i}/{j}" for line, members in enumerate(groups, 1)
            for part, (i, j) in enumerate(members, 1)}


def fee_label(parents, row, item, description, payee):
    if parents:
        return f"费用 {parents[row,item]}「{description}」 · 付给{payee}"
    return f"收款行 {row} · 费用 {item}「{description}」"


def entries(request):
    nodes, edges = [], []
    _, groups = distribute(request["expense_lines"])
    for n, (line, members) in enumerate(zip(request["expense_lines"], groups), 1):
        key = line_id(n)
        nodes.append({"id": key, "type": "payment_expense_line", "label": line["description"], "line": n, "amount": line["amount"],
                      **{k:line[k] for k in ("category","service_start","service_end") if k in line}})
        edges.append({"from": "payment/request", "to": key, "type": "declares_expense", "evidence": ["payment/request", key]})
        for (row, item), part in zip(members, line["allocations"]):
            member, recipient = f"payment/expense/{row}/{item}", f"payment/recipient/{row}"
            nodes.append({"id": member, "type": "payment_allocation", "label": part["name"], "amount": part["amount"], "expense": key, "recipient": row})
            edges.extend([{"from": key, "to": member, "type": "splits_expense", "evidence": [key, member]},
                          {"from": member, "to": recipient, "type": "pays_recipient", "evidence": [member, recipient]}])
    return nodes, edges


def checks(request):
    lines = (request or {}).get("expense_lines", [])
    _, groups = distribute(lines)
    for n, (line, members) in enumerate(zip(lines, groups), 1):
        total = sum(Decimal(a["amount"]) for a in line["allocations"])
        declared = Decimal(line["amount"])
        status = "ok" if total == declared else "issue"
        detail = f'费用行 {n}「{line["description"]}」申报 {declared:,.2f} 元，{len(members)} 笔收款分配合计 {total:,.2f} 元。'
        refs = [line_id(n), *(f"payment/expense/{i}/{j}" for i, j in members)]
        yield "F16", status, detail, refs, []


def review(request, recipient_groups, findings):
    """Only the submitter can group splits. Historical items with the same name stay distinct."""
    member_index = {(int(g["row"]), i): (g, item) for g in recipient_groups for i, item in enumerate(g["lines"], 1)}
    if "expense_lines" in request:
        lines = request["expense_lines"]
        _, members = distribute(lines)
    else:
        lines = [item for _, item in member_index.values()]
        members = [[address] for address in member_index]
    totals = {f["evidence"][0]: f["id"] for f in findings.values() if f["rule"] == "F16"}
    reviewed = []
    for n, (line, group) in enumerate(zip(lines, members), 1):
        key = line_id(n)
        direct = [totals[key]] if key in totals else []
        shared, allocations = [], []
        for address in group:
            owner, item = member_index[address]
            direct.extend(item["checks"])
            shared.extend(owner["checks"])
            applicable = dict.fromkeys([*item["checks"], *owner["checks"]])
            allocations.append({"row": owner["row"], "name": owner["name"], "key": item["key"], "amount": item["amount"],
                                "attention": [fid for fid in applicable if findings[fid]["status"] != "ok"]})
        direct = list(dict.fromkeys(direct))
        shared = list(dict.fromkeys(shared))
        result_ids = list(dict.fromkeys(direct + shared)) if "expense_lines" in request else direct
        reviewed.append({"key": key, "number": n, "description": line["description"], "amount": line["amount"],
                         "allocations": allocations, "checks": direct, "shared": shared,
                         "result": conclusion([findings[f] for f in result_ids])})
    return reviewed
