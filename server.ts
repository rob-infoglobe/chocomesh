import express, { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { CURATED_PACKAGES } from './src/data/catalog.ts';
import type {
  ChocoPackage,
  DeployOptions,
  DeploymentJob,
  DeploymentLogEntry,
  EmailAlertRecord,
  MachineJobState,
  SmtpConfig,
} from './src/types.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const PACKAGE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

interface ActiveJobRecord {
  job: DeploymentJob;
  timers: NodeJS.Timeout[];
  clients: Set<Response>;
  cancelled: boolean;
}

const activeJobs = new Map<string, ActiveJobRecord>();

function nowTime(): string {
  return new Date().toISOString().split('T')[1].slice(0, 8);
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i');
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

function parseChocolateyAtom(xml: string): ChocoPackage[] {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) || [];
  const parsed: ChocoPackage[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    let id = extractXmlTag(entry, 'd:Id') || extractXmlTag(entry, 'title');
    if (!id) {
      const idUrl = extractXmlTag(entry, 'id');
      const m = idUrl.match(/Id='([^']+)'/i);
      if (m) id = m[1].trim();
    }
    if (!id || !PACKAGE_ID_REGEX.test(id)) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const version = extractXmlTag(entry, 'd:Version') || 'latest';
    const title = extractXmlTag(entry, 'd:Title') || id;
    const summaryRaw =
      extractXmlTag(entry, 'summary') ||
      extractXmlTag(entry, 'd:Summary') ||
      extractXmlTag(entry, 'd:Description');
    const summary =
      summaryRaw
        .replace(/[#*_`[\]()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140) || 'Chocolatey community package.';
    const authorBlock = entry.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/i);
    const authors =
      (authorBlock ? decodeXmlEntities(authorBlock[1].trim()) : '') ||
      extractXmlTag(entry, 'd:Authors') ||
      'Community Maintainer';
    const downloadsRaw = extractXmlTag(entry, 'd:DownloadCount');
    const downloads = Number.parseInt(downloadsRaw, 10) || 0;
    const projectUrl = extractXmlTag(entry, 'd:ProjectUrl');

    parsed.push({
      id,
      title,
      version,
      summary,
      authors,
      downloads,
      category: 'Community',
      source: 'live',
      projectUrl: projectUrl.startsWith('https://') ? projectUrl : undefined,
    });
  }

  return parsed;
}

function rankChocolateyResults(packages: ChocoPackage[], query: string): ChocoPackage[] {
  const q = query.trim().toLowerCase();
  if (!q) return packages.sort((a, b) => b.downloads - a.downloads);

  const score = (pkg: ChocoPackage): number => {
    const id = pkg.id.toLowerCase();
    const title = pkg.title.toLowerCase();
    if (id === q) return 4;
    if (id.startsWith(q)) return 3;
    if (id.includes(q) || title.includes(q)) return 2;
    return 1;
  };

  return [...packages].sort((a, b) => {
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return b.downloads - a.downloads;
  });
}

function sendSse(record: ActiveJobRecord, event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of record.clients) {
    try {
      res.write(payload);
    } catch {
      record.clients.delete(res);
    }
  }
}

function pushLog(
  record: ActiveJobRecord,
  machine: MachineJobState,
  level: DeploymentLogEntry['level'],
  message: string
): void {
  const entry: DeploymentLogEntry = {
    id: crypto.randomBytes(6).toString('hex'),
    timestamp: nowTime(),
    jobId: record.job.id,
    machineId: machine.machineId,
    hostname: machine.hostname,
    level,
    message,
  };
  record.job.logs.push(entry);
  if (record.job.logs.length > 800) {
    record.job.logs.shift();
  }
  sendSse(record, 'log', entry);
}

