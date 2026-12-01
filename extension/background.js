const ALLOWED_QUREO_HOSTS = ["qureo.jp", "qureo.education", "qureo.tech"];
const KEEPALIVE_ALARM = "qureo_ws_keepalive";
const STATE_STORAGE_KEY = "qureoBridgeState";

let socket = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let hydrated = false;
const pendingRequests = new Map();

let state = {
  connected: false,
  desiredConnection: false,
  paused: false,
  localPort: 8000,
  lastActivity: "جاهز للاتصال المحلي",
  activeTabUrl: "",
  activeTabTitle: "",
  activeTabIsQureo: false,
  activeTabIsPractice: false,
  examWarning: false,
  detectedChapter: null,
  detectedLesson: null,
  detectedLanguage: null,
  hasEditorCode: false,
  nextLessonUrl: null,
  nextLessonLabel: null,
  agentStatus: "idle",
  currentChapter: 3,
  currentLesson: 1,
  awaitingNextConfirmation: false,
  pendingNextUrl: "",
  pendingNextLabel: ""
};

function isAllowedQureoUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_QUREO_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

function isExamUrl(url) {
  if (!url) return false;
  const lower = url.toLowerCase();
  return ["/exam", "/final-exam", "/graded", "/assessment", "/proctored", "/official-test"].some(
    (p) => lower.includes(p)
  );
}

async function persistState() {
  try {
    await chrome.storage.local.set({
      localPort: state.localPort,
      paused: state.paused,
      desiredConnection: state.desiredConnection,
      [STATE_STORAGE_KEY]: { ...state }
    });
  } catch {
    // Ignore storage write error
  }
}

async function hydrateState() {
  if (hydrated) return;
  hydrated = true;
  try {
    const stored = await chrome.storage.local.get([
      "localPort",
      "paused",
      "desiredConnection",
      STATE_STORAGE_KEY
    ]);
    const saved = stored[STATE_STORAGE_KEY];
    if (saved && typeof saved === "object") {
      state = {
        ...state,
        ...saved,
        connected: Boolean(socket && socket.readyState === WebSocket.OPEN)
      };
    }
    if (stored.localPort && Number.isInteger(stored.localPort)) {
      state.localPort = stored.localPort;
    }
    if (typeof stored.paused === "boolean") {
      state.paused = stored.paused;
    }
    if (typeof stored.desiredConnection === "boolean") {
      state.desiredConnection = stored.desiredConnection;
    }
  } catch {
    // Ignore storage read error
  }
}

function getWsUrl() {
  return `ws://127.0.0.1:${state.localPort}/ws/extension`;
}

function getHttpUrl() {
  return `http://127.0.0.1:${state.localPort}/api/extension/message`;
}

function rejectAllPending(reason) {
  for (const [, entry] of pendingRequests.entries()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
  }
  pendingRequests.clear();
}

async function notifyActiveTabOverlay() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (tab && tab.id && isAllowedQureoUrl(tab.url || "")) {
      await chrome.tabs.sendMessage(tab.id, {
        type: "UPDATE_OVERLAY_STATUS",
        state: { ...state }
      });
    }
  } catch {
    // Tab might not have content script injected yet
  }
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect() {
  clearReconnectTimer();
  if (!state.desiredConnection) return;
  const delay = Math.min(20000, 1500 * Math.pow(2, reconnectAttempts));
  reconnectAttempts = Math.min(reconnectAttempts + 1, 5);
  reconnectTimer = setTimeout(() => {
    connectSocket().catch(() => {});
  }, delay);
}

async function ensureKeepAliveAlarm() {
  try {
    if (state.desiredConnection) {
      await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
    } else {
      await chrome.alarms.clear(KEEPALIVE_ALARM);
    }
  } catch {
    // Ignore alarm error
  }
}

