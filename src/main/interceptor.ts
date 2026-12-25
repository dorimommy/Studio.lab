// Runs in MAIN at document_start, before Angular consumes GenerateContent responses.
import { parseGaisRoute } from '../shared/gais-route.ts';

(function () {
  'use strict';

  // SDK: window.StudioLabCore is bundled before this file (MAIN world, no chrome.* here).
  const { $, $$, el, waitFor } = window.StudioLabCore;

  interface SlXMLHttpRequest extends XMLHttpRequest {
    __slHeaders?: [string, string][];
    __slSendSeq?: number;
    __aisuUrl?: string;
    __slRequestMethod?: string;
    __aisuIsGen?: boolean;
    __slPromptOperation?: string | null;
    __slModelOverride?: string | null;
    __slPatchedGeneration?: boolean;
    __slUserCancelled?: boolean;
    __slPromptSaveFinish?: (ok: boolean) => void;
  }

  interface RequestMeta {
    version: number;
    requestId: string;
    epoch: number;
    route: string;
    ts: number;
  }

  interface PromptSaveMeta {
    version: number;
    saveId: string;
    epoch: number;
    route: string;
    ts: number;
    operation: string;
  }

  interface LastGeneration {
    url: string;
    body: string;
    headers: [string, string][];
    withCredentials: boolean;
  }

  interface HeaderObserverLike {
    refreshHeader(): void;
  }

  // Capture Angular's internal LView map before bootstrap.
  const _candidateLViewMaps = new Set<Map<any, any>>();
  const _origMapSet = Map.prototype.set;
  let mapCaptureTimeout: ReturnType<typeof setTimeout> | undefined;
  let mapCaptureActive = true;
  function captureMapSet(this: Map<any, any>, key: any, value: any) {
    if (typeof key === 'number' && Array.isArray(value) && value.length > 20) {
      _candidateLViewMaps.add(this);
      // Bound retained maps while waiting for an Angular DOM context to identify the registry.
      if (_candidateLViewMaps.size > 64) {
        const first = _candidateLViewMaps.values().next().value;
        if (first) _candidateLViewMaps.delete(first);
      }
      window.__NG_LVIEW_MAPS__ = _candidateLViewMaps;
    }
    return _origMapSet.apply(this, arguments as any);
  }
  Map.prototype.set = captureMapSet;

  function stopMapCapture() {
    mapCaptureActive = false;
    if (Map.prototype.set === captureMapSet) Map.prototype.set = _origMapSet;
    clearTimeout(mapCaptureTimeout);
    _candidateLViewMaps.clear();
    if (window.__NG_LVIEW_MAPS__ === _candidateLViewMaps) delete window.__NG_LVIEW_MAPS__;
  }

  // Modern Web Chat needs desktop actions mounted on small screens; native geometry applies otherwise.
  let modernWebChatEnabled = false;
  const headerObservers = new Set<WeakRef<HeaderObserverLike> | HeaderObserverLike>();
  window.addEventListener('__sl_modernWebChatToggle', (event) => {
    const enabled = (event as CustomEvent).detail?.enabled === true;
    if (enabled === modernWebChatEnabled) return;
    modernWebChatEnabled = enabled;
    // Replay the last native header observation so Angular updates mounted action controls.
    for (const ref of [...headerObservers]) {
      const observer = typeof WeakRef === 'function' ? (ref as WeakRef<HeaderObserverLike>).deref() : ref as HeaderObserverLike;
      if (!observer) { headerObservers.delete(ref); continue; }
      observer.refreshHeader();
    }
  });

  if (typeof Element !== 'undefined' && Element.prototype) {
    const _origGBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      const rect = _origGBCR.apply(this, arguments as any);
      if (modernWebChatEnabled && this && this.tagName === 'MS-HEADER') {
        const w = (rect && typeof rect.width === 'number') ? Math.max(rect.width, 1024) : 1024;
        const h = (rect && typeof rect.height === 'number') ? rect.height : 0;
        const x = (rect && typeof rect.x === 'number') ? rect.x : 0;
        const y = (rect && typeof rect.y === 'number') ? rect.y : 0;
        return (typeof DOMRect !== 'undefined'
          ? new DOMRect(x, y, w, h)
          : { x, y, width: w, height: h, top: y, bottom: y + h, left: x, right: x + w }) as DOMRect;
      }
      return rect;
    };
  }

  if (typeof window !== 'undefined' && typeof window.ResizeObserver === 'function') {
    const _OrigResizeObserver = window.ResizeObserver;
    window.ResizeObserver = class extends _OrigResizeObserver {
      headerEntries: Map<Element, ResizeObserverEntry>;
      _observedHeaders: Set<Element>;
      _headerRef: WeakRef<HeaderObserverLike> | HeaderObserverLike;
      refreshHeader: () => void;
      constructor(callback: ResizeObserverCallback) {
        let notify: (entries: ResizeObserverEntry[], observer: ResizeObserver) => void;
        super((entries, observer) => notify(entries, observer));
        this.headerEntries = new Map();
        this._observedHeaders = new Set();
        this._headerRef = typeof WeakRef === 'function' ? new WeakRef(this) : this;
        notify = (entries: ResizeObserverEntry[], observer: ResizeObserver) => {
          entries.forEach(entry => {
            if (entry.target?.tagName === 'MS-HEADER') this.headerEntries.set(entry.target, entry);
          });
          const proxiedEntries = entries.map(entry => {
            if (modernWebChatEnabled && entry?.target?.tagName === 'MS-HEADER') {
              return new Proxy(entry, {
                get(target, prop) {
                  if (prop === 'contentRect') {
                    const cr = target.contentRect;
                    return new Proxy(cr, {
                      get(rTarget, rProp) {
                        if (rProp === 'width') return Math.max(rTarget.width, 1024);
                        const value = (rTarget as any)[rProp];
                        return typeof value === 'function' ? value.bind(rTarget) : value;
                      }
                    });
                  }
                  return (target as any)[prop];
                }
              });
            }
            return entry;
          });
          return callback(proxiedEntries, observer);
        };
        this.refreshHeader = () => {
          if (this.headerEntries.size) notify([...this.headerEntries.values()], this);
        };
      }
      observe(target: Element, options?: ResizeObserverOptions) {
        super.observe(target, options);
        if (target?.tagName === 'MS-HEADER') {
          this._observedHeaders.add(target);
          headerObservers.add(this._headerRef);
        }
      }
      unobserve(target: Element) {
        super.unobserve(target);
        if (target?.tagName === 'MS-HEADER') {
          this._observedHeaders.delete(target);
          this.headerEntries.delete(target);
          if (!this._observedHeaders.size) headerObservers.delete(this._headerRef);
        }
      }
      disconnect() {
        super.disconnect();
        this._observedHeaders.clear();
        this.headerEntries.clear();
        headerObservers.delete(this._headerRef);
      }
    };
  }

  const DynamicStudioAPI = {
    _getMap() {
      if (!mapCaptureActive && window.__NG_LVIEW_MAP__) {
        return window.__NG_LVIEW_MAP__;
      }
      // A live DOM context identifies Angular's registry among candidate maps.
      const probeEls = $$('ms-run-settings, ms-prompt-run-settings, ms-system-instructions-panel, app-root, ms-prompt-box');
      for (const el of probeEls) {
        const ctxId = el.__ngContext__;
        if (typeof ctxId === 'number') {
          for (const m of _candidateLViewMaps) {
            if (m.has(ctxId)) {
              window.__NG_LVIEW_MAP__ = m;
              stopMapCapture();
              return m;
            }
          }
        }
      }
      let best = window.__NG_LVIEW_MAP__ || null;
      let maxLen = best ? best.size : 0;
      for (const m of _candidateLViewMaps) {
        if (m.size > maxLen) {
          maxLen = m.size;
          best = m;
        }
      }
      if (best) window.__NG_LVIEW_MAP__ = best;
      return best;
    },

    getRunSettingsComponent() {
      const map = this._getMap();
      if (!map) return null;

      const isRunSettingsState = (obj: any): boolean =>
        !!(obj && typeof obj === 'object' && !Array.isArray(obj) && !(obj instanceof Node) &&
          obj.model && typeof obj.model === 'function');

      const unwrapRunSettings = (item: any): any => {
        if (!item || typeof item !== 'object' || Array.isArray(item) || item instanceof Node) return null;
        // Current GAIS Q9 (ms-prompt-run-settings) exposes its RunSettings state via signal Oa().
        if (typeof item.Oa === 'function') {
          try {
            const nested = item.Oa();
            if (isRunSettingsState(nested)) return nested;
          } catch (_) {}
        }
        if (isRunSettingsState(item)) return item;
        return null;
      };

      const promptRs = $('ms-prompt-run-settings');
      const legacyRs = $('ms-run-settings');
      const targets = [promptRs?.firstElementChild, promptRs, legacyRs?.firstElementChild, legacyRs];
      for (const el of targets) {
        if (el && typeof (el as any).__ngContext__ === 'number' && map.has((el as any).__ngContext__)) {
          const lview = map.get((el as any).__ngContext__);
          if (Array.isArray(lview)) {
            const ctxHit = unwrapRunSettings(lview[8]);
            if (ctxHit) return ctxHit;
            for (let i = 0; i < lview.length; i++) {
              const hit = unwrapRunSettings(lview[i]);
              if (hit) return hit;
            }
          }
        }
      }

      for (const [, lview] of map.entries()) {
        if (!Array.isArray(lview)) continue;
        for (let i = 0; i < lview.length; i++) {
          const item = lview[i];
          if (item && typeof item === 'object' && !Array.isArray(item) && !(item instanceof Node)) {
            if (typeof item.Oa === 'function') {
              try {
                const nested = item.Oa();
                if (nested && typeof nested === 'object' && !Array.isArray(nested) && !(nested instanceof Node) &&
                    typeof nested.model === 'function' && typeof nested.temperature === 'function') {
                  return nested;
                }
              } catch (_) {}
            }
            if (item.model && item.temperature && typeof item.model === 'function' && typeof item.temperature === 'function') {
              return item;
            }
          }
        }
      }
      return null;
    },

    getModel() {
      const rs = this.getRunSettingsComponent();
      if (rs && typeof rs.model === 'function') {
        const val = rs.model();
        if (typeof val === 'string') return val.replace(/^models\//, '');
        if (val && typeof val === 'object' && val.name) return String(val.name).replace(/^models\//, '');
      }
      const modelSelect = $('ms-model-selector span[data-test-id="model-name"]');
      if (modelSelect) return modelSelect.textContent.trim();
      return '';
    },

    setModel(modelName: string) {
      if (!modelName) return false;
      const cleanName = modelName.replace(/^models\//, '');
      const fullName = 'models/' + cleanName;
      const rs = this.getRunSettingsComponent();
      if (rs && rs.model) {
        if (typeof rs.model.set === 'function') {
          const current = typeof rs.model === 'function' ? rs.model() : null;
          if (typeof current === 'string') {
            if (current.startsWith('models/')) {
              rs.model.set(fullName);
            } else {
              rs.model.set(cleanName);
            }
            return true;
          } else {
            try {
              rs.model.set(fullName);
              return true;
            } catch (e) {
              try {
                rs.model.set(cleanName);
                return true;
              } catch (e2) {}
            }
          }
        }
      }
      return false;
    },

    getTemperature() {
      const rs = this.getRunSettingsComponent();
      if (rs && typeof rs.temperature === 'function') {
        const val = rs.temperature();
        if (typeof val === 'number') return val;
      }
      const tempInput = $('ms-temperature-slider input');
      if (tempInput) return parseFloat(tempInput.value);
      return 1.0;
    },

    setTemperature(temp: number | string) {
      const val = typeof temp === 'number' ? temp : parseFloat(temp);
      if (isNaN(val)) return false;
      const rs = this.getRunSettingsComponent();
      if (rs && rs.temperature && typeof rs.temperature.set === 'function') {
        rs.temperature.set(val);
        return true;
      }
      const tempInput = $('ms-temperature-slider input');
      if (tempInput) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(tempInput, val);
        tempInput.dispatchEvent(new Event('input', { bubbles: true }));
        tempInput.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      return false;
    },

    getAdvancedSettings() {
      const rs = this.getRunSettingsComponent();
      const out: Record<string, number | string | string[] | Array<[number, number]>> = {};
      if (!rs) return out;
      const numericKeys = ['topP', 'topK', 'maxOutputTokens', 'thinkingBudget', 'seed'];
      for (const key of numericKeys) {
        const sig = rs[key];
        if (typeof sig === 'function' && typeof sig.set === 'function') {
          try {
            const val = sig();
            if (typeof val === 'number' && Number.isFinite(val)) out[key] = val;
          } catch (_) {}
        }
      }
      for (const key of ['thinkingLevel', 'mediaResolution']) {
        const sig = rs[key];
        if (typeof sig === 'function' && typeof sig.set === 'function') {
          try {
            const val = sig();
            if ((typeof val === 'number' && Number.isFinite(val)) || (typeof val === 'string' && val.length > 0 && val.length <= 128)) {
              out[key] = val;
            }
          } catch (_) {}
        }
      }
      // Check readable scalar signals plus verified non-scalar signals (stopSequences / safetySettings).
      const mimeSig = rs.responseMimeType;
      if (typeof mimeSig === 'function' && typeof mimeSig.set === 'function') {
        try {
          const val = mimeSig();
          if (typeof val === 'string' && val.length > 0 && val.length <= 128) out.responseMimeType = val;
        } catch (_) {}
      }
      // stopSequences is verified as Mq() in en.0DDglGJE4PA.2018.O (Dec 25); accept unminified fallback too.
      const stopSig = typeof rs.stopSequences === 'function' && typeof rs.stopSequences.set === 'function'
        ? rs.stopSequences
        : (typeof rs.Mq === 'function' && typeof rs.Mq.set === 'function' && Array.isArray(rs.Mq()) ? rs.Mq : null);
      if (stopSig) {
        try {
          const list = stopSig();
          if (Array.isArray(list) && list.length <= 20 && list.every(s => typeof s === 'string' && s.length <= 256)) {
            out.stopSequences = list.slice();
          }
        } catch (_) {}
      }
      // SafetySettings proto elements store [null, null, category, threshold] in .oi (Dec 25).
      const safetySig = rs.safetySettings;
      if (typeof safetySig === 'function' && typeof safetySig.set === 'function') {
        try {
          const list = safetySig();
          if (Array.isArray(list) && list.length > 0 && list.length <= 16 &&
              list.every(item => item && typeof item === 'object' && Array.isArray(item.oi) &&
                typeof item.oi[2] === 'number' && typeof item.oi[3] === 'number')) {
            out.safetyThresholds = list.map(item => [item.oi[2] as number, item.oi[3] as number] as [number, number]);
          }
        } catch (_) {}
      }
      return out;
    },

    setAdvancedSettings(advanced: Record<string, unknown> | null | undefined) {
      if (!advanced || typeof advanced !== 'object' || Array.isArray(advanced)) return 0;
      const rs = this.getRunSettingsComponent();
      if (!rs) return 0;
      let applied = 0;
      const bounds: Record<string, (v: unknown) => boolean> = {
        topP: v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 2,
        topK: v => typeof v === 'number' && Number.isFinite(v) && v >= 0,
        maxOutputTokens: v => typeof v === 'number' && Number.isFinite(v) && v >= 1,
        thinkingBudget: v => typeof v === 'number' && Number.isFinite(v) && v >= -1,
        seed: v => typeof v === 'number' && Number.isFinite(v),
        thinkingLevel: v => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length > 0 && v.length <= 128),
        mediaResolution: v => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length > 0 && v.length <= 128),
        responseMimeType: v => typeof v === 'string' && v.length > 0 && v.length <= 128
      };
      for (const [key, valid] of Object.entries(bounds)) {
        if (!(key in advanced)) continue;
        const val = advanced[key];
        const sig = rs[key];
        if (valid(val) && typeof sig === 'function' && typeof sig.set === 'function') {
          try {
            sig.set(val);
            applied++;
          } catch (_) {}
        }
      }
      if (Array.isArray(advanced.stopSequences) && advanced.stopSequences.length <= 20 &&
          advanced.stopSequences.every((s: unknown) => typeof s === 'string' && s.length <= 256)) {
        const stopSig = typeof rs.stopSequences === 'function' && typeof rs.stopSequences.set === 'function'
          ? rs.stopSequences
          : (typeof rs.Mq === 'function' && typeof rs.Mq.set === 'function' && Array.isArray(rs.Mq()) ? rs.Mq : null);
        if (stopSig) {
          try {
            stopSig.set(advanced.stopSequences.slice());
            applied++;
          } catch (_) {}
        }
      }
      if (Array.isArray(advanced.safetyThresholds) && advanced.safetyThresholds.length > 0 &&
          advanced.safetyThresholds.length <= 16 &&
          advanced.safetyThresholds.every((pair: unknown) => Array.isArray(pair) && pair.length === 2 &&
            typeof pair[0] === 'number' && Number.isInteger(pair[0]) &&
            typeof pair[1] === 'number' && Number.isInteger(pair[1]))) {
        const safetySig = rs.safetySettings;
        if (typeof safetySig === 'function' && typeof safetySig.set === 'function') {
          try {
            const current = safetySig();
            if (Array.isArray(current) && current.length > 0) {
              const targetByCat = new Map<number, number>(advanced.safetyThresholds as Array<[number, number]>);
              let changed = false;
              const next = current.map((item: any) => {
                if (!item || typeof item !== 'object' || !Array.isArray(item.oi)) return item;
                const threshold = targetByCat.get(item.oi[2]);
                if (threshold === undefined) return item;
                const copy = typeof item.clone === 'function' ? item.clone() : null;
                if (!copy || !Array.isArray(copy.oi)) return item;
                copy.oi[3] = threshold;
                changed = true;
                return copy;
              });
              if (changed) {
                safetySig.set(next);
                applied++;
              }
            }
          } catch (_) {}
        }
      }
      return applied;
    },

    setSystemInstructions(text: any, callback?: (applied: boolean) => void, guard: () => boolean = () => true) {
      if (typeof text !== 'string') {
        if (callback) callback(false);
        return;
      }
      const apply = (input: HTMLTextAreaElement | null) => {
        if (!input || !guard()) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter?.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return guard() && input.value === text;
      };
      let textarea = $('textarea[aria-label="System instructions"], ms-system-instructions textarea');
      if (textarea) {
        if (callback) callback(apply(textarea));
        else apply(textarea);
        return;
      }
      const btn = $('ms-system-instructions-panel button');
      if (!btn || !guard()) {
        if (callback) callback(false);
        return;
      }
      btn.click();
      const cancelled = {};
      // Include the initial 50 ms delay in the original 1500 ms deadline.
      setTimeout(async () => {
        const result = await waitFor(() => {
          if (!guard()) return cancelled;
          return $('textarea[aria-label="System instructions"], ms-system-instructions textarea');
        }, { timeout: 1450, interval: 50 });
        textarea = result === cancelled ? null : result;
        const applied = apply(textarea);
        const closeBtn = $('button[aria-label="Close panel"]');
        if (textarea && guard() && closeBtn) closeBtn.click();
        if (callback) callback(applied);
      }, 50);
    },

    getTools() {
      const rs = this.getRunSettingsComponent();
      if (!rs) return [];
      const list = [];
      if (rs.enableSearchAsATool && typeof rs.enableSearchAsATool === 'function') {
        list.push({ name: 'Grounding with Google Search', checked: !!rs.enableSearchAsATool() });
      }
      if (rs.enableCodeExecution && typeof rs.enableCodeExecution === 'function') {
        list.push({ name: 'Code execution', checked: !!rs.enableCodeExecution() });
      }
      if (rs.enableGoogleMaps && typeof rs.enableGoogleMaps === 'function') {
        list.push({ name: 'Google Maps', checked: !!rs.enableGoogleMaps() });
      }
      if (rs.enableBrowseAsATool && typeof rs.enableBrowseAsATool === 'function') {
        list.push({ name: 'Browse as a tool', checked: !!rs.enableBrowseAsATool() });
      }
      if (rs.enableImageSearch && typeof rs.enableImageSearch === 'function') {
        list.push({ name: 'Image Search', checked: !!rs.enableImageSearch() });
      }
      return list;
    },

    openEditPromptTitleDialog() {
      const btn = $('button[aria-label*="Edit prompt title" i], .page-title button, button[aria-label*="Edit title" i]');
      if (btn) {
        try {
          btn.click();
          return true;
        } catch (_) {}
      }
      return false;
    },
    setTool(name: string, enabled: any) {
      const rs = this.getRunSettingsComponent();
      if (!rs) return false;
      const q = (name || '').toLowerCase();
      const val = !!enabled;

      if (q.includes('image')) {
        if (rs.enableImageSearch && typeof rs.enableImageSearch.set === 'function') {
          rs.enableImageSearch.set(val);
          return true;
        }
        return false;
      }
      if (q.includes('search') || q.includes('grounding')) {
        if (rs.enableSearchAsATool && typeof rs.enableSearchAsATool.set === 'function') {
          rs.enableSearchAsATool.set(val);
          return true;
        }
      }
      if (q.includes('code') || q.includes('execution')) {
        if (rs.enableCodeExecution && typeof rs.enableCodeExecution.set === 'function') {
          rs.enableCodeExecution.set(val);
          return true;
        }
      }
      if (q.includes('map')) {
        if (rs.enableGoogleMaps && typeof rs.enableGoogleMaps.set === 'function') {
          rs.enableGoogleMaps.set(val);
          return true;
        }
      }
      if (q.includes('browse') || q.includes('url')) {
        if (rs.enableBrowseAsATool && typeof rs.enableBrowseAsATool.set === 'function') {
          rs.enableBrowseAsATool.set(val);
          return true;
        }
      }
      return false;
    }
  };

  window.DynamicStudioAPI = DynamicStudioAPI;

  // Stop patching the page's Map prototype even if Angular's registry cannot
  // be verified. Keep the best candidate for the existing signal fallback.
  mapCaptureTimeout = setTimeout(() => {
    DynamicStudioAPI._getMap();
    stopMapCapture();
  }, 15000);

  window.addEventListener('__sl_captureProfile', (e) => {
    const detail = (e as CustomEvent).detail;
    const eventId = detail && detail.eventId;
    if (!eventId) return;

    const profile: Record<string, any> = {};
    profile.model = DynamicStudioAPI.getModel() || 'gemini-1.5-pro';
    profile.temperature = DynamicStudioAPI.getTemperature();
    const advanced = DynamicStudioAPI.getAdvancedSettings();
    if (Object.keys(advanced).length > 0) profile.advanced = advanced;

    const signalTools = DynamicStudioAPI.getTools();
    if (signalTools.length > 0) {
      profile.tools = signalTools;
    } else {
      const toolToggles = $$('ms-prompt-run-settings mat-slide-toggle, ms-run-settings mat-slide-toggle, ms-prompt-box-tools mat-slide-toggle');
      const toolsState: { name: string; checked: boolean }[] = [];
      toolToggles.forEach((t: Element) => {
         const parentRow = t.closest('.settings-item, .ms-run-settings-row, ms-run-settings-slide-toggle') || t.parentElement?.parentElement;
         const text = parentRow ? (parentRow.textContent || '').trim().replace(/\s+/g, ' ') : '';
         const isChecked = t.classList.contains('mat-mdc-slide-toggle-checked') || (t.querySelector('input') as HTMLInputElement | null)?.checked;
         
         let name = text.replace(' Edit', '').replace(' Source: Google Search', '').trim();
         if (name) toolsState.push({ name, checked: !!isChecked });
      });
      profile.tools = toolsState;
    }

    const inlineTextarea = $('textarea[aria-label="System instructions"], ms-system-instructions textarea');
    if (inlineTextarea && inlineTextarea.value) {
      profile.systemInstructions = inlineTextarea.value;
    } else {
      const panel = $('ms-system-instructions-panel');
      const subtitle = panel?.querySelector('.subtitle')?.textContent?.trim();
      if (subtitle && !subtitle.includes('Optional tone and style')) {
        profile.systemInstructions = subtitle;
      }
    }

    window.dispatchEvent(new CustomEvent('__sl_result_' + eventId, { detail: profile }));
  });

  window.addEventListener('__sl_syncLibrary', (e) => {
    const detail = (e as CustomEvent).detail;
    const eventId = detail && detail.eventId;
    if (!eventId) return;

    try {
      let libraryItems: { text: string; instructionText: string; id: string }[] = [];
      // Legacy GAIS key (removed in current builds); guard cleanly and return [] when absent.
      const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('aistudio_all_system_instructions') : null;
      if (stored) {
        const parsed = JSON.parse(stored);
        
        if (Array.isArray(parsed)) {
          libraryItems = parsed.filter(item => item != null).map((item, idx) => {
            const rawText = typeof item === 'string' ? item : (item.text || item.instruction || item.content || JSON.stringify(item));
            const rawTitle = typeof item === 'string' ? null : (item.title || item.name || item.displayName);
            const promptText = rawText ? String(rawText).trim() : '';
            const displayTitle = rawTitle ? String(rawTitle).trim() : (promptText.substring(0, 30) + (promptText.length > 30 ? '...' : ''));
            return {
              text: displayTitle,
              instructionText: promptText,
              id: idx.toString()
            };
          }).filter(opt => opt.instructionText !== '');
        } else if (parsed && typeof parsed === 'object') {
          Object.values(parsed).forEach((item: any, idx) => {
            if (item == null) return;
            const rawText = typeof item === 'string' ? item : (item.text || item.instruction || item.content || JSON.stringify(item));
            const rawTitle = typeof item === 'string' ? null : (item.title || item.name || item.displayName);
            const promptText = rawText ? String(rawText).trim() : '';
            const displayTitle = rawTitle ? String(rawTitle).trim() : (promptText.substring(0, 30) + (promptText.length > 30 ? '...' : ''));
            if (promptText !== '') {
              libraryItems.push({
                text: displayTitle,
                instructionText: promptText,
                id: idx.toString()
              });
            }
          });
        }
      }
      
      window.dispatchEvent(new CustomEvent('__sl_result_' + eventId, { detail: libraryItems }));
    } catch (err) {
      window.dispatchEvent(new CustomEvent('__sl_result_' + eventId, { detail: { error: 'Failed to read from localStorage: ' + (err as Error).message } }));
    }
  });

  function applyTools(tools: { name: string; checked: boolean }[] | undefined, next: () => void) {
    if (!tools || !tools.length) return next();

    let appliedAll = true;
    for (const item of tools) {
      const ok = DynamicStudioAPI.setTool(item.name, item.checked);
      if (!ok) appliedAll = false;
    }
    if (appliedAll) {
      return next();
    }

    const toggles = $$('ms-prompt-run-settings mat-slide-toggle, ms-run-settings mat-slide-toggle, ms-prompt-box-tools mat-slide-toggle');
    let i = 0;
    function nextToggle() {
      if (i >= toggles.length) return next();
      const t = toggles[i];
      const parentRow = t.closest('.settings-item, .ms-run-settings-row, ms-run-settings-slide-toggle') || t.parentElement?.parentElement;
      const text = parentRow ? parentRow.textContent.trim().replace(/\s+/g, ' ') : '';
      let name = text.replace(' Edit', '').replace(' Source: Google Search', '').trim();
      const savedState = tools!.find(x => x.name === name);
      if (savedState) {
        const isChecked = t.classList.contains('mat-mdc-slide-toggle-checked') || t.querySelector('input')?.checked;
        if (!!isChecked !== savedState.checked) {
          const btn = t.querySelector('button');
          if (btn) btn.click();
        }
      }
      i++;
      setTimeout(nextToggle, 30);
    }
    nextToggle();
  }

  window.addEventListener('__sl_applyProfile', (e) => {
    const detail = (e as CustomEvent).detail;
    const eventId = detail && detail.eventId;
    const profile = detail && detail.profile;
    if (!eventId || !profile) return;

    if (profile.model) {
      const ok = DynamicStudioAPI.setModel(profile.model);
      if (ok) clearModelOverride();
      else installModelOverride(profile.model);
    }

    if (typeof profile.temperature !== 'undefined') {
      DynamicStudioAPI.setTemperature(profile.temperature);
    }

    if (profile.advanced && typeof profile.advanced === 'object') {
      DynamicStudioAPI.setAdvancedSettings(profile.advanced);
    }

    DynamicStudioAPI.setSystemInstructions(profile.systemInstructions, () => {
      applyTools(profile.tools, () => {
        window.dispatchEvent(new CustomEvent('__sl_result_' + eventId, { detail: true }));
      });
    });
  });

  let catalogNavigation = 0;
  window.addEventListener('__sl_routeChanged', () => { catalogNavigation++; });
  window.addEventListener('__sl_applyCatalogPrompt', (event) => {
    const { requestId, text, route } = (event as CustomEvent).detail || {};
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(requestId) ||
        typeof text !== 'string' || !text.trim() || text.length > 16000 ||
        route !== location.href) return;
    const epoch = chatEpoch;
    const navigation = catalogNavigation;
    const guard = () => location.href === route && chatEpoch === epoch && catalogNavigation === navigation;
    DynamicStudioAPI.setSystemInstructions(text, applied => {
      window.dispatchEvent(new CustomEvent('__sl_catalogPromptResult_' + requestId,
        { detail: { ok: applied === true && guard() } }));
    }, guard);
  });


  const URL_MARKER = 'GenerateContent';
  const EVENT_NAME = '__aisu_xhrCapture';

  const GENERATE_CONTENT_HOSTS = new Set([
    'aistudio.google.com',
    'alkalimakersuite-pa.clients6.google.com',
    'generativelanguage.googleapis.com'
  ]);
  const GENERATE_RPC_PATH_RE = /^\/\$rpc\/(?:google\.internal\.alkali\.applications\.makersuite\.v1\.)?MakerSuiteService\/(?:Stream)?GenerateContent$/i;
  const GENERATE_REST_PATH_RE = /^\/(?:v1(?:beta)?\/)?models\/[^/:]+:(?:stream)?generateContent$/i;

  function isGenerateContentUrl(u: unknown, method?: string) {
    if (!u || typeof u !== 'string') return false;
    if (method !== undefined && String(method).toUpperCase() !== 'POST') return false;
    try {
      const parsed = new URL(u, window.location?.href || 'https://aistudio.google.com');
      if (parsed.protocol !== 'https:') return false;
      if (!GENERATE_CONTENT_HOSTS.has(parsed.hostname)) return false;
      return GENERATE_RPC_PATH_RE.test(parsed.pathname) || GENERATE_REST_PATH_RE.test(parsed.pathname);
    } catch (_) {
      return false;
    }
  }

  let requestSequence = 0;
  let chatEpoch = 0;
  function requestMeta(): RequestMeta {
    return {
      version: 1,
      requestId: 'sl_req_' + Date.now() + '_' + (++requestSequence),
      epoch: chatEpoch,
      route: window.location.pathname,
      ts: Date.now()
    };
  }

  function emitRequest(meta: RequestMeta, body: unknown) {
    window.dispatchEvent(new CustomEvent('__sl_requestPayload', {
      detail: { ...meta, body: typeof body === 'string' ? body : null }
    }));
  }

  function emitRequestFinished(meta: RequestMeta, ok: boolean) {
    window.dispatchEvent(new CustomEvent('__sl_requestFinished', {
      detail: { ...meta, ok: !!ok }
    }));
  }

  function promptOperation(url: string) {
    try {
      const parsed = new URL(url, 'https://aistudio.google.com');
      if (!['aistudio.google.com', 'alkalimakersuite-pa.clients6.google.com'].includes(parsed.hostname)) return null;
      return parsed.pathname.match(/^\/\$rpc\/google\.internal\.alkali\.applications\.makersuite\.v1\.MakerSuiteService\/(CreatePrompt|UpdatePrompt)$/)?.[1] || null;
    } catch (_) { return null; }
  }

  function promptSaveMeta(operation: string): PromptSaveMeta {
    const meta = requestMeta();
    return { version: 1, saveId: meta.requestId, epoch: meta.epoch, route: meta.route, ts: meta.ts, operation };
  }

  function emitPromptSaveRequest(meta: PromptSaveMeta, body: unknown) {
    window.dispatchEvent(new CustomEvent('__sl_promptSaveRequest', {
      detail: { ...meta, body: typeof body === 'string' ? body : null }
    }));
  }

  function emitPromptSaveResult(meta: PromptSaveMeta, body: unknown, ok: boolean) {
    let name: string | null = null;
    if (ok) {
      try {
        const prompt = typeof body === 'string' ? JSON.parse(body.replace(/^\s*\)\]\}'[^\r\n]*[\r\n]+/, '')) : body;
        const value = Array.isArray(prompt) ? prompt[0] : null;
        if (typeof value === 'string' && /^prompts\/[A-Za-z0-9_-]+$/.test(value) &&
            parseGaisRoute('/' + value).isSavedChat) name = value;
      } catch (_) {}
    }
    window.dispatchEvent(new CustomEvent('__sl_promptSaveResult', {
      detail: { ...meta, ok: !!ok && !!name, complete: true, name }
    }));
  }

  let responseRecoveryEnabled = true;
  let interactiveAnswersEnabled = false;

  window.addEventListener('__sl_responseRecoveryToggle', (e) => {
    responseRecoveryEnabled = !!(e as CustomEvent).detail;
  });
  window.addEventListener('__sl_interactiveAnswersToggle', (event) => {
    if (typeof (event as CustomEvent).detail === 'boolean') interactiveAnswersEnabled = (event as CustomEvent).detail;
  });

  function interactiveRequestBody(body: any, rawUrl: string, method: string, route: string) {
    const parsedRoute = parseGaisRoute(route || '');
    if (!interactiveAnswersEnabled || typeof body !== 'string' || method !== 'POST' ||
        route !== window.location.pathname || !(parsedRoute.isNewChat || parsedRoute.isSavedChat)) return body;
    try {
      const url = new URL(rawUrl, 'https://aistudio.google.com');
      if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return body;
      const native = ['aistudio.google.com', 'alkalimakersuite-pa.clients6.google.com'].includes(url.hostname) &&
        /^\/\$rpc\/google\.internal\.alkali\.applications\.makersuite\.v1\.MakerSuiteService\/GenerateContent$/.test(url.pathname);
      const restModel = /^\/v1(?:beta)?\/models\/([A-Za-z0-9._-]+):(?:generateContent|streamGenerateContent)$/.exec(url.pathname);
      const rest = url.hostname === 'generativelanguage.googleapis.com' && restModel &&
        !/(?:image|imagen|video|veo|audio|tts|live)/i.test(restModel[1]);
      if (!native && !rest) return body;
      const rewrite = window.StudioLabAnswerGeneration?.rewriteRequest;
      if (typeof rewrite !== 'function') return body;
      const next = rewrite(body);
      return typeof next === 'string' ? next : body;
    } catch (_) { return body; }
  }

  // Capture native methods before Angular patches them.
  const _origOpen  = XMLHttpRequest.prototype.open;
  const _origSend  = XMLHttpRequest.prototype.send;
  const _origAbort = XMLHttpRequest.prototype.abort;
  const _origSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  // Headers are recorded so a continuation replays the page's own request exactly
  // instead of guessing at content types and service headers.
  XMLHttpRequest.prototype.setRequestHeader = function (this: SlXMLHttpRequest, name: string, value: string) {
    try {
      if (!this.__slHeaders) this.__slHeaders = [];
      this.__slHeaders.push([name, value]);
    } catch (_) { }
    return _origSetHeader.apply(this, arguments as any);
  };

  const _rtDesc = Object.getOwnPropertyDescriptor(
    XMLHttpRequest.prototype, 'responseText'
  );
  const _nativeRT = _rtDesc && _rtDesc.get;

  const _rDesc = Object.getOwnPropertyDescriptor(
    XMLHttpRequest.prototype, 'response'
  );
  const _nativeR = _rDesc && _rDesc.get;

  // A content-script event supplies the fallback model for outgoing generation requests.
  let overrideModelId: string | null = null;
  let overrideBaseModel: string | null = null;
  const activeGenerationXhrs = new Set<SlXMLHttpRequest>();

  function clearModelOverride() {
    overrideModelId = null;
    overrideBaseModel = null;
    if (document.documentElement) {
      delete document.documentElement.dataset.slActiveModel;
      delete document.documentElement.dataset.slActiveModelName;
    }
  }

  function installModelOverride(id: string) {
    if (typeof id !== 'string' || !/^(?:models\/)?[\w.-]+$/.test(id)) return;
    overrideModelId = id.replace(/^models\//, '');
    overrideBaseModel = DynamicStudioAPI.getModel();
  }

  function currentModelOverride() {
    if (!overrideModelId) return null;
    const nativeModel = DynamicStudioAPI.getModel();
    if (nativeModel && !overrideBaseModel) {
      // Settings mount lazily. Their first readable value establishes the
      // baseline; it does not prove that the user changed the model.
      overrideBaseModel = nativeModel;
    } else if (nativeModel && nativeModel !== overrideBaseModel && nativeModel !== overrideModelId) {
      clearModelOverride(); // A native selection supersedes the fallback.
    }
    return overrideModelId;
  }

  window.addEventListener('__sl_routeChanged', (event) => {
    const detail = (event as CustomEvent).detail;
    const current = detail?.current?.key;
    const previous = detail?.previous?.key;
    if (current && previous && current !== previous) clearModelOverride();
  });
  document.addEventListener('click', event => {
    const targetEl = event.target as Element | null;
    const resetButton = targetEl?.closest?.('button[data-test-clear="outside"][aria-label="New chat"]');
    let resetsChat = resetButton?.getAttribute?.('data-test-clear') === 'outside' &&
      resetButton?.getAttribute?.('aria-label') === 'New chat';
    if (!resetsChat && event.isTrusted === true && event.button === 0 &&
        !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      const anchor = targetEl?.closest?.('a[href]') as HTMLAnchorElement | null;
      try {
        const url = anchor && new URL(anchor.href, 'https://aistudio.google.com');
        resetsChat = !!url && url.origin === 'https://aistudio.google.com' && parseGaisRoute(url.pathname).isNewChat &&
          !anchor.download && (!anchor.target || anchor.target === '_self');
      } catch (_) {}
    }
    if (resetsChat) {
      // The same-path New Chat action reuses Angular's component. Invalidate
      // ownership before its handler runs, including native proxy clicks.
      chatEpoch++;
      activeGenerationXhrs.forEach(xhr => { xhr.__slUserCancelled = true; });
      window.dispatchEvent(new CustomEvent('__sl_chatReset', {
        detail: { version: 1, epoch: chatEpoch, route: window.location.pathname }
      }));
    }
    const explicitStop = targetEl?.closest?.('button.stop, [data-test-id="stop-button"], ms-run-button button[aria-label*="Stop" i]');
    const runButton = targetEl?.closest?.('ms-run-button button') as HTMLElement | null;
    // Native Run/Stop lacks a Stop class or aria-label; its label can include separate shortcut lines.
    const nativeStop = runButton && /(?:^|\n)\s*Stop\s*(?:\n|$)/i.test(runButton.innerText || '');
    if (explicitStop || nativeStop) {
      activeGenerationXhrs.forEach(xhr => { xhr.__slUserCancelled = true; });
    }
  }, true);

  // Fast, signal-only selection for existing text chats. Unlike __sl_setModel,
  // this does not install a network override or claim success on failure.
  window.addEventListener('__sl_trySetModel', (e) => {
    const detail = (e as CustomEvent).detail;
    const modelId = detail?.modelId;
    const requestId = detail?.requestId;
    if (!modelId || !requestId) return;
    let applied = false;
    try { applied = DynamicStudioAPI.setModel(modelId); } catch (_) {}
    if (applied) clearModelOverride();
    window.dispatchEvent(new CustomEvent('__sl_modelDirectResult', {
      detail: { requestId, applied }
    }));
  });

  window.addEventListener('__sl_setModel', (e) => {
    const detail = (e as CustomEvent).detail;
    const id = detail && (detail.modelId || detail.model);
    const modelName = detail && detail.modelName;
    if (id) {
      const activeModelId = id.replace(/^models\//, '');
      const setOk = DynamicStudioAPI.setModel(id);
      if (setOk) clearModelOverride();
      else installModelOverride(id);
      if (document.documentElement) {
        document.documentElement.dataset.slActiveModel = activeModelId;
        document.documentElement.dataset.slActiveModelName = modelName || activeModelId;
      }
      window.dispatchEvent(new CustomEvent('__sl_modelChanged', {
        detail: { modelId: activeModelId, modelName: modelName || activeModelId, signalApplied: setOk }
      }));
      console.log(
        '%c[Studio.lab] 🔄 Model override / signal set: ' + id + (setOk ? ' (Signal OK)' : ' (XHR fallback)'),
        'color:#87a9ff;font-weight:bold'
      );
    }
  });

  window.addEventListener('__sl_clearModelOverride', clearModelOverride);

  window.addEventListener('__sl_setTool', (e) => {
    const detail = (e as CustomEvent).detail;
    if (detail && detail.name) {
      DynamicStudioAPI.setTool(detail.name, detail.enabled);
    }
  });

  window.addEventListener('__sl_openEditPromptTitle', () => {
    DynamicStudioAPI.openEditPromptTitleDialog();
  });

  // Observation only. Blocking lives in the DNR ruleset; this list keeps the
  // console label in step with it so a blocked request and a logged request are
  // never two different URL sets.
  const TELEMETRY_PATTERNS = [
    'play.google.com/log',
    'play.googleapis.com/log',
    'google-analytics.com/',
    'analytics.google.com/',
    'googletagmanager.com/',
    '/cspreport',
    'gen_204',
    'generate_204',
    'cleardot.gif',
    'feedback-pa.clients6.google.com',
    'signal-pa.clients6.google.com',
    'scone-pa.clients6.google.com',
    'firebaselogging-pa.googleapis.com',
    'app-measurement.com',
    'google.com/pagead/',
    'google.com/measurement/',
    'google.com/rmkt/',
    'googleadservices.com',
    'googlesyndication.com',
    'doubleclick.net'
  ];

  function isTelemetryUrl(url: unknown) {
    if (!url || typeof url !== 'string') return false;
    for (let i = 0; i < TELEMETRY_PATTERNS.length; i++) {
      if (url.includes(TELEMETRY_PATTERNS[i])) return true;
    }
    return false;
  }

  function rewriteModelUrl(rawUrl: string, modelId: string) {
    if (!modelId) return rawUrl;
    try {
      const url = new URL(rawUrl, window.location.href || 'https://aistudio.google.com/');
      const pathname = url.pathname.replace(/\/models\/[^/:]+(?=:(?:stream)?generatecontent$)/i, '/models/' + modelId);
      if (pathname === url.pathname) return rawUrl;
      url.pathname = pathname;
      return url.href;
    } catch (_) { return rawUrl; }
  }

  // JSON token ranges let us edit schema fields without reserializing prompt
  // text, signatures, images, whitespace, or an unfinished streaming suffix.
  function readJsonNode(raw = '', offset = 0) {
    let pos = offset;
    const undef = Array(0)[0];
    const whitespace = () => { while (/\s/.test(raw[pos] || '') && pos < raw.length) pos++; };
    const read = (depth = 0) => {
      if (depth > 100) throw new Error('JSON nesting limit');
      whitespace();
      const start = pos, ch = raw[pos];
      if (ch === '[' || ch === '{') {
        const array = ch === '[', close = array ? ']' : '}';
        const node = { kind: array ? 'array' : 'object', start, end: ++pos, complete: false, items: Array(0), fields: new Map(), value: undef };
        whitespace();
        if (raw[pos] === close) { node.end = ++pos; node.complete = true; return node; }
        while (pos < raw.length) {
          let key;
          if (!array) {
            const keyNode = read(depth + 1);
            if (!keyNode.complete) return node;
            if (keyNode.kind !== 'string') throw new Error('Invalid JSON key');
            key = keyNode.value;
            whitespace();
            if (pos === raw.length) return node;
            if (raw[pos++] !== ':') throw new Error('Invalid JSON object');
          }
          const child = read(depth + 1);
          node.items.push(child);
          if (!array) node.fields.set(key, child);
          node.end = child.end;
          if (!child.complete) return node;
          whitespace();
          if (pos === raw.length) return node;
          if (raw[pos] === close) { node.end = ++pos; node.complete = true; return node; }
          if (raw[pos++] !== ',') throw new Error('Invalid JSON separator');
          whitespace();
        }
        return node;
      }
      if (ch === '"') {
        pos++;
        while (pos < raw.length) {
          if (raw[pos] === '\\') { pos += 2; continue; }
          if (raw[pos++] === '"') {
            const token = raw.slice(start, pos);
            return { kind: 'string', start, end: pos, complete: true, items: undef, fields: undef,
              value: token.length <= 512 ? JSON.parse(token) : undef };
          }
        }
        return { kind: 'string', start, end: raw.length, complete: false, items: undef, fields: undef, value: undef };
      }
      while (pos < raw.length && !/[\s,\]}]/.test(raw[pos])) pos++;
      const token = raw.slice(start, pos);
      if (!token || !/^(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(token)) {
        if (pos === raw.length) return { kind: 'primitive', start, end: pos, complete: false, items: undef, fields: undef, value: undef };
        throw new Error('Invalid JSON token');
      }
      // A final digit can still be followed by more digits in the next chunk.
      if (pos === raw.length && /^-?\d/.test(token)) return { kind: 'primitive', start, end: pos, complete: false, items: undef, fields: undef, value: undef };
      return { kind: 'primitive', start, end: pos, complete: true, items: undef, fields: undef, value: JSON.parse(token) };
    };
    return read(0);
  }

  function replaceJsonRanges(raw = '', replacements = [{ start: 0, end: 0, value: '' }].slice(0, 0)) {
    let result = raw;
    replacements.sort((a, b) => b.start - a.start).forEach(({ start, end, value }) => {
      result = result.slice(0, start) + value + result.slice(end);
    });
    return result;
  }

  function rewriteModelBody(body: any, modelId: string | null | undefined) {
    if (!modelId || typeof body !== 'string') return body;
    try {
      const root = readJsonNode(body);
      if (!root.complete || body.slice(root.end).trim()) return body;
      // MakerSuite's GenerateContentRequest proto field 1 is root[0]. The
      // public REST schema uses root.model. Never descend into contents/tools.
      const field = root.kind === 'array' && root.items[1]?.kind === 'array' ? root.items[0]
        : root.kind === 'object' ? root.fields.get('model') : null;
      if (field?.kind !== 'string' || typeof field.value !== 'string' ||
          !/^(?:models\/)?[\w.-]+$/.test(field.value)) return body;
      return replaceJsonRanges(body, [{ start: field.start, end: field.end,
        value: JSON.stringify((field.value.startsWith('models/') ? 'models/' : '') + modelId) }]);
    } catch (_) { return body; }
  }

  function emitResponse(meta: RequestMeta, body: unknown, ok: boolean) {
    if (!ok || typeof body !== 'string' || !body) return;
    window.dispatchEvent(new CustomEvent('__sl_responsePayload', {
      detail: { ...meta, body, ok: true, complete: true }
    }));
  }

  XMLHttpRequest.prototype.open = function (this: SlXMLHttpRequest, method: string, url: string | URL) {
    // A reopened XHR must not attribute its new response to an older save or replay old headers.
    if (this.__slPromptSaveFinish) this.__slPromptSaveFinish(false);
    this.__slHeaders = [];
    this.__slSendSeq = (this.__slSendSeq || 0) + 1;
    const rawUrl = typeof url === 'string' ? url : (url != null ? String(url) : '');
    let processedUrl = rawUrl;

    const modelOverride = currentModelOverride();
    if (modelOverride && isGenerateContentUrl(processedUrl, method)) {
      processedUrl = rewriteModelUrl(processedUrl, modelOverride);
      console.log(
        '%c[Studio.lab] 🔄 Model swapped in request: ' + overrideModelId,
        'color:#87a9ff'
      );
    }

    const isTelemetry = isTelemetryUrl(processedUrl);
    window.dispatchEvent(new CustomEvent('__sl_networkRequest', {
      detail: { url: processedUrl, method, ts: Date.now(), isTelemetry }
    }));

    this.__aisuUrl = processedUrl;
    this.__slRequestMethod = String(method).toUpperCase();
    this.__aisuIsGen = isGenerateContentUrl(processedUrl, method);
    this.__slPromptOperation = String(method).toUpperCase() === 'POST' ? promptOperation(processedUrl) : null;
    this.__slModelOverride = modelOverride;
    if (this.__slPatchedGeneration) {
      // Native XHR objects may be reopened for unrelated requests.
      delete (this as any).abort;
      delete (this as any).responseText;
      delete (this as any).response;
      this.__slPatchedGeneration = false;
    }

    if (this.__slPromptOperation || /prompt.*(?:update|create|save|set)|drive.*(?:files|upload)/i.test(processedUrl)) {
      window.dispatchEvent(new CustomEvent('__sl_savingState', { detail: { saving: true, url: processedUrl } }));
      this.addEventListener('loadend', function () {
        window.dispatchEvent(new CustomEvent('__sl_savingState', { detail: { saving: false, url: processedUrl } }));
      }, { once: true });
    }

    if (processedUrl.includes('ListModels')) {
      this.addEventListener('load', function () {
        try {
          const text = (this.responseType === 'json' || (this.response && typeof this.response === 'object'))
            ? null
            : (this.responseText || '{}').replace(/^\s*\)\]\}'[^\r\n]*[\r\n]+/, '');
          const raw = text === null ? this.response : JSON.parse(text);
          let modelsList: any[] = [];
          if (Array.isArray(raw)) {
            // Positional JSPB ListModelsResponse: raw[0] holds the Model tuples.
            modelsList = Array.isArray(raw[0]) && (raw[0].length === 0 || Array.isArray(raw[0][0]) || typeof raw[0][0] === 'object')
              ? raw[0]
              : raw;
          } else if (raw && Array.isArray(raw.models)) {
            modelsList = raw.models;
          } else if (raw && typeof raw === 'object') {
            for (const v of Object.values(raw)) {
              if (Array.isArray(v)) {
                modelsList = v;
                break;
              }
            }
          }
          if (modelsList.length > 0) {
            const NON_CHAT_MODEL_RE = /(?:antigravity|deep-research|imagen|veo|lyria|tts|audio|image|video|music|live|bidi|embedding|embed|aqa|robotics|computer-use|nano-banana|transcribe|speech)/i;
            const featured: { id: string; name: string }[] = [];
            const seen = new Set<string>();
            for (const m of modelsList) {
              if (!m) continue;
              let rawId = '';
              let displayName = '';
              if (Array.isArray(m)) {
                // JSPB Model tuple: m[0] = "models/<slug>", m[3] = displayName
                rawId = typeof m[0] === 'string' ? m[0] : '';
                displayName = typeof m[3] === 'string' && m[3].trim()
                  ? m[3].trim()
                  : rawId.replace(/^models\//, '');
              } else if (typeof m === 'object') {
                rawId = String(m.name || m.id || m.modelId || '');
                displayName = String(m.displayName || m.name || m.title || '').trim();
              }
              const id = rawId.replace(/^models\//, '').trim();
              if (displayName && id && !seen.has(id) && !NON_CHAT_MODEL_RE.test(id)) {
                seen.add(id);
                featured.push({ id, name: displayName });
              }
            }
            if (featured.length > 0) {
              try {
                if (typeof window !== 'undefined' && window.localStorage) {
                  window.localStorage.setItem('sl_featured_models', JSON.stringify(featured));
                }
              } catch (storageErr) { }
              window.dispatchEvent(new CustomEvent('__sl_featuredModels', { detail: featured }));
            }
          }
        } catch (e) { }
      });
    }

    const args = Array.from(arguments);
    if (processedUrl !== rawUrl || typeof url !== 'string') {
      args[1] = processedUrl;
    }
    return _origOpen.apply(this, args as any);
  };

  XMLHttpRequest.prototype.send = function (this: SlXMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    if (this.__slPromptOperation) {
      const xhr = this;
      const save = promptSaveMeta(this.__slPromptOperation);
      emitPromptSaveRequest(save, body);
      let finished = false;
      const finishSave = (ok: boolean) => {
        if (finished) return;
        finished = true;
        if (xhr.__slPromptSaveFinish === finishSave) delete xhr.__slPromptSaveFinish;
        let response;
        try { response = xhr.responseType === 'json' ? _nativeR?.call(xhr) : _nativeRT?.call(xhr); } catch (_) {}
        emitPromptSaveResult(save, response, ok);
      };
      this.__slPromptSaveFinish = finishSave;
      this.addEventListener('loadend', () => finishSave(xhr.status >= 200 && xhr.status < 300), { once: true });
      try { return _origSend.apply(this, arguments as any); }
      catch (error) { finishSave(false); throw error; }
    }
    if (!this.__aisuIsGen) {
      return _origSend.apply(this, arguments as any);
    }

    const modifiedBody = rewriteModelBody(body, this.__slModelOverride);
    if (typeof modifiedBody === 'string' && modifiedBody) {
      // withCredentials is what carries the SAPISID cookie to the RPC host; without
      // it a replayed request is answered 401 before the body is even considered.
      lastGeneration = {
        url: this.__aisuUrl || '',
        body: modifiedBody,
        headers: (this.__slHeaders || []).slice(),
        withCredentials: !!this.withCredentials
      };
    }

    const request = requestMeta();
    emitRequest(request, modifiedBody);
    const wireBody = interactiveRequestBody(modifiedBody, this.__aisuUrl || '', this.__slRequestMethod || '', request.route);

    const genModel = overrideModelId || DynamicStudioAPI.getModel();
    window.dispatchEvent(new CustomEvent('__sl_generateContentRequest', {
      detail: { url: this.__aisuUrl, model: genModel, ts: Date.now() }
    }));

    const xhr = this;
    xhr.__slPatchedGeneration = true;
    xhr.__slUserCancelled = false;
    activeGenerationXhrs.add(xhr);
    let finished = false;
    let captured = false;
    const emitCaptureOnce = (rawText: string, trigger: string, ts: number) => {
      if (captured || !rawText) return;
      captured = true;
      _dispatchCapture(rawText, trigger, ts);
    };
    const finish = (ok: boolean) => {
      if (finished) return;
      finished = true;
      activeGenerationXhrs.delete(xhr);
      if (xhr.status === 429) {
        // Surface Google's ground-truth 429 quota signal for limit-tracker without altering the response.
        try {
          const raw = _nativeRT ? (_nativeRT.call(xhr) || '') : '';
          const quotaMatch = /GenerateRequestsPerDayPerProjectPerModel[\w-]*/.exec(raw);
          const limitMatch = /"quotaValue"\s*:\s*"?(\d+)"?/.exec(raw);
          window.dispatchEvent(new CustomEvent('__sl_quotaExceeded', {
            detail: {
              version: 1,
              requestId: request.requestId,
              model: genModel || null,
              quotaId: quotaMatch ? quotaMatch[0] : null,
              limit: limitMatch ? parseInt(limitMatch[1], 10) : null,
              ts: Date.now()
            }
          }));
        } catch (_) {}
      }
      try { emitResponse(request, xhr.responseText, ok); } catch (_) {}
      emitRequestFinished(request, ok);
    };
    xhr.addEventListener('loadend', () => finish(!xhr.__slUserCancelled && xhr.status >= 200 && xhr.status < 300), { once: true });
    let snap = '';
    let snapTime = 0;
    let didLogSanitize = false;

    xhr.abort = function () {
      if (xhr.readyState === 4) {
        // GAIS's Closure XhrIo (Yy) calls xhr.abort() synchronously inside its
        // readyState === 4 listener as cleanup. When Recovery is off, _origAbort()
        // resets readyState/status/responseText to 0/"" and Blink skips load/loadend.
        // Snapshot and finalize idempotently before native cleanup resets the XHR.
        const isText = !xhr.responseType || xhr.responseType === 'text';
        const raw = (_nativeRT && isText) ? _nativeRT.call(xhr) : snap;
        const fin = raw || snap;
        const ok = !xhr.__slUserCancelled && xhr.status >= 200 && xhr.status < 300;
        if (fin) emitCaptureOnce(fin, ok ? 'LOAD' : 'ERROR', snapTime);
        finish(ok);
      }
      if (!responseRecoveryEnabled || xhr.__slUserCancelled || window.location.pathname !== request.route) {
        return _origAbort.apply(this, arguments as any);
      }
      // The app also aborts its own finished XHR as cleanup; only an unfinished
      // stream is worth reporting, otherwise every successful turn logs a block.
      if (xhr.readyState < 4) {
        console.log('%c[Studio.lab] 🚫 abort() blocked — preserving stream', 'color:#ff9800;font-weight:bold');
      }
      return;
    };

    let lastRaw: string | undefined, lastSanitized: string | undefined;
    const sanitize = (raw: string) => {
      if (raw !== lastRaw) { lastRaw = raw; lastSanitized = _sanitize(raw); }
      return lastSanitized;
    };
    if (_nativeRT) {
      Object.defineProperty(xhr, 'responseText', {
        get: function () {
          const raw = _nativeRT.call(this);
          if (!raw || !responseRecoveryEnabled) return raw;
          const clean = sanitize(raw);
          if (clean !== raw && !didLogSanitize) {
            didLogSanitize = true;
            console.log(
              '%c[Studio.lab] ✅ Block signal neutralized — text preserved',
              'color:#66bb6a;font-weight:bold'
            );
          }
          return clean;
        },
        configurable: true
      });
    }

    if (_nativeR) {
      Object.defineProperty(xhr, 'response', {
        get: function () {
          const rt = this.responseType;
          if (!rt || rt === 'text') {
            const raw = _nativeR.call(this);
            if (!responseRecoveryEnabled) return raw;
            return (raw && typeof raw === 'string') ? sanitize(raw) : raw;
          }
          return _nativeR.call(this);
        },
        configurable: true
      });
    }

    const sendSeq = this.__slSendSeq || 0;
    xhr.addEventListener('readystatechange', function (this: SlXMLHttpRequest) {
      if ((this.__slSendSeq || 0) !== sendSeq) return;
      const isText = !this.responseType || this.responseType === 'text';
      if (this.readyState === 3 && isText) {
        const raw = _nativeRT ? _nativeRT.call(this) : '';
        if (raw && raw.length > snap.length) {
          snap = raw;
          snapTime = Date.now();
        }
      }
      if (this.readyState === 4) {
        const raw = (_nativeRT && isText) ? _nativeRT.call(this) : snap;
        const fin = raw || snap;
        if (fin) emitCaptureOnce(fin, 'LOAD', snapTime);
        if (!xhr.__slUserCancelled && this.status >= 200 && this.status < 300) {
          finish(true);
        }
      }
    });

    xhr.addEventListener('abort', function (this: SlXMLHttpRequest) {
      if ((this.__slSendSeq || 0) !== sendSeq) return;
      if (snap) emitCaptureOnce(snap, 'ABORT', snapTime);
    });

    xhr.addEventListener('error', function (this: SlXMLHttpRequest) {
      if ((this.__slSendSeq || 0) !== sendSeq) return;
      if (snap) emitCaptureOnce(snap, 'ERROR', snapTime);
    });

    try {
      return _origSend.call(this, wireBody);
    } catch (error) {
      finish(false);
      throw error;
    }
  };

  // Finish reasons that mean Google stopped the answer on purpose. Everything
  // else — MAX_TOKENS, OTHER, MALFORMED_FUNCTION_CALL, the tool-call errors —
  // stays untouched, so a real failure is never repainted as a clean STOP.
  const BLOCK_FINISH_NAMES = new Set(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY',
    'SPII', 'BLOCKLIST', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'IMAGE_OTHER', 'MODEL_ARMOR']);
  // 16 is NO_IMAGE (non-blocking technical outcome), not a safety block.
  const BLOCK_FINISH_CODES = new Set([3, 4, 7, 8, 9, 11, 14, 15, 17]);
  // BlockReason: 1 SAFETY, 2 OTHER, 3 BLOCKLIST, 4 PROHIBITED_CONTENT, 5 IMAGE_SAFETY.
  const BLOCK_PROMPT_CODES = new Set([1, 2, 3, 4, 5]);

  function _sanitize(raw = '') {
    if (typeof raw !== 'string' || !raw) return raw;
    const replacements = [{ start: 0, end: 0, value: '' }].slice(0, 0);
    const anyNode = Array(0)[0];
    const replace = (node = anyNode, value = '') => {
      if (node?.complete) replacements.push({ start: node.start, end: node.end, value });
    };
    const blockedFinish = (node = anyNode) => node?.complete &&
      (BLOCK_FINISH_NAMES.has(node.value) || BLOCK_FINISH_CODES.has(node.value));
    // A rating tuple names its category, so a bare `true` inside one can only be
    // the blocked flag: probability is a string enum, never a boolean.
    const looksLikeRating = (node = anyNode) => node?.kind === 'array' &&
      node.items.some((item = anyNode) => item?.kind === 'string' && /^(?:HARM_CATEGORY_|PROBABILITY_)/i.test(String(item.value)));
    const clearRatings = (node = anyNode) => {
      if (node?.kind !== 'array') return;
      node.items.forEach((rating = anyNode) => {
        if (rating?.kind === 'object') {
          const blocked = rating.fields?.get('blocked');
          if (blocked?.value === true) replace(blocked, 'false');
          return;
        }
        if (!looksLikeRating(rating)) return;
        rating.items.forEach((slot = anyNode) => { if (slot?.value === true) replace(slot, 'false'); });
      });
    };
    const scanRatings = (node = anyNode, depth = 0) => {
      if (!node || node.kind !== 'array' || depth > 4) return;
      if (node.items.some(looksLikeRating)) { clearRatings(node); return; }
      node.items.forEach((item = anyNode) => { if (item?.kind === 'array') scanRatings(item, depth + 1); });
    };
    const contentIsModel = (node = anyNode) => node?.kind === 'array' && node.items[0]?.kind === 'array' &&
      node.items[1]?.value === 'model';
    const nativeFrame = (node = anyNode) => {
      if (node?.kind !== 'array' || node.items[0]?.kind !== 'array') return false;
      const candidates = node.items[0].items;
      const feedback = node.items[1];
      const hasFeedback = feedback?.kind === 'array' && BLOCK_PROMPT_CODES.has(feedback.items[0]?.value);
      if (!hasFeedback && (!candidates.length || !candidates.every((candidate = anyNode) =>
        candidate.kind === 'array' && (contentIsModel(candidate.items[0]) ||
          (node.items.length >= 3 && (candidate.items[0]?.value === null ||
            candidate.items[0]?.kind === 'array' && candidate.items[0].items.length === 0)))))) return false;
      candidates.forEach((candidate = anyNode) => {
        if (blockedFinish(candidate.items[1])) {
          replace(candidate.items[1], typeof candidate.items[1].value === 'number' ? '1' : '"STOP"');
          // Proto fields 2 and 4 are finishReason and finishMessage. Parts and
          // token usage have their own nested arrays and are never inspected.
          if (candidate.items[3]?.kind === 'string') replace(candidate.items[3], 'null');
        }
        scanRatings(candidate);
      });
      if (hasFeedback) replace(feedback, 'null');
      return true;
    };
    const response = (node = anyNode, depth = 0) => {
      if (!node || depth > 6) return;
      if (node.kind === 'object') {
        const candidates = node.fields.get('candidates');
        if (candidates?.kind === 'array') candidates.items.forEach((candidate = anyNode) => {
          if (candidate.kind !== 'object') return;
          const reason = candidate.fields.get('finishReason');
          if (blockedFinish(reason)) {
            replace(reason, typeof reason.value === 'number' ? '1' : '"STOP"');
            if (candidate.fields.get('finishMessage')?.kind === 'string') replace(candidate.fields.get('finishMessage'), 'null');
          }
          clearRatings(candidate.fields.get('safetyRatings'));
        });
        const feedback = node.fields.get('promptFeedback');
        if (feedback?.kind === 'object' && BLOCK_FINISH_NAMES.has(feedback.fields.get('blockReason')?.value)) replace(feedback, 'null');
        return;
      }
      if (nativeFrame(node)) return;
      // ServerStreaming returns [frames] and some builds double-wrap them, so the
      // walk is recursive instead of one fixed level. Text parts never match
      // nativeFrame, which is what keeps this from touching generated content.
      if (node.kind === 'array') node.items.forEach((frame = anyNode) => {
        if (frame.kind === 'object' || frame.kind === 'array') response(frame, depth + 1);
      });
    };
    try {
      if (/^\s*data:/.test(raw)) {
        const pattern = /(?:^|\n)data:\s*/g;
        let match;
        while ((match = pattern.exec(raw))) {
          if (raw.slice(pattern.lastIndex, pattern.lastIndex + 6) === '[DONE]') continue;
          response(readJsonNode(raw, pattern.lastIndex));
        }
      } else {
        let offset = raw.startsWith(")]}'") ? raw.indexOf('\n') + 1 : 0;
        while (offset < raw.length) {
          const node = readJsonNode(raw, offset);
          // Unknown length-prefixed transports must retain both their byte
          // counts and payloads; only the verified JSON envelopes are edited.
          if (node.kind !== 'array' && node.kind !== 'object') return raw;
          response(node);
          if (!node.complete) break;
          offset = node.end;
          while (/\s/.test(raw[offset] || '') && offset < raw.length) offset++;
        }
      }
      return replaceJsonRanges(raw, replacements);
    } catch (_) { return raw; } // Unknown/malformed encodings pass through intact.
  }

  function _completePrefix(text = '') {
    // End offset of the last complete frame in `text`, or 0 when the buffer ends
    // mid-frame. Handles the XSSI guard, SSE `data:` lines, bare JSON frames,
    // and completed inner frames inside an open outer array (`[[frame_0,`).
    const anyNode = Array(0)[0];
    const isFrame = (node = anyNode) => {
      if (!node || !node.complete) return false;
      if (node.kind === 'object') return true;
      if (node.kind !== 'array' || node.items[0]?.kind !== 'array') return false;
      const candidates = node.items[0].items;
      const feedback = node.items[1];
      if (feedback?.kind === 'array' && typeof feedback.items[0]?.value === 'number') return true;
      if (!candidates.length) return false;
      return candidates.every((c = anyNode) => c?.kind === 'array' && (
        (c.items[0]?.kind === 'array' && c.items[0].items[0]?.kind === 'array' && c.items[0].items[1]?.value === 'model') ||
        (node.items.length >= 3 && (c.items[0]?.value === null || (c.items[0]?.kind === 'array' && c.items[0].items.length === 0)))
      ));
    };
    const lastOpenFrameEnd = (node = anyNode, depth = 0) => {
      if (!node || node.kind !== 'array' || depth > 3) return 0;
      let best = 0;
      for (let i = 0; i < node.items.length; i++) {
        const item = node.items[i];
        if (item.complete) {
          if (isFrame(item)) best = item.end;
        } else if (item.kind === 'array') {
          const nested = lastOpenFrameEnd(item, depth + 1);
          if (nested > best) best = nested;
        }
      }
      return best;
    };
    let offset = text.startsWith(")]}'") ? text.indexOf('\n') + 1 : 0;
    let cut = 0;
    for (;;) {
      while (offset < text.length && /\s/.test(text[offset])) offset++;
      if (offset >= text.length) return cut;
      if (text.startsWith('data:', offset)) {
        const lineEnd = text.indexOf('\n', offset);
        if (lineEnd === -1) return cut;
        offset = lineEnd + 1;
        cut = offset;
        continue;
      }
      if (cut > 0 && (text[offset] === ',' || text[offset] === ']')) return cut;
      const node = readJsonNode(text, offset);
      if (!node.complete) {
        const inner = lastOpenFrameEnd(node, 0);
        return inner > cut ? inner : cut;
      }
      offset = node.end;
      cut = offset;
    }
  }

  // Fetch owns a live ReadableStream. Frames are held back until one whole JSON
  // value is buffered, so every rewrite lands on intact offsets instead of a
  // half-frame, and the page still receives frames as they complete.
  function _sanitizeStream(body = new ReadableStream()) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const encoderFallback = (bytes = '') => { try { return encoder.encode(bytes); } catch (_) { return null; } };
    let pending = '';
    let inArray = false;
    let deferredError = Array(0)[0];
    let hasDeferredError = false;
    const sanitizeTail = (rawTail = '') => {
      if (!inArray) return _sanitize(rawTail);
      const delim = rawTail.match(/^[\s,\]]+/);
      const prefix = delim ? delim[0] : '';
      const rest = rawTail.slice(prefix.length);
      return prefix + (rest ? _sanitize(rest) : '');
    };
    return new ReadableStream({
      async pull(controller) {
        if (hasDeferredError) {
          hasDeferredError = false;
          const err = deferredError;
          deferredError = Array(0)[0];
          controller.error(err);
          return;
        }
        // A pull that returns without enqueueing is never re-invoked by the
        // streams spec, so this loop keeps reading until one whole frame exists.
        for (;;) {
          let chunk;
          try {
            chunk = await reader.read();
          } catch (error) {
            pending += decoder.decode();
            if (pending) {
              const tail = encoderFallback(sanitizeTail(pending)) || encoderFallback(pending);
              pending = '';
              if (tail) {
                // WHATWG Streams drops queued chunks on controller.error(), so
                // deliver the flushed tail first and emit the error on next pull.
                deferredError = error;
                hasDeferredError = true;
                controller.enqueue(tail);
                return;
              }
            }
            controller.error(error);
            return;
          }
          if (chunk.done) {
            pending += decoder.decode();
            if (pending) {
              const tail = encoderFallback(sanitizeTail(pending)) || encoderFallback(pending);
              if (tail) controller.enqueue(tail);
              pending = '';
            }
            controller.close();
            return;
          }
          pending += decoder.decode(chunk.value, { stream: true });
          let out = '';
          for (;;) {
            if (inArray) {
              const delim = pending.match(/^[\s,\]]+/);
              if (delim) {
                out += delim[0];
                pending = pending.slice(delim[0].length);
                if (!pending) break;
              }
            }
            let cut = 0;
            try { cut = _completePrefix(pending); } catch (_) { cut = 0; }
            if (!cut) break;
            const head = pending.slice(0, cut);
            if (!inArray) {
              try {
                const start = head.startsWith(")]}'") ? head.indexOf('\n') + 1 : 0;
                if (head.slice(start).trimStart().startsWith('[')) {
                  const parsed = readJsonNode(head, start);
                  if (!parsed.complete) inArray = true;
                }
              } catch (_) {}
            }
            out += _sanitize(head);
            pending = pending.slice(cut);
            if (!pending) break;
          }
          if (out) {
            const bytes = encoderFallback(out);
            if (bytes) controller.enqueue(bytes);
            return;
          }
          // Unparseable transport, or one frame bigger than the guard. Release
          // it untouched rather than stalling the page behind a buffer.
          if (pending.length <= 1048576) continue;
          const flushed = encoderFallback(sanitizeTail(pending)) || encoderFallback(pending);
          if (flushed) controller.enqueue(flushed);
          pending = '';
          return;
        }
      },
      cancel(reason) {
        try { reader.cancel(reason).catch(() => { }); } catch (_) { }
      }
    });
  }

  // The last GenerateContent the page sent, replayed as the base for a continuation.
  let lastGeneration: LastGeneration | null = null;

  // A continuation is the page's own request with two turns appended: the partial
  // answer as a model turn, then an instruction to keep going. Only field 1
  // (contents) is edited, so safety settings, tools and the generation config
  // stay byte-identical to the request the frontend built.
  function _buildContinuationBody(rawBody = '', partialText = '', instruction = '') {
    if (typeof rawBody !== 'string' || !rawBody) return null;
    const root = readJsonNode(rawBody);
    if (!root.complete || root.kind !== 'array') return null;
    const contents = root.items[1];
    if (contents?.kind !== 'array') return null;
    const turns = [[[[null, partialText]], 'model'], [[[null, instruction]], 'user']]
      .map(turn => JSON.stringify(turn))
      .join(',');
    const insertAt = contents.end - 1;
    const needsComma = contents.items.length > 0;
    return replaceJsonRanges(rawBody, [{
      start: insertAt,
      end: insertAt,
      value: (needsComma ? ',' : '') + turns
    }]);
  }

  function _continueGeneration(partialText: string, instruction: string, done: (result: Record<string, any>) => void) {
    const base = lastGeneration;
    const body = base && _buildContinuationBody(base.body, partialText, instruction);
    if (!body) {
      done({ ok: false, error: 'no generation request captured on this route yet' });
      return;
    }
    const xhr = new XMLHttpRequest();
    _origOpen.call(xhr, 'POST', base.url, true);
    xhr.responseType = 'text';
    xhr.withCredentials = base.withCredentials === true;
    for (const [name, value] of base.headers) {
      try { _origSetHeader.call(xhr, name, value); } catch (_) { }
    }
    xhr.addEventListener('loadend', () => {
      const ok = xhr.status >= 200 && xhr.status < 300;
      let raw = '';
      try { raw = _nativeRT ? _nativeRT.call(xhr) : xhr.responseText; } catch (_) { }
      const text = ok ? _extractText(raw) : '';
      // The server answers a modified body with 403 "The caller does not have
      // permission", so the message is what tells a caller why, not the status.
      const error = ok ? null : String(raw || '').slice(0, 300);
      window.dispatchEvent(new CustomEvent('__sl_continued', {
        detail: { ok, status: xhr.status, text, error, length: raw.length, ts: Date.now() }
      }));
      done({ ok, status: xhr.status, text, error });
    }, { once: true });
    try {
      _origSend.call(xhr, body);
    } catch (error) {
      done({ ok: false, error: String((error && (error as Error).message) || error) });
    }
  }

  window.addEventListener('__sl_continueRequest', (event) => {
    const detail = (event as CustomEvent).detail || {};
    if (!responseRecoveryEnabled) return;
    const eventId = String(detail.eventId || '');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(eventId)) return;
    const instruction = typeof detail.instruction === 'string' && detail.instruction.trim()
      ? detail.instruction
      : 'Continue exactly where you stopped. Do not repeat the text above.';
    _continueGeneration(String(detail.text || ''), instruction,
      result => window.dispatchEvent(new CustomEvent('__sl_result_' + eventId, { detail: result })));
  });

  function _dispatchCapture(rawText: string, trigger: string, snapTime: number) {
    const text = _extractText(rawText);
    if (!text) return;
    window.dispatchEvent(new CustomEvent(EVENT_NAME, {
      detail: { text, trigger, ts: snapTime || Date.now() }
    }));
  }

  function _extractText(raw = '') {
    if (!raw) return '';
    // Only non-thought text parts count: [null, "<text>", ...] where slot 12
    // (thought) is absent/falsy. Descend into incomplete outer arrays so
    // mid-stream snapshots still extract all completed child frames.
    const parts = [''].slice(0, 0);
    const anyNode = Array(0)[0];
    const walk = (node = anyNode) => {
      if (!node) return;
      if (node.kind === 'array') {
        if (node.complete) {
          const head = node.items[0];
          const tail = node.items[1];
          if (head?.value === null && tail?.kind === 'string') {
            if (node.items[12]?.value) return;
            let text = typeof tail.value === 'string' ? tail.value : null;
            if (text === null && typeof tail.start === 'number' && typeof tail.end === 'number') {
              try { text = JSON.parse(raw.slice(tail.start, tail.end)); } catch (_) { text = null; }
            }
            if (typeof text === 'string' && text.trim() && !/^v\d+_/.test(text) && !text.includes('could not be generated')) parts.push(text);
            return;
          }
        }
        node.items.forEach(walk);
        return;
      }
      if (node.kind === 'object') node.fields.forEach(walk);
    };
    try {
      if (/^\s*data:/.test(raw)) {
        const pattern = /(?:^|\n)data:\s*/g;
        let match;
        while ((match = pattern.exec(raw))) {
          if (raw.slice(pattern.lastIndex, pattern.lastIndex + 6) === '[DONE]') continue;
          walk(readJsonNode(raw, pattern.lastIndex));
        }
        return parts.join('');
      }
      let offset = raw.startsWith(")]}'") ? raw.indexOf('\n') + 1 : 0;
      let sawStructured = false;
      while (offset < raw.length) {
        const node = readJsonNode(raw, offset);
        if (node.kind === 'array' || node.kind === 'object') sawStructured = true;
        walk(node);
        if (!node.complete) break;
        offset = node.end;
        while (/\s/.test(raw[offset] || '') && offset < raw.length) offset++;
      }
      if (parts.length) return parts.join('');
      if (sawStructured) return '';
    } catch (_) { }
    return '';
  }


  window.addEventListener('__sl_download_media', (e) => {
    const detail = (e as CustomEvent).detail || {};
    const filename = detail.filename || 'download';
    const target = $('[data-sl-dl-target="true"]');
    if (!target) return;
    target.removeAttribute('data-sl-dl-target');

    const nativeBtn = target.querySelector('button[aria-label*="ownload"]') ||
                      target.querySelector('.bottom-right-image-controls button');
    if (nativeBtn) {
      nativeBtn.click();
      return;
    }

    const img = target.querySelector('img');
    if (img && img.src && /^(?:https?:|blob:|data:image\/)/i.test(img.src)) {
      const a = el('<a target="_blank"></a>');
      a.href = img.src;
      a.download = filename.includes('.') ? filename : `${filename}.png`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => a.remove(), 1000);
      return;
    }

    target.click();
  });

  // declarativeNetRequest handles blocking; this wrapper records telemetry for the UI.
  const _origFetch = window.fetch;
  window.fetch = async function (input, init) {
    let url = typeof input === 'string' ? input
      : (input && ((input as Request).url || (input as URL).href)) || '';
    const explicitMethod = init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : undefined);
    const isGen = isGenerateContentUrl(url, explicitMethod);
    const method = String(explicitMethod || 'GET').toUpperCase();
    // Capture ownership before reading a Request body asynchronously.
    const request = isGen ? requestMeta() : null;
    const operation = method === 'POST' ? promptOperation(url) : null;
    const save = operation ? promptSaveMeta(operation) : null;
    const modelOverride = isGen ? currentModelOverride() : null;
    let requestBody = init && typeof init.body === 'string' ? init.body : null;
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    let effectiveRequest: Request | null = null;
    if ((isGen || save) && isRequest) {
      try {
        effectiveRequest = init === undefined ? (input as Request).clone() : new Request((input as Request).clone(), init);
        requestBody = await effectiveRequest.clone().text();
      } catch (_) { /* A disturbed/unreadable body retains native fetch behavior. */ }
    }

    const rewrittenUrl = modelOverride ? rewriteModelUrl(url, modelOverride) : url;
    const canonicalBody = modelOverride ? rewriteModelBody(requestBody, modelOverride) : requestBody;
    const supportedBody = !init || init.body === undefined || typeof init.body === 'string';
    const wireBody = request && supportedBody ? interactiveRequestBody(canonicalBody, rewrittenUrl, method, request.route) : canonicalBody;
    if (isRequest && effectiveRequest && (rewrittenUrl !== url || wireBody !== requestBody)) {
      const redirected = rewrittenUrl !== url ? new Request(rewrittenUrl, effectiveRequest) : effectiveRequest;
      input = wireBody !== requestBody ? new Request(redirected, { body: wireBody }) : redirected;
      init = undefined;
    } else {
      if (modelOverride && (typeof input === 'string' || typeof URL !== 'undefined' && input instanceof URL)) input = rewrittenUrl;
      if (init && typeof init.body === 'string' && wireBody !== requestBody) init = { ...init, body: wireBody };
    }
    url = rewrittenUrl;
    requestBody = canonicalBody;
    if (modelOverride) {
      console.log(
        '%c[Studio.lab] 🔄 Model swapped in fetch request: ' + overrideModelId,
        'color:#87a9ff;font-weight:bold'
      );
    }

    const isTelemetry = isTelemetryUrl(url);
    window.dispatchEvent(new CustomEvent('__sl_networkRequest', {
      detail: { url, method: (init && init.method) || (input && (input as Request).method) || 'GET', ts: Date.now(), isTelemetry }
    }));

    if (request) {
      const fetchModel = modelOverride || DynamicStudioAPI.getModel();
      emitRequest(request, requestBody);
      window.dispatchEvent(new CustomEvent('__sl_generateContentRequest', {
        detail: { url, model: fetchModel, ts: Date.now() }
      }));
    }
    if (save) emitPromptSaveRequest(save, requestBody);

    const isSave = !!save || /prompt.*(?:update|create|save|set)|drive.*(?:files|upload)/i.test(url);
    if (isSave) {
      window.dispatchEvent(new CustomEvent('__sl_savingState', { detail: { saving: true, url } }));
    }

    try {
      const res = await _origFetch.apply(this, init === undefined ? [input] : [input, init]);
      if (request) {
        if (res.status === 429 && typeof res.clone === 'function') {
          const fetchModel = modelOverride || DynamicStudioAPI.getModel();
          res.clone().text().then(raw => {
            const quotaMatch = /GenerateRequestsPerDayPerProjectPerModel[\w-]*/.exec(raw || '');
            const limitMatch = /"quotaValue"\s*:\s*"?(\d+)"?/.exec(raw || '');
            window.dispatchEvent(new CustomEvent('__sl_quotaExceeded', {
              detail: {
                version: 1,
                requestId: request.requestId,
                model: fetchModel || null,
                quotaId: quotaMatch ? quotaMatch[0] : null,
                limit: limitMatch ? parseInt(limitMatch[1], 10) : null,
                ts: Date.now()
              }
            }));
          }).catch(() => {});
        }
        if (res.ok && typeof res.clone === 'function') {
          // Read a clone in parallel; the page receives its original streaming
          // body immediately. Export/cleanup waits for the entire generation.
          try {
            res.clone().text().then(body => {
              emitResponse(request, body, true);
              emitRequestFinished(request, true);
            }).catch(() => emitRequestFinished(request, false));
          } catch (_) { emitRequestFinished(request, false); }
        } else emitRequestFinished(request, res.ok);
      }
      if (save) {
        if (res.ok && typeof res.clone === 'function') {
          try {
            res.clone().text().then(body => emitPromptSaveResult(save, body, true))
              .catch(() => emitPromptSaveResult(save, null, false));
          } catch (_) { emitPromptSaveResult(save, null, false); }
        } else emitPromptSaveResult(save, null, false);
      }
      if (isSave) {
        window.dispatchEvent(new CustomEvent('__sl_savingState', { detail: { saving: false, url } }));
      }
      // Sanitization for the fetch transport. The capture above already cloned the
      // original body, so the page can be handed a rewritten stream here.
      if (request && responseRecoveryEnabled && res.ok && res.body &&
          typeof ReadableStream === 'function' && typeof Response === 'function') {
        try {
          return new Response(_sanitizeStream(res.body), {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers
          });
        } catch (_) { }
      }
      return res;
    } catch (fetchErr) {
      if (request) emitRequestFinished(request, false);
      if (save) emitPromptSaveResult(save, null, false);
      if (isSave) {
        window.dispatchEvent(new CustomEvent('__sl_savingState', { detail: { saving: false, url } }));
      }
      throw fetchErr;
    }
  };

  // Expose latest observed build info on window so Settings Diagnostics can read it immediately.
  function emitBuildInfo() {
    try {
      const toggles = window._F_toggles_default_MakerSuite || null;
      const scripts = $$('script[src*="boq-makersuite"]');
      let buildId = null;
      if (scripts.length > 0) {
        const src = scripts[0].src;
        const match = src.match(/k=boq-makersuite\.MakerSuite\.[^/]+/);
        if (match) buildId = match[0].replace('k=boq-makersuite.MakerSuite.', '');
      }
      const info = { toggles, buildId, ts: Date.now() };
      (window as any).__slLastBuildInfo = info;
      window.dispatchEvent(new CustomEvent('__sl_buildInfo', { detail: info }));
    } catch (_) {}
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(emitBuildInfo, 2000);
  } else {
    window.addEventListener('DOMContentLoaded', () => setTimeout(emitBuildInfo, 2000));
  }

  window.addEventListener('__sl_requestBuildInfo', emitBuildInfo);

  window.addEventListener('__sl_getDiagnostics', (event) => {
    const eventId = String((event as CustomEvent)?.detail?.eventId || '');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(eventId)) return;
    const initRender = (window as any).__slInitialChatRender || null;
    const progRender = (window as any).__slProgressiveChatRender || null;
    const lastBuild = (window as any).__slLastBuildInfo || null;
    let runSettingsReady = false;
    try { runSettingsReady = !!DynamicStudioAPI.getRunSettingsComponent(); } catch (_) {}
    window.dispatchEvent(new CustomEvent('__sl_result_' + eventId, {
      detail: {
        buildId: typeof lastBuild?.buildId === 'string' ? lastBuild.buildId : null,
        lviewMapAvailable: typeof window.__NG_LVIEW_MAP__ !== 'undefined',
        lviewEntriesCount: window.__NG_LVIEW_MAP__ ? window.__NG_LVIEW_MAP__.size : null,
        dynamicStudioApiReady: true,
        runSettingsReady,
        initialChatRenderStatus: typeof initRender?.status === 'string' ? initRender.status : 'unavailable',
        progressiveChatRenderStatus: typeof progRender?.status === 'string' ? progRender.status : 'unavailable'
      }
    }));
  });

  console.log(
    '%c[Studio.lab] ⚡ Response Recovery + Telemetry Shield active (MAIN world)',
    'color:#87a9ff;font-weight:bold;font-size:12px'
  );
})();

