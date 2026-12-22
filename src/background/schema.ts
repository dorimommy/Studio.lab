import type { AccountConfig } from './config.ts';

export type OptimizerMode = 'smart' | 'hard';

export interface SyncSettings {
  responseRecoveryEnabled: boolean;
  optimizerEnabled: boolean;
  optimizerMode: OptimizerMode;
  keepLast: number;
  autoKeep: boolean;
  scrollBottomEnabled: boolean;
  wordCounterEnabled: boolean;
  textFormatterEnabled: boolean;
  modernWebChatEnabled: boolean;
  cleanerEnabled: boolean;
  draftSaverEnabled: boolean;
  telemetryBlockerEnabled: boolean;
  cleanerTips: boolean;
  cleanerBanners: boolean;
  cleanerHallucinations: boolean;
  cleanerFeedback: boolean;
  cleanerSuggestions: boolean;
}

export type SyncSettingKey = keyof SyncSettings;

export interface MergeResult {
  settings: SyncSettings;
  conflicts: SyncSettingKey[];
}

export const DEFAULTS: Readonly<SyncSettings> = Object.freeze({
  responseRecoveryEnabled: true,
  optimizerEnabled: false,
  optimizerMode: 'smart',
  keepLast: 15,
  autoKeep: true,
  scrollBottomEnabled: true,
  wordCounterEnabled: true,
  textFormatterEnabled: true,
  modernWebChatEnabled: false,
  cleanerEnabled: false,
  draftSaverEnabled: true,
  telemetryBlockerEnabled: true,
  cleanerTips: true,
  cleanerBanners: true,
  cleanerHallucinations: true,
  cleanerFeedback: true,
  cleanerSuggestions: true
});

export const KEYS: readonly SyncSettingKey[] = Object.freeze(Object.keys(DEFAULTS) as SyncSettingKey[]);

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.prototype.toString.call(value) === '[object Object]';
}

export function sanitizeSettings(value: unknown, options: { strict?: boolean } = {}): SyncSettings {
  const strict = options.strict === true;
  let record: Record<string, unknown>;
  if (!plain(value)) {
    if (strict) throw new Error('Settings must be an object.');
    record = {};
  } else {
    record = value;
  }
  if (strict && (Object.keys(record).some(key => !KEYS.includes(key as SyncSettingKey)) || JSON.stringify(record).length > 8192)) {
    throw new Error('Unsupported settings fields.');
  }
  const result: Record<string, unknown> = { ...DEFAULTS };
  for (const key of KEYS) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const item = record[key];
    const valid = key === 'keepLast'
      ? Number.isInteger(item) && (item as number) >= 2 && (item as number) <= 500
      : key === 'optimizerMode'
        ? item === 'smart' || item === 'hard'
        : typeof item === 'boolean';
    if (!valid) {
      if (strict) throw new Error('Invalid setting: ' + key);
      if (key === 'keepLast' && typeof item === 'number' && Number.isFinite(item)) {
        result[key] = Math.max(2, Math.min(500, Math.round(item)));
      }
      continue;
    }
    result[key] = item;
  }
  return result as unknown as SyncSettings;
}

export function validateConfig(value: unknown): AccountConfig {
  if (!plain(value) || typeof value.url !== 'string' || typeof value.publishableKey !== 'string') {
    throw new Error('Enter a Supabase project URL and publishable key.');
  }
  let url: URL;
  try { url = new URL(value.url.trim()); } catch (_) { throw new Error('Invalid Supabase project URL.'); }
  if (url.protocol !== 'https:' || !/^[a-z0-9]+(?:-[a-z0-9]+)*\.supabase\.co$/.test(url.hostname) ||
      url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an HTTPS project URL such as https://your-project.supabase.co.');
  }
  const publishableKey = value.publishableKey.trim();
  if (!/^sb_publishable_[A-Za-z0-9_-]{10,200}$/.test(publishableKey)) {
    throw new Error('Use a publishable key beginning with sb_publishable_. Never enter a secret or service_role key.');
  }
  return { url: url.origin, publishableKey };
}

export function equalSettings(a: SyncSettings | null | undefined, b: SyncSettings | null | undefined): boolean {
  if (!a || !b) return a === b;
  return KEYS.every(key => a[key] === b[key]);
}

export function mergeSettings(base: SyncSettings, local: SyncSettings, remote: SyncSettings): MergeResult {
  const settings: Record<string, unknown> = {};
  const conflicts: SyncSettingKey[] = [];
  for (const key of KEYS) {
    const left = local[key], right = remote[key], before = base[key];
    if (left === right || right === before) settings[key] = left;
    else if (left === before) settings[key] = right;
    else { settings[key] = left; conflicts.push(key); }
  }
  return { settings: settings as unknown as SyncSettings, conflicts };
}
