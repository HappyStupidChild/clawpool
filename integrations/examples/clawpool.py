"""Small ClawPool application API client for Python 3.9+. No external packages."""
import argparse
import http.client
import json
import os
import re
import sys
import time
from urllib.parse import urlsplit


class ClawPoolError(RuntimeError):
    """A local validation, transport or ClawPool API error. Never includes raw responses."""


_ACTIVE = {"pending", "queued", "running"}
_TERMINAL = {"succeeded", "failed", "cancelled", "review"}
_JOB = re.compile(r"[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}")
_NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}")
_TOKEN = re.compile(r"cp_[A-Za-z0-9_-]{43}")
_UNSET = object()
_UNSAFE_APP_ID = re.compile(
    r"cp_[a-z0-9_-]{43}|tk_[a-z0-9_-]{29}|^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{16,}", re.I)
_MARKERS = {
    "\n[结果过长，已截断]": "truncated",
    "\n[仅返回文本，附件未传输]": "omitted",
    "\n[文本含无效字符，已替换]": "invalid",
}


def output_warning(job):
    """Keep the server warning or recognize legacy Worker markers before using a result."""
    if "outputWarning" in job:
        if job.get("status") != "succeeded" or job["outputWarning"] not in (*_MARKERS.values(), "empty"):
            raise ClawPoolError("结果警告无法识别，请停止自动处理并人工核查")
        return job["outputWarning"]
    if job.get("status") != "succeeded":
        return ""
    text = job.get("output")
    if not isinstance(text, str) or not text.replace("\ufeff", "").strip():
        return "empty"
    for marker, code in _MARKERS.items():
        if text.endswith(marker):
            return code
    return "invalid" if re.search(r"[\x00\ud800-\udfff]", text) else ""


def _receipt_id(value):
    return isinstance(value, str) and _NAME.fullmatch(value) and not _TOKEN.search(value)


def _app_id(value):
    if (not isinstance(value, str) or not _NAME.fullmatch(value) or _UNSAFE_APP_ID.search(value)
            or value.lower() in ("prototype", "constructor")):
        raise ClawPoolError("请核对 CLAWPOOL_EXPECT_APP_ID 或 --app-id 指定的应用 ID")
    return value


def _count(value):
    return type(value) is int and 0 <= value <= 2**53-1


def _submissions_paused(catalog):
    # Older controllers omit the field. A malformed switch must never read as open.
    paused = catalog.get("submissionsPaused", False)
    if type(paused) is not bool:
        raise ClawPoolError("能力清单的新单开关格式异常，请核对应用状态")
    return paused


