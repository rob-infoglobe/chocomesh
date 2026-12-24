/**
 * MeshAgent Core Module: Chocolatey Software Deploy (choco)
 * Runs directly on managed Windows endpoints inside MeshAgent (Duktape ES5 runtime).
 *
 * Execution model:
 * - Written in pure ES5 for full MeshAgent Duktape compatibility (no arrow functions/destructuring)
 * - Detects choco.exe under ProgramData or on PATH via where.exe
 * - Auto-installs Chocolatey securely via TLS 1.2 PowerShell bootstrap if missing
 * - Validates every package ID against strict allowlist regex before execution
 * - Streams stdout/stderr output and progress back to MeshCentral in real time
 */
'use strict';

var PLUGIN_SHORT_NAME = "choco";
var CHOCO_FALLBACK_PATH = 'C:\\ProgramData\\chocolatey\\bin\\choco.exe';
var PACKAGE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function getSender(parent) {
  if (parent && typeof parent.SendCommand === 'function') return parent;
  try {
    var agent = require('MeshAgent');
    if (agent && typeof agent.SendCommand === 'function') return agent;
  } catch (e) {}
  return null;
}

function sendMsg(parent, payload) {
  var sender = getSender(parent);
  if (!sender) return;
  try {
    sender.SendCommand(payload);
  } catch (e) {}
}

function emitLog(parent, jobId, level, message) {
  var text = String(message || '').trim();
  if (!text) return;
  sendMsg(parent, {
    action: 'plugin',
    plugin: PLUGIN_SHORT_NAME,
    pluginaction: 'choco_log',
    jobId: jobId,
    level: level,
    message: text
  });
}

function emitProgress(parent, jobId, status, progress, exitCode, error) {
  var msg = {
    action: 'plugin',
    plugin: PLUGIN_SHORT_NAME,
    pluginaction: 'choco_progress',
    jobId: jobId,
    status: status,
    progress: progress
  };
  if (exitCode !== undefined && exitCode !== null) msg.exitCode = exitCode;
  if (error) msg.error = String(error);
  sendMsg(parent, msg);
}

