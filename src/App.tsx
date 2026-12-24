import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Menu } from 'lucide-react';
import {
  CURATED_PACKAGES,
  DEFAULT_PLUGIN_META,
  DEFAULT_SMTP_CONFIG,
  INITIAL_ENDPOINTS,
  INITIAL_SCHEDULES,
} from './data/catalog';
import { downloadPluginZip } from './lib/downloadZip';
import { Sidebar } from './components/Sidebar';
import { PackagesView } from './components/PackagesView';
import { MonitorView } from './components/MonitorView';
import { SchedulesView } from './components/SchedulesView';
import { AlertsView } from './components/AlertsView';
import { PluginExportView } from './components/PluginExportView';
import {
  ChocoPackage,
  DeployOptions,
  DeploymentJob,
  DeploymentLogEntry,
  EmailAlertRecord,
  EndpointMachine,
  NavSection,
  PluginMetadataConfig,
  PopularPackageRecord,
  SmtpConfig,
  UpdateSchedule,
} from './types';

const STORAGE_KEYS = {
  schedules: 'chocomesh_schedules_v1',
  smtp: 'chocomesh_smtp_v1',
  meta: 'chocomesh_plugin_meta_v1',
  popular: 'chocomesh_popular_v1',
};

const SECTION_LABELS: Record<NavSection, string> = {
  deploy: 'Packages & Deploy',
  monitor: 'Live Monitor',
  schedules: 'Update Schedules',
  alerts: 'Failure Alerts',
  export: 'Plugin Code',
};

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('deploy');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [endpoints] = useState<EndpointMachine[]>(INITIAL_ENDPOINTS);
  const [selectedPackages, setSelectedPackages] = useState<ChocoPackage[]>([
    CURATED_PACKAGES[0], // googlechrome
    CURATED_PACKAGES[2], // 7zip
  ]);
  const [selectedMachineIds, setSelectedMachineIds] = useState<string[]>([
    'node//fin-ws-01',
    'node//fin-ws-02',
    'node//ops-kiosk-02',
  ]);
  const [options, setOptions] = useState<DeployOptions>({
    autoBootstrapChoco: true,
    upgradeOutdated: true,
    confirmYes: true,
    ignoreChecksums: false,
    noProgress: true,
    forceReinstall: false,
    rebootPolicy: 'none',
    concurrency: 5,
    extraArgs: '',
  });
  const [popularPackages, setPopularPackages] = useState<PopularPackageRecord[]>(() =>
    loadJson<PopularPackageRecord[]>(STORAGE_KEYS.popular, [])
  );
  const recordedInstallsRef = useRef<Set<string>>(new Set());

  const [jobs, setJobs] = useState<DeploymentJob[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [isDeploying, setIsDeploying] = useState(false);
  const [deployError, setDeployError] = useState<string | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [zipToast, setZipToast] = useState<string | null>(null);

  const [schedules, setSchedules] = useState<UpdateSchedule[]>(() =>
    loadJson(STORAGE_KEYS.schedules, INITIAL_SCHEDULES)
  );
  const [smtp, setSmtp] = useState<SmtpConfig>(() =>
    loadJson(STORAGE_KEYS.smtp, DEFAULT_SMTP_CONFIG)
  );
  const [pluginMeta, setPluginMeta] = useState<PluginMetadataConfig>(() => {
    const loaded = loadJson(STORAGE_KEYS.meta, DEFAULT_PLUGIN_META);
    const usesOldPlaceholder = loaded.homepage === 'https://github.com/your-org/meshcentral-choco';
    return usesOldPlaceholder
      ? {
          ...loaded,
          homepage: DEFAULT_PLUGIN_META.homepage,
          author:
            loaded.author === 'IT Operations Team'
              ? DEFAULT_PLUGIN_META.author
              : loaded.author,
        }
      : loaded;
  });
  const [manualAlerts, setManualAlerts] = useState<EmailAlertRecord[]>([]);

  const eventSourcesRef = useRef<Map<string, EventSource>>(new Map());

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.schedules, JSON.stringify(schedules));
  }, [schedules]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.smtp, JSON.stringify(smtp));
  }, [smtp]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.meta, JSON.stringify(pluginMeta));
  }, [pluginMeta]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.popular, JSON.stringify(popularPackages));
  }, [popularPackages]);

  function recordPopularFromJob(job: DeploymentJob) {
    if (job.action !== 'install' && job.action !== 'upgrade') return;
    if (!Array.isArray(job.packages) || job.packages.length === 0) return;
    const newlyCompleted = job.machines.filter((m) => {
      if (m.status !== 'completed') return false;
      const key = `${job.id}:${m.machineId}`;
      if (recordedInstallsRef.current.has(key)) return false;
      recordedInstallsRef.current.add(key);
      return true;
    });
    if (newlyCompleted.length === 0) return;

    const now = new Date().toISOString();
    setPopularPackages((prev) => {
      const byId = new Map<string, PopularPackageRecord>(
        prev.map((item) => [item.id.toLowerCase(), { ...item }])
      );
      for (const _m of newlyCompleted) {
        for (const pkg of job.packages) {
          const id = pkg.id.trim();
          if (!id || id.toLowerCase() === 'all') continue;
          const key = id.toLowerCase();
          const existing = byId.get(key);
          if (existing) {
            existing.count += 1;
            existing.lastInstalledAt = now;
          } else {
            const meta = CURATED_PACKAGES.find((c) => c.id.toLowerCase() === key);
            byId.set(key, {
              id,
              title: meta ? meta.title : id,
              count: 1,
              lastInstalledAt: now,
            });
          }
        }
      }
      return Array.from(byId.values())
        .sort((a, b) => b.count - a.count || b.lastInstalledAt.localeCompare(a.lastInstalledAt))
        .slice(0, 10);
    });
  }

  useEffect(() => {
    const sources = eventSourcesRef.current;
    return () => {
      for (const es of sources.values()) {
        es.close();
      }
      sources.clear();
    };
  }, []);

  const allAlerts = useMemo(() => {
    const jobAlerts = jobs.flatMap((j) => j.alertsTriggered);
    return [...manualAlerts, ...jobAlerts];
  }, [jobs, manualAlerts]);

  const availableGroups = useMemo(() => {
    const unique = Array.from(new Set(endpoints.map((e) => e.group)));
    return ['All Groups', ...unique];
  }, [endpoints]);

  const hasRunningJob = jobs.some((j) => j.status === 'running');

  function subscribeToJob(jobId: string) {
    if (eventSourcesRef.current.has(jobId)) return;
    const es = new EventSource(`/api/deploy/stream?jobId=${encodeURIComponent(jobId)}`);
    eventSourcesRef.current.set(jobId, es);

    const mergeJob = (updated: DeploymentJob) => {
      setJobs((prev) => {
        const exists = prev.some((j) => j.id === updated.id);
        if (!exists) return [updated, ...prev];
        return prev.map((j) => (j.id === updated.id ? { ...updated, logs: j.logs.length >= updated.logs.length ? j.logs : updated.logs } : j));
      });
      recordPopularFromJob(updated);
      if (updated.status !== 'running') {
        es.close();
        eventSourcesRef.current.delete(jobId);
      }
    };

    es.addEventListener('snapshot', (evt) => {
      try {
        const snap = JSON.parse((evt as MessageEvent).data) as DeploymentJob;
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === snap.id);
          return exists ? prev.map((j) => (j.id === snap.id ? snap : j)) : [snap, ...prev];
        });
      } catch {
        // Ignore malformed SSE frames
      }
    });

    es.addEventListener('job_update', (evt) => {
      try {
        mergeJob(JSON.parse((evt as MessageEvent).data) as DeploymentJob);
      } catch {
        // Ignore malformed SSE frames
      }
    });

    es.addEventListener('log', (evt) => {
      try {
        const entry = JSON.parse((evt as MessageEvent).data) as DeploymentLogEntry;
        setJobs((prev) =>
          prev.map((j) => {
            if (j.id !== entry.jobId) return j;
            if (j.logs.some((l) => l.id === entry.id)) return j;
            return { ...j, logs: [...j.logs, entry] };
          })
        );
      } catch {
        // Ignore malformed SSE frames
      }
    });

    es.addEventListener('alert', (evt) => {
      try {
        const alert = JSON.parse((evt as MessageEvent).data) as EmailAlertRecord;
        setJobs((prev) =>
          prev.map((j) => {
            if (j.id !== alert.jobId) return j;
            if (j.alertsTriggered.some((a) => a.id === alert.id)) return j;
            return { ...j, alertsTriggered: [alert, ...j.alertsTriggered] };
          })
        );
      } catch {
        // Ignore malformed SSE frames
      }
    });

    es.onerror = () => {
      es.close();
      eventSourcesRef.current.delete(jobId);
    };
  }

  async function launchDeployment(
    action: 'install' | 'upgrade' | 'uninstall',
    overridePackages?: { id: string; version: string }[],
    overrideMachines?: EndpointMachine[],
    overrideAutoBootstrap?: boolean
  ) {
    const targetMachines =
      overrideMachines || endpoints.filter((m) => selectedMachineIds.includes(m.id));
    const targetPackages =
      overridePackages || selectedPackages.map((p) => ({ id: p.id, version: p.version }));
    const effectiveOptions =
      overrideAutoBootstrap === undefined
        ? options
        : { ...options, autoBootstrapChoco: overrideAutoBootstrap };

    if (targetMachines.length === 0) return;
    if (targetPackages.length === 0 && !effectiveOptions.upgradeOutdated) return;

    setIsDeploying(true);
    setDeployError(null);
    try {
      const res = await fetch('/api/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          machines: targetMachines.map((m) => ({
            id: m.id,
            hostname: m.hostname,
            group: m.group,
            chocoInstalled: m.chocoInstalled,
            simulateFailure: m.simulateFailure,
          })),
          packages: targetPackages,
          options: effectiveOptions,
          smtp,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to launch deployment');

      const createdJob = data.job as DeploymentJob;
      setJobs((prev) => [createdJob, ...prev]);
      setActiveJobId(createdJob.id);
      setActiveSection('monitor');
      subscribeToJob(createdJob.id);
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : 'Unable to start deployment.');
    } finally {
      setIsDeploying(false);
    }
  }

  async function handleCancelJob(jobId: string) {
    try {
      const res = await fetch('/api/deploy/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId }),
      });
      if (!res.ok) return;
      const data = await res.json();
      const updated = data.job as DeploymentJob;
      setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
    } catch {
      // Keep UI responsive on network failure
    }
  }

  function handleRunScheduleNow(schedule: UpdateSchedule) {
    const targetMachines = endpoints.filter(
      (m) =>
        m.online &&
        (schedule.targetGroup === 'All Groups' || m.group === schedule.targetGroup)
    );
    const pkgList =
      schedule.targetMode === 'all_outdated'
        ? [{ id: 'googlechrome', version: 'latest' }, { id: '7zip', version: 'latest' }]
        : schedule.packages.map((id) => ({ id, version: 'latest' }));

    setSchedules((prev) =>
      prev.map((s) =>
        s.id === schedule.id
          ? { ...s, lastRun: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC' }
          : s
      )
    );
    launchDeployment('upgrade', pkgList, targetMachines, schedule.autoBootstrap);
  }

  function handleSendPreviewAlert() {
    const timestamp = new Date().toISOString().split('T')[1].slice(0, 8);
    const recipients = smtp.recipients.length > 0 ? smtp.recipients : ['it-ops@company.example'];
    const subject = `${smtp.subjectPrefix} Test failure notification — ${timestamp}`;
    const bodyPreview = [
      `Subject: ${subject}`,
      `From: ${smtp.fromAddress}`,
      `To: ${recipients.join(', ')}`,
      `Transport: ${
        smtp.useMeshCentralMail
          ? 'MeshCentral Mailserver'
          : `${smtp.host}:${smtp.port} (${smtp.secureMode.toUpperCase()})`
      }`,
      '',
      'This is a formatted preview of the failure alert email dispatched by the MeshCentral plugin.',
      'No real email was sent from this browser preview; live SMTP delivery executes inside MeshCentral.',
      '',
      'Example Failed Endpoint:',
      '  - OPS-KIOSK-02 (exit 1603): SHA256 checksum verification failed for 7zip.',
    ].join('\n');

    const alert: EmailAlertRecord = {
      id: `test-${Date.now().toString(36)}`,
      timestamp,
      jobId: 'test-alert',
      recipients,
      subject,
      failedMachines: ['OPS-KIOSK-02'],
      failedPackages: ['7zip'],
      reason: 'Preview test notification',
      mode: 'test',
      bodyPreview,
    };
    setManualAlerts((prev) => [alert, ...prev]);
  }

  async function handleDownloadZip() {
    setDownloadingZip(true);
    try {
      const filename = await downloadPluginZip(pluginMeta, schedules, smtp);
      setZipToast(`Downloaded ${filename}`);
      setTimeout(() => setZipToast(null), 3200);
    } finally {
      setDownloadingZip(false);
    }
  }

  function togglePackage(pkg: ChocoPackage) {
    setSelectedPackages((prev) =>
      prev.some((p) => p.id === pkg.id)
        ? prev.filter((p) => p.id !== pkg.id)
        : [...prev, pkg]
    );
  }

  function addCustomPackage(id: string) {
    if (selectedPackages.some((p) => p.id === id)) return;
    setSelectedPackages((prev) => [
      ...prev,
      {
        id,
        title: id,
        version: 'latest',
        summary: 'Custom Chocolatey package ID.',
        authors: 'Custom Entry',
        downloads: 0,
        category: 'Custom',
        source: 'catalog',
      },
    ]);
  }

  function toggleMachine(id: string) {
    setSelectedMachineIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  return (
    <div className="min-h-screen flex bg-[#0d1117] text-[#e6edf3]">
      <Sidebar
        activeSection={activeSection}
        onSelect={setActiveSection}
        hasRunningJob={hasRunningJob}
        scheduleCount={schedules.filter((s) => s.enabled).length}
        alertCount={allAlerts.length}
        selectedPackageCount={selectedPackages.length}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-16 bg-[#161b22]/95 backdrop-blur border-b border-[#262f3f] px-4 sm:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 text-slate-400 hover:text-white rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline whitespace-nowrap">
                MeshCentral Plugin
              </span>
              <span aria-hidden="true" className="text-slate-600 hidden sm:inline">
                /
              </span>
              <span className="font-semibold text-slate-100 truncate whitespace-nowrap">
                {SECTION_LABELS[activeSection]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {zipToast && (
              <span className="hidden md:inline text-xs font-medium text-emerald-400 whitespace-nowrap">
                {zipToast}
              </span>
            )}
            <button
              type="button"
              disabled={downloadingZip}
              onClick={handleDownloadZip}
              className="h-9 px-3.5 inline-flex items-center gap-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:bg-slate-700 disabled:text-slate-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Download Plugin
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-8 py-6 max-w-[1440px] w-full mx-auto">
          {activeSection === 'deploy' && (
            <PackagesView
              endpoints={endpoints}
              popularPackages={popularPackages}
              selectedPackages={selectedPackages}
              onTogglePackage={togglePackage}
              onAddCustomPackage={addCustomPackage}
              selectedMachineIds={selectedMachineIds}
              onToggleMachine={toggleMachine}
              onSelectAllOnline={() =>
                setSelectedMachineIds(endpoints.filter((e) => e.online).map((e) => e.id))
              }
              onSelectMissingChoco={() =>
                setSelectedMachineIds(
                  endpoints.filter((e) => e.online && !e.chocoInstalled).map((e) => e.id)
                )
              }
              onClearMachines={() => setSelectedMachineIds([])}
              onClearPackages={() => setSelectedPackages([])}
              options={options}
              onChangeOptions={setOptions}
              onLaunchDeploy={(verb) => launchDeployment(verb)}
              isDeploying={isDeploying}
              deployError={deployError}
            />
          )}

          {activeSection === 'monitor' && (
            <MonitorView
              jobs={jobs}
              activeJobId={activeJobId}
              onSelectJob={setActiveJobId}
              onCancelJob={handleCancelJob}
              onGoToDeploy={() => setActiveSection('deploy')}
              onGoToAlerts={() => setActiveSection('alerts')}
            />
          )}

          {activeSection === 'schedules' && (
            <SchedulesView
              schedules={schedules}
              availableGroups={availableGroups}
              onChangeSchedules={setSchedules}
              onRunScheduleNow={handleRunScheduleNow}
            />
          )}

          {activeSection === 'alerts' && (
            <AlertsView
              smtp={smtp}
              onChangeSmtp={setSmtp}
              alerts={allAlerts}
              onSendPreviewAlert={handleSendPreviewAlert}
            />
          )}

          {activeSection === 'export' && (
            <PluginExportView
              meta={pluginMeta}
              onChangeMeta={setPluginMeta}
              schedules={schedules}
              smtp={smtp}
              onDownloadZip={handleDownloadZip}
              downloading={downloadingZip}
            />
          )}
        </main>
      </div>
    </div>
  );
}