def _quota(catalog):
    """Compute from limits on older controllers. Never invent a controller timestamp."""
    limits = catalog.get("limits")
    if (not isinstance(limits, dict)
            or not all(_count(limits.get(k)) for k in ("dailyLimit", "maxActive", "today", "active"))
            or not 1 <= limits["dailyLimit"] <= 100000 or not 1 <= limits["maxActive"] <= 1000):
        raise ClawPoolError("能力清单的额度格式异常")
    daily = max(0, limits["dailyLimit"] - limits["today"])
    active = max(0, limits["maxActive"] - limits["active"])
    blockers = [key for key, left in (("daily", daily), ("active", active)) if not left]
    result = {"dailyRemaining": daily, "activeRemaining": active, "blockers": blockers}
    if "quota" not in catalog:
        return result
    snapshot = catalog["quota"]
    if not isinstance(snapshot, dict):
        raise ClawPoolError("能力清单的额度快照格式异常")
    checked = snapshot.get("checkedAt")
    reset = snapshot.get("dailyResetAt")
    if (not _count(checked) or not _count(reset) or reset != (checked // 86400000 + 1) * 86400000
            or not _count(catalog.get("expiresAt")) or checked >= catalog["expiresAt"]
            or not all(_count(snapshot.get(k)) for k in ("dailyRemaining", "activeRemaining"))
            or any(snapshot.get(k) != v for k, v in result.items())):
        raise ClawPoolError("能力清单的额度快照与用量不符，请重新查询")
    return {**result, "checkedAt": checked, "dailyResetAt": reset}


def capacity(catalog, capability):
    """Read-only preflight for one new request. Existing jobs and receipts bypass this check."""
    if not _receipt_id(capability):
        raise ClawPoolError("请检查能力 ID")
    if (not isinstance(catalog, dict) or not isinstance(catalog.get("capabilities"), list)
            or type(catalog.get("demo")) is not bool or not _count(catalog.get("expiresAt"))):
        raise ClawPoolError("能力清单格式异常")
    matches = [c for c in catalog["capabilities"] if isinstance(c, dict) and c.get("id") == capability]
    if len(matches) != 1:
        raise ClawPoolError("请核对绑定的能力与应用授权")
    cap = matches[0]
    if cap.get("availability") not in ("ready", "busy", "unavailable") or type(cap.get("approval")) is not bool:
        raise ClawPoolError("能力定义格式异常")
    quota = _quota(catalog)
    if "appId" in catalog:
        quota["appId"] = _app_id(catalog["appId"])
    reasons = []
    if "form" in cap:
        form = _form(cap["form"], "appId" in catalog)
        quota["form"] = form
        if form["mode"] == "required" and (form["stale"] or "appId" not in catalog):
            reasons.append("需要有效表单和绑定的应用 ID")
    if _submissions_paused(catalog):
        quota["submissionsPaused"] = True
        reasons.append("应用已暂停新单，仍可核对原回执")
    if "daily" in quota["blockers"]:
        reasons.append("今日额度已用完，UTC 零点重置")
    if "active" in quota["blockers"]:
        reasons.append("未完成任务已达上限，请先核对待审批、排队和执行中的任务")
    if cap["availability"] != "ready":
        reasons.append("能力繁忙或暂不可用")
    return {**quota, "demo": catalog["demo"], "expiresAt": catalog["expiresAt"],
            "capability": capability, "availability": cap["availability"],
            "approval": cap["approval"], "ready": not reasons,
            "reason": "。".join(reasons) or "本次检查通过，提交时将重新核对额度"}


def _field_id(name):
    return (type(name) is str and re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,31}", name)
            and name.lower() not in ("prototype", "constructor", "password", "secret", "token",
                                     "apikey", "api_key", "authorization", "credential", "bearer"))


def _form(form, bound):
    invalid = ClawPoolError("业务表单版本或字段无效")
    if (not isinstance(form, dict) or form.get("mode") not in ("optional", "required")
            or type(form.get("version")) is not int or not 1 <= form["version"] < 2**53
            or type(form.get("stale")) is not bool):
        raise invalid
    result = {k: form[k] for k in ("version", "mode", "stale")}
    if not bound or form["stale"]:
        if "fields" in form:
            raise invalid
        return result
    fields = form.get("fields")
    if not isinstance(fields, list) or not 1 <= len(fields) <= 12:
        raise invalid
    names = set()
    for f in fields:
        if (not isinstance(f, dict) or not _field_id(f.get("id")) or f["id"].lower() in names
                or type(f.get("required")) is not bool or type(f.get("label")) is not str or not f["label"].strip()):
            raise invalid
        names.add(f["id"].lower())
        kind = f.get("type")
        if kind == "text":
            if type(f.get("maxLength")) is not int or not 1 <= f["maxLength"] <= 8000:
                raise invalid
        elif kind == "integer":
            if (type(f.get("min")) is not int or type(f.get("max")) is not int
                    or not -10**9 <= f["min"] <= f["max"] <= 10**9):
                raise invalid
        elif kind == "choice":
            opts = f.get("options")
            if (not isinstance(opts, list) or not 1 <= len(opts) <= 16
                    or not all(type(v) is str and v.strip() for v in opts) or len(set(opts)) != len(opts)):
                raise invalid
        elif kind != "boolean":
            raise invalid
    if not any(f["required"] for f in fields):
        raise invalid
    return {**result, "fields": fields}


