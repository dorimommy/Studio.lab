// Optional user/model response background colors for Google's native Classic and Bubble layouts.
import { slWindow, type ModuleContext } from '../types.ts';

function initTurnColors(): void {
  if (!slWindow.StudioLab || typeof slWindow.StudioLab.registerModule !== 'function') return;

  const STYLE_ID = 'sl-turn-colors';
  const HEX_RE = /^#[0-9a-f]{6}$/i;
  const DEFAULT_USER_BG = '#2a2a2e';

  let ctxRef: ModuleContext | null = null;
  let styleEl: HTMLStyleElement | null = null;

  function cleanHex(value: unknown): string {
    const raw = typeof value === 'string' ? value.trim() : '';
    return HEX_RE.test(raw) ? raw.toLowerCase() : '';
  }

  function removeStyle(): void {
    styleEl?.remove();
    styleEl = null;
    document.getElementById(STYLE_ID)?.remove();
  }

  function isLightTheme(): boolean {
    return document.body?.classList?.contains('light-theme') ||
      document.body?.classList?.contains('light-mode') ||
      document.documentElement?.dataset?.slThemeMode === 'light';
  }

  function applyStyle(): void {
    const state = ctxRef?.state;
    if (!state?.turnColorsEnabled) {
      removeStyle();
      return;
    }
    const userBg = cleanHex(state.turnUserBg);
    const modelBg = cleanHex(state.turnModelBg);
    const rules: string[] = [];
    if (userBg) {
      rules.push(`ms-chat-turn .chat-turn-container.user { background: ${userBg}; border-radius: var(--sl-radius-md); padding: var(--sl-space-3) var(--sl-space-4); }`);
    }
    if (modelBg) {
      rules.push(`ms-chat-turn .chat-turn-container.model:not(.activity-trace-turn) { background: ${modelBg}; border-radius: var(--sl-radius-md); padding: var(--sl-space-3) var(--sl-space-4); }`);
    }
    if (!rules.length) {
      removeStyle();
      return;
    }
    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
        (document.head || document.documentElement).appendChild(styleEl);
      }
    }
    styleEl.textContent = rules.join('\n');
  }

  function defaultUserBg(): string {
    return isLightTheme() ? '#e9eef6' : DEFAULT_USER_BG;
  }

  function rowHtml(role: 'user' | 'model', label: string, value: unknown): string {
    const hex = cleanHex(value);
    const pickerVal = hex || (role === 'user' ? defaultUserBg() : (isLightTheme() ? '#f5f6f8' : '#1f1f23'));
    return `
      <div class="sl-setting-row sl-turn-color-row">
        <div class="sl-setting-copy">
          <label class="sl-setting-label" for="sl-turn-bg-${role}">${label}</label>
          <p class="sl-setting-help">${hex ? hex : 'Native background'}</p>
        </div>
        <div class="sl-setting-control">
          <input type="color" class="sl-turn-color-input" id="sl-turn-bg-${role}" data-sl-turn-color="${role}" value="${pickerVal}">
          <button type="button" class="sl-settings-button" data-sl-turn-color-clear="${role}" ${hex ? '' : 'disabled'}>Reset</button>
        </div>
      </div>`;
  }

  slWindow.StudioLab.registerModule({
    id: 'turn-colors',
    group: 'tweaks',
    order: 28,
    title: 'Response background colors',
    subtitle: 'Tint user and model messages on Google’s default chat layout',
    stateKey: 'turnColorsEnabled',
    defaults: {
      turnColorsEnabled: false,
      turnUserBg: '',
      turnModelBg: ''
    },
    details: [
      { icon: 'palette', text: 'Set separate background colors for user and model turns without enabling New layout.' }
    ],
    renderControls(ctx?: ModuleContext) {
      const enabled = !!ctx?.state?.turnColorsEnabled;
      return `
        <div class="sl-setting-tool-fields sl-turn-color-fields" data-sl-controls-for="turn-colors" ${enabled ? '' : 'hidden'}>
          ${rowHtml('user', 'User message background', ctx?.state?.turnUserBg)}
          ${rowHtml('model', 'Model message background', ctx?.state?.turnModelBg)}
        </div>`;
    },
    bindControls(modalEl: Element, ctx?: ModuleContext) {
      const container = modalEl.querySelector<HTMLElement>('[data-sl-controls-for="turn-colors"]');
      const toggle = modalEl.querySelector<HTMLInputElement>('[data-sl-state-key="turnColorsEnabled"]');
      if (!container) return () => {};
      const cleanups: Array<() => void> = [];
      const syncVisibility = () => {
        container.hidden = !toggle?.checked;
      };
      const updateRow = (role: 'user' | 'model', hex: string) => {
        const key = role === 'user' ? 'turnUserBg' : 'turnModelBg';
        ctx?.setState?.({ [key]: hex });
        const input = container.querySelector<HTMLInputElement>(`[data-sl-turn-color="${role}"]`);
        const clearBtn = container.querySelector<HTMLButtonElement>(`[data-sl-turn-color-clear="${role}"]`);
        const help = input?.closest('.sl-turn-color-row')?.querySelector('.sl-setting-help');
        if (help) help.textContent = hex || 'Native background';
        if (clearBtn) clearBtn.disabled = !hex;
      };
      if (toggle) {
        toggle.addEventListener('change', syncVisibility);
        cleanups.push(() => toggle.removeEventListener('change', syncVisibility));
      }
      container.querySelectorAll<HTMLInputElement>('[data-sl-turn-color]').forEach(input => {
        const role = input.dataset.slTurnColor === 'model' ? 'model' : 'user';
        const onInput = () => {
          const hex = cleanHex(input.value);
          if (hex) updateRow(role, hex);
        };
        input.addEventListener('input', onInput);
        cleanups.push(() => input.removeEventListener('input', onInput));
      });
      container.querySelectorAll<HTMLButtonElement>('[data-sl-turn-color-clear]').forEach(btn => {
        const role = btn.dataset.slTurnColorClear === 'model' ? 'model' : 'user';
        const onClick = () => updateRow(role, '');
        btn.addEventListener('click', onClick);
        cleanups.push(() => btn.removeEventListener('click', onClick));
      });
      return () => cleanups.forEach(fn => fn());
    },
    init(ctx: ModuleContext) {
      ctxRef = ctx;
      applyStyle();
    },
    onStateChange() {
      applyStyle();
    },
    onRouteChange() {
      applyStyle();
    },
    dispose() {
      removeStyle();
    }
  });
}

initTurnColors();
