from pathlib import Path
from typing import List

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from .agent_engine import AgentEngine, detect_exam_or_restricted
from .database import (
    get_db,
    get_full_state,
    init_db,
    log_activity,
    utc_now,
)
from .gemini_client import DEFAULT_GEMINI_MODEL, GeminiProvider, is_valid_gemini_model
from .openrouter_client import OpenRouterProvider, is_model_free
from .sandbox import inspect_code_syntax
from .schemas import (
    AISettingsRequest,
    AgentControlRequest,
    ChapterCreateRequest,
    ConfirmNextRequest,
    ExtensionMessage,
    LessonCompleteRequest,
    LessonCreateRequest,
    PositionUpdateRequest,
    PracticeAnalyzeRequest,
    SandboxTestRequest,
    is_allowed_qureo_url,
)
from .secrets_store import get_gemini_api_key, protect_secret, unprotect_secret

init_db()

app = FastAPI(title="QUREO AI Agent Local Bridge", version="1.0.0")

# Strictly localhost + Chrome extension origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:8000",
        "http://localhost:8000",
        "http://127.0.0.1:3000",
        "http://localhost:3000",
    ],
    allow_origin_regex=r"^chrome-extension://[a-z]{32}$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
)


class ConnectionManager:
    def __init__(self) -> None:
        self.dashboards: List[WebSocket] = []
        self.extensions: List[WebSocket] = []

    async def broadcast_dashboards(self, payload: dict) -> None:
        dead = []
        for ws in self.dashboards:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            if ws in self.dashboards:
                self.dashboards.remove(ws)

    async def broadcast_state(self) -> None:
        await self.broadcast_dashboards({"type": "state", "data": get_full_state()})

    async def send_to_extensions(self, payload: dict) -> None:
        dead = []
        for ws in self.extensions:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            if ws in self.extensions:
                self.extensions.remove(ws)


ws_manager = ConnectionManager()
agent_engine = AgentEngine()
agent_engine.set_broadcaster(ws_manager.broadcast_dashboards)
openrouter = OpenRouterProvider()
gemini_provider = GeminiProvider()


@app.get("/api/health")
async def health():
    return {"status": "ok", "mode": "python-fastapi", "db": "sqlite", "time": utc_now()}


@app.get("/api/state")
async def get_state():
    return get_full_state()


def _build_extension_sync_payload() -> dict:
    full = get_full_state()
    a = full["agent"]
    return {
        "type": "state_sync",
        "agentStatus": a["status"],
        "currentStep": a["currentStep"],
        "currentChapter": a["currentChapter"],
        "currentLesson": a["currentLesson"],
        "extensionPaused": a["extensionPaused"],
        "awaitingNextConfirmation": a["awaitingNextConfirmation"],
        "pendingNextUrl": a["pendingNextUrl"],
        "pendingNextLabel": a["pendingNextLabel"],
    }


@app.post("/api/agent/control")
async def control_agent(req: AgentControlRequest):
    result = await agent_engine.control(req.action)
    if not result.get("ok"):
        await ws_manager.broadcast_state()
        raise HTTPException(status_code=400, detail=result.get("message", "تعذر تنفيذ الإجراء."))
    sync_payload = _build_extension_sync_payload()
    sync_payload["type"] = "agent_control"
    sync_payload["action"] = req.action
    await ws_manager.send_to_extensions(sync_payload)
    await ws_manager.broadcast_state()
    return {"result": result, "state": get_full_state()}


@app.post("/api/agent/clear-exam-warning")
async def clear_exam_warning():
    result = await agent_engine.clear_exam_warning()
    await ws_manager.send_to_extensions(_build_extension_sync_payload())
    await ws_manager.broadcast_state()
    return {"result": result, "state": get_full_state()}


