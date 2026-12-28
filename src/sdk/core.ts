// Internal Studio.lab SDK: zero-dependency DOM, observer, storage, lifecycle,
// escaping, download, and lightweight JSX primitives for MAIN and ISOLATED worlds.

export type Cleanup = () => void;

export interface WaitForOptions {
  timeout?: number;
  interval?: number;
  signal?: AbortSignal;
}

export interface Scope {
  readonly disposed: boolean;
  add(cleanup: Cleanup): Cleanup;
  listen(target: EventTarget, type: string, handler: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): Cleanup;
  on(target: EventTarget, type: string, handler: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): Cleanup;
  observe<T extends { observe: (...args: any[]) => void; disconnect: () => void }>(
    observer: T,
    target: Node,
    options?: MutationObserverInit | ResizeObserverOptions | IntersectionObserverInit
  ): T;
  timeout(fn: () => void, delay: number): Cleanup;
  interval(fn: () => void, delay: number): Cleanup;
  every(ms: number, fn: () => void): Cleanup;
  frame(fn: FrameRequestCallback): Cleanup;
  dispose(): void;
}

export type JSXChild = Node | string | number | boolean | null | undefined | JSXChild[];
export type JSXProps = Record<string, any> | null | undefined;
export type JSXTag = string | ((props: Record<string, any>) => Node);

export const Fragment = Symbol.for('studiolab.jsx.fragment');

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'desc', 'title', 'defs', 'clipPath', 'linearGradient', 'stop', 'use'
]);

const HTML_ESCAPE_RE = /[&<>"']/g;
const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export const $ = <T extends Element = Element>(sel: string, root: ParentNode = document): T | null =>
  root.querySelector<T>(sel);

export const $$ = <T extends Element = Element>(sel: string, root: ParentNode = document): T[] =>
  [...root.querySelectorAll<T>(sel)];

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(HTML_ESCAPE_RE, ch => HTML_ESCAPE_MAP[ch]);
}

export function el<T extends Element = Element>(html: string): T | null {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as T | null;
}

export function downloadBlob(content: Blob | BlobPart, filename: string, mimeType = 'application/octet-stream'): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function downloadJson(data: unknown, filename: string, trailingNewline = false): void {
  const text = JSON.stringify(data, null, 2) + (trailingNewline ? '\n' : '');
  downloadBlob(text, filename, 'application/json');
}

// Coalesces repeated calls into one requestAnimationFrame turn.
export function rafBatch(fn: () => void): (() => void) & { cancel: () => void } {
  let frameId: number | null = null;
  const schedule = Object.assign(
    () => {
      if (frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        fn();
      });
    },
    {
      cancel() {
        if (frameId === null) return;
        cancelAnimationFrame(frameId);
        frameId = null;
      }
    }
  );
  return schedule;
}

function appendChild(parent: Node, child: JSXChild, doc: Document): void {
  if (child === null || child === undefined || typeof child === 'boolean') return;
  if (Array.isArray(child)) {
    for (const item of child) appendChild(parent, item, doc);
    return;
  }
  if (typeof child === 'string' || typeof child === 'number') {
    const str = String(child);
    if (typeof doc.createTextNode === 'function') parent.appendChild(doc.createTextNode(str));
    else parent.textContent = (parent.textContent || '') + str;
    return;
  }
  parent.appendChild(child);
}

