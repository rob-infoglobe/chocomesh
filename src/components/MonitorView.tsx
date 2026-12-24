import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Loader2,
  MailWarning,
  Square,
  Terminal,
} from 'lucide-react';
import {
  DeploymentJob,
  MachineJobStatus,
} from '../types';

interface MonitorViewProps {
  jobs: DeploymentJob[];
  activeJobId: string | null;
  onSelectJob: (jobId: string) => void;
  onCancelJob: (jobId: string) => void;
  onGoToDeploy: () => void;
  onGoToAlerts: () => void;
}

const STATUS_META: Record<
  MachineJobStatus,
  { label: string; color: string; barColor: string }
> = {
  queued: { label: 'Queued', color: 'text-slate-400', barColor: 'bg-slate-500' },
  checking_choco: { label: 'Checking Chocolatey', color: 'text-blue-400', barColor: 'bg-blue-500' },
  bootstrapping_choco: { label: 'Installing Chocolatey', color: 'text-amber-400', barColor: 'bg-amber-500' },
  downloading: { label: 'Downloading', color: 'text-blue-400', barColor: 'bg-blue-500' },
  installing: { label: 'Installing', color: 'text-blue-400', barColor: 'bg-blue-600' },
  completed: { label: 'Completed', color: 'text-emerald-400', barColor: 'bg-emerald-500' },
  failed: { label: 'Failed', color: 'text-red-400', barColor: 'bg-red-500' },
  cancelled: { label: 'Cancelled', color: 'text-slate-400', barColor: 'bg-slate-500' },
};

const LEVEL_STYLES: Record<string, string> = {
  info: 'text-blue-300',
  stdout: 'text-slate-200',
  stderr: 'text-red-300',
  success: 'text-emerald-300',
  warn: 'text-amber-300',
  error: 'text-red-400 font-semibold',
};

