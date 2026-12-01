import ast
import os
import re
import shutil
import subprocess
import sys
import tempfile
from typing import Any, Dict, Optional

FORBIDDEN_PYTHON_MODULES = {
    "os",
    "sys",
    "subprocess",
    "socket",
    "shutil",
    "pathlib",
    "http",
    "urllib",
    "requests",
    "httpx",
    "ctypes",
    "multiprocessing",
    "threading",
    "importlib",
    "pty",
    "fcntl",
    "signal",
}

FORBIDDEN_PYTHON_CALLS = {
    "eval",
    "exec",
    "compile",
    "__import__",
    "open",
    "breakpoint",
}

FORBIDDEN_JS_PATTERNS = [
    r"\brequire\s*\(",
    r"\bimport\s+",
    r"\bprocess\b",
    r"\bchild_process\b",
    r"\bfs\b",
    r"\bfetch\s*\(",
    r"\beval\s*\(",
    r"\bFunction\s*\(",
    r"\bglobalThis\b",
]


def _validate_python_ast(code: str) -> Optional[str]:
    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        return f"خطأ في بناء الجملة (SyntaxError): {exc.msg} في السطر {exc.lineno}"

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root in FORBIDDEN_PYTHON_MODULES:
                    return f"تم حظر استيراد الوحدة '{root}' في بيئة الاختبار المقيدة."
        elif isinstance(node, ast.ImportFrom):
            root = (node.module or "").split(".")[0]
            if root in FORBIDDEN_PYTHON_MODULES:
                return f"تم حظر استيراد الوحدة '{root}' في بيئة الاختبار المقيدة."
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in FORBIDDEN_PYTHON_CALLS:
                return f"تم حظر استدعاء الدالة '{node.func.id}' في بيئة الاختبار المقيدة."
    return None


def _validate_js(code: str) -> Optional[str]:
    for pattern in FORBIDDEN_JS_PATTERNS:
        if re.search(pattern, code):
            return "تم حظر تعبير غير مسموح به في بيئة اختبار JavaScript المقيدة."
    return None


def _apply_posix_limits():
    try:
        import resource

        resource.setrlimit(resource.RLIMIT_CPU, (3, 3))
        resource.setrlimit(resource.RLIMIT_AS, (256 * 1024 * 1024, 256 * 1024 * 1024))
    except Exception:
        pass


def run_restricted_code(code: str, language: str = "python", stdin_data: str = "") -> Dict[str, Any]:
    if len(code) > 12000:
        return {
            "passed": False,
            "stdout": "",
            "stderr": "حجم الكود يتجاوز الحد الأقصى المسموح به (12000 حرف).",
            "exitCode": -1,
            "timedOut": False,
        }

    if language == "python":
        violation = _validate_python_ast(code)
        if violation:
            return {
                "passed": False,
                "stdout": "",
                "stderr": violation,
                "exitCode": -1,
                "timedOut": False,
            }
    elif language == "javascript":
        violation = _validate_js(code)
        if violation:
            return {
                "passed": False,
                "stdout": "",
                "stderr": violation,
                "exitCode": -1,
                "timedOut": False,
            }
    else:
        return {
            "passed": False,
            "stdout": "",
            "stderr": "لغة غير مدعومة في البيئة المقيدة.",
            "exitCode": -1,
            "timedOut": False,
        }

    tmp_dir = tempfile.mkdtemp(prefix="qureo_sandbox_")
    try:
        clean_env = {
            "PATH": os.environ.get("PATH", ""),
            "PYTHONIOENCODING": "utf-8",
            "PYTHONDONTWRITEBYTECODE": "1",
        }
        if language == "python":
            target = os.path.join(tmp_dir, "practice.py")
            with open(target, "w", encoding="utf-8") as f:
                f.write(code)
            cmd = [sys.executable, "-I", "-B", target]
        else:
            node_bin = shutil.which("node")
            if not node_bin:
                return {
                    "passed": False,
                    "stdout": "",
                    "stderr": "لم يتم العثور على Node.js على النظام لاختبار كود JavaScript.",
                    "exitCode": -1,
                    "timedOut": False,
                }
            target = os.path.join(tmp_dir, "practice.mjs")
            with open(target, "w", encoding="utf-8") as f:
                f.write(code)
            cmd = [node_bin, "--disallow-code-generation-from-strings", target]

        preexec = _apply_posix_limits if os.name == "posix" else None
        proc = subprocess.run(
            cmd,
            input=stdin_data,
            capture_output=True,
            text=True,
            timeout=3,
            cwd=tmp_dir,
            env=clean_env,
            preexec_fn=preexec,
        )
        stdout = (proc.stdout or "")[:4000]
        stderr = (proc.stderr or "")[:4000]
        return {
            "passed": proc.returncode == 0,
            "stdout": stdout,
            "stderr": stderr,
            "exitCode": proc.returncode,
            "timedOut": False,
        }
    except subprocess.TimeoutExpired:
        return {
            "passed": False,
            "stdout": "",
            "stderr": "انتهت مهلة التنفيذ (3 ثوانٍ كحد أقصى).",
            "exitCode": -1,
            "timedOut": True,
        }
    except Exception as exc:
        return {
            "passed": False,
            "stdout": "",
            "stderr": f"تعذر تشغيل بيئة الاختبار: {exc}",
            "exitCode": -1,
            "timedOut": False,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
