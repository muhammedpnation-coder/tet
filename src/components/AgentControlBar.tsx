import { Pause, Play, RotateCcw, Square } from 'lucide-react';
import type { AgentState } from '../types';

interface AgentControlBarProps {
  agent: AgentState;
  busyAction: string | null;
  onControl: (action: 'start' | 'pause' | 'resume' | 'stop') => Promise<unknown>;
}

const STATUS_AR: Record<AgentState['status'], { label: string; colorClass: string }> = {
  idle: { label: 'جاهز للبدء', colorClass: 'text-slate-300' },
  running: { label: 'يعمل الآن', colorClass: 'text-emerald-400' },
  paused: { label: 'متوقف مؤقتاً', colorClass: 'text-amber-400' },
  stopped: { label: 'تم حفظ الحالة والإيقاف', colorClass: 'text-red-400' },
  waiting_for_extension: { label: 'بانتظار اتصال Chrome', colorClass: 'text-blue-400' },
};

export function AgentControlBar({ agent, busyAction, onControl }: AgentControlBarProps) {
  const statusInfo = STATUS_AR[agent.status];

  return (
    <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
      <div className="space-y-1.5 min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <span>حالة الوكيل</span>
          <span aria-hidden="true">·</span>
          <span className={`font-semibold ${statusInfo.colorClass}`}>{statusInfo.label}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums text-slate-300">
            الفصل {agent.currentChapter} / الدرس {agent.currentLesson}
          </span>
        </div>
        <p className="text-base font-semibold text-slate-100 leading-relaxed">{agent.currentStep}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={() => onControl('start')}
          disabled={Boolean(busyAction) || agent.status === 'running'}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500 transition-colors disabled:opacity-45 whitespace-nowrap shrink-0"
        >
          <Play className="w-3.5 h-3.5" />
          <span>تشغيل الوكيل (START)</span>
        </button>

        <button
          type="button"
          onClick={() => onControl('pause')}
          disabled={Boolean(busyAction) || agent.status === 'paused' || agent.status === 'stopped' || agent.status === 'idle'}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-slate-800 text-amber-300 border border-slate-700 hover:bg-slate-700 transition-colors disabled:opacity-45 whitespace-nowrap shrink-0"
        >
          <Pause className="w-3.5 h-3.5" />
          <span>إيقاف مؤقت (PAUSE)</span>
        </button>

        <button
          type="button"
          onClick={() => onControl('resume')}
          disabled={Boolean(busyAction) || agent.status === 'running'}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-slate-800 text-emerald-300 border border-slate-700 hover:bg-slate-700 transition-colors disabled:opacity-45 whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>استئناف (RESUME)</span>
        </button>

        <button
          type="button"
          onClick={() => onControl('stop')}
          disabled={Boolean(busyAction)}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-red-600/20 text-red-300 border border-red-500/40 hover:bg-red-600/30 transition-colors disabled:opacity-45 whitespace-nowrap shrink-0"
        >
          <Square className="w-3.5 h-3.5 fill-current" />
          <span>إيقاف وحفظ (STOP)</span>
        </button>
      </div>
    </div>
  );
}
