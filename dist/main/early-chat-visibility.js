"use strict";
(() => {
  // src/main/shared.ts
  var INITIAL_RENDER_PREFERENCE_KEY = "sl_initialChatRenderEnabled";

  // src/main/early-chat-visibility.ts
  var win = window;
  function initEarlyChatVisibility() {
    if (win.__slEarlyChatVisibility) return;
    Object.defineProperty(window, "__slEarlyChatVisibility", { value: true, configurable: true });
    const { observe } = win.StudioLabCore;
    const ATTRIBUTE = "data-sl-fast-chat-render";
    let enabled = true;
    let disposeObserver = null;
    let root = null;
    let style = null;
    try {
      enabled = window.localStorage.getItem(INITIAL_RENDER_PREFERENCE_KEY) !== "false";
    } catch (_) {
    }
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
      sync();
    });
    function sync() {
      if (!enabled) {
        stop();
        return;
      }
      try {
        if (mount()) {
          disposeObserver?.();
          disposeObserver = null;
        } else if (!disposeObserver) {
          disposeObserver = observe(document, { childList: true, subtree: true }, sync);
        }
      } catch (_) {
        stop();
      }
    }
    function mount() {
      if (style?.isConnected) return true;
      if (!document.documentElement) return false;
      root = document.documentElement;
      style = document.createElement("style");
      style.id = "sl-fast-chat-render-style";
      style.textContent = `@supports (content-visibility: auto) {
      html[${ATTRIBUTE}] .chat-turn-exchange:nth-last-of-type(n + 21):not(:focus-within),
      html[${ATTRIBUTE}] ms-chat-turn:nth-last-of-type(n + 21):not(:focus-within) {
        content-visibility: auto;
        contain-intrinsic-size: auto 600px;
      }
    }`;
      (document.head || root).appendChild(style);
      root.setAttribute(ATTRIBUTE, "");
      return true;
    }
    function stop() {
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
})();
