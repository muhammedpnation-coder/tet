import asyncio
import importlib.util
import tempfile
import unittest
from pathlib import Path

from backend import database, openrouter_parser, sandbox, secrets_store

HAS_FASTAPI = importlib.util.find_spec("fastapi") is not None
HAS_PYDANTIC = importlib.util.find_spec("pydantic") is not None
HAS_HTTPX = importlib.util.find_spec("httpx") is not None


class TestSecretStorage(unittest.TestCase):
    def test_authenticated_protection_and_tamper_detection(self):
        secret = "sk-or-v1-example-secret-1234567890"
        protected = secrets_store.protect_secret(secret)
        self.assertTrue(
            protected.startswith("dpapi:") or protected.startswith("auth:"),
            f"Unexpected secret prefix: {protected}",
        )
        self.assertNotIn(secret, protected)
        self.assertEqual(secrets_store.unprotect_secret(protected), secret)

        # Tampering with authenticated payload must fail
        if protected.startswith("auth:"):
            tampered = protected[:-2] + ("AA" if not protected.endswith("AA") else "BB")
            with self.assertRaises(Exception):
                secrets_store.unprotect_secret(tampered)

        # Legacy weak XOR prefix must not be accepted
        self.assertEqual(secrets_store.unprotect_secret("enc:abcd"), "")
        self.assertEqual(secrets_store.mask_api_key(secret), "sk-or-...7890")

    def test_gemini_env_key_lookup(self):
        import os

        orig = os.environ.get("GEMINI_API_KEY")
        try:
            os.environ["GEMINI_API_KEY"] = "MY_GEMINI_API_KEY"
            self.assertEqual(secrets_store.get_gemini_api_key(), "")
            os.environ["GEMINI_API_KEY"] = "test-gemini-env-value"
            self.assertEqual(secrets_store.get_gemini_api_key(), "test-gemini-env-value")
        finally:
            if orig is None:
                os.environ.pop("GEMINI_API_KEY", None)
            else:
                os.environ["GEMINI_API_KEY"] = orig


