import {
  Activity,
  CalendarClock,
  Code2,
  MailWarning,
  Package,
  X,
} from 'lucide-react';
import { NavSection } from '../types';

interface SidebarProps {
  activeSection: NavSection;
  onSelect: (section: NavSection) => void;
  hasRunningJob: boolean;
  scheduleCount: number;
  alertCount: number;
  selectedPackageCount: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: {
  id: NavSection;
  label: string;
  description: string;
  icon: typeof Package;
}[] = [
  {
    id: 'deploy',
    label: 'Packages & Deploy',
    description: 'Search catalog and target endpoints',
    icon: Package,
  },
  {
    id: 'monitor',
    label: 'Live Monitor',
    description: 'Real-time progress and stdout logs',
    icon: Activity,
  },
  {
    id: 'schedules',
    label: 'Update Schedules',
    description: 'Automated recurring patching',
    icon: CalendarClock,
  },
  {
    id: 'alerts',
    label: 'Failure Alerts',
    description: 'SMTP email notifications',
    icon: MailWarning,
  },
  {
    id: 'export',
    label: 'Plugin Code',
    description: 'Inspect and export MeshCentral ZIP',
    icon: Code2,
  },
];

function SidebarContent({
  activeSection,
  onSelect,
  hasRunningJob,
  scheduleCount,
  alertCount,
  selectedPackageCount,
  onCloseMobile,
}: Omit<SidebarProps, 'mobileOpen'>) {
  return (
    <div className="flex h-full flex-col bg-white border-r border-slate-200">
      <div className="flex items-center justify-between h-16 px-5 border-b border-slate-200">
        <div className="flex items-center gap-2.5 min-w-0">
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <rect width="24" height="24" rx="6" fill="#0F172A" />
            <path
              d="M7 9.25L12 6.5L17 9.25V14.75L12 17.5L7 14.75V9.25Z"
              stroke="#FFFFFF"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path
              d="M7 9.25L12 12L17 9.25M12 12V17.5"
              stroke="#60A5FA"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
          </svg>
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            ChocoMesh
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Workspace sections">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          let countLabel: string | null = null;
          if (item.id === 'deploy' && selectedPackageCount > 0) {
            countLabel = String(selectedPackageCount);
          } else if (item.id === 'monitor' && hasRunningJob) {
            countLabel = 'Active';
          } else if (item.id === 'schedules' && scheduleCount > 0) {
            countLabel = String(scheduleCount);
          } else if (item.id === 'alerts' && alertCount > 0) {
            countLabel = String(alertCount);
          }

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelect(item.id);
                onCloseMobile();
              }}
              className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
                isActive
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-blue-400' : 'text-slate-500'
                  }`}
                />
                <span className="text-sm font-medium whitespace-nowrap truncate">
                  {item.label}
                </span>
              </div>
              {countLabel && (
                <span
                  className={`font-mono text-xs tabular-nums shrink-0 ${
                    isActive
                      ? 'text-blue-200'
                      : item.id === 'monitor' && hasRunningJob
                        ? 'text-blue-700 font-medium'
                        : 'text-slate-500'
                  }`}
                >
                  {countLabel}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="px-5 py-4 border-t border-slate-200 space-y-1">
        <p className="text-xs font-medium text-slate-900">MeshCentral Plugin Studio</p>
        <p className="text-xs text-slate-500 leading-relaxed">
          Interactive console for previewing deployments. Export the ZIP to run against live MeshAgents.
        </p>
      </div>
    </div>
  );
}

export function Sidebar(props: SidebarProps) {
  return (
    <>
      <aside className="hidden lg:block w-60 shrink-0 h-screen sticky top-0">
        <SidebarContent {...props} />
      </aside>

      {props.mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={props.onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative w-64 max-w-[82vw] h-full z-10 shadow-xl">
            <SidebarContent {...props} />
          </aside>
        </div>
      )}
    </>
  );
}