// Creates a DOM/SVG JSX factory bound to a specific Document (supports isolated
// test fixtures without mutating globalThis.document).
export function createJSX(doc?: Document) {
  function h(tag: JSXTag | typeof Fragment, props: JSXProps, ...children: JSXChild[]): Node {
    const targetDoc = doc || globalThis.document;
    if (tag === Fragment) {
      const frag = targetDoc.createDocumentFragment();
      for (const child of children) appendChild(frag, child, targetDoc);
      return frag;
    }
    if (typeof tag === 'function') {
      return tag({ ...(props || {}), children });
    }
    const isSvg = SVG_TAGS.has(tag);
    const node = isSvg ? targetDoc.createElementNS(SVG_NS, tag) : targetDoc.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || key === 'children') continue;
        if (key === 'ref' && typeof value === 'function') {
          value(node);
        } else if (key === 'className' || key === 'class') {
          if (isSvg) node.setAttribute('class', String(value));
          else (node as HTMLElement).className = String(value);
        } else if (key === 'htmlFor') {
          (node as HTMLLabelElement).htmlFor = String(value);
        } else if (key === 'style' && typeof value === 'object') {
          Object.assign((node as HTMLElement).style, value);
        } else if (key === 'dataset' && typeof value === 'object') {
          Object.assign((node as HTMLElement).dataset, value);
        } else if (key.startsWith('on') && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (typeof value === 'boolean') {
          if (key in node && !isSvg && !key.includes('-')) (node as Record<string, any>)[key] = value;
          else if (value) node.setAttribute(key, '');
        } else if (!isSvg && !key.includes('-') && (key === 'value' || key === 'checked' || key === 'tabIndex' || key === 'type' || key === 'id' || key === 'name' || key === 'autocomplete' || key === 'inputMode' || key === 'maxLength' || key === 'noValidate' || key === 'open' || key === 'hidden' || key === 'scope' || key === 'min' || key === 'max' || key === 'step')) {
          (node as Record<string, any>)[key] = value;
        } else {
          node.setAttribute(key, String(value));
        }
      }
    }
    for (const child of children) appendChild(node, child, targetDoc);
    return node;
  }
  return { h, Fragment };
}

export const h = createJSX().h;

// Polls a synchronous reader until truthy; resolves value or null on timeout/abort.
export function waitFor<T>(read: () => T | null | undefined | false, { timeout = 2500, interval = 50, signal }: WaitForOptions = {}): Promise<T | null> {
  return new Promise(resolve => {
    const t0 = performance.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    function finish(value: T | null): void {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolve(value);
    }
    function abort(): void { finish(null); }
    function tick(): void {
      if (settled) return;
      let v: T | null | undefined | false = null;
      try { v = read(); } catch { /* transient DOM/view read error */ }
      if (settled) return;
      if (v) return finish(v);
      if (performance.now() - t0 >= timeout) return finish(null);
      timer = setTimeout(tick, interval);
    }
    if (signal?.aborted) return finish(null);
    signal?.addEventListener('abort', abort, { once: true });
    tick();
  });
}

export function debounce<T extends (...args: any[]) => void>(fn: T, ms = 200): (...args: Parameters<T>) => void {
  let t: ReturnType<typeof setTimeout> | null = null;
  return (...args: Parameters<T>) => {
    if (t !== null) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export function observe(root: Node | null | undefined, opts: MutationObserverInit, cb: MutationCallback): Cleanup {
  const o = new MutationObserver(cb);
  if (root) o.observe(root, opts);
  return () => o.disconnect();
}

export function onAdded<T extends Element = Element>(root: ParentNode | null | undefined, selector: string, cb: (el: T) => void): Cleanup {
  if (!root) return () => {};
  $$(selector, root).forEach(node => cb(node as T));
  return observe(root, { childList: true, subtree: true }, records => {
    const seen = new Set<Element>();
    const emit = (node: Element): void => {
      if (seen.has(node)) return;
      seen.add(node);
      cb(node as T);
    };
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        const elem = n as Element;
        if (elem.matches?.(selector)) emit(elem);
        elem.querySelectorAll?.(selector).forEach(emit);
      }
    }
  });
}

