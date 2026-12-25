// Owns shared state, settings, native-control hosting, and module lifecycle dispatch.
// Feature logic lives in modules/*.js.
import { parseGaisRoute } from '../../shared/gais-route.ts';

(function () {
  'use strict';

  const { $, $$, el, observe, scope, store } = window.StudioLabCore;

  interface TabDef {
    id: string;
    label: string;
    icon: string;
    tone: string;
    description: string;
  }

  interface GroupDef {
    id: string;
    tabId: string;
    title: string;
    description: string;
    enabledKey?: string;
    showTurnCounter?: boolean;
  }

  interface CustomTheme {
    id: string;
    name: string;
    description?: string;
    createdAt?: string;
    updatedAt?: string;
    config?: Record<string, any>;
    legacySource?: Record<string, any>;
  }

  interface ShellState {
    responseRecoveryEnabled: boolean;
    optimizerEnabled: boolean;
    optimizerMode: string;
    keepLast: number;
    autoKeep: boolean;
    scrollBottomEnabled: boolean;
    wordCounterEnabled: boolean;
    textFormatterEnabled: boolean;
    modernWebChatEnabled: boolean;
    cleanerEnabled: boolean;
    draftSaverEnabled: boolean;
    language: string;
    activeThemeId: string;
    customThemes: CustomTheme[];
    initialChatRenderEnabled?: boolean;
    fastChatRenderEnabled?: boolean;
    [key: string]: any;
  }

  interface PrivateFrameLoadState {
    cancel: (() => void) | null;
    failed: boolean;
  }

  interface SearchEntry {
    key: string;
    tab: string;
    title: string;
    help: string;
    target: HTMLElement | null;
    words: string;
    order: number;
    score?: number;
  }

  interface ThemePreviewState {
    frame: HTMLIFrameElement | null;
    editorControl: HTMLElement | null;
    requestId: string;
    bar: HTMLElement;
    stage: HTMLElement;
    previewFrame: HTMLIFrameElement;
    parked: Map<Element, boolean>;
    inert: Map<HTMLElement, boolean>;
    park: () => void;
    reply: (action: string, error?: string) => void;
    onPreviewMessage: (event: MessageEvent) => void;
    nativeHosted: boolean;
    nativeClosed?: boolean;
    readyTimeout?: ReturnType<typeof setTimeout>;
    observer?: () => void;
  }

  let manifest: Record<string, any>;
  try {
    if (!chrome.runtime?.id) return;
    manifest = chrome.runtime.getManifest();
  } catch (_) { return; }
  const VERSION = manifest.version_name || manifest.version;
  const STORAGE_KEY = 'slState';
  const readyAccountFrames = new WeakSet<Element>();
  const readyCatalogFrames = new WeakSet<Element>();
  const privateFrameLoads = new WeakMap<Element, PrivateFrameLoadState>();
  const pendingCatalogRefresh = new Set<string>();
  const ICONS: Record<string, string> = {
    bolt: '<path d="M13 2 4 14h7l-1 8 10-13h-7l0-7z"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 7v5l3 2"/>',
    storage: '<path d="M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
    delete: '<path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 14h10l1-14"/><path d="M9 7V4h6v3"/>',
    south: '<path d="M12 4v14"/><path d="m6 12 6 6 6-6"/>',
    calculate: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8"/><path d="M8 11h2"/><path d="M12 11h2"/><path d="M16 11h0"/><path d="M8 15h2"/><path d="M12 15h2"/><path d="M16 15h0"/>',
    rocket_launch: '<path d="M5 19c1.5-.3 3-.9 4-2"/><path d="M6 14 4 10l4-1 7-7 3 3-7 7-1 4-4-2z"/><path d="m14 4 6 6"/><path d="M4 22l4-4"/>',
    arrow_outward: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
    chevron_down: '<path d="m6 9 6 6 6-6"/>',
    flash_on: '<path d="M13 2 4 14h7l-1 8 10-13h-7l0-7z"/>',
    visibility: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="3"/>',
    edit: '<path d="M4 20h4l11-11-4-4L4 16v4z"/><path d="m13 7 4 4"/>',
    visibility_off: '<path d="m3 3 18 18"/><path d="M10.6 10.6A3 3 0 0 0 13.4 13.4"/><path d="M9.9 5.4A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a16 16 0 0 1-3.1 4.1"/><path d="M6.6 6.6C3.7 8.4 2 12 2 12s3.5 7 10 7c1.8 0 3.4-.5 4.7-1.2"/>',
    speed: '<path d="M4 13a8 8 0 1 1 16 0"/><path d="M12 13l4-4"/><path d="M3 20h18"/>',
    check: '<path d="m5 13 4 4L19 7"/>',
    check_circle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    favorite: '<path d="M12 21s-7-4.4-9.3-8.6C.7 8.6 2.9 5 6.6 5c2 0 3.4 1 4.4 2.2C12 6 13.4 5 15.4 5c3.7 0 5.9 3.6 3.9 7.4C19 16.6 12 21 12 21z"/>',
    close: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m16 16 4 4"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    home: '<path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-7h6v7"/>',
    tune: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="9" cy="18" r="2"/>',
    science: '<path d="M9 3h6M10 3v7L4 20c-.3.6.1 1 1 1h14c.9 0 1.3-.4 1-1l-6-10V3"/><path d="M7 15h10"/>',
    person: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
    palette: '<path d="M12 3a9 9 0 0 0 0 18c1.3 0 2.2-.9 2.2-2.1 0-.5-.2-1-.5-1.4-.3-.3-.4-.8-.4-1.2 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4c0-4.1-4-7.5-9-7.5z"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="10.5" cy="7.5" r="1"/><circle cx="14.5" cy="7.5" r="1"/>',
    arrow_back: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
    add: '<path d="M12 5v14M5 12h14"/>',
    download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
    upload: '<path d="M12 15V3M7 8l5-5 5 5M5 21h14"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v1"/>'
  };

  const TABS: TabDef[] = [
    { id: 'home', label: 'Home', icon: 'home', tone: 'blue', description: 'Google AI Studio and Studio.lab, in one place.' },
    { id: 'tweaks', label: 'Chat', icon: 'tune', tone: 'purple', description: 'Writing, layout, navigation and response controls.' },
    { id: 'theme', label: 'Appearance', icon: 'palette', tone: 'pink', description: 'Themes and interface visibility.' },
    { id: 'injection', label: 'Performance', icon: 'bolt', tone: 'orange', description: 'Open and navigate long conversations.' },
    { id: 'modules', label: 'Data & tools', icon: 'calculate', tone: 'green', description: 'Manage defaults, drafts, exports, cleanup and privacy.' },
    { id: 'native', label: 'Google AI Studio', icon: 'tune', tone: 'purple', description: 'Google AI Studio preferences.' },
    { id: 'market', label: 'Market', icon: 'storage', tone: 'green', description: 'Discover themes and system prompts.' },
    { id: 'account', label: 'Account', icon: 'person', tone: 'pink', description: 'Sign in and sync Studio.lab preferences.' },
    { id: 'info', label: 'About', icon: 'info', tone: 'blue', description: 'Updates, compatibility and information about Studio.lab.' }
  ];

  const GROUPS: GroupDef[] = [
    {
      id: 'response-recovery',
      tabId: 'tweaks',
      title: 'Response recovery',
      description: 'Keep available content visible when a response is interrupted.'
    },
    {
      id: 'chat-loading',
      tabId: 'injection',
      title: 'Chat opening',
      description: 'Open large conversations while keeping the full native history.'
    },
    {
      id: 'optimizer',
      tabId: 'injection',
      title: 'Long conversations',
      description: 'Reduce the number of rendered turns in long conversations.',
      enabledKey: 'optimizerEnabled',
      showTurnCounter: true
    },
    {
      id: 'tweaks',
      tabId: 'tweaks',
      title: 'Workspace helpers',
      description: 'Choose the controls that help you write and navigate.'
    },
    {
      id: 'cleaner',
      tabId: 'theme',
      title: 'Interface visibility',
      description: 'Hide selected interface elements without changing your chats.',
      enabledKey: 'cleanerEnabled'
    },
    {
      id: 'modules',
      tabId: 'modules',
      title: 'Chat tools',
      description: 'Configure your chat tools and the information kept in this browser.'
    },
    {
      id: 'export',
      tabId: 'modules',
      title: 'Export',
      description: 'Download full conversations in Markdown, Text or JSON.'
    },
    {
      id: 'privacy', tabId: 'modules', title: 'Privacy',
      description: 'Choose which usage requests AI Studio can send.'
    }
  ];

  const SETTING_HELP: Record<string, string> = {
    'response-recovery': 'Keep available text if a response stops.',
    'word-counter': 'Show word and character counts for messages.',
    'scroll-bottom': 'Add a button that returns you to the newest message.',
    'draft-saver': 'Recover unsent prompts after reloading.',
    'text-formatter': 'Show Markdown controls and smart lists for prompts.',
    'modern-web-chat': 'Use our responsive chat layout, input bar, media gallery, and interactive answers.',
    'interactive-answers': 'Tables, charts and calculators in your chat.',
    'telemetry-blocker': 'Block supported analytics requests while you use AI Studio.',
    'default-profile': 'Reuse model, advanced run settings and instruction in new chats.',
    'limit-tracker': 'Show a local daily request counter per model and mark real HTTP 429 quota limits.',
    'turn-colors': 'Set separate background colors for user and model messages on Google’s default chat layout.',
    'chat-export': 'Download the full conversation, including older messages.',
    'optimizer-smart': 'Hide older messages while keeping native chat nodes intact. Restore them when needed.',
    'optimizer-hard': 'Remove older rendered turns from this browser session when you run cleanup.',
    'initial-chat-render': 'Show the latest 20 messages first and load earlier messages in batches as you scroll up or use history controls. Keep the complete conversation available for writing and model context.',
    'cleaner-tips': 'Keep your greeting while hiding welcome promotions, examples, and toggles.',
    'cleaner-banners': 'Hide promotional upgrade and payment banners without hiding chat errors.',
    'cleaner-sidebar-banners': 'Hide promotional cards above the bottom navigation buttons.',
    'cleaner-hallucinations': 'Hide the disclaimer displayed below the conversation.',
    'cleaner-feedback': 'Hide the thumbs up and thumbs down buttons below responses.',
    'cleaner-suggestions': 'Hide suggested prompts and app shortcuts in the code assistant.'
  };

  const SETTING_TITLES: Record<string, string> = {
    'response-recovery': 'Response recovery',
    'scroll-bottom': 'Jump to latest message',
    'word-counter': 'Word counter',
    'draft-saver': 'Save drafts',
    'text-formatter': 'Formatting toolbar',
    'modern-web-chat': 'New layout',
    'interactive-answers': 'Interactive answers',
    'telemetry-blocker': 'Block usage analytics',
    'default-profile': 'New chat defaults',
    'limit-tracker': 'Daily limit tracker',
    'turn-colors': 'Response background colors',
    'chat-export': 'Export conversation',
    'optimizer-smart': 'Buffered',
    'optimizer-hard': 'Physical cleanup',
    'initial-chat-render': 'Fast chat opening',
    'cleaner-tips': 'Simplify the welcome screen',
    'cleaner-banners': 'Hide upgrade banners',
    'cleaner-sidebar-banners': 'Hide sidebar promotions',
    'cleaner-hallucinations': 'Hide the response disclaimer',
    'cleaner-feedback': 'Hide feedback buttons',
    'cleaner-suggestions': 'Hide app suggestions'
  };

  const DEFAULT_STATE: ShellState = {
    responseRecoveryEnabled: true,
    optimizerEnabled: false,
    optimizerMode: 'smart',
    keepLast: 15,
    autoKeep: true,
    scrollBottomEnabled: true,
    wordCounterEnabled: true,
    textFormatterEnabled: true,
    modernWebChatEnabled: false,
    cleanerEnabled: false,
    draftSaverEnabled: true,
    language: 'en', activeThemeId: 'original', customThemes: []
  };

  const moduleApi = window.StudioLab || {};
  const modules: any[] = typeof moduleApi.getModules === 'function' ? moduleApi.getModules() : [];
  const moduleById = new Map<string, any>(modules.map(module => [module.id, module]));
  const groupById = new Map<string, GroupDef>(GROUPS.map(group => [group.id, group]));

  const state: ShellState = buildInitialState();
  const ctx = {
    state,
    modules,
    setState,
    saveState,
    getTurnCount,
    refreshLiveStats,
    html,
    announceSettings, saveCustomTheme, applyThemeById, deleteCustomTheme
  };

  let initialized = false;
  let contextStopped = false;
  let routeWatcherId: ReturnType<typeof setInterval> | null = null;
  let closeUpdatePopup: ((rememberDismissal?: boolean) => void) | null = null;
  let cancelCatalogPrompt: (() => void) | null = null;
  let modalEl: HTMLElement | null = null;
  let modalScope: any = null;
  let returnFocus: Element | null = null;
  let liveStatsInterval: ReturnType<typeof setInterval> | null = null;
  let lastUrl = location.href;
  let currentRoute = readRoute();
  let activeTab = 'home';
  let browseTab = 'home';
  let themeEditorState: { mode: string; themeId: string | null } | null = null;
  let themeActionSequence = 0;
  let settingsWriteQueue: Promise<any> = Promise.resolve();
  let marketThemeActive = false;
  let nativeSettings: any = null;
  let themePreview: ThemePreviewState | null = null;
  let pendingOwnCreations = false;
  let openingModal = false;
  let settingsEntryBound = false;
  let searchQuery = '';
  const inFlightLocalSaves = new Set<string>();
  let lastLocalSave = '';
  let telemetryStatus: any = null;
  let mainDiagnostics: {
    buildId?: string | null;
    lviewMapAvailable?: boolean;
    lviewEntriesCount?: number | null;
    dynamicStudioApiReady?: boolean;
    runSettingsReady?: boolean;
    initialChatRenderStatus?: string;
    progressiveChatRenderStatus?: string;
  } | null = null;
  let updateStatus: any = null;
  let updateCheckPending: Promise<any> | null = null;
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  let searchAnnouncementTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  let saveSequence = 0;
  const backgroundInert = new Map<HTMLElement, boolean>();
  let backgroundInertObserver: (() => void) | null = null;
  let searchResultsSignature = '';
  const settingsMenuInert = new Map<HTMLElement, boolean>();
  let feedbackHideTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  const moduleErrors = new Map<string, string>();
  const recentErrors: { module: string; phase: string; message: string; stack: string | null; time: string }[] = [];
  const shellScope = scope();

  function extensionActive() {
    return !contextStopped && moduleApi.isExtensionActive();
  }

  function stopInvalidatedContext() {
    if (contextStopped) return;
    contextStopped = true;
    initialized = false;
    clearInterval(routeWatcherId ?? undefined);
    routeWatcherId = null;
    cancelCatalogPrompt?.();
    closeUpdatePopup?.();
    closeModal();
    for (const module of modules.toReversed()) callModule(module, 'dispose');
    shellScope.dispose();
  }

  moduleApi.onExtensionInvalidated(stopInvalidatedContext);

  function recordError(moduleId: string, err: any, phase = 'runtime') {
    const message = err?.message || String(err);
    const stack = err?.stack ? err.stack.split('\n').slice(0, 3).join('\n') : null;
    moduleErrors.set(moduleId, message);
    recentErrors.push({
      module: moduleId,
      phase,
      message,
      stack,
      time: new Date().toISOString()
    });
    if (recentErrors.length > 20) recentErrors.shift();
  }

  function callModule(module: any, method: string, ...args: any[]) {
    if (!module || typeof module[method] !== 'function') return undefined;
    if (method !== 'dispose' && !extensionActive()) return undefined;
    try {
      return module[method](...args);
    } catch (err) {
      if (moduleApi.handleExtensionError(err)) return undefined;
      recordError(module.id || 'unknown', err, method);
      if (window.StudioLab && window.StudioLab.log) {
        window.StudioLab.log(`Error in module ${module.id || 'unknown'} ${method}: ` + err, 'error');
      }
      return undefined;
    }
  }

  waitForSidebar();
  startRouteWatcher();

  function finishInitialLoad() {
    if (!extensionActive()) return;
    initialized = true;
    window.StudioLab?.themeEngine?.syncFromState?.(state);
    initModules();
    refreshLiveStats();
    checkUpdates();
  }
  try {
    store.get([STORAGE_KEY, 'slActiveTheme']).then((data: any) => {
      if (!extensionActive()) return;
      marketThemeActive = !!data?.slActiveTheme;
      if (data && data[STORAGE_KEY]) {
        Object.assign(state, migrateStoredState(data[STORAGE_KEY]));
        normalizeState();
        if (Object.prototype.hasOwnProperty.call(data[STORAGE_KEY], 'bypassEnabled')) saveState();
      }
      finishInitialLoad();
    }, (error: any) => {
      if (!extensionActive()) return;
      if (moduleApi.handleExtensionError(error)) return;
      finishInitialLoad();
    });
  } catch (error) {
    if (!moduleApi.handleExtensionError(error)) recordError('settings', error, 'load');
  }

  function handleStorageChange(changes: Record<string, chrome.storage.StorageChange>, area: string) {
    if (!extensionActive()) return;
    if (area !== 'local' || !initialized) return;
    if (changes.slActiveTheme) {
      marketThemeActive = !!changes.slActiveTheme.newValue;
      if (!themeEditorState) rerenderThemeTabInPlace();
    }
    if (!changes[STORAGE_KEY]) return;

    const incoming = changes[STORAGE_KEY].newValue || {};
    const incomingJson = JSON.stringify(incoming);
    if (inFlightLocalSaves.delete(incomingJson)) {
      return;
    }
    if (incomingJson === lastLocalSave) {
      lastLocalSave = '';
      return;
    }

    const prev = snapshotState();
    Object.assign(state, migrateStoredState(incoming));
    normalizeState();
    window.StudioLab?.themeEngine?.syncFromState?.(state);
    if (Object.prototype.hasOwnProperty.call(incoming, 'bypassEnabled')) saveState();
    notifyModules(prev);
    updateModalState();
  }
  if (!extensionActive()) return;
  shellScope.add(store.onChange(handleStorageChange));

  let applyingCatalogPrompt = false;
  function handleContentMessage(msg: any, sender: any, reply: (response?: any) => void) {
    if (!extensionActive()) return;
    if (msg && msg.action === 'openStudioLab') openModal();
    if (msg?.action !== 'slApplyPrompt') return;
    if (sender?.id !== chrome.runtime.id || location.origin !== 'https://aistudio.google.com' ||
        typeof msg.text !== 'string' || !msg.text.trim() || msg.text.length > 16000 ||
        typeof msg.requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(msg.requestId)) {
      reply({ ok: false, error: 'The system prompt request was invalid.' }); return;
    }
    if (applyingCatalogPrompt) { reply({ ok: false, error: 'Another system prompt is being applied. Try again.' }); return; }
    if (!$('ms-prompt-box, ms-system-instructions-panel, textarea[aria-label="System instructions"]')) {
      reply({ ok: false, error: 'Open a chat in Google AI Studio before applying this prompt.' }); return;
    }
    applyingCatalogPrompt = true;
    const route = location.href, focused = document.activeElement as HTMLElement | null;
    const eventName = '__sl_catalogPromptResult_' + msg.requestId;
    let completed = false;
    const finish = (result: any) => {
      if (completed) return;
      completed = true; applyingCatalogPrompt = false;
      cancelCatalogPrompt = null;
      clearTimeout(timeout); window.removeEventListener(eventName, receive);
      const ok = result?.ok === true && route === location.href;
      if (route === location.href && focused?.isConnected) focused.focus({ preventScroll: true });
      reply(ok ? { ok: true } : { ok: false, error: 'The system prompt could not be applied. Keep this chat open and retry.' });
    };
    const receive = (event: Event) => finish((event as CustomEvent).detail);
    const timeout = setTimeout(() => finish({ ok: false }), 3000);
    cancelCatalogPrompt = () => {
      completed = true;
      applyingCatalogPrompt = false;
      clearTimeout(timeout);
      window.removeEventListener(eventName, receive);
      cancelCatalogPrompt = null;
    };
    window.addEventListener(eventName, receive);
    window.dispatchEvent(new CustomEvent('__sl_applyCatalogPrompt', { detail: { requestId: msg.requestId, text: msg.text, route } }));
    return true;
  }
  chrome.runtime.onMessage.addListener(handleContentMessage);
  shellScope.add(() => chrome.runtime.onMessage.removeListener(handleContentMessage));
  function handleOpenSettings() { if (extensionActive()) openModal(); }
  shellScope.on(window, '__sl_openSettings', handleOpenSettings);

  function buildInitialState(): ShellState {
    const initial: ShellState = Object.assign({}, DEFAULT_STATE);
    modules.forEach((module) => {
      if (module.defaults) Object.assign(initial, module.defaults);
    });
    return initial;
  }

  function migrateStoredState(stored: Record<string, any>) {
    const migrated = Object.assign({}, stored);
    // Read the previous storage key before defaults are merged, preserving disabled preferences.
    if (!Object.prototype.hasOwnProperty.call(migrated, 'responseRecoveryEnabled') &&
        Object.prototype.hasOwnProperty.call(migrated, 'bypassEnabled')) {
      migrated.responseRecoveryEnabled = migrated.bypassEnabled;
    }
    delete migrated.bypassEnabled;
    return migrated;
  }

  function normalizeState() {
    if (!['smart', 'hard'].includes(state.optimizerMode)) state.optimizerMode = 'smart';

    state.keepLast = Math.min(500, Math.max(2, parseInt(String(state.keepLast), 10) || 15));
    state.responseRecoveryEnabled = !!state.responseRecoveryEnabled;
    state.optimizerEnabled = !!state.optimizerEnabled;
    state.initialChatRenderEnabled = state.initialChatRenderEnabled !== false;
    delete state.fastChatRenderEnabled;
    state.autoKeep = !!state.autoKeep;
    state.scrollBottomEnabled = !!state.scrollBottomEnabled;
    state.wordCounterEnabled = !!state.wordCounterEnabled;
    state.textFormatterEnabled = state.textFormatterEnabled !== false;
    state.modernWebChatEnabled = !!state.modernWebChatEnabled;
    state.cleanerEnabled = !!state.cleanerEnabled;
    state.draftSaverEnabled = state.draftSaverEnabled !== false;
    state.language = 'en';
    state.customThemes = Array.isArray(state.customThemes) ? state.customThemes.filter(item => item && typeof item === 'object' && item.id) : [];
    const themeId = String(state.activeThemeId || 'original');
    state.activeThemeId = themeId === 'original' || state.customThemes.some(item => item.id === themeId) ? themeId : 'original';
  }

  function enqueueSettingsWrite<T>(task: () => Promise<T>): Promise<T> {
    const result = settingsWriteQueue.then(task);
    settingsWriteQueue = result.catch(() => {});
    return result;
  }

  async function commitThemeChange(operation: number, buildPatch: () => Record<string, any> | null, clearMarketTheme = false) {
    return enqueueSettingsWrite(async () => {
      if (!extensionActive() || operation !== themeActionSequence) return false;
      const patch = buildPatch();
      if (!patch) return false;
      const next = { ...state, ...patch };
      const serialized = JSON.stringify(next);
      inFlightLocalSaves.add(serialized);
      lastLocalSave = '';
      try {
        await store.set({ [STORAGE_KEY]: next, ...(clearMarketTheme ? { slActiveTheme: null } : {}) });
        if (inFlightLocalSaves.delete(serialized)) lastLocalSave = serialized;
      } catch (error) {
        inFlightLocalSaves.delete(serialized);
        if (!moduleApi.handleExtensionError(error)) announceSettings('Theme could not be saved in this browser. Check available storage and try again.', true);
        return false;
      }
      if (!extensionActive()) return false;
      const prev = snapshotState();
      Object.assign(state, patch);
      normalizeState();
      if (clearMarketTheme) marketThemeActive = false;
      window.StudioLab?.themeEngine?.syncFromState?.(state);
      notifyModules(prev);
      updateModalState();
      return true;
    }).catch(error => {
      if (!moduleApi.handleExtensionError(error)) announceSettings('Theme could not be saved in this browser. Check available storage and try again.', true);
      return false;
    });
  }

  async function applyThemeById(themeId: string) {
    const operation = ++themeActionSequence;
    const targetId = String(themeId || 'original');
    const theme = (state.customThemes || []).find(item => item.id === targetId);
    if (targetId !== 'original') {
      if (!theme) { announceSettings('This theme is no longer available.', true); return false; }
      try {
        const presets = window.StudioLab?.themePresets;
        if (!presets?.sanitizeThemeImages || !presets?.validateThemeContrast) throw new Error('Theme validation is unavailable. Reload the extension and try again.');
        const clean = await presets.sanitizeThemeImages(theme.config);
        if (operation !== themeActionSequence || !extensionActive() || !(state.customThemes || []).includes(theme)) return false;
        presets.validateThemeContrast(clean);
      } catch (error: any) { if (operation === themeActionSequence) announceSettings(error.message || 'Check the theme colors and try again.', true); return false; }
    }
    const saved = await commitThemeChange(operation, () => {
      if (theme && !(state.customThemes || []).includes(theme)) return null;
      return { activeThemeId: targetId, ...(targetId !== 'original' ? { modernWebChatEnabled: true } : {}) };
    }, true);
    if (!saved) return false;
    announceSettings('Theme applied.');
    rerenderThemeTabInPlace();
    return true;
  }

  async function saveCustomTheme(themeInput: Record<string, any> = {}, existingOperation: number | null = null) {
    const operation = existingOperation ?? ++themeActionSequence;
    const editingId = themeInput.id || (themeEditorState?.mode === 'edit' ? themeEditorState.themeId : null);
    let finalConfig: any;
    try {
      const presets = window.StudioLab?.themePresets;
      if (!presets?.sanitizeThemeImages || !presets?.validateThemeContrast) throw new Error('Theme validation is unavailable. Reload the extension and try again.');
      finalConfig = presets.validateThemeContrast(await presets.sanitizeThemeImages(themeInput.config || {}));
    } catch (error: any) { if (operation === themeActionSequence) announceSettings(error.message || 'Check the theme colors and try again.', true); return null; }
    let savedTheme: CustomTheme | undefined;
    const saved = await commitThemeChange(operation, () => {
      const list = Array.isArray(state.customThemes) ? [...state.customThemes] : [];
      const now = new Date().toISOString();
      const idx = editingId ? list.findIndex(item => item.id === editingId) : -1;
      if (editingId && idx < 0) { announceSettings('This theme is no longer available.', true); return null; }
      if (idx >= 0) {
        savedTheme = { ...list[idx], name: String(themeInput.name || list[idx].name || 'Custom Theme').trim(),
          description: String(themeInput.description ?? list[idx].description ?? '').trim(), updatedAt: now, config: finalConfig };
        if (!savedTheme.legacySource && themeInput.legacySource && typeof themeInput.legacySource === 'object') {
          const original = JSON.stringify(themeInput.legacySource);
          if (original.length > 6 * 1024 * 1024) { announceSettings('The original theme is too large to preserve. Export it before saving changes.', true); return null; }
          savedTheme.legacySource = JSON.parse(original);
        }
        list[idx] = savedTheme;
      } else {
        savedTheme = { id: 'custom-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
          name: String(themeInput.name || `Custom Theme ${list.length + 1}`).trim(),
          description: String(themeInput.description || '').trim(), createdAt: now, updatedAt: now, config: finalConfig };
        list.push(savedTheme);
      }
      return { customThemes: list };
    });
    if (!saved) return null;
    if (operation === themeActionSequence) { themeEditorState = null; rerenderThemeTabInPlace(); }
    return savedTheme;
  }

  async function deleteCustomTheme(themeId: string) {
    const operation = ++themeActionSequence;
    const t = (key: string, fb?: string) => window.StudioLab?.i18n?.t ? window.StudioLab.i18n.t(key, fb || key) : (fb || key);
    const targetId = String(themeId || '');
    if (!targetId || targetId === 'original') return;
    const saved = await commitThemeChange(operation, () => {
      if (!(state.customThemes || []).some(item => item.id === targetId)) return null;
      return { customThemes: state.customThemes.filter(item => item.id !== targetId),
        activeThemeId: state.activeThemeId === targetId ? 'original' : state.activeThemeId };
    });
    if (!saved) return false;
    if (themeEditorState?.themeId === targetId) themeEditorState = null;
    announceSettings(t('theme_deleted_toast', 'Custom theme deleted.'));
    rerenderThemeTabInPlace();
    return true;
  }

  function exportCustomTheme(themeId: string) {
    const t = (key: string, fb?: string) => window.StudioLab?.i18n?.t ? window.StudioLab.i18n.t(key, fb || key) : (fb || key);
    const targetId = String(themeId || '');
    const item = (state.customThemes || []).find(th => th.id === targetId);
    if (!item) return;

    const serializeFn = window.StudioLab?.themePresets?.serializeThemelab;
    const contentStr = serializeFn
      ? serializeFn(item)
      : JSON.stringify({
          format: 'studiolab-themelab',
          version: '2.2.2',
          exportedAt: new Date().toISOString(),
          theme: {
            name: item.name || 'Custom Theme',
            description: item.description || '',
            config: item.config || {}
          }
        }, null, 2);

    const rawSlug = String(item.name || 'custom-theme')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\u00C0-\u1EF9_-]+/gi, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'custom-theme';

    const blob = new Blob([contentStr], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${rawSlug}.themelab`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);

    announceSettings(t('theme_exported_toast', 'Exported .themelab file!'));
  }

  function exportOriginalTheme(themeId: string | null) {
    const item = (state.customThemes || []).find(theme => theme.id === String(themeId || ''));
    const original = item?.legacySource || (window.StudioLab?.themePresets?.hasUnsupportedThemeData?.(item?.config) ? item?.config : null);
    if (!item || !original) return;
    const content = JSON.stringify({ format: 'studiolab-themelab', version: '2.2.2', theme: {
      name: item.name, description: item.description || '', config: original
    } }, null, 2);
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'original-theme.themelab'; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    announceSettings('Original theme exported. It may contain unsupported references.');
  }

  async function importCustomThemeFromText(rawText: string, fallbackName = 'Imported Theme') {
    const operation = ++themeActionSequence;
    const t = (key: string, fb?: string) => window.StudioLab?.i18n?.t ? window.StudioLab.i18n.t(key, fb || key) : (fb || key);
    try {
      const parseFn = window.StudioLab?.themePresets?.parseThemelab;
      const parsed = parseFn
        ? parseFn(rawText, fallbackName)
        : (() => {
            const obj = JSON.parse(rawText);
            const node = obj.theme || obj;
            if (!node || typeof node !== 'object' || (!node.config && !node.mainInterface)) {
              throw new Error('Invalid .themelab');
            }
            return {
              name: String(node.name || fallbackName || 'Imported Theme').trim(),
              description: String(node.description || '').trim(),
              config: node.config || node
            };
          })();

      if (!window.StudioLab?.themePresets?.sanitizeThemeImages) throw new Error('Theme image validation is unavailable. Reload the extension and try again.');
      const clean = await window.StudioLab.themePresets.sanitizeThemeImages(parsed.config);
      if (!extensionActive() || operation !== themeActionSequence) return null;
      const saved = await saveCustomTheme({
        name: parsed.name,
        description: parsed.description,
        config: clean
      }, operation);
      if (!saved) return null;
      announceSettings('Theme imported. Select Use to apply it.');
      return saved;
    } catch (error: any) {
      if (operation === themeActionSequence) announceSettings(error?.message || t('theme_import_error_toast', 'Invalid or corrupted .themelab file.'), true);
      return null;
    }
  }

  if (window.StudioLab) {
    window.StudioLab.themeManager = {
      saveCustomTheme,
      applyThemeById,
      deleteCustomTheme,
      exportCustomTheme,
      importCustomThemeFromText,
      getActiveThemeId: () => state.activeThemeId || 'original',
      getCustomThemes: () => [...(state.customThemes || [])]
    };
  }

  function snapshotState() {
    return Object.assign({}, state);
  }

  function setState(patch: Record<string, any>, options: { save?: boolean; clearMarketTheme?: boolean } = {}) {
    if (!extensionActive()) return;
    if (Object.prototype.hasOwnProperty.call(patch, 'modernWebChatEnabled')) themeActionSequence++;
    const prev = snapshotState();
    Object.assign(state, patch);
    normalizeState();

    if (options.save !== false) saveState(options.clearMarketTheme);
    window.StudioLab?.themeEngine?.syncFromState?.(state);
    notifyModules(prev);

    // Settings controls are persistent DOM nodes. State changes must not replace
    // the focused input, native Angular view, or private Account frame.
    updateModalState();
  }

  function saveState(clearMarketTheme = false) {
    if (!extensionActive()) return;
    const sequence = ++saveSequence;
    void enqueueSettingsWrite(async () => {
      if (!extensionActive()) return;
      const snapshot = { ...state };
      const serialized = JSON.stringify(snapshot);
      inFlightLocalSaves.add(serialized);
      lastLocalSave = '';
      try {
        await store.set({ [STORAGE_KEY]: snapshot, ...(clearMarketTheme ? { slActiveTheme: null } : {}) });
        if (inFlightLocalSaves.delete(serialized)) lastLocalSave = serialized;
        if (clearMarketTheme) marketThemeActive = false;
        if (extensionActive() && sequence === saveSequence) announceSettings('Settings saved in this browser.');
      } catch (error) {
        inFlightLocalSaves.delete(serialized);
        if (moduleApi.handleExtensionError(error)) return;
        if (sequence === saveSequence) announceSettings('Settings could not be saved. Try again.', true);
      }
    });
  }

  function announceSettings(message: string, isError = false) {
    if (!modalEl) return;
    const feedback = modalEl.querySelector<HTMLElement>('[data-sl-settings-feedback]');
    const status = modalEl.querySelector(isError ? '[data-sl-settings-alert]' : '[data-sl-settings-status]');
    clearTimeout(feedbackHideTimer);
    if (feedback) {
      feedback.hidden = !isError || !message;
      feedback.textContent = isError ? message : '';
      feedback.dataset.tone = 'error';
    }
    if (status) {
      clearTimeout(feedbackTimer);
      // Debounce a sequence of keyboard adjustments into one useful message.
      feedbackTimer = setTimeout(() => {
        if (status.isConnected && status.textContent !== message) status.textContent = message;
      }, isError ? 0 : 250);
    }
  }

  function initModules() {
    modules.forEach((module) => {
      callModule(module, 'init', ctx);
    });
    notifyModules(null);
  }

  function notifyModules(prevState: ShellState | null) {
    modules.forEach((module) => {
      callModule(module, 'onStateChange', ctx, prevState);
    });
  }

  function readRoute() {
    return { url: location.href, key: location.pathname.replace(/\/+$/, '') || '/' };
  }

  function notifyRouteChange(current: { url: string; key: string }, previous: { url: string; key: string }) {
    modules.forEach((module) => {
      callModule(module, 'onRouteChange', ctx, current, previous);
    });
    window.dispatchEvent(new CustomEvent('__sl_routeChanged', {
      detail: { url: current.url, current, previous }
    }));
  }

  function startRouteWatcher() {
    routeWatcherId = setInterval(() => {
      if (!extensionActive()) return;
      if (location.href === lastUrl) return;

      lastUrl = location.href;
      const previousRoute = currentRoute;
      currentRoute = readRoute();
      notifyRouteChange(currentRoute, previousRoute);
      waitForSidebar();
      refreshLiveStats();
      if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('SPA navigation detected. Module state refreshed.', 'info');
    }, 500);
  }

  function waitForSidebar() {
    $$('.sl-sidebar-btn, .sl-user-settings-item').forEach((button: Element) => button.remove());
    if (settingsEntryBound) return;
    settingsEntryBound = true;
    shellScope.on(document, 'click', handleSettingsEntry, true);
  }

  function handleSettingsEntry(event: MouseEvent) {
    if (!extensionActive()) return;
    if (!initialized || openingModal || nativeSettings?.isOpening() || event.defaultPrevented) return;
    const target = (event.target as Element | null)?.closest?.('button, a') as (HTMLButtonElement | HTMLAnchorElement | null);
    if (!target || target.closest('.sl-overlay') || (target as HTMLButtonElement).disabled || target.getAttribute('aria-disabled') === 'true') return;
    const isSettings = window.StudioLab?.NativeSettings?.isSettingsTrigger(target);
    if (!isSettings) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (themePreview) { finishThemePreview('return'); return; }
    openModal();
  }

  function showHealthCheckWarning() {
    if ($('.sl-health-check-toast')) return;
    const toast = el(`
      <div class="sl-health-check-toast" role="status">
        <span>Google may have updated its interface. Some Studio.lab features may not work.</span>
        <button type="button" aria-label="Close">×</button>
      </div>
    `);
    toast.querySelector('button').addEventListener('click', () => toast.remove());
    document.body.appendChild(toast);
    setTimeout(() => { if (document.body.contains(toast)) toast.remove(); }, 15000);
  }

  async function openModal(initialTab = 'home') {
    try {
      await openConnectedModal(initialTab);
    } catch (error) {
      if (!moduleApi.handleExtensionError(error)) {
        recordError('settings', error, 'open');
        closeModal();
      }
    }
  }

  async function openConnectedModal(initialTab = 'home') {
    if (!extensionActive() || !initialized || !document.body || openingModal) return;
    if (modalEl) {
      focusSettingsSearch();
      return;
    }
    returnFocus = document.activeElement;
    activeTab = TABS.some(tab => tab.id === initialTab) ? initialTab : 'home';
    browseTab = activeTab;
    searchQuery = '';
    openingModal = true;
    let requestedAdapter: any = null;
    modalScope = window.StudioLab.createScope ? window.StudioLab.createScope() : null;
    try {
      const factory = window.StudioLab?.NativeSettings?.createAdapter;
      if (factory) {
        nativeSettings = factory({
          onClosed: () => {
            if (nativeSettings !== requestedAdapter) return;
            if (themePreview) { themePreview.nativeClosed = true; return; }
            closeModal(true);
          },
          onRestoreFrameFocus: (frame: Element) => {
            if (!modalEl || themePreview || nativeSettings !== requestedAdapter || !modalEl.contains(frame)) return;
            if (activeTab === 'account' && frame === modalEl.querySelector('[data-sl-account-frame]')) sendAccountViewport(true);
            else if (activeTab === 'market' && frame === modalEl.querySelector('[data-sl-catalog-frame="market"]')) sendCatalogViewport(true);
          },
          onChange: () => {
            if (!modalEl || nativeSettings !== requestedAdapter) return;
            if (themePreview) { themePreview.park(); return; }
            const slot = modalEl.querySelector('[data-sl-native-settings]');
            if (slot && nativeSettings?.getHost()) {
              restoreBackgroundInert();
              nativeSettings.attach(modalEl, slot);
              if (!nativeSettings.usesNativeFocusTrap()) makeBackgroundInert();
            }
            updateNativeAvailability();
            applySearchFilter();
          }
        });
        requestedAdapter = nativeSettings;
      }
    } catch (_) {
      // Studio.lab remains usable when Google changes or delays its native settings.
    }

    modalEl = el('<div class="sl-overlay"></div>') as HTMLElement;
    modalEl.addEventListener('click', (event) => {
      if (event.target === modalEl) closeModal();
    });

    modalEl.innerHTML = renderDialog();
    const slot = modalEl.querySelector('[data-sl-native-settings]');
    if (!nativeSettings?.attach(modalEl, slot)) {
      document.body.appendChild(modalEl);
      makeBackgroundInert();
    }

    bindModalEvents();
    startLiveStats();
    document.addEventListener('keydown', escHandler);

    openingModal = false;
    modalEl.querySelector<HTMLElement>('[data-sl-settings-title]')?.focus({ preventScroll: true });
    // Paint the shell immediately. Google's dialog can arrive later;
    // the adapter moves its live controls without rebuilding this view.
    if (requestedAdapter) {
      Promise.resolve(requestedAdapter.open()).catch(() => {}).finally(() => {
        if (nativeSettings === requestedAdapter && modalEl) updateNativeAvailability();
      });
      updateNativeAvailability();
    }

    refreshDiagnostics();
    refreshUpdateInfo();
    requestMainDiagnostics();
    Promise.resolve().then(() => {
      if (extensionActive()) return chrome.runtime.sendMessage({ action: 'getTelemetryStatus' });
    }).then(result => {
      if (!extensionActive()) return;
      telemetryStatus = result || null;
      refreshDiagnostics();
    }).catch(error => { moduleApi.handleExtensionError(error); });
  }

  function requestMainDiagnostics() {
    if (!extensionActive()) return;
    const eventId = 'diag_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      window.removeEventListener('__sl_result_' + eventId, onResult);
    }, 1500);
    const onResult = (event: Event) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      window.removeEventListener('__sl_result_' + eventId, onResult);
      const detail = (event as CustomEvent)?.detail;
      if (detail && typeof detail === 'object') {
        mainDiagnostics = detail;
        refreshDiagnostics();
      }
    };
    window.addEventListener('__sl_result_' + eventId, onResult);
    window.dispatchEvent(new CustomEvent('__sl_getDiagnostics', { detail: { eventId } }));
  }

  function refreshUpdateInfo() {
    if (!modalEl) return;
    const status = modalEl.querySelector('[data-sl-update-status]');
    const button = modalEl.querySelector<HTMLButtonElement>('[data-sl-check-updates]');
    const link = modalEl.querySelector<HTMLAnchorElement>('[data-sl-release-link]');
    if (button) button.disabled = !!updateCheckPending;
    if (status) {
      status.textContent = updateCheckPending ? 'Checking for updates…'
        : !updateStatus ? 'Not checked yet'
        : !updateStatus.ok ? 'Could not check GitHub'
        : updateStatus.updateAvailable ? `Update ${updateStatus.latestVersion} available${updateStatus.stale ? ' (cached)' : ''}`
        : updateStatus.stale ? 'Could not refresh GitHub (cached result)'
        : 'Up to date';
    }
    if (link) {
      link.hidden = !updateStatus?.updateAvailable || !updateStatus.releaseUrl;
      if (!link.hidden) link.href = updateStatus.releaseUrl;
      else link.removeAttribute('href');
    }
  }

  async function checkUpdates(force = false) {
    if (!extensionActive()) return;
    if (updateCheckPending) return updateCheckPending;
    if (typeof chrome.runtime?.sendMessage !== 'function') return;
    updateCheckPending = Promise.resolve().then(() => {
      if (extensionActive()) return chrome.runtime.sendMessage({ action: 'checkForUpdates', force });
    })
      .then(async result => {
        if (!extensionActive()) return;
        updateStatus = result || { ok: false };
        if (!result?.updateAvailable || !result.latestVersion || !result.releaseUrl) return;
        const stored = await store.get(['slDismissedUpdateTag']);
        if (!extensionActive()) return;
        if (stored.slDismissedUpdateTag !== result.latestVersion) showUpdatePopup(result);
      })
      .catch(error => { moduleApi.handleExtensionError(error); updateStatus = { ok: false }; })
      .finally(() => { updateCheckPending = null; refreshUpdateInfo(); });
    refreshUpdateInfo();
    return updateCheckPending;
  }

  function showUpdatePopup(release: { latestVersion: string; releaseUrl: string }) {
    if (!extensionActive() || modalEl || $('.sl-update-overlay')) return;
    const overlay = el('<div class="sl-update-overlay"></div>');
    const popup = el(`
      <div class="sl-update-popup" role="dialog" aria-modal="true" aria-labelledby="sl-update-title" aria-describedby="sl-update-description" tabindex="-1">
        <div class="sl-update-popup-content">
          <span class="sl-update-popup-brand"><img src="${chrome.runtime.getURL('images/SL_logotype.svg')}" alt="" aria-hidden="true">Studio.lab</span>
          <h2 id="sl-update-title">A new version <span>is here!</span></h2>
          <p id="sl-update-description">Studio.lab <strong data-sl-latest-version></strong> is ready. See what's new before you update.</p>
          <div class="sl-update-popup-actions">
            <button type="button">Dismiss</button>
            <a target="_blank" rel="noopener noreferrer">View release ${renderIcon('arrow_outward', 'detail')}</a>
          </div>
        </div>
      </div>
    `);
    popup.style.setProperty('--sl-update-background', `url("${chrome.runtime.getURL('images/update-space.webp')}")`);
    popup.querySelector('[data-sl-latest-version]').textContent = `v${String(release.latestVersion).replace(/^v/i, '')}`;
    const releaseLink = popup.querySelector('.sl-update-popup-actions a');
    releaseLink.href = release.releaseUrl;
    const returnFocus = document.activeElement as HTMLElement | null;
    const closePopup = (rememberDismissal = false) => {
      if (rememberDismissal && extensionActive()) {
        Promise.resolve().then(() => {
          if (extensionActive()) return store.set({ slDismissedUpdateTag: release.latestVersion });
        }).catch((error: any) => { moduleApi.handleExtensionError(error); });
      }
      document.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      closeUpdatePopup = null;
      if (returnFocus?.isConnected && typeof returnFocus.focus === 'function') returnFocus.focus();
    };
    closeUpdatePopup = closePopup;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closePopup();
      } else if (event.key === 'Tab') {
        const dismissButton = popup.querySelector('button');
        if (event.shiftKey && (document.activeElement === dismissButton || document.activeElement === popup)) {
          event.preventDefault();
          releaseLink.focus();
        } else if (!event.shiftKey && document.activeElement === releaseLink) {
          event.preventDefault();
          dismissButton.focus();
        }
      }
    };
    popup.querySelector('button').addEventListener('click', () => closePopup(true));
    overlay.addEventListener('click', (event: MouseEvent) => {
      if (event.target === overlay) closePopup();
    });
    overlay.appendChild(popup);
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKeyDown, true);
    popup.focus();
  }

  function discardThemeDraft() {
    if (!themeEditorState) return;
    themeEditorState = null;
    window.StudioLab?.themeEditorUI?.resetDraftSession?.();
    window.StudioLab?.themeEngine?.syncFromState?.(state);
  }

  function closeModal(nativeClosed: unknown = false) {
    themeActionSequence++;
    discardThemeDraft();
    finishThemePreview('return', false);
    pendingOwnCreations = false;
    closeSettingsMenu(false);
    const adapter = nativeSettings;
    nativeSettings = null;
    if (nativeClosed !== true) adapter?.close();
    if (modalScope) {
      modalScope.dispose();
      modalScope = null;
    }
    backgroundInertObserver = null;
    if (modalEl) {
      modalEl.remove();
      modalEl = null;
    }
    adapter?.dispose();
    restoreBackgroundInert();
    stopLiveStats();
    clearTimeout(feedbackTimer);
    clearTimeout(feedbackHideTimer);
    clearTimeout(searchAnnouncementTimer);
    searchResultsSignature = '';
    document.removeEventListener('keydown', escHandler);
    const focusTarget = (returnFocus?.isConnected && returnFocus !== document.body ? returnFocus
      : $('ms-settings-menu button[data-test-id="settings-menu"], ms-settings-menu button[aria-label="Settings"]')) as HTMLElement | null;
    focusTarget?.focus({ preventScroll: true });
    returnFocus = null;
  }

  function isSettingsMenuOpen() {
    return !!modalEl?.querySelector('[data-sl-menu-nav-slot]')?.closest('dialog')?.open;
  }

  function openSettingsMenu() {
    if (!modalEl || window.innerWidth > 760 || isSettingsMenuOpen()) return;
    const dialog = modalEl.querySelector<HTMLDialogElement>('.sl-settings-mobile-menu');
    const nav = modalEl.querySelector('.sl-settings-nav');
    if (!dialog || !nav) return;
    dialog.querySelector('[data-sl-menu-nav-slot]')?.appendChild(nav);
    modalEl.querySelector('[data-sl-settings-menu]')?.setAttribute('aria-expanded', 'true');
    modalEl.querySelectorAll<HTMLElement>('.sl-settings-main, .sl-settings-topbar').forEach(element => {
      settingsMenuInert.set(element, element.inert);
      element.inert = true;
    });
    try {
      dialog.showModal();
      nav.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ preventScroll: true });
      scrollActiveTabIntoView();
    } catch (error) {
      finishSettingsMenu(true);
      recordError('settings-menu', error, 'open');
    }
  }

  function finishSettingsMenu(restoreFocus: boolean) {
    if (!modalEl) return;
    const button = modalEl.querySelector<HTMLElement>('[data-sl-settings-menu]');
    if (button?.getAttribute('aria-expanded') !== 'true' && !settingsMenuInert.size) return;
    const nav = modalEl.querySelector('.sl-settings-mobile-menu .sl-settings-nav');
    const layout = modalEl.querySelector('.sl-settings-layout');
    if (nav && layout) layout.insertBefore(nav, layout.querySelector('.sl-settings-main'));
    for (const [element, original] of settingsMenuInert) element.inert = original;
    settingsMenuInert.clear();
    button?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button?.focus({ preventScroll: true });
  }

  function closeSettingsMenu(restoreFocus = true) {
    const dialog = modalEl?.querySelector<HTMLDialogElement>('.sl-settings-mobile-menu');
    if (dialog?.open) dialog.close();
    finishSettingsMenu(restoreFocus);
  }

  function handleSettingsMenuKey(event: KeyboardEvent) {
    if (!isSettingsMenuOpen() || event.defaultPrevented) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSettingsMenu();
    } else if (event.key === 'Tab') {
      const dialog = modalEl!.querySelector('.sl-settings-mobile-menu')!;
      const controls = [...dialog.querySelectorAll<HTMLElement>('button, input, a[href], [tabindex="0"]')]
        .filter(node => !node.matches(':disabled') && !node.closest('[hidden], [inert]') && node.getClientRects().length);
      const target = event.shiftKey && document.activeElement === controls[0] ? controls[controls.length - 1]
        : !event.shiftKey && document.activeElement === controls[controls.length - 1] ? controls[0] : null;
      if (target) { event.preventDefault(); target.focus(); }
    }
    return true;
  }

  function restoreBackgroundInert() {
    for (const [element, original] of backgroundInert) element.inert = original;
    backgroundInert.clear();
  }

  function makeBackgroundInert() {
    const disableSiblings = () => {
      if (!modalEl || themePreview || nativeSettings?.usesNativeFocusTrap?.()) return;
      const overlayRoot = nativeSettings?.getOverlayRoot?.();
      for (const child of document.body.children) {
        const element = child as HTMLElement;
        if (element === modalEl || element === overlayRoot || ['SCRIPT', 'STYLE', 'LINK'].includes(element.tagName)) continue;
        if (!backgroundInert.has(element)) backgroundInert.set(element, element.inert);
        element.inert = true;
      }
    };
    disableSiblings();
    if (modalScope && !backgroundInertObserver) {
      backgroundInertObserver = observe(document.body, { childList: true }, disableSiblings);
      modalScope.add(backgroundInertObserver);
    }
  }

  function renderDialog() {
    const tabs = TABS.map(renderTabButton).join('');
    const selected = TABS.find(tab => tab.id === activeTab) || TABS[0];

    return `
      <div class="sl-dialog sl-settings-shell ${activeTab === 'home' ? 'sl-settings-home' : ''}" lang="en" role="dialog" aria-modal="true" aria-label="Google AI Studio and Studio.lab Settings">
        <header class="sl-settings-topbar">
          <div class="sl-settings-topbar-start"><button type="button" class="sl-settings-menu-button" data-sl-settings-menu aria-label="Search and settings sections" aria-expanded="false" aria-controls="sl-settings-mobile-menu">${renderIcon('menu', 'plain')}</button><span class="sl-settings-brand">Settings</span></div>
          <h1 id="sl-settings-page-title" data-sl-settings-title tabindex="-1" cdkFocusInitial>${html(selected.label)}</h1>
          <div class="sl-settings-topbar-end"><button type="button" class="sl-close-btn" data-sl-close aria-label="Close settings">${renderIcon('close', 'plain')}</button></div>
        </header>
        <div class="sl-settings-layout">
          <nav class="sl-settings-nav" aria-label="Settings sections">
            <ul>${tabs}</ul>
            ${renderSettingsSearch()}
          </nav>
          <main class="sl-settings-main" aria-labelledby="sl-settings-page-title">
            <div class="sl-settings-main-heading">
              <div class="sl-settings-section-heading" data-sl-section-heading>
                <p data-sl-settings-description>${html(selected.description)}</p>
              </div>
            </div>
            <div class="sl-dialog-body" id="sl-settings-content" tabindex="0" role="region" aria-labelledby="sl-settings-page-title">
                ${renderHomeTab()}
                ${renderNativeTab()}
                ${renderThemeTab()}
                ${renderAccountTab()}
                ${renderCatalogTab('market')}
                ${GROUPS.map(renderGroupTab).join('')}
                ${renderInfoTab()}
                <section class="sl-settings-page sl-settings-search-page" data-sl-tab-content="search" aria-label="Search results" hidden>
                  <ul class="sl-settings-result-list" data-sl-search-results></ul>
                  <div class="sl-settings-empty" data-sl-search-empty hidden><h2>No settings found</h2><p>Try theme, autocomplete, turn limit, or sync.</p></div>
                </section>
            </div>
            <p class="sl-settings-feedback" data-sl-settings-feedback hidden></p>
            <div class="sl-sr-only" role="status" aria-live="polite" aria-atomic="true" data-sl-settings-status></div>
            <div class="sl-sr-only" role="status" aria-live="polite" aria-atomic="true" data-sl-search-status></div>
            <div class="sl-sr-only" role="alert" aria-atomic="true" data-sl-settings-alert></div>
          </main>
        </div>
        <dialog id="sl-settings-mobile-menu" class="sl-settings-mobile-menu" aria-labelledby="sl-settings-menu-title">
          <div class="sl-settings-mobile-menu-header"><h2 id="sl-settings-menu-title">Settings sections</h2><button type="button" class="sl-close-btn" data-sl-settings-menu-close aria-label="Close settings sections">${renderIcon('close', 'plain')}</button></div>
          <div data-sl-menu-nav-slot></div>
        </dialog>
      </div>
    `;
  }

  function renderSettingsSearch() {
    return `<form class="sl-search-field" role="search" aria-label="Search settings" data-sl-search-form>
      <div class="sl-search-container">${renderIcon('search', 'search')}
        <label for="sl-settings-search" class="sl-sr-only">Search Google AI Studio and Studio.lab settings</label>
        <input id="sl-settings-search" type="search" data-sl-search-input placeholder="Search settings" aria-controls="sl-settings-content" aria-describedby="sl-settings-search-help" value="${html(searchQuery)}" autocomplete="off" aria-keyshortcuts="Control+K">
        <button type="button" class="sl-search-clear ${searchQuery ? 'visible' : ''}" data-sl-search-clear aria-label="Clear search" ${searchQuery ? '' : 'disabled'}>${renderIcon('close', 'plain')}</button>
      </div><button type="submit" class="sl-search-show" data-sl-search-show hidden>Show results</button><p id="sl-settings-search-help" class="sl-sr-only">Search any section. Results update as you type. Choose a result to open its setting. On small screens, press Enter or Show results. Press Escape to clear.</p>
    </form>`;
  }

  function focusSettingsSearch() {
    if (window.innerWidth <= 760) openSettingsMenu();
    modalEl?.querySelector('.sl-search-container')?.setAttribute('data-sl-keyboard-focus', '');
    modalEl?.querySelector<HTMLElement>('[data-sl-search-input]')?.focus({ preventScroll: true });
  }

  const GENERIC_PROFILE_LABELS = new Set([
    'avatar',
    'profile picture',
    'profile',
    'account',
    'google account',
    'account switcher',
    'switch account',
    'user',
    'person',
    'account_circle',
    'manage your google account',
    'pro',
    'free',
    'ultra',
    'plus',
  ]);

  function cleanVisibleProfileName(raw: string, stripColonPrefix = false): string {
    let value = raw.replace(/\s+/g, ' ').trim();
    if (!value) return '';
    if (stripColonPrefix) {
      const colonMatch = value.match(/^[^:\n]+:\s*(.+)$/);
      if (colonMatch && colonMatch[1]) value = colonMatch[1].trim();
    }
    value = value.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    if (!value || value.includes('@')) return '';
    if (GENERIC_PROFILE_LABELS.has(value.toLowerCase())) return '';
    return value.slice(0, 80);
  }

  function readVisibleProfileTextFallback(account: Element): string {
    const raw = account.textContent || '';
    for (const rawLine of raw.split(/[\r\n]+/)) {
      const line = rawLine.replace(/\s+/g, ' ').trim();
      if (!line || line.length < 2 || line.includes('@')) continue;
      if (/^[a-z]+(?:_[a-z]+)+$/.test(line)) continue;
      const candidate = cleanVisibleProfileName(line, true);
      if (candidate && candidate.length >= 2) return candidate;
    }
    return '';
  }

  function readVisibleGaisProfile() {
    const account = $('ms-account-switcher .account-switcher-button') ||
      $('button[aria-label^="Google Account:"]') ||
      $('a[aria-label*="@"], button[aria-label*="@"]');
    const image = account?.querySelector('img');
    const rawAlt = image?.getAttribute('alt')?.trim() || '';
    const altName = rawAlt && !rawAlt.includes('@') && !GENERIC_PROFILE_LABELS.has(rawAlt.toLowerCase())
      ? rawAlt.slice(0, 80)
      : '';
    const name = altName ||
      cleanVisibleProfileName(account?.getAttribute('aria-label') || '', true) ||
      (account ? readVisibleProfileTextFallback(account) : '');
    let source = '';
    try {
      const url = new URL(image?.getAttribute('src') || '', location.href);
      if (url.protocol === 'https:' && /(^|\.)googleusercontent\.com$/.test(url.hostname)) source = url.href;
    } catch (_) {}
    // This is the profile already visible in GAIS, not the private Studio.lab account.
    return { name, image: source };
  }

  function renderHomeTab() {
    const profile = readVisibleGaisProfile();
    const shortcuts = [
      ['native', 'Google AI Studio', 'Appearance, keyboard shortcuts, and input.', 'tune', 'tweaks'],
      ['tweaks', 'Chat', 'Writing, layout, and response controls.', 'science', 'injection'],
      ['market', 'Themes and prompts', 'Discover community creations or make your own.', 'storage', 'modules'],
      ['account', 'Your account', 'Manage your sign-in and settings sync.', 'person', 'account']
    ];
    return `
      <section class="sl-settings-page" data-sl-tab-content="home" aria-label="Workspace overview" ${activeTab === 'home' ? '' : 'hidden'}>
        <div class="sl-settings-home-intro" data-sl-home-intro>
          <div class="sl-home-brands" role="group" aria-label="Your Google AI Studio profile and Studio.lab"><div class="sl-settings-avatar">${profile.image ? `<img src="${html(profile.image)}" alt="" referrerpolicy="no-referrer">` : renderIcon('person', 'plain')}</div><span class="sl-home-brand-join" aria-hidden="true">×</span><img src="${html(chrome.runtime.getURL('images/SL_PFP_64.png'))}" width="64" height="64" alt=""></div>
          <div><h2>${html(profile.name || 'Your workspace')}</h2><p>Personalize Google AI Studio and Studio.lab.</p></div>
        </div>
        <div class="sl-settings-home-grid" role="group" aria-label="Quick settings links">
          ${shortcuts.map(([id, label, help, icon, tone]) => `<button type="button" class="sl-settings-home-card" data-sl-open-tab="${id}">${renderIcon(icon, tone)}<span class="sl-setting-copy"><span class="sl-settings-home-card-title">${label}</span><span class="sl-settings-home-card-help">${help}</span></span>${renderIcon('arrow_outward', 'plain')}</button>`).join('')}
        </div>
        <p class="sl-settings-home-note">Settings save automatically. Google AI Studio saves its preferences; Studio.lab keeps yours in this browser and can sync them through Account.</p>
      </section>
    `;
  }

  function renderNativeTab() {
    return `
      <section class="sl-settings-page" data-sl-tab-content="native" aria-label="Google AI Studio settings" ${activeTab === 'native' ? '' : 'hidden'}>
        <p class="sl-native-settings-loading" data-sl-native-loading role="status" hidden>Loading Google AI Studio controls…</p>
        <div data-sl-native-settings></div>
        <div class="sl-native-settings-unavailable" data-sl-native-unavailable hidden>
          <h2>Google AI Studio settings are unavailable</h2>
          <p>The native settings could not be opened on this page. You can still change your Studio.lab preferences.</p>
          <button type="button" class="sl-settings-button" data-sl-retry-native>Try again</button>
        </div>
      </section>
    `;
  }

  function updateNativeAvailability() {
    if (!modalEl) return;
    const message = modalEl.querySelector<HTMLElement>('[data-sl-native-unavailable]');
    const loading = modalEl.querySelector<HTMLElement>('[data-sl-native-loading]');
    const pending = !!nativeSettings?.isOpening();
    if (message) message.hidden = pending || !!nativeSettings?.getHost();
    if (loading) loading.hidden = !pending || !!nativeSettings?.getHost();
  }

  function renderThemeTab() {
    const t = (key: string, fb?: string) => window.StudioLab?.i18n?.t ? window.StudioLab.i18n.t(key, fb || key) : (fb || key);
    const isVisible = activeTab === 'theme';
    return `
      <section class="sl-settings-page sl-settings-theme-page" data-sl-tab-content="theme" data-sl-section="theme" aria-label="${html(t('tab_theme', 'Theme'))}" ${isVisible ? '' : 'hidden'}>
        ${renderThemeTabInner()}
      </section>
    `;
  }

  function renderThemeTabInner() {
    const t = (key: string, fb?: string) => window.StudioLab?.i18n?.t ? window.StudioLab.i18n.t(key, fb || key) : (fb || key);
    const activeThemeId = state.activeThemeId || 'original';
    const customThemes = Array.isArray(state.customThemes) ? state.customThemes : [];

    if (themeEditorState && window.StudioLab?.themeEditorUI?.renderEditorWorkspace) {
      return '<h2 class="sl-theme-section-heading">Theme editor</h2>' + window.StudioLab.themeEditorUI.renderEditorWorkspace({
        editorState: themeEditorState,
        customThemes,
        renderIcon
      });
    }

    const isOriginalActive = activeThemeId === 'original' && !marketThemeActive;

    const customThemeCardsHtml = customThemes.map(item => {
      const isActive = state.modernWebChatEnabled && !marketThemeActive && activeThemeId === item.id;
      const hasOriginal = !!item.legacySource || !!window.StudioLab?.themePresets?.hasUnsupportedThemeData?.(item.config);
      const presetKey = item.config?.mainInterface?.presetKey || 'purple';
      const presetObj = window.StudioLab?.themePresets?.PRESET_PALETTES?.[presetKey];
      const rp = item.config?.roleplay;
      const stylePreset = item.config?.style?.stylePreset || 'default';
      const summaryParts: string[] = [];
      if (presetObj?.label) summaryParts.push(presetObj.label);
      if (stylePreset === 'cartoon-pixel') {
        summaryParts.push(`${t('te_style_pixel_title', 'Cartoon Pixel')}`);
      } else if (stylePreset === 'noble-fantasy') {
        summaryParts.push(t('te_style_noble_title', 'Noble Fantasy'));
      }
      if (rp?.enableNameCustom && (rp.modelName || rp.userName)) {
        summaryParts.push(`${rp.modelName || 'Model'} · ${rp.userName || 'User'}`);
      }
      const desc = item.description || summaryParts.join(' • ') || t('theme_custom_badge', 'Custom Theme');
      return `
        <div class="sl-setting-row sl-theme-card ${isActive ? 'is-active' : ''}" data-sl-theme-card="${html(item.id)}" data-sl-search-item data-sl-search="${html(item.name + ' ' + desc + ' Custom Theme .themelab')}">
          <div class="sl-theme-card-start">
            <span class="sl-theme-card-avatar" data-tone="pink">${renderIcon('palette', 'plain')}</span>
            <div class="sl-setting-copy">
              <div class="sl-theme-card-title-row">
                <h3 class="sl-setting-label">${html(item.name)}</h3>
                ${isActive ? `<span class="sl-theme-badge sl-theme-badge--active">${html(t('theme_active_badge', 'Active'))}</span>` : ''}
              </div>
              <p class="sl-setting-help">${html(desc)}</p>
            </div>
          </div>
          <div class="sl-setting-actions sl-theme-card-actions">
            ${isActive
              ? `<button type="button" class="sl-settings-button sl-theme-active-btn" disabled>${renderIcon('check', 'plain')}<span>${html(t('theme_active_badge', 'Active'))}</span></button>`
              : `<button type="button" class="sl-settings-button primary" data-sl-apply-theme="${html(item.id)}">${state.modernWebChatEnabled ? 'Use theme' : 'Enable New layout and apply'}</button>`
            }
            <button type="button" class="sl-settings-button" data-sl-edit-theme="${html(item.id)}" title="${html(t('theme_edit_btn', 'Edit'))}">
              ${renderIcon('edit', 'plain')}
              <span>${html(t('theme_edit_btn', 'Edit'))}</span>
            </button>
            <button type="button" class="sl-settings-button" data-sl-export-theme="${html(item.id)}" title="${html(t('theme_export_btn_title', 'Export as .themelab file'))}">
              ${renderIcon('download', 'plain')}
              <span>${html(t('theme_export_btn', 'Export .themelab'))}</span>
            </button>
            ${hasOriginal ? `<button type="button" class="sl-settings-button" data-sl-export-original-theme="${html(item.id)}" title="Export the original theme, which may contain unsupported references">Export original</button>` : ''}
            <button type="button" class="sl-settings-button destructive" data-sl-delete-theme="${html(item.id)}" title="${html(t('theme_delete_btn', 'Delete'))}">
              ${renderIcon('delete', 'plain')}
              <span>${html(t('theme_delete_btn', 'Delete'))}</span>
            </button>
          </div>
        </div>
      `;
    }).join('');

    return `
      <h2 class="sl-theme-section-heading">Your themes</h2>
      <div class="sl-theme-manager" data-sl-theme-manager>
        <div class="sl-settings-list sl-theme-list" role="region" aria-label="${html(t('theme_section_available', 'Available themes'))}">
          <div class="sl-setting-row sl-theme-card ${isOriginalActive ? 'is-active' : ''}" data-sl-theme-card="original" data-sl-search-item data-sl-search="Original Theme default interface">
            <div class="sl-theme-card-start">
              <span class="sl-theme-card-avatar" data-tone="blue">${renderIcon('palette', 'plain')}</span>
              <div class="sl-setting-copy">
                <div class="sl-theme-card-title-row">
                  <h3 class="sl-setting-label">${html(t('theme_original_title', 'Original Theme'))}</h3>
                  ${isOriginalActive ? `<span class="sl-theme-badge sl-theme-badge--active">${html(t('theme_active_badge', 'Active'))}</span>` : ''}
                </div>
                <p class="sl-setting-help">${html(t('theme_original_desc', 'Default original interface of the Studio.lab extension.'))}</p>
              </div>
            </div>
            <div class="sl-setting-actions sl-theme-card-actions">
              ${isOriginalActive
                ? `<button type="button" class="sl-settings-button sl-theme-active-btn" disabled>${renderIcon('check', 'plain')}<span>${html(t('theme_active_badge', 'Active'))}</span></button>`
                : `<button type="button" class="sl-settings-button primary" data-sl-apply-theme="original">${html(t('theme_apply_btn', 'Apply theme'))}</button>`
              }
            </div>
          </div>
          ${customThemeCardsHtml}
        </div>

        <div class="sl-settings-list sl-theme-create-section">
          <div class="sl-setting-row sl-theme-create-card" data-sl-create-theme-card data-sl-search-item data-sl-search="Create Theme Custom Theme Import .themelab">
            <div class="sl-theme-card-start">
              <span class="sl-theme-card-avatar" data-tone="pink">${renderIcon('add', 'plain')}</span>
              <div class="sl-setting-copy">
                <h3 class="sl-setting-label">${html(t('theme_create_title', 'Create Theme / Custom Theme'))}</h3>
                <p class="sl-setting-help">Create a custom theme or import a .themelab file. Choose Use to apply it.</p>
              </div>
            </div>
            <div class="sl-setting-actions sl-theme-card-actions">
              <button type="button" class="sl-settings-button" data-sl-import-theme-btn title="Import a .themelab file">
                ${renderIcon('upload', 'plain')}
                <span>${html(t('theme_import_btn', 'Import .themelab'))}</span>
              </button>
              <input type="file" accept=".themelab,application/json" data-sl-import-theme-input hidden>
              <button type="button" class="sl-settings-button primary" data-sl-open-theme-creator>
                ${renderIcon('add', 'plain')}
                <span>${html(t('theme_create_btn', 'Create Theme'))}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function rerenderThemeTabInPlace() {
    if (!modalEl) return;
    const section = modalEl.querySelector('[data-sl-tab-content="theme"]');
    if (!section) return;
    section.innerHTML = renderThemeTabInner();
    bindThemeTabEvents(section);
  }

  function bindThemeTabEvents(root: Element | null | undefined) {
    if (!root) return;
    const editorRoot = root.querySelector('[data-sl-theme-editor-view]');
    if (editorRoot && window.StudioLab?.themeEditorUI?.bindEditorEvents) {
      window.StudioLab.themeEditorUI.bindEditorEvents(editorRoot, {
        onSave: async ({ name, config, legacySource }: any) => !!(await saveCustomTheme({ name, config, legacySource })),
        onPreview: ({ editorConfig, control }: any) => {
          startThemePreview(null, { editorConfig, requestId: 'editor-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) }, control);
        },
        onBack: () => {
          discardThemeDraft();
          rerenderThemeTabInPlace();
        },
        announce: announceSettings
      });
      return;
    }

    root.querySelectorAll('[data-sl-apply-theme]').forEach(btn => {
      btn.addEventListener('click', () => {
        const themeId = btn.getAttribute('data-sl-apply-theme') || 'original';
        applyThemeById(themeId);
      });
    });
    root.querySelectorAll('[data-sl-open-theme-creator]').forEach(btn => {
      btn.addEventListener('click', () => {
        themeEditorState = { mode: 'create', themeId: null };
        rerenderThemeTabInPlace();
      });
    });
    root.querySelectorAll('[data-sl-edit-theme]').forEach(btn => {
      btn.addEventListener('click', () => {
        const themeId = btn.getAttribute('data-sl-edit-theme');
        if (!themeId) return;
        themeEditorState = { mode: 'edit', themeId };
        rerenderThemeTabInPlace();
      });
    });
    root.querySelectorAll('[data-sl-export-theme]').forEach(btn => {
      btn.addEventListener('click', () => {
        const themeId = btn.getAttribute('data-sl-export-theme');
        if (!themeId) return;
        exportCustomTheme(themeId);
      });
    });
    root.querySelectorAll('[data-sl-export-original-theme]').forEach(btn => {
      btn.addEventListener('click', () => exportOriginalTheme(btn.getAttribute('data-sl-export-original-theme')));
    });
    root.querySelectorAll('[data-sl-delete-theme]').forEach(btn => {
      btn.addEventListener('click', () => {
        const themeId = btn.getAttribute('data-sl-delete-theme');
        if (!themeId) return;
        deleteCustomTheme(themeId);
      });
    });

    const importFileInput = root.querySelector<HTMLInputElement>('[data-sl-import-theme-input]');
    root.querySelectorAll('[data-sl-import-theme-btn]').forEach(btn => {
      btn.addEventListener('click', () => {
        importFileInput?.click();
      });
    });
    if (importFileInput) {
      importFileInput.addEventListener('change', async () => {
        const file = importFileInput.files?.[0];
        if (!file) return;
        try {
          if (file.size > 6 * 1024 * 1024) throw new Error('Theme files must be 6 MB or smaller.');
          const rawText = await file.text();
          const fallbackName = String(file.name || 'Imported Theme')
            .replace(/\.themelab$/i, '')
            .replace(/\.json$/i, '')
            .trim() || 'Imported Theme';
          await importCustomThemeFromText(rawText, fallbackName);
        } catch (_) {
          const t = (key: string, fb?: string) => window.StudioLab?.i18n?.t ? window.StudioLab.i18n.t(key, fb || key) : (fb || key);
          announceSettings(t('theme_import_error_toast', 'Invalid or corrupted .themelab file.'), true);
        }
        importFileInput.value = '';
      });
    }
  }

  function renderTabButton(tab: TabDef) {
    return `
      <li><button type="button" class="sl-settings-nav-item ${activeTab === tab.id ? 'active' : ''}" data-sl-tab="${tab.id}" aria-controls="sl-settings-content" ${activeTab === tab.id ? 'aria-current="page"' : ''}>
        <span class="sl-settings-nav-icon" data-tone="${tab.tone}">${renderIcon(tab.icon, 'plain')}</span><span class="sl-settings-nav-label">${html(tab.label)}</span>
      </button></li>
    `;
  }

  function selectTab(tabId: string, focusContent = true) {
    if (tabId !== 'theme') themeActionSequence++;
    if (themeEditorState && tabId !== 'theme') { discardThemeDraft(); rerenderThemeTabInPlace(); }
    if (tabId === 'library') tabId = 'market';
    if (tabId === 'market') pendingCatalogRefresh.add(tabId);
    if (!TABS.some(tab => tab.id === tabId)) return;
    closeSettingsMenu(false);
    activeTab = tabId;
    browseTab = tabId;
    searchQuery = '';
    const input = modalEl?.querySelector<HTMLInputElement>('[data-sl-search-input]');
    if (input) input.value = '';
    const clear = modalEl?.querySelector<HTMLButtonElement>('[data-sl-search-clear]');
    if (clear) { clear.classList.remove('visible'); clear.disabled = true; }
    updateTabs();
    applySearchFilter();
    scrollActiveTabIntoView();
    const body = modalEl?.querySelector('.sl-dialog-body');
    if (body) body.scrollTop = 0;
    if (focusContent) modalEl?.querySelector<HTMLElement>('[data-sl-settings-title]')?.focus({ preventScroll: true });
  }

  function renderAccountTab() {
    return `
      <section class="sl-settings-page" data-sl-tab-content="account" aria-label="Studio.lab account settings" ${activeTab === 'account' ? '' : 'hidden'}>
        ${renderPrivateFrameStatus('account')}
        <iframe class="sl-account-frame" data-sl-account-frame title="Studio.lab Account and settings sync" data-src="${html(chrome.runtime.getURL('account/account.html'))}" referrerpolicy="no-referrer"></iframe>
      </section>
    `;
  }

  function renderPrivateFrameStatus(page: string) {
    const name = page === 'account' ? 'Account' : 'Market';
    return `<div data-sl-private-frame-status="${page}" role="status" aria-live="polite" tabindex="-1">
      <p class="sl-native-settings-loading" data-sl-private-loading>Loading ${name}…</p>
      <div class="sl-settings-empty" data-sl-private-error hidden><h2>${name} could not load</h2>
        <p>Reload Studio.lab and refresh this tab. If it remains blank, open AI Studio in Chrome or Edge with Studio.lab installed.</p>
        <button type="button" class="sl-btn-secondary" data-sl-private-frame-retry="${page}">Try again</button>
      </div></div>`;
  }

  function privateFrameStatus(frame: Element) {
    return frame.closest('[data-sl-tab-content]')?.querySelector<HTMLElement>('[data-sl-private-frame-status]');
  }

  function markPrivateFrameReady(frame: HTMLElement) {
    const loading = privateFrameLoads.get(frame);
    loading?.cancel?.();
    if (loading) { loading.cancel = null; loading.failed = false; }
    const status = privateFrameStatus(frame);
    const restoreFocus = status?.contains(document.activeElement) && (frame.closest('[data-sl-tab-content]') as HTMLElement | null)?.dataset.slTabContent === activeTab;
    if (status) status.hidden = true;
    frame.removeAttribute('aria-busy');
    if (restoreFocus) frame.focus({ preventScroll: true });
  }

  function updatePrivateFrameLoading() {
    if (!modalEl || !modalScope) return;
    for (const frame of modalEl.querySelectorAll<HTMLIFrameElement>('[data-sl-account-frame], [data-sl-catalog-frame]')) {
      const status = privateFrameStatus(frame);
      if (!status) continue;
      const ready = readyAccountFrames.has(frame) || readyCatalogFrames.has(frame);
      if (ready) { markPrivateFrameReady(frame); continue; }
      let loading = privateFrameLoads.get(frame);
      if (!loading) { loading = { cancel: null, failed: false }; privateFrameLoads.set(frame, loading); }
      const visible = (frame.closest('[data-sl-tab-content]') as HTMLElement | null)?.dataset.slTabContent === activeTab;
      if (!visible || !frame.getAttribute('src')) {
        loading.cancel?.(); loading.cancel = null;
        continue;
      }
      status.hidden = false;
      const loadingEl = status.querySelector<HTMLElement>('[data-sl-private-loading]');
      const errorEl = status.querySelector<HTMLElement>('[data-sl-private-error]');
      if (loadingEl) loadingEl.hidden = loading.failed;
      if (errorEl) errorEl.hidden = !loading.failed;
      if (loading.failed || loading.cancel) continue;
      frame.setAttribute('aria-busy', 'true');
      loading.cancel = modalScope.timeout(() => {
        loading.cancel = null;
        if (!frame.isConnected || (frame.closest('[data-sl-tab-content]') as HTMLElement | null)?.dataset.slTabContent !== activeTab ||
            readyAccountFrames.has(frame) || readyCatalogFrames.has(frame)) return;
        loading.failed = true;
        if (loadingEl) loadingEl.hidden = true;
        if (errorEl) errorEl.hidden = false;
        frame.removeAttribute('aria-busy');
      }, 5000);
    }
  }

  function updateAccountFrame() {
    if (!modalEl) return;
    updateCatalogFrame();
    modalEl.querySelector('.sl-dialog')?.classList.toggle('sl-account-active', activeTab === 'account');
    if (activeTab !== 'account') return;
    const frame = modalEl.querySelector<HTMLIFrameElement>('[data-sl-account-frame]');
    if (!frame) return;
    frame.style.colorScheme = document.body.classList.contains('light-theme') ? 'light' : 'dark';
    if (!frame.getAttribute('src') && frame.dataset.src) frame.setAttribute('src', frame.dataset.src);
    sendAccountViewport();
  }

  function sendAccountViewport(restoreFocus: unknown = false) {
    sendCatalogViewport();
    if (!modalEl || activeTab !== 'account') return;
    const frame = modalEl.querySelector<HTMLIFrameElement>('[data-sl-account-frame]');
    const body = modalEl.querySelector('.sl-dialog-body');
    if (!frame?.contentWindow || !body || !readyAccountFrames.has(frame)) return;
    if (frame.style.minHeight) setPrivateDialogSpace(frame, true);
    const frameRect = frame.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    const bodyStyle = getComputedStyle(body);
    const start = Math.max(frameRect.top, bodyRect.top + (parseFloat(bodyStyle.paddingTop) || 0));
    const end = Math.min(frameRect.bottom, bodyRect.bottom - (parseFloat(bodyStyle.paddingBottom) || 0));
    const top = Math.max(0, Math.round(start - frameRect.top));
    const height = Math.floor(end - start);
    if (height < 1 || top + height > 10000) return;
    const accountOrigin = new URL(chrome.runtime.getURL('account/account.html')).origin;
    // Layout numbers keep the child confirmation inside the visible Settings area.
    // Account commands and data never pass through the host page.
    frame.contentWindow.postMessage({ type: 'slAccountUi', action: 'viewport', top, height,
      ...(restoreFocus === true ? { restoreFocus: true } : {}),
      theme: document.body.classList.contains('light-theme') ? 'light' : 'dark' }, accountOrigin);
  }

  function setPrivateDialogSpace(frame: HTMLElement | null, open: boolean) {
    const body = modalEl?.querySelector('.sl-dialog-body');
    if (!frame || !body) return;
    if (!open) { frame.style.removeProperty('min-height'); return; }
    const style = getComputedStyle(body);
    const available = Math.floor(body.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0));
    if (available >= 1 && available <= 10000) frame.style.minHeight = available + 'px';
  }

  function renderCatalogTab(view: string) {
    return `<section class="sl-settings-page" data-sl-tab-content="${view}" aria-label="${view === 'market' ? 'Studio.lab community market' : 'Your themes and system prompts'}" ${activeTab === view ? '' : 'hidden'}>
      ${renderPrivateFrameStatus(view)}
      <iframe class="sl-account-frame" data-sl-catalog-frame="${view}" title="${view === 'market' ? 'Studio.lab Market' : 'Studio.lab Themes and prompts'}" data-src="${html(chrome.runtime.getURL('account/catalog.html') + '#' + view)}" referrerpolicy="no-referrer"></iframe>
    </section>`;
  }

  function updateCatalogFrame() {
    if (!modalEl || activeTab !== 'market') return;
    const frame = modalEl.querySelector<HTMLIFrameElement>(`[data-sl-catalog-frame="${activeTab}"]`);
    if (!frame) return;
    frame.style.colorScheme = document.body.classList.contains('light-theme') ? 'light' : 'dark';
    if (!frame.getAttribute('src') && frame.dataset.src) frame.setAttribute('src', frame.dataset.src);
    sendCatalogViewport();
  }

  function sendCatalogViewport(restoreFocus: unknown = false) {
    if (!modalEl || activeTab !== 'market') return;
    const frame = modalEl.querySelector<HTMLIFrameElement>(`[data-sl-catalog-frame="${activeTab}"]`);
    const body = modalEl.querySelector('.sl-dialog-body');
    if (!frame?.contentWindow || !body || !readyCatalogFrames.has(frame)) return;
    if (frame.style.minHeight) setPrivateDialogSpace(frame, true);
    const rect = frame.getBoundingClientRect(), clip = body.getBoundingClientRect();
    const style = getComputedStyle(body);
    const start = Math.max(rect.top, clip.top + (parseFloat(style.paddingTop) || 0));
    const end = Math.min(rect.bottom, clip.bottom - (parseFloat(style.paddingBottom) || 0));
    const top = Math.max(0, Math.round(start - rect.top)), height = Math.floor(end - start);
    if (height < 1 || top + height > 10000) return;
    const refresh = pendingCatalogRefresh.delete(activeTab);
    frame.contentWindow.postMessage({ type: 'slCatalogViewport', top, height, ...(refresh ? { refresh: true } : {}),
      ...(restoreFocus === true ? { restoreFocus: true } : {}),
      desktop: isDesktopDevice(),
      theme: document.body.classList.contains('light-theme') ? 'light' : 'dark'
    }, new URL(chrome.runtime.getURL('account/catalog.html')).origin);
    if (pendingOwnCreations) {
      pendingOwnCreations = false;
      frame.contentWindow.postMessage({ type: 'slCatalogView', view: 'profile' }, new URL(chrome.runtime.getURL('account/catalog.html')).origin);
    }
  }

  function sendCatalogSearch() {
    if (!modalEl || activeTab !== 'market') return;
    const frame = modalEl.querySelector<HTMLIFrameElement>('[data-sl-catalog-frame="market"]');
    if (!frame?.contentWindow || !readyCatalogFrames.has(frame)) return;
    frame.contentWindow.postMessage({ type: 'slCatalogSearch', query: searchQuery.trim().slice(0, 100) },
      new URL(chrome.runtime.getURL('account/catalog.html')).origin);
  }

  function isDesktopDevice() {
    const ua = navigator.userAgent || '';
    return (navigator as any).userAgentData?.mobile !== true && !/Android|iPhone|iPad|iPod|Mobile/i.test(ua) &&
      !(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function startThemePreview(frame: HTMLIFrameElement | null, data: Record<string, any>, editorControl: HTMLElement | null = null) {
    const origin = new URL(chrome.runtime.getURL('account/catalog.html')).origin;
    const requestId = data.requestId;
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(requestId)) return;
    const reply = (action: string, error?: string) => {
      if (frame) frame.contentWindow?.postMessage({ type: 'slCatalogPreview', requestId, action,
        ...(error ? { error } : {}) }, origin);
      else if (error) announceSettings(error, true);
    };
    let palette: any, editorConfig: any;
    try {
      if (editorControl) editorConfig = window.StudioLab.themePresets.validateEditorPreview(data.editorConfig);
      else palette = window.StudioLabCatalogSchema.validateTheme(data.palette);
    }
    catch (_) { reply('error', 'Choose a valid theme palette before previewing.'); return; }
    if (!modalEl || themePreview) {
      reply('error', 'Close the current preview, then try again.'); return;
    }
    closeSettingsMenu(false);
    // The preview uses production MWC controls with public sample messages and leaves the live chat untouched.
    const stage = el('<section class="sl-theme-preview-stage" role="dialog" aria-modal="true" aria-label="Modern Web Chat theme preview"></section>') as HTMLElement;
    const bar = el('<section class="sl-theme-preview-bar" role="region" aria-label="Google AI Studio theme preview"><div class="sl-theme-preview-copy"><strong>Theme preview</strong></div><div class="sl-theme-preview-actions"><button type="button" data-sl-preview-back>Back to Market</button></div></section>') as HTMLElement;
    if (editorControl) bar.querySelector('[data-sl-preview-back]')!.textContent = 'Back to editor';
    const previewFrame = el('<iframe class="sl-theme-preview-frame" title="Modern Web Chat with your theme" aria-busy="true" referrerpolicy="no-referrer"></iframe>') as HTMLIFrameElement;
    previewFrame.src = chrome.runtime.getURL('account/theme-preview.html') + '#request=' + encodeURIComponent(requestId) +
      '&parent=' + encodeURIComponent(location.origin);
    stage.append(bar, previewFrame);
    const parked = new Map<Element, boolean>(), inert = new Map<HTMLElement, boolean>();
    function hide(node: Element | null | undefined) {
      if (!node || parked.has(node)) return;
      parked.set(node, node.classList.contains('sl-theme-preview-hidden'));
      node.classList.add('sl-theme-preview-hidden');
    }
    function park() {
      hide(modalEl);
      const pane = nativeSettings?.getHost()?.pane;
      if (pane && themePreview) themePreview.nativeHosted = true;
      const overlay = window.StudioLab.NativeSettings?.getOverlayParts(pane);
      hide(overlay?.host);
      hide(overlay?.backdrop);
      for (const child of document.body.children) {
        const node = child as HTMLElement;
        if (node === stage || node === modalEl || ['SCRIPT', 'STYLE', 'LINK'].includes(node.tagName)) continue;
        if (!inert.has(node)) inert.set(node, node.inert);
        node.inert = true;
      }
    }
    function onPreviewMessage(event: MessageEvent) {
      if (!event.isTrusted || event.origin !== origin || event.source !== previewFrame.contentWindow ||
          event.data?.requestId !== requestId || themePreview?.stage !== stage) return;
      if (event.data.type === 'sl-theme-preview-ready') {
        previewFrame.contentWindow?.postMessage(editorControl
          ? { type: 'sl-theme-editor-preview-update', requestId, config: editorConfig }
          : { type: 'sl-theme-preview-update', requestId, theme: palette }, origin);
      } else if (event.data.type === 'sl-theme-preview-applied') {
        clearTimeout(themePreview.readyTimeout);
        previewFrame.setAttribute('aria-busy', 'false');
      } else if (event.data.type === 'sl-theme-preview-close') finishThemePreview('return');
      else if (event.data.type === 'sl-theme-preview-error') finishThemePreview('error');
    }
    themePreview = { frame, editorControl, requestId, bar, stage, previewFrame, parked, inert, park, reply, onPreviewMessage,
      nativeHosted: !!nativeSettings?.getHost() };
    try {
      nativeSettings?.setPreviewActive?.(true);
      if (modalEl.parentNode !== document.body) {
        // Atomic movement preserves the connected private iframe and its draft.
        if (typeof (document.body as any).moveBefore !== 'function') throw new Error('Atomic movement unavailable.');
        (document.body as any).moveBefore(modalEl, null);
      }
      park();
      window.addEventListener('message', onPreviewMessage);
      document.body.appendChild(stage);
      themePreview.readyTimeout = setTimeout(() => {
        if (themePreview?.stage === stage) finishThemePreview('error');
      }, 15000);
      themePreview.observer = observe(document.body, { childList: true, subtree: true }, park);
      bar.querySelector('[data-sl-preview-back]')?.addEventListener('click', () => finishThemePreview('return'));
      bar.querySelector<HTMLElement>('[data-sl-preview-back]')?.focus({ preventScroll: true });
    } catch (_) { finishThemePreview('error'); }
  }

  function finishThemePreview(action = 'return', restoreFocus = true) {
    const current = themePreview;
    if (!current) return;
    themePreview = null;
    clearTimeout(current.readyTimeout);
    current.observer?.();
    window.removeEventListener('message', current.onPreviewMessage);
    current.stage.remove();
    for (const [node, existed] of current.parked) if (!existed) node.classList.remove('sl-theme-preview-hidden');
    for (const [node, previous] of current.inert) node.inert = previous;
    // A native dialog can disappear before its observer reports closure. Keep
    // the connected editor instead of letting reconciliation close it on Back.
    if (current.nativeClosed || (current.nativeHosted && !nativeSettings?.getHost())) {
      nativeSettings?.dispose(); nativeSettings = null;
      updateNativeAvailability(); makeBackgroundInert();
    } else nativeSettings?.setPreviewActive?.(false);
    if (modalEl && restoreFocus) {
      if (current.editorControl?.isConnected) current.editorControl.focus({ preventScroll: true });
      else if (current.frame) { current.frame.focus({ preventScroll: true }); sendCatalogViewport(true); }
    }
    current.reply(action, action === 'error' ? 'Google AI Studio could not open the preview. Try again.' : undefined);
  }

  function settingsGroup(module: any) {
    if (module.id === 'response-history') return 'response-recovery';
    if (module.id === 'interactive-answers') return 'tweaks';
    if (module.id === 'chat-export') return 'export';
    if (['draft-saver', 'chat-cleanup'].includes(module.id)) return 'modules';
    if (['text-formatter', 'modern-web-chat'].includes(module.id)) return 'tweaks';
    if (module.id === 'telemetry-blocker') return 'privacy';
    return module.group;
  }

  function renderGroupTab(group: GroupDef) {
    const groupModules = modules.filter(module => settingsGroup(module) === group.id);
    const visible = activeTab === group.tabId;
    const controls = group.id === 'optimizer'
      ? renderOptimizerModes(groupModules) + (callModule(moduleById.get('optimizer-hard'), 'renderControls', ctx) || '')
      : groupModules.map(renderModuleItem).join('');
    const master = group.enabledKey ? renderCheckboxRow({
      id: group.id + '-enabled', title: group.title,
      description: group.id === 'optimizer' ? 'Keep long conversations responsive.' : 'Choose which interface elements to hide.',
      key: group.enabledKey, extra: `data-sl-group-toggle="${group.id}" data-sl-setting-master`,
      card: false, heading: 'h2'
    }) : '';
    const standalone = ['response-recovery', 'optimizer', 'cleaner'].includes(group.id);
    const sectionLabel = group.id === 'response-recovery' ? 'sl-label-response-recovery'
      : group.enabledKey ? 'sl-label-' + group.id + '-enabled' : 'sl-section-' + group.id;
    const fields = group.enabledKey
      ? `<fieldset class="sl-setting-dependent" data-sl-dependent="${group.enabledKey}" ${state[group.enabledKey] ? '' : 'disabled'}><legend class="sl-sr-only">${html(group.title)} options</legend>${controls}</fieldset>`
      : controls;
    return `
      <section class="sl-settings-section" data-sl-tab-content="${group.tabId}" data-sl-section="${group.id}" aria-labelledby="${sectionLabel}" ${visible ? '' : 'hidden'}>
        ${standalone ? '' : `<header class="${group.id === 'modules' ? 'sl-sr-only' : 'sl-settings-section-header'}"><h2 id="sl-section-${group.id}">${html(group.title)}</h2></header>`}
        <div class="${group.id === 'modules' ? 'sl-settings-tools' : 'sl-settings-list'} ${group.id === 'optimizer' ? 'sl-optimizer-card' : ''}">
          ${master}${fields}
        </div>
        ${group.showTurnCounter ? `<p class="sl-setting-note"><span data-sl-live="turn-count">${getTurnCount()}</span> turns currently rendered. Saved chats stay in Google AI Studio.</p>` : ''}
      </section>
    `;
  }

  function renderModuleItem(module: any) {
    const description = SETTING_HELP[module.id] || (module.details || []).map((detail: any) => detail.text).join(' ') || module.subtitle || '';
    const title = SETTING_TITLES[module.id] || module.title;
    if (module.stateKey) {
      const row = renderCheckboxRow({
      id: module.id, title, description, key: module.stateKey,
      extra: `data-sl-module-id="${html(module.id)}"`, moduleId: module.id,
      heading: module.id === 'response-recovery' ? 'h2' : '', card: false
      });
      const controls = callModule(module, 'renderControls', ctx) || '';
      return row + controls;
    }
    return `<div class="sl-setting-tool ${module.id === 'chat-export' ? 'sl-setting-export' : ''}" data-sl-module-item="${html(module.id)}" data-sl-search-item data-sl-search="${html(module.title + ' ' + title + ' ' + description)}">
      <div class="sl-setting-copy"><h3 class="sl-setting-label" id="sl-setting-${html(module.id)}">${html(title)}</h3><p class="${module.id === 'default-profile' ? 'sl-sr-only' : 'sl-setting-help'}" id="sl-help-${html(module.id)}">${html(description)}</p></div>
      ${callModule(module, 'renderControls', ctx) || ''}
    </div>`;
  }

  function renderCheckboxRow({ id, title, description, key, extra = '', moduleId = '', card = true, heading = '' }: {
    id: string; title: string; description: string; key: string; extra?: string; moduleId?: string; card?: boolean; heading?: string;
  }) {
    const caption = heading
      ? `<${heading} class="sl-setting-label"><label id="sl-label-${html(id)}" for="sl-control-${html(id)}">${html(title)}</label></${heading}>`
      : `<label class="sl-setting-label" id="sl-label-${html(id)}" for="sl-control-${html(id)}">${html(title)}</label>`;
    return `<div class="sl-setting-row ${card ? 'sl-settings-card' : ''}" data-sl-search-item ${moduleId ? `data-sl-module-item="${html(moduleId)}"` : ''} data-sl-search="${html(title + ' ' + description)}">
      <div class="sl-setting-copy">${caption}<p class="sl-setting-help" id="sl-help-${html(id)}">${html(description)}</p></div>
      <div class="sl-setting-control"><span class="sl-setting-checkbox-hit"><input type="checkbox" role="switch" class="sl-setting-checkbox" id="sl-control-${html(id)}" data-sl-state-key="${html(key)}" ${extra} aria-labelledby="sl-label-${html(id)}" aria-describedby="sl-help-${html(id)}" ${state[key] ? 'checked' : ''}></span></div>
    </div>`;
  }

  function renderOptimizerModes(choices: any[]) {
    return `<fieldset class="sl-setting-fieldset" data-sl-search-item data-sl-search="Optimization strategy buffered safe physical aggressive cleanup ${html(choices.map(choice => SETTING_HELP[choice.id] || '').join(' '))}" aria-describedby="sl-optimizer-mode-help">
      <legend class="sl-setting-label">Older turns</legend>
      <p class="sl-sr-only" id="sl-optimizer-mode-help">Choose how older rendered turns are handled.</p>
      <div class="sl-setting-radio-options">${choices.map(choice => `<label class="sl-setting-radio-option" for="sl-control-${html(choice.id)}"><input type="radio" id="sl-control-${html(choice.id)}" name="sl-optimizer-mode" value="${html(choice.modeValue)}" data-sl-state-key="${html(choice.modeKey)}" data-sl-module-id="${html(choice.id)}" aria-labelledby="sl-label-${html(choice.id)}" aria-describedby="sl-help-${html(choice.id)}" ${state[choice.modeKey] === choice.modeValue ? 'checked' : ''}><span class="sl-setting-copy"><span class="sl-setting-label" id="sl-label-${html(choice.id)}">${html(SETTING_TITLES[choice.id] || choice.title)}</span><span class="sl-setting-help" id="sl-help-${html(choice.id)}">${html(SETTING_HELP[choice.id] || choice.subtitle)}</span></span></label>`).join('')}</div>
    </fieldset>`;
  }

  function renderIcon(name: string, variant?: string) {
    const icon = ICONS[name] || ICONS.check;
    return `
      <span class="sl-icon-wrap sl-icon-wrap--${html(variant || 'detail')}" aria-hidden="true">
        <svg class="sl-icon" viewBox="0 0 24 24" focusable="false">
          ${icon}
        </svg>
      </span>
    `;
  }

  function renderInfoTab() {
    return `
      <section class="sl-settings-page sl-settings-info" data-sl-tab-content="info" aria-label="About Studio.lab" ${activeTab === 'info' ? '' : 'hidden'}>
        <section class="sl-info-overview sl-settings-list" aria-label="Extension status and updates">
          <div class="sl-setting-row sl-health-card"><span class="sl-health-mark" aria-hidden="true"></span><div class="sl-setting-copy"><h3 class="sl-setting-label" data-sl-diag-badge>Checking compatibility</h3><p class="sl-setting-help sl-health-subtitle">Review the extension's status on this page.</p></div></div>
          <div class="sl-setting-row"><div class="sl-setting-copy"><h3 class="sl-setting-label">Version ${html(VERSION)}</h3><p class="sl-setting-help" data-sl-update-status>Not checked yet</p></div><div class="sl-setting-actions"><button type="button" class="sl-settings-button primary" data-sl-check-updates>Check for updates</button><a class="sl-settings-button" data-sl-release-link target="_blank" rel="noopener noreferrer" hidden>View release<span class="sl-sr-only"> (opens a new tab)</span></a></div></div>
        </section>
        <section class="sl-info-diagnostics sl-settings-list" aria-labelledby="sl-info-diagnostics">
          <div class="sl-setting-row"><div class="sl-setting-copy"><h2 class="sl-setting-label" id="sl-info-diagnostics">Diagnostics</h2><p class="sl-setting-help">Review live hook status or copy a compatibility report for a bug report.</p></div><button type="button" class="sl-settings-button" data-sl-copy-diagnostics>Copy report</button></div>
          <div class="sl-setting-row sl-hook-summary-row"><div class="sl-setting-copy"><span class="sl-setting-label">Live compatibility hooks</span><p class="sl-setting-help" data-sl-gais-build>Build: checking…</p><div class="sl-hook-list" data-sl-hook-list></div></div></div>
          <details class="sl-info-expand"><summary><span class="sl-setting-copy"><span class="sl-setting-label">View report</span><span class="sl-setting-help">Technical details for troubleshooting.</span></span>${renderIcon('chevron_down', 'plain')}</summary><div class="sl-info-expand-content"><p class="sl-setting-help">Chat messages, prompts, email addresses, and credentials are excluded.</p><pre class="sl-diagnostics-snapshot" data-sl-diagnostics role="region" tabindex="0" aria-label="Diagnostic report"></pre></div></details>
        </section>
        <section class="sl-info-links sl-settings-list" aria-label="Project and community">
          <a class="sl-setting-row sl-settings-search-link" href="https://github.com/dorimommy/Studio.lab" target="_blank" rel="noopener noreferrer"><span class="sl-info-link-icon">${renderIcon('science', 'plain')}</span><span class="sl-setting-copy"><span class="sl-setting-label">Project on GitHub</span><span class="sl-setting-help">Source code, releases, and bug reports.<span class="sl-sr-only"> Opens a new tab.</span></span></span>${renderIcon('arrow_outward', 'plain')}</a>
          <a class="sl-setting-row sl-settings-search-link" href="https://reddit.com/r/GoogleAIStudio/" target="_blank" rel="noopener noreferrer"><span class="sl-info-link-icon">${renderIcon('person', 'plain')}</span><span class="sl-setting-copy"><span class="sl-setting-label">Google AI Studio community</span><span class="sl-setting-help">Discussions on Reddit.<span class="sl-sr-only"> Opens a new tab.</span></span></span>${renderIcon('arrow_outward', 'plain')}</a>
        </section>
        <details class="sl-info-privacy sl-info-expand"><summary><span class="sl-setting-copy"><span class="sl-setting-label">Data and privacy</span><span class="sl-setting-help">Storage, sync, and connected services.</span></span>${renderIcon('chevron_down', 'plain')}</summary><div class="sl-info-expand-content"><p>Preferences stay in this browser. Optional Account sync backs up selected settings; chats, drafts, instructions, profiles, and credentials are excluded.</p><p>GitHub provides update checks. Supabase stores account settings and your theme and prompt library. You choose what to publish in Market. No analytics are collected.</p></div></details>
      </section>
    `;
  }

  function bindModalEvents() {
    bindThemeTabEvents(modalEl?.querySelector('[data-sl-tab-content="theme"]'));
    if (!modalEl) return;
    let navOwnsFocus = false;
    modalEl.addEventListener('focusin', event => {
      navOwnsFocus = !!modalEl?.querySelector('.sl-settings-nav')?.contains(event.target as Node | null);
    });
    modalEl.addEventListener('pointerdown', event => {
      modalEl?.querySelector('.sl-search-container')?.removeAttribute('data-sl-keyboard-focus');
      if (!modalEl?.querySelector('.sl-settings-nav')?.contains(event.target as Node | null)) navOwnsFocus = false;
    }, true);
    modalEl.addEventListener('keydown', event => {
      if (event.key === 'Tab') modalEl?.querySelector('.sl-search-container')?.setAttribute('data-sl-keyboard-focus', '');
    }, true);

    const closeButton = modalEl.querySelector('[data-sl-close]');
    if (closeButton) closeButton.addEventListener('click', closeModal);
    modalEl.querySelector('[data-sl-search-form]')?.addEventListener('submit', event => {
      event.preventDefault();
      if (!searchQuery.trim()) return;
      closeSettingsMenu(false);
      (activeTab === 'market' ? modalEl?.querySelector<HTMLElement>('[data-sl-catalog-frame="market"]')
        : modalEl?.querySelector<HTMLElement>('[data-sl-search-result]') || modalEl?.querySelector<HTMLElement>('[data-sl-settings-title]'))?.focus({ preventScroll: true });
    });
    modalEl.querySelector('[data-sl-settings-menu]')?.addEventListener('click', openSettingsMenu);
    modalEl.querySelector('[data-sl-settings-menu-close]')?.addEventListener('click', () => closeSettingsMenu());
    const settingsMenu = modalEl.querySelector<HTMLDialogElement>('.sl-settings-mobile-menu');
    settingsMenu?.addEventListener('keydown', handleSettingsMenuKey);
    settingsMenu?.addEventListener('cancel', event => { event.preventDefault(); closeSettingsMenu(); });
    settingsMenu?.addEventListener('close', () => finishSettingsMenu(true));
    settingsMenu?.addEventListener('click', event => {
      if (event.target !== settingsMenu) return;
      const bounds = settingsMenu.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeSettingsMenu();
    });
    modalScope?.listen(window, 'resize', () => {
      if (window.innerWidth > 760 && isSettingsMenuOpen()) {
        closeSettingsMenu(false);
        modalEl?.querySelector<HTMLElement>('.sl-settings-nav [aria-current="page"]')?.focus({ preventScroll: true });
      } else if (window.innerWidth <= 760 && !isSettingsMenuOpen() &&
        (modalEl?.querySelector('.sl-settings-nav')?.contains(document.activeElement) ||
          (navOwnsFocus && document.activeElement === document.body))) {
        modalEl?.querySelector<HTMLElement>('[data-sl-settings-menu]')?.focus({ preventScroll: true });
      }
    });

    modalEl.querySelectorAll<HTMLElement>('[data-sl-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        if (button.dataset.slTab) selectTab(button.dataset.slTab);
      });
      button.addEventListener('keydown', event => {
        const arrows = ['ArrowUp', 'ArrowDown'];
        if (![...arrows, 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = TABS.findIndex(tab => tab.id === button.dataset.slTab);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1
          : (index + (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1) + TABS.length) % TABS.length;
        modalEl?.querySelector<HTMLElement>(`[data-sl-tab="${TABS[next].id}"]`)?.focus();
      });
    });
    modalEl.querySelectorAll<HTMLElement>('[data-sl-open-tab]').forEach(button => {
      button.addEventListener('click', () => { if (button.dataset.slOpenTab) selectTab(button.dataset.slOpenTab); });
    });
    modalEl.querySelector('[data-sl-retry-native]')?.addEventListener('click', () => {
      closeModal();
      openModal('native');
    });
    updateNativeAvailability();

    const searchInput = modalEl.querySelector<HTMLInputElement>('[data-sl-search-input]');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        const clearButton = modalEl?.querySelector<HTMLButtonElement>('[data-sl-search-clear]');
        if (clearButton) {
          clearButton.classList.toggle('visible', !!searchQuery);
          clearButton.disabled = !searchQuery;
        }
        applySearchFilter();
        // The small-screen drawer is navigation; selecting a result closes it.
        // Keep it open during typing so the query never loses focus.
      });
      searchInput.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !searchQuery) return;
        event.preventDefault();
        event.stopPropagation();
        clearSearchQuery();
      });
    }

    const clearSearch = modalEl.querySelector('[data-sl-search-clear]');
    if (clearSearch) {
      clearSearch.addEventListener('click', () => {
        clearSearchQuery();
      });
    }

    modalEl.querySelectorAll<HTMLInputElement>('[data-sl-state-key]').forEach(control => {
      control.addEventListener('change', () => handleSettingChange(control));
    });

    modules.forEach((module) => {
      const dispose = callModule(module, 'bindControls', modalEl, ctx);
      if (typeof dispose === 'function' && modalScope) modalScope.add(dispose);
    });

    const accountFrame = modalEl.querySelector<HTMLIFrameElement>('[data-sl-account-frame]');
    const catalogFrames = [...modalEl.querySelectorAll<HTMLIFrameElement>('[data-sl-catalog-frame]')];
    modalEl.querySelectorAll('[data-sl-private-frame-retry]').forEach(button => {
      modalScope?.listen(button, 'click', () => {
        const page = button.closest<HTMLElement>('[data-sl-tab-content]');
        if (page?.dataset.slTabContent !== activeTab) return;
        const frame = page.querySelector<HTMLIFrameElement>('iframe');
        if (!frame || readyAccountFrames.has(frame) || readyCatalogFrames.has(frame)) return;
        const loading = privateFrameLoads.get(frame);
        if (loading) { loading.cancel?.(); loading.cancel = null; loading.failed = false; }
        if (frame.dataset.src) frame.setAttribute('src', frame.dataset.src);
        updatePrivateFrameLoading();
        privateFrameStatus(frame)?.focus({ preventScroll: true });
      });
    });
    if (catalogFrames.length && modalScope) {
      const origin = new URL(chrome.runtime.getURL('account/catalog.html')).origin;
      modalScope.listen(window, 'message', (event: MessageEvent) => {
        if (!event.isTrusted || event.origin !== origin || event.data?.type !== 'slCatalogUi') return;
        const frame = catalogFrames.find(item => (item.dataset.slCatalogFrame === activeTab || event.data.action === 'resize') && event.source === item.contentWindow);
        if (!frame) return;
        const action = event.data.action;
        if (action === 'preview-theme') { startThemePreview(frame, event.data); return; }
        if (themePreview) return;
        if (isSettingsMenuOpen() && ['close', 'focus-next', 'focus-previous', 'open-account'].includes(action)) {
          if (action === 'close') closeSettingsMenu();
          return;
        }
        if (action === 'resize') {
          const height = event.data.height;
          if (!Number.isInteger(height) || height < 1 || height > 10000) return;
          readyCatalogFrames.add(frame);
          markPrivateFrameReady(frame);
          frame.style.height = height + 'px';
          sendCatalogViewport();
          sendCatalogSearch();
        } else if (action === 'dialog-open' || action === 'dialog-close') {
          setPrivateDialogSpace(frame, action === 'dialog-open');
          sendCatalogViewport();
        }
        else if (action === 'close') closeModal();
        else if (action === 'open-account') selectTab('account');
        else if (action === 'focus-next' || action === 'focus-previous') {
          const controls = getModalFocusables(), index = controls.indexOf(frame);
          if (index < 0) return;
          const step = action === 'focus-next' ? 1 : -1;
          controls[(index + step + controls.length) % controls.length]?.focus();
        }
      });
      catalogFrames.forEach(frame => modalScope.listen(frame, 'load', sendCatalogViewport));
      modalScope.add(observe(document.body, { attributes: true, attributeFilter: ['class'] }, updateAccountFrame));
      modalScope.listen(modalEl.querySelector('.sl-dialog-body'), 'scroll', sendCatalogViewport, { passive: true });
      modalScope.listen(window, 'resize', sendCatalogViewport);
    }
    if (accountFrame && modalScope) {
      const accountOrigin = new URL(chrome.runtime.getURL('account/account.html')).origin;
      modalScope.listen(window, 'message', (event: MessageEvent) => {
        if (!event.isTrusted || event.source !== accountFrame.contentWindow || event.origin !== accountOrigin || event.data?.type !== 'slAccountUi' ||
            activeTab !== 'account' && event.data.action !== 'resize') return;
        if (isSettingsMenuOpen() && ['close', 'focus-next', 'focus-previous'].includes(event.data.action)) {
          if (event.data.action === 'close') closeSettingsMenu();
          return;
        }
        if (event.data.action === 'close') closeModal();
        else if (event.data.action === 'open-market') {
          pendingOwnCreations = true;
          selectTab('market');
          sendCatalogViewport();
        }
        else if (event.data.action === 'resize') {
          const height = event.data.height;
          if (!Number.isInteger(height) || height < 1 || height > 10000) return;
          readyAccountFrames.add(accountFrame);
          markPrivateFrameReady(accountFrame);
          accountFrame.style.height = height + 'px';
          sendAccountViewport();
        } else if (event.data.action === 'dialog-open' || event.data.action === 'dialog-close') {
          setPrivateDialogSpace(accountFrame, event.data.action === 'dialog-open');
          sendAccountViewport();
        }
        else if (event.data.action === 'focus-next' || event.data.action === 'focus-previous') {
          const focusable = getModalFocusables();
          const index = focusable.indexOf(accountFrame);
          if (index < 0) return;
          const step = event.data.action === 'focus-next' ? 1 : -1;
          focusable[(index + step + focusable.length) % focusable.length]?.focus();
        }
      });
      modalScope.add(observe(document.body, { attributes: true, attributeFilter: ['class'] }, updateAccountFrame));
      modalScope.listen(accountFrame, 'load', sendAccountViewport);
      modalScope.listen(modalEl.querySelector('.sl-dialog-body'), 'scroll', sendAccountViewport, { passive: true });
      modalScope.listen(window, 'resize', () => {
        scrollActiveTabIntoView();
        sendAccountViewport();
      });
      const viewportObserver = new ResizeObserver(sendAccountViewport);
      const dialogBody = modalEl.querySelector('.sl-dialog-body');
      if (dialogBody) viewportObserver.observe(dialogBody);
      modalScope.add(() => viewportObserver.disconnect());
    }

    const copyBtn = modalEl.querySelector('[data-sl-copy-diagnostics]');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try {
          const diag = getDiagnostics();
          await navigator.clipboard.writeText(JSON.stringify(diag, null, 2));
          announceSettings('Diagnostic report copied to the clipboard.');
        } catch (_) {
          announceSettings('The diagnostic report could not be copied. Check clipboard permissions.', true);
        }
      });
    }

    const checkUpdatesBtn = modalEl.querySelector('[data-sl-check-updates]');
    if (checkUpdatesBtn) checkUpdatesBtn.addEventListener('click', async () => {
      announceSettings('Checking for updates…');
      await checkUpdates(true);
      announceSettings(modalEl?.querySelector('[data-sl-update-status]')?.textContent || 'Update check complete.', !updateStatus?.ok);
    });

    updateModalState();
    updateTabs();
    applySearchFilter();
  }

  function clearSearchQuery() {
    searchQuery = '';
    const input = modalEl?.querySelector<HTMLInputElement>('[data-sl-search-input]');
    if (input) input.value = '';
    const clear = modalEl?.querySelector<HTMLButtonElement>('[data-sl-search-clear]');
    if (clear) { clear.classList.remove('visible'); clear.disabled = true; }
    applySearchFilter();
    input?.focus({ preventScroll: true });
  }

  function handleSettingChange(control: HTMLInputElement) {
    const key = control.dataset.slStateKey;
    const known = GROUPS.some(group => group.enabledKey === key) || modules.some(module => module.stateKey === key || module.modeKey === key);
    if (!key || !known || control.matches(':disabled')) return;
    if (control.type === 'checkbox') setState({ [key]: control.checked });
    else if (control.type === 'radio' && control.checked && ['smart', 'hard'].includes(control.value)) setState({ [key]: control.value });
  }

  function isModuleEnabled(module: any) {
    if (!module) return false;
    if (module.enabledKey && !state[module.enabledKey]) return false;
    if (module.stateKey) return !!state[module.stateKey];
    if (module.modeKey) return state[module.modeKey] === module.modeValue;
    return true;
  }

  function updateModalState() {
    if (!modalEl) return;

    modalEl.querySelectorAll<HTMLInputElement>('[data-sl-state-key]').forEach(control => {
      const key = control.dataset.slStateKey;
      const value = key ? state[key] : undefined;
      control.checked = control.type === 'radio' ? value === control.value : !!value;
    });
    modalEl.querySelectorAll<HTMLFieldSetElement>('[data-sl-dependent]').forEach(fieldset => {
      const key = fieldset.dataset.slDependent;
      fieldset.disabled = !(key && state[key]);
    });
    modalEl.querySelectorAll<HTMLElement>('[data-sl-optimizer-help]').forEach(help => {
      help.hidden = help.dataset.slOptimizerHelp !== state.optimizerMode;
    });
    refreshLiveStats();
    refreshDiagnostics();
    applySearchFilter(false);
  }

  function updateTabs() {
    if (!modalEl) return;
    const current = activeTab === 'search' ? browseTab : activeTab;
    modalEl.querySelectorAll<HTMLElement>('[data-sl-tab]').forEach(button => {
      const selected = button.dataset.slTab === current;
      button.classList.toggle('active', selected);
      if (selected) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    modalEl.querySelectorAll<HTMLElement>('[data-sl-tab-content]').forEach(content => {
      const page = content.dataset.slTabContent;
      content.hidden = page !== activeTab;
    });
    const shell = modalEl.querySelector('.sl-dialog');
    shell?.classList.toggle('sl-settings-home', activeTab === 'home');
    shell?.classList.toggle('sl-search-active', activeTab === 'search');
    shell?.classList.toggle('sl-native-active', activeTab === 'native');
    const heading = modalEl.querySelector<HTMLElement>('.sl-settings-main-heading');
    if (heading) heading.hidden = ['home', 'account', 'info', 'market'].includes(activeTab);
    const home = modalEl.querySelector<HTMLElement>('[data-sl-home-intro]');
    if (home) home.hidden = activeTab !== 'home';
    const tab = TABS.find(item => item.id === activeTab);
    const searchInput = modalEl.querySelector<HTMLInputElement>('[data-sl-search-input]');
    if (searchInput) {
      const label = current === 'market' ? 'Search themes and prompts' : 'Search settings';
      searchInput.placeholder = current === 'market' ? 'Search Market' : label;
      searchInput.setAttribute('aria-label', label);
      searchInput.maxLength = current === 'market' ? 100 : 256;
    }
    const title = modalEl.querySelector('[data-sl-settings-title]');
    const description = modalEl.querySelector('[data-sl-settings-description]');
    if (title) title.textContent = tab?.label || 'Search results';
    if (description) description.textContent = tab?.description || 'Search across Google AI Studio and Studio.lab.';
    updateAccountFrame();
    updatePrivateFrameLoading();
  }

  function scrollActiveTabIntoView() {
    const button = modalEl?.querySelector('[data-sl-tab].active');
    if (button && isSettingsMenuOpen()) button.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }

  function applySearchFilter(announce = true) {
    if (!modalEl) return;
    const query = normalizeSearch(searchQuery).slice(0, 256);
    if (browseTab === 'market') {
      activeTab = 'market';
      updateTabs();
      sendCatalogSearch();
      const show = modalEl.querySelector<HTMLElement>('[data-sl-search-show]');
      if (show) { show.hidden = !query; show.textContent = 'Show Market'; }
      return;
    }
    activeTab = query ? 'search' : browseTab;
    updateTabs();
    nativeSettings?.filter('');
    const tokens = query.split(' ').filter(Boolean);
    const matches = query ? settingsSearchIndex().map(entry => {
      const title = normalizeSearch(entry.title), words = normalizeSearch(entry.words);
      const score = tokens.every(token => words.includes(token))
        ? (title === query ? 100 : title.startsWith(query) ? 80 : title.includes(query) ? 60 : 20) : 0;
      return { ...entry, score };
    }).filter(entry => entry.score).sort((a, b) => b.score - a.score || a.order - b.order) : [];
    const count = matches.length;
    renderSearchResults(matches);
    const show = modalEl.querySelector<HTMLElement>('[data-sl-search-show]');
    if (show) { show.hidden = !query; show.textContent = `Show ${count} ${count === 1 ? 'result' : 'results'}`; }
    const empty = modalEl.querySelector<HTMLElement>('[data-sl-search-empty]');
    if (empty) empty.hidden = !query || count > 0;
    if (query) {
      const description = modalEl.querySelector('[data-sl-settings-description]');
      if (description) description.textContent = `${count} ${count === 1 ? 'result' : 'results'} for “${searchQuery.trim().slice(0, 256)}”.`;
    }
    if (announce) {
      clearTimeout(searchAnnouncementTimer);
      const status = modalEl.querySelector('[data-sl-search-status]');
      const message = query ? `${count} ${count === 1 ? 'result' : 'results'} found.`
        : status?.textContent ? 'Search cleared. All settings in this section are shown.' : '';
      searchAnnouncementTimer = setTimeout(() => {
        if (status?.isConnected && status.textContent !== message) status.textContent = message;
      }, 350);
    }
  }

  function normalizeSearch(value: unknown) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[\s\u200b]+/g, ' ').trim();
  }

  function settingsSearchIndex(): SearchEntry[] {
    if (!modalEl) return [];
    const entries: SearchEntry[] = [], seen = new Set<string>();
    const aliases: Record<string, string> = {
      'response-recovery': 'recovery interrupted', optimizer: 'optimizer optimization turns chat',
      'optimizer-hard': 'automatic manual turn limit keep turns',
      'modern-web-chat': 'layout appearance chat',
      'chat-export': 'download conversation markdown json export',
      'default-profile': 'model system prompt instruction default profile defaults',
      'draft-saver': 'draft save', 'word-counter': 'words characters counter',
      'text-formatter': 'markdown formatting', 'telemetry-blocker': 'privacy analytics'
    };
    const add = (tab: string | undefined, title: string | undefined, help: string, target: HTMLElement | null, words = '') => {
      if (!title || !tab) return;
      const key = `${tab}:${title}`;
      if (seen.has(key)) return;
      seen.add(key);
      entries.push({ key, tab, title, help, target, words: `${title} ${help} ${words}`, order: entries.length });
    };
    for (const item of modalEl.querySelectorAll<HTMLElement>('[data-sl-search-item], [data-sl-section] .sl-setting-row')) {
      const section = item.closest<HTMLElement>('[data-sl-section]');
      if (!section) continue;
      const label = item.querySelector('.sl-setting-label, legend, label, summary');
      if (label?.closest('[data-sl-search-item], .sl-setting-row') !== item) continue;
      let hidden = false;
      for (let parent: HTMLElement | null = item; parent && parent !== section; parent = parent.parentElement) {
        if (parent.hidden) { hidden = true; break; }
      }
      if (hidden) continue;
      const title = label?.textContent?.trim();
      const helpNode = [...item.querySelectorAll('.sl-setting-help, .sl-sr-only')]
        .find(node => node.closest('[data-sl-search-item], .sl-setting-row') === item);
      const help = helpNode?.textContent?.trim() || '';
      const module = item.dataset.slModuleItem || section.dataset.slSection || '';
      add(section.dataset.slTabContent, title, help, item,
        `${item.dataset.slSearch || ''} ${aliases[module] || ''} ${section.dataset.slSection} Studio.lab`);
    }
    for (const control of modalEl.querySelectorAll<HTMLElement>('[data-sl-section] .sl-setting-tool-fields button, [data-sl-section] .sl-setting-tool-fields select')) {
      const section = control.closest<HTMLElement>('[data-sl-section]');
      const explicitLabel = control.id ? modalEl.querySelector(`label[for="${cssEscape(control.id)}"]`) : null;
      const title = explicitLabel?.textContent?.trim() || control.getAttribute('aria-label') ||
        (control.tagName === 'BUTTON' ? (control.textContent || '').trim() : '');
      const module = control.closest<HTMLElement>('[data-sl-module-item]')?.dataset.slModuleItem || '';
      add(section?.dataset.slTabContent, title, SETTING_HELP[module] || '', control, aliases[module] || '');
    }
    for (const item of modalEl.querySelectorAll<HTMLElement>('.sl-native-setting-row')) {
      const title = item.querySelector('.setting-label, .title, label')?.textContent?.trim();
      const help = item.querySelector('.setting-description')?.textContent?.trim() || '';
      add('native', title, help, item, 'Google AI Studio GAIS ' +
        (/theme/i.test(title || '') ? 'appearance light dark system' :
          /submit/i.test(title || '') ? 'shortcut enter keyboard' :
            /autocomplete/i.test(title || '') ? 'completion text' :
              /notification/i.test(title || '') ? '' : /microphone/i.test(title || '') ? '' : ''));
    }
    // Private-frame contents and account identity never become host-page search data.
    for (const tab of TABS.filter(tab => ['market', 'account', 'info', 'native'].includes(tab.id))) {
      const words = tab.id === 'market' ? 'theme themes colors create library install download community system prompts instructions'
        : tab.id === 'account' ? 'Google sign in sync cloud backup security sign out delete account'
          : tab.id === 'info' ? 'version diagnostics privacy updates' : 'GAIS Google preferences';
      add(tab.id, tab.label, tab.description, null, words);
    }
    return entries;
  }

  function renderSearchResults(entries: SearchEntry[]) {
    const list = modalEl?.querySelector('[data-sl-search-results]');
    if (!list) return;
    const signature = JSON.stringify(entries.map(entry => [entry.key, entry.help]));
    if (signature === searchResultsSignature) return;
    searchResultsSignature = signature;
    const focusedKey = (document.activeElement as HTMLElement | null)?.dataset?.slSearchResult;
    list.replaceChildren();
    for (const entry of entries) {
      const li = el('<li></li>');
      const button = el('<button type="button" class="sl-settings-result"></button>');
      const page = TABS.find(tab => tab.id === entry.tab)?.label || 'Studio.lab';
      button.dataset.slSearchResult = entry.key;
      button.dataset.slSearchDestination = entry.tab;
      button.innerHTML = `<span class="sl-setting-copy"><span class="sl-setting-result-page">${html(page)}</span><span class="sl-setting-label">${html(entry.title)}</span>${entry.help ? `<span class="sl-setting-help">${html(entry.help)}</span>` : ''}</span>${renderIcon('arrow_outward', 'plain')}`;
      button.addEventListener('click', () => openSearchResult(entry));
      li.appendChild(button); list.appendChild(li);
      if (entry.key === focusedKey) button.focus({ preventScroll: true });
    }
  }

  function openSearchResult(entry: SearchEntry) {
    selectTab(entry.tab, !entry.target);
    if (!entry.target?.isConnected) return;
    for (let ancestor = entry.target.parentElement; ancestor && ancestor !== modalEl; ancestor = ancestor.parentElement) {
      if (ancestor.tagName === 'DETAILS') (ancestor as HTMLDetailsElement).open = true;
    }
    const controls = entry.target.matches('button, input, select, textarea') ? [entry.target]
      : [...entry.target.querySelectorAll<HTMLElement>('button, input, select, textarea, summary, [tabindex="0"]')];
    const control = controls.find(node => !node.matches(':disabled') && !node.closest('[hidden]') && node.getClientRects().length);
    const master = entry.target.closest('[data-sl-section]')?.querySelector<HTMLElement>('[data-sl-setting-master]');
    const automaticLimit = entry.target.querySelector('[data-sl-keep-number]')?.matches(':disabled')
      ? entry.target.closest('[data-sl-controls-for]')?.querySelector<HTMLElement>('[data-sl-auto-keep]:not(:disabled)') : null;
    const focus = control || (entry.target.closest('fieldset:disabled') ? master : null) || automaticLimit || entry.target;
    if (focus === entry.target) focus.tabIndex = -1;
    entry.target.scrollIntoView({ block: 'center', behavior: 'auto' });
    focus.focus({ preventScroll: true });
    if (focus === master && !control) announceSettings('Enable this group to change its options.');
    else if (focus === automaticLimit && !control) announceSettings('Turn off the automatic limit to choose how many turns to keep.');
  }

  function startLiveStats() {
    stopLiveStats();
    liveStatsInterval = setInterval(refreshLiveStats, 2000);
    refreshLiveStats();
  }

  function stopLiveStats() {
    if (!liveStatsInterval) return;
    clearInterval(liveStatsInterval);
    liveStatsInterval = null;
  }

  function refreshLiveStats() {
    if (!modalEl) return;

    const count = getTurnCount();
    modalEl.querySelectorAll('[data-sl-live="turn-count"]').forEach((element) => {
      element.textContent = String(count);
    });

    modules.forEach((module) => {
      callModule(module, 'updateControls', modalEl, ctx);
    });
  }

  function getTurnCount() {
    const sel = (window.StudioLab && window.StudioLab.SELECTORS) 
      ? window.StudioLab.SELECTORS.CHAT_TURN 
      : 'ms-chat-turn';
    return $$(sel).filter((turn: Element) => !turn.hasAttribute('data-sl-buffered-turn')).length;
  }

  function getDiagnostics() {
    const ngVersion = $('[ng-version]')?.getAttribute('ng-version') ||
                      $('app-root')?.getAttribute('ng-version') ||
                      'Not detected';

    const criticalSelectors = {
      promptTextarea: 'ms-prompt-box textarea',
      promptBox: 'ms-prompt-box',
      runSettings: 'ms-prompt-run-settings, ms-run-settings',
      modelSelector: 'ms-model-selector',
      thinkingSelector: 'ms-thinking-level-setting, mat-select[aria-label*="Thinking" i]',
      settingsMenu: 'ms-settings-menu button[data-test-id="settings-menu"], ms-settings-menu button[aria-label="Settings"]',
      chatSession: 'ms-chat-session, ms-zero-state',
      chatTurns: 'ms-chat-turn',
      stopButton: 'ms-run-button button.stop, [data-test-id="stop-button"]',
      systemInstructions: 'ms-system-instructions, ms-system-instructions-panel, textarea[aria-label*="System instructions" i]'
    };

    const isZeroState = $$('ms-zero-state').length > 0;
    const domCheck: Record<string, { selector: string; found: boolean; count: number }> = {};
    let missingCount = 0;
    for (const [name, sel] of Object.entries(criticalSelectors)) {
      const foundNodes = $$(sel);
      domCheck[name] = {
        selector: sel,
        found: foundNodes.length > 0,
        count: foundNodes.length
      };
      if (foundNodes.length === 0 && name !== 'stopButton' && !(isZeroState && name === 'chatTurns')) {
        missingCount++;
      }
    }

    const parsedRoute = parseGaisRoute(location.pathname);
    const main = mainDiagnostics;
    let detectedBuildId: string | null = typeof main?.buildId === 'string' ? main.buildId : null;
    if (!detectedBuildId) {
      for (const script of $$('script[src*="boq-makersuite"]')) {
        const m = (script as HTMLScriptElement).src?.match?.(/k=boq-makersuite\.MakerSuite\.[^/]+/);
        if (m) { detectedBuildId = m[0].replace('k=boq-makersuite.MakerSuite.', ''); break; }
      }
    }
    const initStatus = main?.initialChatRenderStatus || 'unavailable';
    const progStatus = main?.progressiveChatRenderStatus || 'unavailable';
    const runSettingsReady = !!main?.runSettingsReady;
    const lviewAvailable = !!main?.lviewMapAvailable;
    const hooks = [
      {
        id: 'native-settings',
        label: 'Native Settings dialog',
        state: nativeSettings?.getHost?.() ? 'active' : (domCheck.settingsMenu?.found ? 'fallback' : 'error'),
        detail: nativeSettings?.getHost?.() ? 'Adopted' : (domCheck.settingsMenu?.found ? 'Ready (opens on demand)' : 'Trigger missing')
      },
      {
        id: 'run-settings-api',
        label: 'DynamicStudioAPI',
        state: runSettingsReady ? 'active' : (lviewAvailable ? 'fallback' : (main ? 'error' : 'fallback')),
        detail: runSettingsReady ? 'Signals connected' : (lviewAvailable ? 'Waiting for run settings' : (main ? 'LView map unavailable' : 'Checking…'))
      },
      {
        id: 'initial-chat-render',
        label: 'Height-read optimizer',
        state: initStatus === 'active' ? 'active' : 'fallback',
        detail: initStatus === 'active' ? 'Active' : (initStatus === 'waiting' ? 'Waiting' : 'Native ResizeObserver')
      },
      {
        id: 'progressive-chat-render',
        label: 'Fast chat opening hook',
        state: progStatus === 'active' ? 'active' : 'fallback',
        detail: progStatus === 'active' ? 'Active' : (progStatus === 'waiting' ? 'Waiting' : 'Native fallback')
      },
      {
        id: 'telemetry-rules',
        label: 'Telemetry rules',
        state: !telemetryStatus ? 'fallback' : (telemetryStatus.ok && telemetryStatus.enabled ? 'active' : 'error'),
        detail: !telemetryStatus ? 'Checking…' : (telemetryStatus.ok ? (telemetryStatus.enabled ? 'Rules active' : 'Rules paused') : (telemetryStatus.error || 'Error'))
      }
    ];

    return {
      timestamp: new Date().toISOString(),
      extension: {
        version: VERSION,
        activeTab: activeTab
      },
      environment: {
        userAgent: navigator.userAgent,
        platform: (navigator as any).userAgentData?.platform || navigator.platform,
        viewport: `${window.innerWidth}x${window.innerHeight} (dpr: ${window.devicePixelRatio || 1})`,
        language: navigator.language
      },
      aiStudio: {
        origin: location.origin,
        pathname: location.pathname,
        isChat: parsedRoute.isNewChat || parsedRoute.isSavedChat,
        buildId: detectedBuildId,
        angularVersion: ngVersion,
        chatTurnCount: getTurnCount()
      },
      signalsAndEngine: {
        lviewMapAvailable: lviewAvailable,
        lviewEntriesCount: typeof main?.lviewEntriesCount === 'number' ? main.lviewEntriesCount : null,
        dynamicStudioApiReady: !!main?.dynamicStudioApiReady,
        runSettingsReady,
        modernWebChatStyleApplied: document.body.classList.contains('modern-web-chat-enabled'),
        initialChatRenderStatus: initStatus,
        progressiveChatRenderStatus: progStatus
      },
      hooks,
      telemetry: telemetryStatus ? {
        rulesActive: telemetryStatus.enabled,
        statusOk: telemetryStatus.ok,
        error: telemetryStatus.error || null
      } : 'Checking...',
      domHealth: {
        missingCount,
        selectors: domCheck
      },
      modules: modules.map(m => ({
        id: m.id,
        title: m.title,
        group: m.group,
        enabled: isModuleEnabled(m),
        hasError: moduleErrors.has(m.id),
        lastError: moduleErrors.get(m.id) || null
      })),
      recentErrors: recentErrors.slice(-10)
    };
  }

  function refreshDiagnostics() {
    if (!modalEl) return;
    const diag = getDiagnostics();
    const pre = modalEl.querySelector('[data-sl-diagnostics]');
    if (pre) pre.textContent = JSON.stringify(diag, null, 2);

    const buildNode = modalEl.querySelector('[data-sl-gais-build]');
    if (buildNode) buildNode.textContent = `GAIS build: ${diag.aiStudio.buildId || 'not detected'}`;
    const hookList = modalEl.querySelector('[data-sl-hook-list]');
    if (hookList) {
      hookList.textContent = '';
      for (const hook of diag.hooks || []) {
        const row = el('<div class="sl-hook-row"></div>');
        const name = el('<span></span>');
        name.textContent = hook.label;
        const state = el('<span class="sl-hook-status"></span>');
        state.dataset.state = hook.state;
        state.textContent = hook.detail;
        row.append(name, state);
        hookList.append(row);
      }
    }

    const statusBadge = modalEl.querySelector('[data-sl-diag-badge]');
    if (statusBadge) {
      const hasErrors = moduleErrors.size > 0 || recentErrors.length > 0;
      const missing = diag.domHealth.missingCount;
      const healthCard = statusBadge.closest<HTMLElement>('.sl-health-card');
      const subtitle = healthCard?.querySelector('.sl-health-subtitle');
      if (hasErrors) {
        statusBadge.textContent = 'Some tools need attention';
        if (healthCard) healthCard.dataset.health = 'error';
        if (subtitle) subtitle.textContent = 'Some modules need attention. See diagnostics below.';
      } else if (diag.aiStudio.isChat && missing > 3) {
        statusBadge.textContent = 'Compatibility needs review';
        if (healthCard) healthCard.dataset.health = 'warning';
        if (subtitle) subtitle.textContent = 'AI Studio may have changed. Review compatibility below.';
      } else {
        statusBadge.textContent = 'Ready to use';
        if (healthCard) healthCard.dataset.health = 'ok';
        if (subtitle) subtitle.textContent = 'Studio.lab is ready on this page.';
      }
    }
  }

  function escHandler(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (themePreview) {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); finishThemePreview('return');
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      focusSettingsSearch();
      return;
    }
    if (handleSettingsMenuKey(event)) return;
    // A native popup or a second CDK dialog owns its own Escape and focus trap.
    const nativeHost = nativeSettings?.getHost()?.container;
    const nativePopup = $$('.cdk-overlay-container [role="listbox"], .cdk-overlay-container [role="menu"], .cdk-overlay-container [role="dialog"], .sl-update-popup')
      .some((node: Element) => node !== nativeHost && !modalEl?.contains(node) && node.getClientRects().length);
    if (nativePopup) return;
    if (event.key === 'Escape') closeModal();
    if (event.key !== 'Tab' || !modalEl) return;
    if (nativeSettings?.usesNativeFocusTrap?.()) return; // The original Angular CDK traps an adopted view.
    const focusable = getModalFocusables();
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function getModalFocusables(): HTMLElement[] {
    return modalEl ? [...modalEl.querySelectorAll<HTMLElement>('button, input, select, textarea, summary, a[href], iframe, [tabindex="0"]')]
      .filter(node => {
        if (node.matches(':disabled') || node.closest('[hidden], [inert]') || node.getAttribute('aria-disabled') === 'true' || node.tabIndex < 0 || !node.getClientRects().length) return false;
        if ((node as HTMLInputElement).type === 'radio' && (node as HTMLInputElement).name) {
          const group = [...modalEl!.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${cssEscape((node as HTMLInputElement).name)}"]`)].filter(input => !input.matches(':disabled'));
          return node === (group.find(input => input.checked) || group[0]);
        }
        return true;
      }) : [];
  }

  function html(value: unknown) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cssEscape(value: string) {
    if (window.CSS && typeof window.CSS.escape === 'function') {
      return window.CSS.escape(value);
    }
    return String(value).replace(/["\\]/g, '\\$&');
  }

  if (window.StudioLab && window.StudioLab.log) {
    window.StudioLab.log(`v${VERSION} shell loaded (${modules.length} modules)`, 'info');
  }
})();
