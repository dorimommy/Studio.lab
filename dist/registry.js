"use strict";
(() => {
  // src/features/types.ts
  var slWindow = window;

  // src/sdk/registry.ts
  var modules = [];
  var invalidationListeners = /* @__PURE__ */ new Set();
  var extensionInvalidated = false;
  function log(message, type = "info") {
    const colors = {
      info: "color:#87a9ff;font-weight:bold",
      success: "color:#66bb6a;font-weight:bold",
      warn: "color:#ffca28;font-weight:bold",
      error: "color:#ef5350;font-weight:bold"
    };
    console.log(`%c[Studio.lab] ${message}`, colors[type] || colors.info);
  }
  function invalidateExtension() {
    if (extensionInvalidated) return;
    extensionInvalidated = true;
    for (const listener of [...invalidationListeners]) {
      try {
        listener();
      } catch (_) {
        log("Extension cleanup failed.", "warn");
      }
    }
    invalidationListeners.clear();
  }
  function isExtensionActive() {
    if (extensionInvalidated) return false;
    try {
      if (typeof chrome !== "undefined" && chrome.runtime?.id) return true;
    } catch (_) {
    }
    invalidateExtension();
    return false;
  }
  function handleExtensionError(error) {
    const msg = error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : String(error);
    if (/extension context invalidated/i.test(msg)) {
      invalidateExtension();
      return true;
    }
    return !isExtensionActive();
  }
  function onExtensionInvalidated(listener) {
    if (extensionInvalidated) listener();
    else invalidationListeners.add(listener);
    return () => {
      invalidationListeners.delete(listener);
    };
  }
  function registerModule(module) {
    if (!module || !module.id) return;
    const idx = modules.findIndex((item) => item.id === module.id);
    if (idx !== -1) {
      modules[idx] = module;
      return;
    }
    modules.push(module);
  }
  function getModules() {
    return modules.toSorted((a, b) => (a.order || 0) - (b.order || 0));
  }
  var SELECTORS = {
    CHAT_TURN: "ms-chat-turn",
    THOUGHT_CHUNK: "ms-thought-chunk",
    TEXT_CHUNK: ".text-chunk, ms-text-chunk",
    PROMPT_BOX: "ms-prompt-box",
    AUTOSCROLL_CONTAINER: "ms-autoscroll-container",
    LOADING_INDICATOR: "ms-chat-loading-indicator",
    OMNIBAR: "ms-omnibar",
    OMNIBAR_RESULTS: "#omnibar-results",
    SIDEBAR_ANCHORS: [
      "ms-system-instructions-panel",
      "ms-model-selector",
      ".selector-container.field-group",
      "ms-run-settings"
    ]
  };
  function createScope() {
    return slWindow.StudioLabCore.scope();
  }
  slWindow.StudioLab = Object.assign(slWindow.StudioLab || {}, {
    registerModule,
    getModules,
    createScope,
    isExtensionActive,
    handleExtensionError,
    onExtensionInvalidated,
    SELECTORS,
    log
  });
})();
