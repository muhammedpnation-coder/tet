import json
import re
from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional

import httpx

OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"

VERIFIED_FREE_MODELS = [
    {
        "id": "meta-llama/llama-3.3-70b-instruct:free",
        "name": "Llama 3.3 70B Instruct (مجاني)",
        "isFree": True,
    },
    {
        "id": "google/gemma-2-9b-it:free",
        "name": "Gemma 2 9B IT (مجاني)",
        "isFree": True,
    },
    {
        "id": "qwen/qwen-2.5-coder-32b-instruct:free",
        "name": "Qwen 2.5 Coder 32B Instruct (مجاني)",
        "isFree": True,
    },
    {
        "id": "mistralai/mistral-7b-instruct:free",
        "name": "Mistral 7B Instruct (مجاني)",
        "isFree": True,
    },
]


def is_model_free(model_id: str) -> bool:
    return model_id.strip().endswith(":free")


class AIProvider(ABC):
    @abstractmethod
    async def test_connection(self, api_key: str) -> Dict[str, Any]:
        pass

    @abstractmethod
    async def list_models(self, free_only: bool = True) -> List[Dict[str, Any]]:
        pass

    @abstractmethod
    async def analyze_practice(
        self,
        api_key: str,
        model: str,
        question_text: str,
        chapter_number: int,
        lesson_number: int,
        language: str,
    ) -> Dict[str, Any]:
        pass


class OpenRouterProvider(AIProvider):
    async def test_connection(self, api_key: str) -> Dict[str, Any]:
        if not api_key:
            return {
                "connected": False,
                "message": "لم يتم إعداد مفتاح OpenRouter API بعد.",
            }
        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.get(
                    f"{OPENROUTER_BASE_URL}/auth/key",
                    headers={"Authorization": f"Bearer {api_key}"},
                )
            if resp.status_code == 200:
                payload = resp.json().get("data", {})
                return {
                    "connected": True,
                    "message": "تم التحقق من اتصال OpenRouter بنجاح.",
                    "label": payload.get("label", ""),
                    "limitRemaining": payload.get("limit_remaining"),
                }
            return {
                "connected": False,
                "message": f"فشل التحقق من المفتاح (رمز الحالة {resp.status_code}).",
            }
        except Exception as exc:
            return {
                "connected": False,
                "message": f"تعذر الوصول إلى خادم OpenRouter: {exc}",
            }

    async def list_models(self, free_only: bool = True) -> List[Dict[str, Any]]:
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(f"{OPENROUTER_BASE_URL}/models")
            if resp.status_code == 200:
                items = resp.json().get("data", [])
                result: List[Dict[str, Any]] = []
                for m in items:
                    mid = str(m.get("id", ""))
                    pricing = m.get("pricing") or {}
                    prompt_price = str(pricing.get("prompt", "1"))
                    completion_price = str(pricing.get("completion", "1"))
                    free_flag = is_model_free(mid) or (
                        prompt_price in ("0", "0.0") and completion_price in ("0", "0.0")
                    )
                    if free_only and not free_flag:
                        continue
                    result.append(
                        {
                            "id": mid,
                            "name": m.get("name", mid),
                            "isFree": free_flag,
                        }
                    )
                if result:
                    return result[:40]
        except Exception:
            pass
        return VERIFIED_FREE_MODELS

    async def analyze_practice(
        self,
        api_key: str,
        model: str,
        question_text: str,
        chapter_number: int,
        lesson_number: int,
        language: str,
    ) -> Dict[str, Any]:
        system_prompt = (
            "أنت مساعد تعليمي متخصص في شرح تدريبات البرمجة لطلاب منصة QUREO باللغة العربية الواضحة. "
            "لا تقم أبداً بأتمتة اختبارات رسمية أو تخطي قيود الدخول. "
            "قم بتحليل التمرين المرسل واستخراج المتطلبات، واقتراح حل برمجي نظيف، وشرحه خطوة بخطوة. "
            "أرجع النتيجة بصيغة JSON فقط تحتوي على المفاتيح التالية: "
            '{"requirements": "...", "solution_code": "...", "explanation": "..."}'
        )
        user_prompt = (
            f"الفصل: {chapter_number} | الدرس: {lesson_number} | اللغة المفضلة: {language}\n\n"
            f"نص التمرين:\n{question_text}"
        )

        async with httpx.AsyncClient(timeout=35.0) as client:
            resp = await client.post(
                f"{OPENROUTER_BASE_URL}/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                    "X-Title": "QUREO AI Agent Local Assistant",
                },
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    "temperature": 0.2,
                },
            )

        if resp.status_code != 200:
            raise RuntimeError(f"OpenRouter HTTP {resp.status_code}: {resp.text[:240]}")

        body = resp.json()
        content = body["choices"][0]["message"]["content"]
        tokens = int((body.get("usage") or {}).get("total_tokens", 0))

        parsed: Optional[Dict[str, Any]] = None
        json_match = re.search(r"\{[\s\S]*\}", content)
        if json_match:
            try:
                parsed = json.loads(json_match.group(0))
            except Exception:
                parsed = None

        if not parsed:
            parsed = {
                "requirements": "تم استلام تحليل النموذج.",
                "solution_code": "",
                "explanation": content,
            }

        return {
            "requirements": str(parsed.get("requirements", "")),
            "solution_code": str(parsed.get("solution_code", "")),
            "explanation": str(parsed.get("explanation", "")),
            "tokens": tokens,
        }
