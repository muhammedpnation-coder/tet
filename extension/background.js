const ALLOWED_QUREO_HOSTS = ["qureo.jp", "qureo.education", "qureo.tech"];

let socket = null;
let state = {
  connected: false,
  paused: false,
  localPort: 8000,
  lastActivity: "جاهز للاتصال المحلي",
  activeTabUrl: "",
  activeTabTitle: "",
  activeTabIsQureo: false,
  examWarning: false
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

async function loadConfig() {
  const stored = await chrome.storage.local.get(["localPort", "paused"]);
  if (stored.localPort && Number.isInteger(stored.localPort)) {
    state.localPort = stored.localPort;
  }
  state.paused = Boolean(stored.paused);
}

function getWsUrl() {
  return `ws://127.0.0.1:${state.localPort}/ws/extension`;
}

function getHttpUrl() {
  return `http://127.0.0.1:${state.localPort}/api/extension/message`;
}

async function sendBridgeMessage(payload) {
  if (state.paused && payload.type === "extracted_content") {
    throw new Error("الإضافة متوقفة مؤقتاً. استأنف الاتصال أولاً.");
  }

  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
    return { ok: true, transport: "websocket" };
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
  await loadConfig();
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return { ok: true };
  }

  return new Promise((resolve) => {
    try {
      const ws = new WebSocket(getWsUrl());
      socket = ws;

      ws.onopen = async () => {
        state.connected = true;
        state.lastActivity = "متصل بلوحة التحكم المحلية";
        await syncActiveTab();
        await sendBridgeMessage({
          type: "hello",
          extensionVersion: "1.0.0",
          tabUrl: state.activeTabUrl,
          tabTitle: state.activeTabTitle,
          isExamWarning: state.examWarning
        }).catch(() => {});
        resolve({ ok: true });
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "agent_control") {
            if (msg.action === "pause" || msg.action === "stop") {
              state.paused = true;
              chrome.storage.local.set({ paused: true });
              state.lastActivity = "تم إيقاف الجسر من لوحة التحكم";
            } else if (msg.action === "resume" || msg.action === "start") {
              state.paused = false;
              chrome.storage.local.set({ paused: false });
              state.lastActivity = "نشط ومستعد للقراءة";
            }
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        state.connected = false;
        socket = null;
        state.lastActivity = "غير متصل بلوحة التحكم";
      };

      ws.onerror = () => {
        state.connected = false;
        state.lastActivity = "تعذر الاتصال بالخادم المحلي";
        resolve({ ok: false, error: "تعذر الاتصال بالخادم المحلي على المنفذ " + state.localPort });
      };
    } catch (err) {
      resolve({ ok: false, error: String(err) });
    }
  });
}

async function disconnectSocket() {
  try {
    await sendBridgeMessage({ type: "disconnect" });
  } catch {
    // Ignore if already offline
  }
  if (socket) {
    socket.close();
    socket = null;
  }
  state.connected = false;
  state.lastActivity = "تم قطع الاتصال يدوياً";
}

async function syncActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (tab) {
    state.activeTabUrl = tab.url || "";
    state.activeTabTitle = tab.title || "";
    state.activeTabIsQureo = isAllowedQureoUrl(state.activeTabUrl);
  }
  return state;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message.type === "GET_STATE") {
      await loadConfig();
      await syncActiveTab();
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
      await chrome.storage.local.set({ localPort: port });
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
      await chrome.storage.local.set({ paused: state.paused });
      state.lastActivity = state.paused ? "متوقف مؤقتاً" : "تم استئناف الاتصال";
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
        sendResponse({ ok: false, error: "تم رصد مؤشرات اختبار رسمي. غير مسموح بأتمتة الاختبارات." });
        return;
      }

      const bridgePayload = {
        type: "extracted_content",
        tabUrl: state.activeTabUrl,
        tabTitle: state.activeTabTitle,
        lessonTitle: extracted.lessonTitle || null,
        chapterNumber: extracted.chapterNumber || null,
        lessonNumber: extracted.lessonNumber || null,
        questionText: extracted.questionText,
        lessonText: extracted.lessonText,
        isExamWarning: false,
        userConfirmed: true
      };

      const res = await sendBridgeMessage(bridgePayload);
      state.lastActivity = "تم إرسال التمرين المصرح به إلى لوحة التحكم";
      sendResponse({ ok: true, res, state });
      return;
    }

    if (message.type === "CONTENT_TAB_STATUS") {
      state.examWarning = Boolean(message.isExamWarning);
      if (sender.tab && sender.tab.url) {
        state.activeTabUrl = sender.tab.url;
        state.activeTabTitle = sender.tab.title || "";
        state.activeTabIsQureo = isAllowedQureoUrl(sender.tab.url);
      }
      if (state.connected && !state.paused) {
        await sendBridgeMessage({
          type: "tab_update",
          tabUrl: state.activeTabUrl,
          tabTitle: state.activeTabTitle,
          isExamWarning: state.examWarning
        }).catch(() => {});
      }
      sendResponse({ ok: true });
    }
  })();
  return true;
});
