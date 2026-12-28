import { INITIAL_RENDER_PREFERENCE_KEY, isSavedChatRoute, type MainCoreApi, type MainScope } from './shared.ts';

interface LayoutSpec {
  mode?: 'ids' | 'exchanges';
  dynamic?: boolean;
  ids: string;
  owner: string;
  element: string;
  sideBySide: string;
  agent: string;
  groupIds: string;
  unwrap: string;
  repeat: string;
  store?: string;
  storeMap?: string;
  bKey?: string;
  oKey?: string;
}

interface AngularSignal<T> {
  (): T;
  set(value: T): void;
  update(fn: (value: T) => T): void;
  asReadonly(): AngularSignal<T>;
}

interface Snapshot {
  owner: unknown;
  ids: unknown[];
  start: number;
  count: number;
  first: unknown;
  last: unknown;
}

interface WorkSample {
  started: number;
  added: number;
  cost: number;
}

interface ProgressiveState {
  context: Record<string, unknown>;
  layout: LayoutSpec;
  owner: unknown;
  count: AngularSignal<number>;
  epoch: AngularSignal<number>;
  base: number;
  start: number | null;
  hiddenCount?: number;
  full: boolean;
  cancelled: boolean;
  route: string;
  timer: ReturnType<typeof setTimeout> | null;
  idle: number | null;
  frame: number | null;
  slice: unknown[] | null;
  work: WorkSample | null;
  costPerRow: number | null;
  frameInterval: number;
  revision: number;
  requested: number;
  needsObserver: boolean;
  observer: IntersectionObserver | null;
  scroller: HTMLElement | null | undefined;
  nearTop: boolean;
  olderIntent: boolean;
  touchY: number | null;
  pointerScroll: boolean;
  lastScrollTop?: number;
  committed?: Snapshot;
  pending?: Snapshot;
  commitPending?: boolean;
  reference: WeakRef<ProgressiveState>;
}

interface ScrollCheck {
  instance: Record<string, unknown>;
  element: Element;
  route: string;
  state: WeakRef<ProgressiveState>;
  version: number;
  lastState: WeakRef<ProgressiveState> | null;
  lastVersion: number;
  frame: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  args: unknown[];
  reference: WeakRef<ScrollCheck>;
}

interface ComponentMetadata {
  sa?: unknown[];
  oa?: unknown[];
  ka?: unknown[];
  da?: unknown[];
  type?: Function;
  template?: Function;
  inputs?: Record<string, unknown[]>;
  outputs?: Record<string, string>;
}

type IdleDeadlineLike = { timeRemaining?: () => number; didTimeout?: boolean } | undefined;

const win = window as unknown as {
  __slProgressiveChatRender?: unknown;
  __slInitialChatRender?: { status?: string };
  default_MakerSuite?: Record<string, unknown>;
  StudioLabCore: MainCoreApi;
  requestIdleCallback?: (cb: (deadline: IdleDeadlineLike) => void, opts?: { timeout?: number }) => number;
  cancelIdleCallback?: (id: number) => void;
  navigator?: Navigator & { scheduling?: { isInputPending?: (opts?: { includeContinuous?: boolean }) => boolean } };
};

