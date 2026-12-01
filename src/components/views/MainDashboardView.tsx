import { ArrowLeft, ShieldCheck } from 'lucide-react';
import type { DashboardState, NavSection } from '../../types';
import { AgentControlBar } from '../AgentControlBar';

interface MainDashboardViewProps {
  state: DashboardState;
  busyAction: string | null;
  onControl: (action: 'start' | 'pause' | 'resume' | 'stop') => Promise<unknown>;
  onClearExamWarning: () => Promise<unknown>;
  onNavigate: (section: NavSection) => void;
}

export function MainDashboardView({
  state,
  busyAction,
  onControl,
  onClearExamWarning,
  onNavigate,
}: MainDashboardViewProps) {
  const { settings, agent, completedActivities, questions, activityLogs } = state;

  return (
    <div className="space-y-6">
      <AgentControlBar
        agent={agent}
        busyAction={busyAction}
        onControl={onControl}
        onClearExamWarning={onClearExamWarning}
      />

      {/* 4-Column Metric Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-2">
          <span className="text-xs text-slate-400">نقطة الانطلاق والموضع الحالي</span>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-100">
            الفصل {settings.currentChapter} · الدرس {settings.currentLesson}
          </div>
          <div className="text-xs text-slate-400">
            البداية الافتراضية: ف{settings.startingChapter} د{settings.startingLesson}
          </div>
        </div>

        <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-2">
          <span className="text-xs text-slate-400">متصفح العمل والإضافة</span>
          <div className="text-xl font-bold text-slate-100">{settings.browser}</div>
          <div className={`text-xs font-medium ${agent.extensionConnected ? 'text-emerald-400' : 'text-amber-400'}`}>
            {agent.extensionConnected ? 'إضافة Chrome متصلة' : 'الإضافة غير متصلة بعد'}
          </div>
        </div>

        <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-2">
          <span className="text-xs text-slate-400">مزود الذكاء الاصطناعي</span>
          <div className="text-xl font-bold text-slate-100">{settings.aiProvider}</div>
          <div className={`text-xs font-medium ${settings.aiConnected ? 'text-emerald-400' : 'text-slate-400'}`}>
            {settings.aiConnected
              ? 'متصل وجاهز للتحليل'
              : settings.aiProvider === 'Google Gemini'
                ? settings.hasGeminiEnvKey
                  ? 'تم رصد GEMINI_API_KEY — يرجى اختبار الاتصال'
                  : 'أضف GEMINI_API_KEY في ملف .env أو Secrets'
                : settings.hasApiKey
                  ? 'تم حفظ المفتاح — يرجى اختبار الاتصال'
                  : 'غير متصل مبدئياً (اختياري)'}
          </div>
        </div>

        <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-2">
          <span className="text-xs text-slate-400">سجل التدريبات في SQLite</span>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-100">
            {questions.length} سؤال · {completedActivities.length} مكتمل
          </div>
          <div className="text-xs text-slate-400 tabular-nums">
            استهلاك اليوم: {settings.requestsToday} طلب (بدون حد يومي)
          </div>
        </div>
      </div>

      {/* Main Content Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <section className="lg:col-span-7 bg-[#111827] border border-slate-800/90 rounded-xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4 border-b border-slate-800 pb-3">
              <h2 className="text-base font-semibold text-slate-100">آخر تحديثات النشاط المباشر</h2>
              <button
                type="button"
                onClick={() => onNavigate('monitor')}
                className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1 whitespace-nowrap"
              >
                <span>فتح مراقب الوكيل</span>
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            </div>

            {activityLogs.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-400">
                لم تُسجّل أحداث تشغيل بعد. اضغط على تشغيل الوكيل أو افتح المساعد الذكي لتحليل تمرين تدريبي.
              </div>
            ) : (
              <ul className="divide-y divide-slate-800/70">
                {activityLogs.slice(0, 6).map((log) => (
                  <li key={log.id} className="py-3 flex items-start justify-between gap-4 text-sm">
                    <div className="space-y-0.5 min-w-0">
                      <p className="text-slate-200">{log.message}</p>
                      {log.details && (
                        <p className="text-xs text-slate-400 truncate">{log.details}</p>
                      )}
                    </div>
                    <time className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                      {new Date(log.createdAt).toLocaleTimeString('ar-EG', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={() => onNavigate('assistant')}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap"
            >
              فتح المساعد الذكي وبيئة الاختبار
            </button>
            <button
              type="button"
              onClick={() => onNavigate('browser')}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 transition-colors whitespace-nowrap"
            >
              دليل ربط إضافة Chrome
            </button>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 transition-colors whitespace-nowrap"
            >
              إعداد OpenRouter
            </button>
          </div>
        </section>

        <section className="lg:col-span-5 bg-[#111827] border border-slate-800/90 rounded-xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-center gap-2.5 border-b border-slate-800 pb-3">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <h2 className="text-base font-semibold text-slate-100">ضوابط الأمان والاستخدام التعليمي</h2>
            </div>

            <dl className="space-y-3 text-sm">
              <div className="flex items-start justify-between gap-4 border-b border-slate-800/60 pb-2.5">
                <dt className="text-slate-400">نطاق العمل المسموح</dt>
                <dd className="text-slate-200 font-medium text-left">التمارين التدريبية المصرح بها فقط</dd>
              </div>
              <div className="flex items-start justify-between gap-4 border-b border-slate-800/60 pb-2.5">
                <dt className="text-slate-400">الاختبارات الرسمية</dt>
                <dd className="text-amber-300 font-medium text-left">محظور أتمتتها أو تسليمها تلقائياً</dd>
              </div>
              <div className="flex items-start justify-between gap-4 border-b border-slate-800/60 pb-2.5">
                <dt className="text-slate-400">كلمات المرور والرموز</dt>
                <dd className="text-slate-200 font-medium text-left">لا تُقرأ ولا تُحفظ مطلقاً</dd>
              </div>
              <div className="flex items-start justify-between gap-4 border-b border-slate-800/60 pb-2.5">
                <dt className="text-slate-400">النماذج المالية في OpenRouter</dt>
                <dd className="text-slate-200 font-medium text-left">
                  {settings.freeModelsOnly ? 'النماذج المجانية فقط مفعّل' : 'مفتوح باختيار المستخدم'}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4">
                <dt className="text-slate-400">تنفيذ الأكواد غير الموثوقة</dt>
                <dd className="text-amber-300 font-medium text-left">معطّل (فحص الصياغة فقط دون تنفيذ)</dd>
              </div>
            </dl>
          </div>

          <div className="text-xs text-slate-400 bg-[#0B0F17] border border-slate-800/80 rounded-lg p-3.5">
            النظام مصمم للعمل بخفة على Windows 11 (8GB RAM) عبر قاعدة بيانات SQLite محلية وخادم مرتبط بـ localhost فقط.
          </div>
        </section>
      </div>
    </div>
  );
}
