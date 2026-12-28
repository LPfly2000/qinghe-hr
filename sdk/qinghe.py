"""青禾人事 v1.3 可信服务端 SDK，Python 3.9+ 标准库。"""
import json
import math
import re
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

EVENT_RESOURCES = ("departments", "employees", "attendance", "workflows", "reviews", "training", "payroll")
_EMPLOYEE = ("employeeId",)
_MONTH = ("month", "employeeId")
_FILTERS = {
    "attributes": _EMPLOYEE,
    "departments": (), "employees": (), "shifts": (), "apps": (),
    "attendance": _MONTH, "attendanceDetails": _MONTH, "payroll": _MONTH,
    "workflows": ("employeeId", "requestId"), "records": ("employeeId", "app", "recordId"),
    "requests": _EMPLOYEE, "reviews": _EMPLOYEE, "leaveAccounts": _EMPLOYEE,
}
_SYNC = ("departments", "employees", "shifts", "attendance", "attendanceDetails",
         "workflows", "requests", "leaveAccounts")


class QingheError(Exception):
    def __init__(self, status, message, retry_after_seconds=None):
        self.status = status
        self.retry_after_seconds = retry_after_seconds
        super().__init__(message)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def _validate(resource, page, page_size, filters):
    if resource not in _FILTERS or not set(filters).issubset(_FILTERS[resource]):
        raise ValueError("资源或筛选项无效")
    if type(page) is not int or not 1 <= page <= 10**9:
        raise ValueError("页码无效")
    if type(page_size) is not int or not 1 <= page_size <= 200:
        raise ValueError("每页允许 1 至 200 条")
    for value in filters.values():
        if not isinstance(value, str) or not value.strip() or len(value) > 80:
            raise ValueError("筛选值须为 1 至 80 位的字符串")
    if resource in ("attendance", "attendanceDetails") or "month" in filters:
        if not re.fullmatch(r"(19|20|21)[0-9]{2}-(0[1-9]|1[0-2])", filters.get("month", "")):
            raise ValueError("请使用 YYYY-MM 格式的月份")


