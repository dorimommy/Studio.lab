// Isolated-world features register descriptors here; the Settings shell delegates lifecycle and actions to them.
import { slWindow, type CoreScope, type StudioLabModule } from '../features/types.ts';

type LogLevel = 'info' | 'success' | 'warn' | 'error';

const modules: StudioLabModule[] = [];
const invalidationListeners = new Set<() => void>();
let extensionInvalidated = false;

function log(message: string, type: LogLevel = 'info'): void {
  const colors: Record<LogLevel, string> = {
    info: 'color:#87a9ff;font-weight:bold',
    success: 'color:#66bb6a;font-weight:bold',
    warn: 'color:#ffca28;font-weight:bold',
    error: 'color:#ef5350;font-weight:bold'
  };
  console.log(`%c[Studio.lab] ${message}`, colors[type] || colors.info);
}

function invalidateExtension(): void {
  if (extensionInvalidated) return;
  extensionInvalidated = true;
  for (const listener of [...invalidationListeners]) {
    try { listener(); } catch (_) { log('Extension cleanup failed.', 'warn'); }
  }
  invalidationListeners.clear();
}

function isExtensionActive(): boolean {
  if (extensionInvalidated) return false;
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.id) return true;
  } catch (_) {}
  invalidateExtension();
  return false;
}

function handleExtensionError(error: unknown): boolean {
  const msg = error && typeof error === 'object' && 'message' in error && typeof (error as Error).message === 'string'
    ? (error as Error).message
    : String(error);
  if (/extension context invalidated/i.test(msg)) {
    invalidateExtension();
    return true;
  }
  return !isExtensionActive();
}

function onExtensionInvalidated(listener: () => void): () => void {
  if (extensionInvalidated) listener();
  else invalidationListeners.add(listener);
  return () => { invalidationListeners.delete(listener); };
}

function registerModule(module: StudioLabModule): void {
  if (!module || !module.id) return;
  const idx = modules.findIndex(item => item.id === module.id);
  if (idx !== -1) {
    modules[idx] = module;
    return;
  }
  modules.push(module);
}

function getModules(): StudioLabModule[] {
  return modules.toSorted((a, b) => (a.order || 0) - (b.order || 0));
}

const SELECTORS: Record<string, string | string[]> = {
  CHAT_TURN: 'ms-chat-turn',
  THOUGHT_CHUNK: 'ms-thought-chunk',
  TEXT_CHUNK: '.text-chunk, ms-text-chunk',
  PROMPT_BOX: 'ms-prompt-box',
  AUTOSCROLL_CONTAINER: 'ms-autoscroll-container',
  LOADING_INDICATOR: 'ms-chat-loading-indicator',
  OMNIBAR: 'ms-omnibar',
  OMNIBAR_RESULTS: '#omnibar-results',
  SIDEBAR_ANCHORS: [
    'ms-system-instructions-panel',
    'ms-model-selector',
    '.selector-container.field-group',
    'ms-run-settings'
  ]
};

function createScope(): CoreScope {
  return slWindow.StudioLabCore!.scope();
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
