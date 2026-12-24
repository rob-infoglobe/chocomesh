import { useState } from 'react';
import {
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import { UpdateSchedule } from '../types';

interface SchedulesViewProps {
  schedules: UpdateSchedule[];
  availableGroups: string[];
  onChangeSchedules: (next: UpdateSchedule[]) => void;
  onRunScheduleNow: (schedule: UpdateSchedule) => void;
}

const CRON_PRESETS: Record<'daily' | 'weekly' | 'monthly', { expr: string; next: string }> = {
  daily: { expr: '30 3 * * *', next: 'Tomorrow · 03:30 UTC' },
  weekly: { expr: '0 2 * * 0', next: 'Sunday · 02:00 UTC' },
  monthly: { expr: '0 4 1 * *', next: '1st of month · 04:00 UTC' },
};

export function SchedulesView({
  schedules,
  availableGroups,
  onChangeSchedules,
  onRunScheduleNow,
}: SchedulesViewProps) {
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [cadence, setCadence] = useState<UpdateSchedule['cadence']>('weekly');
  const [cronExpression, setCronExpression] = useState('0 2 * * 0');
  const [windowStart, setWindowStart] = useState('02:00');
  const [targetGroup, setTargetGroup] = useState('All Groups');
  const [targetMode, setTargetMode] = useState<'all_outdated' | 'selected_packages'>('all_outdated');
  const [packagesText, setPackagesText] = useState('googlechrome, 7zip');
  const [excludedText, setExcludedText] = useState('');
  const [autoBootstrap, setAutoBootstrap] = useState(true);
  const [notifyOnFailure, setNotifyOnFailure] = useState(true);
  const [rebootPolicy, setRebootPolicy] = useState<UpdateSchedule['rebootPolicy']>('none');
  const [retryCount, setRetryCount] = useState(2);

  function handleCadenceChange(nextCadence: UpdateSchedule['cadence']) {
    setCadence(nextCadence);
    if (nextCadence !== 'custom') {
      setCronExpression(CRON_PRESETS[nextCadence].expr);
    }
  }

  function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const parseList = (raw: string) =>
      raw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => /^[a-z0-9][a-z0-9._-]{0,127}$/.test(s));

    const newSchedule: UpdateSchedule = {
      id: `sched-${Date.now().toString(36)}`,
      name: name.trim(),
      enabled: true,
      cadence,
      cronExpression: cronExpression.trim() || '0 2 * * 0',
      windowStart,
      windowDurationMinutes: 60,
      targetGroup,
      targetMode,
      packages: targetMode === 'selected_packages' ? parseList(packagesText) : [],
      excludedPackages: parseList(excludedText),
      autoBootstrap,
      rebootPolicy,
      retryCount: Math.max(0, Math.min(5, retryCount)),
      notifyOnFailure,
      lastRun: null,
      nextRunLabel:
        cadence === 'custom'
          ? `Cron ${cronExpression.trim()}`
          : CRON_PRESETS[cadence].next,
    };

    onChangeSchedules([newSchedule, ...schedules]);
    setName('');
    setShowForm(false);
  }

  function toggleEnabled(id: string) {
    onChangeSchedules(
      schedules.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s))
    );
  }

  function deleteSchedule(id: string) {
    onChangeSchedules(schedules.filter((s) => s.id !== id));
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#262f3f]">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-100">
            Automated Update Schedules
          </h1>
          <p className="text-sm text-slate-400 max-w-2xl">
            Define recurring maintenance windows to upgrade outdated packages automatically. Changes export directly into <span className="font-mono text-xs text-slate-300">scheduler.json</span> inside the plugin ZIP.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="h-10 px-4 inline-flex items-center gap-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          {showForm ? 'Close form' : 'New schedule'}
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleCreateSchedule}
          className="bg-[#141923] border border-[#262f3f] rounded-xl p-5 space-y-5"
        >
          <h2 className="text-sm font-semibold text-slate-100">
            Create Update Schedule
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="block space-y-1.5 md:col-span-2">
              <span className="text-xs font-medium text-slate-300">Schedule name</span>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Weekend Security Patching"
                className="w-full h-10 px-3 text-sm bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Target group</span>
              <select
                value={targetGroup}
                onChange={(e) => setTargetGroup(e.target.value)}
                className="w-full h-10 px-3 text-sm bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                {availableGroups.map((g) => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Frequency</span>
              <select
                value={cadence}
                onChange={(e) =>
                  handleCadenceChange(e.target.value as UpdateSchedule['cadence'])
                }
                className="w-full h-10 px-3 text-sm bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="custom">Custom cron</option>
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Cron (UTC)</span>
              <input
                type="text"
                value={cronExpression}
                onChange={(e) => {
                  setCronExpression(e.target.value);
                  setCadence('custom');
                }}
                className="w-full h-10 px-3 text-sm font-mono bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Window start</span>
              <input
                type="time"
                value={windowStart}
                onChange={(e) => setWindowStart(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Retries on error</span>
              <input
                type="number"
                min={0}
                max={5}
                value={retryCount}
                onChange={(e) => setRetryCount(Number(e.target.value))}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-300 block">
                Package scope
              </span>
              <div className="flex items-center gap-1 p-1 bg-[#0d1117] border border-[#262f3f] rounded-lg w-fit">
                <button
                  type="button"
                  onClick={() => setTargetMode('all_outdated')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    targetMode === 'all_outdated'
                      ? 'bg-[#1c2330] text-slate-100 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  All outdated packages
                </button>
                <button
                  type="button"
                  onClick={() => setTargetMode('selected_packages')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    targetMode === 'selected_packages'
                      ? 'bg-[#1c2330] text-slate-100 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Specific packages
                </button>
              </div>
              {targetMode === 'selected_packages' && (
                <input
                  type="text"
                  value={packagesText}
                  onChange={(e) => setPackagesText(e.target.value)}
                  placeholder="googlechrome, firefox, 7zip"
                  className="mt-2 w-full h-10 px-3 text-sm font-mono bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-300 block">
                Excluded / pinned packages (comma-separated)
              </span>
              <input
                type="text"
                value={excludedText}
                onChange={(e) => setExcludedText(e.target.value)}
                placeholder="python3, nodejs-lts"
                className="w-full h-10 px-3 text-sm font-mono bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 pt-1 text-sm">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoBootstrap}
                onChange={(e) => setAutoBootstrap(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-[#0d1117] text-blue-600"
              />
              <span className="text-slate-300">Install Chocolatey if missing</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={notifyOnFailure}
                onChange={(e) => setNotifyOnFailure(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-[#0d1117] text-blue-600"
              />
              <span className="text-slate-300">Email on failure</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-400">Reboot:</span>
              <select
                value={rebootPolicy}
                onChange={(e) =>
                  setRebootPolicy(e.target.value as UpdateSchedule['rebootPolicy'])
                }
                className="h-8 px-2 text-xs bg-[#0d1117] border border-[#334155] rounded-md text-slate-200 focus:border-blue-500 focus:outline-none"
              >
                <option value="none">Do not reboot</option>
                <option value="prompt">Prompt user</option>
                <option value="auto-after-window">Auto after window</option>
              </select>
            </label>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#1f2735]">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="h-9 px-4 text-sm font-medium text-slate-400 hover:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-9 px-4 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700"
            >
              Save schedule
            </button>
          </div>
        </form>
      )}

      <div className="bg-[#141923] border border-[#262f3f] rounded-xl divide-y divide-[#1f2735] overflow-hidden">
        {schedules.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <p className="text-sm font-medium text-slate-100">No automated schedules configured</p>
            <p className="text-xs text-slate-400">
              Create a recurring patching window to keep endpoints up to date automatically.
            </p>
          </div>
        ) : (
          schedules.map((sched) => (
            <div
              key={sched.id}
              className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-[#1a2232] transition-colors"
            >
              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <h3 className="text-sm font-semibold text-slate-100">
                    {sched.name}
                  </h3>
                  <span
                    className={`text-xs font-medium ${
                      sched.enabled ? 'text-emerald-400' : 'text-slate-500'
                    }`}
                  >
                    {sched.enabled ? 'Enabled' : 'Paused'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 tabular-nums">
                  <span className="font-mono text-slate-200">{sched.cronExpression}</span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>Target: {sched.targetGroup}</span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>
                    {sched.targetMode === 'all_outdated'
                      ? 'All outdated packages'
                      : sched.packages.join(', ') || 'No packages'}
                  </span>
                  {sched.excludedPackages.length > 0 && (
                    <>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span>Pinned: {sched.excludedPackages.join(', ')}</span>
                    </>
                  )}
                </div>
                <div className="text-xs text-slate-500 tabular-nums">
                  Next: {sched.nextRunLabel}
                  {sched.lastRun && (
                    <>
                      <span aria-hidden="true" className="mx-1.5">·</span>
                      Last run: {sched.lastRun}
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onRunScheduleNow(sched)}
                  className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 bg-[#1c2330] border border-blue-500/40 rounded-md hover:bg-blue-600/20 whitespace-nowrap"
                >
                  <Play className="w-3 h-3" />
                  Run now
                </button>
                <button
                  type="button"
                  onClick={() => toggleEnabled(sched.id)}
                  className="h-8 px-3 text-xs font-medium text-slate-200 bg-[#1c2330] border border-[#334155] rounded-md hover:bg-[#263042] whitespace-nowrap"
                >
                  {sched.enabled ? 'Pause' : 'Enable'}
                </button>
                <button
                  type="button"
                  onClick={() => deleteSchedule(sched.id)}
                  aria-label={`Delete schedule ${sched.name}`}
                  className="h-8 w-8 inline-flex items-center justify-center text-slate-400 hover:text-red-400 rounded-md hover:bg-red-950/40"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
