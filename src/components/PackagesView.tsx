import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Folder,
  Minus,
  Monitor,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  CURATED_PACKAGES,
  PACKAGE_CATEGORIES,
  formatDownloads,
} from '../data/catalog';
import {
  ChocoPackage,
  DeployOptions,
  EndpointMachine,
  PopularPackageRecord,
} from '../types';

interface PackagesViewProps {
  endpoints: EndpointMachine[];
  popularPackages: PopularPackageRecord[];
  selectedPackages: ChocoPackage[];
  onTogglePackage: (pkg: ChocoPackage) => void;
  onAddCustomPackage: (id: string) => void;
  selectedMachineIds: string[];
  onToggleMachine: (id: string) => void;
  onSelectAllOnline: () => void;
  onSelectMissingChoco: () => void;
  onClearMachines: () => void;
  onClearPackages: () => void;
  options: DeployOptions;
  onChangeOptions: (next: DeployOptions) => void;
  onLaunchDeploy: (action: 'install' | 'upgrade' | 'uninstall') => void;
  isDeploying: boolean;
  deployError: string | null;
}

export function PackagesView({
  endpoints,
  popularPackages,
  selectedPackages,
  onTogglePackage,
  onAddCustomPackage,
  selectedMachineIds,
  onToggleMachine,
  onSelectAllOnline,
  onSelectMissingChoco,
  onClearMachines,
  onClearPackages,
  options,
  onChangeOptions,
  onLaunchDeploy,
  isDeploying,
  deployError,
}: PackagesViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [packages, setPackages] = useState<ChocoPackage[]>(CURATED_PACKAGES);
  const [feedSource, setFeedSource] = useState<'live' | 'catalog'>('catalog');
  const [feedError, setFeedError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [action, setAction] = useState<'install' | 'upgrade' | 'uninstall'>('install');
  const [groupFilter, setGroupFilter] = useState<string>('All Groups');
  const [nodeSearch, setNodeSearch] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [customId, setCustomId] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const handle = setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          q: searchQuery.trim(),
          category,
        });
        const res = await fetch(`/api/choco/search?${params.toString()}`);
        if (!res.ok) throw new Error('Search failed');
        const data = await res.json();
        if (!cancelled) {
          setPackages(Array.isArray(data.packages) ? data.packages : []);
          setFeedSource(data.source === 'live' ? 'live' : 'catalog');
          setFeedError(typeof data.error === 'string' ? data.error : null);
        }
      } catch {
        if (!cancelled) {
          const q = searchQuery.trim().toLowerCase();
          setPackages(
            CURATED_PACKAGES.filter((pkg) => {
              const catOk = category === 'All' || pkg.category === category;
              const qOk =
                !q ||
                pkg.id.toLowerCase().includes(q) ||
                pkg.title.toLowerCase().includes(q);
              return catOk && qOk;
            })
          );
          setFeedSource('catalog');
          setFeedError('Unable to reach community.chocolatey.org');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 240);

    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [searchQuery, category]);

  const groups = useMemo(() => {
    const unique = Array.from(new Set(endpoints.map((e) => e.group)));
    return ['All Groups', ...unique];
  }, [endpoints]);

  const visibleEndpoints = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return endpoints.filter((e) => {
      if (groupFilter !== 'All Groups' && e.group !== groupFilter) return false;
      if (!q) return true;
      return (
        e.hostname.toLowerCase().includes(q) ||
        e.group.toLowerCase().includes(q) ||
        e.os.toLowerCase().includes(q) ||
        e.ip.toLowerCase().includes(q)
      );
    });
  }, [endpoints, groupFilter, nodeSearch]);

  const groupedEndpoints = useMemo(() => {
    const map = new Map<string, EndpointMachine[]>();
    for (const machine of visibleEndpoints) {
      const list = map.get(machine.group) || [];
      list.push(machine);
      map.set(machine.group, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [visibleEndpoints]);

  function toggleGroupExpand(group: string) {
    setExpandedGroups((prev) => ({ ...prev, [group]: !prev[group] }));
  }

  function toggleGroupSelection(groupMachines: EndpointMachine[]) {
    const onlineMachines = groupMachines.filter((m) => m.online);
    if (onlineMachines.length === 0) return;
    const allSelected = onlineMachines.every((m) => selectedMachineIds.includes(m.id));
    for (const machine of onlineMachines) {
      const isSelected = selectedMachineIds.includes(machine.id);
      if (allSelected && isSelected) {
        onToggleMachine(machine.id);
      } else if (!allSelected && !isSelected) {
        onToggleMachine(machine.id);
      }
    }
  }

  const selectedPkgSet = useMemo(
    () => new Set(selectedPackages.map((p) => p.id)),
    [selectedPackages]
  );

  const selectedMissingCount = useMemo(
    () =>
      endpoints.filter(
        (m) => selectedMachineIds.includes(m.id) && !m.chocoInstalled
      ).length,
    [endpoints, selectedMachineIds]
  );

  const popularById = useMemo(() => {
    const map = new Map<string, PopularPackageRecord>();
    for (const p of popularPackages) {
      map.set(p.id.toLowerCase(), p);
    }
    return map;
  }, [popularPackages]);

  const displayedPackages = useMemo(() => {
    const q = searchQuery.trim();
    if (q || category !== 'All') return packages;
    const pkgMap = new Map(packages.map((p) => [p.id.toLowerCase(), p]));
    const seen = new Set<string>();
    const merged: ChocoPackage[] = [];
    for (const pop of popularPackages.slice(0, 10)) {
      const key = pop.id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const match = pkgMap.get(key) || CURATED_PACKAGES.find((c) => c.id.toLowerCase() === key);
      if (match) {
        merged.push(match);
      } else {
        merged.push({
          id: pop.id,
          title: pop.title || pop.id,
          version: 'latest',
          summary: 'Installed via ChocoMesh — kept in Popular Packages (up to 10).',
          authors: 'Popular Package',
          downloads: 0,
          category: 'Popular',
          source: 'catalog',
        });
      }
    }
    for (const pkg of packages) {
      const key = pkg.id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(pkg);
    }
    return merged;
  }, [packages, popularPackages, searchQuery, category]);

  const onlineCount = endpoints.filter((e) => e.online).length;
  const missingChocoCount = endpoints.filter((e) => e.online && !e.chocoInstalled).length;
  const canLaunch =
    selectedMachineIds.length > 0 &&
    (selectedPackages.length > 0 || options.upgradeOutdated) &&
    !isDeploying;

  function handleCustomSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = customId.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(cleaned)) {
      setCustomError('Use letters, numbers, dots, hyphens, or underscores only.');
      return;
    }
    setCustomError(null);
    onAddCustomPackage(cleaned);
    setCustomId('');
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-[#262f3f]">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-100">
            Search & Bulk Deploy Packages
          </h1>
          <p className="text-sm text-slate-400 max-w-2xl">
            Select Chocolatey packages and target Windows endpoints to run silent remote installs. Machines without Chocolatey are bootstrapped automatically when enabled.
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs text-slate-400 tabular-nums shrink-0">
          <span>
            <strong className="font-semibold text-slate-100">{onlineCount}</strong> online
          </span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span>
            <strong className="font-semibold text-amber-400">{missingChocoCount}</strong> need Chocolatey
          </span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span className={feedSource === 'live' ? 'text-emerald-400 font-medium' : feedError ? 'text-amber-400 font-medium' : ''}>
            {loading
              ? 'Searching Chocolatey...'
              : feedSource === 'live'
                ? 'Live · community.chocolatey.org'
                : feedError
                  ? 'Offline catalog fallback'
                  : 'Curated catalog'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Package Catalog & Deployment Options */}
        <div className="xl:col-span-6 space-y-5">
          <section className="bg-[#141923] border border-[#262f3f] rounded-xl overflow-hidden">
          <div className="p-4 border-b border-[#262f3f] space-y-3 bg-[#161c27]">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search Chocolatey packages (e.g. chrome, vscode, 7zip)"
                  className="w-full h-10 pl-9 pr-9 text-sm bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
                {loading && (
                  <RefreshCw className="w-3.5 h-3.5 text-blue-400 animate-spin absolute right-8 top-1/2 -translate-y-1/2 pointer-events-none" />
                )}
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear package search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-200"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <form onSubmit={handleCustomSubmit} className="flex gap-2 shrink-0">
                <input
                  type="text"
                  value={customId}
                  onChange={(e) => {
                    setCustomId(e.target.value);
                    if (customError) setCustomError(null);
                  }}
                  placeholder="Custom ID"
                  aria-label="Add custom Chocolatey package ID"
                  className="w-32 h-10 px-3 text-sm font-mono bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="h-10 px-3 inline-flex items-center gap-1.5 text-sm font-medium text-slate-200 bg-[#1c2330] border border-[#334155] rounded-lg hover:bg-[#263042] whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  Add
                </button>
              </form>
            </div>
            {customError && (
              <p className="text-xs text-red-400">{customError}</p>
            )}

            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              {PACKAGE_CATEGORIES.map((cat) => {
                const active = category === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-400 hover:bg-[#1f2735] hover:text-slate-100'
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#262f3f] bg-[#1a2130] text-xs font-medium text-slate-400">
                  <th className="w-10 px-4 py-2.5">
                    <span className="sr-only">Select</span>
                  </th>
                  <th className="px-2 py-2.5">Package</th>
                  <th className="px-3 py-2.5">Version</th>
                  <th className="px-4 py-2.5 text-right">Downloads</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1f2735] text-sm">
                {loading && packages.length === 0 ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <tr key={i} className="animate-pulse">
                      <td className="px-4 py-3.5"><div className="w-4 h-4 bg-slate-700 rounded" /></td>
                      <td className="px-2 py-3.5"><div className="h-4 w-48 bg-slate-700 rounded" /></td>
                      <td className="px-3 py-3.5"><div className="h-4 w-16 bg-slate-700 rounded" /></td>
                      <td className="px-4 py-3.5"><div className="h-4 w-12 bg-slate-700 rounded ml-auto" /></td>
                    </tr>
                  ))
                ) : displayedPackages.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-12 text-center">
                      <p className="text-sm font-medium text-slate-200">
                        {feedSource === 'live' && searchQuery.trim()
                          ? `No live packages matched "${searchQuery.trim()}"`
                          : 'No matching packages found'}
                      </p>
                      <p className="text-xs text-slate-400 mt-1">
                        Try another search term or add any Chocolatey package ID directly above.
                      </p>
                    </td>
                  </tr>
                ) : (
                  displayedPackages.map((pkg) => {
                    const checked = selectedPkgSet.has(pkg.id);
                    const popRecord = popularById.get(pkg.id.toLowerCase());
                    return (
                      <tr
                        key={pkg.id}
                        onClick={() => onTogglePackage(pkg)}
                        className={`cursor-pointer transition-colors ${
                          checked ? 'bg-blue-600/18' : 'hover:bg-[#1a2232]'
                        }`}
                      >
                        <td className="px-4 py-3 align-top">
                          <span
                            className={`mt-0.5 flex h-4 w-4 items-center justify-center rounded border transition-colors ${
                              checked
                                ? 'bg-blue-600 border-blue-600 text-white'
                                : 'bg-[#0d1117] border-[#475569]'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                        </td>
                        <td className="px-2 py-3">
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="font-medium text-slate-100">
                              {pkg.title}
                            </span>
                            <span className="font-mono text-xs text-slate-400">
                              {pkg.id}
                            </span>
                            {popRecord && (
                              <span className="text-[11px] font-semibold text-blue-400">
                                Popular · {popRecord.count} install{popRecord.count === 1 ? '' : 's'}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400 mt-0.5 line-clamp-1">
                            {pkg.summary}
                          </p>
                          <div className="text-xs text-slate-500 mt-0.5">
                            {pkg.authors}
                            <span aria-hidden="true" className="mx-1.5">·</span>
                            {pkg.category}
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                          {pkg.version}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-slate-400 text-right tabular-nums whitespace-nowrap">
                          {formatDownloads(pkg.downloads)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          </section>

          <section className="bg-[#141923] border border-[#262f3f] rounded-xl p-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-100">
                Deployment Options
              </h2>
              <div className="flex items-center gap-1 p-0.5 bg-[#0d1117] border border-[#262f3f] rounded-md">
                {(['install', 'upgrade', 'uninstall'] as const).map((verb) => (
                  <button
                    key={verb}
                    type="button"
                    onClick={() => setAction(verb)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors capitalize whitespace-nowrap ${
                      action === verb
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {verb}
                  </button>
                ))}
              </div>
            </div>

            <div className="p-3 bg-[#0d1117] border border-[#262f3f] rounded-lg space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-300 tabular-nums">
                  Packages to {action} ({selectedPackages.length})
                </span>
                {selectedPackages.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearPackages}
                    className="text-slate-400 hover:text-slate-200 hover:underline"
                  >
                    Clear all
                  </button>
                )}
              </div>
              {selectedPackages.length === 0 ? (
                <p className="text-xs text-slate-500">
                  {options.upgradeOutdated
                    ? 'No new packages queued — will run choco outdated and update outdated apps.'
                    : 'No packages queued yet. Select packages from the catalog above.'}
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5 text-xs font-mono text-slate-200">
                  {selectedPackages.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onTogglePackage(p)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#1c2330] border border-[#334155] rounded hover:border-red-500/60 hover:text-red-300 transition-colors"
                      title={`Remove ${p.id}`}
                    >
                      <span>{p.id}</span>
                      <X className="w-3 h-3 text-slate-400" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2.5 text-sm">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.autoBootstrapChoco}
                  onChange={(e) =>
                    onChangeOptions({ ...options, autoBootstrapChoco: e.target.checked })
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-600 bg-[#0d1117] accent-blue-500"
                />
                <span>
                  <span className="font-medium text-slate-100 block">
                    Install Chocolatey if missing
                  </span>
                  <span className="text-xs text-slate-400">
                    Bootstraps via official TLS 1.2 PowerShell script before installing packages
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.upgradeOutdated}
                  onChange={(e) =>
                    onChangeOptions({ ...options, upgradeOutdated: e.target.checked })
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-600 bg-[#0d1117] accent-blue-500"
                />
                <span>
                  <span className="font-medium text-slate-100 block">
                    Run <span className="font-mono text-xs text-blue-300">choco outdated</span> and update outdated apps
                  </span>
                  <span className="text-xs text-slate-400">
                    Checks for unpinned outdated packages and runs <span className="font-mono">choco upgrade all</span> automatically
                  </span>
                </span>
              </label>

              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.confirmYes}
                  onChange={(e) =>
                    onChangeOptions({ ...options, confirmYes: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-slate-600 bg-[#0d1117] accent-blue-500"
                />
                <span className="text-slate-300">
                  Auto-confirm prompts (<span className="font-mono text-xs text-slate-200">-y</span>)
                </span>
              </label>

              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.ignoreChecksums}
                  onChange={(e) =>
                    onChangeOptions({ ...options, ignoreChecksums: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-slate-600 bg-[#0d1117] accent-blue-500"
                />
                <span className="text-slate-300">
                  Ignore checksum mismatches (<span className="font-mono text-xs text-slate-200">--ignore-checksums</span>)
                </span>
              </label>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-400">
                    Reboot Policy
                  </span>
                  <select
                    value={options.rebootPolicy}
                    onChange={(e) =>
                      onChangeOptions({
                        ...options,
                        rebootPolicy: e.target.value as DeployOptions['rebootPolicy'],
                      })
                    }
                    className="w-full h-9 px-2.5 text-xs bg-[#0d1117] border border-[#334155] rounded-md text-slate-200 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="none">Do not reboot</option>
                    <option value="prompt">Notify user to reboot</option>
                    <option value="auto-after-window">Reboot after window</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-400">
                    Max Concurrency
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={options.concurrency}
                    onChange={(e) =>
                      onChangeOptions({
                        ...options,
                        concurrency: Math.max(1, Math.min(20, Number(e.target.value) || 1)),
                      })
                    }
                    className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-[#0d1117] border border-[#334155] rounded-md text-slate-200 focus:border-blue-500 focus:outline-none"
                  />
                </label>
              </div>
            </div>

            {selectedMissingCount > 0 && options.autoBootstrapChoco && (
              <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                {selectedMissingCount} selected endpoint{selectedMissingCount === 1 ? '' : 's'} will install Chocolatey automatically before running <span className="font-mono">choco {action}</span>.
              </p>
            )}
            {selectedMissingCount > 0 && !options.autoBootstrapChoco && (
              <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                Auto-bootstrap is off: {selectedMissingCount} endpoint{selectedMissingCount === 1 ? '' : 's'} without Chocolatey will fail with exit code 1.
              </p>
            )}

            {deployError && (
              <p className="text-xs text-red-400 font-medium">{deployError}</p>
            )}

            <button
              type="button"
              disabled={!canLaunch}
              onClick={() => onLaunchDeploy(action)}
              className="w-full h-11 px-4 inline-flex items-center justify-center gap-2 text-sm font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:bg-[#334155] disabled:text-slate-400 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
            >
              {action === 'install' && <Download className="w-4 h-4" />}
              {action === 'upgrade' && <RefreshCw className="w-4 h-4" />}
              {action === 'uninstall' && <Trash2 className="w-4 h-4" />}
              {!isDeploying && <Play className="w-3.5 h-3.5 hidden" />}
              {isDeploying
                ? 'Starting deployment...'
                : selectedPackages.length === 0 && options.upgradeOutdated
                  ? `Check outdated & update on ${selectedMachineIds.length} machine${selectedMachineIds.length === 1 ? '' : 's'}`
                  : `Run ${action}${options.upgradeOutdated ? ' + update outdated' : ''} on ${selectedMachineIds.length} machine${selectedMachineIds.length === 1 ? '' : 's'}`}
            </button>

            <p className="text-[11px] text-slate-400">
              Executes silently as <span className="font-mono text-slate-300">SYSTEM</span> via MeshCentral native <span className="font-mono text-slate-300">runcommands</span> (PowerShell).
            </p>
          </section>
        </div>

        {/* Right: Full-Height Target Endpoints Tree View */}
        <section className="xl:col-span-6 bg-[#141923] border border-[#262f3f] rounded-xl overflow-hidden">
          <div className="p-4 border-b border-[#262f3f] space-y-3 bg-[#161c27]">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Target Windows Endpoints
                </h2>
                <p className="text-xs text-slate-400 tabular-nums mt-0.5">
                  {selectedMachineIds.length} of {onlineCount} online machines selected across {groupedEndpoints.length} group{groupedEndpoints.length === 1 ? '' : 's'}
                </p>
              </div>
              <select
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                aria-label="Filter machines by MeshCentral device group"
                className="h-8 px-2.5 text-xs bg-[#0d1117] border border-[#334155] rounded-md text-slate-200 focus:border-blue-500 focus:outline-none"
              >
                {groups.map((g) => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={nodeSearch}
                onChange={(e) => setNodeSearch(e.target.value)}
                placeholder="Filter devices or groups..."
                className="w-full h-9 pl-8 pr-3 text-xs bg-[#0d1117] border border-[#334155] rounded-lg text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <button
                type="button"
                onClick={onSelectAllOnline}
                className="font-medium text-blue-400 hover:text-blue-300 hover:underline whitespace-nowrap"
              >
                Select all online
              </button>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <button
                type="button"
                onClick={onSelectMissingChoco}
                className="font-medium text-amber-400 hover:text-amber-300 hover:underline whitespace-nowrap"
              >
                Select missing Chocolatey
              </button>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <button
                type="button"
                onClick={() => {
                  const next: Record<string, boolean> = {};
                  for (const [g] of groupedEndpoints) next[g] = true;
                  setExpandedGroups(next);
                }}
                className="text-slate-300 hover:text-white hover:underline whitespace-nowrap"
              >
                Expand all
              </button>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <button
                type="button"
                onClick={() => setExpandedGroups({})}
                className="text-slate-300 hover:text-white hover:underline whitespace-nowrap"
              >
                Collapse all
              </button>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <button
                type="button"
                onClick={onClearMachines}
                className="text-slate-400 hover:text-slate-200 hover:underline whitespace-nowrap"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="divide-y divide-[#262f3f] max-h-[760px] min-h-[460px] overflow-y-auto">
            {groupedEndpoints.length === 0 ? (
              <div className="px-6 py-12 text-center text-xs text-slate-400">
                No devices or groups match your filter.
              </div>
            ) : (
              groupedEndpoints.map(([groupName, groupMachines]) => {
                const isCollapsed = !nodeSearch.trim() && !expandedGroups[groupName];
                  const onlineInGroup = groupMachines.filter((m) => m.online);
                  const selectedInGroup = onlineInGroup.filter((m) =>
                    selectedMachineIds.includes(m.id)
                  );
                  const allSelected =
                    onlineInGroup.length > 0 && selectedInGroup.length === onlineInGroup.length;
                  const someSelected = selectedInGroup.length > 0 && !allSelected;

                  return (
                    <div key={groupName}>
                      <div className="flex items-center gap-2.5 px-3 py-2.5 bg-[#1a2130] hover:bg-[#222b3e] transition-colors">
                        <button
                          type="button"
                          onClick={() => toggleGroupExpand(groupName)}
                          aria-label={isCollapsed ? `Expand ${groupName}` : `Collapse ${groupName}`}
                          className="p-0.5 text-slate-400 hover:text-slate-100"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={onlineInGroup.length === 0}
                          onClick={() => toggleGroupSelection(groupMachines)}
                          aria-label={
                            allSelected
                              ? `Deselect all online devices in ${groupName}`
                              : `Select all online devices in ${groupName}`
                          }
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                            onlineInGroup.length === 0
                              ? 'bg-[#0d1117] border-[#262f3f] cursor-not-allowed'
                              : allSelected || someSelected
                                ? 'bg-blue-600 border-blue-600 text-white'
                                : 'bg-[#0d1117] border-[#475569] hover:border-blue-400'
                          }`}
                        >
                          {allSelected && <Check className="w-3 h-3 stroke-[3]" />}
                          {someSelected && <Minus className="w-3 h-3 stroke-[3]" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleGroupExpand(groupName)}
                          className="flex-1 min-w-0 flex items-center gap-2 text-left"
                        >
                          <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="text-xs font-semibold text-slate-100 truncate">
                            {groupName}
                          </span>
                          <span className="text-xs text-slate-400 tabular-nums shrink-0">
                            {onlineInGroup.length}/{groupMachines.length} online
                            {selectedInGroup.length > 0 ? ` · ${selectedInGroup.length} selected` : ''}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={onlineInGroup.length === 0}
                          onClick={() => toggleGroupSelection(groupMachines)}
                          className="px-2 py-0.5 text-[11px] font-medium text-blue-400 bg-[#0d1117] border border-[#334155] rounded hover:bg-[#1e293b] hover:border-blue-400 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                        >
                          {allSelected ? 'Clear' : 'Select group'}
                        </button>
                      </div>

                      {!isCollapsed && (
                        <div className="divide-y divide-[#1f2735]">
                          {groupMachines.map((machine) => {
                            const checked = selectedMachineIds.includes(machine.id);
                            return (
                              <button
                                key={machine.id}
                                type="button"
                                disabled={!machine.online}
                                onClick={() => onToggleMachine(machine.id)}
                                className={`w-full pl-11 pr-4 py-2.5 flex items-start gap-3 text-left transition-colors ${
                                  !machine.online
                                    ? 'opacity-50 cursor-not-allowed bg-[#0f141d]'
                                    : checked
                                      ? 'bg-blue-600/18'
                                      : 'hover:bg-[#1a2232]'
                                }`}
                              >
                                <span
                                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                                    checked
                                      ? 'bg-blue-600 border-blue-600 text-white'
                                      : 'bg-[#0d1117] border-[#475569]'
                                  }`}
                                >
                                  {checked && <Check className="w-3 h-3 stroke-[3]" />}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-mono text-xs font-semibold text-slate-100 truncate flex items-center gap-1.5">
                                      <Monitor className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                      {machine.hostname}
                                    </span>
                                    <span
                                      className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                                        !machine.online
                                          ? 'text-slate-500'
                                          : machine.chocoInstalled
                                            ? 'text-emerald-400'
                                            : 'text-amber-400'
                                      }`}
                                    >
                                      {!machine.online
                                        ? 'Offline'
                                        : machine.chocoInstalled
                                          ? `choco ${machine.chocoVersion}`
                                          : 'Needs bootstrap'}
                                    </span>
                                  </div>
                                  <div className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1.5 tabular-nums">
                                    <span>{machine.os}</span>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono">{machine.ip}</span>
                                  </div>
                                  {machine.simulateFailure && (
                                    <p className="text-xs text-red-400 mt-1">
                                      Preview test host: triggers exit 1603 &amp; email alert
                                    </p>
                                  )}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
          </div>
        </section>
      </div>
    </div>
  );
}
