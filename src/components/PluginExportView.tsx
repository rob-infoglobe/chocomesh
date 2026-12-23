import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
} from 'lucide-react';
import { generatePluginFiles } from '../lib/pluginGenerator';
import {
  PluginMetadataConfig,
  SmtpConfig,
  UpdateSchedule,
} from '../types';

interface PluginExportViewProps {
  meta: PluginMetadataConfig;
  onChangeMeta: (next: PluginMetadataConfig) => void;
  schedules: UpdateSchedule[];
  smtp: SmtpConfig;
  onDownloadZip: () => void;
  downloading: boolean;
}

export function PluginExportView({
  meta,
  onChangeMeta,
  schedules,
  smtp,
  onDownloadZip,
  downloading,
}: PluginExportViewProps) {
  const files = useMemo(
    () => generatePluginFiles(meta, schedules, smtp),
    [meta, schedules, smtp]
  );
  const [selectedPath, setSelectedPath] = useState<string>(files[0]?.path || 'config.json');
  const [copied, setCopied] = useState(false);

  const activeFile = files.find((f) => f.path === selectedPath) || files[0];

  function handleCopy() {
    if (!activeFile) return;
    navigator.clipboard.writeText(activeFile.content).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            MeshCentral Plugin Package
          </h1>
          <p className="text-sm text-slate-600 max-w-2xl">
            Customize manifest settings, inspect every generated source file, and download a ready-to-install ZIP archive for your <span className="font-mono text-xs">meshcentral-data/plugins/</span> folder. Your schedules and SMTP settings are bundled automatically.
          </p>
        </div>
        <button
          type="button"
          disabled={downloading}
          onClick={onDownloadZip}
          className="h-10 px-4 inline-flex items-center gap-2 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:bg-slate-400 whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Download className="w-4 h-4" />
          {downloading ? 'Packaging ZIP...' : 'Download Plugin ZIP'}
        </button>
      </div>

      {/* Manifest Customizer */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-4">
        <label className="block space-y-1.5 md:col-span-2">
          <span className="text-xs font-medium text-slate-700">Plugin display name</span>
          <input
            type="text"
            value={meta.name}
            onChange={(e) => onChangeMeta({ ...meta, name: e.target.value })}
            className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Short key (folder name)</span>
          <input
            type="text"
            value={meta.shortName}
            onChange={(e) =>
              onChangeMeta({
                ...meta,
                shortName: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''),
              })
            }
            className="w-full h-10 px-3 text-sm font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Version</span>
          <input
            type="text"
            value={meta.version}
            onChange={(e) => onChangeMeta({ ...meta, version: e.target.value })}
            className="w-full h-10 px-3 text-sm font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </label>

        <label className="block space-y-1.5 md:col-span-2">
          <span className="text-xs font-medium text-slate-700">GitHub repository URL</span>
          <input
            type="url"
            value={meta.homepage}
            onChange={(e) => onChangeMeta({ ...meta, homepage: e.target.value })}
            placeholder="https://github.com/rob-infoglobe/chocomesh"
            className="w-full h-10 px-3 text-sm font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </label>

        <label className="block space-y-1.5 md:col-span-2">
          <span className="text-xs font-medium text-slate-700">Author / Organization</span>
          <input
            type="text"
            value={meta.author}
            onChange={(e) => onChangeMeta({ ...meta, author: e.target.value })}
            className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </label>

        <label className="block space-y-1.5 md:col-span-2">
          <span className="text-xs font-medium text-slate-700">Chocolatey bootstrap script URL</span>
          <input
            type="url"
            value={meta.bootstrapUrl}
            onChange={(e) => onChangeMeta({ ...meta, bootstrapUrl: e.target.value })}
            className="w-full h-10 px-3 text-sm font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Max concurrent installs</span>
          <input
            type="number"
            min={1}
            max={50}
            value={meta.maxConcurrent}
            onChange={(e) =>
              onChangeMeta({
                ...meta,
                maxConcurrent: Math.max(1, Math.min(50, Number(e.target.value) || 5)),
              })
            }
            className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Log retention (days)</span>
          <input
            type="number"
            min={7}
            max={365}
            value={meta.logRetentionDays}
            onChange={(e) =>
              onChangeMeta({
                ...meta,
                logRetentionDays: Math.max(7, Number(e.target.value) || 30),
              })
            }
            className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </label>
      </section>

      {/* File Explorer + Code Viewer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <nav
          aria-label="Generated plugin files"
          className="lg:col-span-4 xl:col-span-3 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
        >
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-xs font-semibold text-slate-900">
              Bundle Contents ({files.length} files)
            </h2>
          </div>
          <div className="divide-y divide-slate-100 flex-1">
            {files.map((file) => {
              const active = file.path === activeFile?.path;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelectedPath(file.path)}
                  className={`w-full px-4 py-3 text-left transition-colors ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2 font-mono text-xs font-medium truncate">
                    <FileCode2
                      className={`w-3.5 h-3.5 shrink-0 ${
                        active ? 'text-blue-400' : 'text-slate-400'
                      }`}
                    />
                    <span className="truncate">{file.path}</span>
                  </div>
                  <p
                    className={`text-xs mt-1 line-clamp-2 ${
                      active ? 'text-slate-300' : 'text-slate-500'
                    }`}
                  >
                    {file.description}
                  </p>
                </button>
              );
            })}
          </div>
        </nav>

        <section className="lg:col-span-8 xl:col-span-9 rounded-xl overflow-hidden border border-slate-800 bg-slate-900 flex flex-col min-w-0">
          <div className="px-4 py-2.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <span className="font-mono text-xs font-medium text-white truncate block">
                {activeFile?.path}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs text-slate-200 bg-slate-800 rounded hover:bg-slate-700 whitespace-nowrap shrink-0"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  Copy file
                </>
              )}
            </button>
          </div>
          <pre className="terminal-scroll flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-200 max-h-[560px]">
            <code>{activeFile?.content}</code>
          </pre>
        </section>
      </div>
    </div>
  );
}
