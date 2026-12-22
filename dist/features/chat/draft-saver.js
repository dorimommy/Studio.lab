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

  // src/features/chat/draft-saver.ts
  (function() {
    "use strict";
    if (!window.StudioLab || typeof window.StudioLab.registerModule !== "function") return;
    const { $, el, onAdded, scope, store, waitFor } = window.StudioLabCore;
    const PREFIX = "sl_draft_v2_";
    const MAX_AGE = 72 * 60 * 60 * 1e3;
    const MAX_TEXT = 5e5;
    const MAX_DRAFTS = 20;
    const MAX_BYTES = 4 * 1024 * 1024;
    const io = scope();
    let ctxRef, activeTextarea, indicatorEl, saveTimer, pendingSave, disposeObserver;
    let activeRoute = null;
    let revision = 0;
    let restoring = false;
    let enabled = false;
    let storageQueue = Promise.resolve();
    let textareaWait = null;
    const sentAt = /* @__PURE__ */ new Map();
    const requests = /* @__PURE__ */ new Map();
    const knownDraftKeys = /* @__PURE__ */ new Set();
    let prunedOnce = false;
    function normalizePromptRoute(path) {
      const parsed = parseGaisRoute(path);
      if (!parsed.canonicalPath.startsWith("/prompts/")) return null;
      return parsed.accountPrefix + parsed.canonicalPath;
    }
    function route() {
      return normalizePromptRoute(location.pathname);
    }
    function keyFor(path) {
      return PREFIX + encodeURIComponent(path);
    }
    function log(message, type = "warn") {
      if (window.StudioLab.log) window.StudioLab.log(message, type);
    }
    function enqueue(work) {
      storageQueue = storageQueue.then(work).catch(() => {
        log("Draft storage unavailable; this prompt may not be protected.");
      });
      return storageQueue;
    }
    function validDraft(value, path) {
      return !!(value && value.version === 2 && value.route === path && typeof value.text === "string" && value.text.trim() && value.text.length <= MAX_TEXT && Number.isFinite(value.ts) && value.ts <= Date.now() + 6e4 && Date.now() - value.ts <= MAX_AGE && value.ts > (sentAt.get(path) || 0));
    }
    async function pruneDrafts(incoming) {
      const all = await store.get(null);
      if (incoming) all[keyFor(incoming.route)] = incoming;
      const retained = [], remove = [];
      Object.entries(all || {}).forEach(([key, value]) => {
        if (!key.startsWith(PREFIX)) return;
        if (!value || typeof value.route !== "string" || key !== keyFor(value.route) || !validDraft(value, value.route)) remove.push(key);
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
      clearTimeout(saveTimer ?? void 0);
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
          if (!immediate && (!prunedOnce || !knownDraftKeys.has(key))) await pruneDrafts(draft);
          knownDraftKeys.add(key);
          await store.set({ [key]: draft });
        }
      });
    }
    function onInput(event) {
      if (!enabled || restoring || !isPromptTextarea(event.target) || !route()) return;
      textareaWait?.abort();
      textareaWait = null;
      revision++;
      activeTextarea = event.target;
      activeRoute = route();
      if (pendingSave && pendingSave.route !== activeRoute) savePending();
      pendingSave = { version: 2, route: activeRoute, text: event.target.value || "", ts: Date.now() };
      clearTimeout(saveTimer ?? void 0);
      if (pendingSave.text.length > MAX_TEXT) {
        log("Draft is too large to autosave (500,000 character limit); previous saved draft kept.");
        pendingSave = null;
        return;
      }
      saveTimer = setTimeout(savePending, 300);
      if (!pendingSave.text.trim()) removeIndicator();
    }
    function removeLegacyDraft(path) {
      try {
        localStorage.removeItem("sl_draft_" + path.replace(/\/+$/, ""));
        const latest = localStorage.getItem("sl_draft_latest");
        if (latest && JSON.parse(latest).path === path) localStorage.removeItem("sl_draft_latest");
      } catch (_) {
      }
    }
    function clearDraft(path, submissionTime) {
      if (!path) return;
      if (submissionTime) {
        sentAt.set(path, submissionTime);
        if (sentAt.size > 40) sentAt.delete(sentAt.keys().next().value);
      }
      if (pendingSave && pendingSave.route === path && (!submissionTime || pendingSave.ts <= submissionTime)) {
        clearTimeout(saveTimer ?? void 0);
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
    function onRequest(event) {
      const data = event.detail;
      const requestRoute = typeof data?.route === "string" ? normalizePromptRoute(data.route) : null;
      if (!enabled || !data || data.version !== 1 || typeof data.requestId !== "string" || !requestRoute || !Number.isFinite(data.ts) || Math.abs(Date.now() - data.ts) > 6e4) return;
      requests.set(data.requestId, { route: requestRoute, ts: data.ts });
      if (requests.size > 20) requests.delete(requests.keys().next().value);
    }
    function onFinished(event) {
      const data = event.detail;
      if (!data || data.version !== 1) return;
      const request = requests.get(data.requestId);
      requests.delete(data.requestId);
      const finishedRoute = typeof data.route === "string" ? normalizePromptRoute(data.route) : null;
      if (!enabled || !request || !data.ok || request.route !== finishedRoute) return;
      if (route() === request.route) {
        const textarea = $("ms-prompt-box textarea");
        if (!textarea || textarea.value.trim()) return;
      }
      clearDraft(request.route, request.ts);
    }
    async function readDraft(path) {
      const key = keyFor(path);
      const values = await store.get([key]);
      if (validDraft(values && values[key], path)) return values[key];
      if (values && values[key]) await store.remove(key);
      if (sentAt.has(path)) return null;
      let legacy;
      try {
        legacy = JSON.parse(localStorage.getItem("sl_draft_" + path.replace(/\/+$/, "")) || "null");
      } catch (_) {
        return null;
      }
      const migrated = legacy && { version: 2, route: legacy.path, text: legacy.text, ts: legacy.ts };
      if (!validDraft(migrated, path)) return null;
      await pruneDrafts(migrated);
      await store.set({ [key]: migrated });
      removeLegacyDraft(path);
      return migrated;
    }
    function isPromptTextarea(element) {
      return !!(element && element.tagName === "TEXTAREA" && element.closest("ms-prompt-box"));
    }
    async function watchTextarea() {
      textareaWait?.abort();
      textareaWait = null;
      if (!enabled || !route()) return;
      const controller = new AbortController();
      textareaWait = controller;
      const expectedRoute = route(), expectedRevision = revision;
      const textarea = await waitFor(() => {
        if (!enabled || route() !== expectedRoute || revision !== expectedRevision) return null;
        return $("ms-prompt-box textarea");
      }, { timeout: 1e4, interval: 250, signal: controller.signal });
      if (textareaWait === controller) textareaWait = null;
      if (!textarea || !enabled || route() !== expectedRoute || revision !== expectedRevision) return;
      activeTextarea = textarea;
      activeRoute = expectedRoute;
      attemptRestore(textarea, expectedRoute, expectedRevision);
    }
    function attemptRestore(textarea, expectedRoute, expectedRevision) {
      if (textarea.value && textarea.value.trim()) return;
      enqueue(async () => {
        const saved = await readDraft(expectedRoute);
        if (!saved || !enabled || revision !== expectedRevision || route() !== expectedRoute || textarea !== activeTextarea || !textarea.isConnected || textarea.value.trim() || !validDraft(saved, expectedRoute)) return;
        restoring = true;
        try {
          applyText(textarea, saved.text);
        } finally {
          restoring = false;
        }
        showRestoredIndicator(textarea);
        log("Restored unsaved prompt draft (" + saved.text.length + " chars)", "success");
      });
    }
    function applyText(textarea, text) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(textarea, text);
      textarea.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    }
    function showRestoredIndicator(textarea) {
      removeIndicator();
      const promptBox = textarea.closest("ms-prompt-box");
      if (!promptBox) return;
      indicatorEl = el(
        '<div class="sl-draft-indicator"><span class="material-symbols-outlined notranslate sl-draft-icon">history</span><span class="sl-draft-indicator-text">Restored unsaved draft</span><button type="button" class="sl-draft-discard-btn">Discard</button><button type="button" class="sl-draft-close-btn" title="Dismiss">\xD7</button></div>'
      );
      $(".sl-draft-discard-btn", indicatorEl).onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        clearDraft(route());
        restoring = true;
        try {
          if (textarea === activeTextarea && textarea.isConnected) applyText(textarea, "");
        } finally {
          restoring = false;
        }
        removeIndicator();
      };
      $(".sl-draft-close-btn", indicatorEl).onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        removeIndicator();
      };
      promptBox.prepend(indicatorEl);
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
      if (disposeObserver) {
        disposeObserver();
        disposeObserver = null;
      }
      if (!enabled) {
        savePending();
        activeTextarea = null;
        removeIndicator();
        return;
      }
      if (document.documentElement) {
        disposeObserver = onAdded(
          document.documentElement,
          "ms-prompt-box textarea",
          (node) => {
            if (node !== activeTextarea) watchTextarea();
          }
        );
      }
      watchTextarea();
    }
    window.StudioLab.registerModule({
      id: "draft-saver",
      group: "tweaks",
      order: 25,
      title: "Draft Crash Protection",
      subtitle: "autosave-unsent-prompts",
      icon: "storage",
      stateKey: "draftSaverEnabled",
      defaults: { draftSaverEnabled: true },
      details: [
        { icon: "storage", text: "Stores unsent text privately for up to 72 hours (20 drafts, 4 MiB total)." },
        { icon: "history", text: "Restores only the current chat draft; attachments are not saved." }
      ],
      init(ctx) {
        ctxRef = ctx;
        io.on(document, "input", onInput);
        io.on(window, "__sl_requestPayload", onRequest);
        io.on(window, "__sl_requestFinished", onFinished);
        io.on(window, "pagehide", () => savePending(true));
        enqueue(pruneDrafts);
        updateEnabled();
      },
      onStateChange(ctx) {
        ctxRef = ctx;
        updateEnabled();
      },
      onRouteChange(ctx, current, previous) {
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
        if (disposeObserver) {
          disposeObserver();
          disposeObserver = null;
        }
        io.dispose();
        requests.clear();
        removeIndicator();
      }
    });
  })();
})();
