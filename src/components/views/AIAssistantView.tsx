import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, CheckCircle2, Play, Sparkles } from 'lucide-react';
import type { DashboardState, NavSection, SandboxResult } from '../../types';

interface AIAssistantViewProps {
  state: DashboardState;
  busyAction: string | null;
  onAnalyzePractice: (payload: {
    chapterNumber?: number;
    lessonNumber?: number;
    questionText: string;
    sourceUrl?: string;
    codeToTest?: string;
    editorCode?: string;
    language: 'python' | 'javascript';
  }) => Promise<{ ok: boolean; result: { questionId: number; aiStatus: string; testPassed: boolean | null } }>;
  onConfirmNextLesson: (payload: {
    userConfirmed: boolean;
    chapterNumber?: number;
    lessonNumber?: number;
    questionId?: number | null;
    summary?: string;
    nextLessonUrl?: string;
    advanceToNextChapter?: boolean;
  }) => Promise<{
    ok: boolean;
    result: {
      ok: boolean;
      reachedStoppingChapter: boolean;
      completedChapter: number;
      completedLesson: number;
      nextChapter: number;
      nextLesson: number;
    };
  }>;
  onTestSandbox: (code: string, language: 'python' | 'javascript', stdin?: string) => Promise<SandboxResult>;
  onNavigate: (section: NavSection) => void;
}