function initProgressiveChatRender(): void {
  if (win.__slProgressiveChatRender) return;

  const { $, observe, scope } = win.StudioLabCore;

  const JUMP_SELECTOR = 'ms-scroll-rail, ms-items-scrollbar [data-test-item-id], .sl-toc-dash, .sl-toc-item';
  const SEARCH_SELECTOR = 'button[aria-label="Search (Ctrl /)"]';
  const REMAINING_ATTRIBUTE = 'data-sl-older-turns';
  const BATCH_SIZE = 20;
  const layouts: LayoutSpec[] = [
    { ids: 'd5', owner: 'Ipa', element: 'Ma', sideBySide: 'zq', agent: 'x_', groupIds: 'nE', unwrap: 'Wg', repeat: 'Fg' },
    { ids: 'T5', owner: 'Kqa', element: 'Oa', sideBySide: 'Tq', agent: 'j0', groupIds: 'yE', unwrap: 'Tg', repeat: 'Bg' },
    { mode: 'exchanges', ids: 'lK', owner: 'hoa', element: 'jb', sideBySide: 'Cy', agent: '', groupIds: '', unwrap: '', repeat: '', store: 'yb', storeMap: 'aa' }
  ];
  const states = new Set<WeakRef<ProgressiveState>>();
  const renderIndexes = new WeakMap<unknown[], unknown[] | null>();
  const scrollChecks = new WeakMap<object, ScrollCheck>();
  const pendingScrollChecks = new Set<WeakRef<ScrollCheck>>();
  const byContext = new WeakMap<object, object>();
  const stateByContext = new WeakMap<object, ProgressiveState>();
  let enabled = true;
  let status = 'waiting';
  let bootstrapTimer: ReturnType<typeof setTimeout> | null = null;
  let retainExport: (() => boolean) | null = null;
  let total = 0;
  let rendered = 0;
  let batches = 0;
  let batchSize = 0;
  let frameCost = 0;
  let scrollHookActive = false;
  let scrollChecksDeferred = 0;
  let scrollChecksRun = 0;
  let materializing = false;
  let materializedRoute: string | null = null;
  let removalObserver: (() => void) | null = null;
  let historyScope: MainScope | null = null;
  const bootstrapScope = scope();
  try { enabled = window.localStorage.getItem(INITIAL_RENDER_PREFERENCE_KEY) !== 'false'; } catch (_) {}

  Object.defineProperty(window, '__slProgressiveChatRender', {
    configurable: true,
    value: Object.freeze({
      version: 1,
      get enabled() { return enabled; },
      get status() { return status; },
      get total() { return total; },
      get rendered() { return rendered; },
      get batches() { return batches; },
      get batchSize() { return batchSize; },
      get frameCost() { return frameCost; },
      get scrollHookActive() { return scrollHookActive; },
      get scrollChecksDeferred() { return scrollChecksDeferred; },
      get scrollChecksRun() { return scrollChecksRun; }
    })
  });

  function cancelPending(state: ProgressiveState): void {
    if (state.timer !== null) clearTimeout(state.timer);
    if (state.idle !== null) win.cancelIdleCallback?.(state.idle);
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    state.timer = state.idle = state.frame = null;
  }

  function* activeStates(): Generator<ProgressiveState> {
    for (const reference of states) {
      const state = reference.deref();
      if (state) yield state;
      else states.delete(reference);
    }
  }

  function getSessionElement(state: ProgressiveState): Element | undefined {
    const key = state.layout.element;
    return key ? (state.context[key] as { nativeElement?: Element } | undefined)?.nativeElement : undefined;
  }

  function release(state: ProgressiveState): void {
    cancelPending(state);
    state.observer?.disconnect();
    state.observer = null;
    getSessionElement(state)?.removeAttribute(REMAINING_ATTRIBUTE);
    state.requested = 0;
    state.olderIntent = false;
    states.delete(state.reference);
    if (!states.size) {
      removalObserver?.();
      removalObserver = null;
      historyScope?.dispose();
      historyScope = null;
    }
  }

  function current(state: ProgressiveState): boolean {
    const connected = getSessionElement(state)?.isConnected;
    if (state.cancelled || connected === false || state.route !== window.location.href) {
      release(state);
      state.cancelled = true;
      return false;
    }
    return enabled && isSavedChatRoute() && !state.full && (state.start ?? 0) > 0;
  }

  function now(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  }

  function inputPending(): boolean {
    try { return win.navigator?.scheduling?.isInputPending?.({ includeContinuous: true }) === true; }
    catch (_) { return false; }
  }

  function historyInput(event: Event, apply: (state: ProgressiveState) => void): void {
    if (event.isTrusted === false) return;
    for (const state of activeStates()) {
      const scroller = state.scroller;
      if (current(state) && scroller && (event.target === scroller || scroller.contains(event.target as Node))) {
        if (state.requested > 0) state.olderIntent = false;
        else apply(state);
      }
    }
  }

  // Attach document capture listeners only while a partial render window is active.
  function ensureHistoryListeners(): void {
    if (historyScope) return;
    historyScope = scope();
    historyScope.on(document, 'wheel', event => historyInput(event, state => {
      state.olderIntent = (event as WheelEvent).deltaY < 0;
      maybeRequestOlder(state);
    }), { capture: true, passive: true });
    historyScope.on(document, 'touchstart', event => historyInput(event, state => {
      state.touchY = (event as TouchEvent).touches?.[0]?.clientY ?? null;
    }), { capture: true, passive: true });
    historyScope.on(document, 'touchmove', event => historyInput(event, state => {
      const next = (event as TouchEvent).touches?.[0]?.clientY;
      if (typeof next === 'number' && state.touchY !== null) {
        state.olderIntent = next > state.touchY;
        maybeRequestOlder(state);
      }
      state.touchY = typeof next === 'number' ? next : null;
    }), { capture: true, passive: true });
    historyScope.on(document, 'keydown', event => {
      const target = event.target as Element | null;
      if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;
      const ke = event as KeyboardEvent;
      if (['ArrowUp', 'PageUp', 'Home'].includes(ke.key) || (ke.key === ' ' && ke.shiftKey)) {
        historyInput(event, state => {
          state.olderIntent = true;
          maybeRequestOlder(state);
        });
      }
    }, true);
    historyScope.on(document, 'pointerdown', event => historyInput(event, state => {
      if (event.target !== state.scroller || !state.scroller) return;
      state.pointerScroll = true;
      state.lastScrollTop = state.scroller.scrollTop;
    }), { capture: true, passive: true });
    historyScope.on(document, 'pointerup', () => {
      for (const state of activeStates()) state.pointerScroll = false;
    }, { capture: true, passive: true });
    historyScope.on(document, 'scroll', event => historyInput(event, state => {
      if (event.target !== state.scroller || !state.scroller) return;
      if (state.pointerScroll) {
        const top = state.scroller.scrollTop;
        state.olderIntent = top < (state.lastScrollTop ?? top);
        state.lastScrollTop = top;
      }
      if (!state.observer && state.olderIntent) {
        state.nearTop = state.scroller.scrollTop <= state.scroller.clientHeight;
      }
      maybeRequestOlder(state);
    }), { capture: true, passive: true });
  }

  function watchRemoval(): void {
    ensureHistoryListeners();
    if (removalObserver) return;
    removalObserver = observe(document.documentElement || document, { childList: true, subtree: true }, records => {
      if (!records.some(record => record.removedNodes?.length)) return;
      for (const state of activeStates()) {
        if (!getSessionElement(state)?.isConnected) {
          release(state);
          state.cancelled = true;
        }
      }
    });
  }

  function requestOlder(state: ProgressiveState, count: number): void {
    if (!current(state)) return;
    state.olderIntent = false;
    if (state.requested > 0) return;
    state.requested = Math.min(BATCH_SIZE, Math.max(1, Math.floor(count)));
    schedule(state);
  }

  function maybeRequestOlder(state: ProgressiveState): void {
    if (state.olderIntent && state.nearTop) requestOlder(state, BATCH_SIZE);
  }

  function observeBoundary(state: ProgressiveState): void {
    if (!state.needsObserver) return;
    state.needsObserver = false;
    state.observer?.disconnect();
    state.observer = null;
    state.nearTop = false;
    const session = getSessionElement(state);
    state.scroller = session ? $<HTMLElement>('ms-autoscroll-container', session) : undefined;
    const oldest = session ? $('ms-chat-turn', session) : undefined;
    if (!state.scroller || !oldest || typeof IntersectionObserver !== 'function') return;
    const reference = state.reference;
    const observer = new IntersectionObserver(entries => {
      const active = reference.deref();
      if (!active || !current(active)) { observer.disconnect(); return; }
      active.nearTop = entries.some(entry => entry.target === oldest && entry.isIntersecting);
      maybeRequestOlder(active);
    }, { root: state.scroller, rootMargin: '100% 0px 0px', threshold: 0 });
    state.observer = observer;
    observer.observe(oldest);
  }

  function cancelScrollCheck(check: ScrollCheck | undefined): void {
    if (!check) return;
    if (check.frame !== null) cancelAnimationFrame(check.frame);
    if (check.timer !== null) clearTimeout(check.timer);
    check.frame = check.timer = null;
    pendingScrollChecks.delete(check.reference);
  }

  function cancelScrollChecks(): void {
    for (const reference of pendingScrollChecks) cancelScrollCheck(reference.deref());
    pendingScrollChecks.clear();
  }

  function partialWindow(element: Element | null | undefined): ProgressiveState | null {
    const session = element?.closest?.('ms-chat-session');
    if (!session) return null;
    for (const state of activeStates()) {
      if (getSessionElement(state) === session && current(state)) return state;
    }
    return null;
  }

  function sampleWork(state: ProgressiveState, phase: number): void {
    const work = state.work;
    if (!work) return;
    work.cost = Math.max(work.cost, now() - work.started - phase * state.frameInterval);
    if (phase !== 2) return;
    const cost = Math.max(0, work.cost);
    const perRow = Math.max(0.25, cost / work.added);
    state.costPerRow = state.costPerRow === null ? perRow : Math.max(perRow, state.costPerRow * 0.75 + perRow * 0.25);
    frameCost = cost;
    state.work = null;
  }

  function schedule(state: ProgressiveState): void {
    if (state.timer !== null || state.idle !== null || state.frame !== null || !current(state) ||
        (!state.requested && !state.work && !state.needsObserver)) return;
    const advance = (deadline?: IdleDeadlineLike) => {
      state.idle = null;
      state.timer = null;
      if (!current(state) || !state.requested) return;
      const remaining = typeof deadline?.timeRemaining === 'function' ? deadline.timeRemaining() : state.frameInterval / 2;
      if (inputPending() || (!(remaining > 0) && !deadline?.didTimeout)) { schedule(state); return; }
      const budget = Math.min(Math.max(remaining, 0), state.frameInterval / 2);
      batchSize = Math.min(state.requested, BATCH_SIZE, Math.max(1, Math.floor(budget / (state.costPerRow ?? 0.25))));
      state.requested -= batchSize;
      batches++;
      state.count.update(value => value + batchSize);
    };
    state.frame = requestAnimationFrame(() => {
      state.frame = null;
      if (!current(state)) return;
      sampleWork(state, 1);
      const firstFrame = now();
      state.frame = requestAnimationFrame(() => {
        state.frame = null;
        if (!current(state)) return;
        const interval = now() - firstFrame;
        if (interval >= 4) state.frameInterval = Math.min(state.frameInterval, interval);
        sampleWork(state, 2);
        observeBoundary(state);
        if (!state.requested) return;
        if (inputPending()) { schedule(state); return; }
        if (typeof win.requestIdleCallback === 'function' && typeof win.cancelIdleCallback === 'function') {
          state.idle = win.requestIdleCallback(advance, { timeout: 2000 });
        } else {
          state.timer = setTimeout(advance, 0);
        }
      });
    });
  }

  function callMethod(target: Record<string, unknown>, key: string): unknown {
    const fn = target[key];
    return typeof fn === 'function' ? Reflect.apply(fn, target, []) : undefined;
  }

  function boundary(state: ProgressiveState, ids: unknown[], start: number): number | null {
    const store = state.context.A as { F?: () => unknown } | undefined;
    const entities = store?.F?.();
    if (!(entities instanceof Map)) return null;
    let result = start;
    while (result > 0 && entities.get(ids[result])?.thought && entities.get(ids[result - 1])?.thought) result--;
    if (callMethod(state.context, state.layout.agent)) {
      const groups = callMethod(state.context, 'turns');
      if (!Array.isArray(groups)) return null;
      const group = groups.find(item =>
        Array.isArray((item as Record<string, unknown>)?.[state.layout.groupIds]) &&
        ((item as Record<string, unknown>)[state.layout.groupIds] as unknown[]).includes(ids[result])
      ) as Record<string, unknown[]> | undefined;
      if (!group) return null;
      const first = ids.indexOf(group[state.layout.groupIds][0]);
      if (first < 0 || first > result) return null;
      result = first;
    }
    // A partial native activity group can otherwise render no visible first row.
    return start - result <= 200 ? result : null;
  }

  function visibleIds(state: ProgressiveState): unknown {
    state.epoch();
    const tick = state.count();
    const ids = callMethod(state.context, state.layout.ids);
    const owner = callMethod(state.context, state.layout.owner);
    if (!Array.isArray(ids)) return ids;
    if (state.owner !== owner) {
      cancelPending(state);
      state.observer?.disconnect();
      state.observer = null;
      state.owner = owner;
      state.base = tick;
      state.start = null;
      state.full = false;
      state.cancelled = false;
      state.route = window.location.href;
      state.slice = null;
      state.work = null;
      state.costPerRow = null;
      state.requested = 0;
      state.olderIntent = false;
    }
    total = ids.length;
    if (!enabled || !isSavedChatRoute() || state.cancelled || state.full ||
        materializedRoute === window.location.href || callMethod(state.context, state.layout.sideBySide)) {
      state.full = true;
      release(state);
      rendered = ids.length;
      return windowIds(state, ids, 0);
    }
    if (!ids.length) { release(state); rendered = 0; return windowIds(state, ids, 0); }
    const candidate = Math.max(0, ids.length - BATCH_SIZE - (tick - state.base));
    const start = boundary(state, ids, Math.min(state.start ?? candidate, candidate));
    if (start === null) {
      state.full = true;
      release(state);
      rendered = ids.length;
      return windowIds(state, ids, 0);
    }
    state.start = start;
    rendered = ids.length - start;
    if (start === 0) release(state);
    else { states.add(state.reference); watchRemoval(); }
    return windowIds(state, ids, start);
  }

  function windowIds(state: ProgressiveState, ids: unknown[], start: number): unknown[] {
    let selected = ids;
    if (start > 0) {
      selected = state.slice as unknown[];
      if (!selected || selected.length !== ids.length - start || selected.some((id, index) => id !== ids[start + index])) {
        selected = ids.slice(start);
        state.slice = selected;
        if (selected.every(id => typeof id === 'string')) renderIndexes.set(selected, null);
      }
    }
    const next: Snapshot = { owner: state.owner, ids: selected, start, count: ids.length, first: ids[start], last: ids[ids.length - 1] };
    const previous = state.committed;
    state.hiddenCount = start;
    state.pending = next;
    state.commitPending = !previous || (Object.keys(next) as Array<keyof Snapshot>).some(key => next[key] !== previous[key]);
    return selected;
  }

  function isValidExchangeList(value: unknown): value is Array<{ entries: unknown[] }> {
    if (!Array.isArray(value)) return false;
    for (let i = 0; i < value.length; i++) {
      const item = value[i] as { entries?: unknown } | null;
      if (!item || !Array.isArray(item.entries)) return false;
    }
    return true;
  }

  function countExchangeChunks(exchanges: Array<{ entries: unknown[] }>, end = exchanges.length): number {
    let sum = 0;
    for (let i = 0; i < end; i++) sum += exchanges[i].entries.length;
    return sum;
  }

  function windowExchanges(
    state: ProgressiveState,
    exchanges: Array<{ entries: unknown[] }>,
    start: number,
    totalChunks: number,
    hiddenChunks: number
  ): Array<{ entries: unknown[] }> {
    let selected = exchanges;
    if (start > 0) {
      const cached = state.slice as Array<{ entries: unknown[] }> | null;
      if (!cached || cached.length !== exchanges.length - start || cached.some((item, index) => item !== exchanges[start + index])) {
        selected = exchanges.slice(start);
        state.slice = selected;
      } else {
        selected = cached;
      }
    }
    const next: Snapshot = {
      owner: state.owner,
      ids: selected,
      start: hiddenChunks,
      count: totalChunks,
      first: exchanges[start],
      last: exchanges[exchanges.length - 1]
    };
    const previous = state.committed;
    state.hiddenCount = hiddenChunks;
    state.pending = next;
    state.commitPending = !previous || (Object.keys(next) as Array<keyof Snapshot>).some(key => next[key] !== previous[key]);
    return selected;
  }

  function visibleExchanges(state: ProgressiveState): unknown {
    state.epoch();
    const tick = state.count();
    const exchanges = callMethod(state.context, state.layout.ids);
    const owner = callMethod(state.context, state.layout.owner);
    if (!Array.isArray(exchanges)) return exchanges;
    if (state.owner !== owner) {
      cancelPending(state);
      state.observer?.disconnect();
      state.observer = null;
      state.owner = owner;
      state.base = tick;
      state.start = null;
      state.hiddenCount = 0;
      state.full = false;
      state.cancelled = false;
      state.route = window.location.href;
      state.slice = null;
      state.work = null;
      state.costPerRow = null;
      state.requested = 0;
      state.olderIntent = false;
    }
    if (!isValidExchangeList(exchanges)) {
      state.full = true;
      release(state);
      return exchanges;
    }
    const totalChunks = countExchangeChunks(exchanges);
    total = totalChunks;
    if (!enabled || !isSavedChatRoute() || state.cancelled || state.full ||
        materializedRoute === window.location.href || callMethod(state.context, state.layout.sideBySide)) {
      state.full = true;
      release(state);
      rendered = totalChunks;
      return windowExchanges(state, exchanges, 0, totalChunks, 0);
    }
    if (!exchanges.length || totalChunks === 0) {
      release(state);
      rendered = 0;
      return windowExchanges(state, exchanges, 0, 0, 0);
    }
    const targetChunks = BATCH_SIZE + Math.max(0, tick - state.base);
    let accumulated = 0;
    let candidate = exchanges.length - 1;
    while (candidate > 0) {
      accumulated += exchanges[candidate].entries.length;
      if (accumulated >= targetChunks) break;
      candidate--;
    }
    const start = Math.min(state.start ?? candidate, candidate);
    if (start <= 0) {
      state.start = 0;
      release(state);
      rendered = totalChunks;
      return windowExchanges(state, exchanges, 0, totalChunks, 0);
    }
    const hiddenChunks = countExchangeChunks(exchanges, start);
    state.start = start;
    rendered = totalChunks - hiddenChunks;
    states.add(state.reference);
    watchRemoval();
    return windowExchanges(state, exchanges, start, totalChunks, hiddenChunks);
  }

  function cacheAuthorLookup(metadata: ComponentMetadata): void {
    const prototype = metadata.type?.prototype as Record<string, unknown> | undefined;
    if (!prototype) return;
    const candidates = Object.entries(Object.getOwnPropertyDescriptors(prototype)).filter(([name, descriptor]) => {
      if (name === 'constructor' || typeof descriptor.value !== 'function' || !descriptor.configurable || !descriptor.writable) return false;
      const source = Function.prototype.toString.call(descriptor.value).replace(/\s+/g, '');
      return /^[\w$]+\(([\w$]+),([\w$]+)\)\{var([\w$]+)=\2\.indexOf\(\1\);if\(\3===0\)return!0;var([\w$]+)=this\.[\w$]+\.[\w$]+\(\);\1=\4\.get\(\1\);\2=\4\.get\(\2\[\3-1\]\);return\1&&\2\?\1\.role!==\2\.role:!0;?\}$/.test(source);
    });
    if (candidates.length !== 1) return;
    const [name, descriptor] = candidates[0];
    const original = descriptor.value as Function;
    Object.defineProperty(prototype, name, {
      ...descriptor,
      value: function (this: unknown, _id: unknown, ids: unknown[]) {
        if (!enabled || !renderIndexes.has(ids)) return Reflect.apply(original, this, arguments);
        let proxy = renderIndexes.get(ids);
        if (!proxy) {
          const indexes = new Map<unknown, number>();
          for (let index = 0; index < ids.length; index++) {
            if (!indexes.has(ids[index])) indexes.set(ids[index], index);
          }
          proxy = new Proxy(ids, {
            get(target, property, receiver) {
              if (property === 'indexOf') return (value: unknown) => indexes.get(value) ?? -1;
              return Reflect.get(target, property, receiver);
            }
          });
          renderIndexes.set(ids, proxy);
        }
        const args = Array.from(arguments);
        args[1] = proxy;
        return Reflect.apply(original, this, args);
      }
    });
  }

  // Check metadata.sa (Dec 25), metadata.oa (Dec 22), metadata.ka (Dec 4), metadata.da (Oct 20), then structural fallback.
  function getSelectors(metadata: ComponentMetadata | undefined): unknown[] | null {
    if (Array.isArray(metadata?.sa)) return metadata.sa;
    if (Array.isArray(metadata?.oa)) return metadata.oa;
    if (Array.isArray(metadata?.ka)) return metadata.ka;
    if (Array.isArray(metadata?.da)) return metadata.da;
    if (!metadata || typeof metadata !== 'object') return null;
    for (const key of Object.getOwnPropertyNames(metadata)) {
      const desc = Object.getOwnPropertyDescriptor(metadata, key);
      const val = desc && 'value' in desc ? desc.value : undefined;
      if (Array.isArray(val) && val.length === 1 && Array.isArray(val[0]) && val[0].length === 1 &&
          typeof val[0][0] === 'string' && /^ms-[a-z-]+$/.test(val[0][0])) {
        return val;
      }
    }
    return null;
  }

  function isForwardRefLike(source: string): boolean {
    if (source.includes('__forward_ref__')) return true;
    const compact = source.replace(/\s+/g, '');
    const match = compact.match(/^(?:function[\w$]*\(([\w$]+)\)\{|\(?([\w$]+)\)?=>\{)([\s\S]+)\}$/);
    if (!match) return false;
    const param = match[1] || match[2];
    const body = match[3];
    const escaped = param.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^(?:${escaped}\\.[\\w$]+=[^;{}]+;return${escaped}|return\\(?${escaped}\\.[\\w$]+=[^;{}]+,${escaped}\\)?);?$`).test(body);
  }

  function looksLikeComponentFactory(fn: unknown): fn is Function {
    if (typeof fn !== 'function') return false;
    const source = Function.prototype.toString.call(fn);
    // Reject hot-path Ivy instructions (e.g. _.x = ɵɵadvance), async/generator helpers (_.w), and forwardRef.
    if (isForwardRefLike(source) ||
        /\bPromise\b|__awaiter|\bGenerator\b|\.next\(|\.throw\(|Symbol\.|^\s*async\b|function\s*\*/.test(source)) {
      return false;
    }
    return /\btemplate\b/.test(source);
  }

  function coalesceScrollChecks(metadata: ComponentMetadata): void {
    const selectors = getSelectors(metadata);
    if (JSON.stringify(selectors) !== '[["ms-autoscroll-container"]]' ||
        typeof metadata.type !== 'function' || typeof WeakRef !== 'function') return;
    const prototype = metadata.type.prototype as Record<string, unknown>;
    const methods = Object.entries(Object.getOwnPropertyDescriptors(prototype));
    const candidates: Array<{ name: string; descriptor: PropertyDescriptor; match: RegExpMatchArray }> = [];
    const destroys: Array<{ name: string; descriptor: PropertyDescriptor; observer: string }> = [];
    for (const [name, descriptor] of methods) {
      if (name === 'constructor' || typeof descriptor.value !== 'function' || !descriptor.configurable || !descriptor.writable) continue;
      const source = Function.prototype.toString.call(descriptor.value).replace(/\s+/g, '');
      const match = source.match(/^[\w$]+\(\)\{var([\w$]+)=this\.([\w$]+)\.nativeElement;this\.([\w$]+)\(\)&&Math\.max\(0,Math\.floor\(\1\.scrollTop\)\)===0&&this\.([\w$]+)!==0&&\(\1\.scrollTop=this\.([\w$]+)\);([\w$]+)\(this\);?\}$/);
      if (match && metadata.inputs?.[match[3]]?.[1] === 'smooth') candidates.push({ name, descriptor, match });
      const destroy = source.match(/^[\w$]+\(\)\{this\.([\w$]+)\.disconnect\(\);?\}$/);
      if (destroy) destroys.push({ name, descriptor, observer: destroy[1] });
    }
    if (candidates.length !== 1 || destroys.length !== 1) return;
    const { name, descriptor, match } = candidates[0];
    const destroy = destroys[0];
    const constructor = Function.prototype.toString.call(metadata.type).replace(/\s+/g, '');
    if (!constructor.includes('this.' + destroy.observer + '=newResizeObserver(') ||
        !['isScrollable', 'scrolledToTop', 'scrolledToBottom', 'isScrolledBottom'].every(output => Object.values(metadata.outputs || {}).includes(output))) return;
    const original = descriptor.value as Function;
    const elementProperty = match[2];
    const smoothProperty = match[3];
    const eligible = (check: ScrollCheck) => {
      const state = check.state.deref();
      return !!(enabled && isSavedChatRoute() && check.route === window.location.href && check.element.isConnected &&
        !callMethod(check.instance, smoothProperty) && state && partialWindow(check.element) === state);
    };
    Object.defineProperty(prototype, name, {
      ...descriptor,
      value: function (this: Record<string, unknown>) {
        let check = scrollChecks.get(this);
        let state: ProgressiveState | null = null;
        let element: Element | undefined;
        try {
          element = (this[elementProperty] as { nativeElement?: Element } | undefined)?.nativeElement;
          if (enabled && isSavedChatRoute() && !callMethod(this, smoothProperty)) state = partialWindow(element);
        } catch (_) {}
        if (!state || !element) {
          cancelScrollCheck(check);
          if (check) check.lastState = null;
          return Reflect.apply(original, this, arguments);
        }
        scrollChecksDeferred++;
        if (!check) {
          const created: ScrollCheck = {
            instance: this,
            element,
            route: window.location.href,
            state: state.reference,
            version: state.revision,
            lastState: null,
            lastVersion: -1,
            frame: null,
            timer: null,
            args: [],
            reference: null as unknown as WeakRef<ScrollCheck>
          };
          created.reference = new WeakRef(created);
          check = created;
          scrollChecks.set(this, check);
        }
        if (check.lastState === state.reference && check.lastVersion === state.revision) return;
        check.element = element;
        check.route = window.location.href;
        check.state = state.reference;
        check.version = state.revision;
        check.args = Array.from(arguments);
        if (check.frame !== null || check.timer !== null) return;
        const activeCheck = check;
        pendingScrollChecks.add(activeCheck.reference);
        activeCheck.frame = requestAnimationFrame(() => {
          activeCheck.frame = null;
          if (!eligible(activeCheck)) { cancelScrollCheck(activeCheck); return; }
          // Run after browser paint rather than forcing layout during Angular's write pass.
          activeCheck.timer = setTimeout(() => {
            activeCheck.timer = null;
            pendingScrollChecks.delete(activeCheck.reference);
            if (!eligible(activeCheck)) return;
            activeCheck.lastState = activeCheck.state;
            activeCheck.lastVersion = activeCheck.version;
            scrollChecksRun++;
            Reflect.apply(original, activeCheck.instance, activeCheck.args);
          }, 0);
        });
      }
    });
    Object.defineProperty(prototype, destroy.name, {
      ...destroy.descriptor,
      value: function (this: Record<string, unknown>) {
        cancelScrollCheck(scrollChecks.get(this));
        scrollChecks.delete(this);
        const state = partialWindow((this[elementProperty] as { nativeElement?: Element } | undefined)?.nativeElement);
        if (state) { release(state); state.cancelled = true; }
        return Reflect.apply(destroy.descriptor.value as Function, this, arguments);
      }
    });
    scrollHookActive = true;
  }

  function findSessionElementKey(context: Record<string, unknown>, preferred: string): string | null {
    if (preferred) {
      const ref = context[preferred] as { nativeElement?: Element } | undefined;
      if (ref?.nativeElement?.tagName === 'MS-CHAT-SESSION') return preferred;
    }
    for (const key of Object.getOwnPropertyNames(context)) {
      const desc = Object.getOwnPropertyDescriptor(context, key);
      const val = desc && 'value' in desc ? (desc.value as { nativeElement?: Element } | undefined) : undefined;
      if (val && typeof val === 'object' && val.nativeElement?.tagName === 'MS-CHAT-SESSION') return key;
    }
    return null;
  }

  function makeProxy(context: Record<string, unknown>, signal: <T>(initial: T) => AngularSignal<T>, layout: LayoutSpec): object {
    if (!context || typeof WeakRef !== 'function') return context;
    const isExchangeLayout = layout.mode === 'exchanges';
    let effectiveLayout = layout;
    if (isExchangeLayout) {
      const elementKey = findSessionElementKey(context, layout.element);
      if (!elementKey) {
        if (layout.dynamic) return context;
      } else if (elementKey !== layout.element) {
        effectiveLayout = { ...layout, element: elementKey };
      }
      if (typeof context[effectiveLayout.owner] !== 'function' || typeof context[effectiveLayout.sideBySide] !== 'function') {
        return context;
      }
      if (!effectiveLayout.dynamic) {
        const descriptor = Object.getOwnPropertyDescriptor(context, effectiveLayout.ids);
        const storeObj = effectiveLayout.store ? (context[effectiveLayout.store] as Record<string, unknown> | undefined) : undefined;
        const storeFn = effectiveLayout.storeMap ? storeObj?.[effectiveLayout.storeMap] : undefined;
        if (typeof context[effectiveLayout.ids] !== 'function' || typeof context.fL !== 'function' ||
            typeof storeFn !== 'function' || (descriptor && descriptor.configurable === false && descriptor.writable === false)) {
          return context;
        }
      }
    } else {
      const descriptor = Object.getOwnPropertyDescriptor(context, effectiveLayout.ids);
      const store = context.A as { F?: unknown } | undefined;
      if (typeof context[effectiveLayout.ids] !== 'function' || typeof context[effectiveLayout.owner] !== 'function' ||
          typeof store?.F !== 'function' || (descriptor && descriptor.configurable === false && descriptor.writable === false)) {
        return context;
      }
    }
    const state: ProgressiveState = {
      context,
      layout: effectiveLayout,
      owner: undefined,
      count: signal(0),
      epoch: signal(0),
      base: 0,
      start: null,
      full: false,
      cancelled: false,
      route: window.location.href,
      timer: null,
      idle: null,
      frame: null,
      slice: null,
      work: null,
      costPerRow: null,
      frameInterval: 16,
      revision: 0,
      requested: 0,
      needsObserver: false,
      observer: null,
      scroller: null,
      nearTop: false,
      olderIntent: false,
      touchY: null,
      pointerScroll: false,
      reference: null as unknown as WeakRef<ProgressiveState>
    };
    const methods = new Map<PropertyKey, { original: Function; bound: Function }>();
    state.reference = new WeakRef(state);
    const read = () => {
      try {
        if (isExchangeLayout && !state.layout.ids) return undefined;
        return isExchangeLayout ? visibleExchanges(state) : visibleIds(state);
      }
      catch (_) {
        state.full = true;
        release(state);
        if (!state.layout.ids) return undefined;
        const raw = callMethod(context, state.layout.ids);
        if (isExchangeLayout && isValidExchangeList(raw)) {
          const totalChunks = countExchangeChunks(raw);
          total = rendered = totalChunks;
          return windowExchanges(state, raw, 0, totalChunks, 0);
        }
        if (Array.isArray(raw)) {
          total = rendered = raw.length;
          return isExchangeLayout ? raw : windowIds(state, raw, 0);
        }
        return raw;
      }
    };
    const proxy = new Proxy(context, {
      get(target, property) {
        if (state.layout.ids && property === state.layout.ids) return read;
        const value = Reflect.get(target, property, target);
        if (typeof value !== 'function' || Object.hasOwn(target, property)) return value;
        let prototype: object | null = Object.getPrototypeOf(target);
        while (prototype && prototype !== Object.prototype && !Object.hasOwn(prototype, property)) {
          prototype = Object.getPrototypeOf(prototype);
        }
        if (!prototype || prototype === Object.prototype) return value;
        const cached = methods.get(property);
        if (cached?.original !== value) methods.set(property, { original: value, bound: value.bind(target) });
        return methods.get(property)!.bound;
      }
    });
    stateByContext.set(context, state);
    return proxy;
  }

  function materializeAll(restore = true): void {
    if (materializing) return;
    materializing = true;
    materializedRoute = window.location.href;
    cancelScrollChecks();
    try {
      if (restore) window.dispatchEvent(new CustomEvent('__sl_restoreAllTurns'));
      for (const state of activeStates()) {
        release(state);
        state.full = true;
        state.epoch.update(value => value + 1);
      }
    } finally { materializing = false; }
  }

  window.addEventListener('__sl_restoreAllTurns', () => materializeAll(false));
  window.addEventListener('__sl_bulkCleanupStart', () => materializeAll(false));
  window.addEventListener('__sl_requestOlderTurns', (event: Event) => {
    const count = (event as CustomEvent)?.detail?.count;
    if (typeof count !== 'number' || !Number.isFinite(count)) return;
    for (const state of activeStates()) requestOlder(state, count);
  });

  window.addEventListener('__sl_initialChatRenderToggle', (event: Event) => {
    const detail = (event as CustomEvent)?.detail as { enabled?: unknown; persist?: unknown } | undefined;
    if (typeof detail?.enabled !== 'boolean') return;
    const changed = enabled !== detail.enabled;
    enabled = detail.enabled;
    if (detail.persist === true) {
      try { window.localStorage.setItem(INITIAL_RENDER_PREFERENCE_KEY, String(enabled)); } catch (_) {}
    }
    if (changed && !enabled) materializeAll();
  });
  window.addEventListener('__sl_routeChanged', () => {
    cancelScrollChecks();
    for (const state of activeStates()) {
      if (state.route !== window.location.href) {
        release(state);
        state.cancelled = true;
        byContext.delete(state.context);
        stateByContext.delete(state.context);
      }
    }
    if (materializedRoute !== window.location.href) materializedRoute = null;
  });
  window.addEventListener('pagehide', () => {
    cancelScrollChecks();
    for (const state of activeStates()) { release(state); state.cancelled = true; }
    states.clear();
    removalObserver?.();
    removalObserver = null;
    historyScope?.dispose();
    historyScope = null;
    materializedRoute = null;
  });
  document.addEventListener('keydown', event => {
    const key = event.key?.toLowerCase();
    const target = event.target as Element | null;
    const activation = (key === 'enter' || key === ' ' || key === 'spacebar') &&
      target?.closest?.(JUMP_SELECTOR + ', ' + SEARCH_SELECTOR);
    if (activation || key === 'f3' || ((event.ctrlKey || event.metaKey) &&
        (key === 'f' || key === 'p' || key === '/' || event.code === 'Slash'))) materializeAll();
  }, true);
  window.addEventListener('beforeprint', () => materializeAll());
  document.addEventListener('pointerdown', event => {
    if ((event.target as Element | null)?.closest?.(JUMP_SELECTOR + ', ' + SEARCH_SELECTOR)) materializeAll();
  }, true);

  function compatibleSignal(factory: unknown): factory is <T>(initial: T) => AngularSignal<T> {
    if (typeof factory !== 'function') return false;
    const source = Function.prototype.toString.call(factory);
    if (!source.includes('.asReadonly') || !source.includes('.set') || !source.includes('.update')) return false;
    const probe = factory(0) as AngularSignal<number> | undefined;
    if (typeof probe !== 'function' || typeof probe.set !== 'function' || typeof probe.update !== 'function' ||
        typeof probe.asReadonly !== 'function' || probe() !== 0) return false;
    probe.set(1);
    return probe() === 1;
  }

  function findIvyHelper(namespace: Record<string, unknown>, preferred: string, matcher: RegExp): string | null {
    const check = (key: string): boolean => {
      const desc = Object.getOwnPropertyDescriptor(namespace, key);
      if (!desc || !('value' in desc) || typeof desc.value !== 'function' || !desc.configurable || !desc.writable) return false;
      try { return matcher.test(Function.prototype.toString.call(desc.value).replace(/\s+/g, ' ')); }
      catch (_) { return false; }
    };
    if (check(preferred)) return preferred;
    for (const key of Object.getOwnPropertyNames(namespace)) {
      if (key === preferred) continue;
      if (check(key)) return key;
    }
    return null;
  }

  function extractExchangeListKey(childTpl: Function, oKey: string): string | null {
    try {
      const src = Function.prototype.toString.call(childTpl).replace(/\s+/g, '');
      const escapedO = oKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = src.match(new RegExp('(?:[\\w$]+=_\\.' + escapedO + '\\(\\)[,;]|_\\.' + escapedO + '\\(\\)\\.)[\\w$]+\\((?:[\\w$]+\\.)?([\\w$]+)\\(\\)\\)')) ||
        src.match(/_\.[\w$]+\((?:[\w$]+=_[\w$.]+\(\),[\w$]+\.)?[\w$]*\.?([\w$]+)\(\)\)/);
      if (m && m[1]) return m[1];
      const simple = src.match(/\.([A-Za-z_$][\w$]*)\(\)\)\s*\}?$/);
      return simple ? simple[1] : null;
    } catch (_) {
      return null;
    }
  }

  function compatibleTemplate(metadata: ComponentMetadata, namespace: Record<string, unknown>): LayoutSpec | null {
    const selectors = getSelectors(metadata);
    if (!selectors || selectors.length !== 1 ||
        JSON.stringify(selectors[0]) !== '["ms-chat-session"]' || typeof metadata.template !== 'function') return null;
    const source = Function.prototype.toString.call(metadata.template).replace(/\s+/g, '');
    if (!source.includes('"ms-autoscroll-container"')) return null;
    if (source.includes('"scroll"') && source.includes('"keydown"')) {
      const legacy = layouts.find(layout => layout.mode !== 'exchanges' &&
        new RegExp('\\b([\\w$]+)=([\\w$]+)\\.' + layout.unwrap + '\\(([\\w$]+)\\.' + layout.ids + '\\(\\)\\)').test(source) &&
        new RegExp('\\.' + layout.repeat + '\\([\\w$]+\\)').test(source));
      if (legacy) return legacy;
    }
    if (!source.includes('"programmaticScroll"')) return null;
    const bKey = findIvyHelper(namespace, 'B', /NgControlFlow/);
    const oKey = findIvyHelper(namespace, 'O', /function\([\w$]+=1\)\{for\(.*\[14\].*\[8\]\}/);
    const known = layouts.find(layout => layout.mode === 'exchanges');
    if (known && /\.fL\(\)/.test(source) && /\.hoa\(\)/.test(source) && /\.Cy\(\)/.test(source) &&
        new RegExp('_\\.' + (bKey || 'B') + '\\(\\d+,[\\w$]+,2,0\\)').test(source)) {
      return { ...known, bKey: bKey || 'B', oKey: oKey || 'O' };
    }
    if (!bKey || !oKey) return null;
    const sideBySideEntry = Object.entries(metadata.inputs || {}).find(([, val]) => Array.isArray(val) && val[1] === 'isSideBySide');
    const sideBySideKey = sideBySideEntry?.[0];
    if (!sideBySideKey) return null;
    const slotMatch = source.match(new RegExp('_\\.' + bKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\((\\d+),[\\w$]+,2,0\\)'));
    if (!slotMatch) return null;
    const slot = slotMatch[1];
    const ownerMatch = source.match(new RegExp('\\(\\(?[\\w$]+=\\w+\\.([\\w$]+)\\(\\)\\)\\?' + slot + ':-1|\\b\\w+\\.([\\w$]+)\\(\\)\\?' + slot + ':-1'));
    const ownerKey = ownerMatch?.[1] || ownerMatch?.[2];
    if (!ownerKey) return null;
    return {
      mode: 'exchanges',
      dynamic: true,
      ids: '',
      owner: ownerKey,
      element: '',
      sideBySide: sideBySideKey,
      agent: '',
      groupIds: '',
      unwrap: '',
      repeat: '',
      bKey,
      oKey
    };
  }

  function finish(nextStatus: string): void {
    status = nextStatus;
    if (bootstrapTimer !== null) clearTimeout(bootstrapTimer);
    bootstrapTimer = null;
    bootstrapScope.dispose();
    retainExport = null;
  }

  function findSignalFactory(namespace: Record<string, unknown>): (<T>(initial: T) => AngularSignal<T>) | null {
    for (const key of ['P', 'N']) {
      const candidate = namespace[key];
      if (compatibleSignal(candidate)) return candidate;
    }
    for (const key of Object.getOwnPropertyNames(namespace)) {
      if (key === 'P' || key === 'N') continue;
      const desc = Object.getOwnPropertyDescriptor(namespace, key);
      if (!desc || !('value' in desc) || typeof desc.value !== 'function' || desc.value.length > 2) continue;
      try {
        if (compatibleSignal(desc.value)) return desc.value;
      } catch (_) {}
    }
    return null;
  }

  function watchExport(namespace: unknown): void {
    if (!namespace || typeof namespace !== 'object') { finish('unsupported'); return; }
    const ns = namespace as Record<string, unknown>;
    const names = ['Oe', 'gf', 'x', 'w'];
    const extras: string[] = [];
    for (const key of Object.getOwnPropertyNames(ns)) {
      if (names.includes(key) || extras.length >= 2) continue;
      const desc = Object.getOwnPropertyDescriptor(ns, key);
      if (!desc || !('value' in desc) || !desc.configurable || !desc.writable || typeof desc.value !== 'function') continue;
      try {
        const src = Function.prototype.toString.call(desc.value);
        if (src.length < 1500 && /\btemplate\b/.test(src) && /Object\.assign/.test(src) && !isForwardRefLike(src) && looksLikeComponentFactory(desc.value)) {
          extras.push(key);
        }
      } catch (_) {}
    }
    const retain = [...names, ...extras].map(name => watchComponentExport(ns, name)).filter((fn): fn is () => boolean => Boolean(fn));
    if (!retain.length) { finish('unsupported'); return; }
    retainExport = () => retain.reduce((active, watch) => watch() || active, false);
  }

  function watchComponentExport(namespace: Record<string, unknown>, name: string): (() => boolean) | null {
    const descriptor = Object.getOwnPropertyDescriptor(namespace, name);
    if (descriptor && (!('value' in descriptor) || !descriptor.configurable || !descriptor.writable)) {
      return null;
    }
    if (descriptor && typeof descriptor.value === 'function' && !looksLikeComponentFactory(descriptor.value)) {
      return null;
    }
    let assigned = !!descriptor;
    let original: unknown = descriptor?.value;
    let wrapper: Function | null = null;
    const wrap = (native: unknown): unknown => {
      if (!looksLikeComponentFactory(native)) {
        wrapper = null;
        return native;
      }
      wrapper = function (this: unknown, metadata: ComponentMetadata) {
        const selectors = getSelectors(metadata);
        if (selectors && selectors.some(selector => Array.isArray(selector) && selector[0] === 'ms-autoscroll-container')) {
          try { coalesceScrollChecks(metadata); } catch (_) {}
        }
        if (selectors && selectors.some(selector => Array.isArray(selector) && selector[0] === 'ms-chat-session')) {
          let layout: LayoutSpec | null = null;
          let signal: (<T>(initial: T) => AngularSignal<T>) | null = null;
          try {
            signal = findSignalFactory(namespace);
            if (signal) layout = compatibleTemplate(metadata, namespace);
          } catch (_) {}
          if (!layout || typeof metadata.template !== 'function' || !signal) {
            finish('unsupported');
            return Reflect.apply(native, this, arguments);
          }
          const template = metadata.template;
          const matchedLayout = layout;
          const isExchangeLayout = matchedLayout.mode === 'exchanges';
          try { cacheAuthorLookup(metadata); } catch (_) {}
          const commitIfPending = (state: ProgressiveState | undefined, started: number): void => {
            if (!state) return;
            if (state.commitPending && state.pending) {
              const previous = state.committed;
              const oldCount = previous && previous.owner === state.pending.owner ? previous.count - previous.start : 0;
              const added = state.pending.count - state.pending.start - oldCount;
              if (added > 0 && (state.start ?? 0) > 0 && !state.full) {
                const parentCost = now() - started;
                state.work = state.work
                  ? { started: state.work.started, added: state.work.added + added, cost: state.work.cost + parentCost }
                  : { started, added, cost: parentCost };
              }
              state.committed = state.pending;
              state.commitPending = false;
              state.revision++;
              state.needsObserver = (state.start ?? 0) > 0 && !state.full;
              const session = getSessionElement(state);
              const hidden = state.hiddenCount ?? state.start ?? 0;
              if (hidden > 0 && !state.full && enabled && state.route === window.location.href) {
                session?.setAttribute(REMAINING_ATTRIBUTE, String(hidden));
              } else {
                session?.removeAttribute(REMAINING_ATTRIBUTE);
              }
              window.dispatchEvent(new CustomEvent('__sl_chatRenderCommitted'));
            }
            schedule(state);
          };
          const bKey = matchedLayout.bKey || 'B';
          const oKey = matchedLayout.oKey || 'O';
          const wrapExchangeListView = (listTemplate: Function, dynamicIdsKey: string | null): Function => {
            return function (this: unknown, rf: number, viewCtx: unknown) {
              if (!(rf & 2)) return Reflect.apply(listTemplate, this, arguments);
              const oDesc = Object.getOwnPropertyDescriptor(namespace, oKey);
              if (typeof namespace[oKey] !== 'function' || (oDesc && (!oDesc.configurable || !oDesc.writable))) {
                return Reflect.apply(listTemplate, this, arguments);
              }
              const prevO = namespace[oKey] as Function;
              let touchedState: ProgressiveState | undefined;
              const started = now();
              let complete = false;
              const wrappedO = function (this: unknown) {
                const raw = Reflect.apply(prevO, this, arguments);
                if (raw && typeof raw === 'object') {
                  const state = stateByContext.get(raw);
                  if (state) {
                    touchedState = state;
                    if (dynamicIdsKey && !state.layout.ids) {
                      const desc = Object.getOwnPropertyDescriptor(raw, dynamicIdsKey);
                      if (typeof (raw as Record<string, unknown>)[dynamicIdsKey] === 'function' &&
                          (!desc || desc.configurable || desc.writable)) {
                        state.layout = { ...state.layout, ids: dynamicIdsKey };
                      }
                    }
                  }
                  const proxied = byContext.get(raw);
                  if (proxied) return proxied;
                }
                return raw;
              };
              namespace[oKey] = wrappedO;
              try {
                const out = Reflect.apply(listTemplate, this, arguments);
                complete = true;
                return out;
              } finally {
                if (namespace[oKey] === wrappedO) namespace[oKey] = prevO;
                if (complete && touchedState) commitIfPending(touchedState, started);
              }
            };
          };
          const patched = function (this: unknown, flags: number, context: Record<string, unknown>) {
            if (!context || typeof context !== 'object') return Reflect.apply(template, this, arguments);
            let proxy = byContext.get(context);
            if (!proxy) {
              try { proxy = makeProxy(context, signal, matchedLayout); } catch (_) { proxy = context; }
              byContext.set(context, proxy);
            }
            const started = now();
            let complete = false;
            const bDesc = isExchangeLayout && (flags & 1) ? Object.getOwnPropertyDescriptor(namespace, bKey) : undefined;
            const canWrapB = isExchangeLayout && (flags & 1) && typeof namespace[bKey] === 'function' && (!bDesc || (bDesc.configurable && bDesc.writable));
            const prevB = canWrapB ? (namespace[bKey] as Function) : null;
            const wrappedB = prevB ? function (this: unknown, index: number, childTpl: unknown, decls: unknown, vars: unknown) {
              const args = Array.from(arguments);
              if (decls === 2 && vars === 0 && typeof childTpl === 'function') {
                try {
                  const key = matchedLayout.dynamic ? extractExchangeListKey(childTpl, oKey) : matchedLayout.ids;
                  if (key && new RegExp('\\.' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\(\\)').test(Function.prototype.toString.call(childTpl))) {
                    args[1] = wrapExchangeListView(childTpl, matchedLayout.dynamic ? key : null);
                  }
                } catch (_) {}
              }
              return Reflect.apply(prevB, this, args);
            } : null;
            if (wrappedB) namespace[bKey] = wrappedB;
            try {
              if ((flags & 2) && isExchangeLayout) {
                const activeState = stateByContext.get(context);
                if (activeState) { activeState.epoch(); activeState.count(); }
              }
              const result = Reflect.apply(template, this, [flags, proxy]);
              complete = true;
              return result;
            } finally {
              if (wrappedB && namespace[bKey] === wrappedB && prevB) namespace[bKey] = prevB;
              if (complete && (flags & 2)) {
                commitIfPending(stateByContext.get(context), started);
              }
            }
          };
          const args = Array.from(arguments);
          args[0] = { ...metadata, template: patched };
          const result = Reflect.apply(native, this, args) as { template?: unknown } | undefined;
          let installed = result?.template === patched;
          if (result?.template === template) {
            try { installed = Reflect.set(result, 'template', patched) && result.template === patched; } catch (_) {}
          }
          finish(installed ? 'active' : 'unsupported');
          return result;
        }
        return Reflect.apply(native, this, arguments);
      };
      return wrapper;
    };
    let value = wrap(original);
    const getter = () => value;
    const setter = (next: unknown) => {
      assigned = true;
      original = next;
      if (typeof next === 'function' && !looksLikeComponentFactory(next)) {
        // Restore non-component exports (e.g. ɵɵadvance / __awaiter) immediately with zero wrapper overhead.
        wrapper = null;
        value = next;
        Object.defineProperty(namespace, name, {
          value: next,
          configurable: true,
          writable: true,
          enumerable: descriptor?.enumerable ?? true
        });
        return;
      }
      value = wrap(next);
    };
    Object.defineProperty(namespace, name, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      get: getter,
      set: setter
    });
    bootstrapScope.add(() => {
      const current = Object.getOwnPropertyDescriptor(namespace, name);
      if (current?.get !== getter && current?.value !== wrapper) return;
      if (!assigned) delete namespace[name];
      else {
        Object.defineProperty(namespace, name, {
          value: original,
          configurable: true,
          writable: true,
          enumerable: descriptor?.enumerable ?? true
        });
      }
    });
    return () => {
      if (typeof original !== 'function' || typeof wrapper !== 'function') return false;
      const current = Object.getOwnPropertyDescriptor(namespace, name);
      if (current?.get !== getter) return current?.value === wrapper;
      Object.defineProperty(namespace, name, {
        value: wrapper,
        configurable: true,
        writable: true,
        enumerable: descriptor?.enumerable ?? true
      });
      return true;
    };
  }

  try {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'default_MakerSuite');
    const initial: unknown = descriptor?.get ? Reflect.apply(descriptor.get, window, []) : descriptor?.value;
    if (initial && typeof initial === 'object') {
      watchExport(initial);
    } else if (!descriptor || (descriptor.configurable && (!('value' in descriptor) || descriptor.writable))) {
      let value: unknown = initial;
      let assigned = !!descriptor && 'value' in descriptor;
      const getter = () => (descriptor?.get ? Reflect.apply(descriptor.get, window, []) : value);
      const setter = (next: unknown) => {
        value = next;
        assigned = true;
        if (descriptor?.set) Reflect.apply(descriptor.set, window, [next]);
        else {
          Object.defineProperty(window, 'default_MakerSuite', {
            value: next,
            configurable: true,
            writable: true,
            enumerable: descriptor?.enumerable ?? true
          });
        }
        watchExport(next);
      };
      Object.defineProperty(window, 'default_MakerSuite', {
        configurable: true,
        enumerable: descriptor?.enumerable ?? true,
        get: getter,
        set: setter
      });
      bootstrapScope.add(() => {
        const current = Object.getOwnPropertyDescriptor(window, 'default_MakerSuite');
        if (current?.get !== getter || current.set !== setter) return;
        const expiredHeightWatch = descriptor?.get &&
          (win.__slInitialChatRender?.status === 'unsupported' || win.__slInitialChatRender?.status === 'native');
        if (descriptor && !expiredHeightWatch) Object.defineProperty(window, 'default_MakerSuite', descriptor);
        else if (assigned) {
          Object.defineProperty(window, 'default_MakerSuite', {
            value,
            configurable: true,
            writable: true,
            enumerable: descriptor?.enumerable ?? true
          });
        } else {
          delete win.default_MakerSuite;
        }
      });
    } else {
      finish('unsupported');
    }
    if (status === 'waiting') {
      bootstrapTimer = setTimeout(() => {
        bootstrapTimer = null;
        try { if (retainExport?.()) return; } catch (_) {}
        finish('unsupported');
      }, 20000);
    }
  } catch (_) {
    finish('unsupported');
  }
}

initProgressiveChatRender();