function findChocoSync() {
  try {
    var fs = require('fs');
    if (fs.existsSync(CHOCO_FALLBACK_PATH)) return CHOCO_FALLBACK_PATH;
    if (typeof process !== 'undefined' && process.env && process.env.ALLUSERSPROFILE) {
      var candidate = process.env.ALLUSERSPROFILE + '\\chocolatey\\bin\\choco.exe';
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch (e) {}
  return null;
}

function findChocoExecutable(callback) {
  var syncPath = findChocoSync();
  if (syncPath) return callback(syncPath);
  try {
    var cp = require('child_process');
    var proc = cp.execFile('where.exe', ['choco'], { windowsHide: true }, function (err, stdout) {
      if (!err && stdout) {
        var first = String(stdout).split(/\r?\n/)[0].trim();
        if (first) return callback(first);
      }
      callback(null);
    });
    if (!proc) callback(null);
  } catch (e) {
    callback(null);
  }
}

function runProcess(parent, jobId, cmd, args, onClose) {
  var cp = require('child_process');
  var progress = 35;
  var proc;
  try {
    if (typeof cp.spawn === 'function') {
      proc = cp.spawn(cmd, args, { shell: false, windowsHide: true });
      if (proc.stdout && typeof proc.stdout.on === 'function') {
        proc.stdout.on('data', function (chunk) {
          emitLog(parent, jobId, 'stdout', chunk.toString());
          progress = Math.min(92, progress + 6);
          emitProgress(parent, jobId, 'running', progress);
        });
      }
      if (proc.stderr && typeof proc.stderr.on === 'function') {
        proc.stderr.on('data', function (chunk) {
          emitLog(parent, jobId, 'stderr', chunk.toString());
        });
      }
      proc.on('error', function (err) {
        onClose(-1, err ? err.message : 'Process spawn error');
      });
      proc.on('close', function (code) {
        onClose(typeof code === 'number' ? code : -1, null);
      });
      return;
    }
  } catch (e) {}

  try {
    cp.execFile(cmd, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, function (err, stdout, stderr) {
      if (stdout) emitLog(parent, jobId, 'stdout', stdout.toString());
      if (stderr) emitLog(parent, jobId, 'stderr', stderr.toString());
      if (err) {
        var code = typeof err.code === 'number' ? err.code : 1;
        return onClose(code, err.message);
      }
      onClose(0, null);
    });
  } catch (e2) {
    onClose(-1, e2 ? e2.message : 'Unable to execute command');
  }
}

function bootstrapChocolatey(parent, jobId, bootstrapUrl, callback) {
  var safeUrl =
    typeof bootstrapUrl === 'string' && bootstrapUrl.indexOf('https://community.chocolatey.org/') === 0
      ? bootstrapUrl
      : 'https://community.chocolatey.org/install.ps1';

  emitProgress(parent, jobId, 'bootstrapping', 12);
  emitLog(parent, jobId, 'warn', 'Chocolatey not detected. Bootstrapping from ' + safeUrl + ' ...');

  var psScript =
    'Set-ExecutionPolicy Bypass -Scope Process -Force; ' +
    '[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072; ' +
    "iex ((New-Object System.Net.WebClient).DownloadString('" + safeUrl + "'))";

  runProcess(
    parent,
    jobId,
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    function (code, errMsg) {
      if (code === 0) {
        findChocoExecutable(function (found) {
          if (found) {
            emitLog(parent, jobId, 'success', 'Chocolatey installed at ' + found);
            callback(null, found);
          } else {
            callback(new Error('Chocolatey bootstrap finished but choco.exe was not found.'));
          }
        });
      } else {
        callback(new Error(errMsg || ('Chocolatey bootstrap exited with code ' + code)));
      }
    }
  );
}

function runChocoCommand(parent, jobId, chocoPath, command, packages, options) {
  var args = [];
  var i;
  if (command === 'upgrade_all') {
    args.push('upgrade', 'all');
  } else {
    var verb = command === 'upgrade' ? 'upgrade' : (command === 'uninstall' ? 'uninstall' : 'install');
    args.push(verb);
    for (i = 0; i < packages.length; i++) {
      var pkg = String(packages[i] || '').trim();
      if (!PACKAGE_ID_REGEX.test(pkg)) {
        emitProgress(parent, jobId, 'failed', 100, 1, 'Invalid package ID rejected: ' + pkg);
        return;
      }
      args.push(pkg);
    }
  }

  if (options.confirmYes !== false) args.push('-y');
  if (options.noProgress !== false) args.push('--no-progress');
  if (options.ignoreChecksums) args.push('--ignore-checksums');

  if (command === 'upgrade_all' && options.excludedPackages && options.excludedPackages.length > 0) {
    var safeExcludes = [];
    for (i = 0; i < options.excludedPackages.length; i++) {
      var ex = String(options.excludedPackages[i] || '').trim();
      if (PACKAGE_ID_REGEX.test(ex)) safeExcludes.push(ex);
    }
    if (safeExcludes.length > 0) args.push('--except=' + safeExcludes.join(','));
  }

  emitProgress(parent, jobId, 'running', 35);
  emitLog(parent, jobId, 'info', 'Executing as SYSTEM: "' + chocoPath + '" ' + args.join(' '));

  runProcess(parent, jobId, chocoPath, args, function (code, errMsg) {
    if (code === 0 || code === 3010 || code === 1641) {
      emitLog(parent, jobId, 'success', 'Command completed with exit code ' + code + (code === 3010 ? ' (reboot required).' : '.'));
      emitProgress(parent, jobId, 'completed', 100, code, null);
    } else {
      var msg = errMsg || ('Chocolatey exited with code ' + code);
      emitLog(parent, jobId, 'error', msg);
      emitProgress(parent, jobId, 'failed', 100, code, msg);
    }
  });
}

function consoleaction(args, rights, sessionid, parent) {
  if (!args || args.plugin !== PLUGIN_SHORT_NAME || args.pluginaction !== 'choco_execute') return;

  var jobId = args.jobId;
  var options = args.options || {};
  var packages = args.packages || [];

  findChocoExecutable(function (existingChoco) {
    if (existingChoco) {
      emitLog(parent, jobId, 'info', 'Detected Chocolatey at ' + existingChoco);
      return runChocoCommand(parent, jobId, existingChoco, args.command, packages, options);
    }

    if (!options.autoBootstrapChoco) {
      emitLog(parent, jobId, 'error', 'Chocolatey is not installed and auto-bootstrap is disabled.');
      return emitProgress(parent, jobId, 'failed', 100, 1, 'Chocolatey not installed on target machine.');
    }

    bootstrapChocolatey(parent, jobId, options.bootstrapUrl, function (err, chocoPath) {
      if (err) {
        emitLog(parent, jobId, 'error', err.message);
        return emitProgress(parent, jobId, 'failed', 100, 1, err.message);
      }
      runChocoCommand(parent, jobId, chocoPath, args.command, packages, options);
    });
  });
}

module.exports = { consoleaction: consoleaction };
