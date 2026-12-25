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

  // src/main/initial-chat-render.ts
  var win = window;
  function initInitialChatRender() {
    if (win.__slInitialChatRender) return;
    let enabled = true;
    try {
      enabled = window.localStorage.getItem(INITIAL_RENDER_PREFERENCE_KEY) !== "false";
    } catch (_) {
    }
    let status = "waiting";
    let deferred = 0;
    let native = 0;
    let timer = null;
    let retainDirectiveWatch = null;
    const cleanups = [];
    const diagnostics = Object.freeze({
      version: 1,
      get enabled() {
        return enabled;
      },
      get status() {
        return status;
      },
      get deferred() {
        return deferred;
      },
      get native() {
        return native;
      }
    });
    Object.defineProperty(window, "__slInitialChatRender", { value: diagnostics, configurable: true });
    window.addEventListener("__sl_initialChatRenderToggle", (event) => {
      const detail = event?.detail;
      if (typeof detail?.enabled !== "boolean") return;
      enabled = detail.enabled;
      if (detail.persist === true) {
        try {
          window.localStorage.setItem(INITIAL_RENDER_PREFERENCE_KEY, String(enabled));
        } catch (_) {
        }
      }
    });
    function finish(nextStatus) {
      status = nextStatus;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      for (const cleanup of cleanups.splice(0).reverse()) {
        try {
          cleanup();
        } catch (_) {
        }
      }
      retainDirectiveWatch = null;
    }
    function escapePattern(value) {
      return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
      const escaped = escapePattern(param);
      return new RegExp(`^(?:${escaped}\\.[\\w$]+=[^;{}]+;return${escaped}|return\\(?${escaped}\\.[\\w$]+=[^;{}]+,${escaped}\\)?);?$`).test(body);
    }
    function looksLikeDirectiveFactory(fn) {
      if (typeof fn !== "function") return false;
      const source = Function.prototype.toString.call(fn);
      const normalized = source.replace(/\s+/g, " ").trim();
      if (isForwardRefLike(source) || /\bPromise\b|__awaiter|\bGenerator\b|\.next\(|\.throw\(|Symbol\.|^\s*async\b|function\s*\*|\[[\w$]+\.index\]|Array\.isArray\(/.test(source)) {
        return false;
      }
      if (/\b(?:type|inputs|outputs|selectors|features|metadata|ɵdir)\b|\.(?:da|ka|oa|sa)\b/.test(source)) {
        return true;
      }
      if (/^function\s*\([\w$]+\)\s*\{\s*return\s+[\w$]+\(\(\)\s*=>\s*\{\s*var\s+[\w$]+\s*=\s*[\w$]+\([\w$]+\)\s*;\s*[\w$]+\([\w$]+\)\s*;\s*return\s+[\w$]+\s*;?\s*\}\)\s*;?\s*\}$/.test(normalized)) {
        return true;
      }
      return /^function\s*\(\s*\)\s*\{\s*return\s+['"][^'"]*['"]\s*;?\s*\}$/.test(source.trim());
    }
    function targetHook(metadata) {
      const selectors = getSelectors(metadata);
      if (!selectors || selectors.length !== 1 || JSON.stringify(selectors[0]) !== '["","msHeightChanged",""]' || typeof metadata.type !== "function") return null;
      const prototype = metadata.type.prototype;
      const candidates = [];
      for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
        if (name === "constructor" || typeof descriptor.value !== "function") continue;
        const source = Function.prototype.toString.call(descriptor.value).replace(/\s+/g, "");
        const match = source.match(/^(?:[\w$]+|function(?:[\w$]+)?)\(\)\{this\.([\w$]+)\.observe\(this\.([\w$]+)\.nativeElement\);this\.([\w$]+)=this\.\2\.nativeElement\.offsetHeight;this\.([\w$]+)\.emit\(this\.\3\);?\}$/);
        if (match && metadata.outputs?.[match[4]] === "heightChanged") candidates.push({ name, descriptor, match });
      }
      if (candidates.length !== 1) return null;
      const candidate = candidates[0];
      const [, observer, element, height, emitter] = candidate.match;
      const constructor = Function.prototype.toString.call(metadata.type).replace(/\s+/g, "");
      const observerStart = constructor.indexOf("this." + observer + "=newResizeObserver(");
      const callbackEnd = observerStart < 0 ? -1 : constructor.indexOf("}" + candidate.name + "(", observerStart);
      const callback = callbackEnd > observerStart ? constructor.slice(observerStart, callbackEnd) : "";
      const initialHeight = new RegExp("this\\." + escapePattern(height) + "=0[;,]");
      const notification = new RegExp("([\\w$]+)!==this\\." + escapePattern(height) + "&&\\(this\\." + escapePattern(height) + "=\\1,this\\." + escapePattern(emitter) + "\\.emit\\(this\\." + escapePattern(height) + "\\)\\)");
      if (observerStart < 0 || callbackEnd <= observerStart || !initialHeight.test(constructor.slice(0, observerStart)) || !callback.includes(".contentRect.height") || !notification.test(callback)) return null;
      return { ...candidate, prototype, observer, element, emitter };
    }
    function patch(metadata) {
      const target = targetHook(metadata);
      if (!target) {
        finish("unsupported");
        return;
      }
      const original = target.descriptor.value;
      const replacement = function() {
        if (enabled && isSavedChatRoute()) {
          try {
            const element = this[target.element]?.nativeElement;
            const observer = this[target.observer];
            const emitterObj = this[target.emitter];
            if (element?.closest?.("ms-chat-session") && observer instanceof ResizeObserver && typeof emitterObj?.emit === "function") {
              observer.observe(element);
              deferred++;
              return;
            }
          } catch (_) {
          }
        }
        native++;
        return Reflect.apply(original, this, arguments);
      };
      Object.defineProperty(target.prototype, target.name, { ...target.descriptor, value: replacement });
      finish("active");
    }
    function observeDirectiveExport(namespace) {
      if (!namespace || typeof namespace !== "object") {
        finish("unsupported");
        return;
      }
      const ns = namespace;
      const retain = ["Qe", "jf", "ne", "me"].map((name) => watchDirectiveExport(ns, name)).filter((fn) => Boolean(fn));
      if (!retain.length) {
        finish("unsupported");
        return;
      }
      retainDirectiveWatch = () => retain.reduce((active, watch) => watch() || active, false);
    }
    function watchDirectiveExport(namespace, name) {
      const descriptor = Object.getOwnPropertyDescriptor(namespace, name);
      if (descriptor && (!("value" in descriptor) || !descriptor.configurable || !descriptor.writable)) {
        return null;
      }
      if (descriptor && typeof descriptor.value === "function" && !looksLikeDirectiveFactory(descriptor.value)) {
        return null;
      }
      let value = descriptor?.value;
      let wrapper = null;
      const wrap = (original2) => {
        if (!looksLikeDirectiveFactory(original2)) {
          wrapper = null;
          return original2;
        }
        wrapper = function() {
          const result = Reflect.apply(original2, this, arguments);
          const metadata = arguments[0];
          const selectors = getSelectors(metadata);
          if (selectors && selectors.some((selector) => Array.isArray(selector) && selector.includes("msHeightChanged"))) {
            try {
              patch(metadata);
            } catch (_) {
              finish("unsupported");
            }
          }
          return result;
        };
        return wrapper;
      };
      let assigned = !!descriptor;
      let original = value;
      value = wrap(value);
      const getter = () => value;
      const setter = (next) => {
        assigned = true;
        original = next;
        if (typeof next === "function" && !looksLikeDirectiveFactory(next)) {
          wrapper = null;
          value = next;
          Object.defineProperty(namespace, name, {
            value: next,
            configurable: true,
            enumerable: descriptor?.enumerable ?? true,
            writable: true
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
      cleanups.push(() => {
        const current = Object.getOwnPropertyDescriptor(namespace, name);
        const ownedAccessor = current?.get === getter && current.set === setter;
        if (!ownedAccessor && current?.value !== wrapper) return;
        if (!assigned) delete namespace[name];
        else {
          Object.defineProperty(namespace, name, {
            value: original,
            configurable: true,
            enumerable: descriptor?.enumerable ?? true,
            writable: true
          });
        }
      });
      return () => {
        if (typeof original !== "function" || typeof wrapper !== "function") return false;
        const current = Object.getOwnPropertyDescriptor(namespace, name);
        if (current?.get === getter && current.set === setter) {
          Object.defineProperty(namespace, name, {
            value: wrapper,
            configurable: true,
            enumerable: descriptor?.enumerable ?? true,
            writable: true
          });
          return true;
        }
        return current?.value === wrapper;
      };
    }
    try {
      const descriptor = Object.getOwnPropertyDescriptor(window, "default_MakerSuite");
      if (descriptor?.value && typeof descriptor.value === "object") {
        observeDirectiveExport(descriptor.value);
      } else if (!descriptor || "value" in descriptor && descriptor.configurable && descriptor.writable) {
        let value = descriptor?.value;
        let assigned = !!descriptor;
        const getter = () => value;
        const setter = (next) => {
          value = next;
          assigned = true;
          Object.defineProperty(window, "default_MakerSuite", {
            value,
            configurable: true,
            enumerable: descriptor?.enumerable ?? true,
            writable: true
          });
          observeDirectiveExport(next);
        };
        Object.defineProperty(window, "default_MakerSuite", {
          configurable: true,
          enumerable: descriptor?.enumerable ?? true,
          get: getter,
          set: setter
        });
        cleanups.push(() => {
          const current = Object.getOwnPropertyDescriptor(window, "default_MakerSuite");
          if (current?.get !== getter || current.set !== setter) return;
          if (!assigned) delete win.default_MakerSuite;
          else Object.defineProperty(window, "default_MakerSuite", { ...descriptor, value });
        });
      } else {
        finish("unsupported");
      }
      if (status === "waiting") {
        timer = setTimeout(() => {
          timer = null;
          try {
            if (retainDirectiveWatch?.()) return;
          } catch (_) {
          }
          finish("unsupported");
        }, 2e4);
      }
    } catch (_) {
      finish("unsupported");
    }
  }
  initInitialChatRender();
})();