@app.post("/api/position")
async def update_position(req: PositionUpdateRequest):
    now = utc_now()
    if req.stoppingChapter is not None and req.stoppingChapter < req.startingChapter:
        raise HTTPException(status_code=400, detail="فصل التوقف يجب أن يكون أكبر من أو يساوي فصل البداية.")
    with get_db() as conn:
        conn.execute(
            """
            UPDATE settings SET
                starting_chapter = ?,
                stopping_chapter = ?,
                starting_lesson = ?,
                current_chapter = ?,
                current_lesson = ?,
                updated_at = ?
            WHERE id = 1
            """,
            (
                req.startingChapter,
                req.stoppingChapter,
                req.startingLesson,
                req.currentChapter,
                req.currentLesson,
                now,
            ),
        )
        conn.execute(
            "UPDATE agent_state SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1",
            (req.currentChapter, req.currentLesson, now),
        )
        conn.execute("UPDATE lessons SET last_position = 0")
        conn.execute(
            """
            INSERT OR IGNORE INTO chapters (chapter_number, title, is_custom_title, status, created_at)
            VALUES (?, NULL, 0, 'in_progress', ?)
            """,
            (req.currentChapter, now),
        )
        conn.execute(
            """
            INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
            VALUES (?, ?, NULL, '', 'in_progress', 1, ?)
            ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET last_position = 1, updated_at = excluded.updated_at
            """,
            (req.currentChapter, req.currentLesson, now),
        )
    log_activity(
        "position_updated",
        f"تم تحديث الموضع إلى الفصل {req.currentChapter} · الدرس {req.currentLesson}",
    )
    await ws_manager.send_to_extensions(_build_extension_sync_payload())
    await ws_manager.broadcast_state()
    return get_full_state()


