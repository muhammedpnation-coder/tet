(() => {
  const EXAM_TERMS = [
    "official exam",
    "final exam",
    "graded assessment",
    "proctored",
    "اختبار رسمي",
    "امتحان نهائي",
    "تقييم رسمي"
  ];

  function detectExamPage(text) {
    const lower = (text || "").toLowerCase();
    return EXAM_TERMS.some((term) => lower.includes(term));
  }

  function sanitizeVisibleText(root) {
    const clone = root.cloneNode(true);
    // Explicitly strip all sensitive inputs, hidden fields, scripts, and styles
    clone
      .querySelectorAll('input[type="password"], input[type="hidden"], input[type="email"], script, style, noscript, iframe')
      .forEach((el) => el.remove());
    return (clone.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
  }

  function inferChapterAndLesson(text, title) {
    const combined = `${title || ""}\n${text || ""}`;
    const chMatch = combined.match(/(?:Chapter|الفصل)\s*[:\-]?\s*(\d{1,3})/i);
    const lsMatch = combined.match(/(?:Lesson|الدرس)\s*[:\-]?\s*(\d{1,3})/i);
    return {
      chapterNumber: chMatch ? Number(chMatch[1]) : null,
      lessonNumber: lsMatch ? Number(lsMatch[1]) : null
    };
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

    const isExamWarning = detectExamPage(visibleText);
    const heading = document.querySelector("h1, h2");
    const lessonTitle = heading ? heading.textContent.trim().slice(0, 180) : null;
    const { chapterNumber, lessonNumber } = inferChapterAndLesson(visibleText, document.title);

    const questionEl = document.querySelector(".question, .exercise, .prompt, [data-testid*='question']");
    const questionText = questionEl ? sanitizeVisibleText(questionEl).slice(0, 8000) : visibleText.slice(0, 8000);

    return {
      ok: true,
      lessonTitle,
      chapterNumber,
      lessonNumber,
      questionText,
      lessonText: visibleText.slice(0, 8000),
      isExamWarning
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === "EXTRACT_VISIBLE_PRACTICE") {
      sendResponse(extractVisiblePractice());
    }
    return false;
  });

  // Notify extension background of visible QUREO page status without reading credentials
  const initialText = (document.body?.innerText || "").slice(0, 1500);
  chrome.runtime.sendMessage({
    type: "CONTENT_TAB_STATUS",
    isExamWarning: detectExamPage(initialText)
  }).catch(() => {});
})();
