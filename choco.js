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
    logDebug('v1.2.0 initialized');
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
    const rawNodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId.slice(0, 128) : '';
    const isEmbed = req.query.embed === '1';
    return res.render(obj.VIEWS + 'choco', {
      layout: false,
      title: "Chocolatey Software Deploy",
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
        pluginHandler['choco'].chocoHideTab();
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
    var query = '/pluginadmin.ashx?pin=choco&embed=1';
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
        pluginHandler['choco'].chocoOpenTab();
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
          pluginHandler['choco'].chocoHideTab();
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
        pluginHandler['choco'].chocoOpenTab();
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