// Releases listeners, observers, timers, frames, and custom cleanups exactly once
// in reverse order; registrations after dispose run immediately or no-op.
export function scope(): Scope {
  const cleanups = new Set<Cleanup>();
  let disposed = false;
  function add(cleanup: Cleanup): Cleanup {
    let active = true;
    const cancel: Cleanup = () => {
      if (!active) return;
      active = false;
      cleanups.delete(cancel);
      try { cleanup(); } catch (_) {}
    };
    if (disposed) cancel();
    else cleanups.add(cancel);
    return cancel;
  }
  function listen(target: EventTarget, type: string, handler: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): Cleanup {
    if (disposed) return () => {};
    target.addEventListener(type, handler, options);
    return add(() => target.removeEventListener(type, handler, options));
  }
  function observeInstance<T extends { observe: (...args: any[]) => void; disconnect: () => void }>(
    observer: T,
    target: Node,
    options?: MutationObserverInit | ResizeObserverOptions | IntersectionObserverInit
  ): T {
    if (disposed) { observer.disconnect(); return observer; }
    observer.observe(target, options);
    add(() => observer.disconnect());
    return observer;
  }
  function timeout(fn: () => void, delay: number): Cleanup {
    if (disposed) return () => {};
    let cancel: Cleanup = () => {};
    const id = setTimeout(() => { cancel(); if (!disposed) fn(); }, delay);
    cancel = add(() => clearTimeout(id));
    return cancel;
  }
  function interval(fn: () => void, delay: number): Cleanup {
    if (disposed) return () => {};
    const id = setInterval(() => { if (!disposed) fn(); }, delay);
    return add(() => clearInterval(id));
  }
  function frame(fn: FrameRequestCallback): Cleanup {
    if (disposed) return () => {};
    let cancel: Cleanup = () => {};
    const id = requestAnimationFrame(time => { cancel(); if (!disposed) fn(time); });
    cancel = add(() => cancelAnimationFrame(id));
    return cancel;
  }
  return {
    get disposed() { return disposed; },
    add,
    listen,
    on: listen,
    observe: observeInstance,
    timeout,
    interval,
    every: (ms: number, fn: () => void) => interval(fn, ms),
    frame,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const cleanup of [...cleanups].reverse()) {
        try { cleanup(); } catch (_) {}
      }
    },
  };
}

function getStorageApi(): typeof chrome.storage | null {
  return typeof chrome !== 'undefined' && chrome?.storage?.local ? chrome.storage : null;
}

export const store = {
  get(keys?: string | string[] | Record<string, any> | null, fallback?: any): Promise<any> {
    const api = getStorageApi();
    if (!api) return Promise.reject(new Error('Extension storage is unavailable in this world.'));
    if (keys !== null && typeof keys === 'object' && !Array.isArray(keys)) {
      const defaults = keys as Record<string, any>;
      return api.local.get(Object.keys(defaults)).then((data: Record<string, any>) => {
        const out: Record<string, any> = {};
        for (const k of Object.keys(defaults)) {
          out[k] = Object.hasOwn(data, k) ? data[k] : defaults[k];
        }
        return out;
      });
    }
    return api.local.get(keys ?? null).then((data: Record<string, any>) => {
      if (keys == null) return { ...fallback, ...data };
      if (typeof keys === 'string') return Object.hasOwn(data, keys) ? data[keys] : fallback;
      const out: Record<string, any> = {};
      for (const k of keys) out[k] = Object.hasOwn(data, k) ? data[k] : fallback?.[k];
      return out;
    });
  },
  set(obj: Record<string, any>): Promise<void> {
    const api = getStorageApi();
    if (!api) return Promise.reject(new Error('Extension storage is unavailable in this world.'));
    return api.local.set(obj);
  },
  remove(keys: string | string[]): Promise<void> {
    const api = getStorageApi();
    if (!api) return Promise.reject(new Error('Extension storage is unavailable in this world.'));
    return api.local.remove(keys);
  },
  onChange(cb: (changes: Record<string, any>, area: string) => void): Cleanup {
    const api = getStorageApi();
    if (!api?.onChanged) return () => {};
    const h = (changes: Record<string, any>, area: string) => cb(changes, area);
    api.onChanged.addListener(h);
    return () => api.onChanged.removeListener(h);
  },
};