function applyBackendSync(msg) {
  if (msg.agentStatus) state.agentStatus = msg.agentStatus;
  if (typeof msg.currentChapter === "number") state.currentChapter = msg.currentChapter;
  if (typeof msg.currentLesson === "number") state.currentLesson = msg.currentLesson;
  if (typeof msg.awaitingNextConfirmation === "boolean") {
    state.awaitingNextConfirmation = msg.awaitingNextConfirmation;
  }
  if (typeof msg.pendingNextUrl === "string") state.pendingNextUrl = msg.pendingNextUrl;
  if (typeof msg.pendingNextLabel === "string") state.pendingNextLabel = msg.pendingNextLabel;
  if (typeof msg.extensionPaused === "boolean") state.paused = msg.extensionPaused;
}

async function sendBridgeMessage(payload) {
  await hydrateState();
  if (state.paused && payload.type === "extracted_content") {
    throw new Error("الإضافة متوقفة مؤقتاً. استأنف الاتصال أولاً.");
  }

  // If service worker woke up with desiredConnection=true and socket closed, try reconnecting first
  if (state.desiredConnection && (!socket || socket.readyState !== WebSocket.OPEN)) {
    await connectSocket().catch(() => {});
  }

  if (socket && socket.readyState === WebSocket.OPEN) {
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const enriched = { ...payload, requestId };

    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        reject(new Error("انتهت مهلة انتظار رد الخادم المحلي."));
      }, 15000);

      pendingRequests.set(requestId, { resolve, reject, timer });
      try {
        socket.send(JSON.stringify(enriched));
      } catch (err) {
        clearTimeout(timer);
        pendingRequests.delete(requestId);
        reject(err);
      }
    });
  }

  const resp = await fetch(getHttpUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `HTTP ${resp.status}`);
  }
  return await resp.json();
}

async function connectSocket() {
  await hydrateState();
  state.desiredConnection = true;
  await ensureKeepAliveAlarm();

  if (socket && socket.readyState === WebSocket.OPEN) {
    state.connected = true;
    await persistState();
    return { ok: true };
  }
  if (socket && socket.readyState === WebSocket.CONNECTING) {
    return { ok: true };
  }

  return new Promise((resolve) => {
    let settled = false;
    try {
      const ws = new WebSocket(getWsUrl());
      socket = ws;

      const connectTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {}
          scheduleReconnect();
          resolve({
            ok: false,
            error: `انتهت مهلة الاتصال بالخادم على المنفذ ${state.localPort}`
          });
        }
      }, 5000);

      ws.onopen = async () => {
        clearTimeout(connectTimeout);
        clearReconnectTimer();
        reconnectAttempts = 0;
        state.connected = true;
        state.lastActivity = "متصل بلوحة التحكم المحلية";
        await syncActiveTab();
        await persistState();
        await notifyActiveTabOverlay();
        try {
          const helloReply = await sendBridgeMessage({
            type: "hello",
            extensionVersion: "1.0.0",
            tabUrl: state.activeTabUrl,
            tabTitle: state.activeTabTitle,
            chapterNumber: state.detectedChapter,
            lessonNumber: state.detectedLesson,
            detectedLanguage: state.detectedLanguage,
            nextLessonUrl: state.nextLessonUrl,
            nextLessonLabel: state.nextLessonLabel,
            isExamWarning: state.examWarning
          });
          if (helloReply && typeof helloReply === "object") {
            applyBackendSync(helloReply);
            await persistState();
            await notifyActiveTabOverlay();
          }
        } catch {
          // Ignore initial hello warning
        }
        if (!settled) {
          settled = true;
          resolve({ ok: true });
        }
      };

      ws.onmessage = async (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.requestId && pendingRequests.has(msg.requestId)) {
            const entry = pendingRequests.get(msg.requestId);
            pendingRequests.delete(msg.requestId);
            clearTimeout(entry.timer);
            if (msg.ok === false) {
              entry.reject(new Error(msg.error || "رفض الخادم المحلي الطلب."));
            } else {
              applyBackendSync(msg);
              await persistState();
              await notifyActiveTabOverlay();
              entry.resolve(msg);
            }
            return;
          }

          if (msg.type === "agent_control") {
            if (msg.action === "pause" || msg.action === "stop") {
              state.paused = true;
              state.agentStatus = msg.action === "stop" ? "stopped" : "paused";
              state.lastActivity =
                msg.action === "stop"
                  ? "تم إيقاف المساعد من لوحة التحكم"
                  : "تم إيقاف الجسر مؤقتاً من لوحة التحكم";
            } else if (msg.action === "resume" || msg.action === "start") {
              state.paused = false;
              state.agentStatus = "running";
              state.lastActivity = "نشط ومستعد للقراءة";
            }
            applyBackendSync(msg);
            await persistState();
            await notifyActiveTabOverlay();
          } else if (msg.type === "state_sync") {
            applyBackendSync(msg);
            if (msg.currentStep) state.lastActivity = msg.currentStep;
            await persistState();
            await notifyActiveTabOverlay();
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = async () => {
        clearTimeout(connectTimeout);
        state.connected = false;
        socket = null;
        state.lastActivity = state.desiredConnection
          ? "انقطع الاتصال — جاري إعادة المحاولة تلقائياً"
          : "غير متصل بلوحة التحكم";
        rejectAllPending("انقطع الاتصال بالخادم المحلي.");
        await persistState();
        await notifyActiveTabOverlay();
        if (state.desiredConnection) {
          scheduleReconnect();
        }
        if (!settled) {
          settled = true;
          resolve({
            ok: false,
            error: `تم إغلاق الاتصال على المنفذ ${state.localPort}`
          });
        }
      };

      ws.onerror = async () => {
        clearTimeout(connectTimeout);
        state.connected = false;
        state.lastActivity = "تعذر الاتصال بالخادم المحلي";
        await persistState();
        if (!settled) {
          settled = true;
          resolve({
            ok: false,
            error: "تعذر الاتصال بالخادم المحلي على المنفذ " + state.localPort
          });
        }
      };
    } catch (err) {
      resolve({ ok: false, error: String(err) });
    }
  });
}

