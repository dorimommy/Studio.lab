// Isolated theme-preview controller: mounts only the production MWC module and
// fixed sample conversation with no extension storage, network, or GAIS code.

const win = window as any;
const { $$, scope } = win.StudioLabCore;
const lifetime = scope();

let modernChat: any = null;
let themePreview: any = null;
let disposed = false;
let previewGeneration = 0;
let hideFeedback: (() => void) | null = null;

const parameters = new URLSearchParams(location.hash.slice(1));
const requestId = parameters.get('request') || '';
const validRequest = /^[a-zA-Z0-9_-]{1,120}$/.test(requestId);

let parentOrigin = location.protocol === 'chrome-extension:' && parent !== window
  ? 'https://aistudio.google.com' : location.origin;
try {
  const origin = new URL(document.referrer).origin;
  if (origin === 'https://aistudio.google.com' || origin === location.origin) parentOrigin = origin;
} catch (_) {}
const requestedParent = parameters.get('parent');
if (requestedParent === 'https://aistudio.google.com' || requestedParent === location.origin) {
  parentOrigin = requestedParent;
}
const embedded = parent !== window && validRequest;

const models = Object.freeze([
  Object.freeze({ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }),
  Object.freeze({ id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' }),
  Object.freeze({ id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash-Lite' })
]);
let model = models[0];
let thinkingLevel = 'High';
const thinkingLevels = Object.freeze(['Low', 'Medium', 'High']);

win.StudioLab = {
  registerModule(value: any) {
    if (value?.id === 'modern-web-chat') modernChat = value;
  }
};

function reply(type: string, extra: Record<string, unknown> = {}): void {
  if (embedded && !disposed) parent.postMessage({ type, requestId, ...extra }, parentOrigin);
}

function feedback(message: string): void {
  const node = document.getElementById('preview-feedback');
  if (!node) return;
  node.textContent = message;
  node.hidden = false;
  hideFeedback?.();
  hideFeedback = lifetime.timeout(() => {
    const target = document.getElementById('preview-feedback');
    if (target) target.hidden = true;
  }, 1800);
}

const controls = Object.freeze({
  getModel: () => model,
  getModels: () => models,
  getThinkingLevel: () => thinkingLevel,
  getThinkingLevels: () => thinkingLevels,
  setModel(id: string) {
    const next = models.find(value => value.id === id);
    if (!next) return false;
    model = next;
    const title = document.querySelector('ms-model-selector .title');
    if (title) title.textContent = next.name;
    return true;
  },
  setThinkingLevel(level: string) {
    if (!thinkingLevels.includes(level)) return false;
    thinkingLevel = level;
    const label = document.querySelector('.mat-mdc-select-value-text');
    if (label) label.textContent = level;
    return true;
  },
  onSettingsToggle(open: boolean) {
    const panel = document.querySelector('ms-right-side-panel') as HTMLElement | null;
    if (!panel) return;
    panel.setAttribute('aria-hidden', String(!open));
    panel.inert = !open;
  }
});

function applyTheme(value: unknown): void {
  const clean = win.StudioLabCatalogSchema.validateTheme(value);
  win.StudioLab.themeEngine?.clearCustomTheme();
  document.body.classList.toggle('light-theme', clean.mode === 'light');
  document.body.classList.toggle('dark-theme', clean.mode === 'dark');
  themePreview.preview(clean);
}

lifetime.on(window, 'message', async (event: MessageEvent) => {
  if (!embedded || event.source !== parent || event.origin !== parentOrigin ||
      !['sl-theme-preview-update', 'sl-theme-editor-preview-update'].includes(event.data?.type) ||
      event.data.requestId !== requestId) return;
  const generation = ++previewGeneration;
  try {
    if (!themePreview) throw new Error('Preview not ready.');
    if (event.data.type === 'sl-theme-editor-preview-update') {
      const clean = await win.StudioLab.themePresets.sanitizeEditorPreview(event.data.config);
      if (disposed || generation !== previewGeneration) return;
      const color: string = clean.mainInterface.uiBase;
      const rgb = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16));
      const light = (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) / 255 > 0.6;
      document.body.classList.toggle('light-theme', light);
      document.body.classList.toggle('dark-theme', !light);
      themePreview.endPreview();
      await win.StudioLab.themeEngine.previewInIsolated(clean);
      if (disposed || generation !== previewGeneration) return;
      if (document.body.getAttribute('data-sl-editor-theme') !== 'true') throw new Error('Preview unavailable.');
    } else {
      applyTheme(event.data.theme);
    }
    reply('sl-theme-preview-applied');
  } catch (_) {
    if (!disposed && generation === previewGeneration) {
      reply('sl-theme-preview-error', { error: 'This theme could not be previewed.' });
    }
  }
});

function toggleNavigation(): void {
  if (innerWidth <= 768) document.body.classList.toggle('sl-preview-mobile-nav');
  else document.body.classList.toggle('sl-preview-nav-collapsed');
}

lifetime.on(document, 'DOMContentLoaded', async () => {
  try {
    if (!modernChat || !win.StudioLabTheme?.start) throw new Error('Preview unavailable.');
    modernChat.init({ state: { modernWebChatEnabled: true }, previewControls: controls });
    themePreview = win.StudioLabTheme.start(window, { isolatedPreview: true });
    controls.onSettingsToggle(false);
    const standaloneMode = !embedded && new URLSearchParams(location.search).get('appearance') === 'light' ? 'light' : 'dark';
    applyTheme(win.StudioLabCatalogSchema.DEFAULT_THEMES[standaloneMode]);
    $$('[aria-label="Open navigation menu"], [aria-label="Collapse navigation menu"]')
      .forEach((button: Element) => lifetime.on(button, 'click', toggleNavigation));
    const thinkingBtn = document.querySelector('[data-preview-thinking]');
    if (thinkingBtn) lifetime.on(thinkingBtn, 'click', () => (document.querySelector('.sl-header-thinking-btn') as HTMLElement | null)?.click());
    const closeSettingsBtn = document.querySelector('[aria-label="Close run settings panel"]');
    if (closeSettingsBtn) lifetime.on(closeSettingsBtn, 'click', () => (document.querySelector('.sl-header-settings-btn') as HTMLElement | null)?.click());
    $$('mat-slide-toggle button').forEach((button: Element) => lifetime.on(button, 'click', () => {
      const on = button.getAttribute('aria-checked') !== 'true';
      button.setAttribute('aria-checked', String(on));
      button.closest('mat-slide-toggle')?.classList.toggle('mat-mdc-slide-toggle-checked', on);
    }));
    const temperature = document.getElementById('sample-temperature') as HTMLInputElement | null;
    if (temperature) {
      lifetime.on(temperature, 'input', () => {
        const out = document.querySelector('output[for="sample-temperature"]');
        if (out) out.textContent = temperature.value;
      });
    }
    const removeTool = document.querySelector('[data-remove-tool]');
    if (removeTool) {
      lifetime.on(removeTool, 'click', (event: Event) => {
        (event.currentTarget as HTMLElement | null)?.closest('.enabled-tool')?.remove();
      });
    }
    const runButton = document.querySelector('ms-run-button button') as HTMLButtonElement | null;
    if (runButton) {
      runButton.disabled = true;
      runButton.setAttribute('aria-disabled', 'true');
    }
    const copySelectors: Record<string, string> = {
      'sample-prompt': '.chat-turn-container.user .user-chunk',
      'sample-code': 'ms-code-block code',
      'sample-response': '.chat-turn-container.model ms-text-chunk'
    };
    $$('[data-copy]').forEach((button: HTMLElement) => lifetime.on(button, 'click', async () => {
      const sel = button.dataset.copy ? copySelectors[button.dataset.copy] : '';
      const text = (sel ? (document.querySelector(sel) as HTMLElement | null)?.innerText : '') || '';
      try { await navigator.clipboard.writeText(text); feedback('Copied'); }
      catch (_) { feedback('Copy is unavailable in this preview.'); }
    }));
    lifetime.on(document, 'keydown', (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('.sl-custom-dropdown')) return;
      if (document.body.classList.contains('sl-settings-open')) return;
      reply('sl-theme-preview-close');
    }, true);
    await document.fonts.ready;
    const sampleControls = '[data-copy], [data-preview-thinking], [data-remove-tool], mat-slide-toggle button, .sl-header-model-btn, .sl-header-thinking-btn, .sl-header-settings-btn, [aria-label="Open navigation menu"], [aria-label="Collapse navigation menu"], [aria-label="Close run settings panel"]';
    $$('button').forEach((button: HTMLButtonElement) => {
      if (button.matches(sampleControls)) return;
      button.disabled = true;
      button.title = 'This action is unavailable in the sample conversation.';
    });
    reply('sl-theme-preview-ready');
  } catch (_) {
    reply('sl-theme-preview-error', { error: 'Theme preview is unavailable.' });
  }
}, { once: true });

lifetime.on(window, 'pagehide', () => {
  disposed = true;
  previewGeneration++;
  win.StudioLab.themeEngine?.clearCustomTheme();
  themePreview?.endPreview();
  modernChat?.dispose();
  lifetime.dispose();
}, { once: true });
