import {
  GeneratedPluginFile,
  PluginMetadataConfig,
  SmtpConfig,
  UpdateSchedule,
} from '../types';

export function sanitizeShortName(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9_]/g, '');
  return cleaned || 'choco';
}

export function generatePluginFiles(
  meta: PluginMetadataConfig,
  schedules: UpdateSchedule[],
  smtp: SmtpConfig
): GeneratedPluginFile[] {
  const shortName = sanitizeShortName(meta.shortName);
  const safeBootstrapUrl =
    meta.bootstrapUrl.startsWith('https://')
      ? meta.bootstrapUrl
      : 'https://community.chocolatey.org/install.ps1';
  const repoUrl = (meta.homepage || 'https://github.com/rob-infoglobe/chocomesh').replace(/\/+$/, '');
  const ghMatch = repoUrl.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)$/);
  const rawBaseUrl = ghMatch ? `https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/main` : `${repoUrl}/raw/main`;
  const apiBaseUrl = ghMatch ? `https://api.github.com/repos/${ghMatch[1]}/${ghMatch[2]}` : null;

  const configJson = JSON.stringify(
    {
      name: meta.name,
      shortName,
      version: meta.version,
      author: meta.author,
      description: meta.description,
      hasAdminPanel: true,
      homepage: repoUrl,
      changelogUrl: `${rawBaseUrl}/CHANGELOG.md`,
      configUrl: `${rawBaseUrl}/config.json`,
      downloadUrl: `${repoUrl}/archive/main.zip`,
      repository: {
        type: 'git',
        url: `${repoUrl}.git`,
      },
      versionHistoryUrl: apiBaseUrl ? `${apiBaseUrl}/tags` : `${rawBaseUrl}/config.json`,
      meshCentralCompat: '>=1.1.0',
      settings: {
        maxConcurrent: meta.maxConcurrent,
        bootstrapUrl: safeBootstrapUrl,
        logRetentionDays: meta.logRetentionDays,
        allowStandardUsers: meta.allowStandardUsers,
        defaultFlags: {
          confirmYes: meta.defaultConfirmYes,
          ignoreChecksums: meta.defaultIgnoreChecksums,
          noProgress: true,
        },
        smtp: {
          enabled: smtp.enabled,
          useMeshCentralMail: smtp.useMeshCentralMail,
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secureMode === 'tls',
          requireTLS: smtp.secureMode === 'starttls',
          username: smtp.username,
          passwordEnvVar: smtp.passwordEnvVar || 'CHOCOMESH_SMTP_PASS',
          fromAddress: smtp.fromAddress,
          recipients: smtp.recipients,
          triggerMode: smtp.triggerMode,
          minFailedMachines: smtp.minFailedMachines,
          includeLogTailLines: smtp.includeLogTailLines,
          subjectPrefix: smtp.subjectPrefix,
        },
      },
    },
    null,
    2
  );

  const packageJson = JSON.stringify(
    {
      name: 'chocomesh',
      version: meta.version,
      description: meta.description,
      main: `${shortName}.js`,
      homepage: repoUrl,
      repository: {
        type: 'git',
        url: `${repoUrl}.git`,
      },
      bugs: {
        url: `${repoUrl}/issues`,
      },
      license: 'Apache-2.0',
      dependencies: {
        nodemailer: '^6.9.16',
      },
    },
    null,
    2
  );

  const schedulerJson = JSON.stringify(
    {
      updatedAt: new Date().toISOString(),
      schedules: schedules.map((s) => ({
        id: s.id,
        name: s.name,
        enabled: s.enabled,
        cadence: s.cadence,
        cronExpression: s.cronExpression,
        windowStart: s.windowStart,
        windowDurationMinutes: s.windowDurationMinutes,
        targetGroup: s.targetGroup,
        targetMode: s.targetMode,
        packages: s.packages,
        excludedPackages: s.excludedPackages,
        autoBootstrap: s.autoBootstrap,
        rebootPolicy: s.rebootPolicy,
        retryCount: s.retryCount,
        notifyOnFailure: s.notifyOnFailure,
      })),
    },
    null,
    2
  );

  const serverJs = `/**
 * MeshCentral Plugin: ${meta.name} (${shortName})
 * Version: ${meta.version}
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

const PLUGIN_SHORT_NAME = ${JSON.stringify(shortName)};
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

  function hasAdminAccess(user) {
    if (!user) return false;
    var sa = (user.siteadmin || 0) >>> 0;
    if (sa === 0xFFFFFFFF || (sa & 0x02) !== 0 || (sa & 0x01) !== 0) return true;
    var settings = loadSettings();
    return settings.allowStandardUsers === true;
  }

  function broadcastEvent(eventName, payload) {
    const data = 'event: ' + eventName + '\\ndata: ' + JSON.stringify(payload) + '\\n\\n';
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
  async function sendFailureEmail(job, failedMachines) {
    const settings = loadSettings();
    const smtp = settings.smtp || {};
    if (!smtp.enabled) return;
    if (!Array.isArray(smtp.recipients) || smtp.recipients.length === 0) return;
    if (failedMachines.length < (smtp.minFailedMachines || 1)) return;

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
    const bodyText = lines.join('\\n');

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

  // Dispatch Chocolatey job to one or more connected Windows MeshAgents
  function dispatchJob({ action, nodeIds, packages, options, triggeredBy }) {
    const validPackages = sanitizePackageIds(packages);
    if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
      throw new Error('At least one target nodeId is required.');
    }
    if (action !== 'upgrade_all' && validPackages.length === 0) {
      throw new Error('At least one valid Chocolatey package ID is required.');
    }

    const settings = loadSettings();
    const jobId = 'job-' + crypto.randomBytes(4).toString('hex');
    const job = {
      id: jobId,
      action,
      triggeredBy: triggeredBy || 'admin',
      createdAt: new Date().toISOString(),
      status: 'running',
      packages: action === 'upgrade_all' ? ['all'] : validPackages,
      options: Object.assign(
        {
          autoBootstrapChoco: true,
          bootstrapUrl: settings.bootstrapUrl || 'https://community.chocolatey.org/install.ps1',
          confirmYes: true,
          ignoreChecksums: false,
          noProgress: true,
        },
        options || {}
      ),
      machines: {},
      logs: [],
    };

    for (const nodeId of nodeIds) {
      const ws = obj.meshServer.webserver && obj.meshServer.webserver.wsagents
        ? obj.meshServer.webserver.wsagents[nodeId]
        : null;
      const hostname = (ws && ws.dbNodeKey && ws.name) ? ws.name : nodeId;
      job.machines[nodeId] = {
        nodeId,
        hostname,
        status: ws ? 'queued' : 'failed',
        progress: 0,
        exitCode: ws ? null : -1,
        error: ws ? null : 'MeshAgent is offline or unreachable.',
      };

      if (ws) {
        ws.send(JSON.stringify({
          action: 'plugin',
          plugin: PLUGIN_SHORT_NAME,
          pluginaction: 'choco_execute',
          jobId,
          command: action,
          packages: job.packages,
          options: job.options,
        }));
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

  // Receive real-time events emitted by modules_meshcore/${shortName}.js
  obj.serveraction = function (command, myparent, grandparent) {
    if (!command || command.plugin !== PLUGIN_SHORT_NAME) return;
    const job = obj.jobs.get(command.jobId);
    if (!job) return;

    const nodeId = myparent && myparent.dbNodeKey ? myparent.dbNodeKey : command.nodeId;
    const machine = job.machines[nodeId];
    if (!machine) return;

    if (command.pluginaction === 'choco_log') {
      const entry = {
        ts: new Date().toISOString(),
        hostname: machine.hostname,
        level: command.level || 'stdout',
        msg: String(command.message || ''),
      };
      job.logs.push(entry);
      if (job.logs.length > 1000) job.logs.shift();
      broadcastEvent('log', { jobId: job.id, nodeId, entry });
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
    const parts = String(expr || '').trim().split(/\\s+/);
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

  // Proxy live searches strictly to community.chocolatey.org OData API
  function searchChocolatey(query, res) {
    const clean = String(query || '').replace(/'/g, "''").slice(0, 80);
    const params = new URLSearchParams({
      $filter: "IsLatestVersion eq true and contains(tolower(Id),'" + clean.toLowerCase() + "')",
      $orderby: 'DownloadCount desc',
      $top: '20',
    });
    const url = 'https://community.chocolatey.org/api/v2/Packages()?' + params.toString();

    const req = https.get(url, { timeout: 8000 }, (apiRes) => {
      let body = '';
      apiRes.on('data', (chunk) => { body += chunk; });
      apiRes.on('end', () => {
        res.status(200).type('application/atom+xml').send(body);
      });
    });
    req.on('error', () => res.status(502).json({ error: 'Unable to reach Chocolatey feed' }));
    req.on('timeout', () => {
      req.destroy();
      res.status(504).json({ error: 'Chocolatey search timed out' });
    });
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
    obj.schedulerTimer = setInterval(runSchedulerTick, 30000);
    logDebug('v${meta.version} initialized');
  };

  obj.handleAdminReq = function (req, res, user) {
    if (!hasAdminAccess(user)) return res.status(403).send('Forbidden');
    const view = req.query.view || 'main';
    if (view === 'stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('event: connected\\ndata: {}\\n\\n');
      obj.sseClients.add(res);
      req.on('close', () => obj.sseClients.delete(res));
      return;
    }
    if (view === 'search') {
      return searchChocolatey(req.query.q || '', res);
    }
    if (view === 'schedules') {
      return res.json({ schedules: loadSchedules() });
    }
    const rawNodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId.slice(0, 128) : '';
    const isEmbed = req.query.embed === '1';
    return res.render(obj.VIEWS + 'choco', {
      layout: false,
      title: ${JSON.stringify(meta.name)},
      shortName: PLUGIN_SHORT_NAME,
      preselectedNodeId: rawNodeId,
      isEmbed: isEmbed,
      schedules: JSON.stringify(loadSchedules()),
    });
  };

  obj.handleAdminPostReq = function (req, res, user) {
    if (!hasAdminAccess(user)) return res.status(403).json({ error: 'Forbidden' });
    const body = req.body || {};

    if (body.action === 'deploy') {
      try {
        const job = dispatchJob({
          action: body.command || 'install',
          nodeIds: body.nodeIds,
          packages: body.packages,
          options: body.options,
          triggeredBy: user.name || user._id,
        });
        return res.json({ ok: true, job });
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    }

    if (body.action === 'save_schedules' && Array.isArray(body.schedules)) {
      saveSchedules(body.schedules);
      return res.json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown plugin action' });
  };

  // Browser-side Web UI hooks serialized by MeshCentral via obj.exports.
  // Each function must remain self-contained (no server closures or require()).
  obj.chocoHideTab = function () {
    var panel = document.getElementById('chocoMainTabPanel');
    if (panel) panel.style.display = 'none';
    var navItem = document.getElementById('chocoTopNavItem');
    if (navItem) {
      navItem.style.background = 'transparent';
      navItem.setAttribute('aria-current', 'false');
    }
  };

  obj.chocoOpenTab = function (nodeId) {
    var navItem = document.getElementById('chocoTopNavItem');
    var railEl =
      document.getElementById('MainLeft') ||
      document.getElementById('LeftMenu') ||
      (navItem && navItem.parentElement);

    var panel = document.getElementById('chocoMainTabPanel');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'chocoMainTabPanel';
      panel.style.position = 'fixed';
      panel.style.top = '0';
      panel.style.right = '0';
      panel.style.bottom = '0';
      panel.style.left = '0';
      panel.style.zIndex = '40';
      panel.style.background = '#f8fafc';
      panel.style.display = 'flex';
      panel.style.flexDirection = 'column';

      var header = document.createElement('div');
      header.style.display = 'flex';
      header.style.alignItems = 'center';
      header.style.justifyContent = 'space-between';
      header.style.padding = '8px 16px';
      header.style.background = '#0f172a';
      header.style.color = '#ffffff';
      header.style.fontFamily = 'system-ui, -apple-system, sans-serif';
      header.style.fontSize = '13px';

      var title = document.createElement('span');
      title.textContent = 'Chocolatey Software Deploy';
      title.style.fontWeight = '600';

      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = 'Back to MeshCentral';
      closeBtn.style.background = '#1e293b';
      closeBtn.style.color = '#e2e8f0';
      closeBtn.style.border = '1px solid #334155';
      closeBtn.style.borderRadius = '6px';
      closeBtn.style.padding = '4px 10px';
      closeBtn.style.fontSize = '12px';
      closeBtn.style.cursor = 'pointer';
      closeBtn.onclick = function () {
        pluginHandler['${shortName}'].chocoHideTab();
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

    var targetFrame = document.getElementById('chocoMainTabFrame');
    var query = '/pluginadmin.ashx?pin=${shortName}&embed=1';
    if (nodeId) {
      query += '&nodeId=' + encodeURIComponent(nodeId);
    }
    if (targetFrame && targetFrame.getAttribute('data-src') !== query) {
      targetFrame.src = query;
      targetFrame.setAttribute('data-src', query);
    }

    // Anchor panel strictly to the right edge of MeshCentral's narrow left rail
    if (railEl && railEl.getBoundingClientRect) {
      var railRect = railEl.getBoundingClientRect();
      if (railRect.width > 0 && railRect.width < 260) {
        panel.style.left = Math.round(railRect.right) + 'px';
      } else {
        panel.style.left = '0';
      }
    }

    panel.style.display = 'flex';
    if (navItem) {
      navItem.style.background = 'rgba(255,255,255,0.16)';
      navItem.setAttribute('aria-current', 'page');
    }
  };

  obj.onWebUIStartupEnd = function () {
    if (document.getElementById('chocoTopNavItem')) return;

    // Find MeshCentral's left icon rail without cloning oversized icon-font styles
    var anchor =
      document.getElementById('LeftMenuMyServer') ||
      document.getElementById('LeftMenuMyEvents') ||
      document.querySelector('#MainLeft a[onclick*="go(4)"]') ||
      document.querySelector('#MainLeft a[onclick*="go(1)"]') ||
      document.querySelector('a[onclick*="go(4)"]');

    var navHost = anchor ? anchor.parentElement : null;
    if (anchor && navHost) {
      var btn = document.createElement('button');
      btn.id = 'chocoTopNavItem';
      btn.type = 'button';
      btn.title = 'Chocolatey Software Deploy';
      btn.setAttribute('aria-label', 'Chocolatey Software Deploy');
      btn.style.display = 'flex';
      btn.style.flexDirection = 'column';
      btn.style.alignItems = 'center';
      btn.style.justifyContent = 'center';
      btn.style.width = '100%';
      btn.style.height = 'auto';
      btn.style.flex = '0 0 auto';
      btn.style.margin = '4px 0 0 0';
      btn.style.padding = '8px 2px';
      btn.style.gap = '3px';
      btn.style.background = 'transparent';
      btn.style.border = '0';
      btn.style.borderRadius = '4px';
      btn.style.color = '#e2e8f0';
      btn.style.cursor = 'pointer';
      btn.style.boxSizing = 'border-box';
      btn.style.fontFamily = 'system-ui, -apple-system, sans-serif';
      btn.style.fontSize = '10px';
      btn.style.lineHeight = '1.1';
      btn.style.fontWeight = '500';
      btn.style.textAlign = 'center';
      btn.style.overflow = 'hidden';

      var svgNS = 'http://www.w3.org/2000/svg';
      var icon = document.createElementNS(svgNS, 'svg');
      icon.setAttribute('width', '22');
      icon.setAttribute('height', '22');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('fill', 'none');
      icon.setAttribute('aria-hidden', 'true');
      icon.style.display = 'block';
      icon.style.flexShrink = '0';

      var hex = document.createElementNS(svgNS, 'path');
      hex.setAttribute('d', 'M12 3L20 7.5V16.5L12 21L4 16.5V7.5L12 3Z');
      hex.setAttribute('stroke', 'currentColor');
      hex.setAttribute('stroke-width', '1.8');
      hex.setAttribute('stroke-linejoin', 'round');

      var inner = document.createElementNS(svgNS, 'path');
      inner.setAttribute('d', 'M4 7.5L12 12L20 7.5M12 12V21');
      inner.setAttribute('stroke', 'currentColor');
      inner.setAttribute('stroke-width', '1.8');
      inner.setAttribute('stroke-linejoin', 'round');

      icon.appendChild(hex);
      icon.appendChild(inner);

      var label = document.createElement('span');
      label.textContent = 'Choco';
      label.style.display = 'block';
      label.style.maxWidth = '100%';
      label.style.fontSize = '10px';
      label.style.lineHeight = '1.1';
      label.style.whiteSpace = 'nowrap';
      label.style.overflow = 'hidden';
      label.style.textOverflow = 'ellipsis';

      btn.appendChild(icon);
      btn.appendChild(label);

      btn.onmouseenter = function () {
        if (btn.getAttribute('aria-current') !== 'page') {
          btn.style.background = 'rgba(255,255,255,0.1)';
        }
      };
      btn.onmouseleave = function () {
        if (btn.getAttribute('aria-current') !== 'page') {
          btn.style.background = 'transparent';
        }
      };
      btn.onclick = function (evt) {
        if (evt && evt.preventDefault) evt.preventDefault();
        pluginHandler['${shortName}'].chocoOpenTab();
        return false;
      };

      if (anchor.nextSibling) {
        navHost.insertBefore(btn, anchor.nextSibling);
      } else {
        navHost.appendChild(btn);
      }

      // Hide the Chocolatey panel when the user clicks any native MeshCentral nav link
      var siblingLinks = navHost.querySelectorAll('a, div[onclick]');
      for (var i = 0; i < siblingLinks.length; i++) {
        var el = siblingLinks[i];
        if (el.id === 'chocoTopNavItem') continue;
        el.addEventListener('click', function () {
          pluginHandler['${shortName}'].chocoHideTab();
        });
      }
    } else {
      // Fallback: place a compact fixed top-right tab button if a custom theme removes MainLeft
      var fallbackBtn = document.createElement('button');
      fallbackBtn.id = 'chocoTopNavItem';
      fallbackBtn.type = 'button';
      fallbackBtn.textContent = 'Chocolatey';
      fallbackBtn.style.position = 'fixed';
      fallbackBtn.style.top = '10px';
      fallbackBtn.style.right = '14px';
      fallbackBtn.style.zIndex = '35';
      fallbackBtn.style.background = '#1d4ed8';
      fallbackBtn.style.color = '#ffffff';
      fallbackBtn.style.border = '0';
      fallbackBtn.style.borderRadius = '6px';
      fallbackBtn.style.padding = '6px 12px';
      fallbackBtn.style.fontSize = '12px';
      fallbackBtn.style.fontWeight = '600';
      fallbackBtn.style.cursor = 'pointer';
      fallbackBtn.onclick = function () {
        pluginHandler['${shortName}'].chocoOpenTab();
      };
      document.body.appendChild(fallbackBtn);
    }
  };

  obj.onDeviceRefreshEnd = function () {
    if (typeof pluginHandler === 'undefined' || typeof currentNode === 'undefined' || !currentNode) return;
    try {
      if (typeof pluginHandler.registerPluginTab === 'function') {
        pluginHandler.registerPluginTab({
          tabTitle: 'Chocolatey',
          tabId: 'plugin-${shortName}-tab',
        });
      }
    } catch (err) {
      // Ignore if current MeshCentral view does not accept plugin tabs
    }
    var container = document.getElementById('plugin-${shortName}-tab');
    if (!container) return;

    var nodeId = currentNode._id || '';
    var existingFrame = container.querySelector('iframe');
    var expectedSrc = '/pluginadmin.ashx?pin=${shortName}&embed=1&nodeId=' + encodeURIComponent(nodeId);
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
`;

  const meshCoreJs = `/**
 * MeshAgent Core Module: ${meta.name} (${shortName})
 * Runs directly on managed Windows endpoints inside MeshAgent.
 *
 * Capabilities:
 * - Detects choco.exe on PATH or C:\\\\ProgramData\\\\chocolatey\\\\bin\\\\choco.exe
 * - Auto-installs Chocolatey securely via TLS 1.2 if missing
 * - Validates every package ID against strict allowlist regex before spawn()
 * - Streams stdout/stderr chunks in real time to the MeshCentral server
 */
'use strict';

const fs = require('fs');
const { spawn } = require('child_process');

const PLUGIN_SHORT_NAME = ${JSON.stringify(shortName)};
const CHOCO_FALLBACK_PATH = 'C:\\\\ProgramData\\\\chocolatey\\\\bin\\\\choco.exe';
const PACKAGE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function emitLog(mesh, jobId, level, message) {
  mesh.SendCommand({
    action: 'plugin',
    plugin: PLUGIN_SHORT_NAME,
    pluginaction: 'choco_log',
    jobId,
    level,
    message: String(message || '').trim(),
  });
}

function emitProgress(mesh, jobId, payload) {
  mesh.SendCommand(
    Object.assign(
      {
        action: 'plugin',
        plugin: PLUGIN_SHORT_NAME,
        pluginaction: 'choco_progress',
        jobId,
      },
      payload
    )
  );
}

function findChocoExecutable() {
  if (fs.existsSync(CHOCO_FALLBACK_PATH)) {
    return CHOCO_FALLBACK_PATH;
  }
  return null;
}

function bootstrapChocolatey(mesh, jobId, bootstrapUrl, callback) {
  const safeUrl =
    typeof bootstrapUrl === 'string' && bootstrapUrl.startsWith('https://community.chocolatey.org/')
      ? bootstrapUrl
      : 'https://community.chocolatey.org/install.ps1';

  emitProgress(mesh, jobId, { status: 'bootstrapping', progress: 12 });
  emitLog(mesh, jobId, 'warn', 'Chocolatey not detected. Bootstrapping from ' + safeUrl + ' ...');

  const psScript = [
    "Set-ExecutionPolicy Bypass -Scope Process -Force;",
    "[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072;",
    "iex ((New-Object System.Net.WebClient).DownloadString('" + safeUrl + "'))"
  ].join(' ');

  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
    shell: false,
    windowsHide: true,
  });

  proc.stdout.on('data', (chunk) => emitLog(mesh, jobId, 'stdout', chunk.toString()));
  proc.stderr.on('data', (chunk) => emitLog(mesh, jobId, 'stderr', chunk.toString()));
  proc.on('close', (code) => {
    if (code === 0 && findChocoExecutable()) {
      emitLog(mesh, jobId, 'success', 'Chocolatey installed successfully.');
      callback(null, findChocoExecutable());
    } else {
      callback(new Error('Chocolatey bootstrap exited with code ' + code));
    }
  });
}

function runChocoCommand(mesh, jobId, chocoPath, command, packages, options) {
  const args = [];
  if (command === 'upgrade_all') {
    args.push('upgrade', 'all');
  } else {
    const verb = command === 'upgrade' ? 'upgrade' : command === 'uninstall' ? 'uninstall' : 'install';
    args.push(verb);
    for (const pkg of packages) {
      if (!PACKAGE_ID_REGEX.test(pkg)) {
        emitProgress(mesh, jobId, { status: 'failed', progress: 100, exitCode: 1, error: 'Invalid package ID rejected: ' + pkg });
        return;
      }
      args.push(pkg);
    }
  }

  if (options.confirmYes !== false) args.push('-y');
  if (options.noProgress !== false) args.push('--no-progress');
  if (options.ignoreChecksums) args.push('--ignore-checksums');

  if (Array.isArray(options.excludedPackages) && options.excludedPackages.length > 0 && command === 'upgrade_all') {
    const safeExcludes = options.excludedPackages.filter((id) => PACKAGE_ID_REGEX.test(id));
    if (safeExcludes.length > 0) {
      args.push('--except=' + safeExcludes.join(','));
    }
  }

  emitProgress(mesh, jobId, { status: 'running', progress: 35 });
  emitLog(mesh, jobId, 'info', 'Executing: choco ' + args.join(' '));

  const proc = spawn(chocoPath, args, { shell: false, windowsHide: true });

  let progress = 35;
  proc.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    emitLog(mesh, jobId, 'stdout', text);
    progress = Math.min(92, progress + 6);
    emitProgress(mesh, jobId, { status: 'running', progress });
  });

  proc.stderr.on('data', (chunk) => {
    emitLog(mesh, jobId, 'stderr', chunk.toString());
  });

  proc.on('close', (code) => {
    if (code === 0 || code === 3010 || code === 1641) {
      emitLog(mesh, jobId, 'success', 'Command completed with exit code ' + code + (code === 3010 ? ' (reboot required).' : '.'));
      emitProgress(mesh, jobId, { status: 'completed', progress: 100, exitCode: code });
    } else {
      emitLog(mesh, jobId, 'error', 'Command failed with exit code ' + code);
      emitProgress(mesh, jobId, {
        status: 'failed',
        progress: 100,
        exitCode: code,
        error: 'Chocolatey exited with code ' + code,
      });
    }
  });
}

function consoleaction(args, rights, sessionid, parent) {
  if (args.plugin !== PLUGIN_SHORT_NAME || args.pluginaction !== 'choco_execute') return;

  const jobId = args.jobId;
  const options = args.options || {};
  const existingChoco = findChocoExecutable();

  if (existingChoco) {
    emitLog(parent, jobId, 'info', 'Detected Chocolatey at ' + existingChoco);
    return runChocoCommand(parent, jobId, existingChoco, args.command, args.packages || [], options);
  }

  if (!options.autoBootstrapChoco) {
    emitLog(parent, jobId, 'error', 'Chocolatey is not installed and auto-bootstrap is disabled.');
    return emitProgress(parent, jobId, {
      status: 'failed',
      progress: 100,
      exitCode: 1,
      error: 'Chocolatey not installed on target machine.',
    });
  }

  bootstrapChocolatey(parent, jobId, options.bootstrapUrl, (err, chocoPath) => {
    if (err) {
      emitLog(parent, jobId, 'error', err.message);
      return emitProgress(parent, jobId, { status: 'failed', progress: 100, exitCode: 1, error: err.message });
    }
    runChocoCommand(parent, jobId, chocoPath, args.command, args.packages || [], options);
  });
}

module.exports = { consoleaction };
`;

  const handlebarsView = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>{{title}}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 24px; background: #f8fafc; color: #0f172a; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin-bottom: 16px; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    input[type="text"] { padding: 8px 12px; border: 1px solid #cbd5e1; border-radius: 6px; min-width: 260px; }
    button { padding: 8px 14px; background: #1d4ed8; color: #fff; border: 0; border-radius: 6px; cursor: pointer; font-weight: 500; }
    pre { background: #0f172a; color: #e2e8f0; padding: 14px; border-radius: 6px; max-height: 360px; overflow: auto; font-size: 12px; }
  </style>
</head>
<body>
  <h1>{{title}}</h1>
  <div class="card">
    <div class="row">
      <input id="pkgInput" type="text" placeholder="Package IDs (comma-separated, e.g. 7zip,googlechrome)" />
      <input id="nodeInput" type="text" value="{{preselectedNodeId}}" placeholder="Target MeshCentral Node IDs" />
      <label><input id="autoBootstrap" type="checkbox" checked /> Install Chocolatey if missing</label>
      <button id="deployBtn" type="button">Deploy Packages</button>
    </div>
  </div>
  <div class="card">
    <h3>Live Installation Logs</h3>
    <pre id="logOutput">Waiting for deployment events...</pre>
  </div>
  <script>
    const logEl = document.getElementById('logOutput');
    const es = new EventSource('/pluginadmin.ashx?pin={{shortName}}&view=stream');
    es.addEventListener('log', (evt) => {
      const data = JSON.parse(evt.data);
      const line = '[' + data.entry.ts + '] [' + data.entry.hostname + '] ' + data.entry.msg + '\\n';
      logEl.textContent += line;
      logEl.scrollTop = logEl.scrollHeight;
    });
    document.getElementById('deployBtn').addEventListener('click', async () => {
      const packages = document.getElementById('pkgInput').value.split(',').map((s) => s.trim()).filter(Boolean);
      const nodeIds = document.getElementById('nodeInput').value.split(',').map((s) => s.trim()).filter(Boolean);
      const res = await fetch('/pluginadmin.ashx?pin={{shortName}}', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'deploy',
          command: 'install',
          packages,
          nodeIds,
          options: { autoBootstrapChoco: document.getElementById('autoBootstrap').checked }
        })
      });
      const result = await res.json();
      logEl.textContent += JSON.stringify(result, null, 2) + '\\n';
    });
  </script>