export function MonitorView({
  jobs,
  activeJobId,
  onSelectJob,
  onCancelJob,
  onGoToDeploy,
  onGoToAlerts,
}: MonitorViewProps) {
  const [hostFilter, setHostFilter] = useState<string>('ALL');
  const [levelFilter, setLevelFilter] = useState<string>('ALL');
  const [viewMode, setViewMode] = useState<'target' | 'timeline'>('target');
  const [collapsedHosts, setCollapsedHosts] = useState<Record<string, boolean>>({});
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [copiedHost, setCopiedHost] = useState<string | null>(null);
  const logContainerRef = useRef<HTMLDivElement>(null);
  const hostScrollRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const activeJob = useMemo(
    () => jobs.find((j) => j.id === activeJobId) || jobs[0] || null,
    [jobs, activeJobId]
  );

  const filteredLogs = useMemo(() => {
    if (!activeJob) return [];
    return activeJob.logs.filter((entry) => {
      const hostOk = hostFilter === 'ALL' || entry.hostname === hostFilter;
      const lvlOk = levelFilter === 'ALL' || entry.level === levelFilter;
      return hostOk && lvlOk;
    });
  }, [activeJob, hostFilter, levelFilter]);

  const groupedLogsByTarget = useMemo(() => {
    if (!activeJob) return [];
    const groups = new Map<string, { hostname: string; status: MachineJobStatus; progress: number; logs: typeof filteredLogs }>();
    for (const m of activeJob.machines) {
      if (hostFilter !== 'ALL' && m.hostname !== hostFilter) continue;
      groups.set(m.hostname, {
        hostname: m.hostname,
        status: m.status,
        progress: m.progress,
        logs: [],
      });
    }
    for (const entry of filteredLogs) {
      const existing = groups.get(entry.hostname);
      if (existing) {
        existing.logs.push(entry);
      } else {
        groups.set(entry.hostname, {
          hostname: entry.hostname,
          status: 'installing',
          progress: 0,
          logs: [entry],
        });
      }
    }
    return Array.from(groups.values());
  }, [activeJob, filteredLogs, hostFilter]);

  useEffect(() => {
    if (!autoScroll) return;
    const scrollAll = () => {
      if (logContainerRef.current) {
        logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
      }
      if (viewMode === 'target') {
        for (const el of Object.values(hostScrollRefs.current)) {
          if (el) el.scrollTop = el.scrollHeight;
        }
      }
    };
    scrollAll();
    const raf = requestAnimationFrame(scrollAll);
    return () => cancelAnimationFrame(raf);
  }, [filteredLogs.length, autoScroll, viewMode]);

  useEffect(() => {
    setHostFilter('ALL');
    setCollapsedHosts({});
    hostScrollRefs.current = {};
  }, [activeJob?.id]);

  if (!activeJob) {
    return (
      <div className="bg-[#141923] border border-[#262f3f] rounded-xl px-6 py-16 text-center space-y-3">
        <Terminal className="w-8 h-8 text-slate-500 mx-auto" />
        <h1 className="text-lg font-semibold text-slate-100">
          No deployments recorded yet
        </h1>
        <p className="text-sm text-slate-400 max-w-md mx-auto">
          Select Chocolatey packages and target Windows endpoints to stream real-time installation progress and stdout logs here.
        </p>
        <div className="pt-2">
          <button
            type="button"
            onClick={onGoToDeploy}
            className="h-10 px-4 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
          >
            Select packages to deploy
          </button>
        </div>
      </div>
    );
  }

  const completedCount = activeJob.machines.filter((m) => m.status === 'completed').length;
  const failedCount = activeJob.machines.filter((m) => m.status === 'failed').length;
  const avgProgress = Math.round(
    activeJob.machines.reduce((acc, m) => acc + m.progress, 0) /
      Math.max(1, activeJob.machines.length)
  );

  function copyText(text: string, onDone: () => void) {
    const fallbackCopy = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        onDone();
      } catch {
        // Ignore clipboard errors in restricted frames
      }
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(onDone).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  }

  function handleCopyLogs() {
    const text = filteredLogs
      .map((l) => `[${l.timestamp}] [${l.hostname}] [${l.level.toUpperCase()}] ${l.message}`)
      .join('\n');
    copyText(text, () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  }

  function handleCopyHostLogs(hostname: string, logs: typeof filteredLogs) {
    const text = logs
      .map((l) => `[${l.timestamp}] [${hostname}] [${l.level.toUpperCase()}] ${l.message}`)
      .join('\n');
    copyText(text, () => {
      setCopiedHost(hostname);
      setTimeout(() => setCopiedHost((prev) => (prev === hostname ? null : prev)), 1800);
    });
  }

  function handleDownloadLogs() {
    const text = filteredLogs
      .map((l) => `[${l.timestamp}] [${l.hostname}] [${l.level.toUpperCase()}] ${l.message}`)
      .join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeJob.id}-logs.log`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-[#262f3f]">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-400 font-mono">
            <span>{activeJob.id}</span>
            <span aria-hidden="true">·</span>
            <span>choco {activeJob.action}</span>
            <span aria-hidden="true">·</span>
            <span>{activeJob.packages.map((p) => p.id).join(', ')}</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-100">
            Live Installation Monitor
          </h1>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {jobs.length > 1 && (
            <select
              value={activeJob.id}
              onChange={(e) => onSelectJob(e.target.value)}
              aria-label="Select deployment job"
              className="h-9 px-3 text-xs font-mono bg-[#0d1117] border border-[#334155] rounded-lg text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.id} ({j.status.replace(/_/g, ' ')})
                </option>
              ))}
            </select>
          )}
          {activeJob.status === 'running' && (
            <button
              type="button"
              onClick={() => onCancelJob(activeJob.id)}
              className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-red-400 bg-[#1c2330] border border-red-900/60 rounded-lg hover:bg-red-950/50 whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5" />
              Cancel Job
            </button>
          )}
        </div>
      </div>

      {/* Summary Metrics Strip (flat dividers, no nested cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#141923] border border-[#262f3f] rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-[#262f3f]">
        <div className="p-4">
          <p className="text-xs text-slate-400">Overall Progress</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-100">
            {avgProgress}%
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-400">Completed</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-400">
            {completedCount} / {activeJob.machines.length}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-400">Failed</p>
          <p
            className={`mt-1 text-2xl font-bold font-mono tabular-nums ${
              failedCount > 0 ? 'text-red-400' : 'text-slate-100'
            }`}
          >
            {failedCount}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-400">Failure Emails Queued</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-100">
            {activeJob.alertsTriggered.length}
          </p>
        </div>
      </div>

      {activeJob.alertsTriggered.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-red-950/40 border border-red-900/60 rounded-xl px-4 py-3 text-sm">
          <div className="flex items-start gap-2.5 text-red-200">
            <MailWarning className="w-4 h-4 mt-0.5 shrink-0 text-red-400" />
            <span>
              Failure alert queued for{' '}
              <strong className="font-semibold text-red-100">
                {activeJob.alertsTriggered[0].recipients.join(', ')}
              </strong>{' '}
              covering {activeJob.alertsTriggered[0].failedMachines.join(', ')}.
            </span>
          </div>
          <button
            type="button"
            onClick={onGoToAlerts}
            className="text-xs font-semibold text-red-300 hover:text-red-200 hover:underline whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            Inspect email alert
          </button>
        </div>
      )}

      {/* Per-Machine Progress Grid */}
      <section className="bg-[#141923] border border-[#262f3f] rounded-xl overflow-hidden">
        <div className="px-4 py-3 bg-[#161c27] border-b border-[#262f3f] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Endpoint Progress
          </h2>
          <span className="text-xs text-slate-400 font-mono">
            Server-Sent Events (SSE)
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#1a2130] border-b border-[#262f3f] text-xs font-medium text-slate-400">
                <th className="px-4 py-2.5">Endpoint</th>
                <th className="px-3 py-2.5">Phase</th>
                <th className="px-3 py-2.5 w-52">Progress</th>
                <th className="px-3 py-2.5">Package</th>
                <th className="px-4 py-2.5 text-right">Exit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f2735] text-sm">
              {activeJob.machines.map((m) => {
                const meta = STATUS_META[m.status];
                const isRunning =
                  m.status === 'checking_choco' ||
                  m.status === 'bootstrapping_choco' ||
                  m.status === 'downloading' ||
                  m.status === 'installing';
                return (
                  <tr
                    key={m.machineId}
                    onClick={() =>
                      setHostFilter(hostFilter === m.hostname ? 'ALL' : m.hostname)
                    }
                    className={`cursor-pointer transition-colors ${
                      hostFilter === m.hostname ? 'bg-blue-600/20' : 'hover:bg-[#1a2232]'
                    }`}
                  >
                    <td className="px-4 py-3">
                      <div className="font-mono text-xs font-semibold text-slate-100">
                        {m.hostname}
                      </div>
                      <div className="text-xs text-slate-400">
                        {m.group}
                        {!m.chocoInstalledInitially && (
                          <>
                            <span aria-hidden="true" className="mx-1">·</span>
                            <span>Bootstraps Chocolatey</span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${meta.color}`}>
                        {isRunning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        {m.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5" />}
                        {m.status === 'failed' && <AlertCircle className="w-3.5 h-3.5" />}
                        {m.status === 'queued' && <Clock className="w-3.5 h-3.5" />}
                        {meta.label}
                      </span>
                      {m.errorSummary && (
                        <p className="text-xs text-red-400 mt-0.5 max-w-xs truncate">
                          {m.errorSummary}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2.5">
                        <div className="flex-1 h-2 bg-[#0d1117] rounded-full overflow-hidden border border-[#262f3f]">
                          <div
                            className={`h-full transition-all duration-300 ${meta.barColor}`}
                            style={{ width: `${m.progress}%` }}
                          />
                        </div>
                        <span className="font-mono text-xs tabular-nums text-slate-300 w-9 text-right">
                          {m.progress}%
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-3 font-mono text-xs text-slate-300 whitespace-nowrap">
                      {m.currentPackage || '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-right tabular-nums text-slate-300 whitespace-nowrap">
                      {m.exitCode === null ? '—' : m.exitCode}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Dark Live Log Terminal */}
      <section className="rounded-xl overflow-hidden border border-[#262f3f] bg-[#090d14]">
        <div className="px-4 py-2.5 bg-[#111622] border-b border-[#262f3f] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs text-slate-300">
            <span className="font-medium text-slate-100 flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-blue-400" />
              Live Log Stream
            </span>
            <span className="font-mono text-slate-400 tabular-nums">
              {filteredLogs.length} lines
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-0.5 bg-[#0d1117] border border-[#334155] rounded-md" role="group" aria-label="Log view mode">
              <button
                type="button"
                onClick={() => setViewMode('target')}
                className={`px-2 py-0.5 text-xs font-medium rounded transition-colors ${
                  viewMode === 'target' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                By Target
              </button>
              <button
                type="button"
                onClick={() => setViewMode('timeline')}
                className={`px-2 py-0.5 text-xs font-medium rounded transition-colors ${
                  viewMode === 'timeline' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Timeline
              </button>
            </div>

            <select
              value={hostFilter}
              onChange={(e) => setHostFilter(e.target.value)}
              aria-label="Filter logs by host"
              className="h-7 px-2 text-xs font-mono bg-[#0d1117] border border-[#334155] rounded text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              <option value="ALL">All hosts</option>
              {activeJob.machines.map((m) => (
                <option key={m.machineId} value={m.hostname}>
                  {m.hostname}
                </option>
              ))}
            </select>

            <select
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value)}
              aria-label="Filter logs by severity"
              className="h-7 px-2 text-xs bg-[#0d1117] border border-[#334155] rounded text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              <option value="ALL">All levels</option>
              <option value="info">Info</option>
              <option value="stdout">Stdout</option>
              <option value="warn">Warning</option>
              <option value="stderr">Stderr</option>
              <option value="error">Error</option>
              <option value="success">Success</option>
            </select>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 px-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={(e) => setAutoScroll(e.target.checked)}
                className="rounded border-slate-600 bg-[#0d1117] text-blue-500"
              />
              Auto-scroll
            </label>

            <button
              type="button"
              onClick={handleCopyLogs}
              className="h-7 px-2.5 inline-flex items-center gap-1 text-xs text-slate-200 bg-[#1c2330] border border-[#334155] rounded hover:bg-[#263042] whitespace-nowrap"
            >
              <Copy className="w-3 h-3" />
              {copied ? 'Copied' : 'Copy all'}
            </button>
            <button
              type="button"
              onClick={handleDownloadLogs}
              className="h-7 px-2.5 inline-flex items-center gap-1 text-xs text-slate-200 bg-[#1c2330] border border-[#334155] rounded hover:bg-[#263042] whitespace-nowrap"
            >
              <Download className="w-3 h-3" />
              Save log
            </button>
          </div>
        </div>

        {viewMode === 'target' ? (
          <div
            ref={logContainerRef}
            className="terminal-scroll max-h-[520px] min-h-64 overflow-y-auto p-3 space-y-2.5"
          >
            {groupedLogsByTarget.length === 0 ? (
              <p className="text-slate-500 font-mono text-xs p-2">Waiting for MeshAgent output...</p>
            ) : (
              groupedLogsByTarget.map((group) => {
                const isCollapsed = Boolean(collapsedHosts[group.hostname]);
                const meta = STATUS_META[group.status] || STATUS_META.installing;
                return (
                  <div
                    key={group.hostname}
                    className="border border-[#262f3f] rounded-lg overflow-hidden bg-[#0d1117]"
                  >
                    <div className="w-full px-3 py-2 bg-[#161c27] hover:bg-[#1c2434] border-b border-[#262f3f] flex items-center justify-between gap-3 transition-colors">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedHosts((prev) => ({
                            ...prev,
                            [group.hostname]: !prev[group.hostname],
                          }))
                        }
                        className="flex-1 min-w-0 flex items-center gap-2 font-mono text-xs font-semibold text-slate-100 text-left"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="truncate">{group.hostname}</span>
                      </button>
                      <span className="flex items-center gap-2.5 font-mono text-[11px] tabular-nums shrink-0">
                        <span className={meta.color}>
                          {meta.label} · {group.progress}%
                        </span>
                        <span className="text-slate-400">
                          {group.logs.length} line{group.logs.length === 1 ? '' : 's'}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCopyHostLogs(group.hostname, group.logs);
                          }}
                          className="h-6 px-2 inline-flex items-center gap-1 text-[11px] font-sans font-medium text-slate-200 bg-[#0d1117] border border-[#334155] rounded hover:border-blue-400 hover:bg-[#1e293b] whitespace-nowrap"
                          title={`Copy output for ${group.hostname}`}
                        >
                          <Copy className="w-3 h-3" />
                          {copiedHost === group.hostname ? 'Copied' : 'Copy'}
                        </button>
                      </span>
                    </div>
                    {!isCollapsed && (
                      <div
                        ref={(el) => {
                          hostScrollRefs.current[group.hostname] = el;
                        }}
                        className="terminal-scroll max-h-60 overflow-y-auto p-3 font-mono text-xs leading-relaxed space-y-1"
                      >
                        {group.logs.length === 0 ? (
                          <p className="text-slate-500">Waiting for output from {group.hostname}...</p>
                        ) : (
                          group.logs.map((entry) => (
                            <div key={entry.id} className="flex gap-3 items-baseline break-words">
                              <span className="text-slate-500 shrink-0 tabular-nums">
                                {entry.timestamp}
                              </span>
                              <span className={LEVEL_STYLES[entry.level] || 'text-slate-200'}>
                                {entry.message}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <div
            ref={logContainerRef}
            className="terminal-scroll h-96 overflow-y-auto p-4 font-mono text-xs leading-relaxed space-y-1"
          >
            {filteredLogs.length === 0 ? (
              <p className="text-slate-500">Waiting for MeshAgent output...</p>
            ) : (
              filteredLogs.map((entry) => (
                <div key={entry.id} className="flex gap-3 items-baseline break-words">
                  <span className="text-slate-500 shrink-0 tabular-nums">
                    {entry.timestamp}
                  </span>
                  <span className="text-blue-400 shrink-0 w-28 truncate">
                    {entry.hostname}
                  </span>
                  <span className={LEVEL_STYLES[entry.level] || 'text-slate-200'}>
                    {entry.message}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
}