class TestDatabasePersistence(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test_qureo.db"

    def tearDown(self):
        self.tmp.cleanup()

    def test_default_position_and_crash_recovery(self):
        database.init_db(self.db_path)
        state = database.get_full_state(self.db_path)
        self.assertEqual(state["settings"]["startingChapter"], 3)
        self.assertEqual(state["settings"]["startingLesson"], 1)
        self.assertEqual(state["settings"]["browser"], "Google Chrome")
        self.assertEqual(state["settings"]["aiProvider"], "OpenRouter")
        self.assertFalse(state["settings"]["aiConnected"])
        self.assertTrue(state["settings"]["freeModelsOnly"])

        # Simulate unexpected shutdown while running
        with database.get_db(self.db_path) as conn:
            conn.execute(
                "UPDATE agent_state SET status = 'running', extension_connected = 1 WHERE id = 1"
            )
        database.init_db(self.db_path)
        recovered = database.get_full_state(self.db_path)
        self.assertEqual(recovered["agent"]["status"], "paused")
        self.assertFalse(recovered["agent"]["extensionConnected"])

    def test_agent_state_migration_preserves_existing_db(self):
        import sqlite3

        with sqlite3.connect(str(self.db_path)) as conn:
            conn.executescript(
                """
                CREATE TABLE agent_state (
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
                INSERT INTO agent_state (id, status, current_chapter, current_lesson, updated_at)
                VALUES (1, 'paused', 4, 2, '2026-01-01T00:00:00Z');
                """
            )
        database.init_db(self.db_path)
        migrated = database.get_full_state(self.db_path)
        self.assertEqual(migrated["agent"]["currentChapter"], 4)
        self.assertEqual(migrated["agent"]["currentLesson"], 2)
        self.assertFalse(migrated["agent"]["awaitingNextConfirmation"])
        self.assertEqual(migrated["agent"]["detectedLanguage"], "")


class TestOpenRouterParser(unittest.TestCase):
    def test_parses_fenced_json_with_braces_in_explanation(self):
        raw = (
            "إليك التحليل المطلوب:\n"
            "```json\n"
            "{\n"
            '  "requirements": "اطبع مجموع عددين",\n'
            '  "solution_code": "def add(a, b):\\n    return a + b",\n'
            '  "explanation": "نستخدم القوسين { و } في التنسيق {a + b}"\n'
            "}\n"
            "```\n"
            "بالتوفيق!"
        )
        parsed = openrouter_parser.parse_openrouter_content(raw)
        self.assertEqual(parsed["requirements"], "اطبع مجموع عددين")
        self.assertIn("def add(a, b):", parsed["solution_code"])
        self.assertIn("{a + b}", parsed["explanation"])

    def test_fallback_extracts_fenced_code_when_plain_markdown(self):
        raw = "الشرح العام:\n```python\nprint('hello')\n```"
        parsed = openrouter_parser.parse_openrouter_content(raw)
        self.assertEqual(parsed["solution_code"], "print('hello')")
        self.assertIn("الشرح العام", parsed["explanation"])


class TestSandboxDisabled(unittest.TestCase):
    def test_untrusted_execution_is_disabled(self):
        self.assertFalse(sandbox.EXECUTION_ENABLED)

        valid_res = sandbox.inspect_code_syntax("import os\nprint(1 + 2)", "python")
        self.assertFalse(valid_res["executed"])
        self.assertTrue(valid_res["disabled"])
        self.assertTrue(valid_res["syntaxValid"])
        self.assertIsNone(valid_res["passed"])

        invalid_res = sandbox.inspect_code_syntax("def broken(:\n  pass", "python")
        self.assertFalse(invalid_res["executed"])
        self.assertTrue(invalid_res["disabled"])
        self.assertFalse(invalid_res["syntaxValid"])
        self.assertIsNone(invalid_res["passed"])

        js_res = sandbox.inspect_code_syntax("function f() { return 1; }", "javascript")
        self.assertFalse(js_res["executed"])
        self.assertTrue(js_res["syntaxValid"])


@unittest.skipUnless(HAS_PYDANTIC and HAS_HTTPX, "pydantic/httpx not installed in environment")
class TestAgentWorkflowAndSchemas(unittest.TestCase):
    def setUp(self):
        from backend.agent_engine import AgentEngine
        from backend.schemas import is_allowed_qureo_url

        self.AgentEngine = AgentEngine
        self.is_allowed_qureo_url = is_allowed_qureo_url
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test_agent.db"
        database.init_db(self.db_path)

    def tearDown(self):
        self.tmp.cleanup()

    def test_allowed_qureo_urls(self):
        self.assertTrue(self.is_allowed_qureo_url("https://app.qureo.jp/lesson/3"))
        self.assertTrue(self.is_allowed_qureo_url("https://learn.qureo.education/ch3"))
        self.assertFalse(self.is_allowed_qureo_url("https://evil.example.com/qureo.jp"))
        self.assertFalse(self.is_allowed_qureo_url("javascript:alert(1)"))

    def test_control_lifecycle_and_exam_guardrail(self):
        engine = self.AgentEngine(db_path=self.db_path)

        res_start = asyncio.run(engine.control("start"))
        self.assertTrue(res_start["ok"])
        self.assertEqual(res_start["status"], "waiting_for_extension")

        res_pause = asyncio.run(engine.control("pause"))
        self.assertTrue(res_pause["ok"])
        self.assertEqual(res_pause["status"], "paused")

        res_resume = asyncio.run(engine.control("resume"))
        self.assertTrue(res_resume["ok"])

        res_stop = asyncio.run(engine.control("stop"))
        self.assertTrue(res_stop["ok"])
        self.assertEqual(res_stop["status"], "stopped")

        # Exam content must be blocked and trigger exam_detected
        with self.assertRaises(ValueError):
            asyncio.run(
                engine.process_practice(
                    question_text="Official Exam: solve this graded assessment",
                    source_url="https://app.qureo.jp/exam/1",
                )
            )
        blocked_start = asyncio.run(engine.control("start"))
        self.assertFalse(blocked_start["ok"])

        asyncio.run(engine.clear_exam_warning())
        ok_after_clear = asyncio.run(engine.control("start"))
        self.assertTrue(ok_after_clear["ok"])

    def test_practice_persistence_and_openrouter_not_connected(self):
        engine = self.AgentEngine(db_path=self.db_path)
        res = asyncio.run(
            engine.process_practice(
                question_text="اكتب دالة تجمع رقمين وتطبع الناتج.",
                chapter_number=3,
                lesson_number=2,
                code_to_test="print(2 + 3)",
                language="python",
            )
        )
        self.assertEqual(res["aiStatus"], "openrouter_not_connected")
        self.assertIsNone(res["testPassed"])

        state = database.get_full_state(self.db_path)
        self.assertEqual(len(state["questions"]), 1)
        self.assertEqual(state["settings"]["currentChapter"], 3)
        self.assertEqual(state["settings"]["currentLesson"], 2)
        self.assertTrue(state["agent"]["awaitingNextConfirmation"])

        # Confirm next lesson requires user_confirmed=True
        with self.assertRaises(ValueError):
            asyncio.run(engine.confirm_next_lesson(user_confirmed=False))

        # Confirming advances to 3.3 cleanly
        adv = asyncio.run(
            engine.confirm_next_lesson(
                user_confirmed=True,
                chapter_number=3,
                lesson_number=2,
                question_id=res["questionId"],
            )
        )
        self.assertFalse(adv["reachedStoppingChapter"])
        self.assertEqual(adv["nextChapter"], 3)
        self.assertEqual(adv["nextLesson"], 3)

        # Stopping chapter blocks advancing past chapter 3
        with database.get_db(self.db_path) as conn:
            conn.execute("UPDATE settings SET stopping_chapter = 3 WHERE id = 1")
        stop_res = asyncio.run(
            engine.confirm_next_lesson(
                user_confirmed=True,
                chapter_number=3,
                lesson_number=3,
                advance_to_next_chapter=True,
            )
        )
        self.assertTrue(stop_res["reachedStoppingChapter"])
        after_stop = database.get_full_state(self.db_path)
        self.assertEqual(after_stop["agent"]["status"], "stopped")


@unittest.skipUnless(HAS_FASTAPI and HAS_HTTPX, "fastapi/httpx not installed in environment")
class TestFastAPIEndpointsAndWebSockets(unittest.TestCase):
    def setUp(self):
        from fastapi.testclient import TestClient
        from backend.main import app

        self.client = TestClient(app)

    def test_health_state_sandbox_and_ai_guardrails(self):
        r_health = self.client.get("/api/health")
        self.assertEqual(r_health.status_code, 200)
        self.assertEqual(r_health.json()["mode"], "python-fastapi")

        r_state = self.client.get("/api/state")
        self.assertEqual(r_state.status_code, 200)
        self.assertEqual(r_state.json()["settings"]["startingChapter"], 3)

        # Sandbox disables execution
        r_sb = self.client.post("/api/sandbox/test", json={"code": "print(1)", "language": "python"})
        self.assertEqual(r_sb.status_code, 200)
        self.assertFalse(r_sb.json()["executed"])
        self.assertTrue(r_sb.json()["disabled"])

        # Free-model-only rejects paid model
        r_paid = self.client.post(
            "/api/ai/settings",
            json={"selectedModel": "openai/gpt-4o", "freeModelsOnly": True},
        )
        self.assertEqual(r_paid.status_code, 400)

        # Extension rejects non-Qureo domains
        r_ext_bad = self.client.post(
            "/api/extension/message",
            json={
                "type": "extracted_content",
                "tabUrl": "https://example.com/test",
                "questionText": "print(1)",
                "userConfirmed": True,
            },
        )
        self.assertEqual(r_ext_bad.status_code, 403)

    def test_websocket_extension_and_dashboard_bridge(self):
        with self.client.websocket_connect("/ws/dashboard") as ws_dash:
            init_msg = ws_dash.receive_json()
            self.assertEqual(init_msg["type"], "state")

            with self.client.websocket_connect("/ws/extension") as ws_ext:
                ws_ext.send_json(
                    {
                        "type": "hello",
                        "requestId": "req-1",
                        "tabUrl": "https://app.qureo.jp/chapter/3/lesson/1",
                        "tabTitle": "QUREO Practice",
                    }
                )
                reply = ws_ext.receive_json()
                self.assertTrue(reply["ok"])
                self.assertEqual(reply["requestId"], "req-1")
                self.assertTrue(reply["isQureo"])

                # Dashboard receives live state update showing extensionConnected=True
                update = ws_dash.receive_json()
                self.assertEqual(update["type"], "state")
                self.assertTrue(update["data"]["agent"]["extensionConnected"])