function buildAlertRecord(
  job: DeploymentJob,
  failedMachines: MachineJobState[],
  smtp: SmtpConfig | undefined
): EmailAlertRecord {
  const recipients =
    smtp && Array.isArray(smtp.recipients) && smtp.recipients.length > 0
      ? smtp.recipients
      : ['it-ops@company.example'];
  const prefix = smtp?.subjectPrefix || '[MeshCentral Choco]';
  const failedNames = failedMachines.map((m) => m.hostname);
  const pkgIds = job.packages.map((p) => p.id);
  const tailLines = Math.max(5, Math.min(50, smtp?.includeLogTailLines || 20));
  const recentLogs = job.logs
    .filter((l) => failedMachines.some((m) => m.machineId === l.machineId))
    .slice(-tailLines)
    .map((l) => `[${l.timestamp}] [${l.hostname}] ${l.message}`);

  const subject = `${prefix} ${job.action} failed on ${failedMachines.length} endpoint(s) — ${job.id}`;
  const bodyPreview = [
    `Subject: ${subject}`,
    `From: ${smtp?.fromAddress || 'meshcentral@company.example'}`,
    `To: ${recipients.join(', ')}`,
    `Transport: ${smtp?.useMeshCentralMail ? 'MeshCentral Mailserver' : `${smtp?.host || 'smtp.company.example'}:${smtp?.port || 587} (${smtp?.secureMode || 'starttls'})`}`,
    '',
    'MeshCentral Chocolatey Deployment Failure Report',
    '------------------------------------------------',
    `Job ID: ${job.id}`,
    `Action: choco ${job.action}`,
    `Packages: ${pkgIds.join(', ')}`,
    `Timestamp: ${new Date().toISOString()}`,
    '',
    'Failed Endpoints:',
    ...failedMachines.map((m) => `  - ${m.hostname} (exit ${m.exitCode}): ${m.errorSummary || 'Non-zero exit code'}`),
    '',
    'Log Tail:',
    ...(recentLogs.length > 0 ? recentLogs : ['  (no additional output captured)']),
  ].join('\n');

  return {
    id: `alert-${crypto.randomBytes(4).toString('hex')}`,
    timestamp: nowTime(),
    jobId: job.id,
    recipients,
    subject,
    failedMachines: failedNames,
    failedPackages: pkgIds,
    reason: failedMachines[0]?.errorSummary || 'Deployment exited with non-zero code',
    mode: smtp?.triggerMode === 'digest' ? 'digest' : 'immediate',
    bodyPreview,
  };
}

function finalizeJobIfDone(record: ActiveJobRecord, smtp: SmtpConfig | undefined): void {
  const { job } = record;
  const stillRunning = job.machines.some(
    (m) =>
      m.status === 'queued' ||
      m.status === 'checking_choco' ||
      m.status === 'bootstrapping_choco' ||
      m.status === 'downloading' ||
      m.status === 'installing'
  );
  if (stillRunning) return;

  job.finishedAt = new Date().toISOString();
  const failed = job.machines.filter((m) => m.status === 'failed');
  const cancelled = job.machines.filter((m) => m.status === 'cancelled');

  if (record.cancelled || (cancelled.length > 0 && failed.length === 0)) {
    job.status = 'cancelled';
  } else if (failed.length === 0) {
    job.status = 'completed';
  } else if (failed.length === job.machines.length) {
    job.status = 'failed';
  } else {
    job.status = 'completed_with_errors';
  }

  const smtpEnabled = smtp ? smtp.enabled : true;
  const threshold = smtp ? Math.max(1, smtp.minFailedMachines || 1) : 1;
  if (smtpEnabled && failed.length >= threshold) {
    const alert = buildAlertRecord(job, failed, smtp);
    job.alertsTriggered.push(alert);
    sendSse(record, 'alert', alert);
    pushLog(
      record,
      failed[0],
      'warn',
      `Failure email alert queued for ${alert.recipients.join(', ')} (${failed.length} failed host${failed.length === 1 ? '' : 's'}).`
    );
  }

  sendSse(record, 'job_update', job);
  for (const timer of record.timers) {
    clearTimeout(timer);
  }
  record.timers = [];
}

interface IncomingMachineInput {
  id: string;
  hostname: string;
  group: string;
  chocoInstalled: boolean;
  simulateFailure?: boolean;
}

