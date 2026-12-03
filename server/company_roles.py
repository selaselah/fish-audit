"""Default local demonstration identities. Enterprise requests use the authenticated member."""

import hashlib
import re
import secrets

from flask import after_this_request, g, request

from config import CaseError

REVIEW_COOKIE = "fish_local_review_role"
EMPLOYEE_COOKIE = "fish_local_employee"
FINANCE = {"auditor", "admin"}
PEOPLE = {"employee": "林悦", "auditor": "陈珂", "admin": "陆宁", "legal": "许衡"}


def local_finance_role():
    return "admin" if request.cookies.get(REVIEW_COOKIE) == "admin" else "auditor"


def actor_for(roles, local_role):
    if g.workspace != "local":
        if g.role not in roles:
            raise CaseError("当前企业身份无权进入此系统。", 403)
        return g.actor["id"], g.actor["name"], g.role
    if local_role != "employee":
        return "local-" + local_role, PEOPLE[local_role], local_role
    token = request.cookies.get(EMPLOYEE_COOKIE, "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        token = secrets.token_urlsafe(32)

        @after_this_request
        def remember_employee(response):
            response.set_cookie(EMPLOYEE_COOKIE, token, max_age=365*86400, httponly=True,
                                samesite="Lax", secure=request.is_secure, path="/")
            return response
    return "local-employee-" + hashlib.sha256(token.encode()).hexdigest(), PEOPLE["employee"], "employee"
