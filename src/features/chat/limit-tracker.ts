// Daily per-model request tracker for Google AI Studio (restored from Issue #4 / f39bcb6).
// Counts GenerateContent requests per Pacific-Time day in chrome.storage.local and marks
// a model exhausted only when Google returns a real HTTP 429 quota response.
import { slWindow, type ModuleContext } from '../types.ts';

interface ExhaustedInfo {
  ts: number;
  quotaId: string | null;
  limit: number | null;
}

interface LimitData {
  day: string;
  counts: Record<string, number>;
  exhausted: Record<string, ExhaustedInfo>;
  caps: Record<string, number>;
}

function initLimitTracker(): void {
  if (!slWindow.StudioLab || typeof slWindow.StudioLab.registerModule !== 'function') return;
  const { $, el, scope, store, waitFor } = slWindow.StudioLabCore!;

  const STORE_KEY = 'sl_limits_v1';
  const PT_TZ = 'America/Los_Angeles';
  // Ballpark free-tier daily caps; Google adjusts them without notice, so every cap is editable.
  const FAMILY_CAPS: Array<[RegExp, number]> = [
    [/image|imagen|banana/i, 50],
    [/pro/i, 50],
    [/flash|lite/i, 250]
  ];
  const FALLBACK_CAP = 100;

  const RING_RADIUS = 9;
  const RING_CIRC = 2 * Math.PI * RING_RADIUS;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  let io: ReturnType<typeof scope> | null = null;
  let ctxRef: ModuleContext | null = null;
  let enabled = false;
  let data: LimitData | null = null;
  let lastModel: string | null = null;
  let badgeEl: HTMLButtonElement | null = null;
  let ringProgressEl: Element | null = null;
  let srLabelEl: Element | null = null;
  let isInlineMount = false;
  let popoverEl: HTMLElement | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let started = false;

  function ptDayString(ts: number): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: PT_TZ, year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date(ts));
  }

  function msUntilPTMidnight(ts: number): number {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: PT_TZ, hourCycle: 'h23',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(new Date(ts));
    const get = (type: string) => parseInt(parts.find(p => p.type === type)?.value || '0', 10);
    const intoDay = ((get('hour') * 60 + get('minute')) * 60 + get('second')) * 1000 + (ts % 1000);
    return 86400000 - intoDay;
  }

  function formatCountdown(ms: number): string {
    const totalMinutes = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
  }

  function defaultCap(model: string): number {
    for (const [pattern, cap] of FAMILY_CAPS) if (pattern.test(model)) return cap;
    return FALLBACK_CAP;
  }

  function capFor(model: string): number {
    const custom = data?.caps ? data.caps[model] : null;
    return typeof custom === 'number' && Number.isFinite(custom) && custom > 0 ? custom : defaultCap(model);
  }

  function shortName(model: unknown): string {
    if (!model) return '';
    return String(model).replace(/^models\//, '').slice(0, 80);
  }

  function emptyData(): LimitData {
    return { day: ptDayString(Date.now()), counts: {}, exhausted: {}, caps: {} };
  }

  function rolloverIfNeeded(): boolean {
    const today = ptDayString(Date.now());
    if (data && data.day !== today) {
      const caps = data.caps || {};
      data = emptyData();
      data.caps = caps;
      scheduleSave();
      return true;
    }
    return false;
  }

  function scheduleSave(): void {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (data) store.set({ [STORE_KEY]: data }).catch(() => {});
    }, 250);
  }

  async function loadData(): Promise<void> {
    try {
      const stored = await store.get([STORE_KEY]) as Record<string, unknown> | undefined;
      const value = stored?.[STORE_KEY] as Partial<LimitData> | undefined;
      if (value && typeof value === 'object' && value.counts && typeof value.counts === 'object') {
        data = {
          day: typeof value.day === 'string' ? value.day : ptDayString(Date.now()),
          counts: { ...value.counts },
          exhausted: value.exhausted && typeof value.exhausted === 'object' ? { ...value.exhausted } : {},
          caps: value.caps && typeof value.caps === 'object' ? { ...value.caps } : {}
        };
      } else {
        data = emptyData();
      }
    } catch (_) {
      data = emptyData();
    }
    rolloverIfNeeded();
  }

  function onGenerateRequest(event: Event): void {
    if (!enabled || !data) return;
    const detail = (event as CustomEvent)?.detail;
    const model = shortName(detail?.model) || 'unknown';
    rolloverIfNeeded();
    data.counts[model] = (data.counts[model] || 0) + 1;
    lastModel = model;
    scheduleSave();
    renderBadge();
  }

  function onQuotaExceeded(event: Event): void {
    if (!enabled || !data) return;
    const detail = (event as CustomEvent)?.detail || {};
    const model = shortName(detail.model) || lastModel || 'unknown';
    rolloverIfNeeded();
    data.exhausted[model] = {
      ts: Date.now(),
      quotaId: typeof detail.quotaId === 'string' ? detail.quotaId.slice(0, 120) : null,
      limit: typeof detail.limit === 'number' && Number.isFinite(detail.limit) ? detail.limit : null
    };
    if (typeof detail.limit === 'number' && Number.isFinite(detail.limit) && detail.limit > 0) {
      data.caps[model] = detail.limit;
    }
    lastModel = model;
    scheduleSave();
    renderBadge();
  }

  function detectedModel(): string | null {
    const sel = $('ms-model-selector');
    const txt = sel?.textContent || '';
    const m = /(?:gemini|gemma)-[a-z0-9.-]+/.exec(txt);
    return m ? shortName(m[0]) : null;
  }

  function currentModel(): string | null {
    if (lastModel && data && data.counts[lastModel] != null) return lastModel;
    const models = data ? Object.keys(data.counts) : [];
    return models.length ? models[models.length - 1] : null;
  }

  function badgeState(model: string | null): { text: string; tone: string; ratio: number } {
    const targetModel = model || detectedModel();
    if (!model || !data) {
      if (targetModel) {
        const cap = capFor(targetModel);
        return { text: `${targetModel}: 0/~${cap} today`, tone: 'idle', ratio: 0 };
      }
      return { text: 'No requests yet today', tone: 'idle', ratio: 0 };
    }
    const used = data.counts[model] || 0;
    const cap = capFor(model);
    const exact = !!(data.exhausted[model]?.limit || (data.caps && data.caps[model]));
    const reset = formatCountdown(msUntilPTMidnight(Date.now()));
    if (data.exhausted[model]) {
      return { text: `${model}: quota reached · resets in ${reset}`, tone: 'exhausted', ratio: 1 };
    }
    const ratio = cap > 0 ? Math.min(1, used / cap) : 0;
    const capLabel = exact ? String(cap) : `~${cap}`;
    return {
      text: `${model}: ${used}/${capLabel} · resets in ${reset}`,
      tone: ratio >= 1 ? 'exhausted' : ratio >= 0.8 ? 'warn' : 'ok',
      ratio
    };
  }

  function buildRingContent(): boolean {
    if (!badgeEl || typeof document.createElementNS !== 'function') return false;
    badgeEl.textContent = '';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'sl-limit-ring-svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const track = document.createElementNS(SVG_NS, 'circle');
    track.setAttribute('class', 'sl-limit-ring-track');
    track.setAttribute('cx', '12');
    track.setAttribute('cy', '12');
    track.setAttribute('r', String(RING_RADIUS));
    const progress = document.createElementNS(SVG_NS, 'circle');
    progress.setAttribute('class', 'sl-limit-ring-progress');
    progress.setAttribute('cx', '12');
    progress.setAttribute('cy', '12');
    progress.setAttribute('r', String(RING_RADIUS));
    progress.setAttribute('transform', 'rotate(-90 12 12)');
    progress.setAttribute('stroke-dasharray', RING_CIRC.toFixed(2));
    progress.setAttribute('stroke-dashoffset', RING_CIRC.toFixed(2));
    svg.append(track, progress);
    const sr = el('<span class="sl-sr-only"></span>');
    badgeEl.append(svg, sr);
    ringProgressEl = progress;
    srLabelEl = sr;
    return true;
  }

  function positionPopover(): void {
    if (!popoverEl || !popoverEl.style) return;
    if (badgeEl && typeof badgeEl.getBoundingClientRect === 'function') {
      const rect = badgeEl.getBoundingClientRect();
      const promptBox = $('ms-prompt-box');
      const boxRect = promptBox && typeof promptBox.getBoundingClientRect === 'function'
        ? promptBox.getBoundingClientRect()
        : null;
      if (rect && rect.height > 0 && rect.top > 0) {
        const anchorTop = boxRect && boxRect.top > 0 ? Math.min(rect.top, boxRect.top) : rect.top;
        const bottom = Math.max(16, Math.round(window.innerHeight - anchorTop + 10));
        const right = Math.max(16, Math.round(window.innerWidth - rect.right));
        popoverEl.style.bottom = `${Math.min(bottom, Math.max(60, window.innerHeight - 120))}px`;
        popoverEl.style.right = `${Math.min(right, Math.max(16, window.innerWidth - 356))}px`;
        return;
      }
    }
    const promptBox = $('ms-prompt-box');
    const bottom = promptBox && typeof promptBox.getBoundingClientRect === 'function'
      ? Math.max(18, Math.round(window.innerHeight - promptBox.getBoundingClientRect().top + 52))
      : 146;
    popoverEl.style.bottom = `${Math.min(Math.max(bottom, 60), 362)}px`;
  }

  function closePopover(): void {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
    badgeEl?.setAttribute('aria-expanded', 'false');
  }

  function renderPopover(): void {
    if (!popoverEl || !data) return;
    popoverEl.textContent = '';

    const head = el('<div class="sl-limit-head"></div>');
    const headTitle = el('<span>Today (Pacific)</span>');
    const headReset = el('<span></span>');
    headReset.textContent = `resets in ${formatCountdown(msUntilPTMidnight(Date.now()))}`;
    head.append(headTitle, headReset);
    popoverEl.append(head);

    const models = Object.keys(data.counts);
    if (!models.length) {
      popoverEl.append(el('<p class="sl-limit-empty">No requests counted yet today.</p>'));
    } else {
      for (const model of models) {
        const row = el('<div class="sl-limit-row"></div>');
        const label = el('<span class="sl-limit-model"></span>');
        label.textContent = model;
        if (data.exhausted[model]) {
          const hit = el('<span class="sl-limit-hit"></span>');
          hit.textContent = data.exhausted[model].limit ? ' quota reached (429)' : ' quota reached';
          label.append(hit);
        }
        const usage = el('<span class="sl-limit-usage"></span>');
        const usedNode = el('<span></span>');
        usedNode.textContent = `${data.counts[model] || 0} /`;
        const input = el('<input class="sl-limit-cap" type="number" min="1" step="1">') as HTMLInputElement;
        input.value = String(capFor(model));
        input.setAttribute('aria-label', `Daily cap for ${model}`);
        input.addEventListener('change', () => {
          const value = parseInt(input.value, 10);
          if (data && Number.isFinite(value) && value > 0) {
            data.caps[model] = value;
            scheduleSave();
            renderBadge();
          }
        });
        const suffix = el('<span>per day</span>');
        usage.append(usedNode, input, suffix);
        row.append(label, usage);
        popoverEl.append(row);
      }
    }

    const note = el('<p class="sl-limit-note">Counts are local estimates from this browser. Google does not expose text-chat daily quotas via web RPC (default caps are ballpark free-tier values) — a model is marked exact only on HTTP 429, or edit caps to match your project. </p>');
    const link = el('<a class="sl-limit-link" target="_blank" rel="noopener noreferrer">Check exact limits in AI Studio</a>');
    link.setAttribute('href', 'https://aistudio.google.com/rate-limit');
    note.append(link);
    popoverEl.append(note);
  }

  function togglePopover(): void {
    if (popoverEl) {
      closePopover();
      return;
    }
    popoverEl = el('<div class="sl-limit-popover" role="dialog" aria-label="Daily request usage"></div>');
    document.body.appendChild(popoverEl);
    badgeEl?.setAttribute('aria-expanded', 'true');
    positionPopover();
    renderPopover();
  }

  function renderBadge(): void {
    if (!enabled || !data || !document.body) return;
    if (!badgeEl) {
      badgeEl = el('<button type="button" class="sl-limit-badge" aria-haspopup="dialog" aria-expanded="false"></button>') as HTMLButtonElement;
      badgeEl.addEventListener('click', togglePopover);
    }
    const trail = $('ms-prompt-box .button-wrapper.panel-controls-trailing');
    const useInlineRing = !!(ctxRef?.state?.modernWebChatEnabled && trail && typeof trail.insertBefore === 'function');
    if (useInlineRing) {
      const anchor = trail.querySelector?.('ms-stt-button, ms-run-button') || null;
      if (badgeEl.parentElement !== trail || (anchor && badgeEl.nextElementSibling !== anchor)) {
        trail.insertBefore(badgeEl, anchor);
      }
      if (!isInlineMount) {
        isInlineMount = buildRingContent();
        badgeEl.classList?.add('sl-limit-ring');
        if (badgeEl.style) badgeEl.style.bottom = '';
      }
    } else {
      if (isInlineMount) {
        isInlineMount = false;
        ringProgressEl = null;
        srLabelEl = null;
        badgeEl.classList?.remove('sl-limit-ring');
      }
      if (badgeEl.parentElement !== document.body) document.body.appendChild(badgeEl);
    }
    const state = badgeState(currentModel());
    badgeEl.dataset.tone = state.tone;
    badgeEl.setAttribute('aria-label', state.text);
    badgeEl.setAttribute('title', state.text);
    if (isInlineMount && ringProgressEl && srLabelEl) {
      srLabelEl.textContent = state.text;
      const visualRatio = state.ratio > 0 ? Math.max(0.06, Math.min(1, state.ratio)) : 0;
      const offset = RING_CIRC * (1 - visualRatio);
      ringProgressEl.setAttribute('stroke-dashoffset', offset.toFixed(2));
      (ringProgressEl as SVGElement).style.opacity = visualRatio > 0 ? '1' : '0';
    } else {
      badgeEl.textContent = state.text;
      const promptBox = $('ms-prompt-box');
      const bottom = promptBox && typeof promptBox.getBoundingClientRect === 'function'
        ? Math.max(18, Math.round(window.innerHeight - promptBox.getBoundingClientRect().top + 10))
        : 104;
      if (badgeEl.style) badgeEl.style.bottom = `${Math.min(Math.max(bottom, 18), 320)}px`;
    }
    if (popoverEl) {
      positionPopover();
      renderPopover();
    }
  }

  function tick(): void {
    if (!enabled || !data) return;
    if (rolloverIfNeeded()) lastModel = null;
    renderBadge();
  }

  function start(): void {
    if (started) return;
    started = true;
    io = scope();
    io.on(window, '__sl_generateContentRequest', onGenerateRequest);
    io.on(window, '__sl_quotaExceeded', onQuotaExceeded);
    io.on(document, 'keydown', (event: Event) => {
      if ((event as KeyboardEvent).key === 'Escape' && popoverEl) {
        closePopover();
        badgeEl?.focus();
      }
    });
    io.on(document, 'click', (event: Event) => {
      if (!popoverEl) return;
      const target = event.target as Node | null;
      if (target && !popoverEl.contains(target) && !badgeEl?.contains(target)) closePopover();
    });
    io.on(window, 'resize', () => {
      if (enabled && popoverEl) positionPopover();
    });
    io.every(30000, tick);
    loadData().then(async () => {
      if (!enabled) return;
      await waitFor(() => $('ms-prompt-box'), { timeout: 15000, interval: 250 });
      if (enabled) renderBadge();
    });
  }

  function stop(): void {
    started = false;
    if (io) {
      io.dispose();
      io = null;
    }
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (badgeEl) {
      badgeEl.remove();
      badgeEl = null;
    }
    ringProgressEl = null;
    srLabelEl = null;
    isInlineMount = false;
    closePopover();
  }

  slWindow.StudioLab.registerModule({
    id: 'limit-tracker',
    group: 'modules',
    order: 35,
    title: 'Daily limit tracker',
    subtitle: 'Local per-model request estimate and 429 quota status',
    stateKey: 'limitTrackerEnabled',
    defaults: {
      limitTrackerEnabled: false
    },
    details: [
      { icon: 'speed', text: 'Counts requests per model for the current Pacific day and marks a model only when Google returns HTTP 429.' }
    ],
    init(ctx: ModuleContext) {
      ctxRef = ctx;
      enabled = !!ctxRef?.state?.limitTrackerEnabled;
      if (enabled) start();
    },
    onStateChange() {
      const active = !!ctxRef?.state?.limitTrackerEnabled;
      if (active !== enabled) {
        enabled = active;
        if (enabled) start();
        else stop();
      } else if (enabled) {
        renderBadge();
      }
    },
    onRouteChange() {
      if (enabled) renderBadge();
    },
    dispose() {
      enabled = false;
      stop();
    }
  });
}

initLimitTracker();
