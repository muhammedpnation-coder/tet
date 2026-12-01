import { Menu, Square } from 'lucide-react';
import type { AgentStatus, NavSection } from '../types';
import { NAV_ITEMS } from './Sidebar';

interface TopBarProps {
  activeSection: NavSection;
  wsConnected: boolean;
  agentStatus: AgentStatus;
  onOpenMobileMenu: () => void;
  onEmergencyStop: () => void;
  busyAction: string | null;
}

const STATUS_LABELS: Record<AgentStatus, string> = {
  idle: 'متوقف مبدئياً',
  running: 'قيد التشغيل',
  paused: 'متوقف مؤقتاً',
  stopped: 'تم الإيقاف',
  waiting_for_extension: 'بانتظار اتصال Chrome',
};

export function TopBar({
  activeSection,
  wsConnected,
  agentStatus,
  onOpenMobileMenu,
  onEmergencyStop,
  busyAction,
}: TopBarProps) {
  const currentTitle = NAV_ITEMS.find((i) => i.id === activeSection)?.label || 'لوحة التحكم';

  return (
    <header className="sticky top-0 z-30 h-16 bg-[#0B0F17]/95 backdrop-blur border-b border-slate-800/80 px-4 lg:px-8 flex items-center justify-between gap-6">
      {/* Zone 1: Contextual Breadcrumb */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="lg:hidden p-2 rounded-lg border border-slate-800 text-slate-300 hover:bg-slate-800"
          aria-label="فتح القائمة"
        >
          <Menu className="w-4 h-4" />
        </button>
        <div className="flex items-center gap-2 text-sm min-w-0">
          <span className="text-slate-400 whitespace-nowrap hidden sm:inline">QUREO AI Agent</span>
          <span className="text-slate-600 hidden sm:inline" aria-hidden="true">/</span>
          <h1 className="text-slate-100 font-semibold truncate">{currentTitle}</h1>
        </div>
      </div>

      {/* Zone 2: Live Bridge Telemetry */}
      <div className="hidden md:flex items-center gap-3 text-xs text-slate-400 whitespace-nowrap shrink-0">
        <span
          className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-emerald-500' : 'bg-amber-500'}`}
          aria-hidden="true"
        />
        <span>{wsConnected ? 'الجسر المحلي متصل' : 'إعادة الاتصال بالجسر...'}</span>
        <span className="text-slate-600" aria-hidden="true">·</span>
        <span className="text-slate-300">{STATUS_LABELS[agentStatus]}</span>
      </div>

      {/* Zone 3: Primary Immediate Stop Action */}
      <div className="flex items-center shrink-0">
        <button
          type="button"
          onClick={onEmergencyStop}
          disabled={busyAction === 'agent_stop'}
          className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-red-600/15 text-red-300 border border-red-500/30 hover:bg-red-600/25 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <Square className="w-3.5 h-3.5 fill-current" />
          <span>إيقاف فوري (STOP)</span>
        </button>
      </div>
    </header>
  );
}
