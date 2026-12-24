"""Paste into a Dify Python Code node. All inputs and outputs are String."""
import json
import re

_UNSET = object()


# The Dify Code sandbox runs this snippet alone, without the Python client.
def _number(value):
    return type(value) is int and 0 <= value <= 2**53-1


def _check(result, capability, expected_app_id, structured=False):
    error = "能力或额度信息异常，请重新查询并核对授权"
    if (not isinstance(result, dict) or type(result.get("demo")) is not bool
            or type(result.get("submissionsPaused", False)) is not bool
            or not _number(result.get("expiresAt")) or not isinstance(result.get("capabilities"), list)):
        return None, error
    if expected_app_id is not _UNSET:
        if (not isinstance(expected_app_id, str)
                or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", expected_app_id)
                or expected_app_id.lower() in ("prototype", "constructor")
                or re.search(r"cp_[a-z0-9_-]{43}|tk_[a-z0-9_-]{29}|^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{16,}",
                             expected_app_id, re.I)
                or result.get("appId") != expected_app_id):
            return None, "能力清单未确认指定的应用 ID，请核对应用入口和控制端版本"
    cap, seen = None, set()
    for item in result["capabilities"]:
        if (not isinstance(item, dict) or not isinstance(item.get("id"), str)
                or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", item["id"])
                or item["id"].lower() in seen or not isinstance(item.get("description"), str)
                or not _number(item.get("timeoutSec")) or item["timeoutSec"] < 1
                or item.get("availability") not in ("ready", "busy", "unavailable")
                or any(type(item.get(k)) is not bool for k in ("approval", "desktop"))
                or item["desktop"] and not item["approval"]):
            return None, error
        seen.add(item["id"].lower())
        if item["id"] == capability:
            cap = item
    limits = result.get("limits")
    if (not isinstance(limits, dict)
            or not all(_number(limits.get(k)) for k in ("dailyLimit", "maxActive", "today", "active"))
            or not 1 <= limits["dailyLimit"] <= 100000 or not 1 <= limits["maxActive"] <= 1000):
        return None, error
    daily = max(0, limits["dailyLimit"] - limits["today"])
    active = max(0, limits["maxActive"] - limits["active"])
    if "quota" in result:
        quota = result["quota"]
        if not isinstance(quota, dict):
            return None, error
        blockers = [k for k, left in (("daily", daily), ("active", active)) if not left]
        if (not all(_number(quota.get(k)) for k in
                    ("checkedAt", "dailyResetAt", "dailyRemaining", "activeRemaining"))
                or quota["checkedAt"] >= result["expiresAt"]
                or quota["dailyResetAt"] != (quota["checkedAt"] // 86400000 + 1) * 86400000
                or quota["dailyRemaining"] != daily or quota["activeRemaining"] != active
                or quota.get("blockers") != blockers):
            return None, error
    if cap is None:
        return None, "能力未授权"
    reasons = []
    if result.get("submissionsPaused"):
        reasons.append("应用已暂停新单，仍可核对原回执")
    if not daily:
        reasons.append("今日额度已用完，UTC 零点重置")
    if not active:
        reasons.append("未完成任务已达上限，请先核对待审批、排队和执行中的任务")
    if not structured and "form" in cap and (not isinstance(cap["form"], dict) or cap["form"].get("mode") != "optional"):
        reasons.append("当前能力要求业务表单，请在 API 管理中导出字段定义，停止文本提交")
    if cap["availability"] != "ready":
        reasons.append("能力繁忙或暂不可用")
    return cap, "。".join(reasons)


def _form(cap, version, raw):
    invalid = ValueError("请重新核对绑定清单、表单版本和字段")
    form = cap.get("form")
    if (not isinstance(version, str) or not re.fullmatch(r"[1-9][0-9]{0,14}", version)
            or not isinstance(form, dict) or form.get("mode") not in ("optional", "required")
            or form.get("stale") is not False or not _number(form.get("version")) or form["version"] != int(version)
            or not isinstance(form.get("fields"), list) or not 1 <= len(form["fields"]) <= 12):
        raise invalid
    data = json.loads(raw)
    if not isinstance(data, dict) or not 1 <= len(data) <= 12:
        raise invalid
    names = set()
    for field in form["fields"]:
        if (not isinstance(field, dict) or not isinstance(field.get("id"), str)
                or field["id"] in names or type(field.get("required")) is not bool):
            raise invalid
        key = field["id"]
        names.add(key)
        if key not in data:
            if field["required"]:
                raise invalid
            continue
        v, kind = data[key], field.get("type")
        if not ((kind == "boolean" and type(v) is bool)
                or (kind == "text" and isinstance(v, str) and v.strip() and "\x00" not in v
                    and len(v.encode("utf-16-le")) <= 2 * field.get("maxLength", 0))
                or (kind == "choice" and isinstance(v, str) and isinstance(field.get("options"), list) and v in field["options"])
                or (kind == "integer" and type(v) is int and field.get("min") <= v <= field.get("max"))):
            raise invalid
    if set(data) - names or re.search(r"cp_[A-Za-z0-9_-]{43}", json.dumps(data)):
        raise invalid
    return {"formVersion": int(version), "input": data}


def main(catalog: str, capability: str, request_id: str, prompt: str = "", expected_app_id: str = _UNSET,
         form_version: str = "", input_json: str = "") -> dict:
    fields = (capability, request_id)
    if (not all(isinstance(s, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", s) for s in fields)
            or re.search(r"cp_[A-Za-z0-9_-]{43}", request_id)):
        raise ValueError("无效的能力 ID 或请求号")
    structured = bool(form_version or input_json)
    if request_id == "REPLACE_WITH_BUSINESS_ID" or (structured and (prompt or expected_app_id is _UNSET)):
        raise ValueError("请使用实际请求号。表单需要绑定应用且不能同时提供文本正文")
    if not structured and (not prompt.strip() or "\x00" in prompt or len(prompt.encode("utf-16-le")) > 32000):
        raise ValueError("请检查任务正文")
    try:
        cap, reason = _check(json.loads(catalog), capability, expected_app_id, structured)
    except (TypeError, ValueError, RecursionError):
        reason = "无法读取能力清单，请重新查询"
    if reason:
        return {"route": "stop", "reason": reason, "body": ""}
    try:
        fields = _form(cap, form_version, input_json) if structured else {"prompt": prompt}
    except (TypeError, ValueError, RecursionError, OverflowError):
        return {"route": "stop", "reason": "请核对表单字段、版本和输入格式", "body": ""}
    body = {"capability": capability, "requestId": request_id, **fields}
    reason = "提交后等待管理员审批" if cap["approval"] else "提交后查询任务进度"
    return {"route": "submit", "reason": reason, "body": json.dumps(body, ensure_ascii=False)}