class Client:
    _app_id = None

    def __init__(self, url, token, expected_app_id=_UNSET):
        try:
            base = urlsplit(url)
            host, port = base.hostname, base.port
            local = host in {"127.0.0.1", "::1", "localhost"}
            if (not host or port == 0 or base.username is not None or base.password is not None
                    or base.path not in ("", "/") or re.search(r"[\s\\?#\x00-\x1f\x7f]", url)
                    or not (base.scheme == "https" or base.scheme == "http" and local)):
                raise ValueError()
        except (ValueError, TypeError, AttributeError):
            raise ClawPoolError("CLAWPOOL_URL 必须为 HTTPS 根地址，HTTP 仅供本机回环测试") from None
        if not isinstance(token, str) or not re.fullmatch(r"cp_[A-Za-z0-9_-]{43}", token):
            raise ClawPoolError("请配置 CLAWPOOL_APP_TOKEN 应用令牌")
        self._transport = http.client.HTTPSConnection if base.scheme == "https" else http.client.HTTPConnection
        self._host, self._port, self._token = host, port, token
        self._app_id = None if expected_app_id is _UNSET else _app_id(expected_app_id)

    @classmethod
    def from_env(cls, expected_app_id=_UNSET):
        configured = os.getenv("CLAWPOOL_EXPECT_APP_ID", _UNSET)
        if expected_app_id is _UNSET:
            expected_app_id = configured
        elif configured is not _UNSET and expected_app_id != configured:
            raise ClawPoolError("指定的应用 ID 与 CLAWPOOL_EXPECT_APP_ID 不一致，请核对配置")
        return cls(os.getenv("CLAWPOOL_URL", ""), os.getenv("CLAWPOOL_APP_TOKEN", ""), expected_app_id)

    def _request(self, path, body=None, timeout=10):
        # Fixed paths on the configured origin. http.client does not follow redirects or retry.
        conn = self._transport(self._host, self._port, timeout=timeout)
        try:
            data = None if body is None else json.dumps(body).encode("utf-8")
            headers = {"Authorization": "Bearer " + self._token, "Accept": "application/json"}
            if data is not None:
                headers["Content-Type"] = "application/json"
            prefix = "/api/v1/" if self._app_id is None else f"/api/v1/apps/{self._app_id}/"
            conn.request("GET" if body is None else "POST", prefix + path, data, headers)
            res = conn.getresponse()
            if self._app_id is not None and res.status == 403:
                raise ClawPoolError("ClawPool HTTP 403 · 请核对应用 ID、令牌归属和能力授权")
            if self._app_id is not None and res.status == 404:
                raise ClawPoolError("ClawPool HTTP 404 · 请核对应用绑定入口、控制端版本和任务 ID")
            if res.status == 423 and path == "jobs":
                raise ClawPoolError("ClawPool HTTP 423 · 应用已暂停新单，请核对原回执，勿自动重投")
            if res.status not in (200, 201):
                raise ClawPoolError(f"ClawPool HTTP {res.status}，请按接入指南核对请求和状态")
            data = res.read(1024 * 1024 + 1)
            if len(data) > 1024 * 1024 or res.headers.get_content_type() != "application/json":
                raise ClawPoolError("响应过大或类型不正确")
            result = json.loads(data.decode("utf-8"))
            if not isinstance(result, dict) or self._token in json.dumps(result):
                raise ClawPoolError("响应格式不正确")
            return result
        except (http.client.HTTPException, OSError, ValueError, RecursionError):
            raise ClawPoolError("未确认结果，请核对连接。重试提交必须沿用原请求号和原内容") from None
        finally:
            conn.close()

    @staticmethod
    def _path(job_id):
        if not isinstance(job_id, str) or not _JOB.fullmatch(job_id):
            raise ClawPoolError("请使用服务返回的任务 UUID")
        return "jobs/" + job_id

    @staticmethod
    def _job(data, job_id=None):
        if (not isinstance(data.get("id"), str) or not _JOB.fullmatch(data["id"])
                or (job_id is not None and data["id"] != job_id)
                or any(not isinstance(data.get(k), str) or not _NAME.fullmatch(data[k])
                       for k in ("capability", "requestId"))
                or any(type(data.get(k)) is not int for k in ("createdAt", "updatedAt"))
                or any(not isinstance(data.get(k), str) for k in ("output", "reason"))
                or ("duplicate" in data and type(data["duplicate"]) is not bool)
                or not isinstance(data.get("status"), str) or data["status"] not in _ACTIVE | _TERMINAL):
            raise ClawPoolError("任务响应不匹配，请检查接入地址和服务版本")
        fields = ("id", "capability", "requestId", "status", "createdAt", "updatedAt", "output", "reason", "duplicate")
        job = {k: data[k] for k in fields if k in data}
        warning = output_warning(data)
        if warning:
            job["outputWarning"] = warning
        return job

    def capabilities(self):
        data = self._request("capabilities")
        if self._app_id is not None and data.get("appId") != self._app_id:
            raise ClawPoolError("能力清单未确认指定的应用 ID，请核对应用入口和控制端版本")
        limit_keys = ("dailyLimit", "maxActive", "today", "active")
        if (not isinstance(data.get("capabilities"), list)
                or type(data.get("demo")) is not bool or not _count(data.get("expiresAt"))):
            raise ClawPoolError("能力清单格式异常")
        quota = _quota(data)
        items = []
        seen = set()
        for cap in data["capabilities"]:
            if (not isinstance(cap, dict) or not isinstance(cap.get("id"), str) or not _NAME.fullmatch(cap["id"])
                    or cap["id"].lower() in seen or not isinstance(cap.get("description"), str)
                    or not _count(cap.get("timeoutSec")) or cap["timeoutSec"] < 1
                    or any(type(cap.get(k)) is not bool for k in ("approval", "desktop"))
                    or cap["desktop"] and not cap["approval"]
                    or cap.get("availability") not in ("ready", "busy", "unavailable")):
                raise ClawPoolError("能力定义格式异常")
            seen.add(cap["id"].lower())
            keys = ("id", "description", "availability", "approval", "desktop", "timeoutSec")
            info = {k: cap[k] for k in keys}
            if "form" in cap:
                info["form"] = _form(cap["form"], self._app_id is not None)
            items.append(info)
        catalog = {"capabilities": items, "limits": {k: data["limits"][k] for k in limit_keys},
                   "demo": data["demo"], "expiresAt": data["expiresAt"]}
        if self._app_id is not None:
            catalog["appId"] = self._app_id
        if _submissions_paused(data):
            catalog["submissionsPaused"] = True
        if "quota" in data:
            catalog["quota"] = quota
        return catalog

    def capacity(self, capability):
        """Read the current catalog without submitting or reserving any work."""
        if not _receipt_id(capability):
            raise ClawPoolError("请检查能力 ID")
        return capacity(self.capabilities(), capability)

    def submit_form(self, capability, request_id, form_version, fields):
        """Use a published form and the same request ID across receipt recovery."""
        if (not self._app_id or not _receipt_id(capability) or not _receipt_id(request_id)
                or type(form_version) is not int or not 1 <= form_version < 2**53
                or not isinstance(fields, dict) or not 1 <= len(fields) <= 12):
            raise ClawPoolError("需要绑定的应用 ID、能力、请求号、版本和字段")
        for key, value in fields.items():
            if not _field_id(key) or not (type(value) is bool
                    or type(value) is int and abs(value) <= 10**9
                    or type(value) is str and value.strip() and not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]", value)
                    and len(value.encode("utf-16-le")) <= 16000):
                raise ClawPoolError("不支持的业务字段")
        body = {"capability": capability, "requestId": request_id, "formVersion": form_version, "input": dict(fields)}
        raw = json.dumps(body, ensure_ascii=False)
        if self._token in raw or re.search(r"cp_[a-zA-Z0-9_-]{43}", raw):
            raise ClawPoolError("请移除凭据")
        data = self._job(self._request("jobs", body))
        if data.get("requestId") != request_id or data.get("capability") != capability:
            raise ClawPoolError("任务和原请求不匹配")
        return data

    def submit(self, capability, prompt, request_id):
        if not isinstance(capability, str) or not _NAME.fullmatch(capability) or not _receipt_id(request_id):
            raise ClawPoolError("请检查能力 ID 和业务请求号")
        if (not isinstance(prompt, str) or not prompt.strip() or "\x00" in prompt
                or re.search(r"[\ud800-\udfff]", prompt) or len(prompt.encode("utf-16-le")) > 32000):
            raise ClawPoolError("请提供 1 到 16000 个 UTF-16 码元的任务正文")
        if any(self._token in value for value in (capability, prompt, request_id)):
            raise ClawPoolError("请勿将令牌放入请求内容")
        data = self._job(self._request("jobs", {
            "capability": capability, "prompt": prompt, "requestId": request_id
        }))
        if data.get("requestId") != request_id or data.get("capability") != capability:
            raise ClawPoolError("任务和原请求不匹配")
        return data

    def get(self, job_id):
        return self._job(self._request(self._path(job_id)), job_id)

    def cancel(self, job_id):
        return self._job(self._request(self._path(job_id) + "/cancel", {}), job_id)

    def receipts(self, request_ids, *, include_output_warnings=False):
        """Read only the current app's metadata. Missing receipts never authorize a resubmission."""
        if (type(include_output_warnings) is not bool or not isinstance(request_ids, list) or not 1 <= len(request_ids) <= 50
                or not all(_receipt_id(i) for i in request_ids) or len(set(request_ids)) != len(request_ids)):
            raise ClawPoolError("请提供 1 至 50 个不同的原请求号，区分大小写，请勿包含令牌")
        ids = list(request_ids)
        body = {"requestIds": ids}
        if include_output_warnings:
            body["includeOutputWarnings"] = True
        data = self._request("receipts", body)
        rows = data.get("items")
        error = "回执与请求不符，请核对原请求，勿自动重投"
        if set(data) != {"items"} or not isinstance(rows, list) or len(rows) != len(ids):
            raise ClawPoolError(error)
        fields = {"requestId", "found", "id", "capability", "status", "createdAt", "updatedAt", "needsReview"}
        jobs = set()
        for key, row in zip(ids, rows):
            if not isinstance(row, dict) or row.get("requestId") != key or type(row.get("found")) is not bool:
                raise ClawPoolError(error)
            if not row["found"]:
                if set(row) != {"requestId", "found"}:
                    raise ClawPoolError(error)
                continue
            expected = fields
            if include_output_warnings and row.get("status") == "succeeded":
                if row.get("outputWarning") not in ("", "empty", *_MARKERS.values()):
                    raise ClawPoolError(error)
                expected = fields | {"outputWarning"}
            if (set(row) != expected or not isinstance(row["id"], str) or not _JOB.fullmatch(row["id"])
                    or row["id"] in jobs or not _receipt_id(row["capability"])
                    or any(type(row[k]) is not int or not 0 <= row[k] <= 2**53-1 for k in ("createdAt", "updatedAt"))
                    or not isinstance(row["status"], str) or row["status"] not in _ACTIVE | _TERMINAL
                    or type(row["needsReview"]) is not bool
                    or row["status"] != "cancelled" and row["needsReview"] != (row["status"] == "review")):
                raise ClawPoolError(error)
            jobs.add(row["id"])
        return data

    def wait(self, job_id, seconds=60):
        """Poll within a fixed time budget. On expiry return the last snapshot, never resubmit."""
        if type(seconds) is not int or not 1 <= seconds <= 3600:
            raise ClawPoolError("轮询时长须为 1 至 3600 秒")
        path = self._path(job_id)
        deadline = time.monotonic() + seconds
        while True:
            timeout = max(0.1, min(10, deadline - time.monotonic()))
            job = self._job(self._request(path, timeout=timeout), job_id)
            if job["status"] in _TERMINAL or deadline - time.monotonic() <= 3:
                return job
            time.sleep(3)
            if time.monotonic() >= deadline:
                return job


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        # Never echo unrecognized arguments, as they may contain credentials.
        super().error("请核对参数名称和格式，使用 --help 查看帮助")


