from pathlib import Path
from typing import List

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .agent_engine import AgentEngine, detect_exam_or_restricted
from .database import (
    get_db,
    get_full_state,
    init_db,
    log_activity,
    protect_secret,
    unprotect_secret,
    utc_now,
)
from .openrouter_client import OpenRouterProvider, is_model_free
from .sandbox import run_restricted_code
from .schemas import (
    AISettingsRequest,
    AgentControlRequest,
    ChapterCreateRequest,
    ExtensionMessage,
    LessonCompleteRequest,
    LessonCreateRequest,
    PositionUpdateRequest,
    PracticeAnalyzeRequest,
    SandboxTestRequest,
    is_allowed_qureo_url,
)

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


@app.get("/api/health")
async def health():
    return {"status": "ok", "mode": "python-fastapi", "db": "sqlite", "time": utc_now()}


@app.get("/api/state")
async def get_state():
    return get_full_state()


@app.post("/api/agent/control")
async def control_agent(req: AgentControlRequest):
    result = await agent_engine.control(req.action)
    await ws_manager.send_to_extensions({"type": "agent_control", "action": req.action})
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
            ON CONFLICT(chapter_number, lesson_number) DO UPDATE SET status = 'completed', updated_at = excluded.updated_at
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
            language=req.language,
        )
        await ws_manager.broadcast_state()
        return {"ok": True, "result": res, "state": get_full_state()}
    except ValueError as exc:
        await ws_manager.broadcast_state()
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/sandbox/test")
async def test_sandbox(req: SandboxTestRequest):
    res = run_restricted_code(req.code, language=req.language, stdin_data=req.stdin)
    log_activity(
        "sandbox_test",
        f"اختبار كود ({req.language}): " + ("نجاح" if res["passed"] else "فشل"),
        (res["stdout"] or res["stderr"])[:180],
        "success" if res["passed"] else "warning",
    )
    await ws_manager.broadcast_state()
    return res


@app.post("/api/ai/settings")
async def update_ai_settings(req: AISettingsRequest):
    now = utc_now()
    with get_db() as conn:
        current = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())
        free_only = bool(current["free_models_only"]) if req.freeModelsOnly is None else req.freeModelsOnly
        model = (req.selectedModel or current["selected_model"]).strip()

        if free_only and not is_model_free(model):
            raise HTTPException(
                status_code=400,
                detail="وضع النماذج المجانية فقط مفعّل. يجب اختيار نموذج مجاني ينتهي بـ :free.",
            )

        stored_key = current["openrouter_api_key"]
        ai_connected = current["ai_connected"]
        if req.clearApiKey:
            stored_key = ""
            ai_connected = 0
        elif req.apiKey is not None and req.apiKey.strip():
            stored_key = protect_secret(req.apiKey.strip())
            ai_connected = 0  # Require explicit connection test

        limit = req.dailyRequestLimit or current["daily_request_limit"]
        conn.execute(
            """
            UPDATE settings SET
                openrouter_api_key = ?,
                selected_model = ?,
                free_models_only = ?,
                daily_request_limit = ?,
                ai_connected = ?,
                updated_at = ?
            WHERE id = 1
            """,
            (stored_key, model, 1 if free_only else 0, limit, ai_connected, now),
        )
    log_activity("ai_settings", "تم تحديث إعدادات OpenRouter بأمان على الخادم")
    await ws_manager.broadcast_state()
    return get_full_state()


@app.post("/api/ai/test")
async def test_ai_connection():
    now = utc_now()
    with get_db() as conn:
        s = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())
    raw_key = unprotect_secret(s["openrouter_api_key"])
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
async def get_ai_models(freeOnly: bool = True):
    models = await openrouter.list_models(free_only=freeOnly)
    return {"models": models}


async def _handle_extension_message(msg: ExtensionMessage) -> dict:
    now = utc_now()
    tab_url = msg.tabUrl or ""
    is_qureo = is_allowed_qureo_url(tab_url)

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
                    updated_at = ?
                WHERE id = 1
                """,
                (
                    tab_url,
                    msg.tabTitle or "",
                    1 if is_qureo else 0,
                    1 if msg.isExamWarning else 0,
                    now,
                ),
            )
            if msg.lessonTitle and msg.chapterNumber and msg.lessonNumber:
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
        return {"ok": True, "isQureo": is_qureo}

    if msg.type == "pause":
        with get_db() as conn:
            conn.execute(
                "UPDATE agent_state SET extension_paused = 1, status = 'paused', current_step = 'تم الإيقاف المؤقت من إضافة Chrome', updated_at = ? WHERE id = 1",
                (now,),
            )
        log_activity("extension_pause", "تم إيقاف الجسر مؤقتاً من إضافة المتصفح", "", "warning")
        await ws_manager.broadcast_state()
        return {"ok": True}

    if msg.type == "resume":
        with get_db() as conn:
            conn.execute(
                "UPDATE agent_state SET extension_paused = 0, updated_at = ? WHERE id = 1",
                (now,),
            )
        log_activity("extension_resume", "تم استئناف الجسر من إضافة المتصفح")
        await ws_manager.broadcast_state()
        return {"ok": True}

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
        result = await agent_engine.process_practice(
            question_text=text,
            chapter_number=msg.chapterNumber,
            lesson_number=msg.lessonNumber,
            source_url=tab_url,
        )
        await ws_manager.broadcast_state()
        return {"ok": True, "result": result}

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
            await websocket.receive_text()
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
            msg = ExtensionMessage.model_validate(raw)
            reply = await _handle_extension_message(msg)
            await websocket.send_json(reply)
    except WebSocketDisconnect:
        if websocket in ws_manager.extensions:
            ws_manager.extensions.remove(websocket)
        with get_db() as conn:
            conn.execute(
                "UPDATE agent_state SET extension_connected = 0, updated_at = ? WHERE id = 1",
                (utc_now(),),
            )
        await ws_manager.broadcast_state()
    except Exception as exc:
        await websocket.send_json({"ok": False, "error": str(exc)})
        await websocket.close()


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
