import { INITIAL_RENDER_PREFERENCE_KEY, isSavedChatRoute } from './shared.ts';

interface DirectiveMetadata {
  sa?: unknown[];
  oa?: unknown[];
  ka?: unknown[];
  da?: unknown[];
  type?: Function;
  outputs?: Record<string, string>;
}

type HookCheck =
  | { mode: 'native' }
  | {
      mode: 'patch';
      name: string;
      descriptor: PropertyDescriptor;
      prototype: Record<string, unknown>;
      observer: string;
      element: string;
    };

const win = window as unknown as {
  __slInitialChatRender?: unknown;
  default_MakerSuite?: Record<string, unknown>;
};

function initInitialChatRender(): void {
  if (win.__slInitialChatRender) return;

  let enabled = true;
  try { enabled = window.localStorage.getItem(INITIAL_RENDER_PREFERENCE_KEY) !== 'false'; } catch (_) {}
  let status = 'waiting';
  let deferred = 0;
  let native = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let retainDirectiveWatch: (() => boolean) | null = null;
  const cleanups: Array<() => void> = [];

  const diagnostics = Object.freeze({
    version: 1,
    get enabled() { return enabled; },
    get status() { return status; },
    get deferred() { return deferred; },
    get native() { return native; }
  });
  Object.defineProperty(window, '__slInitialChatRender', { value: diagnostics, configurable: true });
  window.addEventListener('__sl_initialChatRenderToggle', (event: Event) => {
    const detail = (event as CustomEvent)?.detail as { enabled?: unknown; persist?: unknown } | undefined;
    if (typeof detail?.enabled !== 'boolean') return;
    enabled = detail.enabled;
    if (detail.persist === true) {
      try { window.localStorage.setItem(INITIAL_RENDER_PREFERENCE_KEY, String(enabled)); } catch (_) {}
    }
  });

  function finish(nextStatus: string): void {
    status = nextStatus;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    for (const cleanup of cleanups.splice(0).reverse()) {
      try { cleanup(); } catch (_) {}
    }
    retainDirectiveWatch = null;
  }

  function escapePattern(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function getSelectors(metadata: DirectiveMetadata | undefined): unknown[] | null {
    if (Array.isArray(metadata?.sa)) return metadata.sa;
    if (Array.isArray(metadata?.oa)) return metadata.oa;
    if (Array.isArray(metadata?.ka)) return metadata.ka;
    if (Array.isArray(metadata?.da)) return metadata.da;
    return null;
  }

  function isForwardRefLike(source: string): boolean {
    if (source.includes('__forward_ref__')) return true;
    const compact = source.replace(/\s+/g, '');
    const match = compact.match(/^(?:function[\w$]*\(([\w$]+)\)\{|\(?([\w$]+)\)?=>\{)([\s\S]+)\}$/);
    if (!match) return false;
    const param = match[1] || match[2];
    const body = match[3];
    const escaped = escapePattern(param);
    // Reject minified/unminified Angular forwardRef (stamps marker property onto argument and returns it).
    return new RegExp(`^(?:${escaped}\\.[\\w$]+=[^;{}]+;return${escaped}|return\\(?${escaped}\\.[\\w$]+=[^;{}]+,${escaped}\\)?);?$`).test(body);
  }

  function looksLikeDirectiveFactory(fn: unknown): fn is Function {
    if (typeof fn !== 'function') return false;
    const source = Function.prototype.toString.call(fn);
    // Never wrap Angular forwardRef, async/generator helpers, or hot-path template instructions.
    const normalized = source.replace(/\s+/g, ' ').trim();
    if (isForwardRefLike(source) ||
        /\bPromise\b|__awaiter|\bGenerator\b|\.next\(|\.throw\(|Symbol\.|^\s*async\b|function\s*\*|\[[\w$]+\.index\]|Array\.isArray\(/.test(source)) {
      return false;
    }
    if (/\b(?:type|inputs|outputs|selectors|features|metadata|ɵdir)\b|\.(?:da|ka|oa|sa)\b/.test(source)) {
      return true;
    }
    // Closure-minified ɵɵdefineDirective (e.g. _.Qe): returns lazy factory calling metadata builders.
    if (/^function\s*\([\w$]+\)\s*\{\s*return\s+[\w$]+\(\(\)\s*=>\s*\{\s*var\s+[\w$]+\s*=\s*[\w$]+\([\w$]+\)\s*;\s*[\w$]+\([\w$]+\)\s*;\s*return\s+[\w$]+\s*;?\s*\}\)\s*;?\s*\}$/.test(normalized)) {
      return true;
    }
    // Allow zero-arg literal test stubs while rejecting arbitrary minified Closure helpers.
    return /^function\s*\(\s*\)\s*\{\s*return\s+['"][^'"]*['"]\s*;?\s*\}$/.test(source.trim());
  }

  function hasObserverConstructor(
    constructor: string,
    methodName: string,
    observer: string,
    height: string,
    emitter: string
  ): boolean {
    const observerStart = constructor.indexOf('this.' + observer + '=newResizeObserver(');
    const callbackEnd = observerStart < 0 ? -1 : constructor.indexOf('}' + methodName + '(', observerStart);
    const callback = callbackEnd > observerStart ? constructor.slice(observerStart, callbackEnd) : '';
    const initialHeight = new RegExp('this\\.' + escapePattern(height) + '=0[;,]');
    const notification = new RegExp('([\\w$]+)!==this\\.' + escapePattern(height) +
      '&&\\(this\\.' + escapePattern(height) + '=\\1,this\\.' + escapePattern(emitter) +
      '\\.emit\\(this\\.' + escapePattern(height) + '\\)\\)');
    return observerStart >= 0 && callbackEnd > observerStart &&
      initialHeight.test(constructor.slice(0, observerStart)) &&
      callback.includes('.contentRect.height') && notification.test(callback);
  }

  function targetHook(metadata: DirectiveMetadata): HookCheck | null {
    const selectors = getSelectors(metadata);
    if (!selectors || selectors.length !== 1 ||
        JSON.stringify(selectors[0]) !== '["","msHeightChanged",""]' ||
        typeof metadata.type !== 'function') return null;
    const prototype = metadata.type.prototype as Record<string, unknown>;
    const constructor = Function.prototype.toString.call(metadata.type).replace(/\s+/g, '');
    const patchCandidates: Array<{ name: string; descriptor: PropertyDescriptor; match: RegExpMatchArray }> = [];
    let nativeDeferred = false;
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
      if (name === 'constructor' || typeof descriptor.value !== 'function') continue;
      const source = Function.prototype.toString.call(descriptor.value).replace(/\s+/g, '');
      const syncMatch = source.match(/^(?:[\w$]+|function(?:[\w$]+)?)\(\)\{this\.([\w$]+)\.observe\(this\.([\w$]+)\.nativeElement\);this\.([\w$]+)=this\.\2\.nativeElement\.offsetHeight;this\.([\w$]+)\.emit\(this\.\3\);?\}$/);
      if (syncMatch && metadata.outputs?.[syncMatch[4]] === 'heightChanged') {
        patchCandidates.push({ name, descriptor, match: syncMatch });
        continue;
      }
      const observeOnlyMatch = source.match(/^(?:[\w$]+|function(?:[\w$]+)?)\(\)\{this\.([\w$]+)\.observe\(this\.([\w$]+)\.nativeElement\);?\}$/);
      if (observeOnlyMatch) {
        const [, observer] = observeOnlyMatch;
        const outputEntries = Object.entries(metadata.outputs || {}).filter(([, alias]) => alias === 'heightChanged');
        if (outputEntries.length === 1 &&
            hasObserverConstructor(constructor, name, observer, 'height', outputEntries[0][0])) {
          nativeDeferred = true;
        }
      }
    }
    if (patchCandidates.length === 1) {
      const candidate = patchCandidates[0];
      const [, observer, element, height, emitter] = candidate.match;
      if (!hasObserverConstructor(constructor, candidate.name, observer, height, emitter)) return null;
      return { mode: 'patch', name: candidate.name, descriptor: candidate.descriptor, prototype, observer, element };
    }
    // Newer GAIS builds already drop the synchronous offsetHeight read and initial emit.
    return patchCandidates.length === 0 && nativeDeferred ? { mode: 'native' } : null;
  }

  function patch(metadata: DirectiveMetadata): void {
    const target = targetHook(metadata);
    if (!target) { finish('unsupported'); return; }
    if (target.mode === 'native') { finish('native'); return; }
    const original = target.descriptor.value as Function;
    const replacement = function (this: Record<string, unknown>) {
      if (enabled && isSavedChatRoute()) {
        try {
          const element = (this[target.element] as { nativeElement?: Element } | undefined)?.nativeElement;
          const observer = this[target.observer];
          if (element?.closest?.('ms-chat-session') && observer instanceof ResizeObserver) {
            // Existing ResizeObserver emits the initial height after one layout pass.
            observer.observe(element);
            deferred++;
            return;
          }
        } catch (_) {}
      }
      native++;
      return Reflect.apply(original, this, arguments);
    };
    Object.defineProperty(target.prototype, target.name, { ...target.descriptor, value: replacement });
    finish('active');
  }

  function observeDirectiveExport(namespace: unknown): void {
    if (!namespace || typeof namespace !== 'object') { finish('unsupported'); return; }
    const ns = namespace as Record<string, unknown>;
    const retain = ['Qe', 'jf', 'ne', 'me'].map(name => watchDirectiveExport(ns, name)).filter((fn): fn is () => boolean => Boolean(fn));
    if (!retain.length) { finish('unsupported'); return; }
    retainDirectiveWatch = () => retain.reduce((active, watch) => watch() || active, false);
  }

  function watchDirectiveExport(namespace: Record<string, unknown>, name: string): (() => boolean) | null {
    const descriptor = Object.getOwnPropertyDescriptor(namespace, name);
    if (descriptor && (!('value' in descriptor) || !descriptor.configurable || !descriptor.writable)) {
      return null;
    }
    if (descriptor && typeof descriptor.value === 'function' && !looksLikeDirectiveFactory(descriptor.value)) {
      return null;
    }
    let value: unknown = descriptor?.value;
    let wrapper: Function | null = null;
    const wrap = (original: unknown): unknown => {
      if (!looksLikeDirectiveFactory(original)) {
        wrapper = null;
        return original;
      }
      wrapper = function (this: unknown) {
        const result = Reflect.apply(original, this, arguments);
        const metadata = arguments[0] as DirectiveMetadata | undefined;
        const selectors = getSelectors(metadata);
        if (selectors && selectors.some(selector =>
          Array.isArray(selector) && selector.includes('msHeightChanged'))) {
          try { patch(metadata!); } catch (_) { finish('unsupported'); }
        }
        return result;
      };
      return wrapper;
    };
    let assigned = !!descriptor;
    let original: unknown = value;
    value = wrap(value);
    const getter = () => value;
    const setter = (next: unknown) => {
      assigned = true;
      original = next;
      if (typeof next === 'function' && !looksLikeDirectiveFactory(next)) {
        // Restore non-directive exports (e.g. forwardRef) immediately as plain data properties.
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
      if (typeof original !== 'function' || typeof wrapper !== 'function') return false;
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
    const descriptor = Object.getOwnPropertyDescriptor(window, 'default_MakerSuite');
    if (descriptor?.value && typeof descriptor.value === 'object') {
      observeDirectiveExport(descriptor.value);
    } else if (!descriptor || ('value' in descriptor && descriptor.configurable && descriptor.writable)) {
      let value: unknown = descriptor?.value;
      let assigned = !!descriptor;
      const getter = () => value;
      const setter = (next: unknown) => {
        value = next;
        assigned = true;
        Object.defineProperty(window, 'default_MakerSuite', {
          value,
          configurable: true,
          enumerable: descriptor?.enumerable ?? true,
          writable: true
        });
        observeDirectiveExport(next);
      };
      Object.defineProperty(window, 'default_MakerSuite', {
        configurable: true,
        enumerable: descriptor?.enumerable ?? true,
        get: getter,
        set: setter
      });
      cleanups.push(() => {
        const current = Object.getOwnPropertyDescriptor(window, 'default_MakerSuite');
        if (current?.get !== getter || current.set !== setter) return;
        if (!assigned) delete win.default_MakerSuite;
        else Object.defineProperty(window, 'default_MakerSuite', { ...descriptor, value });
      });
    } else {
      finish('unsupported');
    }
    if (status === 'waiting') {
      timer = setTimeout(() => {
        timer = null;
        try { if (retainDirectiveWatch?.()) return; } catch (_) {}
        finish('unsupported');
      }, 20000);
    }
  } catch (_) {
    finish('unsupported');
  }
}

initInitialChatRender();
