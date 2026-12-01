import ast
from typing import Any, Dict

# Execution of untrusted generated code is intentionally disabled until a
# dedicated OS-level isolated container / sandbox environment is available.
# Static AST/regex checks alone do NOT provide secure isolation.
EXECUTION_ENABLED = False


def inspect_code_syntax(code: str, language: str = "python") -> Dict[str, Any]:
    if not code or not code.strip():
        return {
            "executed": False,
            "disabled": True,
            "syntaxValid": False,
            "passed": None,
            "stdout": "",
            "stderr": "الكود فارغ.",
            "exitCode": None,
            "timedOut": False,
            "reason": "empty_code",
        }

    if len(code) > 12000:
        return {
            "executed": False,
            "disabled": True,
            "syntaxValid": False,
            "passed": None,
            "stdout": "",
            "stderr": "حجم الكود يتجاوز الحد الأقصى المسموح به (12000 حرف).",
            "exitCode": None,
            "timedOut": False,
            "reason": "code_too_large",
        }

    syntax_valid = True
    syntax_message = "فحص الصياغة السطحي ناجح."

    if language == "python":
        try:
            ast.parse(code)
            syntax_message = "صياغة Python سليمة (تم التحقق عبر ast.parse دون تنفيذ)."
        except SyntaxError as exc:
            syntax_valid = False
            syntax_message = f"خطأ في بناء جملة Python: {exc.msg} (السطر {exc.lineno})."
    elif language == "javascript":
        # Lightweight bracket balance check only; full JS parsing requires a JS runtime
        pairs = {"(": ")", "[": "]", "{": "}"}
        stack = []
        for ch in code:
            if ch in pairs:
                stack.append(pairs[ch])
            elif ch in pairs.values():
                if not stack or stack.pop() != ch:
                    syntax_valid = False
                    syntax_message = "عدم تطابق في الأقواس في كود JavaScript."
                    break
        if syntax_valid and stack:
            syntax_valid = False
            syntax_message = "أقواس غير مغلقة في كود JavaScript."
        elif syntax_valid:
            syntax_message = "فحص الأقواس الأساسي لـ JavaScript سليم (دون تنفيذ)."
    else:
        return {
            "executed": False,
            "disabled": True,
            "syntaxValid": False,
            "passed": None,
            "stdout": "",
            "stderr": "لغة غير مدعومة.",
            "exitCode": None,
            "timedOut": False,
            "reason": "unsupported_language",
        }

    disabled_notice = (
        "تم تعطيل التنفيذ التلقائي للأكواد غير الموثوقة لعدم توفر بيئة عزل حقيقية على مستوى النظام. "
        "المرشحات النصية لا تكفي لعزل الأكواد بأمان. اختبر الكود يدوياً داخل بيئة QUREO أو حاوية معزولة."
    )

    return {
        "executed": False,
        "disabled": True,
        "syntaxValid": syntax_valid,
        "passed": None,
        "stdout": syntax_message if syntax_valid else "",
        "stderr": disabled_notice if syntax_valid else f"{syntax_message}\n{disabled_notice}",
        "exitCode": None,
        "timedOut": False,
        "reason": "execution_disabled_no_secure_isolation",
    }
