/**
 * MeshCentral Plugin: Chocolatey Software Deploy (choco)
 * Version: 1.3.11
 *
 * Server-side plugin module handling:
 * - Admin panel & device panel HTTP endpoints
 * - Live Chocolatey OData v2 package search proxy
 * - Bulk remote job orchestration across connected Windows MeshAgents
 * - Real-time SSE log streaming to browser clients
 * - Automated cron-style update scheduler
 * - SMTP email notifications for failed installations
 */
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const PLUGIN_SHORT_NAME = "choco";
const PACKAGE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

module.exports[PLUGIN_SHORT_NAME] = function (parent) {
  const obj = {};
  obj.parent = parent;
  obj.meshServer = (parent && parent.parent) || null;
  obj.VIEWS = __dirname + '/views/';
  obj.dataDir = path.join((obj.meshServer && obj.meshServer.datapath) || __dirname, 'plugins', PLUGIN_SHORT_NAME + '-data');
  obj.configPath = path.join(__dirname, 'config.json');
  obj.schedulesPath = path.join(obj.dataDir, 'scheduler.json');
  obj.jobs = new Map();
  obj.nodeNames = new Map();
  obj.sseClients = new Set();
  obj.schedulerTimer = null;
  obj.lastMinuteStamp = '';
  obj.exports = ['onWebUIStartupEnd', 'onDeviceRefreshEnd', 'chocoOpenTab', 'chocoHideTab'];

  function logDebug(msg) {
    if (obj.meshServer && typeof obj.meshServer.debug === 'function') {
      obj.meshServer.debug('plugin', PLUGIN_SHORT_NAME + ' ' + msg);
    }
  }

  function ensureDataDir() {
    if (!fs.existsSync(obj.dataDir)) {
      fs.mkdirSync(obj.dataDir, { recursive: true });
    }
    const seedScheduler = path.join(__dirname, 'scheduler.json');
    if (!fs.existsSync(obj.schedulesPath) && fs.existsSync(seedScheduler)) {
      fs.copyFileSync(seedScheduler, obj.schedulesPath);
    }
  }

  function loadSettings() {
    try {
      const parsed = JSON.parse(fs.readFileSync(obj.configPath, 'utf8'));
      return parsed.settings || {};
    } catch (err) {
      return {};
    }
  }

  function loadSchedules() {
    try {
      const parsed = JSON.parse(fs.readFileSync(obj.schedulesPath, 'utf8'));
      return Array.isArray(parsed.schedules) ? parsed.schedules : [];
    } catch (err) {
      return [];
    }
  }

  function saveSchedules(schedules) {
    ensureDataDir();
    fs.writeFileSync(
      obj.schedulesPath,
      JSON.stringify({ updatedAt: new Date().toISOString(), schedules }, null, 2),
      'utf8'
    );
  }

  function normalizePopularPackages(list) {
    if (!Array.isArray(list)) return [];
    const byId = new Map();
    for (const item of list) {
      if (!item || !item.id) continue;
      const id = String(item.id).trim();
      if (!id || id.toLowerCase() === 'all' || !PACKAGE_ID_REGEX.test(id)) continue;
      const key = id.toLowerCase();
      const count = Math.max(1, Number(item.count) || 1);
      const lastInstalledAt = item.lastInstalledAt || new Date().toISOString();
      const existing = byId.get(key);
      if (!existing || count > existing.count) {
        byId.set(key, {
          id,
          title: item.title ? String(item.title).slice(0, 80) : id,
          count,
          lastInstalledAt,
        });
      }
    }
    return Array.from(byId.values())
      .sort((a, b) => (b.count - a.count) || String(b.lastInstalledAt).localeCompare(String(a.lastInstalledAt)))
      .slice(0, 10);
  }

  function loadPopularPackages() {
    const settings = loadSettings();
    return normalizePopularPackages(settings.popularPackages);
  }

  function savePopularPackages(list) {
    try {
      const normalized = normalizePopularPackages(list);
      const full = JSON.parse(fs.readFileSync(obj.configPath, 'utf8'));
      full.settings = full.settings || {};
      full.settings.popularPackages = normalized;
      fs.writeFileSync(obj.configPath, JSON.stringify(full, null, 2), 'utf8');
      return normalized;
    } catch (err) {
      logDebug('savePopularPackages failed: ' + err.message);
      return normalizePopularPackages(list);
    }
  }

  function recordInstalledPackages(pkgIds, action) {
    if (action !== 'install' && action !== 'upgrade') return null;
    if (!Array.isArray(pkgIds) || pkgIds.length === 0) return null;
    const valid = sanitizePackageIds(pkgIds).filter((id) => id.toLowerCase() !== 'all');
    if (valid.length === 0) return null;
    const seen = new Set();
    const now = new Date().toISOString();
    const current = loadPopularPackages();
    const byId = new Map(current.map((p) => [p.id.toLowerCase(), Object.assign({}, p)]));
    for (const rawId of valid) {
      const key = rawId.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const existing = byId.get(key);
      if (existing) {
        existing.count = (Number(existing.count) || 0) + 1;
        existing.lastInstalledAt = now;
      } else {
        byId.set(key, { id: rawId, title: rawId, count: 1, lastInstalledAt: now });
      }
    }
    const updated = savePopularPackages(Array.from(byId.values()));
    broadcastEvent('popular_update', { popular: updated });
    return updated;
  }

  function resolveUser(req, user) {
    if (user) return user;
    if (req && req.session && req.session.userid && obj.meshServer && obj.meshServer.webserver && obj.meshServer.webserver.users) {
      return obj.meshServer.webserver.users[req.session.userid] || null;
    }
    return null;
  }

  function hasAdminAccess(user) {
    if (!user) return false;
    var sa = (user.siteadmin || 0) >>> 0;
    if (sa === 0xFFFFFFFF || (sa & 0x02) !== 0 || (sa & 0x01) !== 0) return true;
    var settings = loadSettings();
    return settings.allowStandardUsers === true;
  }

  function broadcastEvent(eventName, payload) {
    const data = 'event: ' + eventName + '\ndata: ' + JSON.stringify(payload) + '\n\n';
    for (const res of obj.sseClients) {
      try {
        res.write(data);
      } catch (err) {
        obj.sseClients.delete(res);
      }
    }
  }

  function sanitizePackageIds(list) {
    if (!Array.isArray(list)) return [];
    return list
      .map((item) => String(item).trim())
      .filter((id) => PACKAGE_ID_REGEX.test(id))
      .slice(0, 30);
  }

  // Send failure notification email via nodemailer or MeshCentral's native mailserver
  async function sendFailureEmail(job, failedMachines, forceSend) {
    const settings = loadSettings();
    const smtp = settings.smtp || {};
    if (!forceSend && !smtp.enabled) return;
    if (!Array.isArray(smtp.recipients) || smtp.recipients.length === 0) {
      if (forceSend) throw new Error('Add at least one recipient email address.');
      return;
    }
    if (!forceSend && failedMachines.length < (smtp.minFailedMachines || 1)) return;

    const tailCount = Math.max(5, Math.min(200, smtp.includeLogTailLines || 25));
    const subject =
      (smtp.subjectPrefix || '[MeshCentral Choco]') +
      ' Deployment failed on ' +
      failedMachines.length +
      ' endpoint(s) — Job ' +
      job.id;

    const lines = [
      'MeshCentral Chocolatey Deployment Failure Report',
      '------------------------------------------------',
      'Job ID: ' + job.id,
      'Action: ' + job.action,
      'Packages: ' + job.packages.join(', '),
      'Time: ' + new Date().toISOString(),
      '',
      'Failed Endpoints:',
      ...failedMachines.map(
        (m) => '  - ' + m.hostname + ' (exit ' + m.exitCode + '): ' + (m.error || 'Unknown error')
      ),
      '',
      'Recent Log Output:',
      ...job.logs.slice(-tailCount).map((l) => '[' + l.ts + '] [' + l.hostname + '] ' + l.msg),
    ];
    const bodyText = lines.join('\n');

    // Prefer MeshCentral's built-in mailserver if configured and selected
    if (smtp.useMeshCentralMail && obj.meshServer.mailserver && typeof obj.meshServer.mailserver.sendMail === 'function') {
      try {
        await obj.meshServer.mailserver.sendMail(smtp.recipients.join(','), subject, bodyText, null);
        return;
      } catch (err) {
        logDebug('native mailserver failed: ' + err.message);
      }
    }

    // Fallback to nodemailer with password sourced strictly from environment variable
    let nodemailer;
    try {
      nodemailer = require('nodemailer');
    } catch (err) {
      logDebug('nodemailer not installed; skipping SMTP alert');
      if (forceSend) throw new Error('nodemailer is not installed in the plugin directory (run npm install --production).');
      return;
    }

    const envKey = smtp.passwordEnvVar || 'CHOCOMESH_SMTP_PASS';
    const password = process.env[envKey] || '';
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: Number(smtp.port) || 587,
      secure: Boolean(smtp.secure),
      requireTLS: Boolean(smtp.requireTLS),
      auth: smtp.username && password ? { user: smtp.username, pass: password } : undefined,
    });

    await transporter.sendMail({
      from: smtp.fromAddress || 'meshcentral@localhost',
      to: smtp.recipients.join(','),
      subject,
      text: bodyText,
    });
  }

  function appendJobLog(job, nodeId, hostname, level, message) {
    const text = String(message || '').replace(/\r/g, '');
    if (!text.trim()) return;
    const entry = {
      ts: new Date().toISOString(),
      hostname: hostname || nodeId || 'SYSTEM',
      level: level || 'stdout',
      msg: text,
    };
    job.logs.push(entry);
    if (job.logs.length > 2000) job.logs.shift();
    broadcastEvent('log', { jobId: job.id, nodeId, entry });
  }

  function buildChocoCommandPreview(action, packages, options) {
    const opts = options || {};
    const upgradeOutdated = opts.upgradeOutdated !== false && action !== 'upgrade_all';
    const hasPkgs = Array.isArray(packages) && packages.length > 0;
    const tailFlags = [];
    if (opts.confirmYes !== false) tailFlags.push('-y');
    if (opts.noProgress !== false) tailFlags.push('--no-progress');
    if (opts.ignoreChecksums) tailFlags.push('--ignore-checksums');

    if (!hasPkgs && upgradeOutdated) {
      return {
        verb: 'outdated',
        args: ['outdated', '-r'],
        display: 'choco outdated && choco upgrade all' + (tailFlags.length ? ' ' + tailFlags.join(' ') : ''),
      };
    }

    const args = [];
    if (action === 'upgrade_all') {
      args.push('upgrade', 'all');
    } else {
      const verb = action === 'upgrade' ? 'upgrade' : (action === 'uninstall' ? 'uninstall' : 'install');
      args.push(verb, ...packages);
    }
    args.push(...tailFlags);
    if (action === 'upgrade_all' && Array.isArray(opts.excludedPackages) && opts.excludedPackages.length > 0) {
      const safeEx = sanitizePackageIds(opts.excludedPackages);
      if (safeEx.length > 0) args.push('--except=' + safeEx.join(','));
    }
    let display = 'choco ' + args.join(' ');
    if (upgradeOutdated) {
      display += ' && choco outdated && choco upgrade all' + (tailFlags.length ? ' ' + tailFlags.join(' ') : '');
    }
    return { verb: args[0], args, display };
  }

  function psQuote(val) {
    return "'" + String(val || '').replace(/'/g, "''") + "'";
  }

  function buildWindowsChocoScript(action, packages, options) {
    const opts = options || {};
    const cmdInfo = buildChocoCommandPreview(action, packages, opts);
    const hasPrimaryCmd = action === 'upgrade_all' || (Array.isArray(packages) && packages.length > 0);
    const upgradeOutdated = opts.upgradeOutdated !== false && action !== 'upgrade_all';
    const upgradeAllArgs = ['upgrade', 'all', '-y', '--no-progress'];
    if (opts.ignoreChecksums) upgradeAllArgs.push('--ignore-checksums');
    const safeUrl =
      typeof opts.bootstrapUrl === 'string' && opts.bootstrapUrl.indexOf('https://community.chocolatey.org/') === 0
        ? opts.bootstrapUrl
        : 'https://community.chocolatey.org/install.ps1';
    const psArgs = cmdInfo.args.map(psQuote).join(', ');
    const psUpgradeArgs = upgradeAllArgs.map(psQuote).join(', ');
    const lines = [
      "$ErrorActionPreference = 'Continue'",
      "$ProgressPreference = 'SilentlyContinue'",
      'function Find-ChocoExe {',
      "  if ($env:ChocolateyInstall) {",
      "    $candidate = Join-Path $env:ChocolateyInstall 'bin\\choco.exe'",
      '    if (Test-Path -LiteralPath $candidate) { return $candidate }',
      '  }',
      "  $defaultPath = 'C:\\ProgramData\\chocolatey\\bin\\choco.exe'",
      '  if (Test-Path -LiteralPath $defaultPath) { return $defaultPath }',
      '  $cmd = Get-Command choco -ErrorAction SilentlyContinue',
      '  if ($cmd -and $cmd.Source) { return $cmd.Source }',
      '  return $null',
      '}',
      'try {',
      '  $choco = Find-ChocoExe',
      '  if (-not $choco) {',
      opts.autoBootstrapChoco !== false
        ? [
            "    Write-Output '[CHOCO] Chocolatey not detected. Bootstrapping via TLS 1.2...'",
            '    Set-ExecutionPolicy Bypass -Scope Process -Force',
            '    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072',
            '    iex ((New-Object System.Net.WebClient).DownloadString(' + psQuote(safeUrl) + '))',
            '    $choco = Find-ChocoExe',
            "    if (-not $choco) { Write-Output 'CHOCOMESH_ERROR=Chocolatey bootstrap finished but choco.exe was not found.'; Write-Output 'CHOCOMESH_EXIT_CODE=1'; return }",
            "    Write-Output ('[CHOCO] Chocolatey installed at ' + $choco)",
          ].join('\n')
        : "    Write-Output 'CHOCOMESH_ERROR=Chocolatey is not installed and auto-bootstrap is disabled.'; Write-Output 'CHOCOMESH_EXIT_CODE=1'; return",
      '  } else {',
      "    Write-Output ('[CHOCO] Detected Chocolatey at ' + $choco)",
      '  }',
      '  $exitCode = 0',
    ];

    if (hasPrimaryCmd) {
      lines.push(
        '  $chocoArgs = @(' + psArgs + ')',
        "  Write-Output ('[CHOCO] Executing as SYSTEM: ' + $choco + ' ' + ($chocoArgs -join ' '))",
        '  & $choco @chocoArgs 2>&1 | ForEach-Object {',
        '    if ($_ -is [System.Management.Automation.ErrorRecord]) { Write-Output ($_ | Out-String).Trim() }',
        '    else { Write-Output "$_" }',
        '  }',
        '  $exitCode = $LASTEXITCODE',
        '  if ($null -eq $exitCode) { $exitCode = 0 }'
      );
    }

    if (upgradeOutdated) {
      lines.push(
        "  Write-Output '[CHOCO] Checking for outdated packages (choco outdated)...'",
        '  $outdatedLines = @(& $choco outdated -r 2>&1 | ForEach-Object {',
        '    if ($_ -is [System.Management.Automation.ErrorRecord]) { ($_ | Out-String).Trim() } else { "$_" }',
        '  })',
        '  $outdatedPkgs = @()',
        '  foreach ($ol in $outdatedLines) {',
        "    $parts = $ol -split '\\|'",
        "    if ($parts.Length -ge 4 -and $parts[0] -and $parts[3] -ne 'true') {",
        '      $outdatedPkgs += $ol',
        "      Write-Output ('[CHOCO] Outdated: ' + $parts[0] + ' (' + $parts[1] + ' -> ' + $parts[2] + ')')",
        '    }',
        '  }',
        '  if ($outdatedPkgs.Length -gt 0) {',
        '    $upArgs = @(' + psUpgradeArgs + ')',
        "    Write-Output ('[CHOCO] Upgrading ' + $outdatedPkgs.Length + ' outdated package(s): ' + $choco + ' ' + ($upArgs -join ' '))",
        '    & $choco @upArgs 2>&1 | ForEach-Object {',
        '      if ($_ -is [System.Management.Automation.ErrorRecord]) { Write-Output ($_ | Out-String).Trim() }',
        '      else { Write-Output "$_" }',
        '    }',
        '    $upExit = $LASTEXITCODE',
        '    if ($null -eq $upExit) { $upExit = 0 }',
        '    if ($exitCode -eq 0 -and $upExit -ne 0) { $exitCode = $upExit }',
        '  } else {',
        "    Write-Output '[CHOCO] All installed packages are already up to date.'",
        '  }'
      );
    }

    lines.push(
      '  if ($exitCode -eq 1603) {',
      "    $pendingCbs = Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending'",
      "    $pendingWu = Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'",
      "    if ($pendingCbs -or $pendingWu) { Write-Output '[CHOCO] Hint: Windows has a pending reboot. Reboot this device and retry.' }",
      "    Write-Output '[CHOCO] Hint: MSI error 1603 usually means a pending reboot, the app is already installed/running (stop its service first), or a local installer restriction. Check C:\\ProgramData\\chocolatey\\logs\\chocolatey.log for details.'",
      '  }',
      "  Write-Output ('CHOCOMESH_EXIT_CODE=' + $exitCode)",
      '} catch {',
      "  Write-Output ('CHOCOMESH_ERROR=' + $_.Exception.Message)",
      "  Write-Output 'CHOCOMESH_EXIT_CODE=1'",
      '}'
    );
    return lines.join('\n');
  }

  function resolveHostname(nodeId, ws) {
    if (obj.nodeNames.has(nodeId)) return obj.nodeNames.get(nodeId);
    if (ws && ws.name) return ws.name;
    if (obj.meshServer && obj.meshServer.webserver && obj.meshServer.webserver.nodes && obj.meshServer.webserver.nodes[nodeId]) {
      return obj.meshServer.webserver.nodes[nodeId].name || nodeId;
    }
    return nodeId;
  }

  function watchJobTimeouts() {
    const now = Date.now();
    for (const job of obj.jobs.values()) {
      if (job.status !== 'running') continue;
      let changed = false;
      for (const m of Object.values(job.machines)) {
        if (m.status !== 'queued' && m.status !== 'running' && m.status !== 'bootstrapping') continue;
        const elapsed = now - (m.startedAtMs || now);
        if (!m.warnedSlow && elapsed > 90000) {
          m.warnedSlow = true;
          appendJobLog(
            job,
            m.nodeId,
            m.hostname,
            'warn',
            'Still waiting for MeshAgent command output (90s elapsed). Large Chocolatey packages can take a few minutes before finishing.'
          );
          changed = true;
        }
        if (elapsed > 15 * 60 * 1000) {
          m.status = 'failed';
          m.progress = 100;
          m.exitCode = -2;
          m.error = 'Timed out after 15 minutes waiting for MeshAgent reply.';
          appendJobLog(job, m.nodeId, m.hostname, 'error', m.error);
          changed = true;
        }
      }
      if (changed) {
        broadcastEvent('job_update', job);
        checkJobCompletion(job);
      }
    }
  }

  // Dispatch Chocolatey job to one or more connected Windows MeshAgents via native MeshCentral runcommands
  function dispatchJob({ action, nodeIds, packages, options, triggeredBy }) {
    const validPackages = sanitizePackageIds(packages);
    if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
      throw new Error('At least one target nodeId is required.');
    }

    const settings = loadSettings();
    const jobId = 'job-' + crypto.randomBytes(4).toString('hex');
    const mergedOptions = Object.assign(
      {
        autoBootstrapChoco: true,
        bootstrapUrl: settings.bootstrapUrl || 'https://community.chocolatey.org/install.ps1',
        confirmYes: true,
        ignoreChecksums: false,
        noProgress: true,
        upgradeOutdated: true,
      },
      options || {}
    );
    if (action !== 'upgrade_all' && validPackages.length === 0 && !mergedOptions.upgradeOutdated) {
      throw new Error('At least one valid Chocolatey package ID is required (or enable outdated updates).');
    }
    const pkgList = action === 'upgrade_all' ? ['all'] : validPackages;
    const cmdInfo = buildChocoCommandPreview(action, pkgList, mergedOptions);

    const job = {
      id: jobId,
      action,
      commandPreview: cmdInfo.display,
      triggeredBy: triggeredBy || 'admin',
      createdAt: new Date().toISOString(),
      status: 'running',
      packages: pkgList,
      options: mergedOptions,
      machines: {},
      logs: [],
    };

    const psScript = buildWindowsChocoScript(action, pkgList, mergedOptions);
    const safeFileId = String(jobId).replace(/[^a-zA-Z0-9_-]/g, '');
    const b64Script = Buffer.from(psScript, 'utf8').toString('base64');
    const b64ChunkSize = 600;
    const cmdLines = ['@echo off'];
    const b64Ref = '%TEMP%\\cm_' + safeFileId + '.b64';
    for (let i = 0; i < b64Script.length; i += b64ChunkSize) {
      const chunk = b64Script.slice(i, i + b64ChunkSize);
      cmdLines.push((i === 0 ? '>' : '>>') + '"' + b64Ref + '" echo ' + chunk);
    }
    const psLoader =
      "$b=Join-Path $env:TEMP 'cm_" + safeFileId + ".b64';" +
      "$p=Join-Path $env:TEMP 'cm_" + safeFileId + ".ps1';" +
      "$r=(Get-Content -Raw -LiteralPath $b) -replace '\\s','';" +
      "[IO.File]::WriteAllText($p,[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($r)));" +
      'try{& $p}finally{Remove-Item -LiteralPath $p,$b -Force -ErrorAction SilentlyContinue}';
    cmdLines.push('powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "' + psLoader + '"');
    const cmdLine = cmdLines.join('\r\n');

    const nowMs = Date.now();
    for (const nodeId of nodeIds) {
      const ws = obj.meshServer && obj.meshServer.webserver && obj.meshServer.webserver.wsagents
        ? obj.meshServer.webserver.wsagents[nodeId]
        : null;
      const hostname = resolveHostname(nodeId, ws);
      const tag = 'choco:' + jobId + ':' + nodeId;

      job.machines[nodeId] = {
        nodeId,
        hostname,
        status: ws ? 'running' : 'failed',
        progress: ws ? 15 : 0,
        command: cmdInfo.display,
        startedAtMs: nowMs,
        warnedSlow: false,
        exitCode: ws ? null : -1,
        error: ws ? null : 'MeshAgent is offline or unreachable.',
      };

      if (ws && typeof ws.send === 'function') {
        appendJobLog(
          job,
          nodeId,
          hostname,
          'info',
          'Sending to MeshAgent (SYSTEM): ' + cmdInfo.display + ' [waiting for output...]'
        );
        try {
          ws.send(JSON.stringify({
            action: 'runcommands',
            type: 1,
            cmds: cmdLine,
            runAsUser: 0,
            reply: true,
            sessionid: tag,
            responseid: tag,
          }));
        } catch (err) {
          job.machines[nodeId].status = 'failed';
          job.machines[nodeId].progress = 100;
          job.machines[nodeId].exitCode = -1;
          job.machines[nodeId].error = 'Failed to send command over MeshAgent socket: ' + err.message;
          appendJobLog(job, nodeId, hostname, 'error', job.machines[nodeId].error);
        }
      } else {
        appendJobLog(job, nodeId, hostname, 'error', 'MeshAgent is offline or unreachable.');
      }
    }

    obj.jobs.set(jobId, job);
    broadcastEvent('job_update', job);
    checkJobCompletion(job);
    return job;
  }

  function checkJobCompletion(job) {
    const states = Object.values(job.machines);
    const active = states.some((m) => m.status === 'queued' || m.status === 'running' || m.status === 'bootstrapping');
    if (active) return;

    const failed = states.filter((m) => m.status === 'failed');
    job.finishedAt = new Date().toISOString();
    job.status = failed.length === 0 ? 'completed' : failed.length === states.length ? 'failed' : 'completed_with_errors';
    broadcastEvent('job_update', job);

    if (failed.length > 0) {
      sendFailureEmail(job, failed).catch((err) => {
        logDebug('email alert error: ' + err.message);
      });
    }
  }

  function processCommandReplyText(job, machine, rawOutput) {
    // Strip PowerShell CLIXML progress/error XML envelopes so stderr displays cleanly
    const cleaned = String(rawOutput || '')
      .replace(/#<\s*CLIXML[\s\S]*?(?=<Objs|$)/gi, '')
      .replace(/<Objs\b[^>]*>[\s\S]*?<\/Objs>/gi, (block) => {
        const parts = [];
        const re = /<S\s+S="Error">([\s\S]*?)<\/S>/gi;
        let match;
        while ((match = re.exec(block)) !== null) {
          const decoded = match[1]
            .replace(/_x000D_/gi, '')
            .replace(/_x000A_/gi, '\n')
            .replace(/_x0008_/gi, '')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&')
            .trim();
          if (decoded) parts.push(decoded);
        }
        return parts.length > 0 ? '\n' + parts.join('\n') + '\n' : '';
      });
    const lines = cleaned.split(/\r?\n/);
    let exitCode = null;
    let explicitError = null;
    let busyError = false;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (/^[A-Za-z]:\\.*>\s*(?:exit|@echo\s+off)\s*$/i.test(trimmed)) continue;
      if (/^@echo\s+off\s*$/i.test(trimmed)) continue;
      if (/^(?:[A-Za-z]:\\.*>\s*)?>>?"%TEMP%\\cm_[a-zA-Z0-9_-]+\.b64"\s+echo\s+/i.test(trimmed)) continue;
      if (/^(?:[A-Za-z]:\\.*>\s*)?powershell\.exe\s+-NoProfile\s+-NonInteractive\s+-ExecutionPolicy\s+Bypass\s+-Command\s+"\$b=Join-Path\s+\$env:TEMP\s+'cm_[a-zA-Z0-9_-]+\.b64'/i.test(trimmed)) continue;
      if (trimmed.indexOf('CHOCOMESH_EXIT_CODE=') === 0) {
        const parsed = parseInt(trimmed.slice('CHOCOMESH_EXIT_CODE='.length), 10);
        if (Number.isFinite(parsed)) exitCode = parsed;
        continue;
      }
      if (trimmed.indexOf('CHOCOMESH_ERROR=') === 0) {
        explicitError = trimmed.slice('CHOCOMESH_ERROR='.length);
        appendJobLog(job, machine.nodeId, machine.hostname, 'error', explicitError);
        continue;
      }
      if (/already busy/i.test(trimmed)) {
        busyError = true;
        explicitError = trimmed;
      }
      const lower = trimmed.toLowerCase();
      const lvl = lower.indexOf('error') >= 0 || lower.indexOf('fail') >= 0
        ? 'error'
        : lower.indexOf('warn') >= 0 || lower.indexOf('[choco] hint:') === 0
          ? 'warn'
          : 'stdout';
      appendJobLog(job, machine.nodeId, machine.hostname, lvl, trimmed);
    }

    if (busyError) {
      machine.status = 'failed';
      machine.progress = 100;
      machine.exitCode = -1;
      machine.error = explicitError || 'MeshAgent runcommands is busy with another task.';
      broadcastEvent('job_update', job);
      checkJobCompletion(job);
      return;
    }

    if (exitCode !== null) {
      if (exitCode === 0 || exitCode === 3010 || exitCode === 1641) {
        machine.status = 'completed';
        machine.progress = 100;
        machine.exitCode = exitCode;
        machine.error = null;
        appendJobLog(
          job,
          machine.nodeId,
          machine.hostname,
          'success',
          'Command completed with exit code ' + exitCode + (exitCode === 3010 ? ' (reboot required).' : '.')
        );
        if (Array.isArray(job.packages) && job.packages.length > 0 && (job.action === 'install' || job.action === 'upgrade')) {
          recordInstalledPackages(job.packages, job.action);
        }
      } else {
        machine.status = 'failed';
        machine.progress = 100;
        machine.exitCode = exitCode;
        machine.error = explicitError || ('Chocolatey exited with code ' + exitCode);
        appendJobLog(job, machine.nodeId, machine.hostname, 'error', machine.error);
      }
      broadcastEvent('job_update', job);
      checkJobCompletion(job);
    } else if (machine.status === 'running') {
      machine.progress = Math.min(90, (machine.progress || 15) + 25);
      broadcastEvent('job_update', job);
    }
  }

  function handleTaggedAgentCommand(command, agentObj) {
    if (!command || typeof command !== 'object') return;
    const tag = String(command.responseid || command.sessionid || '');
    if (tag.indexOf('choco:') !== 0) return;

    const firstColon = tag.indexOf(':');
    const secondColon = tag.indexOf(':', firstColon + 1);
    if (secondColon === -1) return;

    const jobId = tag.slice(firstColon + 1, secondColon);
    const taggedNodeId = tag.slice(secondColon + 1);
    const job = obj.jobs.get(jobId);
    if (!job) return;

    const nodeId = (agentObj && agentObj.dbNodeKey) || taggedNodeId;
    const machine = job.machines[nodeId] || job.machines[taggedNodeId];
    if (!machine) return;

    const output = command.result !== undefined
      ? command.result
      : command.value !== undefined
        ? command.value
        : command.output !== undefined
          ? command.output
          : command.msg !== undefined
            ? command.msg
            : '';

    if (typeof output === 'string' && output.length > 0) {
      processCommandReplyText(job, machine, output);
    } else if (typeof command.exitCode === 'number') {
      processCommandReplyText(job, machine, 'CHOCOMESH_EXIT_CODE=' + command.exitCode);
    }
  }

  // Intercept native MeshAgent replies for runcommands dispatched by ChocoMesh.
  // Different MeshCentral builds pass (agent, command) or (command, agent).
  obj.hook_processAgentData = function (arg1, arg2) {
    try {
      let agentObj = null;
      let command = null;
      if (arg2 && typeof arg2 === 'object' && (arg2.action || arg2.responseid || arg2.sessionid)) {
        agentObj = arg1;
        command = arg2;
      } else if (arg1 && typeof arg1 === 'object' && (arg1.action || arg1.responseid || arg1.sessionid)) {
        command = arg1;
        agentObj = arg2;
      }
      if (command) handleTaggedAgentCommand(command, agentObj);
    } catch (err) {
      logDebug('hook_processAgentData error: ' + err.message);
    }
  };

  // Receive real-time events emitted by modules_meshcore/choco.js (optional console invocation)
  obj.serveraction = function (command, myparent, grandparent) {
    if (!command) return;
    handleTaggedAgentCommand(command, myparent);
    if (command.plugin !== PLUGIN_SHORT_NAME) return;
    const job = obj.jobs.get(command.jobId);
    if (!job) return;

    const nodeId = myparent && myparent.dbNodeKey ? myparent.dbNodeKey : command.nodeId;
    const machine = job.machines[nodeId];
    if (!machine) return;

    if (command.pluginaction === 'choco_log') {
      appendJobLog(job, nodeId, machine.hostname, command.level || 'stdout', command.message || '');
    }

    if (command.pluginaction === 'choco_progress') {
      machine.status = command.status || machine.status;
      if (typeof command.progress === 'number') machine.progress = command.progress;
      if (command.exitCode !== undefined) machine.exitCode = command.exitCode;
      if (command.error) machine.error = String(command.error);
      broadcastEvent('job_update', job);
      checkJobCompletion(job);
    }
  };

  // Simple cron matcher for minute/hour/day-of-month/month/day-of-week
  function matchesCronField(field, value) {
    if (field === '*') return true;
    if (field.startsWith('*/')) {
      const step = parseInt(field.slice(2), 10);
      return Number.isFinite(step) && step > 0 && value % step === 0;
    }
    return field.split(',').some((part) => parseInt(part.trim(), 10) === value);
  }

  function cronMatchesDate(expr, date) {
    const parts = String(expr || '').trim().split(/\s+/);
    if (parts.length !== 5) return false;
    const [minF, hourF, domF, monF, dowF] = parts;
    return (
      matchesCronField(minF, date.getUTCMinutes()) &&
      matchesCronField(hourF, date.getUTCHours()) &&
      matchesCronField(domF, date.getUTCDate()) &&
      matchesCronField(monF, date.getUTCMonth() + 1) &&
      matchesCronField(dowF, date.getUTCDay())
    );
  }

  function runSchedulerTick() {
    const now = new Date();
    const stamp = now.toISOString().slice(0, 16);
    if (stamp === obj.lastMinuteStamp) return;
    obj.lastMinuteStamp = stamp;

    const schedules = loadSchedules();
    const wsagents = (obj.meshServer.webserver && obj.meshServer.webserver.wsagents) || {};
    const onlineNodeIds = Object.keys(wsagents);
    if (onlineNodeIds.length === 0) return;

    for (const sched of schedules) {
      if (!sched.enabled) continue;
      if (!cronMatchesDate(sched.cronExpression, now)) continue;
      try {
        dispatchJob({
          action: sched.targetMode === 'all_outdated' ? 'upgrade_all' : 'upgrade',
          nodeIds: onlineNodeIds,
          packages: sched.targetMode === 'all_outdated' ? [] : sched.packages,
          options: {
            autoBootstrapChoco: Boolean(sched.autoBootstrap),
            excludedPackages: sched.excludedPackages || [],
            rebootPolicy: sched.rebootPolicy || 'none',
          },
          triggeredBy: 'schedule:' + sched.name,
        });
      } catch (err) {
        logDebug('schedule error: ' + err.message);
      }
    }
  }

  obj.server_startup = function () {
    ensureDataDir();
    if (obj.parent && typeof obj.parent.registerPermissions === 'function') {
      try {
        obj.parent.registerPermissions(PLUGIN_SHORT_NAME, {
          deploy: {
            title: 'Deploy Chocolatey packages',
            desc: 'Allow installing, upgrading, and uninstalling software on Windows endpoints.',
            default: 'blocked',
          },
          schedules: {
            title: 'Manage update schedules',
            desc: 'Allow creating and modifying automated update schedules.',
            default: 'blocked',
          },
        });
      } catch (err) {
        logDebug('registerPermissions skipped: ' + err.message);
      }
    }
    if (obj.schedulerTimer) clearInterval(obj.schedulerTimer);
    obj.schedulerTimer = setInterval(() => {
      runSchedulerTick();
      watchJobTimeouts();
    }, 30000);
    logDebug('v1.3.11 initialized');
  };

  function saveSmtpSettings(smtpInput) {
    try {
      const full = JSON.parse(fs.readFileSync(obj.configPath, 'utf8'));
      full.settings = full.settings || {};
      full.settings.smtp = Object.assign({}, full.settings.smtp || {}, {
        enabled: Boolean(smtpInput.enabled),
        useMeshCentralMail: Boolean(smtpInput.useMeshCentralMail),
        host: String(smtpInput.host || '').slice(0, 128),
        port: Math.max(1, Math.min(65535, Number(smtpInput.port) || 587)),
        secure: smtpInput.secureMode === 'tls',
        requireTLS: smtpInput.secureMode === 'starttls',
        username: String(smtpInput.username || '').slice(0, 128),
        passwordEnvVar: String(smtpInput.passwordEnvVar || 'CHOCOMESH_SMTP_PASS').replace(/[^A-Z0-9_]/gi, '').toUpperCase() || 'CHOCOMESH_SMTP_PASS',
        fromAddress: String(smtpInput.fromAddress || '').slice(0, 128),
        recipients: Array.isArray(smtpInput.recipients) ? smtpInput.recipients.map((s) => String(s).trim()).filter((s) => s.includes('@')).slice(0, 20) : [],
        triggerMode: smtpInput.triggerMode === 'digest' ? 'digest' : 'immediate',
        minFailedMachines: Math.max(1, Math.min(50, Number(smtpInput.minFailedMachines) || 1)),
        includeLogTailLines: Math.max(5, Math.min(200, Number(smtpInput.includeLogTailLines) || 25)),
        subjectPrefix: String(smtpInput.subjectPrefix || '[MeshCentral Choco]').slice(0, 64),
      });
      fs.writeFileSync(obj.configPath, JSON.stringify(full, null, 2), 'utf8');
      return true;
    } catch (err) {
      logDebug('saveSmtpSettings failed: ' + err.message);
      return false;
    }
  }

  function decodeXmlEntities(str) {
    return String(str || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  }

  function parseChocoAtom(xml) {
    const entries = String(xml || '').match(/<entry>[\s\S]*?<\/entry>/gi) || [];
    const results = [];
    const seen = new Set();
    for (const entry of entries) {
      const dIdMatch = entry.match(/<d:Id[^>]*>([\s\S]*?)<\/d:Id>/i);
      const tIdMatch = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const uIdMatch = entry.match(/<id[^>]*>[\s\S]*?Id='([^']+)'[\s\S]*?<\/id>/i);
      const id = decodeXmlEntities((dIdMatch ? dIdMatch[1] : tIdMatch ? tIdMatch[1] : uIdMatch ? uIdMatch[1] : '').trim());
      if (!id || !PACKAGE_ID_REGEX.test(id)) continue;
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const verMatch = entry.match(/<d:Version[^>]*>([\s\S]*?)<\/d:Version>/i);
      const titleMatch = entry.match(/<d:Title[^>]*>([\s\S]*?)<\/d:Title>/i);
      const sumMatch = entry.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i)
        || entry.match(/<d:Summary[^>]*>([\s\S]*?)<\/d:Summary>/i)
        || entry.match(/<d:Description[^>]*>([\s\S]*?)<\/d:Description>/i);
      const authMatch = entry.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/i)
        || entry.match(/<d:Authors[^>]*>([\s\S]*?)<\/d:Authors>/i);
      const dlMatch = entry.match(/<d:DownloadCount[^>]*>([\s\S]*?)<\/d:DownloadCount>/i);
      const rawSum = sumMatch ? decodeXmlEntities(sumMatch[1].replace(/[#*_`\[\]()]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 140) : '';
      results.push({
        id,
        title: titleMatch ? decodeXmlEntities(titleMatch[1].trim()) : id,
        version: verMatch ? decodeXmlEntities(verMatch[1].trim()) : 'latest',
        summary: rawSum || 'Chocolatey community package.',
        authors: authMatch ? decodeXmlEntities(authMatch[1].trim()) : 'Community Maintainer',
        downloads: dlMatch ? (parseInt(dlMatch[1], 10) || 0) : 0,
      });
    }
    return results;
  }

  function rankChocoResults(packages, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return packages.sort((a, b) => b.downloads - a.downloads);
    function score(pkg) {
      const id = pkg.id.toLowerCase();
      const title = pkg.title.toLowerCase();
      if (id === q) return 4;
      if (id.indexOf(q) === 0) return 3;
      if (id.indexOf(q) >= 0 || title.indexOf(q) >= 0) return 2;
      return 1;
    }
    return packages.slice().sort((a, b) => (score(b) - score(a)) || (b.downloads - a.downloads));
  }

  const FALLBACK_CATALOG = [
    { id: 'googlechrome', title: 'Google Chrome', version: '131.0.6778', summary: 'Enterprise web browser with automatic updates.', authors: 'Google LLC', downloads: 184200000 },
    { id: 'firefox', title: 'Mozilla Firefox', version: '133.0.3', summary: 'Open-source web browser with GPO support.', authors: 'Mozilla', downloads: 94100000 },
    { id: '7zip', title: '7-Zip', version: '24.9.0', summary: 'Lightweight file archiver for 7z, ZIP, TAR, ISO.', authors: 'Igor Pavlov', downloads: 162400000 },
    { id: 'vscode', title: 'Visual Studio Code', version: '1.96.2', summary: 'Extensible code editor with Git and debugging.', authors: 'Microsoft', downloads: 118500000 },
    { id: 'git', title: 'Git for Windows', version: '2.47.1', summary: 'Distributed version control and Git Bash.', authors: 'Git Community', downloads: 141900000 },
    { id: 'notepadplusplus', title: 'Notepad++', version: '8.7.5', summary: 'Fast source code and plain-text editor.', authors: 'Don Ho', downloads: 129300000 },
    { id: 'vlc', title: 'VLC Media Player', version: '3.0.21', summary: 'Multimedia player for audio and video formats.', authors: 'VideoLAN', downloads: 108700000 },
    { id: 'adobereader', title: 'Adobe Acrobat Reader DC', version: '24.005', summary: 'PDF viewer with annotation and signatures.', authors: 'Adobe', downloads: 135600000 },
    { id: 'python3', title: 'Python 3', version: '3.13.1', summary: 'Python programming runtime and pip manager.', authors: 'Python Foundation', downloads: 112400000 },
    { id: 'nodejs-lts', title: 'Node.js LTS', version: '22.12.0', summary: 'Long-term support JavaScript runtime and npm.', authors: 'OpenJS Foundation', downloads: 86500000 },
    { id: 'putty', title: 'PuTTY', version: '0.82.0', summary: 'SSH, Telnet, and serial console client.', authors: 'Simon Tatham', downloads: 61500000 },
    { id: 'sysinternals', title: 'Sysinternals Suite', version: '2024.12', summary: 'Microsoft troubleshooting utilities suite.', authors: 'Microsoft', downloads: 29400000 },
  ];

  function searchChocolateyJson(query, res) {
    const clean = String(query || '').trim().slice(0, 80);
    const safeTerm = clean.replace(/'/g, "''");
    const url = clean.length >= 1
      ? 'https://community.chocolatey.org/api/v2/Search()?searchTerm=' + encodeURIComponent("'" + safeTerm + "'") + "&includePrerelease=false&targetFramework=''&$filter=IsLatestVersion&$orderby=" + encodeURIComponent('DownloadCount desc') + '&$top=40'
      : 'https://community.chocolatey.org/api/v2/Packages()?$filter=IsLatestVersion&$orderby=' + encodeURIComponent('DownloadCount desc') + '&$top=24';

    function sendFallback(reason) {
      const q = clean.toLowerCase();
      res.json({
        source: 'catalog',
        error: reason || 'Unable to reach community.chocolatey.org',
        packages: !q
          ? FALLBACK_CATALOG
          : FALLBACK_CATALOG.filter((p) => p.id.indexOf(q) >= 0 || p.title.toLowerCase().indexOf(q) >= 0),
      });
    }

    const req = https.get(url, { timeout: 8000, headers: { 'User-Agent': 'ChocoMesh/1.3.11' } }, (apiRes) => {
      if (apiRes.statusCode !== 200) {
        apiRes.resume();
        return sendFallback('Chocolatey feed returned HTTP ' + apiRes.statusCode);
      }
      let body = '';
      apiRes.on('data', (chunk) => { body += chunk; });
      apiRes.on('end', () => {
        const parsed = rankChocoResults(parseChocoAtom(body), clean).slice(0, 24);
        return res.json({ source: 'live', query: clean, packages: parsed });
      });
    });
    req.on('error', () => sendFallback('Unable to reach community.chocolatey.org'));
    req.on('timeout', () => {
      req.destroy();
      sendFallback('Chocolatey search timed out');
    });
  }

  function listMeshNodes(callback) {
    const wsagents = (obj.meshServer && obj.meshServer.webserver && obj.meshServer.webserver.wsagents) || {};
    const onlineIds = new Set(Object.keys(wsagents));
    const result = [];

    if (obj.meshServer && obj.meshServer.db && typeof obj.meshServer.db.GetAllType === 'function') {
      obj.meshServer.db.GetAllType('node', (err, docs) => {
        if (!err && Array.isArray(docs)) {
          for (const doc of docs) {
            if (!doc || !doc._id) continue;
            const friendlyName = doc.name || doc.host || doc._id;
            obj.nodeNames.set(doc._id, friendlyName);
            result.push({
              id: doc._id,
              name: friendlyName,
              group: doc.meshid ? (obj.meshServer.webserver && obj.meshServer.webserver.meshes && obj.meshServer.webserver.meshes[doc.meshid] ? obj.meshServer.webserver.meshes[doc.meshid].name : 'Default') : 'Default',
              os: doc.osdesc || 'Windows / Unknown',
              online: onlineIds.has(doc._id),
            });
          }
          result.sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
          return callback(result);
        }
        for (const id of onlineIds) {
          const ws = wsagents[id];
          const friendlyName = (ws && ws.name) || id;
          obj.nodeNames.set(id, friendlyName);
          result.push({ id, name: friendlyName, group: 'Connected', os: 'Online Agent', online: true });
        }
        return callback(result);
      });
      return;
    }

    for (const id of onlineIds) {
      const ws = wsagents[id];
      const friendlyName = (ws && ws.name) || id;
      obj.nodeNames.set(id, friendlyName);
      result.push({ id, name: friendlyName, group: 'Connected', os: 'Online Agent', online: true });
    }
    callback(result);
  }

  obj.handleAdminReq = function (req, res, user) {
    var activeUser = resolveUser(req, user);
    if (!hasAdminAccess(activeUser)) return res.status(403).send('Forbidden');
    const view = req.query.view || 'main';
    if (view === 'stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('event: connected\ndata: {}\n\n');
      obj.sseClients.add(res);
      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch (err) {
          clearInterval(keepAlive);
          obj.sseClients.delete(res);
        }
      }, 15000);
      req.on('close', () => {
        clearInterval(keepAlive);
        obj.sseClients.delete(res);
      });
      return;
    }
    if (view === 'search') {
      return searchChocolateyJson(req.query.q || '', res);
    }
    if (view === 'nodes') {
      return listMeshNodes((nodes) => res.json({ nodes }));
    }
    if (view === 'jobs') {
      return res.json({ jobs: Array.from(obj.jobs.values()).reverse() });
    }
    if (view === 'popular') {
      return res.json({ popular: loadPopularPackages() });
    }
    if (view === 'schedules') {
      return res.json({ schedules: loadSchedules() });
    }
    if (view === 'smtp') {
      const s = loadSettings().smtp || {};
      return res.json({ smtp: s });
    }
    const rawNodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId.slice(0, 128) : '';
    const isEmbed = req.query.embed === '1';
    return res.render(obj.VIEWS + 'choco', {
      layout: false,
      title: "Chocolatey Software Deploy",
      shortName: PLUGIN_SHORT_NAME,
      shortNameJson: JSON.stringify(PLUGIN_SHORT_NAME).replace(/</g, '\\u003c'),
      version: "1.3.11",
      preselectedNodeId: rawNodeId,
      preselectedNodeIdJson: JSON.stringify(rawNodeId).replace(/</g, '\\u003c'),
      isEmbed: isEmbed,
    });
  };

  // MeshCentral's /pluginadmin.ashx route may pass req.body as form-urlencoded, raw string/Buffer,
  // an empty object, or a JSON string mistakenly parsed as a single form key. Parse all formats safely.
  function parsePostBody(req, callback) {
    const raw = req && req.body;
    if (raw && typeof raw === 'object' && !Buffer.isBuffer(raw)) {
      if (typeof raw.payload === 'string') {
        try {
          return callback(JSON.parse(raw.payload));
        } catch (err) {
          return callback({});
        }
      }
      if (raw.action) return callback(raw);
      const keys = Object.keys(raw);
      if (keys.length === 1 && keys[0].charAt(0) === '{') {
        try {
          return callback(JSON.parse(keys[0]));
        } catch (err) {
          return callback({});
        }
      }
      if (keys.length > 0) return callback(raw);
    }

    if (typeof raw === 'string' && raw.trim()) {
      try {
        return callback(JSON.parse(raw));
      } catch (err) {
        const sp = new URLSearchParams(raw);
        const pl = sp.get('payload');
        if (pl) {
          try { return callback(JSON.parse(pl)); } catch (e2) { return callback({}); }
        }
        return callback({});
      }
    }

    if (Buffer.isBuffer(raw) && raw.length > 0) {
      try {
        return callback(JSON.parse(raw.toString('utf8')));
      } catch (err) {
        return callback({});
      }
    }

    if (req && typeof req.on === 'function' && !req.readableEnded) {
      let data = '';
      req.on('data', (chunk) => {
        if (data.length < 512 * 1024) data += chunk.toString('utf8');
      });
      req.on('end', () => {
        const text = data.trim();
        if (!text) return callback({});
        if (text.charAt(0) === '{') {
          try { return callback(JSON.parse(text)); } catch (err) { return callback({}); }
        }
        const sp = new URLSearchParams(text);
        const pl = sp.get('payload');
        if (pl) {
          try { return callback(JSON.parse(pl)); } catch (err) { return callback({}); }
        }
        const objOut = {};
        sp.forEach((v, k) => { objOut[k] = v; });
        return callback(objOut);
      });
      req.on('error', () => callback({}));
      return;
    }

    return callback({});
  }

  obj.handleAdminPostReq = function (req, res, user) {
    var activeUser = resolveUser(req, user);
    if (!hasAdminAccess(activeUser)) return res.status(403).json({ error: 'Forbidden' });

    parsePostBody(req, function (parsedBody) {
      const body = parsedBody && typeof parsedBody === 'object' ? parsedBody : {};
      const action = body.action || (req.query && req.query.action) || '';

      if (action === 'deploy') {
        try {
          const job = dispatchJob({
            action: body.command || 'install',
            nodeIds: body.nodeIds,
            packages: body.packages,
            options: body.options,
            triggeredBy: activeUser.name || activeUser._id,
          });
          return res.json({ ok: true, job });
        } catch (err) {
          return res.status(400).json({ error: err.message });
        }
      }

      if (action === 'save_schedules' && Array.isArray(body.schedules)) {
        saveSchedules(body.schedules);
        return res.json({ ok: true });
      }

      if (action === 'save_smtp' && body.smtp) {
        return res.json({ ok: saveSmtpSettings(body.smtp) });
      }

      if (action === 'test_email') {
        const settings = loadSettings();
        const smtp = settings.smtp || {};
        const recipients = Array.isArray(smtp.recipients) ? smtp.recipients : [];
        if (recipients.length === 0) return res.status(400).json({ error: 'Add at least one recipient address first.' });
        const fakeJob = {
          id: 'test-' + crypto.randomBytes(2).toString('hex'),
          action: 'test_email',
          packages: ['chocomesh-test'],
          logs: [{ ts: new Date().toISOString(), hostname: 'TEST-NODE', msg: 'Test notification from ChocoMesh.' }],
        };
        return sendFailureEmail(fakeJob, [{ hostname: 'TEST-NODE', exitCode: 0, error: 'Test email verification.' }], true)
          .then(() => res.json({ ok: true, message: 'Test email dispatched to ' + recipients.join(', ') }))
          .catch((err) => res.status(500).json({ error: err.message }));
      }

      return res.status(400).json({ error: 'Unknown plugin action' + (action ? ': ' + action : '') });
    });
  };

  // Browser-side Web UI hooks serialized by MeshCentral via obj.exports.
  // Each function must remain self-contained (no server closures or require()).
  obj.chocoHideTab = function (restorePrevious) {
    var panel = document.getElementById('chocoMainTabPanel');
    if (panel) panel.style.display = 'none';
    var navItem = document.getElementById('chocoTopNavItem');
    if (navItem) {
      var origBg = navItem.getAttribute('data-choco-orig-bg') || 'transparent';
      var origColor = navItem.getAttribute('data-choco-orig-color') || '#ffffff';
      var origRadius = navItem.getAttribute('data-choco-orig-radius') || '0';
      var origMarginLeft = navItem.getAttribute('data-choco-orig-ml') || '0';
      var origMarginRight = navItem.getAttribute('data-choco-orig-mr') || '0';
      var origWidth = navItem.getAttribute('data-choco-orig-width') || '100%';
      navItem.style.background = origBg;
      navItem.style.color = origColor;
      navItem.style.borderRadius = origRadius;
      navItem.style.boxShadow = 'none';
      navItem.style.marginLeft = origMarginLeft;
      navItem.style.marginRight = origMarginRight;
      navItem.style.width = origWidth;
      navItem.setAttribute('aria-current', 'false');
    }
    // Restore the previously selected native tab's original classes/styles so Back
    // returns to it and capture-phase clicks on another tab let MeshCentral transition cleanly.
    var prev = document.querySelectorAll('[data-choco-was-selected="1"]');
    for (var i = 0; i < prev.length; i++) {
      var el = prev[i];
      if (el.hasAttribute('data-choco-orig-bg-imp')) {
        el.style.removeProperty('background-color');
        el.style.removeProperty('color');
        el.style.removeProperty('box-shadow');
        el.removeAttribute('data-choco-orig-bg-imp');
      }
      if (el.hasAttribute('data-choco-orig-style')) {
        var origStyle = el.getAttribute('data-choco-orig-style');
        if (origStyle) el.setAttribute('style', origStyle);
        else el.removeAttribute('style');
        el.removeAttribute('data-choco-orig-style');
      }
      if (el.hasAttribute('data-choco-orig-class')) {
        el.className = el.getAttribute('data-choco-orig-class');
        el.removeAttribute('data-choco-orig-class');
      }
      if (restorePrevious !== false && el.classList && el.getAttribute('data-choco-had-mselect') === '1') {
        el.classList.add('mselect');
      }
      el.removeAttribute('data-choco-had-mselect');
      el.removeAttribute('data-choco-was-selected');
    }
    var prevIcons = document.querySelectorAll('[data-choco-icon-saved="1"]');
    for (var j = 0; j < prevIcons.length; j++) {
      var ic = prevIcons[j];
      if (ic.hasAttribute('data-choco-orig-icon-style')) {
        var icStyle = ic.getAttribute('data-choco-orig-icon-style');
        if (icStyle) ic.setAttribute('style', icStyle);
        else ic.removeAttribute('style');
        ic.removeAttribute('data-choco-orig-icon-style');
      }
      ic.removeAttribute('data-choco-icon-saved');
    }
  };

  obj.chocoOpenTab = function (nodeId) {
    var navItem = document.getElementById('chocoTopNavItem');
    var mode = (navItem && navItem.getAttribute('data-choco-mode')) || 'left';

    var panel = document.getElementById('chocoMainTabPanel');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'chocoMainTabPanel';
      panel.style.position = 'fixed';
      panel.style.top = '52px';
      panel.style.right = '0';
      panel.style.bottom = '0';
      panel.style.left = '0';
      panel.style.zIndex = '40';
      panel.style.background = '#0d1117';
      panel.style.display = 'flex';
      panel.style.flexDirection = 'column';
      panel.style.boxShadow = '0 -1px 0 rgba(0,0,0,0.45)';

      var header = document.createElement('div');
      header.style.display = 'flex';
      header.style.alignItems = 'center';
      header.style.justifyContent = 'space-between';
      header.style.height = '44px';
      header.style.padding = '0 24px';
      header.style.background = '#111622';
      header.style.borderBottom = '1px solid #262f3f';
      header.style.color = '#e6edf3';
      header.style.fontFamily = 'system-ui, -apple-system, sans-serif';
      header.style.fontSize = '13px';
      header.style.flexShrink = '0';

      var title = document.createElement('span');
      title.textContent = 'ChocoMesh — Chocolatey Software Deploy';
      title.style.fontWeight = '600';

      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = 'Back to MeshCentral';
      closeBtn.style.background = '#1c2330';
      closeBtn.style.color = '#e6edf3';
      closeBtn.style.border = '1px solid #334155';
      closeBtn.style.borderRadius = '6px';
      closeBtn.style.padding = '5px 12px';
      closeBtn.style.fontSize = '12px';
      closeBtn.style.fontWeight = '600';
      closeBtn.style.cursor = 'pointer';
      closeBtn.style.whiteSpace = 'nowrap';
      closeBtn.onclick = function () {
        pluginHandler['choco'].chocoHideTab(true);
      };

      header.appendChild(title);
      header.appendChild(closeBtn);

      var frame = document.createElement('iframe');
      frame.id = 'chocoMainTabFrame';
      frame.style.border = '0';
      frame.style.width = '100%';
      frame.style.flex = '1';

      panel.appendChild(header);
      panel.appendChild(frame);
      document.body.appendChild(panel);
    }

    function positionPanel() {
      var p = document.getElementById('chocoMainTabPanel');
      if (!p) return;
      var topOffset = 52;
      var leftOffset = 0;

      if (mode === 'top') {
        var topAnchor = document.getElementById('chocoTopNavItem');
        if (topAnchor && topAnchor.getBoundingClientRect) {
          var tRect = topAnchor.getBoundingClientRect();
          if (tRect.bottom >= 36 && tRect.bottom <= 180) {
            topOffset = Math.round(tRect.bottom);
          } else {
            topOffset = 64;
          }
        }
        leftOffset = 0;
      } else {
        var railEl =
          document.getElementById('MainLeft') ||
          document.getElementById('LeftMenu') ||
          (navItem && navItem.parentElement);
        if (railEl && railEl.getBoundingClientRect) {
          var railRect = railEl.getBoundingClientRect();
          if (railRect.width > 0 && railRect.width < 260) {
            leftOffset = Math.round(railRect.right);
          }
        }
        // Leave clearance at the top so MeshCentral's masthead & top-right user profile menu stay visible and clickable
        var headerSelectors = ['#MainTop', '#Masthead', '#masthead', '#header', '#topbar', '#UserDropDown', '#userDropdown', '#LogoutControl'];
        var detectedTop = 0;
        for (var h = 0; h < headerSelectors.length; h++) {
          var el = document.querySelector(headerSelectors[h]);
          if (el && el.getBoundingClientRect) {
            var hr = el.getBoundingClientRect();
            if (hr.height > 0 && hr.top < 80 && hr.bottom >= 32 && hr.bottom <= 140) {
              if (hr.bottom > detectedTop) detectedTop = Math.round(hr.bottom);
            }
          }
        }
        topOffset = detectedTop >= 44 ? detectedTop : 54;
      }

      p.style.left = leftOffset + 'px';
      p.style.top = topOffset + 'px';
    }

    positionPanel();
    if (!window.__chocoResizeBound) {
      window.__chocoResizeBound = true;
      window.addEventListener('resize', function () {
        var openPanel = document.getElementById('chocoMainTabPanel');
        if (openPanel && openPanel.style.display !== 'none') {
          pluginHandler['choco'].chocoOpenTab(nodeId);
        }
      });
    }

    var targetFrame = document.getElementById('chocoMainTabFrame');
    var query = '/pluginadmin.ashx?pin=choco&embed=1';
    if (nodeId) {
      query += '&nodeId=' + encodeURIComponent(nodeId);
    }
    if (targetFrame && targetFrame.getAttribute('data-src') !== query) {
      targetFrame.src = query;
      targetFrame.setAttribute('data-src', query);
    }

    // Match MeshCentral's native selected tab look (exact bg, icon color, rounded left corners)
    // and unselect whichever native tab was previously active.
    if (navItem && navItem.getAttribute('aria-current') !== 'page') {
      var activeBg = '#ffffff';
      var activeColor = '#0c3b73';
      var activeRadius = mode === 'left' ? '6px 0 0 6px' : '4px 4px 0 0';
      var activeShadow = 'none';
      var activeML = '';
      var activeMR = '';
      var activeWidth = '';

      function parseRgba(str) {
        if (!str || str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
        var m = String(str).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/i);
        if (!m) return { r: 0, g: 0, b: 0, a: 0 };
        return {
          r: parseInt(m[1], 10),
          g: parseInt(m[2], 10),
          b: parseInt(m[3], 10),
          a: m[4] === undefined ? 1 : parseFloat(m[4]),
        };
      }

      function luminance(c) {
        return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      }

      var scope = (navItem.closest && navItem.closest('#MainLeft, #LeftMenu, #MainMenu, #TopMenu, #masthead, nav, table')) || navItem.parentElement;
      if (scope) {
        var hostParent = navItem.parentElement || scope;
        var hostBg = window.getComputedStyle ? parseRgba(window.getComputedStyle(hostParent).backgroundColor) : { r: 0, g: 51, b: 102, a: 1 };
        var scopeBg = window.getComputedStyle ? parseRgba(window.getComputedStyle(scope).backgroundColor) : hostBg;
        var railBg = hostBg.a > 0.2 ? hostBg : scopeBg;

        // Collect all clickable nav candidates inside the same menu container
        var candidateList = [];
        var seen = [];
        function addCandidate(el) {
          if (!el || el.nodeType !== 1 || el === navItem || el.id === 'chocoTopNavItem') return;
          if (seen.indexOf(el) >= 0) return;
          seen.push(el);
          candidateList.push(el);
        }
        var siblings = hostParent.children || [];
        for (var s = 0; s < siblings.length; s++) addCandidate(siblings[s]);
        var known = scope.querySelectorAll('.mselect, .lmselect, .selected, .active, .leftbarSelected, #LeftMenuMyDevices, #LeftMenuMyEvents, #LeftMenuMyUsers, #LeftMenuMyFiles, #LeftMenuMyServer, #MainMenuMyDevices, #MainMenuMyEvents, #MainMenuMyUsers, #MainMenuMyFiles, #MainMenuMyServer');
        for (var k = 0; k < known.length; k++) addCandidate(known[k]);

        var selectedEls = [];
        var unselectedRef = null;
        var classSelRe = /\b(mselect|lmselect|leftMenuSelect|leftbarSelected|mainMenuSelect|selected|active)\b/i;

        for (var c = 0; c < candidateList.length; c++) {
          var cand = candidateList[c];
          var cs = window.getComputedStyle ? window.getComputedStyle(cand) : null;
          var bg = cs ? parseRgba(cs.backgroundColor) : { r: 0, g: 0, b: 0, a: 0 };
          var diffFromRail = bg.a > 0.2 && (
            railBg.a <= 0.2 ||
            Math.abs(bg.r - railBg.r) + Math.abs(bg.g - railBg.g) + Math.abs(bg.b - railBg.b) > 60
          );
          var isSel = classSelRe.test(cand.className || '') || (diffFromRail && (mode !== 'left' || luminance(bg) > 150));
          if (isSel) {
            selectedEls.push(cand);
          } else if (!unselectedRef && cand.parentElement === hostParent) {
            unselectedRef = cand;
          }
        }

        if (selectedEls.length > 0) {
          var primary = selectedEls[0];
          var pcs = window.getComputedStyle ? window.getComputedStyle(primary) : null;
          if (pcs) {
            var pbg = parseRgba(pcs.backgroundColor);
            if (pbg.a > 0.2) activeBg = pcs.backgroundColor;
            var iconChild = primary.querySelector('svg, i, span');
            var ics = iconChild && window.getComputedStyle ? window.getComputedStyle(iconChild) : pcs;
            var pColor = parseRgba(ics.color);
            if (pColor.a > 0.2 && luminance(pColor) < 200) activeColor = ics.color;
            var tl = pcs.borderTopLeftRadius || '0px';
            var tr = pcs.borderTopRightRadius || '0px';
            var br = pcs.borderBottomRightRadius || '0px';
            var bl = pcs.borderBottomLeftRadius || '0px';
            if (tl !== '0px' || tr !== '0px' || br !== '0px' || bl !== '0px') {
              activeRadius = tl + ' ' + tr + ' ' + br + ' ' + bl;
            }
            if (pcs.boxShadow && pcs.boxShadow !== 'none') activeShadow = pcs.boxShadow;
            if (mode === 'left') {
              activeML = pcs.marginLeft || '';
              activeMR = pcs.marginRight || '';
              if (primary.style && primary.style.width) activeWidth = primary.style.width;
            }
          }

          var unselCs = unselectedRef && window.getComputedStyle ? window.getComputedStyle(unselectedRef) : null;
          var unselColor = (unselCs && unselCs.color) ? unselCs.color : '#ffffff';

          for (var i = 0; i < selectedEls.length; i++) {
            var el = selectedEls[i];
            if (el.getAttribute('data-choco-was-selected') === '1') continue;
            el.setAttribute('data-choco-was-selected', '1');
            el.setAttribute('data-choco-orig-class', el.className || '');
            el.setAttribute('data-choco-orig-style', el.getAttribute('style') || '');
            if (el.classList && el.classList.contains('mselect')) {
              el.setAttribute('data-choco-had-mselect', '1');
            }

            // ONLY remove explicit selection modifier classes — never replace the whole
            // className with a sibling's classes (which would swap icon/plugin classes).
            if (el.classList) {
              var classes = String(el.className || '').split(/\s+/);
              for (var ci = 0; ci < classes.length; ci++) {
                if (classSelRe.test(classes[ci])) el.classList.remove(classes[ci]);
              }
            }

            // If still painted opaque/white after stripping selection classes, override only
            // background-color/color/box-shadow (never shorthand background, preserving CSS sprite icons).
            var afterCs = window.getComputedStyle ? window.getComputedStyle(el) : null;
            var afterBg = afterCs ? parseRgba(afterCs.backgroundColor) : { r: 0, g: 0, b: 0, a: 0 };
            if (afterBg.a > 0.2 && luminance(afterBg) > 150) {
              el.setAttribute('data-choco-orig-bg-imp', '1');
              el.style.setProperty('background-color', 'transparent', 'important');
              el.style.setProperty('color', unselColor, 'important');
              el.style.setProperty('box-shadow', 'none', 'important');
            }

            // Adjust only inline SVG color when needed — never touch icon classes or <img> sources.
            var elSvg = el.querySelector('svg');
            if (elSvg && elSvg.getAttribute('data-choco-icon-saved') !== '1') {
              elSvg.setAttribute('data-choco-icon-saved', '1');
              elSvg.setAttribute('data-choco-orig-icon-style', elSvg.getAttribute('style') || '');
              elSvg.style.color = unselColor;
            }
          }
        }
      }

      navItem.style.background = activeBg;
      navItem.style.color = activeColor;
      navItem.style.borderRadius = activeRadius;
      navItem.style.boxShadow = activeShadow;
      if (mode === 'left') {
        if (activeML) navItem.style.marginLeft = activeML;
        if (activeMR) navItem.style.marginRight = activeMR;
        if (activeWidth) navItem.style.width = activeWidth;
      }
      navItem.setAttribute('aria-current', 'page');
    }

    panel.style.display = 'flex';
  };

  obj.onWebUIStartupEnd = function () {
    function isOnScreenVisible(el) {
      if (!el || !el.getBoundingClientRect) return false;
      var rect = el.getBoundingClientRect();
      if (!(rect.width > 4 && rect.height > 4)) return false;
      var vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1920;
      var vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 1080;
      if (rect.right <= 4 || rect.left >= vw - 4 || rect.bottom <= 4 || rect.top >= vh - 4) return false;
      var cur = el;
      while (cur && cur.nodeType === 1) {
        var style = window.getComputedStyle ? window.getComputedStyle(cur) : null;
        if (style) {
          if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
          if (style.opacity !== '' && parseFloat(style.opacity) <= 0.05) return false;
          if (cur !== el && cur.getBoundingClientRect) {
            var ov = style.overflow || '';
            var ovX = style.overflowX || '';
            var ovY = style.overflowY || '';
            var clipsX = ov === 'hidden' || ov === 'clip' || ovX === 'hidden' || ovX === 'clip';
            var clipsY = ov === 'hidden' || ov === 'clip' || ovY === 'hidden' || ovY === 'clip';
            if (clipsX || clipsY) {
              var pr = cur.getBoundingClientRect();
              if (clipsX && (rect.right <= pr.left + 2 || rect.left >= pr.right - 2)) return false;
              if (clipsY && (rect.bottom <= pr.top + 2 || rect.top >= pr.bottom - 2)) return false;
            }
          }
        }
        cur = cur.parentElement;
      }
      return true;
    }

    function removeExistingNav() {
      var oldNav = document.getElementById('chocoTopNavItem');
      if (!oldNav) return;
      var p = oldNav.parentElement;
      if (p && p.getAttribute && p.getAttribute('data-choco-wrap') === '1' && p.parentElement) {
        p.parentElement.removeChild(p);
      } else if (p) {
        p.removeChild(oldNav);
      }
    }

    function firstVisibleMatching(selectors, predicate) {
      for (var i = 0; i < selectors.length; i++) {
        var nodes;
        try {
          nodes = document.querySelectorAll(selectors[i]);
        } catch (err) {
          continue;
        }
        for (var j = 0; j < nodes.length; j++) {
          var node = nodes[j];
          if (node.id === 'chocoTopNavItem' || (node.closest && node.closest('[data-choco-wrap="1"]'))) continue;
          if (isOnScreenVisible(node) && (!predicate || predicate(node))) return node;
        }
      }
      return null;
    }

    function findLeftAnchor() {
      return firstVisibleMatching([
        '#LeftMenuMyServer',
        '#LeftMenuMyEvents',
        '#LeftMenuMyUsers',
        '#LeftMenuMyFiles',
        '#LeftMenuMyDevices',
        '#MainLeft [onclick*="go("]',
        '#MainLeft [onmouseup*="go("]',
        '#LeftMenu [onclick*="go("]',
        '#LeftMenu [onmouseup*="go("]'
      ], function (el) {
        var r = el.getBoundingClientRect();
        return r.left < 140;
      });
    }

    function findTopAnchor() {
      var explicit = firstVisibleMatching([
        '#MainMenuMyServer',
        '#MainMenuMyEvents',
        '#MainMenuMyUsers',
        '#MainMenuMyFiles',
        '#MainMenuMyDevices',
        '#MainMenuMyAccount',
        '#MainMenu [onclick*="go("]',
        '#MainMenu [onmouseup*="go("]',
        '#MainMenu [onmousedown*="go("]',
        '#TopMenu [onclick*="go("]',
        '#TopMenu [onmouseup*="go("]',
        '#topbar [onclick*="go("]',
        '#topbar [onmouseup*="go("]',
        '#p1menu [onclick*="go("]',
        '#p1menu [onmouseup*="go("]',
        '#menuBar [onclick*="go("]',
        '#menuBar [onmouseup*="go("]',
        '#MainTop [onclick*="go("]',
        '#MainTop [onmouseup*="go("]',
        '#masthead [onclick*="go("]',
        '#masthead [onmouseup*="go("]',
        '#topmenu [onclick*="go("]',
        '#topmenu [onmouseup*="go("]',
        '#navmenu [onclick*="go("]',
        '#navmenu [onmouseup*="go("]',
        '#header [onclick*="go("]',
        '#header [onmouseup*="go("]'
      ], function (el) {
        var r = el.getBoundingClientRect();
        return r.top < 140;
      });
      if (explicit) return explicit;

      // Generic go() attribute scan for horizontal top-bar tabs (supports onmouseup/onclick/onmousedown)
      var goMatch = firstVisibleMatching([
        'a[onmouseup*="go("]', 'div[onmouseup*="go("]', 'td[onmouseup*="go("]', 'span[onmouseup*="go("]', 'button[onmouseup*="go("]', 'li[onmouseup*="go("]',
        'a[onclick*="go("]', 'div[onclick*="go("]', 'td[onclick*="go("]', 'span[onclick*="go("]', 'button[onclick*="go("]', 'li[onclick*="go("]',
        'a[onmousedown*="go("]', 'div[onmousedown*="go("]', 'td[onmousedown*="go("]', 'span[onmousedown*="go("]'
      ], function (el) {
        var r = el.getBoundingClientRect();
        if (r.top >= 140 || r.height < 18 || r.height > 80) return false;
        if (el.closest && (el.closest('#MainLeft') || el.closest('#LeftMenu'))) return false;
        return r.width >= 36;
      });
      if (goMatch) return goMatch;

      // Last-resort text scan for MeshCentral's Top Bar labels near the top of the page
      var labelRe = /^\s*(my\s+server|my\s+devices|my\s+users|my\s+events|my\s+files)\s*$/i;
      var textCandidates = document.querySelectorAll('a, button, td, span, div, li');
      for (var t = 0; t < textCandidates.length; t++) {
        var el = textCandidates[t];
        if (el.id === 'chocoTopNavItem') continue;
        if (el.children && el.children.length > 2) continue;
        if (!labelRe.test(el.textContent || '')) continue;
        if (!isOnScreenVisible(el)) continue;
        var tr = el.getBoundingClientRect();
        if (tr.top < 140 && tr.height >= 18 && tr.height <= 70) {
          if (el.closest && (el.closest('#MainLeft') || el.closest('#LeftMenu'))) continue;
          return el;
        }
      }
      return null;
    }

    function scheduleWatcher() {
      if (window.__chocoNavWatchStarted || typeof setInterval !== 'function') return;
      window.__chocoNavWatchStarted = true;
      var retryDelays = [400, 1200, 2500];
      for (var d = 0; d < retryDelays.length; d++) {
        setTimeout(function () {
          pluginHandler['choco'].onWebUIStartupEnd();
        }, retryDelays[d]);
      }
      setInterval(function () {
        var cur = document.getElementById('chocoTopNavItem');
        if (!cur || !isOnScreenVisible(cur) || cur.getAttribute('data-choco-fallback') === '1') {
          pluginHandler['choco'].onWebUIStartupEnd();
          return;
        }
        var curMode = cur.getAttribute('data-choco-mode');
        if (curMode === 'left' && !findLeftAnchor() && findTopAnchor()) {
          pluginHandler['choco'].onWebUIStartupEnd();
        } else if (curMode === 'top' && !findTopAnchor() && findLeftAnchor()) {
          pluginHandler['choco'].onWebUIStartupEnd();
        }
      }, 2500);
    }

    scheduleWatcher();

    var leftAnchor = findLeftAnchor();
    var topAnchor = leftAnchor ? null : findTopAnchor();

    var existingNav = document.getElementById('chocoTopNavItem');
    if (existingNav && isOnScreenVisible(existingNav)) {
      var exMode = existingNav.getAttribute('data-choco-mode');
      var exFallback = existingNav.getAttribute('data-choco-fallback') === '1';
      if (leftAnchor && exMode === 'left' && !exFallback) return;
      if (!leftAnchor && topAnchor && exMode === 'top' && !exFallback) return;
      if (!leftAnchor && !topAnchor && exFallback) return;
    }
    if (existingNav) removeExistingNav();

    function buildCubeIcon(size, strokeWidth) {
      var svgNS = 'http://www.w3.org/2000/svg';
      var icon = document.createElementNS(svgNS, 'svg');
      icon.setAttribute('width', String(size));
      icon.setAttribute('height', String(size));
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('fill', 'none');
      icon.setAttribute('aria-hidden', 'true');
      icon.style.display = 'block';
      icon.style.flexShrink = '0';

      var hex = document.createElementNS(svgNS, 'path');
      hex.setAttribute('d', 'M12 2.5L20.5 7.25V16.75L12 21.5L3.5 16.75V7.25L12 2.5Z');
      hex.setAttribute('stroke', 'currentColor');
      hex.setAttribute('stroke-width', String(strokeWidth));
      hex.setAttribute('stroke-linejoin', 'round');

      var inner = document.createElementNS(svgNS, 'path');
      inner.setAttribute('d', 'M3.5 7.25L12 12L20.5 7.25M12 12V21.5');
      inner.setAttribute('stroke', 'currentColor');
      inner.setAttribute('stroke-width', String(strokeWidth));
      inner.setAttribute('stroke-linejoin', 'round');

      icon.appendChild(hex);
      icon.appendChild(inner);
      return icon;
    }

    function bindSiblingClose(scope) {
      if (!scope) return;
      var siblings = scope.querySelectorAll('a, div[onclick], div[onmouseup], td[onclick], td[onmouseup], span[onclick], span[onmouseup], button, li[onclick], li[onmouseup]');
      for (var i = 0; i < siblings.length; i++) {
        var el = siblings[i];
        if (el.id === 'chocoTopNavItem' || el.getAttribute('data-choco-bound') === '1') continue;
        el.setAttribute('data-choco-bound', '1');
        // Capture phase ensures we restore the previous native item's class/style
        // right before MeshCentral's own onclick/onmouseup handler switches selection.
        var closeHandler = function () {
          pluginHandler['choco'].chocoHideTab(false);
        };
        el.addEventListener('mousedown', closeHandler, true);
        el.addEventListener('click', closeHandler, true);
      }
    }

    // 1. Visible Left Bar interface
    if (leftAnchor && leftAnchor.parentElement) {
      var lHost = leftAnchor.parentElement;
      var lRect = leftAnchor.getBoundingClientRect();
      var itemHeight = lRect.height >= 40 && lRect.height <= 90 ? Math.round(lRect.height) : 60;

      var lBtn = document.createElement('button');
      lBtn.id = 'chocoTopNavItem';
      lBtn.type = 'button';
      lBtn.title = 'Chocolatey Software Deploy';
      lBtn.setAttribute('aria-label', 'Chocolatey Software Deploy');
      lBtn.setAttribute('data-choco-mode', 'left');
      lBtn.setAttribute('data-choco-orig-bg', 'transparent');
      lBtn.setAttribute('data-choco-orig-color', '#ffffff');
      lBtn.setAttribute('data-choco-orig-radius', '6px 0 0 6px');
      lBtn.style.display = 'flex';
      lBtn.style.alignItems = 'center';
      lBtn.style.justifyContent = 'center';
      lBtn.style.width = '100%';
      lBtn.style.height = itemHeight + 'px';
      lBtn.style.flex = '0 0 ' + itemHeight + 'px';
      lBtn.style.margin = '0';
      lBtn.style.padding = '0';
      lBtn.style.background = 'transparent';
      lBtn.style.border = '0';
      lBtn.style.borderRadius = '6px 0 0 6px';
      lBtn.style.color = '#ffffff';
      lBtn.style.cursor = 'pointer';
      lBtn.style.boxSizing = 'border-box';
      lBtn.style.lineHeight = '0';
      lBtn.style.fontSize = '0';
      lBtn.style.outline = 'none';

      // Larger 34x34 icon to match MeshCentral's native left-bar icons
      lBtn.appendChild(buildCubeIcon(34, 2.1));

      lBtn.onmouseenter = function () {
        if (lBtn.getAttribute('aria-current') !== 'page') {
          lBtn.style.background = 'rgba(255,255,255,0.12)';
          lBtn.style.borderRadius = '6px 0 0 6px';
        }
      };
      lBtn.onmouseleave = function () {
        if (lBtn.getAttribute('aria-current') !== 'page') {
          lBtn.style.background = 'transparent';
        }
      };
      lBtn.onclick = function (evt) {
        if (evt && evt.preventDefault) evt.preventDefault();
        pluginHandler['choco'].chocoOpenTab();
        return false;
      };

      if (leftAnchor.nextSibling) {
        lHost.insertBefore(lBtn, leftAnchor.nextSibling);
      } else {
        lHost.appendChild(lBtn);
      }
      bindSiblingClose(lHost);
      return;
    }

    // 2. Visible Top Bar interface (horizontal tabs)
    if (topAnchor && topAnchor.parentElement) {
      var tHost = topAnchor.parentElement;
      var tStyle = window.getComputedStyle ? window.getComputedStyle(topAnchor) : null;
      var tRect = topAnchor.getBoundingClientRect();
      var baseColor = (tStyle && tStyle.color) ? tStyle.color : '#ffffff';
      var tFont = tStyle && tStyle.fontFamily ? tStyle.fontFamily : 'system-ui, -apple-system, sans-serif';
      var tFontSize = tStyle && tStyle.fontSize ? tStyle.fontSize : '13px';
      var tHeight = tRect.height >= 24 && tRect.height <= 64 ? Math.round(tRect.height) : 34;

      var tBtn = document.createElement('button');
      tBtn.id = 'chocoTopNavItem';
      tBtn.type = 'button';
      tBtn.title = 'Chocolatey Software Deploy';
      tBtn.setAttribute('data-choco-mode', 'top');
      tBtn.setAttribute('data-choco-orig-bg', 'transparent');
      tBtn.setAttribute('data-choco-orig-color', baseColor);
      tBtn.setAttribute('data-choco-orig-radius', '4px 4px 0 0');
      tBtn.style.display = 'inline-flex';
      tBtn.style.alignItems = 'center';
      tBtn.style.gap = '6px';
      tBtn.style.flexShrink = '0';
      tBtn.style.position = 'relative';
      tBtn.style.zIndex = '20';
      tBtn.style.height = tHeight + 'px';
      tBtn.style.padding = '0 12px';
      tBtn.style.margin = '0 2px';
      tBtn.style.background = 'transparent';
      tBtn.style.color = baseColor;
      tBtn.style.border = '0';
      tBtn.style.borderRadius = '4px 4px 0 0';
      tBtn.style.fontFamily = tFont;
      tBtn.style.fontSize = tFontSize;
      tBtn.style.fontWeight = '600';
      tBtn.style.cursor = 'pointer';
      tBtn.style.whiteSpace = 'nowrap';
      tBtn.style.verticalAlign = 'middle';
      tBtn.style.outline = 'none';
      tBtn.appendChild(buildCubeIcon(16, 2));
      var tLabel = document.createElement('span');
      tLabel.textContent = 'Chocolatey';
      tBtn.appendChild(tLabel);

      tBtn.onmouseenter = function () {
        if (tBtn.getAttribute('aria-current') !== 'page') {
          tBtn.style.background = 'rgba(255,255,255,0.14)';
        }
      };
      tBtn.onmouseleave = function () {
        if (tBtn.getAttribute('aria-current') !== 'page') {
          tBtn.style.background = 'transparent';
        }
      };
      tBtn.onclick = function (evt) {
        if (evt && evt.preventDefault) evt.preventDefault();
        pluginHandler['choco'].chocoOpenTab();
        return false;
      };

      var toInsert = tBtn;
      if (topAnchor.tagName === 'TD' || tHost.tagName === 'TR') {
        var td = document.createElement('td');
        td.setAttribute('data-choco-wrap', '1');
        td.style.padding = '0';
        td.style.whiteSpace = 'nowrap';
        td.style.verticalAlign = 'middle';
        td.appendChild(tBtn);
        toInsert = td;
      } else if (topAnchor.tagName === 'LI' || tHost.tagName === 'UL' || tHost.tagName === 'OL') {
        var li = document.createElement('li');
        li.setAttribute('data-choco-wrap', '1');
        li.style.display = 'inline-flex';
        li.style.alignItems = 'center';
        li.appendChild(tBtn);
        toInsert = li;
      }

      if (topAnchor.nextSibling) {
        tHost.insertBefore(toInsert, topAnchor.nextSibling);
      } else {
        tHost.appendChild(toInsert);
      }

      // If the inserted button ended up clipped off-screen by a narrow/overflow-hidden bar, fall through to the floating button
      if (isOnScreenVisible(tBtn)) {
        var topScope = (tHost.closest && tHost.closest('#MainMenu, #TopMenu, #topbar, #p1menu, #menuBar, #MainTop, #masthead, #topmenu, #navmenu, #header, table')) || tHost;
        bindSiblingClose(topScope);
        return;
      }
      removeExistingNav();
    }

    // 3. Guaranteed-visible Top Bar fallback button (used if theme uses non-standard or clipped nav markup)
    var fallbackBtn = document.createElement('button');
    fallbackBtn.id = 'chocoTopNavItem';
    fallbackBtn.type = 'button';
    fallbackBtn.setAttribute('data-choco-mode', 'top');
    fallbackBtn.setAttribute('data-choco-fallback', '1');
    fallbackBtn.setAttribute('data-choco-orig-bg', '#1d4ed8');
    fallbackBtn.setAttribute('data-choco-orig-color', '#ffffff');
    fallbackBtn.setAttribute('data-choco-orig-radius', '6px');
    fallbackBtn.style.display = 'inline-flex';
    fallbackBtn.style.alignItems = 'center';
    fallbackBtn.style.gap = '6px';
    fallbackBtn.style.position = 'fixed';
    fallbackBtn.style.top = '8px';
    fallbackBtn.style.right = '240px';
    fallbackBtn.style.zIndex = '9999';
    fallbackBtn.style.background = '#1d4ed8';
    fallbackBtn.style.color = '#ffffff';
    fallbackBtn.style.border = '1px solid rgba(255,255,255,0.22)';
    fallbackBtn.style.borderRadius = '6px';
    fallbackBtn.style.padding = '6px 12px';
    fallbackBtn.style.fontSize = '12px';
    fallbackBtn.style.fontWeight = '600';
    fallbackBtn.style.cursor = 'pointer';
    fallbackBtn.style.boxShadow = '0 2px 8px rgba(0,0,0,0.35)';
    fallbackBtn.appendChild(buildCubeIcon(14, 2));
    var fLabel = document.createElement('span');
    fLabel.textContent = 'Chocolatey';
    fallbackBtn.appendChild(fLabel);
    fallbackBtn.onclick = function () {
      pluginHandler['choco'].chocoOpenTab();
    };
    document.body.appendChild(fallbackBtn);
  };

  obj.onDeviceRefreshEnd = function () {
    if (typeof pluginHandler === 'undefined' || typeof currentNode === 'undefined' || !currentNode) return;
    try {
      if (typeof pluginHandler.registerPluginTab === 'function') {
        pluginHandler.registerPluginTab({
          tabTitle: 'Chocolatey',
          tabId: 'plugin-choco-tab',
        });
      }
    } catch (err) {
      // Ignore if current MeshCentral view does not accept plugin tabs
    }
    var container = document.getElementById('plugin-choco-tab');
    if (!container) return;

    var nodeId = currentNode._id || '';
    var existingFrame = container.querySelector('iframe');
    var expectedSrc = '/pluginadmin.ashx?pin=choco&embed=1&nodeId=' + encodeURIComponent(nodeId);
    if (existingFrame && existingFrame.getAttribute('data-src') === expectedSrc) return;

    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }

    var frame = document.createElement('iframe');
    frame.style.border = '0';
    frame.style.width = '100%';
    frame.style.minHeight = '540px';
    frame.src = expectedSrc;
    frame.setAttribute('data-src', expectedSrc);
    container.appendChild(frame);
  };

  return obj;
};