async function disconnectSocket() {
  await hydrateState();
  state.desiredConnection = false;
  clearReconnectTimer();
  reconnectAttempts = 0;
  await ensureKeepAliveAlarm();
  try {
    if (socket && socket.readyState === WebSocket.OPEN) {
      await sendBridgeMessage({ type: "disconnect" });
    }
  } catch {
    // Ignore if already offline
  }
  if (socket) {
    socket.close();
    socket = null;
  }
  rejectAllPending("تم قطع الاتصال يدوياً.");
  state.connected = false;
  state.lastActivity = "تم قطع الاتصال يدوياً";
  await persistState();
  await notifyActiveTabOverlay();
}

async function syncActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (tab) {
    state.activeTabUrl = tab.url || "";
    state.activeTabTitle = tab.title || "";
    state.activeTabIsQureo = isAllowedQureoUrl(state.activeTabUrl);
    if (!state.activeTabIsQureo) {
      state.activeTabIsPractice = false;
      state.detectedLanguage = null;
      state.hasEditorCode = false;
      state.nextLessonUrl = null;
      state.nextLessonLabel = null;
      state.examWarning = false;
    } else if (isExamUrl(state.activeTabUrl)) {
      state.examWarning = true;
    }
  }
  return state;
}

async function pushTabUpdate() {
  await hydrateState();
  await syncActiveTab();
  await persistState();
  if ((state.connected || state.desiredConnection) && !state.paused) {
    await sendBridgeMessage({
      type: "tab_update",
      tabUrl: state.activeTabUrl,
      tabTitle: state.activeTabTitle,
      chapterNumber: state.detectedChapter,
      lessonNumber: state.detectedLesson,
      detectedLanguage: state.detectedLanguage,
      nextLessonUrl: state.nextLessonUrl,
      nextLessonLabel: state.nextLessonLabel,
      isExamWarning: state.examWarning
    }).catch(() => {});
  }
  await notifyActiveTabOverlay();
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== KEEPALIVE_ALARM) return;
  await hydrateState();
  if (!state.desiredConnection) return;

  if (!socket || socket.readyState !== WebSocket.OPEN) {
    await connectSocket().catch(() => {});
    return;
  }

  await syncActiveTab();
  if (!state.paused) {
    await sendBridgeMessage({
      type: "heartbeat",
      tabUrl: state.activeTabUrl,
      tabTitle: state.activeTabTitle,
      chapterNumber: state.detectedChapter,
      lessonNumber: state.detectedLesson,
      detectedLanguage: state.detectedLanguage,
      isExamWarning: state.examWarning
    }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  hydrateState().then(() => {
    if (state.desiredConnection) {
      connectSocket().catch(() => {});
    }
  });
});

