"use strict";
(() => {
  // src/features/types.ts
  var slWindow = window;

  // src/features/chat/limit-tracker.ts
  function initLimitTracker() {
    if (!slWindow.StudioLab || typeof slWindow.StudioLab.registerModule !== "function") return;
    const { $, el, scope, store, waitFor } = slWindow.StudioLabCore;
    const STORE_KEY = "sl_limits_v1";
    const PT_TZ = "America/Los_Angeles";
    const FAMILY_CAPS = [
      [/image|imagen|banana/i, 50],
      [/pro/i, 50],
      [/flash|lite/i, 250]
    ];
    const FALLBACK_CAP = 100;
    let io = null;
    let ctxRef = null;
    let enabled = false;
    let data = null;
    let lastModel = null;
    let badgeEl = null;
    let popoverEl = null;
    let saveTimer = null;
    let started = false;
    function ptDayString(ts) {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: PT_TZ,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(new Date(ts));
    }
    function msUntilPTMidnight(ts) {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: PT_TZ,
        hourCycle: "h23",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      }).formatToParts(new Date(ts));
      const get = (type) => parseInt(parts.find((p) => p.type === type)?.value || "0", 10);
      const intoDay = ((get("hour") * 60 + get("minute")) * 60 + get("second")) * 1e3 + ts % 1e3;
      return 864e5 - intoDay;
    }
    function formatCountdown(ms) {
      const totalMinutes = Math.max(0, Math.round(ms / 6e4));
      const h = Math.floor(totalMinutes / 60);
      const m = totalMinutes % 60;
      return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
    }
    function defaultCap(model) {
      for (const [pattern, cap] of FAMILY_CAPS) if (pattern.test(model)) return cap;
      return FALLBACK_CAP;
    }
    function capFor(model) {
      const custom = data?.caps ? data.caps[model] : null;
      return typeof custom === "number" && Number.isFinite(custom) && custom > 0 ? custom : defaultCap(model);
    }
    function shortName(model) {
      if (!model) return "";
      return String(model).replace(/^models\//, "").slice(0, 80);
    }
    function emptyData() {
      return { day: ptDayString(Date.now()), counts: {}, exhausted: {}, caps: {} };
    }
    function rolloverIfNeeded() {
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
    function scheduleSave() {
      if (saveTimer !== null) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        if (data) store.set({ [STORE_KEY]: data }).catch(() => {
        });
      }, 250);
    }
    async function loadData() {
      try {
        const stored = await store.get([STORE_KEY]);
        const value = stored?.[STORE_KEY];
        if (value && typeof value === "object" && value.counts && typeof value.counts === "object") {
          data = {
            day: typeof value.day === "string" ? value.day : ptDayString(Date.now()),
            counts: { ...value.counts },
            exhausted: value.exhausted && typeof value.exhausted === "object" ? { ...value.exhausted } : {},
            caps: value.caps && typeof value.caps === "object" ? { ...value.caps } : {}
          };
        } else {
          data = emptyData();
        }
      } catch (_) {
        data = emptyData();
      }
      rolloverIfNeeded();
    }
    function onGenerateRequest(event) {
      if (!enabled || !data) return;
      const detail = event?.detail;
      const model = shortName(detail?.model) || "unknown";
      rolloverIfNeeded();
      data.counts[model] = (data.counts[model] || 0) + 1;
      lastModel = model;
      scheduleSave();
      renderBadge();
    }
    function onQuotaExceeded(event) {
      if (!enabled || !data) return;
      const detail = event?.detail || {};
      const model = shortName(detail.model) || lastModel || "unknown";
      rolloverIfNeeded();
      data.exhausted[model] = {
        ts: Date.now(),
        quotaId: typeof detail.quotaId === "string" ? detail.quotaId.slice(0, 120) : null,
        limit: typeof detail.limit === "number" && Number.isFinite(detail.limit) ? detail.limit : null
      };
      if (typeof detail.limit === "number" && Number.isFinite(detail.limit) && detail.limit > 0) {
        data.caps[model] = detail.limit;
      }
      lastModel = model;
      scheduleSave();
      renderBadge();
    }
    function currentModel() {
      if (lastModel && data && data.counts[lastModel] != null) return lastModel;
      const models = data ? Object.keys(data.counts) : [];
      return models.length ? models[models.length - 1] : null;
    }
    function badgeState(model) {
      if (!model || !data) return { text: "No requests yet today", tone: "idle" };
      const used = data.counts[model] || 0;
      const cap = capFor(model);
      const reset = formatCountdown(msUntilPTMidnight(Date.now()));
      if (data.exhausted[model]) return { text: `${model}: quota reached \xB7 resets in ${reset}`, tone: "exhausted" };
      const ratio = cap > 0 ? used / cap : 0;
      return {
        text: `${model}: ${used}/${cap} \xB7 resets in ${reset}`,
        tone: ratio >= 1 ? "exhausted" : ratio >= 0.8 ? "warn" : "ok"
      };
    }
    function closePopover() {
      if (popoverEl) {
        popoverEl.remove();
        popoverEl = null;
      }
      badgeEl?.setAttribute("aria-expanded", "false");
    }
    function renderPopover() {
      if (!popoverEl || !data) return;
      popoverEl.textContent = "";
      const head = el('<div class="sl-limit-head"></div>');
      const headTitle = el("<span>Today (Pacific)</span>");
      const headReset = el("<span></span>");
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
            hit.textContent = " quota reached";
            label.append(hit);
          }
          const usage = el('<span class="sl-limit-usage"></span>');
          const usedNode = el("<span></span>");
          usedNode.textContent = `${data.counts[model] || 0} /`;
          const input = el('<input class="sl-limit-cap" type="number" min="1" step="1">');
          input.value = String(capFor(model));
          input.setAttribute("aria-label", `Daily cap for ${model}`);
          input.addEventListener("change", () => {
            const value = parseInt(input.value, 10);
            if (data && Number.isFinite(value) && value > 0) {
              data.caps[model] = value;
              scheduleSave();
              renderBadge();
            }
          });
          const suffix = el("<span>per day</span>");
          usage.append(usedNode, input, suffix);
          row.append(label, usage);
          popoverEl.append(row);
        }
      }
      const note = el('<p class="sl-limit-note">Counts are local estimates from this browser. Google does not publish exact daily caps \u2014 edit them to match your AI Studio project. A model is marked only when Google actually returns a 429 quota error.</p>');
      popoverEl.append(note);
    }
    function togglePopover() {
      if (popoverEl) {
        closePopover();
        return;
      }
      popoverEl = el('<div class="sl-limit-popover" role="dialog" aria-label="Daily request usage"></div>');
      document.body.appendChild(popoverEl);
      badgeEl?.setAttribute("aria-expanded", "true");
      renderPopover();
    }
    function renderBadge() {
      if (!enabled || !data || !document.body) return;
      if (!badgeEl) {
        badgeEl = el('<button type="button" class="sl-limit-badge" aria-haspopup="dialog" aria-expanded="false"></button>');
        badgeEl.addEventListener("click", togglePopover);
      }
      if (!badgeEl.isConnected) document.body.appendChild(badgeEl);
      const state = badgeState(currentModel());
      badgeEl.textContent = state.text;
      badgeEl.dataset.tone = state.tone;
      const promptBox = $("ms-prompt-box");
      const bottom = promptBox && typeof promptBox.getBoundingClientRect === "function" ? Math.max(18, Math.round(window.innerHeight - promptBox.getBoundingClientRect().top + 10)) : 104;
      if (badgeEl.style) badgeEl.style.bottom = `${Math.min(Math.max(bottom, 18), 320)}px`;
      if (popoverEl) {
        if (popoverEl.style) popoverEl.style.bottom = `${Math.min(Math.max(bottom + 42, 60), 362)}px`;
        renderPopover();
      }
    }
    function tick() {
      if (!enabled || !data) return;
      if (rolloverIfNeeded()) lastModel = null;
      renderBadge();
    }
    function start() {
      if (started) return;
      started = true;
      io = scope();
      io.on(window, "__sl_generateContentRequest", onGenerateRequest);
      io.on(window, "__sl_quotaExceeded", onQuotaExceeded);
      io.on(document, "keydown", (event) => {
        if (event.key === "Escape" && popoverEl) {
          closePopover();
          badgeEl?.focus();
        }
      });
      io.on(document, "click", (event) => {
        if (!popoverEl) return;
        const target = event.target;
        if (target && !popoverEl.contains(target) && !badgeEl?.contains(target)) closePopover();
      });
      io.every(3e4, tick);
      loadData().then(async () => {
        if (!enabled) return;
        await waitFor(() => $("ms-prompt-box"), { timeout: 15e3, interval: 250 });
        if (enabled) renderBadge();
      });
    }
    function stop() {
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
      closePopover();
    }
    slWindow.StudioLab.registerModule({
      id: "limit-tracker",
      group: "modules",
      order: 35,
      title: "Daily limit tracker",
      subtitle: "Local per-model request estimate and 429 quota status",
      stateKey: "limitTrackerEnabled",
      defaults: {
        limitTrackerEnabled: false
      },
      details: [
        { icon: "speed", text: "Counts requests per model for the current Pacific day and marks a model only when Google returns HTTP 429." }
      ],
      init(ctx) {
        ctxRef = ctx;
        enabled = !!ctxRef?.state?.limitTrackerEnabled;
        if (enabled) start();
      },
      onStateChange() {
        const active = !!ctxRef?.state?.limitTrackerEnabled;
        if (active === enabled) return;
        enabled = active;
        if (enabled) start();
        else stop();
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
})();
