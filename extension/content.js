(() => {
  const EXAM_TERMS = [
    "official exam",
    "final exam",
    "graded assessment",
    "proctored",
    "اختبار رسمي",
    "امتحان نهائي",
    "تقييم رسمي",
    "اختبار تقييمي"
  ];

  const EXAM_URL_PATTERNS = [
    "/exam",
    "/final-exam",
    "/graded",
    "/assessment",
    "/proctored",
    "/official-test"
  ];

  const PRACTICE_URL_PATTERNS = [
    "/lesson",
    "/chapter",
    "/practice",
    "/exercise",
    "/stage",
    "/step",
    "/learn",
    "/drill"
  ];

  let lastOverlayState = {
    connected: false,
    paused: false,
    agentStatus: "idle",
    currentChapter: 3,
    currentLesson: 1,
    detectedLanguage: "",
    examWarning: false,
    lastActivity: "جاهز للاتصال المحلي",
    awaitingNextConfirmation: false
  };
  let overlayCollapsed = false;

  function detectExamPage(text, url) {
    const lowerText = (text || "").toLowerCase();
    const lowerUrl = (url || window.location.href || "").toLowerCase();
    if (EXAM_URL_PATTERNS.some((pattern) => lowerUrl.includes(pattern))) {
      return true;
    }
    return EXAM_TERMS.some((term) => lowerText.includes(term));
  }

  function sanitizeVisibleText(root) {
    if (!root) return "";
    const clone = root.cloneNode(true);
    // Explicitly strip all sensitive inputs, hidden fields, scripts, styles, and our own indicator
    clone
      .querySelectorAll(
        '#qureo-ai-agent-host, input[type="password"], input[type="hidden"], input[type="email"], input[autocomplete*="password"], script, style, noscript, iframe'
      )
      .forEach((el) => el.remove());
    return (clone.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
  }

  function inferChapterAndLesson(text, title, url) {
    const combined = `${url || ""}\n${title || ""}\n${text || ""}`;
    const chMatch =
      combined.match(/(?:Chapter|الفصل)\s*[:\-/#]?\s*(\d{1,3})/i) ||
      combined.match(/\/chapters?\/(\d{1,3})/i);
    const lsMatch =
      combined.match(/(?:Lesson|الدرس)\s*[:\-/#]?\s*(\d{1,3})/i) ||
      combined.match(/\/lessons?\/(\d{1,3})/i);
    return {
      chapterNumber: chMatch ? Number(chMatch[1]) : null,
      lessonNumber: lsMatch ? Number(lsMatch[1]) : null
    };
  }

  function extractVisibleEditorCode() {
    const candidates = [];

    // 1. Standard non-sensitive textareas inside lesson/editor containers
    const textareas = document.querySelectorAll("textarea");
    for (const ta of textareas) {
      const typeAttr = (ta.getAttribute("type") || "").toLowerCase();
      const nameAttr = (ta.getAttribute("name") || "").toLowerCase();
      if (typeAttr === "password" || nameAttr.includes("password") || nameAttr.includes("token")) {
        continue;
      }
      const val = (ta.value || "").trim();
      if (val && val.length >= 2) {
        candidates.push(val);
      }
    }

    // 2. Monaco, CodeMirror, Ace editors
    const editorSelectors = [
      ".monaco-editor .view-lines",
      ".CodeMirror-code",
      ".ace_content",
      "[data-testid*='editor']",
      "[class*='code-editor'] pre",
      "main pre code"
    ];
    for (const selector of editorSelectors) {
      const el = document.querySelector(selector);
      if (el) {
        const text = (el.innerText || el.textContent || "").trim();
        if (text && text.length >= 2) {
          candidates.push(text);
          break;
        }
      }
    }

    if (candidates.length === 0) return "";
    // Prefer longest meaningful code block, capped at 8000 chars
    candidates.sort((a, b) => b.length - a.length);
    return candidates[0].slice(0, 8000);
  }

  function detectLanguage(visibleText, editorCode) {
    // Check explicit DOM language hints
    const langEl = document.querySelector(
      "[data-language], [class*='language-python'], [class*='language-javascript'], [class*='lang-py'], [class*='lang-js']"
    );
    if (langEl) {
      const attr = (langEl.getAttribute("data-language") || langEl.className || "").toLowerCase();
      if (attr.includes("python") || attr.includes("lang-py")) return "python";
      if (attr.includes("javascript") || attr.includes("lang-js")) return "javascript";
    }

    const codeSample = (editorCode || "").toLowerCase();
    const textSample = (visibleText || "").toLowerCase();

    const pythonScore =
      (codeSample.match(/\b(def |elif |print\(|import |from .+ import)\b/g) || []).length * 2 +
      (textSample.includes("python") || textSample.includes("بايثون") ? 3 : 0);

    const jsScore =
      (codeSample.match(/\b(const |let |var |function |console\.log\(|=>)\b/g) || []).length * 2 +
      (textSample.includes("javascript") || textSample.includes("جافاسكربت") ? 3 : 0);

    if (jsScore > pythonScore && jsScore > 0) return "javascript";
    if (pythonScore > 0) return "python";
    return null;
  }

  function isSameAllowedQureoHost(urlString) {
    try {
      const parsed = new URL(urlString, window.location.href);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
      const host = parsed.hostname.toLowerCase();
      return ["qureo.jp", "qureo.education", "qureo.tech"].some(
        (d) => host === d || host.endsWith(`.${d}`)
      );
    } catch {
      return false;
    }
  }

  function detectNextLessonCandidate() {
    const anchors = Array.from(document.querySelectorAll("a[href], button[data-href]"));
    const nextPattern = /(next\s*lesson|next\s*step|next\s*practice|الدرس\s*التالي|التمرين\s*التالي|التالي|次へ)/i;
    for (const el of anchors) {
      const label = (el.innerText || el.getAttribute("aria-label") || "").trim();
      if (!label || label.length > 80) continue;
      if (!nextPattern.test(label)) continue;

      const rawHref = el.getAttribute("href") || el.getAttribute("data-href");
      if (!rawHref || rawHref.startsWith("#") || rawHref.toLowerCase().startsWith("javascript:")) {
        continue;
      }
      try {
        const resolved = new URL(rawHref, window.location.href).toString();
        if (isSameAllowedQureoHost(resolved) && !detectExamPage(label, resolved)) {
          return { nextLessonUrl: resolved, nextLessonLabel: label };
        }
      } catch {
        // Ignore malformed URL
      }
    }
    return { nextLessonUrl: null, nextLessonLabel: null };
  }

  function detectPracticePage(visibleText, editorCode) {
    const lowerUrl = window.location.href.toLowerCase();
    if (PRACTICE_URL_PATTERNS.some((p) => lowerUrl.includes(p))) return true;
    if (editorCode && editorCode.length > 0) return true;
    return Boolean(document.querySelector(".question, .exercise, .prompt, [data-testid*='question']"));
  }

  function extractVisiblePractice() {
    const mainEl =
      document.querySelector("main") ||
      document.querySelector('[role="main"]') ||
      document.querySelector(".lesson-content, .exercise-container, .problem-statement") ||
      document.body;

    if (!mainEl) {
      return { ok: false, error: "لم يتم العثور على محتوى مرئي في الصفحة." };
    }

    const visibleText = sanitizeVisibleText(mainEl);
    if (!visibleText) {
      return { ok: false, error: "المحتوى المرئي فارغ." };
    }

    const isExamWarning = detectExamPage(visibleText, window.location.href);
    const heading = document.querySelector("h1, h2");
    const lessonTitle = heading ? heading.textContent.trim().slice(0, 180) : null;
    const { chapterNumber, lessonNumber } = inferChapterAndLesson(
      visibleText,
      document.title,
      window.location.href
    );
    const editorCode = extractVisibleEditorCode();
    const detectedLanguage = detectLanguage(visibleText, editorCode);
    const isPracticePage = detectPracticePage(visibleText, editorCode);
    const { nextLessonUrl, nextLessonLabel } = detectNextLessonCandidate();

    const questionEl = document.querySelector(
      ".question, .exercise, .prompt, .problem-statement, [data-testid*='question']"
    );
    const questionText = questionEl
      ? sanitizeVisibleText(questionEl).slice(0, 8000)
      : visibleText.slice(0, 8000);

    return {
      ok: true,
      lessonTitle,
      chapterNumber,
      lessonNumber,
      questionText,
      lessonText: visibleText.slice(0, 8000),
      editorCode,
      detectedLanguage,
      isPracticePage,
      nextLessonUrl,
      nextLessonLabel,
      isExamWarning
    };
  }

  function ensureOverlay() {
    let host = document.getElementById("qureo-ai-agent-host");
    if (host) return host;
    if (!document.body) return null;

    host = document.createElement("div");
    host.id = "qureo-ai-agent-host";
    host.style.cssText =
      "position:fixed;bottom:16px;left:16px;z-index:2147483647;font-family:'Segoe UI',Tahoma,Arial,sans-serif;direction:rtl;";
    const shadow = host.attachShadow({ mode: "open" });

    shadow.innerHTML = `
      <style>
        .badge {
          background: rgba(11, 15, 23, 0.94);
          color: #f1f5f9;
          border: 1px solid #334155;
          border-radius: 10px;
          padding: 10px 12px;
          min-width: 245px;
          max-width: 310px;
          box-shadow: 0 10px 28px rgba(0,0,0,0.45);
          font-size: 12px;
          line-height: 1.45;
          backdrop-filter: blur(8px);
        }
        .badge.collapsed {
          min-width: auto;
          padding: 7px 10px;
        }
        .head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .title-wrap {
          display: flex;
          align-items: center;
          gap: 7px;
          font-weight: 700;
          font-size: 12px;
        }
        .dot {
          width: 9px;
          height: 9px;
          border-radius: 50%;
          flex-shrink: 0;
          background: #64748b;
        }
        .dot.running { background: #10b981; box-shadow: 0 0 0 3px rgba(16,185,129,0.2); }
        .dot.paused { background: #f59e0b; }
        .dot.danger { background: #ef4444; }
        .dot.connected { background: #3b82f6; }
        .body {
          margin-top: 7px;
          padding-top: 7px;
          border-top: 1px solid #1e293b;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .badge.collapsed .body { display: none; }
        .meta { color: #94a3b8; font-size: 11px; }
        .activity { color: #e2e8f0; font-size: 11.5px; }
        .actions {
          display: flex;
          gap: 6px;
          margin-top: 4px;
        }
        button {
          border: 1px solid #334155;
          background: #1e293b;
          color: #f8fafc;
          border-radius: 6px;
          padding: 3px 8px;
          font-size: 11px;
          cursor: pointer;
          font-family: inherit;
        }
        button:hover { background: #334155; }
        .stop-btn {
          background: rgba(153, 27, 27, 0.8);
          border-color: rgba(239, 68, 68, 0.45);
        }
        .stop-btn:hover { background: rgba(185, 28, 28, 0.95); }
      </style>
      <div class="badge" id="badgeRoot">
        <div class="head">
          <div class="title-wrap">
            <span class="dot" id="dot"></span>
            <span>QUREO AI Agent</span>
          </div>
          <button type="button" id="toggleBtn">طي</button>
        </div>
        <div class="body">
          <div class="meta" id="metaLine">ف3 · د1</div>
          <div class="activity" id="activityLine">جاهز للاتصال المحلي</div>
          <div class="actions">
            <button type="button" class="stop-btn" id="pauseStopBtn">إيقاف مؤقت</button>
          </div>
        </div>
      </div>
    `;

    shadow.getElementById("toggleBtn").addEventListener("click", () => {
      overlayCollapsed = !overlayCollapsed;
      renderOverlay(lastOverlayState);
    });

    shadow.getElementById("pauseStopBtn").addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "TOGGLE_PAUSE" }).catch(() => {});
    });

    document.body.appendChild(host);
    return host;
  }

  function renderOverlay(s) {
    if (s) lastOverlayState = { ...lastOverlayState, ...s };
    const host = ensureOverlay();
    if (!host || !host.shadowRoot) return;

    const root = host.shadowRoot;
    const badge = root.getElementById("badgeRoot");
    const dot = root.getElementById("dot");
    const metaLine = root.getElementById("metaLine");
    const activityLine = root.getElementById("activityLine");
    const toggleBtn = root.getElementById("toggleBtn");
    const pauseStopBtn = root.getElementById("pauseStopBtn");

    badge.className = overlayCollapsed ? "badge collapsed" : "badge";
    toggleBtn.textContent = overlayCollapsed ? "عرض" : "طي";

    if (lastOverlayState.examWarning) {
      dot.className = "dot danger";
    } else if (lastOverlayState.paused || lastOverlayState.agentStatus === "stopped") {
      dot.className = "dot paused";
    } else if (lastOverlayState.connected && lastOverlayState.agentStatus === "running") {
      dot.className = "dot running";
    } else if (lastOverlayState.connected) {
      dot.className = "dot connected";
    } else {
      dot.className = "dot";
    }

    const ch = lastOverlayState.detectedChapter || lastOverlayState.currentChapter || 3;
    const ls = lastOverlayState.detectedLesson || lastOverlayState.currentLesson || 1;
    const langLabel = lastOverlayState.detectedLanguage
      ? ` · ${lastOverlayState.detectedLanguage}`
      : "";
    const statusLabel = lastOverlayState.examWarning
      ? "محظور (اختبار رسمي)"
      : lastOverlayState.paused
        ? "متوقف مؤقتاً"
        : lastOverlayState.connected
          ? "متصل بلوحة التحكم"
          : "غير متصل";

    metaLine.textContent = `${statusLabel} · ف${ch} د${ls}${langLabel}`;
    activityLine.textContent = lastOverlayState.awaitingNextConfirmation
      ? "بانتظار تأكيدك للانتقال إلى الدرس التالي"
      : lastOverlayState.lastActivity || "جاهز";
    pauseStopBtn.textContent = lastOverlayState.paused ? "استئناف" : "إيقاف مؤقت";
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === "EXTRACT_VISIBLE_PRACTICE") {
      sendResponse(extractVisiblePractice());
      return false;
    }
    if (message && message.type === "UPDATE_OVERLAY_STATUS") {
      renderOverlay(message.state);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  // Notify extension background of visible QUREO page metadata (never credentials)
  const initialSnapshot = extractVisiblePractice();
  chrome.runtime
    .sendMessage({
      type: "CONTENT_TAB_STATUS",
      isExamWarning: initialSnapshot.ok ? initialSnapshot.isExamWarning : detectExamPage(document.body?.innerText || "", window.location.href),
      isPracticePage: initialSnapshot.ok ? initialSnapshot.isPracticePage : false,
      lessonTitle: initialSnapshot.ok ? initialSnapshot.lessonTitle : null,
      chapterNumber: initialSnapshot.ok ? initialSnapshot.chapterNumber : null,
      lessonNumber: initialSnapshot.ok ? initialSnapshot.lessonNumber : null,
      detectedLanguage: initialSnapshot.ok ? initialSnapshot.detectedLanguage : null,
      hasEditorCode: initialSnapshot.ok ? Boolean(initialSnapshot.editorCode) : false,
      nextLessonUrl: initialSnapshot.ok ? initialSnapshot.nextLessonUrl : null,
      nextLessonLabel: initialSnapshot.ok ? initialSnapshot.nextLessonLabel : null
    })
    .then((resp) => {
      if (resp && resp.state) {
        renderOverlay(resp.state);
      } else {
        renderOverlay(lastOverlayState);
      }
    })
    .catch(() => {
      renderOverlay(lastOverlayState);
    });
})();
