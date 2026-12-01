import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Chrome, KeyRound, ShieldAlert } from 'lucide-react';
import type { AIModelOption, DashboardState } from '../../types';

interface BrowserSettingsProps {
  mode: 'browser' | 'settings';
  state: DashboardState;
  busyAction: string | null;
  onSaveAiSettings: (payload: {
    aiProvider?: 'OpenRouter' | 'Google Gemini';
    apiKey?: string;
    clearApiKey?: boolean;
    selectedModel?: string;
    freeModelsOnly?: boolean;
    dailyRequestLimit?: number;
  }) => Promise<unknown>;
  onTestAiConnection: () => Promise<{ test: { connected: boolean; message: string; label?: string } }>;
  onFetchModels: (freeOnly: boolean, provider?: 'OpenRouter' | 'Google Gemini') => Promise<AIModelOption[]>;
}

export function BrowserSettingsViews({
  mode,
  state,
  busyAction,
  onSaveAiSettings,
  onTestAiConnection,
  onFetchModels,
}: BrowserSettingsProps) {
  const { agent, settings } = state;

  const initialProvider = settings.aiProvider === 'Google Gemini' ? 'Google Gemini' : 'OpenRouter';
  const [aiProvider, setAiProvider] = useState<'OpenRouter' | 'Google Gemini'>(initialProvider);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [selectedModel, setSelectedModel] = useState(settings.selectedModel);
  const [freeModelsOnly, setFreeModelsOnly] = useState(settings.freeModelsOnly);
  const [models, setModels] = useState<AIModelOption[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setAiProvider(settings.aiProvider === 'Google Gemini' ? 'Google Gemini' : 'OpenRouter');
    setSelectedModel(settings.selectedModel);
    setFreeModelsOnly(settings.freeModelsOnly);
  }, [settings.aiProvider, settings.selectedModel, settings.freeModelsOnly]);

  useEffect(() => {
    if (mode === 'settings') {
      onFetchModels(freeModelsOnly, aiProvider)
        .then((list) => {
          setModels(list);
          if (list.length > 0 && !list.some((m) => m.id === selectedModel)) {
            if (aiProvider === 'Google Gemini' && !selectedModel.startsWith('gemini-')) {
              setSelectedModel(list[0].id);
            } else if (aiProvider === 'OpenRouter' && selectedModel.startsWith('gemini-')) {
              setSelectedModel(list[0].id);
            }
          }
        })
        .catch(() => {});
    }
  }, [mode, freeModelsOnly, aiProvider, onFetchModels]);

  async function handleSaveAi(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setErrorMsg(null);
    try {
      await onSaveAiSettings({
        aiProvider,
        apiKey: aiProvider === 'OpenRouter' ? apiKeyInput.trim() || undefined : undefined,
        selectedModel,
        freeModelsOnly,
        dailyRequestLimit: 0,
      });
      setApiKeyInput('');
      setFeedback(`تم حفظ إعدادات ${aiProvider} بنجاح على الخادم المحلي.`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر حفظ الإعدادات.');
    }
  }

  async function handleTestConnection() {
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await onTestAiConnection();
      if (res.test.connected) {
        setFeedback(res.test.message);
      } else {
        setErrorMsg(res.test.message);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'فشل اختبار الاتصال.');
    }
  }

  async function handleClearKey() {
    setFeedback(null);
    setErrorMsg(null);
    await onSaveAiSettings({ clearApiKey: true });
    setFeedback('تم مسح مفتاح API من الخادم.');
  }

  if (mode === 'browser') {
    return (
      <div className="space-y-6">
        <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2.5">
              <Chrome className="w-5 h-5 text-blue-400" />
              <div>
                <h2 className="text-base font-semibold text-slate-100">حالة إضافة QUREO Agent Connector</h2>
                <p className="text-xs text-slate-400">جسر تواصل محلي مقتصر على متصفح Google Chrome ونطاق QUREO</p>
              </div>
            </div>
            <span
              className={`text-xs font-semibold ${
                agent.extensionConnected ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {agent.extensionConnected ? 'متصل بالمتصفح' : 'غير متصل'}
            </span>
          </div>

          <dl className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-4 space-y-1">
              <dt className="text-xs text-slate-400">التبويب النشط</dt>
              <dd className="text-slate-100 font-medium truncate">{agent.activeTabTitle || 'لا يوجد تبويب متصل'}</dd>
            </div>
            <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-4 space-y-1">
              <dt className="text-xs text-slate-400">رابط النطاق</dt>
              <dd dir="ltr" className="text-slate-200 font-mono text-xs truncate text-right">
                {agent.activeTabUrl || '—'}
              </dd>
            </div>
            <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-4 space-y-1">
              <dt className="text-xs text-slate-400">حالة الإيقاف المؤقت من الإضافة</dt>
              <dd className="text-slate-100">{agent.extensionPaused ? 'متوقفة مؤقتاً' : 'نشطة'}</dd>
            </div>
            <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-4 space-y-1">
              <dt className="text-xs text-slate-400">اللغة والدرس التالي المرصود</dt>
              <dd className="text-slate-100 text-xs">
                {agent.detectedLanguage ? `اللغة: ${agent.detectedLanguage}` : 'غير محددة بعد'}
                {agent.pendingNextUrl ? ` · متاح: ${agent.pendingNextLabel || 'الدرس التالي'}` : ''}
              </dd>
            </div>
            <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-4 space-y-1">
              <dt className="text-xs text-slate-400">حماية الاختبارات الرسمية</dt>
              <dd className={agent.examDetected ? 'text-red-400 font-semibold' : 'text-emerald-400'}>
                {agent.examDetected ? 'تم رصد صفحة اختبار — محظور' : 'آمن — وضع التدريب المصرح به'}
              </dd>
            </div>
          </dl>
        </section>

        <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-4">
          <h3 className="text-base font-semibold text-slate-100 border-b border-slate-800 pb-3">
            خطوات تثبيت إضافة Chrome على Windows 11
          </h3>
          <ol className="space-y-2.5 text-sm text-slate-300 list-decimal list-inside">
            <li>
              افتح متصفح Google Chrome وانتقل إلى العنوان{' '}
              <code dir="ltr" className="bg-[#0B0F17] px-2 py-0.5 rounded text-blue-300 font-mono text-xs">
                chrome://extensions
              </code>
            </li>
            <li>فعّل خيار وضع المطور (Developer mode) في أعلى الصفحة.</li>
            <li>
              اضغط على زر تحميل إضافة غير مضغوطة (Load unpacked) واختر مجلد{' '}
              <code dir="ltr" className="bg-[#0B0F17] px-2 py-0.5 rounded text-blue-300 font-mono text-xs">
                extension
              </code>{' '}
              داخل مجلد المشروع.
            </li>
            <li>
              افتح درس التدريب على منصة QUREO، ثم اضغط على أيقونة الإضافة وحدد المنفذ{' '}
              <code dir="ltr" className="font-mono text-xs text-slate-100">8000</code> (أو منفذ التشغيل الحالي) ثم اضغط
              اتصال.
            </li>
          </ol>
          <p className="text-xs text-slate-400 pt-2">
            الإضافة تستخدم أقل صلاحيات ممكنة (activeTab و storage و alarms للاتصال المستقر) ومقيدة بنطاقات QUREO و localhost فقط، ولا تقرأ كلمات
            المرور أو رموز الجلسة مطلقاً.
          </p>
        </section>
      </div>
    );
  }

  // AI Settings View
  return (
    <div className="space-y-6">
      <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-5 h-5 text-blue-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-100">إعدادات مزود الذكاء الاصطناعي ({aiProvider})</h2>
              <p className="text-xs text-slate-400">
                اختر OpenRouter أو Google Gemini لتحليل التدريبات وشرح الأكواد عبر الخادم المحلي فقط.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs font-semibold">
            {settings.aiConnected ? (
              <span className="flex items-center gap-1.5 text-emerald-400">
                <CheckCircle2 className="w-4 h-4" />
                <span>متصل</span>
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-slate-400">
                <ShieldAlert className="w-4 h-4 text-amber-400" />
                <span>غير متصل مبدئياً</span>
              </span>
            )}
          </div>
        </div>

        <form onSubmit={handleSaveAi} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="space-y-1.5 text-xs">
              <span className="text-slate-300 block">مزود الذكاء الاصطناعي</span>
              <select
                value={aiProvider}
                onChange={(e) => setAiProvider(e.target.value as 'OpenRouter' | 'Google Gemini')}
                className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-slate-100"
              >
                <option value="OpenRouter">OpenRouter</option>
                <option value="Google Gemini">Google Gemini</option>
              </select>
            </label>

            {aiProvider === 'OpenRouter' ? (
              <label className="space-y-1.5 text-xs">
                <span className="text-slate-300 block">
                  مفتاح OpenRouter API{' '}
                  {settings.hasApiKey && (
                    <span className="font-mono text-emerald-400">({settings.apiKeyMasked})</span>
                  )}
                </span>
                <input
                  dir="ltr"
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={settings.hasApiKey ? 'اتركه فارغاً للإبقاء على المفتاح المحفوظ' : 'sk-or-v1-...'}
                  className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2.5 text-sm font-mono text-slate-100"
                />
              </label>
            ) : (
              <div className="space-y-1.5 text-xs">
                <span className="text-slate-300 block">تهيئة Google Gemini</span>
                <div className="bg-[#0B0F17] border border-slate-800 rounded-lg px-3 py-2.5 text-xs">
                  {settings.hasGeminiEnvKey ? (
                    <span className="text-emerald-400 font-medium">
                      تم رصد GEMINI_API_KEY على الخادم بنجاح
                    </span>
                  ) : (
                    <span className="text-amber-300">
                      يُقرأ GEMINI_API_KEY تلقائياً من ملف <code dir="ltr" className="font-mono">.env</code> على الخادم أو من Secrets
                    </span>
                  )}
                </div>
              </div>
            )}

            <label className="space-y-1.5 text-xs">
              <span className="text-slate-300 block">النموذج المختار</span>
              <select
                dir="ltr"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2.5 text-sm font-mono text-slate-100"
              >
                {!models.some((m) => m.id === selectedModel) && (
                  <option value={selectedModel}>{selectedModel}</option>
                )}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id} {m.isFree ? '(free)' : '(paid)'}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
            {aiProvider === 'OpenRouter' ? (
              <label className="flex items-center gap-3 bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={freeModelsOnly}
                  onChange={(e) => setFreeModelsOnly(e.target.checked)}
                  className="rounded border-slate-600"
                />
                <div className="text-xs">
                  <span className="block text-slate-100 font-semibold">النماذج المجانية فقط (:free)</span>
                  <span className="text-slate-400">يمنع اختيار أو استدعاء أي نموذج مدفوع تلقائياً</span>
                </div>
              </label>
            ) : (
              <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5 text-xs text-slate-300">
                <span className="block text-slate-100 font-semibold">تشغيل Google Gemini على الخادم المحلي</span>
                <span className="text-slate-400">
                  عند التشغيل على جهازك في Windows ضع <code dir="ltr" className="font-mono">GEMINI_API_KEY</code> داخل ملف <code dir="ltr" className="font-mono">.env</code> ثم اضغط حفظ واختبار الاتصال.
                </span>
              </div>
            )}

            <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5 text-xs">
              <span className="block text-slate-100 font-semibold">الحد اليومي للطلبات على المنصة</span>
              <span className="text-emerald-400">غير محدود — تم إلغاء الحد اليومي للطلبات</span>
            </div>
          </div>

          {errorMsg && <p className="text-xs text-red-400">{errorMsg}</p>}
          {feedback && <p className="text-xs text-emerald-400">{feedback}</p>}

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={busyAction === 'ai_settings'}
              className="px-5 py-2.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap"
            >
              حفظ الإعدادات
            </button>

            <button
              type="button"
              onClick={handleTestConnection}
              disabled={busyAction === 'ai_test'}
              className="px-5 py-2.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-100 border border-slate-700 hover:bg-slate-700 transition-colors whitespace-nowrap"
            >
              اختبار اتصال {aiProvider}
            </button>

            {aiProvider === 'OpenRouter' && settings.hasApiKey && (
              <button
                type="button"
                onClick={handleClearKey}
                className="px-4 py-2.5 rounded-lg text-xs font-semibold text-red-300 border border-red-500/30 hover:bg-red-600/15 transition-colors whitespace-nowrap"
              >
                إزالة المفتاح
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-slate-100 mb-4">تتبع الاستهلاك اليومي</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
          <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-4">
            <span className="text-xs text-slate-400 block">الطلبات اليوم</span>
            <span className="text-lg font-bold font-mono tabular-nums text-slate-100">
              {settings.requestsToday} <span className="text-xs font-normal text-emerald-400">(بدون حد)</span>
            </span>
          </div>
          <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-4">
            <span className="text-xs text-slate-400 block">الرموز المستخدمة اليوم (Tokens)</span>
            <span className="text-lg font-bold font-mono tabular-nums text-slate-100">
              {settings.tokensToday}
            </span>
          </div>
          <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-4">
            <span className="text-xs text-slate-400 block">تخزين المفتاح والسياسة</span>
            <span className="text-sm font-semibold text-emerald-400 block">
              {settings.freeModelsOnly ? 'مجاني فقط (:free)' : 'مخصص'}
            </span>
            <span className="text-xs text-slate-400 mt-0.5 block">
              {settings.secretStorageMode === 'windows_dpapi'
                ? 'محمي عبر Windows DPAPI'
                : 'تخزين محلي موثّق'}
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
