import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict

from .secrets_store import (
    get_gemini_api_key,
    get_storage_backend_name,
    mask_api_key,
    protect_secret,
    unprotect_secret,
)

DB_PATH = Path(__file__).resolve().parent.parent / "qureo_agent.db"


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def get_db(db_path: Path = DB_PATH):
    conn = sqlite3.connect(str(db_path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db(db_path: Path = DB_PATH) -> None:
    now = utc_now()
    with get_db(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                starting_chapter INTEGER NOT NULL DEFAULT 3,
                stopping_chapter INTEGER,
                starting_lesson INTEGER NOT NULL DEFAULT 1,
                current_chapter INTEGER NOT NULL DEFAULT 3,
                current_lesson INTEGER NOT NULL DEFAULT 1,
                browser TEXT NOT NULL DEFAULT 'Google Chrome',
                ai_provider TEXT NOT NULL DEFAULT 'OpenRouter',
                ai_connected INTEGER NOT NULL DEFAULT 0,
                openrouter_api_key TEXT NOT NULL DEFAULT '',
                selected_model TEXT NOT NULL DEFAULT 'meta-llama/llama-3.3-70b-instruct:free',
                free_models_only INTEGER NOT NULL DEFAULT 1,
                daily_request_limit INTEGER NOT NULL DEFAULT 0,
                requests_today INTEGER NOT NULL DEFAULT 0,
                tokens_today INTEGER NOT NULL DEFAULT 0,
                last_usage_date TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS agent_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                status TEXT NOT NULL DEFAULT 'idle',
                current_step TEXT NOT NULL DEFAULT 'في انتظار بدء الوكيل',
                current_chapter INTEGER NOT NULL DEFAULT 3,
                current_lesson INTEGER NOT NULL DEFAULT 1,
                extension_connected INTEGER NOT NULL DEFAULT 0,
                extension_paused INTEGER NOT NULL DEFAULT 0,
                active_tab_url TEXT NOT NULL DEFAULT '',
                active_tab_title TEXT NOT NULL DEFAULT '',
                active_tab_is_qureo INTEGER NOT NULL DEFAULT 0,
                exam_detected INTEGER NOT NULL DEFAULT 0,
                detected_language TEXT NOT NULL DEFAULT '',
                awaiting_next_confirmation INTEGER NOT NULL DEFAULT 0,
                pending_next_url TEXT NOT NULL DEFAULT '',
                pending_next_label TEXT NOT NULL DEFAULT '',
                last_question_id INTEGER,
                last_error TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chapters (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chapter_number INTEGER NOT NULL UNIQUE,
                title TEXT,
                is_custom_title INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'pending',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS lessons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chapter_number INTEGER NOT NULL,
                lesson_number INTEGER NOT NULL,
                title TEXT,
                source_url TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                last_position INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                UNIQUE(chapter_number, lesson_number)
            );

            CREATE TABLE IF NOT EXISTS question_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chapter_number INTEGER NOT NULL,
                lesson_number INTEGER NOT NULL,
                source_url TEXT NOT NULL DEFAULT '',
                question_text TEXT NOT NULL,
                extracted_requirements TEXT NOT NULL DEFAULT '',
                suggested_solution TEXT NOT NULL DEFAULT '',
                language TEXT NOT NULL DEFAULT 'python',
                explanation TEXT NOT NULL DEFAULT '',
                test_passed INTEGER,
                test_output TEXT NOT NULL DEFAULT '',
                ai_provider_status TEXT NOT NULL DEFAULT 'openrouter_not_connected',
                status TEXT NOT NULL DEFAULT 'analyzed',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS completed_activities (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chapter_number INTEGER NOT NULL,
                lesson_number INTEGER NOT NULL,
                question_id INTEGER,
                summary TEXT NOT NULL DEFAULT '',
                completed_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS activity_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_type TEXT NOT NULL,
                message TEXT NOT NULL,
                details TEXT NOT NULL DEFAULT '',
                level TEXT NOT NULL DEFAULT 'info',
                created_at TEXT NOT NULL
            );
            """
        )

        today = now[:10]
        conn.execute(
            """
            INSERT OR IGNORE INTO settings (
                id, starting_chapter, stopping_chapter, starting_lesson,
                current_chapter, current_lesson, browser, ai_provider,
                ai_connected, openrouter_api_key, selected_model,
                free_models_only, daily_request_limit, requests_today,
                tokens_today, last_usage_date, updated_at
            ) VALUES (1, 3, NULL, 1, 3, 1, 'Google Chrome', 'OpenRouter', 0, '',
                      'meta-llama/llama-3.3-70b-instruct:free', 1, 0, 0, 0, ?, ?)
            """,
            (today, now),
        )

        # Safe schema migration for existing qureo_agent.db files
        existing_cols = {
            row["name"] for row in conn.execute("PRAGMA table_info(agent_state)").fetchall()
        }
        migrations = [
            ("detected_language", "TEXT NOT NULL DEFAULT ''"),
            ("awaiting_next_confirmation", "INTEGER NOT NULL DEFAULT 0"),
            ("pending_next_url", "TEXT NOT NULL DEFAULT ''"),
            ("pending_next_label", "TEXT NOT NULL DEFAULT ''"),
            ("last_question_id", "INTEGER"),
        ]
        for col_name, col_def in migrations:
            if col_name not in existing_cols:
                conn.execute(f"ALTER TABLE agent_state ADD COLUMN {col_name} {col_def}")

        conn.execute(
            """
            INSERT OR IGNORE INTO agent_state (
                id, status, current_step, current_chapter, current_lesson,
                extension_connected, extension_paused, active_tab_url,
                active_tab_title, active_tab_is_qureo, exam_detected,
                detected_language, awaiting_next_confirmation,
                pending_next_url, pending_next_label, last_question_id,
                last_error, updated_at
            ) VALUES (1, 'idle', 'في انتظار بدء الوكيل', 3, 1, 0, 0, '', '', 0, 0, '', 0, '', '', NULL, '', ?)
            """,
            (now,),
        )

        # Recover cleanly if previous session exited while status was 'running'
        conn.execute(
            """
            UPDATE agent_state
            SET status = 'paused',
                extension_connected = 0,
                current_step = 'تمت استعادة الحالة بعد إعادة التشغيل — جاهز للاستئناف',
                updated_at = ?
            WHERE id = 1 AND status IN ('running', 'waiting_for_extension')
            """,
            (now,),
        )

        # Clear stale extension connection flag on clean startup
        conn.execute(
            "UPDATE agent_state SET extension_connected = 0 WHERE id = 1"
        )

        conn.execute(
            """
            INSERT OR IGNORE INTO chapters (chapter_number, title, is_custom_title, status, created_at)
            VALUES (3, NULL, 0, 'in_progress', ?)
            """,
            (now,),
        )

        conn.execute(
            """
            INSERT OR IGNORE INTO lessons (
                chapter_number, lesson_number, title, source_url, status, last_position, updated_at
            ) VALUES (3, 1, NULL, '', 'in_progress', 1, ?)
            """,
            (now,),
        )


def log_activity(
    event_type: str,
    message: str,
    details: str = "",
    level: str = "info",
    db_path: Path = DB_PATH,
) -> Dict[str, Any]:
    now = utc_now()
    with get_db(db_path) as conn:
        cur = conn.execute(
            """
            INSERT INTO activity_logs (event_type, message, details, level, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (event_type, message, details, level, now),
        )
        return {
            "id": cur.lastrowid,
            "eventType": event_type,
            "message": message,
            "details": details,
            "level": level,
            "createdAt": now,
        }


def get_full_state(db_path: Path = DB_PATH) -> Dict[str, Any]:
    with get_db(db_path) as conn:
        s = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())
        a = dict(conn.execute("SELECT * FROM agent_state WHERE id = 1").fetchone())
        today = utc_now()[:10]
        if s["last_usage_date"] != today:
            conn.execute(
                "UPDATE settings SET requests_today = 0, tokens_today = 0, last_usage_date = ? WHERE id = 1",
                (today,),
            )
            s["requests_today"] = 0
            s["tokens_today"] = 0

        try:
            raw_key = unprotect_secret(s["openrouter_api_key"])
        except Exception:
            raw_key = ""

        chapters = [
            {
                "id": r["id"],
                "chapterNumber": r["chapter_number"],
                "title": r["title"],
                "isCustomTitle": bool(r["is_custom_title"]),
                "status": r["status"],
                "createdAt": r["created_at"],
            }
            for r in conn.execute("SELECT * FROM chapters ORDER BY chapter_number ASC").fetchall()
        ]
        lessons = [
            {
                "id": r["id"],
                "chapterNumber": r["chapter_number"],
                "lessonNumber": r["lesson_number"],
                "title": r["title"],
                "sourceUrl": r["source_url"],
                "status": r["status"],
                "lastPosition": bool(r["last_position"]),
                "updatedAt": r["updated_at"],
            }
            for r in conn.execute(
                "SELECT * FROM lessons ORDER BY chapter_number ASC, lesson_number ASC"
            ).fetchall()
        ]
        questions = [
            {
                "id": r["id"],
                "chapterNumber": r["chapter_number"],
                "lessonNumber": r["lesson_number"],
                "sourceUrl": r["source_url"],
                "questionText": r["question_text"],
                "extractedRequirements": r["extracted_requirements"],
                "suggestedSolution": r["suggested_solution"],
                "language": r["language"],
                "explanation": r["explanation"],
                "testPassed": None if r["test_passed"] is None else bool(r["test_passed"]),
                "testOutput": r["test_output"],
                "aiProviderStatus": r["ai_provider_status"],
                "status": r["status"],
                "createdAt": r["created_at"],
            }
            for r in conn.execute("SELECT * FROM question_history ORDER BY id DESC LIMIT 100").fetchall()
        ]
        completed = [
            {
                "id": r["id"],
                "chapterNumber": r["chapter_number"],
                "lessonNumber": r["lesson_number"],
                "questionId": r["question_id"],
                "summary": r["summary"],
                "completedAt": r["completed_at"],
            }
            for r in conn.execute("SELECT * FROM completed_activities ORDER BY id DESC LIMIT 100").fetchall()
        ]
        logs = [
            {
                "id": r["id"],
                "eventType": r["event_type"],
                "message": r["message"],
                "details": r["details"],
                "level": r["level"],
                "createdAt": r["created_at"],
            }
            for r in conn.execute("SELECT * FROM activity_logs ORDER BY id DESC LIMIT 80").fetchall()
        ]

        return {
            "settings": {
                "startingChapter": s["starting_chapter"],
                "stoppingChapter": s["stopping_chapter"],
                "startingLesson": s["starting_lesson"],
                "currentChapter": s["current_chapter"],
                "currentLesson": s["current_lesson"],
                "browser": s["browser"],
                "aiProvider": s["ai_provider"],
                "aiConnected": bool(s["ai_connected"]),
                "hasApiKey": bool(raw_key),
                "hasGeminiEnvKey": bool(get_gemini_api_key()),
                "apiKeyMasked": mask_api_key(raw_key),
                "secretStorageMode": get_storage_backend_name(),
                "selectedModel": s["selected_model"],
                "freeModelsOnly": bool(s["free_models_only"]),
                "dailyRequestLimit": s["daily_request_limit"],
                "requestsToday": s["requests_today"],
                "tokensToday": s["tokens_today"],
            },
            "agent": {
                "status": a["status"],
                "currentStep": a["current_step"],
                "currentChapter": a["current_chapter"],
                "currentLesson": a["current_lesson"],
                "extensionConnected": bool(a["extension_connected"]),
                "extensionPaused": bool(a["extension_paused"]),
                "activeTabUrl": a["active_tab_url"],
                "activeTabTitle": a["active_tab_title"],
                "activeTabIsQureo": bool(a["active_tab_is_qureo"]),
                "examDetected": bool(a["exam_detected"]),
                "detectedLanguage": a["detected_language"] or "",
                "awaitingNextConfirmation": bool(a["awaiting_next_confirmation"]),
                "pendingNextUrl": a["pending_next_url"] or "",
                "pendingNextLabel": a["pending_next_label"] or "",
                "lastQuestionId": a["last_question_id"],
                "lastError": a["last_error"],
                "updatedAt": a["updated_at"],
            },
            "chapters": chapters,
            "lessons": lessons,
            "questions": questions,
            "completedActivities": completed,
            "activityLogs": logs,
        }
