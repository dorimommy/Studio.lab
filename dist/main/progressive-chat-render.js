"use strict";
(() => {
  // src/shared/gais-route.ts
  var RESERVED_GAIS_PROMPT_IDS = /* @__PURE__ */ new Set([
    "new_chat",
    "new_comparison",
    "new_image",
    "new_video",
    "new_music",
    "new_multiturn",
    "new_chunk",
    "new_structured",
    "new_freeform"
  ]);
  var ROUTE_PREFIX_RE = /^\/(?:app(?:\/|$))?(?:u\/(\d+)(?:\/|$))?/;
  var PROMPT_SEGMENT_RE = /^\/prompts\/([A-Za-z0-9_-]+)$/;
  function extractPathname(input) {
    const raw = String(input || "").trim();
    if (!raw) return "/";
    if (/^https?:\/\//i.test(raw)) {
      try {
        return new URL(raw).pathname || "/";
      } catch {
        const strippedUrl = raw.replace(/^https?:\/\/[^/?#]*/i, "").split(/[?#]/, 1)[0];
        if (!strippedUrl) return "/";
        return strippedUrl.startsWith("/") ? strippedUrl : "/" + strippedUrl;
      }
    }
    const stripped = raw.split(/[?#]/, 1)[0];
    if (!stripped) return "/";
    return stripped.startsWith("/") ? stripped : "/" + stripped;
  }
  function parseGaisRoute(pathname) {
    const normalized = extractPathname(pathname);
    const prefixMatch = normalized.match(ROUTE_PREFIX_RE);
    const accountIndex = prefixMatch?.[1] ?? null;
    const accountPrefix = accountIndex !== null ? `/u/${accountIndex}` : "";
    const remainder = prefixMatch ? normalized.slice(prefixMatch[0].length) : normalized.replace(/^\/+/, "");
    const trimmed = remainder.replace(/\/+$/, "");
    const canonicalPath = trimmed ? `/${trimmed}` : "/";
    const isPromptRoute = canonicalPath === "/prompts" || canonicalPath.startsWith("/prompts/");
    const promptMatch = canonicalPath.match(PROMPT_SEGMENT_RE);
    const rawId = promptMatch ? promptMatch[1] : null;
    const isReservedPrompt = rawId !== null && RESERVED_GAIS_PROMPT_IDS.has(rawId);
    const isNewChat = rawId === "new_chat";
    const promptId = rawId !== null && !isReservedPrompt ? rawId : null;
    const isSavedChat = promptId !== null;
    return {
      accountPrefix,
      accountIndex,
      canonicalPath,
      promptId,
      isPromptRoute,
      isReservedPrompt,
      isNewChat,
      isSavedChat
    };
  }

  // src/main/shared.ts
  var INITIAL_RENDER_PREFERENCE_KEY = "sl_initialChatRenderEnabled";
  function isSavedChatRoute(pathname) {
    const loc = window.location;
    if (pathname === void 0) {
      if (loc?.origin !== "https://aistudio.google.com") return false;
      return parseGaisRoute(loc.pathname).isSavedChat;
    }
    return parseGaisRoute(pathname).isSavedChat;
  }

  // src/main/progressive-chat-render.ts
  var win = window;
  function initProgressiveChatRender() {
    if (win.__slProgressiveChatRender) return;
    const { $, observe, scope } = win.StudioLabCore;
    const JUMP_SELECTOR = "ms-scroll-rail, ms-items-scrollbar [data-test-item-id], .sl-toc-dash, .sl-toc-item";
    const SEARCH_SELECTOR = 'button[aria-label="Search (Ctrl /)"]';
    const REMAINING_ATTRIBUTE = "data-sl-older-turns";
    const BATCH_SIZE = 20;
    const layouts = [
      { ids: "d5", owner: "Ipa", element: "Ma", sideBySide: "zq", agent: "x_", groupIds: "nE", unwrap: "Wg", repeat: "Fg" },
      { ids: "T5", owner: "Kqa", element: "Oa", sideBySide: "Tq", agent: "j0", groupIds: "yE", unwrap: "Tg", repeat: "Bg" },
      { mode: "exchanges", ids: "lK", owner: "hoa", element: "jb", sideBySide: "Cy", agent: "", groupIds: "", unwrap: "", repeat: "", store: "yb", storeMap: "aa" }
    ];
    const states = /* @__PURE__ */ new Set();
    const renderIndexes = /* @__PURE__ */ new WeakMap();
    const scrollChecks = /* @__PURE__ */ new WeakMap();
    const pendingScrollChecks = /* @__PURE__ */ new Set();
    const byContext = /* @__PURE__ */ new WeakMap();
    const stateByContext = /* @__PURE__ */ new WeakMap();
    let enabled = true;
    let status = "waiting";
    let bootstrapTimer = null;
    let retainExport = null;
    let total = 0;
    let rendered = 0;
    let batches = 0;
    let batchSize = 0;
    let frameCost = 0;
    let scrollHookActive = false;
    let scrollChecksDeferred = 0;
    let scrollChecksRun = 0;
    let materializing = false;
    let materializedRoute = null;
    let removalObserver = null;
    let historyScope = null;
    const bootstrapScope = scope();
    try {
      enabled = window.localStorage.getItem(INITIAL_RENDER_PREFERENCE_KEY) !== "false";
    } catch (_) {
    }
    Object.defineProperty(window, "__slProgressiveChatRender", {
      configurable: true,
      value: Object.freeze({
        version: 1,
        get enabled() {
          return enabled;
        },
        get status() {
          return status;
        },
        get total() {
          return total;
        },
        get rendered() {
          return rendered;
        },
        get batches() {
          return batches;
        },
        get batchSize() {
          return batchSize;
        },
        get frameCost() {
          return frameCost;
        },
        get scrollHookActive() {
          return scrollHookActive;
        },
        get scrollChecksDeferred() {
          return scrollChecksDeferred;
        },
        get scrollChecksRun() {
          return scrollChecksRun;
        }
      })
    });
    function cancelPending(state) {
      if (state.timer !== null) clearTimeout(state.timer);
      if (state.idle !== null) win.cancelIdleCallback?.(state.idle);
      if (state.frame !== null) cancelAnimationFrame(state.frame);
      state.timer = state.idle = state.frame = null;
    }
    function* activeStates() {
      for (const reference of states) {
        const state = reference.deref();
        if (state) yield state;
        else states.delete(reference);
      }
    }
    function getSessionElement(state) {
      return state.context[state.layout.element]?.nativeElement;
    }
    function release(state) {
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
    function current(state) {
      const connected = getSessionElement(state)?.isConnected;
      if (state.cancelled || connected === false || state.route !== window.location.href) {
        release(state);
        state.cancelled = true;
        return false;
      }
      return enabled && isSavedChatRoute() && !state.full && (state.start ?? 0) > 0;
    }
    function now() {
      return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
    }
    function inputPending() {
      try {
        return win.navigator?.scheduling?.isInputPending?.({ includeContinuous: true }) === true;
      } catch (_) {
        return false;
      }
    }
    function historyInput(event, apply) {
      if (event.isTrusted === false) return;
      for (const state of activeStates()) {
        const scroller = state.scroller;
        if (current(state) && scroller && (event.target === scroller || scroller.contains(event.target))) {
          if (state.requested > 0) state.olderIntent = false;
          else apply(state);
        }
      }
    }
    function ensureHistoryListeners() {
      if (historyScope) return;
      historyScope = scope();
      historyScope.on(document, "wheel", (event) => historyInput(event, (state) => {
        state.olderIntent = event.deltaY < 0;
        maybeRequestOlder(state);
      }), { capture: true, passive: true });
      historyScope.on(document, "touchstart", (event) => historyInput(event, (state) => {
        state.touchY = event.touches?.[0]?.clientY ?? null;
      }), { capture: true, passive: true });
      historyScope.on(document, "touchmove", (event) => historyInput(event, (state) => {
        const next = event.touches?.[0]?.clientY;
        if (typeof next === "number" && state.touchY !== null) {
          state.olderIntent = next > state.touchY;
          maybeRequestOlder(state);
        }
        state.touchY = typeof next === "number" ? next : null;
      }), { capture: true, passive: true });
      historyScope.on(document, "keydown", (event) => {
        const target = event.target;
        if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;
        const ke = event;
        if (["ArrowUp", "PageUp", "Home"].includes(ke.key) || ke.key === " " && ke.shiftKey) {
          historyInput(event, (state) => {
            state.olderIntent = true;
            maybeRequestOlder(state);
          });
        }
      }, true);
      historyScope.on(document, "pointerdown", (event) => historyInput(event, (state) => {
        if (event.target !== state.scroller || !state.scroller) return;
        state.pointerScroll = true;
        state.lastScrollTop = state.scroller.scrollTop;
      }), { capture: true, passive: true });
      historyScope.on(document, "pointerup", () => {
        for (const state of activeStates()) state.pointerScroll = false;
      }, { capture: true, passive: true });
      historyScope.on(document, "scroll", (event) => historyInput(event, (state) => {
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
    function watchRemoval() {
      ensureHistoryListeners();
      if (removalObserver) return;
      removalObserver = observe(document.documentElement || document, { childList: true, subtree: true }, (records) => {
        if (!records.some((record) => record.removedNodes?.length)) return;
        for (const state of activeStates()) {
          if (!getSessionElement(state)?.isConnected) {
            release(state);
            state.cancelled = true;
          }
        }
      });
    }
    function requestOlder(state, count) {
      if (!current(state)) return;
      state.olderIntent = false;
      if (state.requested > 0) return;
      state.requested = Math.min(BATCH_SIZE, Math.max(1, Math.floor(count)));
      schedule(state);
    }
    function maybeRequestOlder(state) {
      if (state.olderIntent && state.nearTop) requestOlder(state, BATCH_SIZE);
    }
    function observeBoundary(state) {
      if (!state.needsObserver) return;
      state.needsObserver = false;
      state.observer?.disconnect();
      state.observer = null;
      state.nearTop = false;
      const session = getSessionElement(state);
      state.scroller = session ? $("ms-autoscroll-container", session) : void 0;
      const oldest = session ? $("ms-chat-turn", session) : void 0;
      if (!state.scroller || !oldest || typeof IntersectionObserver !== "function") return;
      const reference = state.reference;
      const observer = new IntersectionObserver((entries) => {
        const active = reference.deref();
        if (!active || !current(active)) {
          observer.disconnect();
          return;
        }
        active.nearTop = entries.some((entry) => entry.target === oldest && entry.isIntersecting);
        maybeRequestOlder(active);
      }, { root: state.scroller, rootMargin: "100% 0px 0px", threshold: 0 });
      state.observer = observer;
      observer.observe(oldest);
    }
    function cancelScrollCheck(check) {
      if (!check) return;
      if (check.frame !== null) cancelAnimationFrame(check.frame);
      if (check.timer !== null) clearTimeout(check.timer);
      check.frame = check.timer = null;
      pendingScrollChecks.delete(check.reference);
    }
    function cancelScrollChecks() {
      for (const reference of pendingScrollChecks) cancelScrollCheck(reference.deref());
      pendingScrollChecks.clear();
    }
    function partialWindow(element) {
      const session = element?.closest?.("ms-chat-session");
      if (!session) return null;
      for (const state of activeStates()) {
        if (getSessionElement(state) === session && current(state)) return state;
      }
      return null;
    }
    function sampleWork(state, phase) {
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
    function schedule(state) {
      if (state.timer !== null || state.idle !== null || state.frame !== null || !current(state) || !state.requested && !state.work && !state.needsObserver) return;
      const advance = (deadline) => {
        state.idle = null;
        state.timer = null;
        if (!current(state) || !state.requested) return;
        const remaining = typeof deadline?.timeRemaining === "function" ? deadline.timeRemaining() : state.frameInterval / 2;
        if (inputPending() || !(remaining > 0) && !deadline?.didTimeout) {
          schedule(state);
          return;
        }
        const budget = Math.min(Math.max(remaining, 0), state.frameInterval / 2);
        batchSize = Math.min(state.requested, BATCH_SIZE, Math.max(1, Math.floor(budget / (state.costPerRow ?? 0.25))));
        state.requested -= batchSize;
        batches++;
        state.count.update((value) => value + batchSize);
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
          if (inputPending()) {
            schedule(state);
            return;
          }
          if (typeof win.requestIdleCallback === "function" && typeof win.cancelIdleCallback === "function") {
            state.idle = win.requestIdleCallback(advance, { timeout: 2e3 });
          } else {
            state.timer = setTimeout(advance, 0);
          }
        });
      });
    }
    function callMethod(target, key) {
      const fn = target[key];
      return typeof fn === "function" ? Reflect.apply(fn, target, []) : void 0;
    }
    function boundary(state, ids, start) {
      const store = state.context.A;
      const entities = store?.F?.();
      if (!(entities instanceof Map)) return null;
      let result = start;
      while (result > 0 && entities.get(ids[result])?.thought && entities.get(ids[result - 1])?.thought) result--;
      if (callMethod(state.context, state.layout.agent)) {
        const groups = callMethod(state.context, "turns");
        if (!Array.isArray(groups)) return null;
        const group = groups.find(
          (item) => Array.isArray(item?.[state.layout.groupIds]) && item[state.layout.groupIds].includes(ids[result])
        );
        if (!group) return null;
        const first = ids.indexOf(group[state.layout.groupIds][0]);
        if (first < 0 || first > result) return null;
        result = first;
      }
      return start - result <= 200 ? result : null;
    }
    function visibleIds(state) {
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
      if (!enabled || !isSavedChatRoute() || state.cancelled || state.full || materializedRoute === window.location.href || callMethod(state.context, state.layout.sideBySide)) {
        state.full = true;
        release(state);
        rendered = ids.length;
        return windowIds(state, ids, 0);
      }
      if (!ids.length) {
        release(state);
        rendered = 0;
        return windowIds(state, ids, 0);
      }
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
      else {
        states.add(state.reference);
        watchRemoval();
      }
      return windowIds(state, ids, start);
    }
    function windowIds(state, ids, start) {
      let selected = ids;
      if (start > 0) {
        selected = state.slice;
        if (!selected || selected.length !== ids.length - start || selected.some((id, index) => id !== ids[start + index])) {
          selected = ids.slice(start);
          state.slice = selected;
          if (selected.every((id) => typeof id === "string")) renderIndexes.set(selected, null);
        }
      }
      const next = { owner: state.owner, ids: selected, start, count: ids.length, first: ids[start], last: ids[ids.length - 1] };
      const previous = state.committed;
      state.hiddenCount = start;
      state.pending = next;
      state.commitPending = !previous || Object.keys(next).some((key) => next[key] !== previous[key]);
      return selected;
    }
    function isValidExchangeList(value) {
      if (!Array.isArray(value)) return false;
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (!item || !Array.isArray(item.entries)) return false;
      }
      return true;
    }
    function countExchangeChunks(exchanges, end = exchanges.length) {
      let sum = 0;
      for (let i = 0; i < end; i++) sum += exchanges[i].entries.length;
      return sum;
    }
    function windowExchanges(state, exchanges, start, totalChunks, hiddenChunks) {
      let selected = exchanges;
      if (start > 0) {
        const cached = state.slice;
        if (!cached || cached.length !== exchanges.length - start || cached.some((item, index) => item !== exchanges[start + index])) {
          selected = exchanges.slice(start);
          state.slice = selected;
        } else {
          selected = cached;
        }
      }
      const next = {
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
      state.commitPending = !previous || Object.keys(next).some((key) => next[key] !== previous[key]);
      return selected;
    }
    function visibleExchanges(state) {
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
      if (!enabled || !isSavedChatRoute() || state.cancelled || state.full || materializedRoute === window.location.href || callMethod(state.context, state.layout.sideBySide)) {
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
    function cacheAuthorLookup(metadata) {
      const prototype = metadata.type?.prototype;
      if (!prototype) return;
      const candidates = Object.entries(Object.getOwnPropertyDescriptors(prototype)).filter(([name2, descriptor2]) => {
        if (name2 === "constructor" || typeof descriptor2.value !== "function" || !descriptor2.configurable || !descriptor2.writable) return false;
        const source = Function.prototype.toString.call(descriptor2.value).replace(/\s+/g, "");
        return /^[\w$]+\(([\w$]+),([\w$]+)\)\{var([\w$]+)=\2\.indexOf\(\1\);if\(\3===0\)return!0;var([\w$]+)=this\.[\w$]+\.[\w$]+\(\);\1=\4\.get\(\1\);\2=\4\.get\(\2\[\3-1\]\);return\1&&\2\?\1\.role!==\2\.role:!0;?\}$/.test(source);
      });
      if (candidates.length !== 1) return;
      const [name, descriptor] = candidates[0];
      const original = descriptor.value;
      Object.defineProperty(prototype, name, {
        ...descriptor,
        value: function(_id, ids) {
          if (!enabled || !renderIndexes.has(ids)) return Reflect.apply(original, this, arguments);
          let proxy = renderIndexes.get(ids);
          if (!proxy) {
            const indexes = /* @__PURE__ */ new Map();
            for (let index = 0; index < ids.length; index++) {
              if (!indexes.has(ids[index])) indexes.set(ids[index], index);
            }
            proxy = new Proxy(ids, {
              get(target, property, receiver) {
                if (property === "indexOf") return (value) => indexes.get(value) ?? -1;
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
    function getSelectors(metadata) {
      if (Array.isArray(metadata?.sa)) return metadata.sa;
      if (Array.isArray(metadata?.oa)) return metadata.oa;
      if (Array.isArray(metadata?.ka)) return metadata.ka;
      if (Array.isArray(metadata?.da)) return metadata.da;
      return null;
    }
    function isForwardRefLike(source) {
      if (source.includes("__forward_ref__")) return true;
      const compact = source.replace(/\s+/g, "");
      const match = compact.match(/^(?:function[\w$]*\(([\w$]+)\)\{|\(?([\w$]+)\)?=>\{)([\s\S]+)\}$/);
      if (!match) return false;
      const param = match[1] || match[2];
      const body = match[3];
      const escaped = param.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`^(?:${escaped}\\.[\\w$]+=[^;{}]+;return${escaped}|return\\(?${escaped}\\.[\\w$]+=[^;{}]+,${escaped}\\)?);?$`).test(body);
    }
    function looksLikeComponentFactory(fn) {
      if (typeof fn !== "function") return false;
      const source = Function.prototype.toString.call(fn);
      if (isForwardRefLike(source) || /\bPromise\b|__awaiter|\bGenerator\b|\.next\(|\.throw\(|Symbol\.|^\s*async\b|function\s*\*/.test(source)) {
        return false;
      }
      return /\btemplate\b/.test(source);
    }
    function coalesceScrollChecks(metadata) {
      const selectors = getSelectors(metadata);
      if (JSON.stringify(selectors) !== '[["ms-autoscroll-container"]]' || typeof metadata.type !== "function" || typeof WeakRef !== "function") return;
      const prototype = metadata.type.prototype;
      const methods = Object.entries(Object.getOwnPropertyDescriptors(prototype));
      const candidates = [];
      const destroys = [];
      for (const [name2, descriptor2] of methods) {
        if (name2 === "constructor" || typeof descriptor2.value !== "function" || !descriptor2.configurable || !descriptor2.writable) continue;
        const source = Function.prototype.toString.call(descriptor2.value).replace(/\s+/g, "");
        const match2 = source.match(/^[\w$]+\(\)\{var([\w$]+)=this\.([\w$]+)\.nativeElement;this\.([\w$]+)\(\)&&Math\.max\(0,Math\.floor\(\1\.scrollTop\)\)===0&&this\.([\w$]+)!==0&&\(\1\.scrollTop=this\.([\w$]+)\);([\w$]+)\(this\);?\}$/);
        if (match2 && metadata.inputs?.[match2[3]]?.[1] === "smooth") candidates.push({ name: name2, descriptor: descriptor2, match: match2 });
        const destroy2 = source.match(/^[\w$]+\(\)\{this\.([\w$]+)\.disconnect\(\);?\}$/);
        if (destroy2) destroys.push({ name: name2, descriptor: descriptor2, observer: destroy2[1] });
      }
      if (candidates.length !== 1 || destroys.length !== 1) return;
      const { name, descriptor, match } = candidates[0];
      const destroy = destroys[0];
      const constructor = Function.prototype.toString.call(metadata.type).replace(/\s+/g, "");
      if (!constructor.includes("this." + destroy.observer + "=newResizeObserver(") || !["isScrollable", "scrolledToTop", "scrolledToBottom", "isScrolledBottom"].every((output) => Object.values(metadata.outputs || {}).includes(output))) return;
      const original = descriptor.value;
      const elementProperty = match[2];
      const smoothProperty = match[3];
      const eligible = (check) => {
        const state = check.state.deref();
        return !!(enabled && isSavedChatRoute() && check.route === window.location.href && check.element.isConnected && !callMethod(check.instance, smoothProperty) && state && partialWindow(check.element) === state);
      };
      Object.defineProperty(prototype, name, {
        ...descriptor,
        value: function() {
          let check = scrollChecks.get(this);
          let state = null;
          let element;
          try {
            element = this[elementProperty]?.nativeElement;
            if (enabled && isSavedChatRoute() && !callMethod(this, smoothProperty)) state = partialWindow(element);
          } catch (_) {
          }
          if (!state || !element) {
            cancelScrollCheck(check);
            if (check) check.lastState = null;
            return Reflect.apply(original, this, arguments);
          }
          scrollChecksDeferred++;
          if (!check) {
            const created = {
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
              reference: null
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
            if (!eligible(activeCheck)) {
              cancelScrollCheck(activeCheck);
              return;
            }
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
        value: function() {
          cancelScrollCheck(scrollChecks.get(this));
          scrollChecks.delete(this);
          const state = partialWindow(this[elementProperty]?.nativeElement);
          if (state) {
            release(state);
            state.cancelled = true;
          }
          return Reflect.apply(destroy.descriptor.value, this, arguments);
        }
      });
      scrollHookActive = true;
    }
    function makeProxy(context, signal, layout) {
      if (!context || typeof WeakRef !== "function") return context;
      const descriptor = Object.getOwnPropertyDescriptor(context, layout.ids);
      const isExchangeLayout = layout.mode === "exchanges";
      if (isExchangeLayout) {
        const storeObj = layout.store ? context[layout.store] : void 0;
        const storeFn = layout.storeMap ? storeObj?.[layout.storeMap] : void 0;
        if (typeof context[layout.ids] !== "function" || typeof context[layout.owner] !== "function" || typeof context.fL !== "function" || typeof context[layout.sideBySide] !== "function" || typeof storeFn !== "function" || descriptor && descriptor.configurable === false && descriptor.writable === false) {
          return context;
        }
      } else {
        const store = context.A;
        if (typeof context[layout.ids] !== "function" || typeof context[layout.owner] !== "function" || typeof store?.F !== "function" || descriptor && descriptor.configurable === false && descriptor.writable === false) {
          return context;
        }
      }
      const state = {
        context,
        layout,
        owner: void 0,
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
        reference: null
      };
      const methods = /* @__PURE__ */ new Map();
      state.reference = new WeakRef(state);
      const read = () => {
        try {
          return isExchangeLayout ? visibleExchanges(state) : visibleIds(state);
        } catch (_) {
          state.full = true;
          release(state);
          const raw = callMethod(context, layout.ids);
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
          if (property === layout.ids) return read;
          const value = Reflect.get(target, property, target);
          if (typeof value !== "function" || Object.hasOwn(target, property)) return value;
          let prototype = Object.getPrototypeOf(target);
          while (prototype && prototype !== Object.prototype && !Object.hasOwn(prototype, property)) {
            prototype = Object.getPrototypeOf(prototype);
          }
          if (!prototype || prototype === Object.prototype) return value;
          const cached = methods.get(property);
          if (cached?.original !== value) methods.set(property, { original: value, bound: value.bind(target) });
          return methods.get(property).bound;
        }
      });
      stateByContext.set(context, state);
      return proxy;
    }
    function materializeAll(restore = true) {
      if (materializing) return;
      materializing = true;
      materializedRoute = window.location.href;
      cancelScrollChecks();
      try {
        if (restore) window.dispatchEvent(new CustomEvent("__sl_restoreAllTurns"));
        for (const state of activeStates()) {
          release(state);
          state.full = true;
          state.epoch.update((value) => value + 1);
        }
      } finally {
        materializing = false;
      }
    }
    window.addEventListener("__sl_restoreAllTurns", () => materializeAll(false));
    window.addEventListener("__sl_bulkCleanupStart", () => materializeAll(false));
    window.addEventListener("__sl_requestOlderTurns", (event) => {
      const count = event?.detail?.count;
      if (typeof count !== "number" || !Number.isFinite(count)) return;
      for (const state of activeStates()) requestOlder(state, count);
    });
    window.addEventListener("__sl_initialChatRenderToggle", (event) => {
      const detail = event?.detail;
      if (typeof detail?.enabled !== "boolean") return;
      const changed = enabled !== detail.enabled;
      enabled = detail.enabled;
      if (detail.persist === true) {
        try {
          window.localStorage.setItem(INITIAL_RENDER_PREFERENCE_KEY, String(enabled));
        } catch (_) {
        }
      }
      if (changed && !enabled) materializeAll();
    });
    window.addEventListener("__sl_routeChanged", () => {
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
    window.addEventListener("pagehide", () => {
      cancelScrollChecks();
      for (const state of activeStates()) {
        release(state);
        state.cancelled = true;
      }
      states.clear();
      removalObserver?.();
      removalObserver = null;
      historyScope?.dispose();
      historyScope = null;
      materializedRoute = null;
    });
    document.addEventListener("keydown", (event) => {
      const key = event.key?.toLowerCase();
      const target = event.target;
      const activation = (key === "enter" || key === " " || key === "spacebar") && target?.closest?.(JUMP_SELECTOR + ", " + SEARCH_SELECTOR);
      if (activation || key === "f3" || (event.ctrlKey || event.metaKey) && (key === "f" || key === "p" || key === "/" || event.code === "Slash")) materializeAll();
    }, true);
    window.addEventListener("beforeprint", () => materializeAll());
    document.addEventListener("pointerdown", (event) => {
      if (event.target?.closest?.(JUMP_SELECTOR + ", " + SEARCH_SELECTOR)) materializeAll();
    }, true);
    function compatibleSignal(factory) {
      if (typeof factory !== "function") return false;
      const source = Function.prototype.toString.call(factory);
      if (!source.includes(".asReadonly") || !source.includes(".set") || !source.includes(".update")) return false;
      const probe = factory(0);
      if (typeof probe !== "function" || typeof probe.set !== "function" || typeof probe.update !== "function" || typeof probe.asReadonly !== "function" || probe() !== 0) return false;
      probe.set(1);
      return probe() === 1;
    }
    function compatibleTemplate(metadata) {
      const selectors = getSelectors(metadata);
      if (!selectors || selectors.length !== 1 || JSON.stringify(selectors[0]) !== '["ms-chat-session"]' || typeof metadata.template !== "function") return null;
      const source = Function.prototype.toString.call(metadata.template).replace(/\s+/g, "");
      if (!source.includes('"ms-autoscroll-container"')) return null;
      if (source.includes('"scroll"') && source.includes('"keydown"')) {
        const legacy = layouts.find((layout) => layout.mode !== "exchanges" && new RegExp("\\b([\\w$]+)=([\\w$]+)\\." + layout.unwrap + "\\(([\\w$]+)\\." + layout.ids + "\\(\\)\\)").test(source) && new RegExp("\\." + layout.repeat + "\\([\\w$]+\\)").test(source));
        if (legacy) return legacy;
      }
      if (source.includes('"programmaticScroll"') && /\.fL\(\)/.test(source) && /\.hoa\(\)/.test(source) && /\.Cy\(\)/.test(source) && /_\.B\(\d+,[\w$]+,2,0\)/.test(source)) {
        return layouts.find((layout) => layout.mode === "exchanges") || null;
      }
      return null;
    }
    function finish(nextStatus) {
      status = nextStatus;
      if (bootstrapTimer !== null) clearTimeout(bootstrapTimer);
      bootstrapTimer = null;
      bootstrapScope.dispose();
      retainExport = null;
    }
    function findSignalFactory(namespace) {
      for (const key of ["P", "N"]) {
        const candidate = namespace[key];
        if (compatibleSignal(candidate)) return candidate;
      }
      return null;
    }
    function watchExport(namespace) {
      if (!namespace || typeof namespace !== "object") {
        finish("unsupported");
        return;
      }
      const ns = namespace;
      const retain = ["Oe", "gf", "x", "w"].map((name) => watchComponentExport(ns, name)).filter((fn) => Boolean(fn));
      if (!retain.length) {
        finish("unsupported");
        return;
      }
      retainExport = () => retain.reduce((active, watch) => watch() || active, false);
    }
    function watchComponentExport(namespace, name) {
      const descriptor = Object.getOwnPropertyDescriptor(namespace, name);
      if (descriptor && (!("value" in descriptor) || !descriptor.configurable || !descriptor.writable)) {
        return null;
      }
      if (descriptor && typeof descriptor.value === "function" && !looksLikeComponentFactory(descriptor.value)) {
        return null;
      }
      let assigned = !!descriptor;
      let original = descriptor?.value;
      let wrapper = null;
      const wrap = (native) => {
        if (!looksLikeComponentFactory(native)) {
          wrapper = null;
          return native;
        }
        wrapper = function(metadata) {
          const selectors = getSelectors(metadata);
          if (selectors && selectors.some((selector) => Array.isArray(selector) && selector[0] === "ms-autoscroll-container")) {
            try {
              coalesceScrollChecks(metadata);
            } catch (_) {
            }
          }
          if (selectors && selectors.some((selector) => Array.isArray(selector) && selector[0] === "ms-chat-session")) {
            let layout = null;
            let signal = null;
            try {
              signal = findSignalFactory(namespace);
              if (signal) layout = compatibleTemplate(metadata);
            } catch (_) {
            }
            if (!layout || typeof metadata.template !== "function" || !signal) {
              finish("unsupported");
              return Reflect.apply(native, this, arguments);
            }
            const template = metadata.template;
            const matchedLayout = layout;
            const isExchangeLayout = matchedLayout.mode === "exchanges";
            try {
              cacheAuthorLookup(metadata);
            } catch (_) {
            }
            const commitIfPending = (state, started) => {
              if (!state) return;
              if (state.commitPending && state.pending) {
                const previous = state.committed;
                const oldCount = previous && previous.owner === state.pending.owner ? previous.count - previous.start : 0;
                const added = state.pending.count - state.pending.start - oldCount;
                if (added > 0 && (state.start ?? 0) > 0 && !state.full) {
                  const parentCost = now() - started;
                  state.work = state.work ? { started: state.work.started, added: state.work.added + added, cost: state.work.cost + parentCost } : { started, added, cost: parentCost };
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
                window.dispatchEvent(new CustomEvent("__sl_chatRenderCommitted"));
              }
              schedule(state);
            };
            const wrapExchangeListView = (listTemplate) => {
              return function(rf, viewCtx) {
                if (!(rf & 2)) return Reflect.apply(listTemplate, this, arguments);
                const oDesc = Object.getOwnPropertyDescriptor(namespace, "O");
                if (typeof namespace.O !== "function" || oDesc && (!oDesc.configurable || !oDesc.writable)) {
                  return Reflect.apply(listTemplate, this, arguments);
                }
                const prevO = namespace.O;
                let touchedState;
                const started = now();
                let complete = false;
                const wrappedO = function() {
                  const raw = Reflect.apply(prevO, this, arguments);
                  if (raw && typeof raw === "object") {
                    const state = stateByContext.get(raw);
                    if (state) touchedState = state;
                    const proxied = byContext.get(raw);
                    if (proxied) return proxied;
                  }
                  return raw;
                };
                namespace.O = wrappedO;
                try {
                  const out = Reflect.apply(listTemplate, this, arguments);
                  complete = true;
                  return out;
                } finally {
                  if (namespace.O === wrappedO) namespace.O = prevO;
                  if (complete && touchedState) commitIfPending(touchedState, started);
                }
              };
            };
            const patched = function(flags, context) {
              if (!context || typeof context !== "object") return Reflect.apply(template, this, arguments);
              let proxy = byContext.get(context);
              if (!proxy) {
                try {
                  proxy = makeProxy(context, signal, matchedLayout);
                } catch (_) {
                  proxy = context;
                }
                byContext.set(context, proxy);
              }
              const started = now();
              let complete = false;
              const bDesc = isExchangeLayout && flags & 1 ? Object.getOwnPropertyDescriptor(namespace, "B") : void 0;
              const canWrapB = isExchangeLayout && flags & 1 && typeof namespace.B === "function" && (!bDesc || bDesc.configurable && bDesc.writable);
              const prevB = canWrapB ? namespace.B : null;
              const wrappedB = prevB ? function(index, childTpl, decls, vars) {
                const args2 = Array.from(arguments);
                if (decls === 2 && vars === 0 && typeof childTpl === "function") {
                  try {
                    if (/\.lK\(\)/.test(Function.prototype.toString.call(childTpl))) {
                      args2[1] = wrapExchangeListView(childTpl);
                    }
                  } catch (_) {
                  }
                }
                return Reflect.apply(prevB, this, args2);
              } : null;
              if (wrappedB) namespace.B = wrappedB;
              try {
                if (flags & 2 && isExchangeLayout) {
                  const activeState = stateByContext.get(context);
                  if (activeState) {
                    activeState.epoch();
                    activeState.count();
                  }
                }
                const result2 = Reflect.apply(template, this, [flags, proxy]);
                complete = true;
                return result2;
              } finally {
                if (wrappedB && namespace.B === wrappedB && prevB) namespace.B = prevB;
                if (complete && flags & 2) {
                  commitIfPending(stateByContext.get(context), started);
                }
              }
            };
            const args = Array.from(arguments);
            args[0] = { ...metadata, template: patched };
            const result = Reflect.apply(native, this, args);
            let installed = result?.template === patched;
            if (result?.template === template) {
              try {
                installed = Reflect.set(result, "template", patched) && result.template === patched;
              } catch (_) {
              }
            }
            finish(installed ? "active" : "unsupported");
            return result;
          }
          return Reflect.apply(native, this, arguments);
        };
        return wrapper;
      };
      let value = wrap(original);
      const getter = () => value;
      const setter = (next) => {
        assigned = true;
        original = next;
        if (typeof next === "function" && !looksLikeComponentFactory(next)) {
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
        const current2 = Object.getOwnPropertyDescriptor(namespace, name);
        if (current2?.get !== getter && current2?.value !== wrapper) return;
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
        if (typeof original !== "function" || typeof wrapper !== "function") return false;
        const current2 = Object.getOwnPropertyDescriptor(namespace, name);
        if (current2?.get !== getter) return current2?.value === wrapper;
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
      const descriptor = Object.getOwnPropertyDescriptor(window, "default_MakerSuite");
      const initial = descriptor?.get ? Reflect.apply(descriptor.get, window, []) : descriptor?.value;
      if (initial && typeof initial === "object") {
        watchExport(initial);
      } else if (!descriptor || descriptor.configurable && (!("value" in descriptor) || descriptor.writable)) {
        let value = initial;
        let assigned = !!descriptor && "value" in descriptor;
        const getter = () => descriptor?.get ? Reflect.apply(descriptor.get, window, []) : value;
        const setter = (next) => {
          value = next;
          assigned = true;
          if (descriptor?.set) Reflect.apply(descriptor.set, window, [next]);
          else {
            Object.defineProperty(window, "default_MakerSuite", {
              value: next,
              configurable: true,
              writable: true,
              enumerable: descriptor?.enumerable ?? true
            });
          }
          watchExport(next);
        };
        Object.defineProperty(window, "default_MakerSuite", {
          configurable: true,
          enumerable: descriptor?.enumerable ?? true,
          get: getter,
          set: setter
        });
        bootstrapScope.add(() => {
          const current2 = Object.getOwnPropertyDescriptor(window, "default_MakerSuite");
          if (current2?.get !== getter || current2.set !== setter) return;
          const expiredHeightWatch = descriptor?.get && win.__slInitialChatRender?.status === "unsupported";
          if (descriptor && !expiredHeightWatch) Object.defineProperty(window, "default_MakerSuite", descriptor);
          else if (assigned) {
            Object.defineProperty(window, "default_MakerSuite", {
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
        finish("unsupported");
      }
      if (status === "waiting") {
        bootstrapTimer = setTimeout(() => {
          bootstrapTimer = null;
          try {
            if (retainExport?.()) return;
          } catch (_) {
          }
          finish("unsupported");
        }, 2e4);
      }
    } catch (_) {
      finish("unsupported");
    }
  }
  initProgressiveChatRender();
})();
