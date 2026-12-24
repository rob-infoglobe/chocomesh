export type NavSection = 'deploy' | 'monitor' | 'schedules' | 'alerts' | 'export';

export interface ChocoPackage {
  id: string;
  title: string;
  version: string;
  summary: string;
  authors: string;
  downloads: number;
  category: string;
  source: 'live' | 'catalog';
  projectUrl?: string;
}

export interface EndpointMachine {
  id: string;
  hostname: string;
  group: string;
  os: string;
  ip: string;
  online: boolean;
  chocoInstalled: boolean;
  chocoVersion: string | null;
  outdatedCount: number;
  lastSeen: string;
  installedPackages: string[];
  simulateFailure?: boolean;
}

export interface PopularPackageRecord {
  id: string;
  title: string;
  count: number;
  lastInstalledAt: string;
}

export interface DeployOptions {
  autoBootstrapChoco: boolean;
  upgradeOutdated: boolean;
  confirmYes: boolean;
  ignoreChecksums: boolean;
  noProgress: boolean;
  forceReinstall: boolean;
  rebootPolicy: 'none' | 'prompt' | 'auto-after-window';
  concurrency: number;
  extraArgs: string;
}

export type MachineJobStatus =
  | 'queued'
  | 'checking_choco'
  | 'bootstrapping_choco'
  | 'downloading'
  | 'installing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MachineJobState {
  machineId: string;
  hostname: string;
  group: string;
  chocoInstalledInitially: boolean;
  status: MachineJobStatus;
  progress: number;
  currentPackage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  errorSummary: string | null;
}

export interface DeploymentLogEntry {
  id: string;
  timestamp: string;
  jobId: string;
  machineId: string;
  hostname: string;
  level: 'info' | 'stdout' | 'stderr' | 'success' | 'warn' | 'error';
  message: string;
}

export interface EmailAlertRecord {
  id: string;
  timestamp: string;
  jobId: string;
  recipients: string[];
  subject: string;
  failedMachines: string[];
  failedPackages: string[];
  reason: string;
  mode: 'immediate' | 'digest' | 'test';
  bodyPreview: string;
}

export interface DeploymentJob {
  id: string;
  action: 'install' | 'upgrade' | 'uninstall';
  createdAt: string;
  finishedAt: string | null;
  status: 'running' | 'completed' | 'completed_with_errors' | 'failed' | 'cancelled';
  packages: { id: string; version: string }[];
  options: DeployOptions;
  machines: MachineJobState[];
  logs: DeploymentLogEntry[];
  alertsTriggered: EmailAlertRecord[];
}

export interface UpdateSchedule {
  id: string;
  name: string;
  enabled: boolean;
  cadence: 'daily' | 'weekly' | 'monthly' | 'custom';
  cronExpression: string;
  windowStart: string;
  windowDurationMinutes: number;
  targetGroup: string;
  targetMode: 'all_outdated' | 'selected_packages';
  packages: string[];
  excludedPackages: string[];
  autoBootstrap: boolean;
  rebootPolicy: 'none' | 'prompt' | 'auto-after-window';
  retryCount: number;
  notifyOnFailure: boolean;
  lastRun: string | null;
  nextRunLabel: string;
}

export interface SmtpConfig {
  enabled: boolean;
  useMeshCentralMail: boolean;
  host: string;
  port: number;
  secureMode: 'starttls' | 'tls' | 'none';
  username: string;
  passwordEnvVar: string;
  fromAddress: string;
  recipients: string[];
  triggerMode: 'immediate' | 'digest';
  minFailedMachines: number;
  includeLogTailLines: number;
  subjectPrefix: string;
}

export interface PluginMetadataConfig {
  name: string;
  shortName: string;
  version: string;
  author: string;
  description: string;
  homepage: string;
  maxConcurrent: number;
  bootstrapUrl: string;
  logRetentionDays: number;
  allowStandardUsers: boolean;
  defaultConfirmYes: boolean;
  defaultIgnoreChecksums: boolean;
}

export interface GeneratedPluginFile {
  path: string;
  language: 'json' | 'javascript' | 'handlebars' | 'markdown';
  description: string;
  content: string;
}
