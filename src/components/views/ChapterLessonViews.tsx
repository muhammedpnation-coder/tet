import { useEffect, useState, type FormEvent } from 'react';
import type { DashboardState } from '../../types';

interface ChapterLessonProps {
  mode: 'chapters' | 'lessons';
  state: DashboardState;
  busyAction: string | null;
  onUpdatePosition: (payload: {
    startingChapter: number;
    stoppingChapter: number | null;
    startingLesson: number;
    currentChapter: number;
    currentLesson: number;
  }) => Promise<unknown>;
  onSaveChapter: (chapterNumber: number, title?: string) => Promise<unknown>;
  onSaveLesson: (
    chapterNumber: number,
    lessonNumber: number,
    title?: string,
    status?: 'pending' | 'in_progress' | 'completed'
  ) => Promise<unknown>;
  onCompleteLesson: (chapterNumber: number, lessonNumber: number, summary?: string) => Promise<unknown>;
}

export function ChapterLessonViews({
  mode,
  state,
  busyAction,
  onUpdatePosition,
  onSaveChapter,
  onSaveLesson,
  onCompleteLesson,
}: ChapterLessonProps) {
  const { settings, chapters, lessons } = state;

  const [startCh, setStartCh] = useState(String(settings.startingChapter));
  const [stopCh, setStopCh] = useState(settings.stoppingChapter ? String(settings.stoppingChapter) : '');
  const [startLs, setStartLs] = useState(String(settings.startingLesson));
  const [currCh, setCurrCh] = useState(String(settings.currentChapter));
  const [currLs, setCurrLs] = useState(String(settings.currentLesson));

  const [newChNum, setNewChNum] = useState(String(settings.currentChapter));
  const [newChTitle, setNewChTitle] = useState('');

  const [newLsCh, setNewLsCh] = useState(String(settings.currentChapter));
  const [newLsNum, setNewLsNum] = useState(String(settings.currentLesson));
  const [newLsTitle, setNewLsTitle] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setStartCh(String(settings.startingChapter));
    setStopCh(settings.stoppingChapter ? String(settings.stoppingChapter) : '');
    setStartLs(String(settings.startingLesson));
    setCurrCh(String(settings.currentChapter));
    setCurrLs(String(settings.currentLesson));
  }, [
    settings.startingChapter,
    settings.stoppingChapter,
    settings.startingLesson,
    settings.currentChapter,
    settings.currentLesson,
  ]);

  const lastSavedLesson = lessons.find((l) => l.lastPosition);

  async function handleSavePosition(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await onUpdatePosition({
        startingChapter: Number(startCh) || 3,
        stoppingChapter: stopCh.trim() ? Number(stopCh) : null,
        startingLesson: Number(startLs) || 1,
        currentChapter: Number(currCh) || 3,
        currentLesson: Number(currLs) || 1,
      });
      setFeedback('تم حفظ إعدادات البداية والموضع الحالي في قاعدة البيانات.');
    } catch (err: any) {
      setFeedback(err?.message || 'تعذر حفظ الموضع.');
    }
  }

  async function handleResumeLastPosition() {
    if (!lastSavedLesson) return;
    setCurrCh(String(lastSavedLesson.chapterNumber));
    setCurrLs(String(lastSavedLesson.lessonNumber));
    await onUpdatePosition({
      startingChapter: settings.startingChapter,
      stoppingChapter: settings.stoppingChapter,
      startingLesson: settings.startingLesson,
      currentChapter: lastSavedLesson.chapterNumber,
      currentLesson: lastSavedLesson.lessonNumber,
    });
    setFeedback(`تم الاستئناف من الفصل ${lastSavedLesson.chapterNumber} · الدرس ${lastSavedLesson.lessonNumber}.`);
  }

  async function handleAddChapter(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await onSaveChapter(Number(newChNum), newChTitle.trim() || undefined);
      setNewChTitle('');
      setFeedback('تم حفظ سجل الفصل بنجاح.');
    } catch (err: any) {
      setFeedback(err?.message || 'تعذر حفظ الفصل.');
    }
  }

  async function handleAddLesson(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await onSaveLesson(Number(newLsCh), Number(newLsNum), newLsTitle.trim() || undefined, 'pending');
      setNewLsTitle('');
      setFeedback('تم حفظ سجل الدرس بنجاح.');
    } catch (err: any) {
      setFeedback(err?.message || 'تعذر حفظ الدرس.');
    }
  }

  return (
    <div className="space-y-6">
      {/* Position & Range Configuration */}
      <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">نقطة الانطلاق ونطاق الفصول</h2>
            <p className="text-xs text-slate-400 mt-1">
              الوضع الافتراضي: الفصل 3 · الدرس 1. لا يتم اختراع أسماء فصول أو دروس غير مسجلة من QUREO.
            </p>
          </div>
          {lastSavedLesson && (
            <button
              type="button"
              onClick={handleResumeLastPosition}
              disabled={Boolean(busyAction)}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-600/30 transition-colors whitespace-nowrap"
            >
              استئناف من آخر موضع (ف{lastSavedLesson.chapterNumber} د{lastSavedLesson.lessonNumber})
            </button>
          )}
        </div>

        <form onSubmit={handleSavePosition} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <label className="space-y-1.5 text-xs">
            <span className="text-slate-300 block">فصل البداية</span>
            <input
              type="number"
              min={1}
              max={100}
              value={startCh}
              onChange={(e) => setStartCh(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-slate-100"
            />
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="text-slate-300 block">فصل التوقف (اختياري)</span>
            <input
              type="number"
              min={1}
              max={100}
              placeholder="بدون حد"
              value={stopCh}
              onChange={(e) => setStopCh(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-slate-100"
            />
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="text-slate-300 block">درس البداية</span>
            <input
              type="number"
              min={1}
              max={100}
              value={startLs}
              onChange={(e) => setStartLs(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-slate-100"
            />
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="text-slate-300 block">الفصل الحالي</span>
            <input
              type="number"
              min={1}
              max={100}
              value={currCh}
              onChange={(e) => setCurrCh(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-slate-100"
            />
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="text-slate-300 block">الدرس الحالي</span>
            <input
              type="number"
              min={1}
              max={100}
              value={currLs}
              onChange={(e) => setCurrLs(e.target.value)}
              className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-slate-100"
            />
          </label>

          <div className="sm:col-span-2 lg:col-span-5 flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-blue-300">{feedback || ''}</span>
            <button
              type="submit"
              disabled={busyAction === 'position'}
              className="px-5 py-2.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap"
            >
              حفظ نقطة البداية والموضع
            </button>
          </div>
        </form>
      </section>

      {mode === 'chapters' ? (
        <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-3">
            <h2 className="text-base font-semibold text-slate-100">الفصول المسجلة ({chapters.length})</h2>
            <form onSubmit={handleAddChapter} className="flex flex-wrap items-center gap-2">
              <input
                type="number"
                min={1}
                max={100}
                value={newChNum}
                onChange={(e) => setNewChNum(e.target.value)}
                placeholder="رقم الفصل"
                className="w-24 bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono tabular-nums text-slate-100"
              />
              <input
                type="text"
                value={newChTitle}
                onChange={(e) => setNewChTitle(e.target.value)}
                placeholder="عنوان الفصل الفعلي من QUREO (اختياري)"
                className="w-64 bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100"
              />
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-100 border border-slate-700 hover:bg-slate-700 whitespace-nowrap"
              >
                إضافة / تحديث فصل
              </button>
            </form>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead className="text-xs text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 font-medium">رقم الفصل</th>
                  <th className="py-2.5 px-3 font-medium">الاسم المسجل</th>
                  <th className="py-2.5 px-3 font-medium">الحالة</th>
                  <th className="py-2.5 px-3 font-medium text-left">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {chapters.map((ch) => (
                  <tr key={ch.id} className="hover:bg-slate-800/30">
                    <td className="py-3 px-3 font-mono tabular-nums text-slate-100">
                      الفصل {ch.chapterNumber}
                    </td>
                    <td className="py-3 px-3 text-slate-300">
                      {ch.title || 'غير مسمى — بانتظار المزامنة من QUREO'}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-400">
                      {ch.chapterNumber === settings.currentChapter ? 'الفصل النشط حالياً' : ch.status}
                    </td>
                    <td className="py-3 px-3 text-left">
                      <button
                        type="button"
                        onClick={() => {
                          setCurrCh(String(ch.chapterNumber));
                          onUpdatePosition({
                            startingChapter: settings.startingChapter,
                            stoppingChapter: settings.stoppingChapter,
                            startingLesson: settings.startingLesson,
                            currentChapter: ch.chapterNumber,
                            currentLesson: 1,
                          });
                        }}
                        className="text-xs text-blue-400 hover:text-blue-300 whitespace-nowrap"
                      >
                        تعيين كفصل حالي
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-3">
            <h2 className="text-base font-semibold text-slate-100">الدروس التدريبية المسجلة ({lessons.length})</h2>
            <form onSubmit={handleAddLesson} className="flex flex-wrap items-center gap-2">
              <input
                type="number"
                min={1}
                max={100}
                value={newLsCh}
                onChange={(e) => setNewLsCh(e.target.value)}
                placeholder="الفصل"
                className="w-20 bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono tabular-nums text-slate-100"
              />
              <input
                type="number"
                min={1}
                max={100}
                value={newLsNum}
                onChange={(e) => setNewLsNum(e.target.value)}
                placeholder="الدرس"
                className="w-20 bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono tabular-nums text-slate-100"
              />
              <input
                type="text"
                value={newLsTitle}
                onChange={(e) => setNewLsTitle(e.target.value)}
                placeholder="عنوان الدرس الفعلي (اختياري)"
                className="w-56 bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100"
              />
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-100 border border-slate-700 hover:bg-slate-700 whitespace-nowrap"
              >
                حفظ الدرس
              </button>
            </form>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead className="text-xs text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 font-medium">الموقع</th>
                  <th className="py-2.5 px-3 font-medium">العنوان المسجل</th>
                  <th className="py-2.5 px-3 font-medium">الحالة</th>
                  <th className="py-2.5 px-3 font-medium text-left">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {lessons.map((ls) => (
                  <tr key={ls.id} className="hover:bg-slate-800/30">
                    <td className="py-3 px-3 font-mono tabular-nums text-slate-100 whitespace-nowrap">
                      ف{ls.chapterNumber} · د{ls.lessonNumber}
                    </td>
                    <td className="py-3 px-3 text-slate-300">
                      {ls.title || 'غير مسمى — يُقرأ تلقائياً من صفحة QUREO'}
                    </td>
                    <td className="py-3 px-3 text-xs">
                      <span
                        className={
                          ls.status === 'completed'
                            ? 'text-emerald-400'
                            : ls.status === 'in_progress'
                              ? 'text-blue-400'
                              : 'text-slate-400'
                        }
                      >
                        {ls.status === 'completed'
                          ? 'مكتمل'
                          : ls.status === 'in_progress'
                            ? 'قيد التدريب'
                            : 'قيد الانتظار'}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-left space-x-3 space-x-reverse whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdatePosition({
                            startingChapter: settings.startingChapter,
                            stoppingChapter: settings.stoppingChapter,
                            startingLesson: settings.startingLesson,
                            currentChapter: ls.chapterNumber,
                            currentLesson: ls.lessonNumber,
                          })
                        }
                        className="text-xs text-blue-400 hover:text-blue-300"
                      >
                        تحديد كموضع حالي
                      </button>
                      {ls.status !== 'completed' && (
                        <button
                          type="button"
                          onClick={() => onCompleteLesson(ls.chapterNumber, ls.lessonNumber)}
                          className="text-xs text-emerald-400 hover:text-emerald-300"
                        >
                          إتمام والانتقال للتالي
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
