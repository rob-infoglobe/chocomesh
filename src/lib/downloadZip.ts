import JSZip from 'jszip';
import { generatePluginFiles, sanitizeShortName } from './pluginGenerator';
import { PluginMetadataConfig, SmtpConfig, UpdateSchedule } from '../types';

export async function downloadPluginZip(
  meta: PluginMetadataConfig,
  schedules: UpdateSchedule[],
  smtp: SmtpConfig
): Promise<string> {
  const shortName = sanitizeShortName(meta.shortName);
  const files = generatePluginFiles(meta, schedules, smtp);
  const zip = new JSZip();

  for (const file of files) {
    zip.file(file.path, file.content);
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  const filename = `${shortName}-meshcentral-plugin-v${meta.version || '1.0.0'}.zip`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}
