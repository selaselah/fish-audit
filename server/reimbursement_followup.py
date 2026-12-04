"""Trace the expense returned by finance through the employee's saved submissions."""

import json
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from hashlib import sha256

from config import CaseError
from protocol import canonical


def submission_hash(claim, base, title, department, lines, note, files, origins):
    content = [claim, base, title, department, lines, note, files]
    if origins is not None:
        content.append(origins)
    return sha256(canonical(content).encode()).hexdigest()


def line_origins(raw, count, prior_count, *, archived=False):
    if raw is None:
        return None
    try:
        origins = json.loads(raw)
        if not isinstance(origins, list) or len(origins) != count:
            raise ValueError
        kept = [n for n in origins if n is not None]
        if any(type(n) is not int or not 1 <= n <= prior_count for n in kept) or len(set(kept)) != len(kept):
            raise ValueError
        return origins
    except (TypeError, ValueError, RecursionError) as exc:
        raise CaseError("费用行与上次提交的对应关系无效。", 409 if archived else 400) from exc


@dataclass
class Submission:
    version: int
    lines: list
    origins: list | None
    fingerprint: str


def verified_versions(db, claim, through, documents, *, require_return=False):
    """Validate each upload batch once, including older evidence reused by later expenses."""
    uploads = defaultdict(list)
    for doc in documents:
        uploads[doc['batch']].append({key: doc[key] for key in ('id', 'name', 'ext', 'size', 'sha256')})
    versions = db.execute("""
        SELECT v.*, e.note, e.fingerprint, r.seq AS return_event, r.line_no AS returned_line
        FROM reimbursement_versions v LEFT JOIN reimbursement_events e
        ON e.claim=v.claim AND e.version=v.version AND e.action=CASE WHEN v.version=1 THEN 'submit' ELSE 'resubmit' END
        LEFT JOIN reimbursement_events r ON r.claim=v.claim AND r.version=v.version AND r.action='return'
        WHERE v.claim=? AND v.version<=? ORDER BY v.version
    """, (claim, through))
    previous = current = None
    for row in versions:
        version, batch = row['version'], row['batch']
        if version != (current.version + 1 if current else 1) or not row['fingerprint']:
            raise CaseError('无法确定本版员工提交记录。', 409)
        try:
            lines = json.loads(row['lines'])
            if not isinstance(lines, list) or not 1 <= len(lines) <= 100:
                raise ValueError
            total = sum(Decimal(line['amount']) for line in lines)
            # At upload time this batch's files were named new/d01, new/d02, etc.
            submitted = [{**line, 'evidence': ['new/' + ref[len(batch)+1:] if ref.startswith(batch+'/') else ref
                                               for ref in line['evidence']]} for line in lines]
        except (AttributeError, KeyError, TypeError, ValueError, InvalidOperation, RecursionError) as exc:
            raise CaseError('报销费用与员工提交时保存的明细不符。', 409) from exc
        if (version < through or require_return) and row['return_event'] is None:
            raise CaseError('缺少上次财务退回记录。', 409)
        old_line = row['returned_line']
        if old_line is not None and (type(old_line) is not int or not 1 <= old_line <= len(lines)):
            raise CaseError('退回范围与原提交的费用明细不符。', 409)
        origins = line_origins(row['previous_lines'], len(lines), len(current.lines) if current else 0, archived=True)
        fingerprint = submission_hash(claim if current else None, str(version-1) if current else '',
                                      row['title'], row['department'], submitted, row['note'], uploads[batch], origins)
        if fingerprint != row['fingerprint'] or format(total, '.2f') != row['total']:
            raise CaseError('金额、凭证或补件信息与员工提交时保存的明细不符。', 409)
        previous, current = current, Submission(version, lines, origins, fingerprint)
    if current is None or current.version != through:
        raise CaseError('找不到对应的员工提交记录。', 409)
    return previous, current


def row_info(rows, number):
    row = rows[number-1]
    return {"number": number, **{key: row[key] for key in ("description", "spent_on", "amount")}}


def linked_files(rows, number):
    result = {}
    for i, row in enumerate(rows, 1):
        if number is None or i == number:
            for ref in row["evidence"]:
                result.setdefault(ref, []).append(i)
    return result


def compare(previous, current, documents, history):
    requests = [e for e in history if e['version'] == previous.version and e['action'] == 'return']
    if len(requests) != 1:
        raise CaseError('补交版本与上次财务退回记录不一致。', 409)
    old = requests[0]["line_no"]
    result = {"previous_version": previous.version, "version": current.version, "scope": "whole",
              "previous": None, "current": None, "changed_fields": [], "files": [],
              "previous_sha256": previous.fingerprint, "sha256": current.fingerprint}
    new = None
    if old is not None:
        if type(old) is not int or not 1 <= old <= len(previous.lines):
            raise CaseError("退回范围与上版费用明细不一致。", 409)
        result["previous"] = row_info(previous.lines, old)
        if current.origins is None:
            result["scope"] = "unknown"
            return result
        if old in current.origins:
            new = current.origins.index(old)+1
            result.update(scope="expense", current=row_info(current.lines, new))
            result["changed_fields"] = [key for key in ("description", "spent_on", "amount")
                                        if previous.lines[old-1][key] != current.lines[new-1][key]]
        else:
            result["scope"] = "removed"
    prior = linked_files(previous.lines, old)
    now = {} if result["scope"] == "removed" else linked_files(current.lines, new)
    docs = {doc["ref"]: doc for doc in documents}
    if not (prior.keys() | now.keys()) <= docs.keys() or any(docs[ref]["version"] > previous.version for ref in prior):
        raise CaseError("补件所引凭证与提交版本不一致。", 409)
    past_hashes = {doc["sha256"] for doc in documents if doc["version"] < current.version}
    for ref, rows in now.items():
        doc = docs[ref]
        if ref in prior:
            kind = "retained"
        elif doc["version"] < current.version:
            kind = "linked"
        elif doc["sha256"] in past_hashes:
            kind = "same_bytes"
        else:
            kind = "uploaded"
        result["files"].append({"ref": ref, "kind": kind, "rows": rows, "version": current.version})
    for ref, rows in prior.items():
        if ref not in now:
            result["files"].append({"ref": ref, "kind": "unlinked", "rows": rows, "version": previous.version})
    return result
