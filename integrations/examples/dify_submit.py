"""Paste into a Dify Python Code node. All inputs and outputs are String."""
import json
import re


def main(catalog: str, capability: str, request_id: str, prompt: str) -> dict:
    fields = (capability, request_id)
    if (not all(isinstance(s, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", s) for s in fields)
            or re.search(r"cp_[A-Za-z0-9_-]{43}", request_id)):
        raise ValueError("无效的能力 ID 或请求号")
    if not prompt.strip() or "\x00" in prompt or len(prompt.encode("utf-16-le")) > 32000:
        raise ValueError("请检查任务正文")
    result = json.loads(catalog)
    cap = next((item for item in result["capabilities"] if item["id"] == capability), None)
    if not cap:
        return {"route": "stop", "reason": "能力未授权", "body": ""}
    if cap["availability"] != "ready":
        return {"route": "stop", "reason": "能力繁忙或暂不可用", "body": ""}
    body = {"capability": capability, "requestId": request_id, "prompt": prompt}
    reason = "提交后等待管理员审批" if cap["approval"] else "提交后查询任务进度"
    return {"route": "submit", "reason": reason, "body": json.dumps(body, ensure_ascii=False)}