chrome.runtime.onInstalled.addListener(() => {
  hydrateState().then(() => persistState());
});

chrome.tabs.onActivated.addListener(() => {
  pushTabUpdate();
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.status === "complete" || changeInfo.url)) {
    pushTabUpdate();
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    await hydrateState();

    if (message.type === "GET_STATE") {
      await syncActiveTab();
      await persistState();
      sendResponse({ ok: true, state });
      return;
    }

    if (message.type === "SET_PORT") {
      const port = Number(message.port);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        sendResponse({ ok: false, error: "رقم المنفذ غير صالح" });
        return;
      }
      state.localPort = port;
      await persistState();
      if (socket) {
        await disconnectSocket();
      }
      sendResponse({ ok: true, state });
      return;
    }

    if (message.type === "CONNECT") {
      const res = await connectSocket();
      sendResponse({ ...res, state });
      return;
    }

    if (message.type === "DISCONNECT") {
      await disconnectSocket();
      sendResponse({ ok: true, state });
      return;
    }

    if (message.type === "TOGGLE_PAUSE") {
      state.paused = !state.paused;
      state.agentStatus = state.paused ? "paused" : state.connected ? "running" : "idle";
      state.lastActivity = state.paused ? "متوقف مؤقتاً" : "تم استئناف الاتصال";
      await persistState();
      await notifyActiveTabOverlay();
      await sendBridgeMessage({ type: state.paused ? "pause" : "resume" }).catch(() => {});
      sendResponse({ ok: true, state });
      return;
    }

    if (message.type === "EXTRACT_AND_SEND") {
      if (state.paused) {
        sendResponse({ ok: false, error: "الإضافة متوقفة مؤقتاً. استأنفها قبل الإرسال." });
        return;
      }
      if (!message.userConfirmed) {
        sendResponse({ ok: false, error: "يلزم تأكيد المستخدم قبل إرسال المحتوى." });
        return;
      }
      await syncActiveTab();
      if (!state.activeTabIsQureo) {
        sendResponse({ ok: false, error: "التبويب النشط ليس ضمن نطاق QUREO المصرح به." });
        return;
      }
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs[0];
      if (!activeTab || !activeTab.id) {
        sendResponse({ ok: false, error: "لم يتم العثور على تبويب نشط." });
        return;
      }

      const extracted = await chrome.tabs.sendMessage(activeTab.id, { type: "EXTRACT_VISIBLE_PRACTICE" });
      if (!extracted || !extracted.ok) {
        sendResponse({ ok: false, error: extracted?.error || "تعذر قراءة محتوى الصفحة." });
        return;
      }
      if (extracted.isExamWarning) {
        state.examWarning = true;
        state.lastActivity = "تم رصد تحذير اختبار رسمي — توقف تلقائي";
        await persistState();
        await notifyActiveTabOverlay();
        sendResponse({ ok: false, error: "تم رصد مؤشرات اختبار رسمي. غير مسموح بأتمتة الاختبارات." });
        return;
      }

      state.detectedChapter = extracted.chapterNumber || null;
      state.detectedLesson = extracted.lessonNumber || null;
      state.detectedLanguage = extracted.detectedLanguage || null;
      state.hasEditorCode = Boolean(extracted.editorCode);
      state.nextLessonUrl = extracted.nextLessonUrl || null;
      state.nextLessonLabel = extracted.nextLessonLabel || null;

      const bridgePayload = {
        type: "extracted_content",
        tabUrl: state.activeTabUrl,
        tabTitle: state.activeTabTitle,
        lessonTitle: extracted.lessonTitle || null,
        chapterNumber: extracted.chapterNumber || null,
        lessonNumber: extracted.lessonNumber || null,
        questionText: extracted.questionText,
        lessonText: extracted.lessonText,
        editorCode: extracted.editorCode || null,
        detectedLanguage: extracted.detectedLanguage || null,
        nextLessonUrl: extracted.nextLessonUrl || null,
        nextLessonLabel: extracted.nextLessonLabel || null,
        isExamWarning: false,
        userConfirmed: true
      };

      const res = await sendBridgeMessage(bridgePayload);
      applyBackendSync(res);
      state.lastActivity = "تم إرسال التمرين المصرح به إلى لوحة التحكم";
      await persistState();
      await notifyActiveTabOverlay();
      sendResponse({ ok: true, res, state });
      return;
    }

    if (message.type === "NAVIGATE_NEXT_LESSON") {
      if (!message.userConfirmed) {
        sendResponse({ ok: false, error: "يلزم تأكيد المستخدم الصريح قبل الانتقال إلى الدرس التالي." });
        return;
      }
      if (state.paused) {
        sendResponse({ ok: false, error: "المساعد متوقف مؤقتاً." });
        return;
      }
      if (state.examWarning) {
        sendResponse({ ok: false, error: "محظور الانتقال لوجود تحذير اختبار رسمي." });
        return;
      }
      const targetUrl = message.nextLessonUrl || state.pendingNextUrl || state.nextLessonUrl;
      if (!targetUrl || !isAllowedQureoUrl(targetUrl) || isExamUrl(targetUrl)) {
        sendResponse({ ok: false, error: "لا يوجد رابط درس تدريبي مصرح به للانتقال إليه." });
        return;
      }
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs[0];
      if (!activeTab || !activeTab.id) {
        sendResponse({ ok: false, error: "لم يتم العثور على تبويب نشط." });
        return;
      }
      await chrome.tabs.update(activeTab.id, { url: targetUrl });
      state.awaitingNextConfirmation = false;
      state.pendingNextUrl = "";
      state.pendingNextLabel = "";
      state.lastActivity = "تم الانتقال إلى الدرس التدريبي التالي بتأكيدك";
      await persistState();
      sendResponse({ ok: true, state });
      return;
    }

    if (message.type === "CONTENT_TAB_STATUS") {
      state.examWarning = Boolean(message.isExamWarning);
      state.activeTabIsPractice = Boolean(message.isPracticePage);
      state.detectedChapter = message.chapterNumber || null;
      state.detectedLesson = message.lessonNumber || null;
      state.detectedLanguage = message.detectedLanguage || null;
      state.hasEditorCode = Boolean(message.hasEditorCode);
      state.nextLessonUrl = message.nextLessonUrl || null;
      state.nextLessonLabel = message.nextLessonLabel || null;

      if (sender.tab && sender.tab.url) {
        state.activeTabUrl = sender.tab.url;
        state.activeTabTitle = sender.tab.title || "";
        state.activeTabIsQureo = isAllowedQureoUrl(sender.tab.url);
      }
      await persistState();
      if ((state.connected || state.desiredConnection) && !state.paused) {
        await sendBridgeMessage({
          type: "tab_update",
          tabUrl: state.activeTabUrl,
          tabTitle: state.activeTabTitle,
          lessonTitle: message.lessonTitle || null,
          chapterNumber: state.detectedChapter,
          lessonNumber: state.detectedLesson,
          detectedLanguage: state.detectedLanguage,
          nextLessonUrl: state.nextLessonUrl,
          nextLessonLabel: state.nextLessonLabel,
          isExamWarning: state.examWarning
        }).catch(() => {});
      }
      sendResponse({ ok: true, state });
      return;
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || String(err), state });
  });
  return true;
});

// Hydrate persisted state whenever MV3 wakes up the service worker
hydrateState().then(() => {
  if (state.desiredConnection) {
    connectSocket().catch(() => {});
  }
});
