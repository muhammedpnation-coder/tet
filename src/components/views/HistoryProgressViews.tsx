import { useEffect, useMemo, useState } from 'react';
import type { DashboardState, QuestionRecord } from '../../types';

interface HistoryProgressProps {
  mode: 'history' | 'progress';
  state: DashboardState;
  onCompleteLesson: (chapterNumber: number, lessonNumber: number, summary?: string) => Promise<unknown>;
  onUpdatePosition: (payload: {
    startingChapter: number;
    stoppingChapter: number | null;
    startingLesson: number;
    currentChapter: number;
    currentLesson: number;
  }) => Promise<unknown>;
}

export function HistoryProgressViews({
  mode,
  state,
  onCompleteLesson,
  onUpdatePosition,
}: HistoryProgressProps) {
  const [search, setSearch] = useState('');
  const [selectedQuestion, setSelectedQuestion] = useState<QuestionRecord | null>(
    state.questions[0] || null
  );

  useEffect(() => {
    if (state.questions.length === 0) {
      setSelectedQuestion(null);
      return;
    }
    if (!selectedQuestion) {
      setSelectedQuestion(state.questions[0]);
      return;
    }
    const updatedMatch = state.questions.find((q) => q.id === selectedQuestion.id);
    if (!updatedMatch) {
      setSelectedQuestion(state.questions[0]);
    } else if (updatedMatch !== selectedQuestion) {
      setSelectedQuestion(updatedMatch);
    }
  }, [state.questions, selectedQuestion]);

  const filteredQuestions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return state.questions;
    return state.questions.filter(
      (item) =>
        item.questionText.toLowerCase().includes(q) ||
        item.explanation.toLowerCase().includes(q) ||
        `ف${item.chapterNumber}`.includes(q)
    );
  }, [state.questions, search]);

  if (mode === 'history') {
    return (
      <div className="space-y-6">
        <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                سجل الأسئلة والتمارين ({filteredQuestions.length})
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                جميع الأسئلة والشروحات ونتائج الاختبار محفوظة محلياً في SQLite.
              </p>
            </div>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث في الأسئلة أو الشرح..."
              className="w-64 bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
            />
          </div>

          {filteredQuestions.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-400">
              لا توجد تمارين مسجلة حتى الآن. استخدم المساعد الذكي أو إضافة Chrome لإضافة أول تمرين.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 divide-y divide-slate-800/70 max-h-[520px] overflow-y-auto">
                {filteredQuestions.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedQuestion(item)}
                    className={`w-full text-right py-3.5 px-3 transition-colors hover:bg-slate-800/40 ${
                      selectedQuestion?.id === item.id ? 'bg-slate-800/60' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
                      <span className="font-mono tabular-nums text-slate-300">
                        ف{item.chapterNumber} · د{item.lessonNumber}
                      </span>
                      <span
                        className={
                          item.testPassed === true
                            ? 'text-emerald-400'
                            : item.testPassed === false
                              ? 'text-amber-400'
                              : 'text-slate-500'
                        }
                      >
                        {item.testPassed === true
                          ? 'اختبار ناجح'
                          : item.testPassed === false
                            ? 'فشل الاختبار'
                            : 'بدون اختبار كود'}
                      </span>
                    </div>
                    <p className="text-sm text-slate-100 line-clamp-2">{item.questionText}</p>
                  </button>
                ))}
              </div>

              <div className="lg:col-span-7 bg-[#0B0F17] border border-slate-800 rounded-xl p-5 space-y-4">
                {selectedQuestion ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3 text-xs text-slate-400">
                      <span className="font-mono tabular-nums text-slate-200">
                        تمرين #{selectedQuestion.id} · الفصل {selectedQuestion.chapterNumber} الدرس{' '}
                        {selectedQuestion.lessonNumber}
                      </span>
                      <time className="font-mono tabular-nums">
                        {new Date(selectedQuestion.createdAt).toLocaleString('ar-EG')}
                      </time>
                    </div>

                    <div className="space-y-1.5">
                      <h3 className="text-xs font-semibold text-slate-400">نص السؤال</h3>
                      <p className="text-sm text-slate-100 whitespace-pre-wrap">{selectedQuestion.questionText}</p>
                    </div>

                    <div className="space-y-1.5">
                      <h3 className="text-xs font-semibold text-slate-400">المتطلبات المستخرجة</h3>
                      <p className="text-xs text-slate-300 leading-relaxed">
                        {selectedQuestion.extractedRequirements || '—'}
                      </p>
                    </div>

                    {selectedQuestion.suggestedSolution && (
                      <div className="space-y-1.5">
                        <h3 className="text-xs font-semibold text-slate-400">الحل المقترح</h3>
                        <pre dir="ltr" className="bg-[#111827] border border-slate-800 rounded-lg p-3 text-xs font-mono text-slate-100 overflow-x-auto">
                          {selectedQuestion.suggestedSolution}
                        </pre>
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <h3 className="text-xs font-semibold text-slate-400">الشرح والنتيجة</h3>
                      <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">
                        {selectedQuestion.explanation || '—'}
                      </p>
                    </div>

                    {selectedQuestion.testOutput && (
                      <div className="space-y-1.5">
                        <h3 className="text-xs font-semibold text-slate-400">مخرجات الاختبار المقيد</h3>
                        <pre dir="ltr" className="bg-[#111827] border border-slate-800 rounded-lg p-3 text-xs font-mono text-slate-200 overflow-x-auto">
                          {selectedQuestion.testOutput}
                        </pre>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-slate-400">اختر تمريناً من القائمة لعرض تفاصيله.</p>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    );
  }

  // Progress Tracker View
  const completedLessons = state.lessons.filter((l) => l.status === 'completed');

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-1.5">
          <span className="text-xs text-slate-400">آخر موضع محفوظ</span>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-100">
            الفصل {state.settings.currentChapter} · الدرس {state.settings.currentLesson}
          </div>
          <button
            type="button"
            onClick={() =>
              onUpdatePosition({
                startingChapter: state.settings.startingChapter,
                stoppingChapter: state.settings.stoppingChapter,
                startingLesson: state.settings.startingLesson,
                currentChapter: state.settings.currentChapter,
                currentLesson: state.settings.currentLesson,
              })
            }
            className="text-xs text-blue-400 hover:text-blue-300 pt-1"
          >
            تثبيت الموضع للاستئناف
          </button>
        </div>

        <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-1.5">
          <span className="text-xs text-slate-400">الدروس التدريبية المكتملة</span>
          <div className="text-xl font-bold font-mono tabular-nums text-emerald-400">
            {completedLessons.length}
          </div>
          <span className="text-xs text-slate-400">من إجمالي {state.lessons.length} درس مسجل</span>
        </div>

        <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-1.5">
          <span className="text-xs text-slate-400">الأنشطة التدريبية المنجزة</span>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-100">
            {state.completedActivities.length}
          </div>
          <button
            type="button"
            onClick={() =>
              onCompleteLesson(state.settings.currentChapter, state.settings.currentLesson)
            }
            className="text-xs text-emerald-400 hover:text-emerald-300 pt-1"
          >
            تسجيل إتمام الدرس الحالي والانتقال للتالي
          </button>
        </div>
      </div>

      <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-100 border-b border-slate-800 pb-3">
          سجل الأنشطة المكتملة
        </h2>
        {state.completedActivities.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-400">
            لم يتم تسجيل أنشطة تدريبية مكتملة بعد.
          </p>
        ) : (
          <ul className="divide-y divide-slate-800/70">
            {state.completedActivities.map((act) => (
              <li key={act.id} className="py-3 flex items-center justify-between gap-4 text-sm">
                <div className="space-y-0.5">
                  <span className="text-slate-100 font-medium">{act.summary}</span>
                  <div className="text-xs text-slate-400 font-mono tabular-nums">
                    الفصل {act.chapterNumber} · الدرس {act.lessonNumber}
                  </div>
                </div>
                <time className="text-xs font-mono tabular-nums text-slate-500">
                  {new Date(act.completedAt).toLocaleString('ar-EG')}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