class QingheClient:
    def __init__(self, base_url, token, timeout=15):
        url = urlsplit(base_url)
        local = url.hostname in ("127.0.0.1", "localhost", "::1")
        if (not url.hostname or url.username is not None or url.query or url.fragment
                or not re.fullmatch(r"[!-~]+", base_url) or "\\" in base_url
                or not (url.scheme == "https" or (local and url.scheme == "http"))):
            raise ValueError("请使用 HTTPS 服务根地址，只有本地回环地址允许 HTTP")
        if not isinstance(token, str) or not re.fullmatch(r"qh_[!-~]+", token):
            raise ValueError("请提供有效的青禾应用密钥")
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("超时值须大于 0")
        self._base = base_url.rstrip("/") + "/api/v1/"
        self._token = token
        self._timeout = timeout
        self._opener = build_opener(ProxyHandler({}), _NoRedirect())

    def _send(self, path, query=None, body=None, key=None):
        headers = {"Authorization": "Bearer " + self._token, "Accept": "application/json"}
        payload = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            if path not in ("events/ack", "punches/preview"):
                if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9._-]{8,100}", key):
                    raise ValueError("请提供有效的幂等键")
                headers["Idempotency-Key"] = key
            payload = json.dumps(body, ensure_ascii=False, allow_nan=False).encode()
        url = self._base + path + ("?" + urlencode(query) if query else "")
        try:
            with self._opener.open(Request(url, payload, headers), timeout=self._timeout) as r:
                try:
                    result = json.load(r)
                except ValueError:
                    raise QingheError(r.status, "响应不是 JSON") from None
                if not isinstance(result, dict) or result.get("data") is None:
                    raise QingheError(r.status, "响应缺少 data 字段")
                if key is not None:
                    result["replayed"] = r.status == 200
                return result
        except HTTPError as exc:
            with exc:
                wait = exc.headers.get("Retry-After", "")
                try:
                    message = json.load(exc)["error"]
                except (ValueError, TypeError, KeyError):
                    message = "请检查网关和服务状态"
                raise QingheError(exc.code, message, int(wait) if wait.isdecimal() else None) from None

    @staticmethod
    def _check_punches(punches):
        if (not isinstance(punches, list) or not 1 <= len(punches) <= 1000
                or any(not isinstance(p, dict) or len(p) != 3
                       or not isinstance(p.get("code"), str) or not p["code"].strip()
                       or not isinstance(p.get("stamp"), str) or p.get("kind") not in ("IN", "OUT")
                       for p in punches)):
            raise ValueError("请传入 1 至 1000 条工号、时间和方向齐全的打卡")

    def preview_punches(self, punches):
        self._check_punches(punches)
        return self._send("punches/preview", body={"punches": punches})["data"]

    def submit_punches(self, punches, preview_id, idempotency_key):
        self._check_punches(punches)
        if not isinstance(preview_id, str) or not re.fullmatch(r"[0-9a-f-]{36}", preview_id):
            raise ValueError("请提供有效的预检编号")
        return self._send("punches", body={"punches": punches, "previewId": preview_id}, key=idempotency_key)

    def create_record(self, row, idempotency_key):
        if (not isinstance(row, dict) or not isinstance(row.get("app"), str)
                or not row["app"].startswith("custom-")
                or type(row.get("appVersion")) is not int or row["appVersion"] < 1):
            raise ValueError("请指定自建应用和当前版本")
        required = ("employeeId", "title", "due")
        if not all(isinstance(row.get(k), str) and row[k].strip() for k in required):
            raise ValueError("请提供建单必填项")
        for field, value in row.items():
            if field == "appVersion" or (field in required + ("app", "detail") and isinstance(value, str)):
                continue
            if (not isinstance(field, str) or not re.fullmatch(r"field(?:[0-9]|1[01])", field)
                    or type(value) not in (int, float, str)):
                raise ValueError("请只传入允许的表单字段")
        result = self._send("records", body=row, key=idempotency_key)
        receipt = result["data"]
        if (not isinstance(receipt, dict) or not isinstance(receipt.get("id"), str)
                or not receipt["id"] or receipt.get("app") != row["app"]
                or receipt.get("appVersion") != row["appVersion"]):
            raise QingheError(200 if result["replayed"] else 201, "建单回执异常")
        return result

    def events(self, resource, *, page_size=50, after=None, recover=False):
        if resource not in EVENT_RESOURCES or type(recover) is not bool:
            raise ValueError("请提供有效的事件主题或恢复参数")
        if type(page_size) is not int or not 1 <= page_size <= 200:
            raise ValueError("每页允许 1 至 200 条")
        query = dict(resource=resource, pageSize=page_size)
        if after is not None:
            if recover or type(after) is not int or not 0 <= after < 2**53:
                raise ValueError("重放序号无效或与恢复冲突")
            query["after"] = after
        if recover:
            query["recover"] = "true"
        result = self._send("events", query)
        if (not isinstance(result["data"], list) or type(result.get("hasMore")) is not bool
                or type(result.get("nextAfter")) is not int or "receipt" not in result
                or not isinstance(result["receipt"], (type(None), str))):
            raise QingheError(200, "事件响应异常")
        return result

    def ack_events(self, resource, receipt):
        if (resource not in EVENT_RESOURCES or not isinstance(receipt, str)
                or not re.fullmatch(r"[a-f0-9-]{36}", receipt)):
            raise ValueError("请提供有效的主题与回执")
        return self._send("events/ack", body=dict(resource=resource, receipt=receipt))["data"]

    def me(self):
        return self._send("me")["data"]

    def attendance_formats(self):
        return self._send("attendanceFormats")["data"]

    def leave_calendar(self, *, employeeId, startDate, endDate, leavePart=None):
        if not isinstance(employeeId, str) or not employeeId.strip() or len(employeeId) > 80:
            raise ValueError("请填写员工内部编号")
        for date in (startDate, endDate):
            if not isinstance(date, str) or not re.fullmatch("(19|20|21)[0-9]{2}-[0-9]{2}-[0-9]{2}", date):
                raise ValueError("请填写起止日期")
        period = dict(employeeId=employeeId, startDate=startDate, endDate=endDate)
        if leavePart is not None:
            if leavePart not in ("full", "first", "last") or (leavePart != "full" and startDate != endDate):
                raise ValueError("半班假仅支持同一开班日的 first 或 last")
            period["leavePart"] = leavePart
        return self._send("leaveCalendar", period)["data"]

    def leave_policy(self):
        return self._send("leavePolicy")["data"]

    def list(self, resource, *, page=1, page_size=50, **filters):
        _validate(resource, page, page_size, filters)
        result = self._send(resource, dict(filters, page=page, pageSize=page_size))
        if (not isinstance(result["data"], list) or result.get("page") != page
                or result.get("pageSize") != page_size or type(result.get("total")) is not int
                or result["total"] < 0):
            raise QingheError(200, "分页响应与请求不匹配")
        return result

    def iterate(self, resource, *, page=1, **options):
        while True:
            result = self.list(resource, page=page, **options)
            yield from result["data"]
            if not result["data"] or page * result["pageSize"] >= result["total"]:
                return
            page += 1

    def changes(self, resource, *, cursor=None, page_size=50, month=None):
        if resource not in _SYNC:
            raise ValueError("不支持此资源同步")
        options = {"month": month} if month is not None else {}
        _validate(resource, 1, page_size, options)
        if cursor is not None:
            if not isinstance(cursor, str) or not re.fullmatch("[a-f0-9-]{36}", cursor):
                raise ValueError("请检查同步游标")
            options["cursor"] = cursor
        result = self._send("changes", dict(options, resource=resource, pageSize=page_size))
        if (not isinstance(result["data"], list) or type(result.get("hasMore")) is not bool
                or not result.get("nextCursor") or result["nextCursor"] == cursor):
            raise QingheError(200, "增量响应无效")
        return result

    def change_pages(self, resource, **options):
        while True:
            result = self.changes(resource, **options)
            yield result
            if not result["hasMore"]:
                return
            options["cursor"] = result["nextCursor"]

    def create_request(self, row, idempotency_key):
        if not isinstance(row, dict) or not row.get("employeeId"):
            raise ValueError("请填写 employeeId")
        return self._send("requests", body=row, key=idempotency_key)

    def withdraw(self, row, idempotency_key):
        if not isinstance(row, dict):
            raise ValueError("请提供申请编号与版本")
        return self._send("requests/withdraw", body=row, key=idempotency_key)

    def cancel_leave(self, row, idempotency_key):
        if not isinstance(row, dict) or not row.get("reason"):
            raise ValueError("请填写销假原因")
        return self._send("requests/cancelLeave", body=row, key=idempotency_key)
