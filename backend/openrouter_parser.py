import json
import re
from typing import Any, Dict, Optional

FENCED_CODE_RE = re.compile(r"```(?:python|py|javascript|js)?\s*\n([\s\S]*?)```", re.IGNORECASE)
JSON_FENCE_STRIP_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _extract_balanced_json(text: str) -> Optional[Dict[str, Any]]:
    decoder = json.JSONDecoder()
    for idx, ch in enumerate(text):
        if ch != "{":
            continue
        try:
            obj, _end = decoder.raw_decode(text, idx)
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            continue
    return None


def parse_openrouter_content(content: str) -> Dict[str, str]:
    raw = (content or "").strip()
    if not raw:
        return {
            "requirements": "لم يرجع النموذج محتوى لتحليله.",
            "solution_code": "",
            "explanation": "",
        }

    # 1. Strip surrounding markdown json fences if present
    cleaned = JSON_FENCE_STRIP_RE.sub("", raw).strip()

    parsed: Optional[Dict[str, Any]] = None
    try:
        candidate = json.loads(cleaned)
        if isinstance(candidate, dict):
            parsed = candidate
    except Exception:
        parsed = None

    # 2. Scan for first balanced JSON object (safe against braces inside explanation/code)
    if parsed is None:
        parsed = _extract_balanced_json(cleaned) or _extract_balanced_json(raw)

    if parsed is not None:
        requirements = str(parsed.get("requirements", "")).strip()
        solution_code = str(parsed.get("solution_code", "")).strip()
        explanation = str(parsed.get("explanation", "")).strip()
        if not solution_code:
            fence_match = FENCED_CODE_RE.search(raw)
            if fence_match:
                solution_code = fence_match.group(1).strip()
        return {
            "requirements": requirements or "تم استلام تحليل النموذج.",
            "solution_code": solution_code,
            "explanation": explanation or raw,
        }

    # 3. Fallback when model replies in plain markdown instead of JSON
    fence_match = FENCED_CODE_RE.search(raw)
    solution_code = fence_match.group(1).strip() if fence_match else ""
    return {
        "requirements": "تم استلام تحليل النموذج (تنسيق نصي).",
        "solution_code": solution_code,
        "explanation": raw,
    }
