"use strict";
var StudioLabCore = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/sdk/core.ts
  var core_exports = {};
  __export(core_exports, {
    $: () => $,
    $$: () => $$,
    Fragment: () => Fragment,
    createJSX: () => createJSX,
    debounce: () => debounce,
    downloadBlob: () => downloadBlob,
    el: () => el,
    escapeHtml: () => escapeHtml,
    h: () => h,
    observe: () => observe,
    onAdded: () => onAdded,
    scope: () => scope,
    store: () => store,
    waitFor: () => waitFor
  });
  var Fragment = /* @__PURE__ */ Symbol.for("studiolab.jsx.fragment");
  var SVG_NS = "http://www.w3.org/2000/svg";
  var SVG_TAGS = /* @__PURE__ */ new Set([
    "svg",
    "g",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "text",
    "tspan",
    "desc",
    "title",
    "defs",
    "clipPath",
    "linearGradient",
    "stop",
    "use"
  ]);
  var HTML_ESCAPE_RE = /[&<>"']/g;
  var HTML_ESCAPE_MAP = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  };
  var $ = (sel, root = document) => root.querySelector(sel);
  var $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  function escapeHtml(value) {
    return String(value ?? "").replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch]);
  }
  function el(html) {
    const t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }
  function appendChild(parent, child, doc) {
    if (child === null || child === void 0 || typeof child === "boolean") return;
    if (Array.isArray(child)) {
      for (const item of child) appendChild(parent, item, doc);
      return;
    }
    if (typeof child === "string" || typeof child === "number") {
      const str = String(child);
      if (typeof doc.createTextNode === "function") parent.appendChild(doc.createTextNode(str));
      else parent.textContent = (parent.textContent || "") + str;
      return;
    }
    parent.appendChild(child);
  }
  function createJSX(doc) {
    function h2(tag, props, ...children) {
      const targetDoc = doc || globalThis.document;
      if (tag === Fragment) {
        const frag = targetDoc.createDocumentFragment();
        for (const child of children) appendChild(frag, child, targetDoc);
        return frag;
      }
      if (typeof tag === "function") {
        return tag({ ...props || {}, children });
      }
      const isSvg = SVG_TAGS.has(tag);
      const node = isSvg ? targetDoc.createElementNS(SVG_NS, tag) : targetDoc.createElement(tag);
      if (props) {
        for (const [key, value] of Object.entries(props)) {
          if (value === void 0 || value === null || key === "children") continue;
          if (key === "ref" && typeof value === "function") {
            value(node);
          } else if (key === "className" || key === "class") {
            if (isSvg) node.setAttribute("class", String(value));
            else node.className = String(value);
          } else if (key === "htmlFor") {
            node.htmlFor = String(value);
          } else if (key === "style" && typeof value === "object") {
            Object.assign(node.style, value);
          } else if (key === "dataset" && typeof value === "object") {
            Object.assign(node.dataset, value);
          } else if (key.startsWith("on") && typeof value === "function") {
            node.addEventListener(key.slice(2).toLowerCase(), value);
          } else if (typeof value === "boolean") {
            if (key in node && !isSvg && !key.includes("-")) node[key] = value;
            else if (value) node.setAttribute(key, "");
          } else if (!isSvg && !key.includes("-") && (key === "value" || key === "checked" || key === "tabIndex" || key === "type" || key === "id" || key === "name" || key === "autocomplete" || key === "inputMode" || key === "maxLength" || key === "noValidate" || key === "open" || key === "hidden" || key === "scope" || key === "min" || key === "max" || key === "step")) {
            node[key] = value;
          } else {
            node.setAttribute(key, String(value));
          }
        }
      }
      for (const child of children) appendChild(node, child, targetDoc);
      return node;
    }
    return { h: h2, Fragment };
  }
  var h = createJSX().h;
  function waitFor(read, { timeout = 2500, interval = 50, signal } = {}) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      let timer = null;
      let settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve(value);
      }
      function abort() {
        finish(null);
      }
      function tick() {
        if (settled) return;
        let v = null;
        try {
          v = read();
        } catch {
        }
        if (settled) return;
        if (v) return finish(v);
        if (performance.now() - t0 >= timeout) return finish(null);
        timer = setTimeout(tick, interval);
      }
      if (signal?.aborted) return finish(null);
      signal?.addEventListener("abort", abort, { once: true });
      tick();
    });
  }
  function debounce(fn, ms = 200) {
    let t = null;
    return (...args) => {
      if (t !== null) clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }
  function observe(root, opts, cb) {
    const o = new MutationObserver(cb);
    if (root) o.observe(root, opts);
    return () => o.disconnect();
  }
  function onAdded(root, selector, cb) {
    if (!root) return () => {
    };
    $$(selector, root).forEach((node) => cb(node));
    return observe(root, { childList: true, subtree: true }, (records) => {
      const seen = /* @__PURE__ */ new Set();
      const emit = (node) => {
        if (seen.has(node)) return;
        seen.add(node);
        cb(node);
      };
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (n.nodeType !== 1) continue;
          const elem = n;
          if (elem.matches?.(selector)) emit(elem);
          elem.querySelectorAll?.(selector).forEach(emit);
        }
      }
    });
  }
  function scope() {
    const cleanups = /* @__PURE__ */ new Set();
    let disposed = false;
    function add(cleanup) {
      let active = true;
      const cancel = () => {
        if (!active) return;
        active = false;
        cleanups.delete(cancel);
        try {
          cleanup();
        } catch (_) {
        }
      };
      if (disposed) cancel();
      else cleanups.add(cancel);
      return cancel;
    }
    function listen(target, type, handler, options) {
      if (disposed) return () => {
      };
      target.addEventListener(type, handler, options);
      return add(() => target.removeEventListener(type, handler, options));
    }
    function observeInstance(observer, target, options) {
      if (disposed) {
        observer.disconnect();
        return observer;
      }
      observer.observe(target, options);
      add(() => observer.disconnect());
      return observer;
    }
    function timeout(fn, delay) {
      if (disposed) return () => {
      };
      let cancel = () => {
      };
      const id = setTimeout(() => {
        cancel();
        if (!disposed) fn();
      }, delay);
      cancel = add(() => clearTimeout(id));
      return cancel;
    }
    function interval(fn, delay) {
      if (disposed) return () => {
      };
      const id = setInterval(() => {
        if (!disposed) fn();
      }, delay);
      return add(() => clearInterval(id));
    }
    function frame(fn) {
      if (disposed) return () => {
      };
      let cancel = () => {
      };
      const id = requestAnimationFrame((time) => {
        cancel();
        if (!disposed) fn(time);
      });
      cancel = add(() => cancelAnimationFrame(id));
      return cancel;
    }
    return {
      get disposed() {
        return disposed;
      },
      add,
      listen,
      on: listen,
      observe: observeInstance,
      timeout,
      interval,
      every: (ms, fn) => interval(fn, ms),
      frame,
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const cleanup of [...cleanups].reverse()) {
          try {
            cleanup();
          } catch (_) {
          }
        }
      }
    };
  }
  function getStorageApi() {
    return typeof chrome !== "undefined" && chrome?.storage?.local ? chrome.storage : null;
  }
  var store = {
    get(keys, fallback) {
      const api = getStorageApi();
      if (!api) return Promise.reject(new Error("Extension storage is unavailable in this world."));
      if (keys !== null && typeof keys === "object" && !Array.isArray(keys)) {
        const defaults = keys;
        return api.local.get(Object.keys(defaults)).then((data) => {
          const out = {};
          for (const k of Object.keys(defaults)) {
            out[k] = Object.hasOwn(data, k) ? data[k] : defaults[k];
          }
          return out;
        });
      }
      return api.local.get(keys ?? null).then((data) => {
        if (keys == null) return { ...fallback, ...data };
        if (typeof keys === "string") return Object.hasOwn(data, keys) ? data[keys] : fallback;
        const out = {};
        for (const k of keys) out[k] = Object.hasOwn(data, k) ? data[k] : fallback?.[k];
        return out;
      });
    },
    set(obj) {
      const api = getStorageApi();
      if (!api) return Promise.reject(new Error("Extension storage is unavailable in this world."));
      return api.local.set(obj);
    },
    remove(keys) {
      const api = getStorageApi();
      if (!api) return Promise.reject(new Error("Extension storage is unavailable in this world."));
      return api.local.remove(keys);
    },
    onChange(cb) {
      const api = getStorageApi();
      if (!api?.onChanged) return () => {
      };
      const h2 = (changes, area) => cb(changes, area);
      api.onChanged.addListener(h2);
      return () => api.onChanged.removeListener(h2);
    }
  };
  return __toCommonJS(core_exports);
})();