function scheduleMachineSimulation(
  record: ActiveJobRecord,
  machine: MachineJobState,
  input: IncomingMachineInput,
  index: number,
  smtp: SmtpConfig | undefined
): void {
  const { job } = record;
  const baseDelay = index * 420;
  let elapsed = baseDelay;

  const schedule = (delayMs: number, fn: () => void) => {
    const timer = setTimeout(() => {
      if (record.cancelled) return;
      fn();
    }, delayMs);
    record.timers.push(timer);
  };

  schedule(elapsed + 250, () => {
    machine.startedAt = new Date().toISOString();
    machine.status = 'checking_choco';
    machine.progress = 8;
    pushLog(record, machine, 'info', 'MeshAgent received plugin command: choco_execute');
    pushLog(record, machine, 'stdout', 'Checking for C:\\ProgramData\\chocolatey\\bin\\choco.exe ...');
    sendSse(record, 'job_update', job);
  });

  elapsed += 900;

  if (!input.chocoInstalled) {
    if (!job.options.autoBootstrapChoco) {
      schedule(elapsed, () => {
        machine.status = 'failed';
        machine.progress = 100;
        machine.exitCode = 1;
        machine.finishedAt = new Date().toISOString();
        machine.errorSummary = 'Chocolatey not installed and auto-bootstrap is disabled.';
        pushLog(record, machine, 'error', 'choco.exe not found. Enable "Install Chocolatey if missing" to bootstrap automatically.');
        sendSse(record, 'job_update', job);
        finalizeJobIfDone(record, smtp);
      });
      return;
    }

    schedule(elapsed, () => {
      machine.status = 'bootstrapping_choco';
      machine.progress = 18;
      pushLog(record, machine, 'warn', 'Chocolatey is not installed on this endpoint. Starting automated bootstrap...');
      pushLog(record, machine, 'stdout', 'PowerShell: Enabling TLS 1.2 security protocol');
      sendSse(record, 'job_update', job);
    });
    elapsed += 950;

    schedule(elapsed, () => {
      machine.progress = 32;
      pushLog(record, machine, 'stdout', 'Downloading https://community.chocolatey.org/install.ps1');
      pushLog(record, machine, 'stdout', 'Creating Chocolatey folders in C:\\ProgramData\\chocolatey');
      sendSse(record, 'job_update', job);
    });
    elapsed += 950;

    schedule(elapsed, () => {
      machine.progress = 40;
      pushLog(record, machine, 'success', 'Chocolatey v2.4.1 installed and added to PATH.');
      sendSse(record, 'job_update', job);
    });
    elapsed += 600;
  } else {
    schedule(elapsed, () => {
      machine.progress = 22;
      pushLog(record, machine, 'info', 'Detected Chocolatey at C:\\ProgramData\\chocolatey\\bin\\choco.exe');
      sendSse(record, 'job_update', job);
    });
    elapsed += 500;
  }

  const pkgCount = job.packages.length;
  for (let pIdx = 0; pIdx < pkgCount; pIdx++) {
    const pkg = job.packages[pIdx];
    const startPct = 40 + Math.floor((pIdx / pkgCount) * 52);
    const midPct = 40 + Math.floor(((pIdx + 0.55) / pkgCount) * 52);
    const flags = [
      job.options.confirmYes ? '-y' : '',
      job.options.noProgress ? '--no-progress' : '',
      job.options.ignoreChecksums ? '--ignore-checksums' : '',
      job.options.forceReinstall ? '--force' : '',
    ]
      .filter(Boolean)
      .join(' ');

    schedule(elapsed, () => {
      machine.status = 'downloading';
      machine.currentPackage = pkg.id;
      machine.progress = startPct;
      pushLog(record, machine, 'info', `Executing: choco ${job.action} ${pkg.id} ${flags}`.trim());
      pushLog(record, machine, 'stdout', `Chocolatey v2.4.1 — Installing ${pkg.id} v${pkg.version}...`);
      sendSse(record, 'job_update', job);
    });
    elapsed += 850;

    const shouldFailHere = Boolean(input.simulateFailure) && pIdx === pkgCount - 1;
    if (shouldFailHere) {
      schedule(elapsed, () => {
        machine.status = 'installing';
        machine.progress = midPct;
        pushLog(record, machine, 'stdout', `Downloading ${pkg.id} ${pkg.version} package archive...`);
        sendSse(record, 'job_update', job);
      });
      elapsed += 750;

      schedule(elapsed, () => {
        machine.status = 'failed';
        machine.progress = 100;
        machine.exitCode = 1603;
        machine.finishedAt = new Date().toISOString();
        machine.errorSummary = job.options.ignoreChecksums
          ? `Installer failed for ${pkg.id} (exit 1603 — fatal error during installation).`
          : `SHA256 checksum verification failed for ${pkg.id} (exit 1603).`;
        pushLog(
          record,
          machine,
          'stderr',
          job.options.ignoreChecksums
            ? `ERROR: Running ["${pkg.id}" installer] returned exit code 1603 (disk locked or pending reboot).`
            : `ERROR: Checksums do not match for ${pkg.id} ${pkg.version}. Re-run with --ignore-checksums or inspect feed cache.`
        );
        pushLog(record, machine, 'error', `${pkg.id} installation failed (exit code 1603).`);
        sendSse(record, 'job_update', job);
        finalizeJobIfDone(record, smtp);
      });
      return;
    }

    schedule(elapsed, () => {
      machine.status = 'installing';
      machine.progress = midPct;
      pushLog(record, machine, 'stdout', `Checksum verified for ${pkg.id} v${pkg.version}. Running silent installer...`);
      sendSse(record, 'job_update', job);
    });
    elapsed += 800;

    schedule(elapsed, () => {
      pushLog(record, machine, 'stdout', `The install of ${pkg.id} was successful. Software installed to Program Files.`);
      sendSse(record, 'job_update', job);
    });
    elapsed += 400;
  }

  if (job.options.upgradeOutdated) {
    schedule(elapsed, () => {
      machine.status = 'installing';
      machine.currentPackage = 'outdated-check';
      machine.progress = Math.max(machine.progress, 92);
      pushLog(record, machine, 'info', '[CHOCO] Checking for outdated packages (choco outdated)...');
      sendSse(record, 'job_update', job);
    });
    elapsed += 650;

    schedule(elapsed, () => {
      pushLog(record, machine, 'stdout', '[CHOCO] Outdated: curl (8.10.1 -> 8.11.1)');
      pushLog(record, machine, 'info', '[CHOCO] Upgrading 1 outdated package(s): choco upgrade all -y --no-progress');
      sendSse(record, 'job_update', job);
    });
    elapsed += 700;

    schedule(elapsed, () => {
      pushLog(record, machine, 'stdout', 'Upgraded curl to v8.11.1 successfully.');
      sendSse(record, 'job_update', job);
    });
    elapsed += 350;
  }

  schedule(elapsed, () => {
    machine.status = 'completed';
    machine.currentPackage = null;
    machine.progress = 100;
    machine.exitCode = 0;
    machine.finishedAt = new Date().toISOString();
    pushLog(
      record,
      machine,
      'success',
      pkgCount > 0
        ? `Completed ${pkgCount} package${pkgCount === 1 ? '' : 's'}${job.options.upgradeOutdated ? ' + outdated check' : ''} with exit code 0.`
        : 'Outdated package check and upgrade completed with exit code 0.'
    );
    sendSse(record, 'job_update', job);
    finalizeJobIfDone(record, smtp);
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '512kb' }));

  // Live proxy to Chocolatey community OData v2 API
  app.get('/api/choco/search', async (req: Request, res: Response) => {
    const rawQuery = String(req.query.q || '').trim().slice(0, 80);
    const category = String(req.query.category || 'All').trim();
    const shouldQueryLive = rawQuery.length >= 1 || category === 'All';

    if (shouldQueryLive) {
      const sanitized = rawQuery.replace(/'/g, "''");
      const url = rawQuery.length >= 1
        ? `https://community.chocolatey.org/api/v2/Search()?searchTerm=${encodeURIComponent(`'${sanitized}'`)}&includePrerelease=false&targetFramework=''&$filter=IsLatestVersion&$orderby=${encodeURIComponent('DownloadCount desc')}&$top=40`
        : `https://community.chocolatey.org/api/v2/Packages()?$filter=IsLatestVersion&$orderby=${encodeURIComponent('DownloadCount desc')}&$top=24`;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const upstream = await fetch(url, {
          signal: controller.signal,
          headers: { 'User-Agent': 'ChocoMesh/1.3.1' },
        });
        clearTimeout(timeout);
        if (upstream.ok) {
          const xml = await upstream.text();
          const parsed = parseChocolateyAtom(xml);
          const packages = rankChocolateyResults(parsed, rawQuery).slice(0, 24);
          return res.json({ source: 'live', query: rawQuery, packages });
        }
      } catch {
        clearTimeout(timeout);
      }

      // Network failure or non-200 fallback to curated catalog
      const q = rawQuery.toLowerCase();
      const fallback = CURATED_PACKAGES.filter((pkg) => {
        if (!q) return true;
        return (
          pkg.id.toLowerCase().includes(q) ||
          pkg.title.toLowerCase().includes(q) ||
          pkg.summary.toLowerCase().includes(q) ||
          pkg.authors.toLowerCase().includes(q)
        );
      });
      return res.json({
        source: 'catalog',
        error: 'Unable to reach community.chocolatey.org',
        packages: fallback,
      });
    }

    const filtered = CURATED_PACKAGES.filter((pkg) => pkg.category === category);
    return res.json({ source: 'catalog', packages: filtered });
  });

  // Create a bulk deployment job streamed via SSE
  app.post('/api/deploy', (req: Request, res: Response) => {
    const { action, machines, packages, options, smtp } = req.body || {};
    const validAction = action === 'upgrade' || action === 'uninstall' ? action : 'install';

    if (!Array.isArray(machines) || machines.length === 0 || machines.length > 50) {
      return res.status(400).json({ error: 'Select between 1 and 50 target machines.' });
    }
    const upgradeOutdated = Boolean(options?.upgradeOutdated ?? true);
    if (!Array.isArray(packages) || packages.length > 20 || (packages.length === 0 && !upgradeOutdated)) {
      return res.status(400).json({ error: 'Select between 1 and 20 Chocolatey packages (or enable outdated updates).' });
    }

    const safePackages = packages
      .map((p: { id?: string; version?: string }) => ({
        id: String(p?.id || '').trim(),
        version: String(p?.version || 'latest').trim().slice(0, 40),
      }))
      .filter((p: { id: string }) => PACKAGE_ID_REGEX.test(p.id));

    if (safePackages.length === 0 && !upgradeOutdated) {
      return res.status(400).json({ error: 'No valid Chocolatey package IDs supplied.' });
    }

    const safeOptions: DeployOptions = {
      autoBootstrapChoco: Boolean(options?.autoBootstrapChoco ?? true),
      upgradeOutdated,
      confirmYes: Boolean(options?.confirmYes ?? true),
      ignoreChecksums: Boolean(options?.ignoreChecksums ?? false),
      noProgress: Boolean(options?.noProgress ?? true),
      forceReinstall: Boolean(options?.forceReinstall ?? false),
      rebootPolicy:
        options?.rebootPolicy === 'prompt' || options?.rebootPolicy === 'auto-after-window'
          ? options.rebootPolicy
          : 'none',
      concurrency: Math.max(1, Math.min(20, Number(options?.concurrency) || 5)),
      extraArgs: String(options?.extraArgs || '').slice(0, 120),
    };

    const jobId = `job-${crypto.randomBytes(4).toString('hex')}`;
    const safeMachineInputs: IncomingMachineInput[] = machines.map((m: IncomingMachineInput) => ({
      id: String(m.id || crypto.randomBytes(4).toString('hex')),
      hostname: String(m.hostname || 'WINDOWS-NODE').slice(0, 64),
      group: String(m.group || 'Default').slice(0, 48),
      chocoInstalled: Boolean(m.chocoInstalled),
      simulateFailure: Boolean(m.simulateFailure),
    }));

    const machineStates: MachineJobState[] = safeMachineInputs.map((m) => ({
      machineId: m.id,
      hostname: m.hostname,
      group: m.group,
      chocoInstalledInitially: m.chocoInstalled,
      status: 'queued',
      progress: 0,
      currentPackage: null,
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      errorSummary: null,
    }));

    const job: DeploymentJob = {
      id: jobId,
      action: validAction,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      status: 'running',
      packages: safePackages,
      options: safeOptions,
      machines: machineStates,
      logs: [],
      alertsTriggered: [],
    };

    const record: ActiveJobRecord = {
      job,
      timers: [],
      clients: new Set<Response>(),
      cancelled: false,
    };
    activeJobs.set(jobId, record);

    // Trim oldest history beyond 25 jobs
    if (activeJobs.size > 25) {
      const oldestKey = activeJobs.keys().next().value;
      if (oldestKey) activeJobs.delete(oldestKey);
    }

    safeMachineInputs.forEach((input, idx) => {
      scheduleMachineSimulation(record, machineStates[idx], input, idx, smtp);
    });

    return res.status(201).json({ job });
  });

  // Real-time Server-Sent Events stream for deployment progress & logs
  app.get('/api/deploy/stream', (req: Request, res: Response) => {
    const jobId = String(req.query.jobId || '');
    const record = activeJobs.get(jobId);
    if (!record) {
      return res.status(404).json({ error: 'Deployment job not found.' });
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    record.clients.add(res);
    res.write(`event: snapshot\ndata: ${JSON.stringify(record.job)}\n\n`);

    req.on('close', () => {
      record.clients.delete(res);
    });
  });

  app.post('/api/deploy/cancel', (req: Request, res: Response) => {
    const jobId = String(req.body?.jobId || '');
    const record = activeJobs.get(jobId);
    if (!record) {
      return res.status(404).json({ error: 'Job not found.' });
    }
    record.cancelled = true;
    for (const timer of record.timers) {
      clearTimeout(timer);
    }
    record.timers = [];
    for (const m of record.job.machines) {
      if (m.status !== 'completed' && m.status !== 'failed') {
        m.status = 'cancelled';
        m.finishedAt = new Date().toISOString();
        m.errorSummary = 'Cancelled by operator.';
      }
    }
    record.job.status = 'cancelled';
    record.job.finishedAt = new Date().toISOString();
    sendSse(record, 'job_update', record.job);
    return res.json({ job: record.job });
  });

  app.get('/api/jobs', (_req: Request, res: Response) => {
    const list = Array.from(activeJobs.values())
      .map((r) => r.job)
      .reverse();
    return res.json({ jobs: list });
  });

  // Mount Vite middleware in development, static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ChocoMesh server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