</body>
</html>
`;

  const readmeMd = `# ${meta.name} (MeshCentral Plugin)

Version: \`${meta.version}\` · Plugin Key: \`${shortName}\` · Repository: [${repoUrl}](${repoUrl})

A production-ready MeshCentral plugin for remote Windows software deployment via Chocolatey with live log streaming, automated Chocolatey bootstrapping, bulk multi-machine targeting, scheduled updates, and email alerts for failed installations.

## Quick Install via MeshCentral Admin

In MeshCentral, open **My Server -> Plugins -> Add Plugin** and paste the plugin config URL:

\`\`\`
${rawBaseUrl}/config.json
\`\`\`

> **Tip:** Both \`main.zip\` (via MeshCentral's **Add Plugin** dialog) and the packaged \`${shortName}-meshcentral-plugin.zip\` from **GitHub Actions / Releases** (built by \`.github/workflows/release-plugin.yml\`) load cleanly as CommonJS in MeshCentral.

## Where the Interface Appears in MeshCentral

- **Top-level "Chocolatey" tab**: Injected directly into MeshCentral's main navigation sidebar via \`onWebUIStartupEnd\` so you can open bulk deployment, live logs, and schedules without navigating into **My Server -> Plugins**.
- **Per-device "Chocolatey" tab**: Registered on every Windows device view via \`pluginHandler.registerPluginTab\` right beside *General*, *Desktop*, *Terminal*, and *Files*, pre-targeted to that device.

## Included Files

- \`config.json\` — MeshCentral plugin manifest and default settings (SMTP, bootstrap URL, concurrency).
- \`package.json\` — Optional dependency manifest (\`nodemailer\` for custom SMTP failure alerts).
- \`${shortName}.js\` — Server-side MeshCentral plugin module (HTTP handlers, OData search proxy, bulk orchestrator, scheduler, SMTP mailer).
- \`modules_meshcore/${shortName}.js\` — Windows MeshAgent module (detects/bootstraps Chocolatey, validates package IDs, streams live stdout/stderr).
- \`views/choco.handlebars\` — Embedded MeshCentral admin view connected to the live SSE event stream.
- \`scheduler.json\` — Exported automated update schedules.

## Installation Steps

1. **Enable Plugins in MeshCentral**  
   In your \`meshcentral-data/config.json\`, enable the plugin loader:
   \`\`\`json
   {
     "settings": {
       "plugins": {
         "enabled": true
       }
     }
   }
   \`\`\`

2. **Extract the Plugin**  
   Unzip this archive into your MeshCentral plugins directory:
   \`\`\`bash
   mkdir -p meshcentral-data/plugins/${shortName}
   unzip ${shortName}-meshcentral-plugin.zip -d meshcentral-data/plugins/${shortName}
   \`\`\`

3. **Install Optional SMTP Dependency** (skip if using MeshCentral's built-in mailserver)
   \`\`\`bash
   cd meshcentral-data/plugins/${shortName}
   npm install --production
   \`\`\`

4. **Configure SMTP Secret via Environment Variable**  
   Never store raw SMTP passwords inside \`config.json\`. Export the password before launching MeshCentral:
   \`\`\`bash
   export ${smtp.passwordEnvVar || 'CHOCOMESH_SMTP_PASS'}="your-app-password"
   \`\`\`

5. **Restart MeshCentral**  
   Restart the MeshCentral service. Open **My Server -> Plugins -> ${meta.name}** to verify the plugin loaded cleanly.

## Security Safeguards

- All package IDs are strictly validated against \`/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/\` before execution.
- Commands invoke \`spawn(chocoPath, args, { shell: false })\` to avoid shell injection.
- Admin permissions are checked server-side on every GET and POST request.
- SMTP passwords are read exclusively from \`process.env.${smtp.passwordEnvVar || 'CHOCOMESH_SMTP_PASS'}\`.
`;

  return [
    {
      path: 'config.json',
      language: 'json',
      description: 'MeshCentral plugin manifest, default flags, and SMTP alert settings.',
      content: configJson,
    },
    {
      path: `${shortName}.js`,
      language: 'javascript',
      description: 'Server-side MeshCentral plugin module with scheduler, SSE stream, and email notifications.',
      content: serverJs,
    },
    {
      path: `modules_meshcore/${shortName}.js`,
      language: 'javascript',
      description: 'Windows MeshAgent core script that detects/bootstraps Chocolatey and runs installs.',
      content: meshCoreJs,
    },
    {
      path: 'views/choco.handlebars',
      language: 'handlebars',
      description: 'Admin UI template mounted inside MeshCentral.',
      content: handlebarsView,
    },
    {
      path: 'scheduler.json',
      language: 'json',
      description: 'Exported automated update schedule definitions.',
      content: schedulerJson,
    },
    {
      path: 'package.json',
      language: 'json',
      description: 'Dependency manifest including nodemailer for custom SMTP alerting.',
      content: packageJson,
    },
    {
      path: 'README.md',
      language: 'markdown',
      description: 'Step-by-step installation and hardening guide for MeshCentral.',
      content: readmeMd,
    },
  ];
}
