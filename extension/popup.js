const connStatusEl = document.getElementById("connStatus");
const tabStatusEl = document.getElementById("tabStatus");
const metaStatusEl = document.getElementById("metaStatus");
const activityTextEl = document.getElementById("activityText");
const activityDotEl = document.getElementById("activityDot");
const portInputEl = document.getElementById("portInput");
const savePortBtn = document.getElementById("savePortBtn");
const confirmCheckbox = document.getElementById("confirmCheckbox");
const nextLessonPanel = document.getElementById("nextLessonPanel");
const nextLessonInfo = document.getElementById("nextLessonInfo");
const nextLessonBtn = document.getElementById("nextLessonBtn");
const connectBtn = document.getElementById("connectBtn");
const extractBtn = document.getElementById("extractBtn");
const pauseBtn = document.getElementById("pauseBtn");
const disconnectBtn = document.getElementById("disconnectBtn");
const feedbackEl = document.getElementById("feedback");

function renderState(s) {
  if (!s) return;
  portInputEl.value = s.localPort || 8000;
  connStatusEl.textContent = s.connected
    ? s.paused
      ? "متصل (متوقف مؤقتاً)"
      : "متصل محلياً"
    : s.desiredConnection
      ? "جاري إعادة الاتصال..."
      : "غير متصل";
  tabStatusEl.textContent = s.activeTabIsQureo
    ? `QUREO: ${s.activeTabTitle || "تبويب نشط"}`
    : "ليس تبويب QUREO";

  const ch = s.detectedChapter || s.currentChapter || "—";
  const ls = s.detectedLesson || s.currentLesson || "—";
  const lang = s.detectedLanguage ? ` · ${s.detectedLanguage}` : "";
  const editorFlag = s.hasEditorCode ? " · كود ظاهر" : "";
  metaStatusEl.textContent = s.activeTabIsQureo ? `ف${ch} د${ls}${lang}${editorFlag}` : "—";

  activityTextEl.textContent = s.examWarning
    ? "تم رصد مؤشر اختبار رسمي — محظور"
    : s.lastActivity || "جاهز";
  pauseBtn.textContent = s.paused ? "استئناف" : "إيقاف مؤقت";

  activityDotEl.className =
    "dot " + (s.paused || s.examWarning ? "dot-paused" : s.connected ? "dot-connected" : "dot-idle");

  const nextUrl = s.pendingNextUrl || s.nextLessonUrl;
  const nextLabel = s.pendingNextLabel || s.nextLessonLabel || "الدرس التالي";
  if (s.activeTabIsQureo && nextUrl && !s.examWarning) {
    nextLessonPanel.classList.remove("hidden");
    nextLessonInfo.textContent = `التالي المتاح: ${nextLabel}`;
  } else {
    nextLessonPanel.classList.add("hidden");
  }
}

function sendMsg(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      resolve(resp || { ok: false, error: "تعذر التواصل مع خدمة الإضافة" });
    });
  });
}

async function refresh() {
  const res = await sendMsg({ type: "GET_STATE" });
  if (res.ok) renderState(res.state);
}

savePortBtn.addEventListener("click", async () => {
  const res = await sendMsg({ type: "SET_PORT", port: Number(portInputEl.value) });
  feedbackEl.textContent = res.ok ? "تم حفظ المنفذ المحلي." : res.error;
  if (res.state) renderState(res.state);
});

connectBtn.addEventListener("click", async () => {
  feedbackEl.textContent = "جاري الاتصال بلوحة التحكم المحلية...";
  const res = await sendMsg({ type: "CONNECT" });
  feedbackEl.textContent = res.ok ? "تم الاتصال بالخادم المحلي بنجاح." : res.error;
  if (res.state) renderState(res.state);
});

extractBtn.addEventListener("click", async () => {
  if (!confirmCheckbox.checked) {
    feedbackEl.textContent = "يرجى تحديد مربع التأكيد قبل إرسال نص التمرين.";
    return;
  }
  feedbackEl.textContent = "جاري استخراج المحتوى المصرح به...";
  const res = await sendMsg({ type: "EXTRACT_AND_SEND", userConfirmed: true });
  feedbackEl.textContent = res.ok ? "تم إرسال التمرين إلى المساعد الذكي." : res.error;
  if (res.state) renderState(res.state);
});

nextLessonBtn.addEventListener("click", async () => {
  feedbackEl.textContent = "جاري فتح الدرس التدريبي التالي بتأكيدك...";
  const res = await sendMsg({ type: "NAVIGATE_NEXT_LESSON", userConfirmed: true });
  feedbackEl.textContent = res.ok ? "تم الانتقال إلى الدرس التالي المسموح به." : res.error;
  if (res.state) renderState(res.state);
});

pauseBtn.addEventListener("click", async () => {
  const res = await sendMsg({ type: "TOGGLE_PAUSE" });
  feedbackEl.textContent = res.ok ? "تم تحديث حالة الإيقاف المؤقت." : res.error;
  if (res.state) renderState(res.state);
});

disconnectBtn.addEventListener("click", async () => {
  const res = await sendMsg({ type: "DISCONNECT" });
  feedbackEl.textContent = "تم قطع الاتصال.";
  if (res.state) renderState(res.state);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.qureoBridgeState && changes.qureoBridgeState.newValue) {
    renderState(changes.qureoBridgeState.newValue);
  }
});

refresh();
