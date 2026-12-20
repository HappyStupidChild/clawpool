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
    # Self-contained for Dify. Route flagged results away from existing success branches.
    if status == "succeeded":
        text = job.get("output")
        markers = ("\n[结果过长，已截断]", "\n[仅返回文本，附件未传输]", "\n[文本含无效字符，已替换]")
        if ("outputWarning" in job or not isinstance(text, str) or not text.replace("\ufeff", "").strip()
                or text.endswith(markers) or re.search(r"[\x00\ud800-\udfff]", text)):
            return {"job_id": job["id"], "status": "result_review", "output": "",
                    "reason": "任务已执行，结果有警告，请停止自动处理并人工核查，勿重投。"}
    return {
        "job_id": job["id"],
        "status": status,
        "reason": job["reason"],
        "output": job["output"] if status == "succeeded" else "",
    }
