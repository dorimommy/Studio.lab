import { INITIAL_RENDER_PREFERENCE_KEY, type MainCoreApi } from './shared.ts';

const win = window as unknown as {
  __slEarlyChatVisibility?: boolean;
  StudioLabCore: MainCoreApi;
};

function initEarlyChatVisibility(): void {
  if (win.__slEarlyChatVisibility) return;
  Object.defineProperty(window, '__slEarlyChatVisibility', { value: true, configurable: true });
  const { observe } = win.StudioLabCore;

  const ATTRIBUTE = 'data-sl-fast-chat-render';
  let enabled = true;
  let disposeObserver: (() => void) | null = null;
  let root: HTMLElement | null = null;
  let style: HTMLStyleElement | null = null;
  try { enabled = window.localStorage.getItem(INITIAL_RENDER_PREFERENCE_KEY) !== 'false'; } catch (_) {}

  window.addEventListener('__sl_initialChatRenderToggle', (event: Event) => {
    const detail = (event as CustomEvent)?.detail as { enabled?: unknown; persist?: unknown } | undefined;
    if (typeof detail?.enabled !== 'boolean') return;
    enabled = detail.enabled;
    if (detail.persist === true) {
      try { window.localStorage.setItem(INITIAL_RENDER_PREFERENCE_KEY, String(enabled)); } catch (_) {}
    }
    sync();
  });

  function sync(): void {
    if (!enabled) { stop(); return; }
    try {
      if (mount()) {
        disposeObserver?.();
        disposeObserver = null;
      } else if (!disposeObserver) {
        disposeObserver = observe(document, { childList: true, subtree: true }, sync);
      }
    } catch (_) { stop(); }
  }

  function mount(): boolean {
    if (style?.isConnected) return true;
    if (!document.documentElement) return false;
    root = document.documentElement;
    style = document.createElement('style');
    style.id = 'sl-fast-chat-render-style';
    // content-visibility: auto preserves native find/focus while deferring off-screen older turns.
    style.textContent = `@supports (content-visibility: auto) {
      html[${ATTRIBUTE}] .chat-turn-exchange:nth-last-of-type(n + 21):not(:focus-within),
      html[${ATTRIBUTE}] ms-chat-turn:nth-last-of-type(n + 21):not(:focus-within) {
        content-visibility: auto;
        contain-intrinsic-size: auto 600px;
      }
    }`;
    (document.head || root).appendChild(style);
    root.setAttribute(ATTRIBUTE, '');
    return true;
  }

  function stop(): void {
    disposeObserver?.();
    disposeObserver = null;
    root?.removeAttribute(ATTRIBUTE);
    style?.remove();
    root = null;
    style = null;
  }

  sync();
}

initEarlyChatVisibility();
