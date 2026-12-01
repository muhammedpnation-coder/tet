/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { AIAssistantView } from './components/views/AIAssistantView';
import { AgentMonitorView } from './components/views/AgentMonitorView';
import { BrowserSettingsViews } from './components/views/BrowserSettingsViews';
import { ChapterLessonViews } from './components/views/ChapterLessonViews';
import { HistoryProgressViews } from './components/views/HistoryProgressViews';
import { MainDashboardView } from './components/views/MainDashboardView';
import { useQureoStore } from './hooks/useQureoStore';
import type { NavSection } from './types';

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const {
    state,
    loading,
    wsConnected,
    error,
    busyAction,
    refresh,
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
  } = useQureoStore();

  if (loading && !state) {
    return (
      <div className="min-h-screen bg-[#0B0F17] text-slate-200 flex items-center justify-center p-6">
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-6 max-w-md w-full space-y-3 text-center">
          <p className="text-sm font-semibold">جاري تحميل لوحة تحكم QUREO AI Agent...</p>
          <p className="text-xs text-slate-400">تهيئة الاتصال المحلي وقاعدة بيانات SQLite</p>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="min-h-screen bg-[#0B0F17] text-slate-200 flex items-center justify-center p-6">
        <div className="bg-[#111827] border border-red-500/30 rounded-xl p-6 max-w-md w-full space-y-4 text-center">
          <p className="text-sm font-semibold text-red-300">تعذر الاتصال بخادم FastAPI المحلي</p>
          <p className="text-xs text-slate-400 leading-relaxed">
            {error || 'تأكد من تشغيل خادم Python FastAPI على المنفذ 127.0.0.1:8000 (عبر start.bat على Windows) ثم أعد المحاولة.'}
          </p>
          <button
            type="button"
            onClick={refresh}
            className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500"
          >
            إعادة المحاولة
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex">
      <Sidebar
        activeSection={activeSection}
        onSelect={setActiveSection}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        currentChapter={state.settings.currentChapter}
        currentLesson={state.settings.currentLesson}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activeSection={activeSection}
          wsConnected={wsConnected}
          agentStatus={state.agent.status}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onEmergencyStop={() => {
            controlAgent('stop').catch(() => {});
          }}
          busyAction={busyAction}
        />

        <main className="flex-1 p-4 lg:p-8 max-w-7xl w-full mx-auto">
          {activeSection === 'overview' && (
            <MainDashboardView
              state={state}
              busyAction={busyAction}
              onControl={controlAgent}
              onClearExamWarning={clearExamWarning}
              onNavigate={setActiveSection}
            />
          )}

          {activeSection === 'monitor' && (
            <AgentMonitorView
              state={state}
              busyAction={busyAction}
              onControl={controlAgent}
              onClearExamWarning={clearExamWarning}
            />
          )}

          {(activeSection === 'chapters' || activeSection === 'lessons') && (
            <ChapterLessonViews
              mode={activeSection}
              state={state}
              busyAction={busyAction}
              onUpdatePosition={updatePosition}
              onSaveChapter={saveChapter}
              onSaveLesson={saveLesson}
              onCompleteLesson={completeLesson}
            />
          )}

          {activeSection === 'assistant' && (
            <AIAssistantView
              state={state}
              busyAction={busyAction}
              onAnalyzePractice={analyzePractice}
              onConfirmNextLesson={confirmNextLesson}
              onTestSandbox={testSandbox}
              onNavigate={setActiveSection}
            />
          )}

          {(activeSection === 'history' || activeSection === 'progress') && (
            <HistoryProgressViews
              mode={activeSection}
              state={state}
              onCompleteLesson={completeLesson}
              onUpdatePosition={updatePosition}
            />
          )}

          {(activeSection === 'browser' || activeSection === 'settings') && (
            <BrowserSettingsViews
              mode={activeSection}
              state={state}
              busyAction={busyAction}
              onSaveAiSettings={saveAiSettings}
              onTestAiConnection={testAiConnection}
              onFetchModels={fetchModels}
            />
          )}
        </main>
      </div>
    </div>
  );
}
