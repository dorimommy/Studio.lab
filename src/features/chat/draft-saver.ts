
// Drafts belong to one AI Studio route and use extension-private storage, never host localStorage.
import { parseGaisRoute } from '../../shared/gais-route.ts';

(function () {
  'use strict';
  if (!window.StudioLab || typeof window.StudioLab.registerModule !== 'function') return;
  const { $, el, onAdded, scope, store, waitFor } = window.StudioLabCore;

  const PREFIX = 'sl_draft_v2_';
  const MAX_AGE = 72 * 60 * 60 * 1000;
  const MAX_TEXT = 500000;
  const MAX_DRAFTS = 20;
  const MAX_BYTES = 4 * 1024 * 1024;

  const io = scope();

  interface DraftRecord { version: number; route: string; text: string; ts: number; }

  let ctxRef: any, activeTextarea: HTMLTextAreaElement | null, indicatorEl: HTMLElement | null, saveTimer: ReturnType<typeof setTimeout> | null, pendingSave: DraftRecord | null, disposeObserver: (() => void) | null;
  let activeRoute: string | null = null;
  let revision = 0;
  let restoring = false;
  let enabled = false;
  let storageQueue = Promise.resolve();
  let textareaWait: AbortController | null = null;
  const sentAt = new Map<string, number>();
  const requests = new Map<string, { route: string; ts: number }>();
  const knownDraftKeys = new Set<string>();
  let prunedOnce = false;

  function normalizePromptRoute(path: string): string | null {
    const parsed = parseGaisRoute(path);
    if (!parsed.canonicalPath.startsWith('/prompts/')) return null;
    return parsed.accountPrefix + parsed.canonicalPath;
  }
  function route(): string | null {
    return normalizePromptRoute(location.pathname);
  }
  function keyFor(path: string) { return PREFIX + encodeURIComponent(path); }
  function log(message: string, type = 'warn') {
    if (window.StudioLab.log) window.StudioLab.log(message, type);
  }
  function enqueue(work: () => any) {
    storageQueue = storageQueue.then(work).catch(() => {
      log('Draft storage unavailable; this prompt may not be protected.');
    });
    return storageQueue;
  }
  function validDraft(value: any, path: string): value is DraftRecord {
    return !!(value && value.version === 2 && value.route === path &&
      typeof value.text === 'string' && value.text.trim() && value.text.length <= MAX_TEXT &&
      Number.isFinite(value.ts) && value.ts <= Date.now() + 60000 &&
      Date.now() - value.ts <= MAX_AGE && value.ts > (sentAt.get(path) || 0));
  }
  async function pruneDrafts(incoming?: DraftRecord) {
    const all = await store.get(null);
    if (incoming) all[keyFor(incoming.route)] = incoming;
    const retained: [string, DraftRecord][] = [], remove: string[] = [];
    Object.entries(all || {}).forEach(([key, value]: [string, any]) => {
      if (!key.startsWith(PREFIX)) return;
      if (!value || typeof value.route !== 'string' || key !== keyFor(value.route) || !validDraft(value, value.route)) remove.push(key);
      else retained.push([key, value]);
    });
    retained.sort((a, b) => b[1].ts - a[1].ts);
    let bytes = 0;
    knownDraftKeys.clear();
    retained.forEach(([key, value], index) => {
      bytes += new Blob([key, JSON.stringify(value)]).size;
      if (index >= MAX_DRAFTS || bytes > MAX_BYTES) remove.push(key);
      else knownDraftKeys.add(key);
    });
    prunedOnce = true;
    if (remove.length) await store.remove(remove);
  }
  function savePending(immediate = false) {
    clearTimeout(saveTimer ?? undefined);
    saveTimer = null;
    const draft = pendingSave;
    pendingSave = null;
    if (!draft) return;
    const key = keyFor(draft.route);
    enqueue(async () => {
      if (!draft.text.trim()) {
        knownDraftKeys.delete(key);
        await store.remove(key);
      } else if (draft.text.length <= MAX_TEXT && draft.ts > (sentAt.get(draft.route) || 0)) {
        // Avoid reading all of chrome.storage.local on every keystroke or pagehide;
        // prune only on first write or when introducing a new route key.
        if (!immediate && (!prunedOnce || !knownDraftKeys.has(key))) await pruneDrafts(draft);
        knownDraftKeys.add(key);
        await store.set({ [key]: draft });
      }
    });
  }
  function onInput(event: Event) {
    if (!enabled || restoring || !isPromptTextarea(event.target) || !route()) return;
    textareaWait?.abort();
    textareaWait = null;
    revision++;
    activeTextarea = event.target;
    activeRoute = route();
    if (pendingSave && pendingSave.route !== activeRoute) savePending();
    // Capture the route before debounce; a later navigation must not rename this draft.
    pendingSave = { version: 2, route: activeRoute!, text: event.target.value || '', ts: Date.now() };
    clearTimeout(saveTimer ?? undefined);
    if (pendingSave.text.length > MAX_TEXT) {
      log('Draft is too large to autosave (500,000 character limit); previous saved draft kept.');
      pendingSave = null;
      return;
    }
    saveTimer = setTimeout(savePending, 300);
    if (!pendingSave.text.trim()) removeIndicator();
  }
  function removeLegacyDraft(path: string) {
    try {
      localStorage.removeItem('sl_draft_' + path.replace(/\/+$/, ''));
      const latest = localStorage.getItem('sl_draft_latest');
      if (latest && JSON.parse(latest).path === path) localStorage.removeItem('sl_draft_latest');
    } catch (_) {}
  }
  function clearDraft(path: string | null, submissionTime?: number) {
    if (!path) return;
    if (submissionTime) {
      sentAt.set(path, submissionTime);
      if (sentAt.size > 40) sentAt.delete(sentAt.keys().next().value as string);
    }
    if (pendingSave && pendingSave.route === path && (!submissionTime || pendingSave.ts <= submissionTime)) {
      clearTimeout(saveTimer ?? undefined);
      pendingSave = null;
    }
    if (path === activeRoute || path === route()) {
      revision++;
      removeIndicator();
    }
    enqueue(async () => {
      const key = keyFor(path);
      const saved = await store.get([key]);
      if (!submissionTime || !saved?.[key] || saved[key].ts <= submissionTime) await store.remove(key);
    });
    removeLegacyDraft(path);
  }
  function onRequest(event: CustomEvent) {
    const data = event.detail;
    const requestRoute = typeof data?.route === 'string' ? normalizePromptRoute(data.route) : null;
    if (!enabled || !data || data.version !== 1 || typeof data.requestId !== 'string' ||
        !requestRoute || !Number.isFinite(data.ts) || Math.abs(Date.now() - data.ts) > 60000) return;
    requests.set(data.requestId, { route: requestRoute, ts: data.ts });
    if (requests.size > 20) requests.delete(requests.keys().next().value as string);
  }
  function onFinished(event: CustomEvent) {
    const data = event.detail;
    if (!data || data.version !== 1) return;
    const request = requests.get(data.requestId);
    requests.delete(data.requestId);
    const finishedRoute = typeof data.route === 'string' ? normalizePromptRoute(data.route) : null;
    if (!enabled || !request || !data.ok || request.route !== finishedRoute) return;
    // A rerun can generate while an unrelated unsent prompt is still in the
    // editor; skip clearing when still on that route with non-empty text.
    if (route() === request.route) {
      const textarea = $('ms-prompt-box textarea');
      if (!textarea || textarea.value.trim()) return;
    }
    clearDraft(request.route, request.ts);
  }
  async function readDraft(path: string): Promise<DraftRecord | null> {
    const key = keyFor(path);
    const values = await store.get([key]);
    if (validDraft(values && values[key], path)) return values[key];
    if (values && values[key]) await store.remove(key);
    if (sentAt.has(path)) return null;
    // Migrate only the exact-route legacy record, never the cross-chat "latest".
    let legacy;
    try { legacy = JSON.parse(localStorage.getItem('sl_draft_' + path.replace(/\/+$/, '')) || 'null'); }
    catch (_) { return null; }
    const migrated = legacy && { version: 2, route: legacy.path, text: legacy.text, ts: legacy.ts };
    if (!validDraft(migrated, path)) return null;
    await pruneDrafts(migrated);
    await store.set({ [key]: migrated });
    removeLegacyDraft(path);
    return migrated;
  }
  function isPromptTextarea(element: any): element is HTMLTextAreaElement {
    return !!(element && element.tagName === 'TEXTAREA' && element.closest('ms-prompt-box'));
  }

  async function watchTextarea() {
    textareaWait?.abort();
    textareaWait = null;
    if (!enabled || !route()) return;
    const controller = new AbortController();
    textareaWait = controller;
    const expectedRoute = route()!, expectedRevision = revision;
    const textarea = await waitFor(() => {
      if (!enabled || route() !== expectedRoute || revision !== expectedRevision) return null;
      return $('ms-prompt-box textarea');
    }, { timeout: 10000, interval: 250, signal: controller.signal });
    if (textareaWait === controller) textareaWait = null;
    if (!textarea || !enabled || route() !== expectedRoute || revision !== expectedRevision) return;
    activeTextarea = textarea;
    activeRoute = expectedRoute;
    attemptRestore(textarea, expectedRoute, expectedRevision);
  }
  function attemptRestore(textarea: HTMLTextAreaElement, expectedRoute: string, expectedRevision: number) {
    if (textarea.value && textarea.value.trim()) return;
    enqueue(async () => {
      const saved = await readDraft(expectedRoute);
      if (!saved || !enabled || revision !== expectedRevision || route() !== expectedRoute ||
          textarea !== activeTextarea || !textarea.isConnected || textarea.value.trim() ||
          !validDraft(saved, expectedRoute)) return;
      restoring = true;
      try { applyText(textarea, saved.text); }
      finally { restoring = false; }
      showRestoredIndicator(textarea);
      log('Restored unsaved prompt draft (' + saved.text.length + ' chars)', 'success');
    });
  }
  function applyText(textarea: HTMLTextAreaElement, text: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(textarea, text);
    textarea.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    textarea.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }
  function showRestoredIndicator(textarea: HTMLTextAreaElement) {
    removeIndicator();
    const promptBox = textarea.closest('ms-prompt-box');
    if (!promptBox) return;
    indicatorEl = el(
      '<div class="sl-draft-indicator" role="status" aria-live="polite">' +
      '<span class="sl-draft-indicator-text">Restored unsaved draft</span>' +
      '<div class="sl-draft-actions">' +
      '<button type="button" class="sl-draft-discard-btn" aria-label="Discard draft" title="Discard draft">' +
      '<span class="material-symbols-outlined notranslate" aria-hidden="true">delete</span>' +
      '</button>' +
      '<button type="button" class="sl-draft-close-btn" aria-label="Dismiss restored draft notice" title="Dismiss">' +
      '<span class="material-symbols-outlined notranslate" aria-hidden="true">close</span>' +
      '</button>' +
      '</div>' +
      '</div>'
    );
    $('.sl-draft-discard-btn', indicatorEl).onclick = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      clearDraft(route());
      restoring = true;
      try { if (textarea === activeTextarea && textarea.isConnected) applyText(textarea, ''); }
      finally { restoring = false; }
      removeIndicator();
    };
    $('.sl-draft-close-btn', indicatorEl).onclick = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      removeIndicator();
    };
    promptBox.prepend(indicatorEl!);
  }
  function removeIndicator() {
    if (indicatorEl) indicatorEl.remove();
    indicatorEl = null;
  }

  function updateEnabled() {
    const next = !!(ctxRef && ctxRef.state.draftSaverEnabled);
    if (next === enabled) return;
    revision++;
    enabled = next;
    textareaWait?.abort();
    textareaWait = null;
    if (disposeObserver) { disposeObserver(); disposeObserver = null; }
    if (!enabled) {
      savePending();
      activeTextarea = null;
      removeIndicator();
      return;
    }
    if (document.documentElement) {
      disposeObserver = onAdded(document.documentElement, 'ms-prompt-box textarea',
        (node: Node) => { if (node !== activeTextarea) watchTextarea(); });
    }
    watchTextarea();
  }

  window.StudioLab.registerModule({
    id: 'draft-saver', group: 'tweaks', order: 25,
    title: 'Draft Crash Protection', subtitle: 'autosave-unsent-prompts', icon: 'storage',
    stateKey: 'draftSaverEnabled', defaults: { draftSaverEnabled: true },
    details: [
      { icon: 'storage', text: 'Stores unsent text privately for up to 72 hours (20 drafts, 4 MiB total).' },
      { icon: 'history', text: 'Restores only the current chat draft; attachments are not saved.' }
    ],
    init(ctx: any) {
      ctxRef = ctx;
      io.on(document, 'input', onInput);
      io.on(window, '__sl_requestPayload', onRequest);
      io.on(window, '__sl_requestFinished', onFinished);
      io.on(window, 'pagehide', () => savePending(true));
      enqueue(pruneDrafts);
      updateEnabled();
    },
    onStateChange(ctx: any) { ctxRef = ctx; updateEnabled(); },
    onRouteChange(ctx: any, current: any, previous: any) {
      if (current && previous && current.key === previous.key) return;
      ctxRef = ctx || ctxRef;
      savePending();
      revision++;
      activeRoute = route();
      activeTextarea = null;
      removeIndicator();
      watchTextarea();
    },
    dispose() {
      savePending();
      enabled = false;
      revision++;
      textareaWait?.abort();
      textareaWait = null;
      if (disposeObserver) { disposeObserver(); disposeObserver = null; }
      io.dispose();
      requests.clear();
      removeIndicator();
    }
  });
})();
