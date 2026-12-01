from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, Optional

from .database import DB_PATH, get_db, log_activity, utc_now
from .gemini_client import DEFAULT_GEMINI_MODEL, GeminiProvider, is_valid_gemini_model
from .openrouter_client import OpenRouterProvider, is_model_free
from .sandbox import inspect_code_syntax
from .schemas import is_allowed_qureo_url
from .secrets_store import get_gemini_api_key, unprotect_secret

EXAM_KEYWORDS = (
    "official exam",
    "final exam",
    "graded assessment",
    "proctored",
    "captcha",
    "/exam",
    "/assessment",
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
    def __init__(self, db_path: Path = DB_PATH) -> None:
        self.db_path = db_path
        self.provider = OpenRouterProvider()
        self.gemini_provider = GeminiProvider()
        self.broadcaster: Optional[Callable[[Dict[str, Any]], Awaitable[None]]] = None

    def set_broadcaster(self, fn: Callable[[Dict[str, Any]], Awaitable[None]]) -> None:
        self.broadcaster = fn

    async def emit(self, event_type: str, message: str, details: str = "", level: str = "info") -> None:
        entry = log_activity(event_type, message, details, level, db_path=self.db_path)
        if self.broadcaster:
            await self.broadcaster({"type": "activity", "data": entry})

    async def control(self, action: str) -> Dict[str, Any]:
        now = utc_now()
        with get_db(self.db_path) as conn:
            agent = dict(conn.execute("SELECT * FROM agent_state WHERE id = 1").fetchone())
            settings = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())

        if action == "start":
            if agent["exam_detected"]:
                return {
                    "ok": False,
                    "message": "تم حظر التشغيل لوجود تحذير اختبار رسمي. غادر صفحة الاختبار وامسح التحذير أولاً.",
                }
            if settings["stopping_chapter"] is not None and agent["current_chapter"] > settings["stopping_chapter"]:
                return {
                    "ok": False,
                    "message": f"تم الوصول إلى فصل التوقف المحدد ({settings['stopping_chapter']}).",
                }
            ext_connected = bool(agent["extension_connected"])
            new_status = "running" if ext_connected else "waiting_for_extension"
            step = (
                "متصل بمتصفح Chrome · جاهز لاستقبال التمرين المصرح به من الإضافة"
                if ext_connected
                else "في انتظار اتصال إضافة QUREO Agent Connector في Chrome على المنفذ 8000"
            )
            with get_db(self.db_path) as conn:
                conn.execute(
                    "UPDATE agent_state SET status = ?, extension_paused = 0, current_step = ?, last_error = '', updated_at = ? WHERE id = 1",
                    (new_status, step, now),
                )
            await self.emit("agent_start", step, f"الفصل {agent['current_chapter']} · الدرس {agent['current_lesson']}")
            return {"ok": True, "status": new_status, "step": step}

        if action == "pause":
            with get_db(self.db_path) as conn:
                conn.execute(
                    """
                    UPDATE agent_state
                    SET status = 'paused',
                        extension_paused = 1,
                        current_step = 'تم إيقاف المساعد مؤقتاً مع حفظ الموضع',
                        updated_at = ?
                    WHERE id = 1
                    """,
                    (now,),
                )
                conn.execute(
                    "UPDATE settings SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1",
                    (agent["current_chapter"], agent["current_lesson"], now),
                )
            await self.emit("agent_pause", "تم إيقاف المساعد مؤقتاً وحفظ الموضع", "", "warning")
            return {"ok": True, "status": "paused"}

        if action == "resume":
            if agent["exam_detected"]:
                return {
                    "ok": False,
                    "message": "لا يمكن الاستئناف أثناء وجود تحذير اختبار رسمي نشط.",
                }
            resumed_ch = settings["current_chapter"]
            resumed_ls = settings["current_lesson"]
            if settings["stopping_chapter"] is not None and resumed_ch > settings["stopping_chapter"]:
                return {
                    "ok": False,
                    "message": f"تم بلوغ فصل التوقف المحدد ({settings['stopping_chapter']}). حدّث فصل التوقف للمتابعة.",
                }
            ext_connected = bool(agent["extension_connected"])
            new_status = "running" if ext_connected else "waiting_for_extension"
            step = (
                f"تم استئناف العمل من آخر موضع محفوظ (الفصل {resumed_ch} · الدرس {resumed_ls})"
                if ext_connected
                else f"تمت تهيئة الاستئناف (ف{resumed_ch} د{resumed_ls}) · بانتظار إعادة اتصال Chrome"
            )
            with get_db(self.db_path) as conn:
                conn.execute(
                    """
                    UPDATE agent_state
                    SET status = ?,
                        extension_paused = 0,
                        current_chapter = ?,
                        current_lesson = ?,
                        current_step = ?,
                        updated_at = ?
                    WHERE id = 1
                    """,
                    (new_status, resumed_ch, resumed_ls, step, now),
                )
            await self.emit("agent_resume", step)
            return {"ok": True, "status": new_status, "step": step}

        if action == "stop":
            with get_db(self.db_path) as conn:
                conn.execute(
                    "UPDATE settings SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1",
                    (agent["current_chapter"], agent["current_lesson"], now),
                )
                conn.execute(
                    """
                    UPDATE agent_state
                    SET status = 'stopped',
                        extension_paused = 1,
                        current_step = 'تم حفظ الحالة وتنفيذ الإيقاف الفوري بأمان',
                        updated_at = ?
                    WHERE id = 1
                    """,
                    (now,),
                )
            await self.emit(
                "agent_stop",
                "تم حفظ التقدم وتنفيذ الإيقاف الفوري",
                f"آخر موضع محفوظ: الفصل {agent['current_chapter']} · الدرس {agent['current_lesson']}",
                "warning",
            )
            return {"ok": True, "status": "stopped"}

        return {"ok": False, "message": "إجراء غير معروف"}

    async def clear_exam_warning(self) -> Dict[str, Any]:
        now = utc_now()
        with get_db(self.db_path) as conn:
            conn.execute(
                "UPDATE agent_state SET exam_detected = 0, last_error = '', current_step = 'تم مسح تنبيه الاختبار يدوياً — المساعد متوقف مؤقتاً', status = 'paused', updated_at = ? WHERE id = 1",
                (now,),
            )
        await self.emit("safety_cleared", "تم مسح تنبيه الاختبار يدوياً بعد مغادرة صفحة التقييم", "", "info")
        return {"ok": True}

    async def process_practice(
        self,
        question_text: str,
        chapter_number: Optional[int] = None,
        lesson_number: Optional[int] = None,
        source_url: str = "",
        code_to_test: Optional[str] = None,
        editor_code: Optional[str] = None,
        language: str = "python",
        next_lesson_url: Optional[str] = None,
        next_lesson_label: Optional[str] = None,
        from_extension: bool = False,
    ) -> Dict[str, Any]:
        now = utc_now()
        with get_db(self.db_path) as conn:
            settings = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())
            agent = dict(conn.execute("SELECT * FROM agent_state WHERE id = 1").fetchone())

        if from_extension and agent["status"] in ("paused", "stopped"):
            raise ValueError("المساعد متوقف حالياً. اضغط استئناف أو تشغيل قبل إرسال تمرين من الإضافة.")

        chap = chapter_number or settings["current_chapter"]
        less = lesson_number or settings["current_lesson"]

        if settings["stopping_chapter"] is not None and chap > settings["stopping_chapter"]:
            with get_db(self.db_path) as conn:
                conn.execute(
                    "UPDATE agent_state SET status = 'stopped', extension_paused = 1, awaiting_next_confirmation = 0, current_step = 'تم الوصول إلى فصل التوقف المحدد وحفظ التقدم', updated_at = ? WHERE id = 1",
                    (now,),
                )
            await self.emit(
                "stopping_chapter_reached",
                f"تم التوقف لبلوغ فصل التوقف المحدد ({settings['stopping_chapter']}).",
                "",
                "warning",
            )
            raise ValueError(f"تجاوز الفصل ({chap}) حد فصل التوقف المحدد ({settings['stopping_chapter']}).")

        if detect_exam_or_restricted(question_text, source_url):
            with get_db(self.db_path) as conn:
                conn.execute(
                    "UPDATE agent_state SET exam_detected = 1, status = 'paused', extension_paused = 1, awaiting_next_confirmation = 0, current_step = 'تم رصد اختبار رسمي — التوقف الإلزامي', updated_at = ? WHERE id = 1",
                    (now,),
                )
            await self.emit(
                "safety_block",
                "تم حظر المعالجة: المحتوى يبدو كاختبار رسمي أو تقييم مُقيّم.",
                source_url,
                "error",
            )
            raise ValueError("لا يُسمح بأتمتة الاختبارات الرسمية أو التقييمات المعتمدة.")

        await self.emit("question_detected", f"تم رصد تمرين تدريبي · الفصل {chap} الدرس {less} ({language})")

        requirements = extract_basic_requirements(question_text)
        visible_editor = (editor_code or code_to_test or "").strip()
        suggested_solution = visible_editor
        explanation = ""
        ai_status = "openrouter_not_connected"

        try:
            raw_key = unprotect_secret(settings["openrouter_api_key"])
        except Exception:
            raw_key = ""

        selected_model = settings["selected_model"]
        free_only = bool(settings["free_models_only"])
        active_provider = settings.get("ai_provider") or "OpenRouter"

        if active_provider == "Google Gemini":
            gemini_key = get_gemini_api_key()
            gemini_model = selected_model if is_valid_gemini_model(selected_model) else DEFAULT_GEMINI_MODEL
            if not gemini_key:
                ai_status = "gemini_not_configured"
                explanation = (
                    "مزود Google Gemini محدد حالياً ولكن لم يتم العثور على GEMINI_API_KEY في متغيرات البيئة أو ملف .env. "
                    "أضف المفتاح في البيئة المحلية أو لوحة الأسرار ثم اختبر الاتصال."
                )
            else:
                await self.emit("ai_analysis", f"جاري تحليل التمرين عبر Google Gemini ({gemini_model})")
                try:
                    ai_res = await self.gemini_provider.analyze_practice(
                        api_key=gemini_key,
                        model=gemini_model,
                        question_text=question_text,
                        chapter_number=chap,
                        lesson_number=less,
                        language=language,
                        editor_code=visible_editor,
                    )
                    requirements = ai_res["requirements"] or requirements
                    if ai_res["solution_code"]:
                        suggested_solution = ai_res["solution_code"]
                    explanation = ai_res["explanation"]
                    ai_status = "completed"
                    with get_db(self.db_path) as conn:
                        conn.execute(
                            "UPDATE settings SET requests_today = requests_today + 1, tokens_today = tokens_today + ?, ai_connected = 1, updated_at = ? WHERE id = 1",
                            (ai_res.get("tokens", 0), now),
                        )
                    await self.emit("solution_generated", "تم توليد الحل والشرح عبر Google Gemini")
                except Exception as exc:
                    ai_status = "gemini_error"
                    explanation = f"تعذر الاتصال بـ Google Gemini API: {exc}"
                    await self.emit("ai_error", explanation, "", "error")
        elif raw_key:
            if free_only and not is_model_free(selected_model):
                ai_status = "paid_model_blocked"
                explanation = (
                    "تم منع استدعاء الذكاء الاصطناعي لأن وضع النماذج المجانية فقط مفعّل "
                    f"والنموذج المحدد ({selected_model}) ليس نموذجاً مجانياً (:free)."
                )
                await self.emit("ai_blocked", explanation, selected_model, "warning")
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
                        editor_code=visible_editor,
                    )
                    requirements = ai_res["requirements"] or requirements
                    if ai_res["solution_code"]:
                        suggested_solution = ai_res["solution_code"]
                    explanation = ai_res["explanation"]
                    ai_status = "completed"
                    with get_db(self.db_path) as conn:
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
                "تم استخراج متطلبات التمرين محلياً، ويمكنك ربط OpenRouter أو التبديل إلى Google Gemini في صفحة إعدادات الذكاء الاصطناعي."
            )

        test_passed: Optional[int] = None
        test_output = ""
        if suggested_solution:
            syntax_res = inspect_code_syntax(suggested_solution, language=language)
            # Keep test_passed = None because execution of untrusted code is disabled
            test_passed = None
            test_output = (syntax_res["stdout"] or syntax_res["stderr"]).strip()
            await self.emit(
                "syntax_checked",
                "تم فحص صياغة الكود (التنفيذ التلقائي معطّل لعدم توفر بيئة عزل آمنة)",
                test_output[:200],
                "info" if syntax_res["syntaxValid"] else "warning",
            )

        safe_next_url = ""
        safe_next_label = ""
        if next_lesson_url and is_allowed_qureo_url(next_lesson_url) and not detect_exam_or_restricted(next_lesson_label or "", next_lesson_url):
            safe_next_url = next_lesson_url
            safe_next_label = (next_lesson_label or "").strip()[:160]

        with get_db(self.db_path) as conn:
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
                    "analyzed",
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
            conn.execute("UPDATE lessons SET last_position = 0")
            conn.execute(
                """
                INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
                VALUES (?, ?, NULL, ?, 'in_progress', 1, ?)
                ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET
                    source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE lessons.source_url END,
                    last_position = 1,
                    updated_at = excluded.updated_at
                """,
                (chap, less, source_url, now),
            )
            conn.execute(
                "UPDATE settings SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1",
                (chap, less, now),
            )
            conn.execute(
                """
                UPDATE agent_state
                SET current_step = ?,
                    current_chapter = ?,
                    current_lesson = ?,
                    detected_language = ?,
                    awaiting_next_confirmation = 1,
                    pending_next_url = ?,
                    pending_next_label = ?,
                    last_question_id = ?,
                    updated_at = ?
                WHERE id = 1
                """,
                (
                    "تم تحليل التمرين وحفظه · بانتظار تأكيدك قبل الانتقال إلى الدرس التالي",
                    chap,
                    less,
                    language,
                    safe_next_url,
                    safe_next_label,
                    qid,
                    now,
                ),
            )

        await self.emit("progress_saved", f"تم حفظ التمرين رقم {qid} وتحديث آخر موضع في SQLite")
        return {"questionId": qid, "aiStatus": ai_status, "testPassed": None}

    async def confirm_next_lesson(
        self,
        user_confirmed: bool,
        chapter_number: Optional[int] = None,
        lesson_number: Optional[int] = None,
        question_id: Optional[int] = None,
        summary: str = "",
        next_lesson_url: Optional[str] = None,
        advance_to_next_chapter: bool = False,
    ) -> Dict[str, Any]:
        if not user_confirmed:
            raise ValueError("يلزم تأكيد المستخدم الصريح قبل إتمام الدرس والانتقال إلى الدرس التالي.")

        now = utc_now()
        with get_db(self.db_path) as conn:
            settings = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())
            agent = dict(conn.execute("SELECT * FROM agent_state WHERE id = 1").fetchone())

        if agent["exam_detected"]:
            raise ValueError("تم حظر المتابعة لوجود تحذير اختبار رسمي نشط.")

        chap = chapter_number or agent["current_chapter"] or settings["current_chapter"]
        less = lesson_number or agent["current_lesson"] or settings["current_lesson"]
        qid = question_id or agent.get("last_question_id")

        next_chap = chap + 1 if advance_to_next_chapter else chap
        next_less = 1 if advance_to_next_chapter else less + 1

        stopping_ch = settings["stopping_chapter"]
        reached_stopping = stopping_ch is not None and next_chap > stopping_ch

        with get_db(self.db_path) as conn:
            conn.execute(
                """
                INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
                VALUES (?, ?, NULL, '', 'completed', 0, ?)
                ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET
                    status = 'completed',
                    last_position = 0,
                    updated_at = excluded.updated_at
                """,
                (chap, less, now),
            )
            conn.execute(
                """
                INSERT INTO completed_activities (chapter_number, lesson_number, question_id, summary, completed_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    chap,
                    less,
                    qid,
                    summary.strip() or f"إتمام تدريب الفصل {chap} الدرس {less} بتأكيد المستخدم",
                    now,
                ),
            )

            if reached_stopping:
                conn.execute(
                    """
                    UPDATE agent_state
                    SET status = 'stopped',
                        extension_paused = 1,
                        awaiting_next_confirmation = 0,
                        pending_next_url = '',
                        pending_next_label = '',
                        current_step = ?,
                        updated_at = ?
                    WHERE id = 1
                    """,
                    (f"تم إكمال الفصل {chap} والتوقف عند حد الفصل المحدد ({stopping_ch})", now),
                )
            else:
                conn.execute(
                    "INSERT OR IGNORE INTO chapters (chapter_number, title, is_custom_title, status, created_at) VALUES (?, NULL, 0, 'in_progress', ?)",
                    (next_chap, now),
                )
                conn.execute("UPDATE lessons SET last_position = 0")
                conn.execute(
                    """
                    INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
                    VALUES (?, ?, NULL, ?, 'in_progress', 1, ?)
                    ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET
                        last_position = 1,
                        updated_at = excluded.updated_at
                    """,
                    (
                        next_chap,
                        next_less,
                        next_lesson_url if next_lesson_url and is_allowed_qureo_url(next_lesson_url) else "",
                        now,
                    ),
                )
                conn.execute(
                    "UPDATE settings SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1",
                    (next_chap, next_less, now),
                )
                conn.execute(
                    """
                    UPDATE agent_state
                    SET current_chapter = ?,
                        current_lesson = ?,
                        awaiting_next_confirmation = 0,
                        pending_next_url = '',
                        pending_next_label = '',
                        current_step = ?,
                        updated_at = ?
                    WHERE id = 1
                    """,
                    (next_chap, next_less, f"تم تأكيد الانتقال إلى الفصل {next_chap} · الدرس {next_less}", now),
                )

        if reached_stopping:
            await self.emit(
                "stopping_chapter_reached",
                f"تم تسجيل إتمام ف{chap} د{less} والتوقف لبلوغ فصل التوقف ({stopping_ch})",
                "",
                "warning",
            )
            return {
                "ok": True,
                "reachedStoppingChapter": True,
                "completedChapter": chap,
                "completedLesson": less,
                "nextChapter": chap,
                "nextLesson": less,
            }

        await self.emit(
            "lesson_completed",
            f"تم تأكيد إتمام ف{chap} د{less} والانتقال إلى الفصل {next_chap} · الدرس {next_less}",
            "",
            "success",
        )
        return {
            "ok": True,
            "reachedStoppingChapter": False,
            "completedChapter": chap,
            "completedLesson": less,
            "nextChapter": next_chap,
            "nextLesson": next_less,
        }
