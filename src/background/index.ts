import { StudioLabAccountConfig } from './config.ts';
import { createVault } from './vault.ts';
import { createService, type AccountService } from './service.ts';
import telemetryRules from '../../rules/telemetry-rules.json' with { type: 'json' };

declare const chrome: any;

// Dynamic DNR rules avoid Chromium generating _metadata/ in unpacked Android folders.
const TELEMETRY_RULE_IDS = telemetryRules.map((rule: any) => rule.id);
const TELEMETRY_RULE_ID_SET = new Set(TELEMETRY_RULE_IDS);

let accountService: AccountService | null = null;
if (typeof indexedDB !== 'undefined' && typeof chrome !== 'undefined') {
  accountService = createService({
    chrome,
    fetch: (...args) => fetch(...args),
    crypto,
    config: StudioLabAccountConfig,
    vault: createVault(indexedDB)
  });
  chrome.alarms?.onAlarm.addListener((alarm: any) => { void accountService?.onAlarm(alarm); });
  void accountService.start();
}

if (typeof chrome !== 'undefined' && chrome.action?.onClicked) {
  chrome.action.onClicked.addListener((tab: any) => {
    if (!Number.isInteger(tab?.id) || tab.id < 0) return;
    // Chrome omits tab.url without tabs/activeTab permission; only AI Studio tabs run our listener.
    if (tab.url) {
      let url: URL;
      try { url = new URL(tab.url); } catch (_) { return; }
      if (url.protocol !== 'https:' || url.hostname !== 'aistudio.google.com') return;
    }
    chrome.tabs.sendMessage(tab.id, { action: 'openStudioLab' }).catch(() => {
      console.warn('[Studio.lab] Reload AI Studio to connect the extension.');
    });
  });
}

let queue = Promise.resolve();
let lastError: string | null = null;

function syncTelemetryRules(): Promise<void> {
  queue = queue.then(async () => {
    const data = await chrome.storage.local.get(['slState']);
    const enabled = data.slState?.telemetryBlockerEnabled !== false;
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: TELEMETRY_RULE_IDS,
      addRules: enabled ? telemetryRules : []
    });
    lastError = null;
  }).catch(() => { lastError = 'Could not synchronize network rules.'; });
  return queue;
}
if (typeof chrome !== 'undefined' && chrome.storage?.local && chrome.declarativeNetRequest) {
  void syncTelemetryRules();
}

if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes: Record<string, any>, area: string) => {
    if (area === 'local' && changes.slState) void syncTelemetryRules();
    if (area === 'local' && changes.sl_export_backup) void syncBackupAlarm();
    accountService?.onLocalChange(changes, area);
  });
}

// Syncs the scheduled library backup alarm without resetting an unchanged schedule on SW wakes.
const BACKUP_ALARM = 'sl_export_backup';
let backupAlarmQueue = Promise.resolve();

function syncBackupAlarm(): Promise<void> {
  backupAlarmQueue = backupAlarmQueue.then(async () => {
    const data = await chrome.storage.local.get(['sl_export_backup']);
    const schedule = data.sl_export_backup?.schedule;
    const period = schedule === 'daily' ? 24 * 60 : schedule === 'weekly' ? 7 * 24 * 60 : null;
    const existing = typeof chrome.alarms.get === 'function' ? await chrome.alarms.get(BACKUP_ALARM) : null;
    if (!period) {
      if (existing || typeof chrome.alarms.get !== 'function') await chrome.alarms.clear(BACKUP_ALARM);
      return;
    }
    if (existing?.periodInMinutes === period) return;
    await chrome.alarms.clear(BACKUP_ALARM);
    chrome.alarms.create(BACKUP_ALARM, { delayInMinutes: 60, periodInMinutes: period });
  }).catch(() => { /* alarms unavailable in the local test harness */ });
  return backupAlarmQueue;
}

