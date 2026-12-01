import re
from typing import Any, Awaitable, Callable, Dict, Optional

from .database import get_db, log_activity, unprotect_secret, utc_now
from .openrouter_client import OpenRouterProvider, is_model_free
from .sandbox import run_restricted_code

EXAM_KEYWORDS = (
    "official exam",
    "final exam",
    "graded assessment",
    "proctored",
    "captcha",
    "اختبار رسمي",
    "امتحان نهائي",
    "تقييم رسمي",
    "اختبار تقييمي",
)


def detect_exam_or_restricted(text: str, url: str = "") -> bool:
    combined = f"{text} {url}".lower()
    return any(kw in combined for kw in EXAM_KEYWORDS)


def extract_basic_requirements(question_text: str) -> str:
    lines = [line.strip() for line in question_text.splitlines() if line.strip()]
    if not lines:
        return "لم يتم العثور على نص واضح للتمرين."
    summary_lines = lines[:4]
    return " • ".join(summary_lines)[:600]


class AgentEngine:
    def __init__(self) -> None:
        self.provider = OpenRouterProvider()
        self.broadcaster: Optional[Callable[[Dict[str, Any]], Awaitable[None]]] = None

    def set_broadcaster(self, fn: Callable[[Dict[str, Any]], Awaitable[None]]) -> None:
        self.broadcaster = fn

    async def emit(self, event_type: str, message: str, details: str = "", level: str = "info") -> None:
        entry = log_activity(event_type, message, details, level)
        if self.broadcaster:
            await self.broadcaster({"type": "activity", "data": entry})

    async def control(self, action: str) -> Dict[str, Any]:
        now = utc_now()
        with get_db() as conn:
            agent = dict(conn.execute("SELECT * FROM agent_state WHERE id = 1").fetchone())

        if action == "start":
            if agent["exam_detected"]:
                return {"ok": False, "message": "تم إيقاف التشغيل لوجود تحذير اختبار رسمي."}
            ext_connected = bool(agent["extension_connected"])
            new_status = "running" if ext_connected else "waiting_for_extension"
            step = (
                "متصل بمتصفح Chrome · في انتظار محتوى الدرس المصرح به"
                if ext_connected
                else "في انتظار اتصال إضافة QUREO Agent Connector في Chrome"
            )
            with get_db() as conn:
                conn.execute(
                    "UPDATE agent_state SET status = ?, current_step = ?, last_error = '', updated_at = ? WHERE id = 1",
                    (new_status, step, now),
                )
            await self.emit("agent_start", step, f"الفصل {agent['current_chapter']} · الدرس {agent['current_lesson']}")
            return {"ok": True, "status": new_status, "step": step}

        if action == "pause":
            with get_db() as conn:
                conn.execute(
                    "UPDATE agent_state SET status = 'paused', current_step = 'تم إيقاف الوكيل مؤقتاً مع حفظ الحالة', updated_at = ? WHERE id = 1",
                    (now,),
                )
            await self.emit("agent_pause", "تم إيقاف الوكيل مؤقتاً", "", "warning")
            return {"ok": True, "status": "paused"}

        if action == "resume":
            with get_db() as conn:
                ext_connected = bool(agent["extension_connected"])
                new_status = "running" if ext_connected else "waiting_for_extension"
                step = (
                    "تم استئناف العمل من آخر موضع محفوظ"
                    if ext_connected
                    else "بانتظار إعادة اتصال إضافة Chrome للاستئناف"
                )
                conn.execute(
                    "UPDATE agent_state SET status = ?, current_step = ?, updated_at = ? WHERE id = 1",
                    (new_status, step, now),
                )
            await self.emit("agent_resume", step)
            return {"ok": True, "status": new_status}

        if action == "stop":
            # Always save state before stopping
            with get_db() as conn:
                conn.execute(
                    """
                    UPDATE settings SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1
                    """,
                    (agent["current_chapter"], agent["current_lesson"], now),
                )
                conn.execute(
                    """
                    UPDATE agent_state SET status = 'stopped', current_step = 'تم حفظ الحالة وإيقاف الوكيل بأمان', updated_at = ? WHERE id = 1
                    """,
                    (now,),
                )
            await self.emit(
                "agent_stop",
                "تم حفظ التقدم وإيقاف الوكيل فوراً",
                f"آخر موضع محفوظ: الفصل {agent['current_chapter']} · الدرس {agent['current_lesson']}",
                "warning",
            )
            return {"ok": True, "status": "stopped"}

        return {"ok": False, "message": "إجراء غير معروف"}

    async def process_practice(
        self,
        question_text: str,
        chapter_number: Optional[int] = None,
        lesson_number: Optional[int] = None,
        source_url: str = "",
        code_to_test: Optional[str] = None,
        language: str = "python",
    ) -> Dict[str, Any]:
        now = utc_now()
        with get_db() as conn:
            settings = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())

        chap = chapter_number or settings["current_chapter"]
        less = lesson_number or settings["current_lesson"]

        if detect_exam_or_restricted(question_text, source_url):
            with get_db() as conn:
                conn.execute(
                    "UPDATE agent_state SET exam_detected = 1, status = 'paused', current_step = 'تم رصد اختبار رسمي — التوقف الإلزامي', updated_at = ? WHERE id = 1",
                    (now,),
                )
            await self.emit(
                "safety_block",
                "تم حظر المعالجة: المحتوى يبدو كاختبار رسمي أو تقييم مُقيّم.",
                source_url,
                "error",
            )
            raise ValueError("لا يُسمح بأتمتة الاختبارات الرسمية أو التقييمات المعتمدة.")

        await self.emit("question_detected", f"تم رصد تمرين تدريبي · الفصل {chap} الدرس {less}")

        requirements = extract_basic_requirements(question_text)
        suggested_solution = code_to_test or ""
        explanation = ""
        ai_status = "openrouter_not_connected"

        raw_key = unprotect_secret(settings["openrouter_api_key"])
        selected_model = settings["selected_model"]
        free_only = bool(settings["free_models_only"])

        if raw_key:
            if free_only and not is_model_free(selected_model):
                ai_status = "paid_model_blocked"
                explanation = (
                    "تم منع استدعاء الذكاء الاصطناعي لأن وضع النماذج المجانية فقط مفعّل "
                    f"والنموذج المحدد ({selected_model}) ليس نموذجاً مجانياً (:free)."
                )
                await self.emit("ai_blocked", explanation, selected_model, "warning")
            elif settings["requests_today"] >= settings["daily_request_limit"]:
                ai_status = "rate_limit_reached"
                explanation = "تم الوصول إلى الحد اليومي المسموح به لطلبات OpenRouter."
                await self.emit("ai_limit", explanation, "", "warning")
            else:
                await self.emit("ai_analysis", f"جاري تحليل التمرين عبر OpenRouter ({selected_model})")
                try:
                    ai_res = await self.provider.analyze_practice(
                        api_key=raw_key,
                        model=selected_model,
                        question_text=question_text,
                        chapter_number=chap,
                        lesson_number=less,
                        language=language,
                    )
                    requirements = ai_res["requirements"] or requirements
                    if not suggested_solution and ai_res["solution_code"]:
                        suggested_solution = ai_res["solution_code"]
                    explanation = ai_res["explanation"]
                    ai_status = "completed"
                    with get_db() as conn:
                        conn.execute(
                            "UPDATE settings SET requests_today = requests_today + 1, tokens_today = tokens_today + ?, ai_connected = 1, updated_at = ? WHERE id = 1",
                            (ai_res.get("tokens", 0), now),
                        )
                    await self.emit("solution_generated", "تم توليد الحل والشرح عبر OpenRouter")
                except Exception as exc:
                    ai_status = "openrouter_error"
                    explanation = f"تعذر الاتصال بـ OpenRouter: {exc}"
                    await self.emit("ai_error", explanation, "", "error")
        else:
            explanation = (
                "مزود الذكاء الاصطناعي (OpenRouter) غير متصل حالياً. "
                "تم استخراج متطلبات التمرين محلياً، ويمكنك ربط مفتاح OpenRouter في صفحة إعدادات الذكاء الاصطناعي لتوليد الحلول والشروحات."
            )

        test_passed: Optional[int] = None
        test_output = ""
        if suggested_solution.strip():
            sandbox_res = run_restricted_code(suggested_solution, language=language)
            test_passed = 1 if sandbox_res["passed"] else 0
            test_output = (sandbox_res["stdout"] or sandbox_res["stderr"] or "اكتمل التنفيذ بدون مخرجات.").strip()
            await self.emit(
                "code_test",
                "نتيجة اختبار الكود المقيد: " + ("نجاح" if sandbox_res["passed"] else "فشل"),
                test_output[:200],
                "success" if sandbox_res["passed"] else "warning",
            )

        with get_db() as conn:
            cur = conn.execute(
                """
                INSERT INTO question_history (
                    chapter_number, lesson_number, source_url, question_text,
                    extracted_requirements, suggested_solution, language,
                    explanation, test_passed, test_output, ai_provider_status,
                    status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    chap,
                    less,
                    source_url,
                    question_text,
                    requirements,
                    suggested_solution,
                    language,
                    explanation,
                    test_passed,
                    test_output,
                    ai_status,
                    "tested" if test_passed is not None else "analyzed",
                    now,
                ),
            )
            qid = cur.lastrowid
            conn.execute(
                """
                INSERT OR IGNORE INTO chapters (chapter_number, title, is_custom_title, status, created_at)
                VALUES (?, NULL, 0, 'in_progress', ?)
                """,
                (chap, now),
            )
            conn.execute(
                """
                INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
                VALUES (?, ?, NULL, ?, 'in_progress', 1, ?)
                ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET
                    source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE lessons.source_url END,
                    updated_at = excluded.updated_at
                """,
                (chap, less, source_url, now),
            )
            conn.execute(
                "UPDATE agent_state SET current_step = ?, current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1",
                ("تم حفظ نتيجة التمرين في قاعدة البيانات", chap, less, now),
            )

        await self.emit("progress_saved", f"تم حفظ التمرين رقم {qid} في SQLite")
        return {"questionId": qid, "aiStatus": ai_status, "testPassed": None if test_passed is None else bool(test_passed)}