def main():
    parser = _Parser(description="ClawPool 应用工具，凭据从进程环境读取。"
                     "每个命令可用 --app-id 或 CLAWPOOL_EXPECT_APP_ID 指定应用。")
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("capabilities")
    check = actions.add_parser("capacity", allow_abbrev=False, help="只读检查应用新单开关、指定能力的额度与设备状态",
                               description="检查有效时返回 0，能否提交新任务请读取 ready。不会预留额度或提交任务。")
    check.add_argument("--capability", action="append", default=[], help="唯一的能力 ID")
    create = actions.add_parser("submit", help="从标准输入读取任务正文")
    create.add_argument("--capability", required=True)
    create.add_argument("--request-id", required=True)
    lookup = actions.add_parser("receipts", allow_abbrev=False, help="按原请求号查询回执",
                                description="未查到不代表未提交。缺失或需核查时请人工确认，勿自动重投。")
    lookup.add_argument("--request-id", action="append", default=[], help="重复传入 1 至 50 个不同请求号，区分大小写")
    lookup.add_argument("--include-output-warnings", action="store_true", help="成功回执附带结果警告，有非空警告时退出码为 4")
    raw = actions.add_parser("result", allow_abbrev=False, help="只查询一次，成功且无警告时输出原文，不追加换行")
    raw.add_argument("--id", required=True, action="append")
    for name in ("get", "wait", "cancel"):
        command = actions.add_parser(name)
        command.add_argument("--id", required=True)
        if name == "wait":
            command.add_argument("--seconds", type=int, default=60)
    for command in actions.choices.values():
        command.allow_abbrev = False
        command.add_argument("--app-id", action="append", help="精确应用 ID，须与已设置的 CLAWPOOL_EXPECT_APP_ID 一致")
    args = parser.parse_args()
    try:
        if args.app_id and len(args.app_id) > 1:
            raise ClawPoolError("请只提供一个 --app-id")
        client = Client.from_env(args.app_id[0] if args.app_id else _UNSET)
        if args.action == "submit":
            result = client.submit(args.capability, sys.stdin.read(16001), args.request_id)
        elif args.action == "capabilities":
            result = client.capabilities()
        elif args.action == "capacity":
            if len(args.capability) != 1:
                raise ClawPoolError("请只提供一个能力 ID")
            result = client.capacity(args.capability[0])
        elif args.action == "receipts":
            result = client.receipts(args.request_id, include_output_warnings=args.include_output_warnings)
        elif args.action == "wait":
            result = client.wait(args.id, args.seconds)
        elif args.action == "result":
            if len(args.id) != 1:
                raise ClawPoolError("请只提供一个任务 ID")
            result = client.get(args.id[0])
            if result["status"] in _ACTIVE:
                print("任务尚未完成，请保留任务 ID，稍后再查询。", file=sys.stderr)
                return 3
            if result["status"] != "succeeded":
                print("任务未成功，请人工核查，勿自动重投。", file=sys.stderr)
                return 2
            if "outputWarning" in result:
                print(f"结果有警告（{result['outputWarning']}），请停止自动处理并人工核查，勿重投。", file=sys.stderr)
                return 4
            sys.stdout.buffer.write(result["output"].encode("utf-8"))
            return 0
        elif args.action == "get":
            result = client.get(args.id)
        else:
            result = client.cancel(args.id)
    except ClawPoolError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    # Escape unpaired surrogates from legacy controllers in JSON diagnostics.
    print(json.dumps(result, ensure_ascii="outputWarning" in result))
    if "outputWarning" in result or args.action == "receipts" and any(row.get("outputWarning") for row in result["items"]):
        return 4
    # Distinguish an unfinished wait from a completed job and from a transport error.
    if args.action == "cancel" and result.get("status") == "cancelled":
        return 0
    if result.get("status") in {"failed", "cancelled", "review"}:
        return 2
    return 3 if args.action == "wait" and result["status"] in _ACTIVE else 0


if __name__ == "__main__":
    sys.exit(main())
