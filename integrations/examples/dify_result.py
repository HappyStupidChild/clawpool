"""Dify Code node after successful submit or lookup. All inputs and outputs are String."""
import json
import re


def main(response: str, capability: str, request_id: str) -> dict:
    job = json.loads(response)
    if (not re.fullmatch(r"[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}", job["id"])
            or job["requestId"] != request_id or job["capability"] != capability):
        raise ValueError("返回的任务与当前请求不匹配")
    status = job["status"]
    if status not in ("queued", "pending", "running", "succeeded", "failed", "review", "cancelled"):
        raise ValueError("请检查任务状态")
    return {
        "job_id": job["id"],
        "status": status,
        "reason": job["reason"],
        "output": job["output"] if status == "succeeded" else "",
    }
