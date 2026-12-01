import { useCallback, useEffect, useRef, useState } from 'react';
import type { AIModelOption, DashboardState, SandboxResult } from '../types';

export function useQureoStore() {
  const [state, setState] = useState<DashboardState | null>(null);
  const [loading, setLoading] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<number | null>(null);

  const fetchState = useCallback(async () => {
    try {
      const resp = await fetch('/api/state');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as DashboardState;
      setState(data);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'تعذر الاتصال بالخادم المحلي');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchState();

    let unmounted = false;
    function connectWs() {
      if (unmounted) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/dashboard`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!unmounted) setWsConnected(true);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'state' && msg.data) {
            setState(msg.data);
          } else if (msg.type === 'activity' && msg.data) {
            setState((prev) => {
              if (!prev) return prev;
              const exists = prev.activityLogs.some((l) => l.id === msg.data.id);
              if (exists) return prev;
              return {
                ...prev,
                activityLogs: [msg.data, ...prev.activityLogs].slice(0, 80),
              };
            });
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        setWsConnected(false);
        reconnectTimer.current = window.setTimeout(connectWs, 2500);
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connectWs();

    return () => {
      unmounted = true;
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, [fetchState]);

  async function requestJson<T>(url: string, options?: RequestInit, actionKey?: string): Promise<T> {
    if (actionKey) setBusyAction(actionKey);
    try {
      const resp = await fetch(url, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.detail || data.error || `خطأ في الخادم (${resp.status})`);
      }
      return data as T;
    } finally {
      if (actionKey) setBusyAction(null);
    }
  }

  const controlAgent = async (action: 'start' | 'pause' | 'resume' | 'stop') => {
    const res = await requestJson<{ state: DashboardState }>(
      '/api/agent/control',
      { method: 'POST', body: JSON.stringify({ action }) },
      `agent_${action}`
    );
    if (res.state) setState(res.state);
    return res;
  };

  const updatePosition = async (payload: {
    startingChapter: number;
    stoppingChapter: number | null;
    startingLesson: number;
    currentChapter: number;
    currentLesson: number;
  }) => {
    const next = await requestJson<DashboardState>(
      '/api/position',
      { method: 'POST', body: JSON.stringify(payload) },
      'position'
    );
    setState(next);
    return next;
  };

  const saveChapter = async (chapterNumber: number, title?: string) => {
    const next = await requestJson<DashboardState>(
      '/api/chapters',
      { method: 'POST', body: JSON.stringify({ chapterNumber, title: title || null }) },
      'chapter'
    );
    setState(next);
    return next;
  };

  const saveLesson = async (
    chapterNumber: number,
    lessonNumber: number,
    title?: string,
    status: 'pending' | 'in_progress' | 'completed' = 'pending'
  ) => {
    const next = await requestJson<DashboardState>(
      '/api/lessons',
      { method: 'POST', body: JSON.stringify({ chapterNumber, lessonNumber, title: title || null, status }) },
      'lesson'
    );
    setState(next);
    return next;
  };

  const completeLesson = async (chapterNumber: number, lessonNumber: number, summary?: string) => {
    const next = await requestJson<DashboardState>(
      '/api/lessons/complete',
      { method: 'POST', body: JSON.stringify({ chapterNumber, lessonNumber, summary: summary || '' }) },
      'complete_lesson'
    );
    setState(next);
    return next;
  };

  const analyzePractice = async (payload: {
    chapterNumber?: number;
    lessonNumber?: number;
    questionText: string;
    sourceUrl?: string;
    codeToTest?: string;
    editorCode?: string;
    language: 'python' | 'javascript';
  }) => {
    const res = await requestJson<{
      ok: boolean;
      result: { questionId: number; aiStatus: string; testPassed: boolean | null };
      state: DashboardState;
    }>(
      '/api/practice/analyze',
      { method: 'POST', body: JSON.stringify(payload) },
      'analyze'
    );
    if (res.state) setState(res.state);
    return res;
  };

  const confirmNextLesson = async (payload: {
    userConfirmed: boolean;
    chapterNumber?: number;
    lessonNumber?: number;
    questionId?: number | null;
    summary?: string;
    nextLessonUrl?: string;
    advanceToNextChapter?: boolean;
  }) => {
    const res = await requestJson<{
      ok: boolean;
      result: {
        ok: boolean;
        reachedStoppingChapter: boolean;
        completedChapter: number;
        completedLesson: number;
        nextChapter: number;
        nextLesson: number;
      };
      state: DashboardState;
    }>(
      '/api/practice/confirm-next',
      { method: 'POST', body: JSON.stringify(payload) },
      'confirm_next'
    );
    if (res.state) setState(res.state);
    return res;
  };

  const testSandbox = async (code: string, language: 'python' | 'javascript', stdin = '') => {
    return await requestJson<SandboxResult>(
      '/api/sandbox/test',
      { method: 'POST', body: JSON.stringify({ code, language, stdin }) },
      'sandbox'
    );
  };

  const saveAiSettings = async (payload: {
    aiProvider?: 'OpenRouter' | 'Google Gemini';
    apiKey?: string;
    clearApiKey?: boolean;
    selectedModel?: string;
    freeModelsOnly?: boolean;
    dailyRequestLimit?: number;
  }) => {
    const next = await requestJson<DashboardState>(
      '/api/ai/settings',
      { method: 'POST', body: JSON.stringify(payload) },
      'ai_settings'
    );
    setState(next);
    return next;
  };

  const testAiConnection = async () => {
    const res = await requestJson<{
      test: { connected: boolean; message: string; label?: string };
      state: DashboardState;
    }>('/api/ai/test', { method: 'POST' }, 'ai_test');
    if (res.state) setState(res.state);
    return res;
  };

  const fetchModels = async (freeOnly: boolean, provider: 'OpenRouter' | 'Google Gemini' = 'OpenRouter') => {
    const res = await requestJson<{ models: AIModelOption[] }>(
      `/api/ai/models?freeOnly=${freeOnly ? 'true' : 'false'}&provider=${encodeURIComponent(provider)}`
    );
    return res.models;
  };

  const clearExamWarning = async () => {
    const res = await requestJson<{ state: DashboardState }>(
      '/api/agent/clear-exam-warning',
      { method: 'POST' },
      'clear_exam_warning'
    );
    if (res.state) setState(res.state);
    return res;
  };

  return {
    state,
    loading,
    wsConnected,
    error,
    busyAction,
    refresh: fetchState,
    controlAgent,
    clearExamWarning,
    updatePosition,
    saveChapter,
    saveLesson,
    completeLesson,
    analyzePractice,
    confirmNextLesson,
    testSandbox,
    saveAiSettings,
    testAiConnection,
    fetchModels,
  };
}
