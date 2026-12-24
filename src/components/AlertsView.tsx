import { useState } from 'react';
import {
  Mail,
  Send,
} from 'lucide-react';
import { EmailAlertRecord, SmtpConfig } from '../types';

interface AlertsViewProps {
  smtp: SmtpConfig;
  onChangeSmtp: (next: SmtpConfig) => void;
  alerts: EmailAlertRecord[];
  onSendPreviewAlert: () => void;
}

export function AlertsView({
  smtp,
  onChangeSmtp,
  alerts,
  onSendPreviewAlert,
}: AlertsViewProps) {
  const [recipientsInput, setRecipientsInput] = useState(smtp.recipients.join(', '));
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(
    alerts[0]?.id || null
  );
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const selectedAlert =
    alerts.find((a) => a.id === selectedAlertId) || alerts[0] || null;

  function applyRecipients(raw: string) {
    setRecipientsInput(raw);
    const list = raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.includes('@'));
    onChangeSmtp({ ...smtp, recipients: list });
  }

  function handleSaveToast() {
    setSavedMessage('Settings saved and synced to plugin export.');
    setTimeout(() => setSavedMessage(null), 2200);
  }

  const samplePreviewText = [
    `Subject: ${smtp.subjectPrefix} install failed on 1 endpoint(s) — job-sample`,
    `From: ${smtp.fromAddress}`,
    `To: ${smtp.recipients.join(', ') || 'it-ops@company.example'}`,
    `Transport: ${
      smtp.useMeshCentralMail
        ? 'MeshCentral built-in mailserver'
        : `${smtp.host}:${smtp.port} (${smtp.secureMode.toUpperCase()})`
    }`,
    '',
    'MeshCentral Chocolatey Deployment Failure Report',
    '------------------------------------------------',
    'Job ID: job-sample',
    'Packages: googlechrome, 7zip',
    '',
    'Failed Endpoints:',
    '  - OPS-KIOSK-02 (exit 1603): SHA256 checksum verification failed for 7zip.',
    '',
    `Log Tail (last ${smtp.includeLogTailLines} lines):`,
    '[17:42:08] [OPS-KIOSK-02] Executing: choco install 7zip -y --no-progress',
    '[17:42:11] [OPS-KIOSK-02] ERROR: Checksums do not match for 7zip 24.9.0.',
  ].join('\n');

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#262f3f]">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-100">
            Failure Email Notifications
          </h1>
          <p className="text-sm text-slate-400 max-w-2xl">
            Configure SMTP alerting for failed remote installations. Passwords are read exclusively from a server environment variable inside the MeshCentral plugin—never stored in plaintext config files.
          </p>
        </div>
        <button
          type="button"
          onClick={onSendPreviewAlert}
          className="h-10 px-4 inline-flex items-center gap-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Send className="w-4 h-4" />
          Generate test alert
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section className="xl:col-span-6 bg-[#141923] border border-[#262f3f] rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">
              SMTP & Trigger Policy
            </h2>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={smtp.enabled}
                onChange={(e) => onChangeSmtp({ ...smtp, enabled: e.target.checked })}
                className="h-4 w-4 rounded border-slate-600 bg-[#0d1117] text-blue-600"
              />
              <span className="font-medium text-slate-200">Alerts enabled</span>
            </label>
          </div>

          <label className="flex items-start gap-2.5 text-sm cursor-pointer bg-[#0d1117] border border-[#262f3f] rounded-lg p-3">
            <input
              type="checkbox"
              checked={smtp.useMeshCentralMail}
              onChange={(e) =>
                onChangeSmtp({ ...smtp, useMeshCentralMail: e.target.checked })
              }
              className="mt-1 h-4 w-4 rounded border-slate-600 bg-[#0d1117] text-blue-600"
            />
            <span>
              <span className="font-medium text-slate-100 block">
                Use MeshCentral built-in mailserver first
              </span>
              <span className="text-xs text-slate-400">
                Delegates to MeshCentral&apos;s existing SMTP setup in config.json before falling back to custom nodemailer settings below.
              </span>
            </span>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="block space-y-1.5 sm:col-span-2">
              <span className="text-xs font-medium text-slate-300">SMTP Host</span>
              <input
                type="text"
                value={smtp.host}
                onChange={(e) => onChangeSmtp({ ...smtp, host: e.target.value })}
                className="w-full h-10 px-3 text-sm font-mono bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Port</span>
              <input
                type="number"
                value={smtp.port}
                onChange={(e) =>
                  onChangeSmtp({ ...smtp, port: Number(e.target.value) || 587 })
                }
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Encryption</span>
              <select
                value={smtp.secureMode}
                onChange={(e) =>
                  onChangeSmtp({
                    ...smtp,
                    secureMode: e.target.value as SmtpConfig['secureMode'],
                  })
                }
                className="w-full h-10 px-3 text-sm bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                <option value="starttls">STARTTLS (587)</option>
                <option value="tls">Implicit TLS (465)</option>
                <option value="none">Plain (internal relay)</option>
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Password env var name</span>
              <input
                type="text"
                value={smtp.passwordEnvVar}
                onChange={(e) =>
                  onChangeSmtp({
                    ...smtp,
                    passwordEnvVar: e.target.value.replace(/[^A-Z0-9_]/gi, '').toUpperCase(),
                  })
                }
                className="w-full h-10 px-3 text-sm font-mono bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">SMTP username</span>
              <input
                type="text"
                value={smtp.username}
                onChange={(e) => onChangeSmtp({ ...smtp, username: e.target.value })}
                className="w-full h-10 px-3 text-sm bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">From address</span>
              <input
                type="email"
                value={smtp.fromAddress}
                onChange={(e) => onChangeSmtp({ ...smtp, fromAddress: e.target.value })}
                className="w-full h-10 px-3 text-sm bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-300">
              Recipient addresses (comma-separated)
            </span>
            <input
              type="text"
              value={recipientsInput}
              onChange={(e) => applyRecipients(e.target.value)}
              placeholder="it-ops@company.example, oncall@company.example"
              className="w-full h-10 px-3 text-sm bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Delivery mode</span>
              <select
                value={smtp.triggerMode}
                onChange={(e) =>
                  onChangeSmtp({
                    ...smtp,
                    triggerMode: e.target.value as SmtpConfig['triggerMode'],
                  })
                }
                className="w-full h-10 px-3 text-sm bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                <option value="immediate">Immediate</option>
                <option value="digest">Job digest</option>
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Min failed hosts</span>
              <input
                type="number"
                min={1}
                max={20}
                value={smtp.minFailedMachines}
                onChange={(e) =>
                  onChangeSmtp({
                    ...smtp,
                    minFailedMachines: Math.max(1, Number(e.target.value) || 1),
                  })
                }
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Log tail lines</span>
              <input
                type="number"
                min={5}
                max={100}
                value={smtp.includeLogTailLines}
                onChange={(e) =>
                  onChangeSmtp({
                    ...smtp,
                    includeLogTailLines: Math.max(5, Math.min(100, Number(e.target.value) || 25)),
                  })
                }
                className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-[#1f2735]">
            <span className="text-xs text-emerald-400 font-medium">
              {savedMessage || ''}
            </span>
            <button
              type="button"
              onClick={handleSaveToast}
              className="h-9 px-4 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700"
            >
              Sync to plugin config
            </button>
          </div>
        </section>

        <div className="xl:col-span-6 space-y-5">
          <section className="rounded-xl overflow-hidden border border-[#262f3f] bg-[#090d14]">
            <div className="px-4 py-2.5 bg-[#111622] border-b border-[#262f3f] flex items-center justify-between">
              <span className="text-xs font-medium text-slate-100 flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-blue-400" />
                {selectedAlert ? `Alert Preview (${selectedAlert.jobId})` : 'Sample Alert Payload'}
              </span>
              <span className="text-xs text-slate-400 font-mono">text/plain</span>
            </div>
            <pre className="terminal-scroll p-4 text-xs font-mono leading-relaxed text-slate-200 whitespace-pre-wrap overflow-x-auto max-h-80">
              {selectedAlert ? selectedAlert.bodyPreview : samplePreviewText}
            </pre>
          </section>

          <section className="bg-[#141923] border border-[#262f3f] rounded-xl overflow-hidden">
            <div className="px-4 py-3 bg-[#161c27] border-b border-[#262f3f] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">
                Triggered Alert Queue
              </h2>
              <span className="text-xs font-mono text-slate-400 tabular-nums">
                {alerts.length} recorded
              </span>
            </div>
            {alerts.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-slate-500">
                Run a deployment that includes OPS-KIOSK-02 (or disable auto-bootstrap on a missing host) to capture a real failure alert here.
              </div>
            ) : (
              <div className="divide-y divide-[#1f2735] max-h-72 overflow-y-auto">
                {alerts.map((alert) => {
                  const isSelected = selectedAlert?.id === alert.id;
                  return (
                    <button
                      key={alert.id}
                      type="button"
                      onClick={() => setSelectedAlertId(alert.id)}
                      className={`w-full px-4 py-3 text-left transition-colors ${
                        isSelected ? 'bg-blue-600/20' : 'hover:bg-[#1a2232]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-100 truncate">
                          {alert.subject}
                        </span>
                        <span className="text-xs font-mono text-slate-400 shrink-0 tabular-nums">
                          {alert.timestamp}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        To: {alert.recipients.join(', ')}
                        <span aria-hidden="true" className="mx-1.5">·</span>
                        Hosts: {alert.failedMachines.join(', ')}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