if (typeof chrome !== 'undefined' && chrome.alarms) {
  chrome.runtime.onInstalled?.addListener(() => { void syncBackupAlarm(); });
  chrome.runtime.onStartup?.addListener(() => { void syncBackupAlarm(); });
  void syncBackupAlarm();
  chrome.alarms.onAlarm.addListener((alarm: any) => {
    if (alarm.name !== BACKUP_ALARM) return;
    // Offer to all tabs without a URL filter since tabs/host permission is absent.
    chrome.tabs.query({}).then(async (tabs: any[]) => {
      for (const tab of tabs) {
        if (!Number.isInteger(tab?.id) || tab.id < 0) continue;
        try {
          const res = await chrome.tabs.sendMessage(tab.id, { action: 'slRunBackup' });
          if (res?.started) return;
        } catch (_) { /* tab without our content script; try the next */ }
      }
    }).catch(() => {});
  });
}

const RELEASES_URL = 'https://api.github.com/repos/dorimommy/Studio.lab/releases?per_page=20';
const RELEASE_CACHE_KEY = 'slReleaseCheck';
const RELEASE_CACHE_MS = 24 * 60 * 60 * 1000;
let updateCheckPromise: Promise<any> | null = null;
let updateCheckForced = false;

export type ReleaseChannel = 'next' | 'legacy';

const PRERELEASE_RANK: Record<string, number> = {
  alpha: 1,
  beta: 2,
  preview: 3,
  rc: 4
};
const STABLE_RANK = 5;

const NEXT_CHANNEL_RE = /^next(?:[\s-]+v?|v)(?=\d)/i;
const NEXT_TAG_RE = /^next-v(\d+)\.(\d+)(?:\.(\d+))?(?:-(alpha|beta|preview|rc)[.-](\d+)(?:[.-]hotfix[.-](\d+))?)?$/i;
const NEXT_VERSION_RE = /^next(?:[\s-]+v?|v)(\d+)\.(\d+)(?:\.(\d+))?(?:-(alpha|beta|preview|rc)[.-](\d+)(?:[.-]hotfix[.-](\d+))?)?$/i;
const LEGACY_VERSION_RE = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-(alpha|beta|preview|rc)[.-](\d+)(?:[.-]hotfix[.-](\d+))?)?(?:-release)?$/i;

export function detectReleaseChannel(value: string | null | undefined): ReleaseChannel {
  return NEXT_CHANNEL_RE.test((value || '').trim()) ? 'next' : 'legacy';
}

function matchToVersionParts(match: RegExpExecArray | null): number[] | null {
  if (!match) return null;
  const stage = match[4] ? (PRERELEASE_RANK[match[4].toLowerCase()] ?? 0) : STABLE_RANK;
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3] || 0),
    stage,
    Number(match[5] || 0),
    Number(match[6] || 0)
  ];
}

export function versionParts(
  value: string | null | undefined,
  channel?: ReleaseChannel
): number[] | null {
  const trimmed = (value || '').trim();
  if (!trimmed) return null;
  const effectiveChannel = channel ?? detectReleaseChannel(trimmed);
  if (effectiveChannel === 'next') {
    return matchToVersionParts(NEXT_VERSION_RE.exec(trimmed));
  }
  return matchToVersionParts(LEGACY_VERSION_RE.exec(trimmed));
}

