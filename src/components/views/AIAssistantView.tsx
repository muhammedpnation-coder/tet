import { useState, type FormEvent } from 'react';
import { Play, Sparkles } from 'lucide-react';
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
    language: 'python' | 'javascript';
  }) => Promise<{ ok: boolean; result: { questionId: number; aiStatus: string; testPassed: boolean | null } }>;
  onTestSandbox: (code: string, language: 'python' | 'javascript', stdin?: string) => Promise<SandboxResult>;
  onNavigate: (section: NavSection) => void;
}

export function AIAssistantView({
  state,
  busyAction,
  onAnalyzePractice,
  onTestSandbox,
  onNavigate,
}: AIAssistantViewProps) {
  const latestQuestion = state.questions[0];

  const [questionText, setQuestionText] = useState(latestQuestion?.questionText || '');
  const [language, setLanguage] = useState<'python' | 'javascript'>(latestQuestion?.language || 'python');
  const [code, setCode] = useState(latestQuestion?.suggestedSolution || '');
  const [stdin, setStdin] = useState('');
  const [sandboxRes, setSandboxRes] = useState<SandboxResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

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
      setErrorMsg('اكتب الكود أولاً لتشغيله في بيئة الاختبار المقيدة.');
      return;
    }
    try {
      const res = await onTestSandbox(code, language, stdin);
      setSandboxRes(res);
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر تشغيل بيئة الاختبار.');
    }
  }

  return (
    <div className="space-y-6">
      {!state.settings.aiConnected && (
        <div className="bg-[#111827] border border-amber-500/30 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5 text-sm">
            <p className="font-semibold text-amber-300">مزود OpenRouter غير متصل حالياً</p>
            <p className="text-xs text-slate-300">
              يمكنك استخدام استخراج المتطلبات المحلي واختبار الأكواد في البيئة المقيدة مباشرة، أو ربط OpenRouter لتوليد الحلول والشروحات.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500/20 text-amber-200 border border-amber-500/30 hover:bg-amber-500/30 whitespace-nowrap"
          >
            إعداد OpenRouter
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Practice Question Analyzer */}
        <section className="lg:col-span-6 bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">تحليل التمرين التدريبي</h2>
              <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                الفصل {state.settings.currentChapter} · الدرس {state.settings.currentLesson}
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
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>آخر تحليل محفوظ (رقم {latestQuestion.id})</span>
                <span className="font-mono">{latestQuestion.aiProviderStatus}</span>
              </div>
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
                  نسخ الحل المقترح إلى محرر الاختبار المقيد
                </button>
              )}
            </div>
          )}
        </section>

        {/* Restricted Code Testing Sandbox */}
        <section className="lg:col-span-6 bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-4 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-100">بيئة اختبار الكود المقيدة</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  تنفيذ معزول بمهلة 3 ثوانٍ مع حظر أوامر النظام والشبكة والملفات.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRunSandbox}
                disabled={busyAction === 'sandbox'}
                className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                <span>تشغيل الاختبار</span>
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
              <span className="text-slate-300 block">مدخلات القياس (stdin اختياري)</span>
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
              <span className="text-slate-400">مخرجات التنفيذ المقيد</span>
              {sandboxRes && (
                <span className={sandboxRes.passed ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                  {sandboxRes.passed ? 'نجاح (رمز الخروج 0)' : `فشل (رمز الخروج ${sandboxRes.exitCode})`}
                </span>
              )}
            </div>
            <pre dir="ltr" className="text-xs font-mono text-slate-200 whitespace-pre-wrap max-h-40 overflow-y-auto">
              {sandboxRes
                ? sandboxRes.stdout || sandboxRes.stderr || 'انتهى التنفيذ بدون مخرجات.'
                : 'اضغط "تشغيل الاختبار" لمعاينة المخرجات هنا.'}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
}
