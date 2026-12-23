/**
 * MeshCentral Plugin: Chocolatey Software Deploy (choco)
 * Version: 1.2.0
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
  obj.meshServer = parent.parent;
  obj.VIEWS = __dirname + '/views/';
  obj.dataDir = path.join(obj.meshServer.datapath || __dirname, 'plugins', PLUGIN_SHORT_NAME + '-data');
  obj.configPath = path.join(__dirname, 'config.json');
  obj.schedulesPath = path.join(obj.dataDir, 'scheduler.json');
  obj.jobs = new Map();
  obj.sseClients = new Set();
  obj.schedulerTimer = null;
  obj.lastMinuteStamp = '';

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
    if ((user.siteadmin & 0xFFFFFFFF) === 0xFFFFFFFF) return true;
    const settings = loadSettings();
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
    const bodyText = lines.join('\n');

    // Prefer MeshCentral's built-in mailserver if configured and selected
    if (smtp.useMeshCentralMail && obj.meshServer.mailserver && typeof obj.meshServer.mailserver.sendMail === 'function') {
      try {
        await obj.meshServer.mailserver.sendMail(smtp.recipients.join(','), subject, bodyText, null);
        return;
      } catch (err) {
        obj.meshServer.debug('plugin', PLUGIN_SHORT_NAME + ' native mailserver failed: ' + err.message);
      }
    }

    // Fallback to nodemailer with password sourced strictly from environment variable
    let nodemailer;
    try {
      nodemailer = require('nodemailer');
    } catch (err) {
      obj.meshServer.debug('plugin', PLUGIN_SHORT_NAME + ' nodemailer not installed; skipping SMTP alert');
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
        obj.meshServer.debug('plugin', PLUGIN_SHORT_NAME + ' email alert error: ' + err.message);
      });
    }
  }

  // Receive real-time events emitted by modules_meshcore/choco.js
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
        obj.meshServer.debug('plugin', PLUGIN_SHORT_NAME + ' schedule error: ' + err.message);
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
    obj.schedulerTimer = setInterval(runSchedulerTick, 30000);
    obj.meshServer.debug('plugin', PLUGIN_SHORT_NAME + ' v1.2.0 initialized');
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
      res.write('event: connected\ndata: {}\n\n');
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
    return res.render(obj.VIEWS + 'choco', {
      title: "Chocolatey Software Deploy",
      shortName: PLUGIN_SHORT_NAME,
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

  return obj;
};

