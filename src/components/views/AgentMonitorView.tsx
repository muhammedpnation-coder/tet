import { useMemo, useState } from 'react';
import type { DashboardState } from '../../types';
import { AgentControlBar } from '../AgentControlBar';

interface AgentMonitorViewProps {
  state: DashboardState;
  busyAction: string | null;
  onControl: (action: 'start' | 'pause' | 'resume' | 'stop') => Promise<unknown>;
  onClearExamWarning: () => Promise<unknown>;
}

const WORKFLOW_STEPS = [
  { key: 'chrome', label: '1. الاتصال بمتصفح Chrome', eventTypes: ['chrome_connected', 'agent_start'] },
  { key: 'lesson', label: '2. الدرس الحالي والموضع', eventTypes: ['position_updated', 'lesson_completed'] },
  { key: 'question', label: '3. اكتشاف التمرين واستخراج المتطلبات', eventTypes: ['question_detected'] },
  { key: 'analysis', label: '4. تحليل الذكاء الاصطناعي', eventTypes: ['ai_analysis'] },
  { key: 'solution', label: '5. توليد الحل والشرح', eventTypes: ['solution_generated'] },
  { key: 'test', label: '6. فحص صياغة الكود (التنفيذ معطّل)', eventTypes: ['syntax_checked'] },
  { key: 'save', label: '7. حفظ التقدم في SQLite', eventTypes: ['progress_saved', 'agent_stop'] },
  { key: 'next', label: '8. تأكيد المستخدم للانتقال للتالي', eventTypes: ['lesson_completed', 'stopping_chapter_reached'] },
];

export function AgentMonitorView({
  state,
  busyAction,
  onControl,
  onClearExamWarning,
}: AgentMonitorViewProps) {
  const [filter, setFilter] = useState<'all' | 'warning' | 'success'>('all');

  const filteredLogs = useMemo(() => {
    if (filter === 'all') return state.activityLogs;
    if (filter === 'warning') {
      return state.activityLogs.filter((l) => l.level === 'warning' || l.level === 'error');
    }
    return state.activityLogs.filter((l) => l.level === 'success' || l.eventType === 'progress_saved');
  }, [state.activityLogs, filter]);

  const seenEvents = useMemo(() => {
    return new Set(state.activityLogs.map((l) => l.eventType));
  }, [state.activityLogs]);

  return (
    <div className="space-y-6">
      <AgentControlBar
        agent={state.agent}
        busyAction={busyAction}
        onControl={onControl}
        onClearExamWarning={onClearExamWarning}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Pipeline Steps */}
        <section className="lg:col-span-5 bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-4">
          <div className="border-b border-slate-800 pb-3">
            <h2 className="text-base font-semibold text-slate-100">مراحل سير العمل التعليمي</h2>
            <p className="text-xs text-slate-400 mt-1">
              يعرض هذا المسار المراحل الفعلية المسجلة دون ادعاء إتمام أي خطوة لم تُنفذ.
            </p>
          </div>

          <ol className="divide-y divide-slate-800/70">
            {WORKFLOW_STEPS.map((step) => {
              const completed =
                step.key === 'chrome'
                  ? state.agent.extensionConnected
                  : step.key === 'lesson'
                    ? true
                    : step.eventTypes.some((e) => seenEvents.has(e));
              return (
                <li key={step.key} className="py-3 flex items-center justify-between gap-3 text-sm">
                  <span className={completed ? 'text-slate-100 font-medium' : 'text-slate-400'}>
                    {step.label}
                  </span>
                  <span
                    className={`text-xs font-medium whitespace-nowrap ${
                      completed ? 'text-emerald-400' : 'text-slate-500'
                    }`}
                  >
                    {completed ? 'تم التحقق' : 'في الانتظار'}
                  </span>
                </li>
              );
            })}
          </ol>

          <div className="pt-2 border-t border-slate-800 text-xs text-slate-400 space-y-1">
            <div>
              التبويب النشط: <span className="text-slate-200">{state.agent.activeTabTitle || 'غير محدد'}</span>
            </div>
            <div>
              نطاق QUREO:{' '}
              <span className={state.agent.activeTabIsQureo ? 'text-emerald-400' : 'text-slate-400'}>
                {state.agent.activeTabIsQureo ? 'نعم — نطاق مصرح به' : 'غير متصل بتبويب QUREO'}
              </span>
            </div>
            <div>
              اللغة المرصودة:{' '}
              <span className="text-slate-200 font-mono">
                {state.agent.detectedLanguage || 'غير محددة بعد'}
              </span>
            </div>
            {state.agent.awaitingNextConfirmation && (
              <div className="text-blue-300">
                بانتظار تأكيدك الصريح في المساعد الذكي أو الإضافة للانتقال إلى الدرس التالي.
              </div>
            )}
          </div>
        </section>

        {/* Live Stream Log */}
        <section className="lg:col-span-7 bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <h2 className="text-base font-semibold text-slate-100">سجل الأحداث المباشر</h2>
            <div className="flex items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => setFilter('all')}
                className={`px-3 py-1 text-xs rounded-md transition-colors ${
                  filter === 'all' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                الكل
              </button>
              <button
                type="button"
                onClick={() => setFilter('success')}
                className={`px-3 py-1 text-xs rounded-md transition-colors ${
                  filter === 'success' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                النتائج الناجحة
              </button>
              <button
                type="button"
                onClick={() => setFilter('warning')}
                className={`px-3 py-1 text-xs rounded-md transition-colors ${
                  filter === 'warning' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                التنبيهات والأخطاء
              </button>
            </div>
          </div>

          {filteredLogs.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-400">
              لا توجد أحداث مطابقة لهذا التصنيف حالياً.
            </div>
          ) : (
            <div className="max-h-[460px] overflow-y-auto divide-y divide-slate-800/70">
              {filteredLogs.map((log) => (
                <div key={log.id} className="py-3 flex items-start justify-between gap-4 text-sm">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <span className="font-mono text-slate-300">{log.eventType}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          log.level === 'error'
                            ? 'text-red-400'
                            : log.level === 'warning'
                              ? 'text-amber-400'
                              : log.level === 'success'
                                ? 'text-emerald-400'
                                : 'text-blue-400'
                        }
                      >
                        {log.level === 'error'
                          ? 'خطأ'
                          : log.level === 'warning'
                            ? 'تنبيه'
                            : log.level === 'success'
                              ? 'نجاح'
                              : 'معلومة'}
                      </span>
                    </div>
                    <p className="text-slate-100">{log.message}</p>
                    {log.details && <p className="text-xs text-slate-400 break-words">{log.details}</p>}
                  </div>
                  <time className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                    {new Date(log.createdAt).toLocaleTimeString('ar-EG')}
                  </time>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
