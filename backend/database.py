import base64
import hashlib
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

DB_PATH = Path(__file__).resolve().parent.parent / "qureo_agent.db"
KEY_SECRET_FILE = Path(__file__).resolve().parent.parent / ".local_secret.key"


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _get_machine_cipher_key() -> bytes:
    """Derive a local symmetric key for obfuscating stored OpenRouter keys at rest."""
    env_secret = os.environ.get("QUREO_LOCAL_SECRET")
    if env_secret:
        return hashlib.sha256(env_secret.encode("utf-8")).digest()
    if not KEY_SECRET_FILE.exists():
        KEY_SECRET_FILE.write_bytes(os.urandom(32))
        try:
            os.chmod(KEY_SECRET_FILE, 0o600)
        except OSError:
            pass
    return hashlib.sha256(KEY_SECRET_FILE.read_bytes()).digest()


def protect_secret(plaintext: str) -> str:
    if not plaintext:
        return ""
    key = _get_machine_cipher_key()
    raw = plaintext.encode("utf-8")
    xored = bytes(b ^ key[i % len(key)] for i, b in enumerate(raw))
    return "enc:" + base64.urlsafe_b64encode(xored).decode("ascii")


def unprotect_secret(stored: Optional[str]) -> str:
    if not stored:
        return ""
    if not stored.startswith("enc:"):
        return stored
    key = _get_machine_cipher_key()
    data = base64.urlsafe_b64decode(stored[4:].encode("ascii"))
    raw = bytes(b ^ key[i % len(key)] for i, b in enumerate(data))
    return raw.decode("utf-8")


def mask_api_key(plaintext: str) -> str:
    if not plaintext:
        return ""
    if len(plaintext) <= 10:
        return "*" * len(plaintext)
    return f"{plaintext[:6]}...{plaintext[-4:]}"


@contextmanager
def get_db():
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    now = utc_now()
    with get_db() as conn:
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
                daily_request_limit INTEGER NOT NULL DEFAULT 50,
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
                      'meta-llama/llama-3.3-70b-instruct:free', 1, 50, 0, 0, ?, ?)
            """,
            (today, now),
        )

        conn.execute(
            """
            INSERT OR IGNORE INTO agent_state (
                id, status, current_step, current_chapter, current_lesson,
                extension_connected, extension_paused, active_tab_url,
                active_tab_title, active_tab_is_qureo, exam_detected,
                last_error, updated_at
            ) VALUES (1, 'idle', 'في انتظار بدء الوكيل', 3, 1, 0, 0, '', '', 0, 0, '', ?)
            """,
            (now,),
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


def log_activity(event_type: str, message: str, details: str = "", level: str = "info") -> Dict[str, Any]:
    now = utc_now()
    with get_db() as conn:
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


def get_full_state() -> Dict[str, Any]:
    with get_db() as conn:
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

        raw_key = unprotect_secret(s["openrouter_api_key"])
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
                "apiKeyMasked": mask_api_key(raw_key),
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
                "lastError": a["last_error"],
                "updatedAt": a["updated_at"],
            },
            "chapters": chapters,
            "lessons": lessons,
            "questions": questions,
            "completedActivities": completed,
            "activityLogs": logs,
        }
