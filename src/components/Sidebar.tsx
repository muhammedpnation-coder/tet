import {
  Activity,
  BookOpen,
  Bot,
  Chrome,
  History,
  Layers,
  LayoutDashboard,
  Settings,
  TrendingUp,
  X,
} from 'lucide-react';
import type { NavSection } from '../types';

export interface NavItem {
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'لوحة التحكم الرئيسية', icon: LayoutDashboard },
  { id: 'monitor', label: 'مراقب الوكيل', icon: Activity },
  { id: 'chapters', label: 'إدارة الفصول', icon: Layers },
  { id: 'lessons', label: 'إدارة الدروس', icon: BookOpen },
  { id: 'assistant', label: 'المساعد الذكي', icon: Bot },
  { id: 'history', label: 'سجل الأسئلة', icon: History },
  { id: 'progress', label: 'متتبع التقدم', icon: TrendingUp },
  { id: 'browser', label: 'اتصال المتصفح', icon: Chrome },
  { id: 'settings', label: 'إعدادات الذكاء الاصطناعي', icon: Settings },
];

interface SidebarProps {
  activeSection: NavSection;
  onSelect: (section: NavSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  currentChapter: number;
  currentLesson: number;
}

export function Sidebar({
  activeSection,
  onSelect,
  mobileOpen,
  onCloseMobile,
  currentChapter,
  currentLesson,
}: SidebarProps) {
  const navContent = (
    <div className="flex h-full flex-col justify-between bg-[#0E1420] border-l border-slate-800/80">
      <div>
        <div className="flex items-center justify-between px-5 py-5 border-b border-slate-800/80">
          <div className="min-w-0">
            <span className="block text-base font-bold tracking-tight text-slate-100 whitespace-nowrap">
              QUREO AI Agent
            </span>
            <span className="block text-xs text-slate-400 mt-0.5 whitespace-nowrap">
              المساعد التعليمي المحلي
            </span>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            className="lg:hidden p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800"
            aria-label="إغلاق القائمة"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="px-3 py-4 space-y-1" aria-label="التنقل الرئيسي">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelect(item.id);
                  onCloseMobile();
                }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap text-right ${
                  active
                    ? 'bg-blue-600/15 text-blue-300 border border-blue-500/30'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="px-5 py-4 border-t border-slate-800/80 text-xs text-slate-400 space-y-1">
        <div className="flex items-center justify-between">
          <span>الموضع الحالي</span>
          <span className="font-mono tabular-nums text-slate-200">
            F{currentChapter} · L{currentLesson}
          </span>
        </div>
        <div className="text-[11px] text-slate-500">
          للتدريبات المصرح بها فقط · بدون اختبارات رسمية
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-64 shrink-0 h-screen sticky top-0">{navContent}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 h-full">{navContent}</div>
          <div
            className="flex-1 bg-black/60"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
        </div>
      )}
    </>
  );
}