@app.post("/api/chapters")
async def upsert_chapter(req: ChapterCreateRequest):
    now = utc_now()
    clean_title = req.title.strip() if req.title and req.title.strip() else None
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO chapters (chapter_number, title, is_custom_title, status, created_at)
            VALUES (?, ?, ?, 'pending', ?)
            ON CONFLICT(chapter_number) DO UPDATE SET
                title = COALESCE(excluded.title, chapters.title),
                is_custom_title = CASE WHEN excluded.title IS NOT NULL THEN 1 ELSE chapters.is_custom_title END
            """,
            (req.chapterNumber, clean_title, 1 if clean_title else 0, now),
        )
    log_activity("chapter_saved", f"تم حفظ الفصل رقم {req.chapterNumber}")
    await ws_manager.broadcast_state()
    return get_full_state()


@app.post("/api/lessons")
async def upsert_lesson(req: LessonCreateRequest):
    now = utc_now()
    clean_title = req.title.strip() if req.title and req.title.strip() else None
    with get_db() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO chapters (chapter_number, title, is_custom_title, status, created_at) VALUES (?, NULL, 0, 'pending', ?)",
            (req.chapterNumber, now),
        )
        conn.execute(
            """
            INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
            VALUES (?, ?, ?, '', ?, 0, ?)
            ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET
                title = COALESCE(excluded.title, lessons.title),
                status = excluded.status,
                updated_at = excluded.updated_at
            """,
            (req.chapterNumber, req.lessonNumber, clean_title, req.status, now),
        )
    await ws_manager.broadcast_state()
    return get_full_state()


@app.post("/api/lessons/complete")
async def complete_lesson(req: LessonCompleteRequest):
    now = utc_now()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
            VALUES (?, ?, NULL, '', 'completed', 0, ?)
            ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET status = 'completed', last_position = 0, updated_at = excluded.updated_at
            """,
            (req.chapterNumber, req.lessonNumber, now),
        )
        conn.execute(
            """
            INSERT INTO completed_activities (chapter_number, lesson_number, question_id, summary, completed_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                req.chapterNumber,
                req.lessonNumber,
                req.questionId,
                req.summary or f"إتمام تدريب الفصل {req.chapterNumber} الدرس {req.lessonNumber}",
                now,
            ),
        )
        next_lesson = req.lessonNumber + 1
        conn.execute(
            """
            INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
            VALUES (?, ?, NULL, '', 'in_progress', 1, ?)
            ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET last_position = 1, updated_at = excluded.updated_at
            """,
            (req.chapterNumber, next_lesson, now),
        )
        conn.execute(
            "UPDATE settings SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1",
            (req.chapterNumber, next_lesson, now),
        )
        conn.execute(
            "UPDATE agent_state SET current_chapter = ?, current_lesson = ?, updated_at = ? WHERE id = 1",
            (req.chapterNumber, next_lesson, now),
        )
    log_activity(
        "lesson_completed",
        f"تم تسجيل إتمام الفصل {req.chapterNumber} · الدرس {req.lessonNumber}",
    )
    await ws_manager.broadcast_state()
    return get_full_state()


@app.post("/api/practice/analyze")
async def analyze_practice(req: PracticeAnalyzeRequest):
    try:
        res = await agent_engine.process_practice(
            question_text=req.questionText,
            chapter_number=req.chapterNumber,
            lesson_number=req.lessonNumber,
            source_url=req.sourceUrl,
            code_to_test=req.codeToTest,
            editor_code=req.editorCode,
            language=req.language,
            next_lesson_url=req.nextLessonUrl,
            next_lesson_label=req.nextLessonLabel,
            from_extension=False,
        )
        await ws_manager.send_to_extensions(_build_extension_sync_payload())
        await ws_manager.broadcast_state()
        return {"ok": True, "result": res, "state": get_full_state()}
    except ValueError as exc:
        await ws_manager.broadcast_state()
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/practice/confirm-next")
async def confirm_next_lesson(req: ConfirmNextRequest):
    try:
        res = await agent_engine.confirm_next_lesson(
            user_confirmed=req.userConfirmed,
            chapter_number=req.chapterNumber,
            lesson_number=req.lessonNumber,
            question_id=req.questionId,
            summary=req.summary,
            next_lesson_url=req.nextLessonUrl,
            advance_to_next_chapter=req.advanceToNextChapter,
        )
        await ws_manager.send_to_extensions(_build_extension_sync_payload())
        await ws_manager.broadcast_state()
        return {"ok": True, "result": res, "state": get_full_state()}
    except ValueError as exc:
        await ws_manager.broadcast_state()
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/sandbox/test")
async def test_sandbox(req: SandboxTestRequest):
    res = inspect_code_syntax(req.code, language=req.language)
    log_activity(
        "syntax_checked",
        f"فحص صياغة ({req.language}): "
        + ("سليم — التنفيذ التلقائي معطّل" if res["syntaxValid"] else "خطأ في الصياغة"),
        "",
        "info" if res["syntaxValid"] else "warning",
    )
    await ws_manager.broadcast_state()
    return res


@app.post("/api/ai/settings")
async def update_ai_settings(req: AISettingsRequest):
    now = utc_now()
    with get_db() as conn:
        current = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())
        provider = req.aiProvider or current["ai_provider"] or "OpenRouter"
        free_only = bool(current["free_models_only"]) if req.freeModelsOnly is None else req.freeModelsOnly

        if req.selectedModel and req.selectedModel.strip():
            model = req.selectedModel.strip()
        elif provider == "Google Gemini" and not is_valid_gemini_model(current["selected_model"]):
            model = DEFAULT_GEMINI_MODEL
        elif provider == "OpenRouter" and is_valid_gemini_model(current["selected_model"]):
            model = "meta-llama/llama-3.3-70b-instruct:free"
        else:
            model = current["selected_model"]

        if provider == "OpenRouter" and free_only and not is_model_free(model):
            raise HTTPException(
                status_code=400,
                detail="وضع النماذج المجانية فقط مفعّل. يجب اختيار نموذج مجاني ينتهي بـ :free.",
            )
        if provider == "Google Gemini" and not is_valid_gemini_model(model):
            raise HTTPException(
                status_code=400,
                detail="اسم نموذج Google Gemini غير صالح أو متوقف.",
            )

        stored_key = current["openrouter_api_key"]
        ai_connected = current["ai_connected"]
        if req.aiProvider and req.aiProvider != current["ai_provider"]:
            ai_connected = 0
        if req.clearApiKey:
            stored_key = ""
            ai_connected = 0
        elif req.apiKey is not None and req.apiKey.strip():
            stored_key = protect_secret(req.apiKey.strip())
            ai_connected = 0

        limit = 0 if req.dailyRequestLimit is None else req.dailyRequestLimit
        conn.execute(
            """
            UPDATE settings SET
                ai_provider = ?,
                openrouter_api_key = ?,
                selected_model = ?,
                free_models_only = ?,
                daily_request_limit = ?,
                ai_connected = ?,
                updated_at = ?
            WHERE id = 1
            """,
            (provider, stored_key, model, 1 if free_only else 0, limit, ai_connected, now),
        )
    log_activity("ai_settings", f"تم تحديث إعدادات مزود الذكاء الاصطناعي ({provider})")
    await ws_manager.broadcast_state()
    return get_full_state()


@app.post("/api/ai/test")
async def test_ai_connection():
    now = utc_now()
    with get_db() as conn:
        s = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())

    provider = s.get("ai_provider") or "OpenRouter"
    if provider == "Google Gemini":
        res = await gemini_provider.test_connection(get_gemini_api_key())
    else:
        try:
            raw_key = unprotect_secret(s["openrouter_api_key"])
        except Exception:
            raw_key = ""
        res = await openrouter.test_connection(raw_key)

    with get_db() as conn:
        conn.execute(
            "UPDATE settings SET ai_connected = ?, updated_at = ? WHERE id = 1",
            (1 if res["connected"] else 0, now),
        )
    log_activity(
        "ai_test",
        res["message"],
        res.get("label", ""),
        "success" if res["connected"] else "warning",
    )
    await ws_manager.broadcast_state()
    return {"test": res, "state": get_full_state()}


@app.get("/api/ai/models")
async def get_ai_models(freeOnly: bool = True, provider: str = "OpenRouter"):
    if provider == "Google Gemini":
        models = await gemini_provider.list_models(free_only=freeOnly, api_key=get_gemini_api_key())
        return {"models": models}
    models = await openrouter.list_models(free_only=freeOnly)
    return {"models": models}


async def _handle_extension_message(msg: ExtensionMessage) -> dict:
    now = utc_now()
    tab_url = msg.tabUrl or ""
    is_qureo = is_allowed_qureo_url(tab_url)
    safe_next_url = (
        msg.nextLessonUrl
        if msg.nextLessonUrl
        and is_allowed_qureo_url(msg.nextLessonUrl)
        and not detect_exam_or_restricted(msg.nextLessonLabel or "", msg.nextLessonUrl)
        else ""
    )

    if msg.type in ("hello", "heartbeat", "tab_update"):
        with get_db() as conn:
            conn.execute(
                """
                UPDATE agent_state SET
                    extension_connected = 1,
                    active_tab_url = ?,
                    active_tab_title = ?,
                    active_tab_is_qureo = ?,
                    exam_detected = ?,
                    detected_language = CASE WHEN ? != '' THEN ? ELSE detected_language END,
                    pending_next_url = CASE WHEN ? != '' THEN ? ELSE pending_next_url END,
                    pending_next_label = CASE WHEN ? != '' THEN ? ELSE pending_next_label END,
                    updated_at = ?
                WHERE id = 1
                """,
                (
                    tab_url,
                    msg.tabTitle or "",
                    1 if is_qureo else 0,
                    1 if msg.isExamWarning else 0,
                    msg.detectedLanguage or "",
                    msg.detectedLanguage or "",
                    safe_next_url,
                    safe_next_url,
                    (msg.nextLessonLabel or "").strip(),
                    (msg.nextLessonLabel or "").strip(),
                    now,
                ),
            )
            if msg.lessonTitle and msg.chapterNumber and msg.lessonNumber and is_qureo:
                conn.execute(
                    """
                    INSERT INTO lessons (chapter_number, lesson_number, title, source_url, status, last_position, updated_at)
                    VALUES (?, ?, ?, ?, 'in_progress', 1, ?)
                    ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET
                        title = excluded.title,
                        source_url = excluded.source_url,
                        updated_at = excluded.updated_at
                    """,
                    (msg.chapterNumber, msg.lessonNumber, msg.lessonTitle, tab_url, now),
                )
        if msg.type == "hello":
            log_activity("chrome_connected", "تم الاتصال بإضافة QUREO Agent Connector في Chrome")
        if msg.isExamWarning:
            log_activity("safety_warning", "رصد صفحة اختبار محتملة في المتصفح — الوضع مقيد", tab_url, "warning")
        await ws_manager.broadcast_state()
        sync = _build_extension_sync_payload()
        return {"ok": True, "isQureo": is_qureo, **sync}

    if msg.type == "pause":
        with get_db() as conn:
            conn.execute(
                "UPDATE agent_state SET extension_paused = 1, status = 'paused', current_step = 'تم الإيقاف المؤقت من إضافة Chrome', updated_at = ? WHERE id = 1",
                (now,),
            )
        log_activity("extension_pause", "تم إيقاف الجسر مؤقتاً من إضافة المتصفح", "", "warning")
        await ws_manager.broadcast_state()
        return {"ok": True, **_build_extension_sync_payload()}

    if msg.type == "resume":
        with get_db() as conn:
            conn.execute(
                "UPDATE agent_state SET extension_paused = 0, status = 'running', current_step = 'تم استئناف الجسر من إضافة Chrome', updated_at = ? WHERE id = 1",
                (now,),
            )
        log_activity("extension_resume", "تم استئناف الجسر من إضافة المتصفح")
        await ws_manager.broadcast_state()
        return {"ok": True, **_build_extension_sync_payload()}

    if msg.type == "disconnect":
        with get_db() as conn:
            conn.execute(
                "UPDATE agent_state SET extension_connected = 0, active_tab_is_qureo = 0, updated_at = ? WHERE id = 1",
                (now,),
            )
        log_activity("chrome_disconnected", "تم قطع اتصال إضافة Chrome", "", "warning")
        await ws_manager.broadcast_state()
        return {"ok": True}

    if msg.type == "extracted_content":
        if not is_qureo:
            raise HTTPException(status_code=403, detail="يُسمح فقط باستقبال محتوى التدريبات من نطاقات QUREO المصرح بها.")
        if not msg.userConfirmed:
            raise HTTPException(status_code=400, detail="يلزم تأكيد المستخدم قبل إرسال محتوى الصفحة.")
        if msg.isExamWarning or detect_exam_or_restricted(msg.questionText or "", tab_url):
            raise HTTPException(status_code=403, detail="تم رفض المعالجة: لا يُسمح بأتمتة الاختبارات الرسمية.")
        text = (msg.questionText or msg.lessonText or "").strip()
        if not text:
            raise HTTPException(status_code=400, detail="المحتوى المستخرج فارغ.")
        try:
            result = await agent_engine.process_practice(
                question_text=text,
                chapter_number=msg.chapterNumber,
                lesson_number=msg.lessonNumber,
                source_url=tab_url,
                editor_code=msg.editorCode,
                language=msg.detectedLanguage or "python",
                next_lesson_url=safe_next_url or None,
                next_lesson_label=msg.nextLessonLabel,
                from_extension=True,
            )
        except ValueError as exc:
            await ws_manager.broadcast_state()
            raise HTTPException(status_code=400, detail=str(exc))
        await ws_manager.broadcast_state()
        return {"ok": True, "result": result, **_build_extension_sync_payload()}

    return {"ok": True}


@app.post("/api/extension/message")
async def extension_http_bridge(msg: ExtensionMessage):
    return await _handle_extension_message(msg)


@app.websocket("/ws/dashboard")
async def ws_dashboard(websocket: WebSocket):
    await websocket.accept()
    ws_manager.dashboards.append(websocket)
    await websocket.send_json({"type": "state", "data": get_full_state()})
    try:
        while True:
            text = await websocket.receive_text()
            if text == "ping":
                await websocket.send_json({"type": "pong"})
            elif text == "sync":
                await websocket.send_json({"type": "state", "data": get_full_state()})
    except WebSocketDisconnect:
        if websocket in ws_manager.dashboards:
            ws_manager.dashboards.remove(websocket)


@app.websocket("/ws/extension")
async def ws_extension(websocket: WebSocket):
    await websocket.accept()
    ws_manager.extensions.append(websocket)
    try:
        while True:
            raw = await websocket.receive_json()
            req_id = raw.get("requestId") if isinstance(raw, dict) else None
            try:
                msg = ExtensionMessage.model_validate(raw)
                reply = await _handle_extension_message(msg)
                if req_id is not None:
                    reply["requestId"] = req_id
                await websocket.send_json(reply)
            except HTTPException as exc:
                await websocket.send_json({"ok": False, "requestId": req_id, "error": exc.detail})
            except ValidationError as exc:
                await websocket.send_json({"ok": False, "requestId": req_id, "error": str(exc)})
    except WebSocketDisconnect:
        if websocket in ws_manager.extensions:
            ws_manager.extensions.remove(websocket)
        with get_db() as conn:
            conn.execute(
                "UPDATE agent_state SET extension_connected = 0, active_tab_is_qureo = 0, updated_at = ? WHERE id = 1",
                (utc_now(),),
            )
        await ws_manager.broadcast_state()


# Serve built frontend dist/ when running locally on Windows
DIST_DIR = Path(__file__).resolve().parent.parent / "dist"
if DIST_DIR.exists():
    assets_dir = DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path.startswith("api/") or full_path.startswith("ws/"):
            raise HTTPException(status_code=404)
        candidate = (DIST_DIR / full_path).resolve()
        if candidate.is_file() and str(candidate).startswith(str(DIST_DIR.resolve())):
            return FileResponse(str(candidate))
        return FileResponse(str(DIST_DIR / "index.html"))