export function compareVersions(
  a: string,
  b: string,
  channel?: ReleaseChannel
): number | null {
  const leftChannel = channel ?? detectReleaseChannel(a);
  const rightChannel = channel ?? detectReleaseChannel(b);
  if (leftChannel !== rightChannel) return null;
  const left = versionParts(a, leftChannel);
  const right = versionParts(b, rightChannel);
  if (!left || !right) return null;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

export function validRelease(
  item: any,
  channel: ReleaseChannel = 'legacy'
): { tag: string; url: string } | null {
  if (!item || item.draft || typeof item.tag_name !== 'string') return null;
  const tag = item.tag_name.trim();
  const parsed = channel === 'next'
    ? matchToVersionParts(NEXT_TAG_RE.exec(tag))
    : matchToVersionParts(LEGACY_VERSION_RE.exec(tag));
  if (!parsed) return null;
  try {
    const url = new URL(item.html_url);
    if (url.origin !== 'https://github.com' ||
        !/^\/dorimommy\/Studio\.lab\/releases\/tag\/[^/]+$/.test(url.pathname)) return null;
    return { tag, url: url.href };
  } catch (_) { return null; }
}

async function checkForUpdates(force = false): Promise<any> {
  if (updateCheckPromise && (!force || updateCheckForced)) return updateCheckPromise;
  updateCheckForced = force;
  const run = (async () => {
    const manifest = chrome.runtime.getManifest();
    const currentVersion = manifest.version_name || manifest.version;
    const channel = detectReleaseChannel(currentVersion);
    const stored = await chrome.storage.local.get([RELEASE_CACHE_KEY]);
    let cache = stored[RELEASE_CACHE_KEY];
    let stale = false;
    const cacheMatchesChannel = cache && cache.channel === channel;
    const cacheIsFresh = cacheMatchesChannel && Number.isFinite(cache.checkedAt) &&
      cache.checkedAt <= Date.now() && Date.now() - cache.checkedAt < RELEASE_CACHE_MS;
    if (force || !cacheIsFresh) {
      let controller: AbortController | null = null;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(8000)
        : ((controller = new AbortController()), (timeout = setTimeout(() => controller!.abort(), 8000)), controller.signal);
      try {
        const response = await fetch(RELEASES_URL, {
          headers: { Accept: 'application/vnd.github+json' },
          credentials: 'omit', referrerPolicy: 'no-referrer', signal
        });
        if (!response.ok) throw new Error('GitHub release check failed');
        const releases = await response.json();
        if (!Array.isArray(releases)) throw new Error('Unexpected GitHub response');
        const latest = releases
          .map(item => validRelease(item, channel))
          .filter((r): r is { tag: string; url: string } => Boolean(r))
          .reduce<{ tag: string; url: string } | null>((best, release) =>
            !best || (compareVersions(release.tag, best.tag, channel) ?? 0) > 0 ? release : best, null);
        cache = { checkedAt: Date.now(), channel, latest };
        await chrome.storage.local.set({ [RELEASE_CACHE_KEY]: cache });
      } catch (_) {
        if (!cache || (cache.channel && cache.channel !== channel)) {
          return { ok: false, channel, currentVersion };
        }
        stale = true;
      } finally {
        if (timeout !== null) clearTimeout(timeout);
      }
    }
    const latest = cache?.latest
      ? validRelease({ tag_name: cache.latest.tag, html_url: cache.latest.url }, channel)
      : null;
    return {
      ok: true,
      stale,
      channel,
      currentVersion,
      latestVersion: latest?.tag || null,
      releaseUrl: latest?.url || null,
      updateAvailable: !!(latest && (compareVersions(latest.tag, currentVersion, channel) ?? 0) > 0),
      checkedAt: cache?.checkedAt || null
    };
  })();
  updateCheckPromise = run;
  try { return await run; }
  finally {
    if (updateCheckPromise === run) {
      updateCheckPromise = null;
      updateCheckForced = false;
    }
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message: any, sender: any, reply: (response: any) => void) => {
    if (message?.action === 'slAccount') {
      if (!accountService) { reply({ ok: false, code: 'unavailable', error: 'Reload the extension to enable accounts.' }); return; }
      accountService.handle(message, sender).then(reply).catch(() => {
        reply({ ok: false, code: 'unavailable', error: 'The account service is unavailable. Reload the extension and retry.' });
      });
      return true;
    }
    if (message?.action === 'checkForUpdates') {
      checkForUpdates(message.force === true).then(reply).catch(() => reply({ ok: false }));
      return true;
    }
    if (message?.action === 'slSyncBackupAlarm') {
      syncBackupAlarm().then(() => reply({ ok: true })).catch(() => reply({ ok: false }));
      return true;
    }
    if (message?.action !== 'getTelemetryStatus') return;
    queue.then(async () => {
      try {
        const active = await chrome.declarativeNetRequest.getDynamicRules();
        reply({ enabled: active.some((rule: any) => TELEMETRY_RULE_ID_SET.has(rule.id)), ok: !lastError, error: lastError });
      } catch (_) { reply({ enabled: null, ok: false, error: 'Network rule status unavailable.' }); }
    });
    return true;
  });
}
