from typing import Any, Dict, List

import httpx

from .openrouter_client import AIProvider
from .openrouter_parser import parse_openrouter_content

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen"

DEFAULT_GEMINI_MODELS: List[Dict[str, Any]] = [
    {
        "id": "gemini-4-hydrogen",
        "name": "Gemini 4 Hydrogen (الافتراضي)",
        "isFree": True,
    },
    {
        "id": "gemini-3.1-flash-lite",
        "name": "Gemini 3.1 Flash Lite",
        "isFree": True,
    },
    {
        "id": "gemini-2.5-flash",
        "name": "Gemini 2.5 Flash",
        "isFree": True,
    },
]

_PROHIBITED_DEPRECATED = (
    "gemini-1.5-flash",
    "gemini-1.5-pro",
    "gemini-pro",
    "gemini-2.0-flash",
    "gemini-2.0-pro",
    "gemini-2.0-flash-thinking",
)


def is_valid_gemini_model(model_id: str) -> bool:
    clean = model_id.strip()
    if not clean or clean in _PROHIBITED_DEPRECATED:
        return False
    return clean.startswith("gemini-")


class GeminiProvider(AIProvider):
    def _headers(self, api_key: str) -> Dict[str, str]:
        return {
            "x-goog-api-key": api_key,
            "Content-Type": "application/json",
            "User-Agent": "aistudio-build",
        }

    async def test_connection(self, api_key: str) -> Dict[str, Any]:
        if not api_key:
            return {
                "connected": False,
                "message": "لم يتم العثور على GEMINI_API_KEY في متغيرات البيئة أو ملف .env المحلي.",
            }
        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.get(
                    f"{GEMINI_API_BASE}/models",
                    headers={"x-goog-api-key": api_key, "User-Agent": "aistudio-build"},
                )
            if resp.status_code == 200:
                models = resp.json().get("models", [])
                return {
                    "connected": True,
                    "message": "تم التحقق من اتصال Google Gemini API بنجاح.",
                    "label": f"{len(models)} نموذج متاح",
                }
            return {
                "connected": False,
                "message": f"فشل التحقق من مفتاح Google Gemini (رمز الحالة {resp.status_code}).",
            }
        except Exception as exc:
            return {
                "connected": False,
                "message": f"تعذر الوصول إلى Google Gemini API: {exc}",
            }

    async def list_models(self, free_only: bool = True, api_key: str = "") -> List[Dict[str, Any]]:
        if api_key:
            try:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    resp = await client.get(
                        f"{GEMINI_API_BASE}/models",
                        headers={"x-goog-api-key": api_key, "User-Agent": "aistudio-build"},
                    )
                if resp.status_code == 200:
                    result: List[Dict[str, Any]] = []
                    for m in resp.json().get("models", []):
                        methods = m.get("supportedGenerationMethods") or []
                        if "generateContent" not in methods:
                            continue
                        raw_name = str(m.get("name", ""))
                        model_id = raw_name.replace("models/", "", 1)
                        if not is_valid_gemini_model(model_id):
                            continue
                        result.append(
                            {
                                "id": model_id,
                                "name": m.get("displayName", model_id),
                                "isFree": True,
                            }
                        )
                    if result:
                        return result[:30]
            except Exception:
                pass
        return DEFAULT_GEMINI_MODELS

    async def analyze_practice(
        self,
        api_key: str,
        model: str,
        question_text: str,
        chapter_number: int,
        lesson_number: int,
        language: str,
        editor_code: str = "",
    ) -> Dict[str, Any]:
        target_model = model.strip() if is_valid_gemini_model(model) else DEFAULT_GEMINI_MODEL
        system_prompt = (
            "أنت مساعد تعليمي متخصص في شرح تدريبات البرمجة لطلاب منصة QUREO باللغة العربية الواضحة. "
            "لا تقم أبداً بأتمتة اختبارات رسمية أو تخطي قيود الدخول. "
            "قم بتحليل التمرين المرسل واستخراج المتطلبات، واقتراح حل برمجي نظيف، وشرحه خطوة بخطوة. "
            "أرجع النتيجة بصيغة JSON فقط بدون نص إضافي خارج JSON، وتحتوي على المفاتيح التالية: "
            '{"requirements": "...", "solution_code": "...", "explanation": "..."}'
        )
        editor_section = (
            f"\n\nالكود الحالي الظاهر في المحرر:\n```{language}\n{editor_code.strip()}\n```"
            if editor_code and editor_code.strip()
            else ""
        )
        user_prompt = (
            f"الفصل: {chapter_number} | الدرس: {lesson_number} | اللغة المفضلة: {language}\n\n"
            f"نص التمرين:\n{question_text}{editor_section}"
        )

        async with httpx.AsyncClient(timeout=35.0) as client:
            resp = await client.post(
                f"{GEMINI_API_BASE}/models/{target_model}:generateContent",
                headers=self._headers(api_key),
                json={
                    "system_instruction": {"parts": [{"text": system_prompt}]},
                    "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                    "generationConfig": {"responseMimeType": "application/json"},
                },
            )

        if resp.status_code != 200:
            raise RuntimeError(f"Gemini API HTTP {resp.status_code}: {resp.text[:240]}")

        body = resp.json()
        candidates = body.get("candidates") or []
        if not candidates:
            raise RuntimeError("لم يرجع Google Gemini استجابة صالحة.")

        parts = (candidates[0].get("content") or {}).get("parts") or []
        content = "".join(str(p.get("text", "")) for p in parts)
        tokens = int((body.get("usageMetadata") or {}).get("totalTokenCount", 0))

        parsed = parse_openrouter_content(content)
        return {
            "requirements": parsed["requirements"],
            "solution_code": parsed["solution_code"],
            "explanation": parsed["explanation"],
            "tokens": tokens,
        }