export function AIAssistantView({
  state,
  busyAction,
  onAnalyzePractice,
  onConfirmNextLesson,
  onTestSandbox,
  onNavigate,
}: AIAssistantViewProps) {
  const latestQuestion = state.questions[0];

  const [questionText, setQuestionText] = useState(latestQuestion?.questionText || '');
  const [language, setLanguage] = useState<'python' | 'javascript'>(
    latestQuestion?.language || (state.agent.detectedLanguage === 'javascript' ? 'javascript' : 'python')
  );
  const [code, setCode] = useState(latestQuestion?.suggestedSolution || '');
  const [stdin, setStdin] = useState('');
  const [sandboxRes, setSandboxRes] = useState<SandboxResult | null>(null);
  const [confirmNextChecked, setConfirmNextChecked] = useState(false);
  const [advanceChapter, setAdvanceChapter] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const lastSyncedQuestionId = useRef<number | null>(latestQuestion?.id ?? null);

  // Sync newly extracted or analyzed questions received via WebSocket
  useEffect(() => {
    if (!latestQuestion) return;
    if (lastSyncedQuestionId.current !== latestQuestion.id) {
      lastSyncedQuestionId.current = latestQuestion.id;
      setQuestionText(latestQuestion.questionText || '');
      setLanguage(latestQuestion.language || 'python');
      setCode(latestQuestion.suggestedSolution || '');
      setSandboxRes(null);
      setConfirmNextChecked(false);
    }
  }, [latestQuestion]);

  useEffect(() => {
    if (!latestQuestion && (state.agent.detectedLanguage === 'python' || state.agent.detectedLanguage === 'javascript')) {
      setLanguage(state.agent.detectedLanguage);
    }
  }, [state.agent.detectedLanguage, latestQuestion]);

  async function handleAnalyze(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (!questionText.trim()) {
      setErrorMsg('يرجى إدخال نص التمرين التدريبي أولاً أو إرساله عبر إضافة Chrome.');
      return;
    }
    try {
      const res = await onAnalyzePractice({
        chapterNumber: state.settings.currentChapter,
        lessonNumber: state.settings.currentLesson,
        questionText: questionText.trim(),
        editorCode: code.trim() || undefined,
        codeToTest: code.trim() || undefined,
        language,
      });
      if (res.result.aiStatus === 'openrouter_not_connected') {
        setInfoMsg(
          'تم استخراج المتطلبات وحفظ التمرين في SQLite، ولكن OpenRouter غير متصل حالياً لتوليد الحل بالذكاء الاصطناعي.'
        );
      } else {
        setInfoMsg('تم تحليل التمرين وحفظ النتيجة في سجل الأسئلة.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر تحليل التمرين.');
    }
  }

  async function handleRunSandbox() {
    setErrorMsg(null);
    if (!code.trim()) {
      setErrorMsg('اكتب الكود أولاً لفحص صياغته.');
      return;
    }
    try {
      const res = await onTestSandbox(code, language, stdin);
      setSandboxRes(res);
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر فحص صياغة الكود.');
    }
  }

  async function handleConfirmNext() {
    setErrorMsg(null);
    setInfoMsg(null);
    if (!confirmNextChecked) {
      setErrorMsg('يرجى تحديد مربع التأكيد قبل إتمام الدرس والانتقال إلى الدرس التالي.');
      return;
    }
    try {
      const res = await onConfirmNextLesson({
        userConfirmed: true,
        chapterNumber: state.settings.currentChapter,
        lessonNumber: state.settings.currentLesson,
        questionId: latestQuestion?.id ?? state.agent.lastQuestionId ?? null,
        nextLessonUrl: state.agent.pendingNextUrl || undefined,
        advanceToNextChapter: advanceChapter,
      });
      setConfirmNextChecked(false);
      setAdvanceChapter(false);
      if (res.result.reachedStoppingChapter) {
        setInfoMsg(
          `تم تسجيل إتمام الفصل ${res.result.completedChapter} الدرس ${res.result.completedLesson} والتوقف عند فصل التوقف المحدد (${state.settings.stoppingChapter}).`
        );
      } else {
        setInfoMsg(
          `تم تسجيل إتمام الدرس والانتقال إلى الفصل ${res.result.nextChapter} · الدرس ${res.result.nextLesson}. افتح الدرس الجديد في Chrome وأرسل التمرين عند جاهزيتك.`
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر تأكيد الانتقال إلى الدرس التالي.');
    }
  }

  return (
    <div className="space-y-6">
      {!state.settings.aiConnected && (
        <div className="bg-[#111827] border border-amber-500/30 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5 text-sm">
            <p className="font-semibold text-amber-300">
              مزود الذكاء الاصطناعي ({state.settings.aiProvider}) غير متصل حالياً
            </p>
            <p className="text-xs text-slate-300">
              يمكنك استخدام استخراج المتطلبات المحلي وفحص صياغة الأكواد مباشرة، أو ربط OpenRouter / Google Gemini لتوليد الحلول والشروحات.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500/20 text-amber-200 border border-amber-500/30 hover:bg-amber-500/30 whitespace-nowrap"
          >
            إعدادات الذكاء الاصطناعي
          </button>
        </div>
      )}

      {(state.agent.awaitingNextConfirmation || latestQuestion) && (
        <section className="bg-[#111827] border border-blue-500/30 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0" />
              <h2 className="text-sm font-semibold text-slate-100">
                تأكيد إتمام التمرين والانتقال إلى الدرس التدريبي التالي
              </h2>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              الموضع الحالي: ف{state.settings.currentChapter} · د{state.settings.currentLesson}
              {state.settings.stoppingChapter !== null ? ` · التوقف عند ف${state.settings.stoppingChapter}` : ''}
            </span>
          </div>

          <p className="text-xs text-slate-300 leading-relaxed">
            لا يتم إرسال الإجابات تلقائياً أو الانتقال إلى الدرس التالي دون تأكيدك الصريح. بعد مراجعة الحل وتجربته بنفسك في QUREO، يمكنك تسجيل إتمام هذا الدرس والانتقال للخطوة التالية.
          </p>

          {state.agent.pendingNextUrl && (
            <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
              <span>الرابط المرصود في QUREO:</span>
              <span className="text-blue-300">{state.agent.pendingNextLabel || 'الدرس التالي'}</span>
              <span dir="ltr" className="font-mono text-slate-400 truncate max-w-md">
                {state.agent.pendingNextUrl}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmNextChecked}
                  onChange={(e) => setConfirmNextChecked(e.target.checked)}
                />
                <span>أؤكد مراجعة الحل وإتمام هذا الدرس التدريبي والانتقال إلى الدرس التالي</span>
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={advanceChapter}
                  onChange={(e) => setAdvanceChapter(e.target.checked)}
                />
                <span>نهاية الفصل الحالي — الانتقال إلى الفصل {state.settings.currentChapter + 1} · الدرس 1</span>
              </label>
            </div>

            <button
              type="button"
              onClick={handleConfirmNext}
              disabled={busyAction === 'confirm_next' || state.agent.examDetected}
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 transition-colors disabled:opacity-45 whitespace-nowrap"
            >
              <span>تأكيد إتمام الدرس والانتقال للتالي</span>
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Practice Question Analyzer */}
        <section className="lg:col-span-6 bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">تحليل التمرين التدريبي</h2>
              <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                الفصل {state.settings.currentChapter} · الدرس {state.settings.currentLesson}
                {state.agent.detectedLanguage ? ` · اللغة المرصودة: ${state.agent.detectedLanguage}` : ''}
              </p>
            </div>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as 'python' | 'javascript')}
              className="bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100"
              aria-label="لغة البرمجة"
            >
              <option value="python">Python</option>
              <option value="javascript">JavaScript</option>
            </select>
          </div>

          <form onSubmit={handleAnalyze} className="space-y-4">
            <label className="block space-y-1.5 text-xs">
              <span className="text-slate-300 block">نص التمرين أو السؤال من QUREO</span>
              <textarea
                rows={7}
                value={questionText}
                onChange={(e) => setQuestionText(e.target.value)}
                placeholder="الصق هنا نص التمرين التدريبي المصرح به، أو أرسله مباشرة من إضافة Chrome..."
                className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg p-3 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
            </label>

            {errorMsg && <p className="text-xs text-red-400">{errorMsg}</p>}
            {infoMsg && <p className="text-xs text-blue-300">{infoMsg}</p>}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={busyAction === 'analyze'}
                className="flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>تحليل التمرين وحفظه</span>
              </button>
            </div>
          </form>

          {latestQuestion && (
            <div className="pt-4 border-t border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span>آخر تحليل محفوظ (رقم {latestQuestion.id})</span>
                <span className="font-mono">{latestQuestion.aiProviderStatus}</span>
              </div>
              {latestQuestion.sourceUrl && (
                <div dir="ltr" className="text-[11px] font-mono text-slate-400 truncate text-right">
                  {latestQuestion.sourceUrl}
                </div>
              )}
              <div className="text-xs text-slate-300 space-y-1">
                <span className="text-slate-400 block">المتطلبات المستخرجة:</span>
                <p className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3 leading-relaxed">
                  {latestQuestion.extractedRequirements || '—'}
                </p>
              </div>
              <div className="text-xs text-slate-300 space-y-1">
                <span className="text-slate-400 block">الشرح والتوضيح:</span>
                <p className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3 leading-relaxed whitespace-pre-wrap">
                  {latestQuestion.explanation || '—'}
                </p>
              </div>
              {latestQuestion.suggestedSolution && (
                <button
                  type="button"
                  onClick={() => setCode(latestQuestion.suggestedSolution)}
                  className="text-xs text-blue-400 hover:text-blue-300"
                >
                  نسخ الحل المقترح إلى محرر الفحص
                </button>
              )}
            </div>
          )}
        </section>

        {/* Syntax Inspection Panel (Untrusted Execution Disabled) */}
        <section className="lg:col-span-6 bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-4 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-100">فحص صياغة الكود (التنفيذ التلقائي معطّل)</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  يتم التحقق من سلامة الصياغة فقط؛ تنفيذ الأكواد غير الموثوقة معطّل لعدم توفر بيئة عزل آمنة.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRunSandbox}
                disabled={busyAction === 'sandbox'}
                className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                <span>فحص الصياغة</span>
              </button>
            </div>

            <label className="block space-y-1.5 text-xs">
              <span className="text-slate-300 block">الكود البرمجي ({language})</span>
              <textarea
                dir="ltr"
                rows={10}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={
                  language === 'python'
                    ? 'x = 5\ny = 7\nprint(x + y)'
                    : 'const x = 5;\nconst y = 7;\nconsole.log(x + y);'
                }
                className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg p-3 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500"
              />
            </label>

            <label className="block space-y-1.5 text-xs">
              <span className="text-slate-300 block">ملاحظات أو مدخلات مرجعية (للحفظ فقط)</span>
              <input
                dir="ltr"
                type="text"
                value={stdin}
                onChange={(e) => setStdin(e.target.value)}
                placeholder="مثال: 10"
                className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
              />
            </label>
          </div>

          <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">نتيجة فحص الصياغة وحالة التنفيذ</span>
              {sandboxRes && (
                <span className={sandboxRes.syntaxValid ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                  {sandboxRes.syntaxValid ? 'الصياغة سليمة (التنفيذ معطّل)' : 'خطأ في الصياغة'}
                </span>
              )}
            </div>
            <pre dir="rtl" className="text-xs text-slate-200 whitespace-pre-wrap max-h-40 overflow-y-auto leading-relaxed">
              {sandboxRes
                ? [sandboxRes.stdout, sandboxRes.stderr].filter(Boolean).join('\n')
                : 'اضغط "فحص الصياغة" للتحقق من بناء الجملة دون تنفيذ الكود.'}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
}
