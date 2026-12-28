import {
  blendHex,
  buildCartoonPixelStyleCSS,
  buildWinterFrostStyleCSS,
  hexToRgba as rgba,
  isLightHex as isLight,
} from './theme-styles.ts';

(function () {
  'use strict';

  const core = window.StudioLabCore;
  const presets = window.StudioLab?.themePresets;
  if (!core || !presets) return;
  const isolatedPreview = (window.location?.protocol === 'chrome-extension:' || window.location?.origin === 'http://127.0.0.1:8766') &&
    /\/account\/theme-preview\.html$/.test(window.location.pathname || '') &&
    document.body?.getAttribute('data-sl-theme-preview') === 'true';
  if (window.location?.protocol === 'chrome-extension:' && !isolatedPreview) return;
  const lifetime = core.scope();
  const STYLE_ID = 'sl-custom-theme-engine-styles';
  const MARKER = 'data-sl-editor-theme';
  interface ThemeShape {
    base?: string;
    custom?: boolean;
    bubbleRadius: number;
    buttonRadius: number;
    borderWidth: number;
  }
  interface TurnGroup {
    role: 'user' | 'model';
    turns: Element[];
    headerPlaced: boolean;
  }

  let activeConfig: any = null;
  let activeMode: 'light' | 'dark' | null = null;
  let lastState: any = null;
  let sheet: CSSStyleSheet | null = null;
  let styleElement: HTMLStyleElement | null = null;
  let chatScope: any = null;
  let anchorScope: any = null;
  let ambientScope: any = null;
  let ambientPaused = false;
  let activeShapeOverride: ThemeShape | null = null;
  let chatRoot: Element | null = null;
  let headerRecords = new WeakMap<Element, { source: string }>();
  let discovery: AbortController | null = null;
  let bodyDiscovery: AbortController | null = null;
  let configGeneration = 0;
  let chatGeneration = 0;

  function accentInk(hex: string): string {
    const value = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
      .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
      .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
    return (value + .05) / .05 >= 1.05 / (value + .05) ? '#000000' : '#ffffff';
  }
  function styleShape(config: any): ThemeShape {
    const name = config.style.stylePreset;
    const custom = presets.getCustomStyleById(name);
    if (custom) return custom;
    if (name === 'cartoon-pixel') return { bubbleRadius: 0, buttonRadius: 0, borderWidth: 2 };
    if (name === 'winter-frost') return { bubbleRadius: 18, buttonRadius: 12, borderWidth: 1 };
    return { bubbleRadius: 24, buttonRadius: 12, borderWidth: 0 };
  }


  function interFontRule() {
    try {
      const runtime = window.chrome?.runtime;
      const source = runtime?.getURL ? runtime.getURL('account/fonts/inter-latin.woff2')
        : isolatedPreview && window.location.origin === 'http://127.0.0.1:8766'
          ? new URL('fonts/inter-latin.woff2', window.location.href).href : '';
      if (!source) return '';
      const url = new URL(source);
      if (!(url.protocol === 'chrome-extension:' && url.hostname === runtime?.id) &&
          !(isolatedPreview && url.origin === 'http://127.0.0.1:8766')) return '';
      return `@font-face{font-family:'StudioLab Inter';font-style:normal;font-weight:100 900;font-display:swap;src:url(${JSON.stringify(url.href)}) format('woff2');}`;
    } catch (_) { return ''; }
  }
  function buildThemeStylesheet(raw: any, shapeOverride?: ThemeShape | null, options: { validatedImages?: boolean } = {}): string {
    const cfg = presets.normalizeThemeConfig(raw);
    const m = cfg.mainInterface, t = cfg.typography, shape = shapeOverride || styleShape(cfg);
    const mode = isLight(m.uiBase) ? 'light' : 'dark';
    const scope = ':root:has(#sl-modern-web-chat-styles:not([disabled])) body[data-sl-editor-theme="true"]';
    const exclude = ':not(.sl-settings-shell,.sl-settings-shell *,.sl-native-settings-select-panel,.sl-native-settings-select-panel *)';
    const host = ':is(ms-navbar-v,ms-navbar-v2,ms-prompt-box,ms-right-side-panel,ms-run-settings,ms-prompt-run-settings,ms-chat-session,ms-autoscroll-container,.sl-custom-dropdown,.sl-custom-submenu,.sl-toc-popover,.mat-mdc-menu-panel,.mat-mdc-select-panel)';
    const uiAlpha = m.transparentUiEnabled ? m.uiOpacity / 100 : m.pageBg ? .88 : 1;
    const bubbleAlpha = m.bubbleTransparencyEnabled ? m.bubbleOpacity / 100 : 1;
    const font = presets.FONT_CATALOG.find((item: any) => item.value === t.fontFamily)?.css || 'inherit';
    const variables = {
      '--sl-mwc-surface': rgba(m.uiBase, uiAlpha), '--sl-mwc-raised': rgba(m.uiSurface, uiAlpha),
      '--sl-mwc-hover': m.uiSurface, '--sl-mwc-border': m.uiBorder, '--sl-mwc-text': m.uiText,
      '--sl-mwc-muted': m.uiText, '--sl-mwc-accent': m.uiAccent, '--color-v3-primary': m.uiAccent,
      '--color-v3-surface': rgba(m.uiBase, uiAlpha), '--color-v3-surface-container-high': rgba(m.uiSurface, uiAlpha),
      '--color-v3-surface-container-highest': m.uiSurface, '--color-v3-text': m.uiText,
      '--color-v3-text-var': m.uiText, '--color-v3-text-subtle': m.uiText, '--color-v3-text-link': m.uiAccent
    };
    const declarations = Object.entries(variables).map(([name, value]) => `${name}:${value} !important;`).join('');
    const userBg = m.enableChatBubbles && m.userBubbleEnabled ? rgba(m.userBubbleColor, m.userBubbleTransparent ? bubbleAlpha : 1) : 'transparent';
    const modelBg = m.enableChatBubbles && m.modelBubbleEnabled ? rgba(m.modelBubbleColor, m.modelBubbleTransparent ? bubbleAlpha : 1) : 'transparent';
    const uiFilter = m.transparentUiEnabled ? `backdrop-filter:blur(${m.uiBlur}px);` : '';
    const userFilter = m.bubbleTransparencyEnabled && m.userBubbleTransparent ? `backdrop-filter:blur(${m.bubbleBlur}px);` : '';
    const modelFilter = m.bubbleTransparencyEnabled && m.modelBubbleTransparent ? `backdrop-filter:blur(${m.bubbleBlur}px);` : '';
    const userColor = t.customTextColorEnabled ? t.userTextColor : m.uiText;
    const modelColor = t.customTextColorEnabled ? t.modelTextColor : m.uiText;
    const chosen = presets.getCustomStyleById(cfg.style.stylePreset);
    const styleBase = shapeOverride?.base || chosen?.base ||
      (['winter-frost', 'custom-starlit-snowglass', 'custom-imperial-jade-scroll-novel'].includes(cfg.style.stylePreset)
        ? 'winter-frost' : cfg.style.stylePreset);
    const skinScope = `${scope} ms-app:not(:has(.sl-settings-shell))`;
    const skinScopes = [skinScope, `${scope} .cdk-overlay-container:not(:has(.sl-settings-shell))`];
    const skinOptions = { mi: m, isLight: mode === 'light', mutedColor: blendHex(m.uiText, m.uiBase, .38),
      accentTextColor: accentInk(m.uiAccent), uiSurfaceBg: rgba(m.uiSurface, uiAlpha),
      uiBackdropCSS: uiFilter, uiTrans: m.transparentUiEnabled, uiAlpha, userBubbleFinalBg: userBg, modelBubbleFinalBg: modelBg };
    const skin = skinScopes.map(target => styleBase === 'cartoon-pixel' ? buildCartoonPixelStyleCSS(target, exclude, skinOptions)
      : styleBase === 'winter-frost' ? buildWinterFrostStyleCSS(target, exclude, skinOptions) : '').join('\n');
    const customShape = chosen || shapeOverride?.custom;
    const customGeometry = customShape ? `${skinScope} .chat-turn-container.user ms-prompt-chunk:not(:has(ms-file-chunk,ms-image-chunk,ms-video-chunk,textarea)),
      ${skinScope} .chat-turn-container.model .turn-content{border-radius:${shape.bubbleRadius}px !important;border-width:${shape.borderWidth}px !important;}
      ${skinScope} :is(.sl-header-btn,.sl-custom-dropdown,.sl-custom-submenu){border-radius:${shape.buttonRadius}px !important;}` : '';
    const wallpaper = options.validatedImages && m.pageBg ? `
      ${scope} ms-app { position:relative;isolation:isolate; }
      ${scope} ms-app::before { content:'';position:fixed;inset:-24px;z-index:-1;pointer-events:none;
        background:linear-gradient(rgba(0,0,0,${m.bgDim / 100}),rgba(0,0,0,${m.bgDim / 100})),url(${JSON.stringify(m.pageBg)}) center / cover no-repeat;
        filter:blur(${m.bgBlur}px); }
      ${scope} :is(.banner-and-app-container,.makersuite-layout,.chunk-editor-main,.chat-container,.chat-view-container)${exclude}{background-color:transparent !important;}` : '';
    const ambient = styleBase === 'winter-frost' && cfg.style.ambientEffectEnabled ? `
      @keyframes sl-theme-snowfall { from { background-position: 0 -80px, 32px -120px; } to { background-position: 28px 260px, -12px 380px; } }
      ${skinScope}::after { content:'';position:fixed;inset:0;pointer-events:none;z-index:5;opacity:.45;
        background-image:radial-gradient(circle, ${m.uiText} 1px, transparent 2px),radial-gradient(circle, ${m.uiAccent} 1px, transparent 2px);
        background-size:120px 160px,190px 210px;animation:sl-theme-snowfall 18s linear infinite; }
      ${scope}[data-sl-snow-paused] ms-app::after { animation-play-state:paused; }
      ${scope} [data-sl-snow-control] { position:fixed;right:16px;bottom:16px;z-index:6;padding:8px 12px;border:1px solid ${m.uiAccent};border-radius:8px;background:${m.uiBase};color:${m.uiText};font:inherit;cursor:pointer; }
      ${scope} [data-sl-snow-control]:focus-visible { outline:2px solid ${m.uiAccent};outline-offset:2px; }
      @media (prefers-reduced-motion:reduce) { ${skinScope}::after { animation:none;display:none; } }` : '';
    const groups = `
      ${scope} ms-chat-turn[data-sl-bubble-pos="first"] .chat-turn-container.user ms-prompt-chunk,
      ${scope} ms-chat-turn[data-sl-bubble-pos="middle"] .chat-turn-container.user ms-prompt-chunk { border-bottom-right-radius:6px !important; }
      ${scope} ms-chat-turn[data-sl-bubble-pos="last"] .chat-turn-container.user ms-prompt-chunk,
      ${scope} ms-chat-turn[data-sl-bubble-pos="middle"] .chat-turn-container.user ms-prompt-chunk { border-top-right-radius:6px !important; }
      ${scope} ms-chat-turn[data-sl-bubble-pos="first"] .chat-turn-container.model .turn-content,
      ${scope} ms-chat-turn[data-sl-bubble-pos="middle"] .chat-turn-container.model .turn-content { border-bottom-left-radius:6px !important; }
      ${scope} ms-chat-turn[data-sl-bubble-pos="last"] .chat-turn-container.model .turn-content,
      ${scope} ms-chat-turn[data-sl-bubble-pos="middle"] .chat-turn-container.model .turn-content { border-top-left-radius:6px !important; }
      ${scope} ms-chat-turn:is([data-sl-bubble-pos="first"],[data-sl-bubble-pos="middle"]) .chat-turn-container { padding-bottom:1px !important; }
      ${scope} ms-chat-turn:is([data-sl-bubble-pos="last"],[data-sl-bubble-pos="middle"]) .chat-turn-container { padding-top:0 !important; }`;
    return `${t.fontFamily === "'Inter', sans-serif" ? interFontRule() : ''}
      ${scope} ${host}${exclude}{${declarations}color-scheme:${mode};}
      ${scope} :is(ms-chat-session,ms-autoscroll-container,ms-right-side-panel,ms-run-settings)${exclude}{background-color:var(--sl-mwc-surface);color:var(--sl-mwc-text);}
      ${scope} :is(ms-prompt-box .prompt-box-container,.sl-custom-dropdown,.sl-custom-submenu,.sl-toc-popover)${exclude}{background:var(--sl-mwc-raised);color:var(--sl-mwc-text);border-color:var(--sl-mwc-border);${uiFilter}}
      ${scope} .chat-turn-container.user ms-prompt-chunk:not(:has(ms-file-chunk,ms-image-chunk,ms-video-chunk,textarea))${exclude}{background:${userBg} !important;color:${userColor} !important;border-radius:${shape.bubbleRadius}px !important;border:${shape.borderWidth}px solid ${m.uiBorder} !important;font-size:${t.fontSize}px !important;${userFilter}}
      ${scope} .chat-turn-container.model .turn-content${exclude}{background:${modelBg} !important;color:${modelColor} !important;border-radius:${shape.bubbleRadius}px !important;${modelFilter}}
      ${scope} :is(.chat-turn-container .turn-content,.chat-turn-container .turn-content .v3-font-body,.chat-turn-container .turn-content p,.chat-turn-container .turn-content li,.chat-turn-container .turn-content blockquote,ms-prompt-box textarea)${exclude}:not(pre *,code,.material-symbols-outlined,mat-icon){font-family:${font} !important;font-size:${t.fontSize}px !important;}
      ${scope} .chat-turn-container.model .turn-content :is(.v3-font-body,p,li,blockquote)${exclude}{color:${modelColor} !important;}
      ${scope} .chat-turn-container.user .turn-content :is(.user-chunk,p,li,blockquote)${exclude}{color:${userColor} !important;}
      ${scope} :is(.sl-header-btn,.sl-custom-dropdown,.sl-custom-submenu)${exclude}{border-radius:${shape.buttonRadius}px;}
      ${cfg.roleplay.enableNameCustom ? `${scope} .chat-turn-container .author-label{display:none;}` : ''}
      ${scope} .sl-rp-turn-header{display:flex;align-items:center;gap:8px;color:${m.uiAccent};font-size:${cfg.roleplay.nameSize}px;}
      ${scope} .sl-rp-avatar{display:grid;place-items:center;overflow:hidden;width:${cfg.roleplay.avatarSize}px;height:${cfg.roleplay.avatarSize}px;border-radius:${cfg.roleplay.avatarRadius}%;background:${m.uiSurface};color:${m.uiText};flex:none;}
      ${scope} .sl-rp-avatar img{width:100%;height:100%;object-fit:cover;border-radius:inherit;}
      ::highlight(sl-model-quotes){color:${t.modelQuoteColor};font-weight:700;}
      ::highlight(sl-user-quotes){color:${t.userQuoteColor};font-weight:700;}
      ${skin}
      ${customGeometry}
      ${wallpaper}
      ${ambient}
      ${groups}
      @media (forced-colors:active){${scope} ${host}${exclude}{--sl-mwc-surface:Canvas !important;--sl-mwc-raised:Canvas !important;--sl-mwc-text:CanvasText !important;--sl-mwc-muted:CanvasText !important;--sl-mwc-accent:LinkText !important;--sl-mwc-border:ButtonText !important;}}`;
  }
  function removeStyle() {
    styleElement?.remove();
    styleElement = null;
    if (sheet && 'adoptedStyleSheets' in document) {
      document.adoptedStyleSheets = Array.from(document.adoptedStyleSheets).filter(item => item !== sheet);
    }
    sheet = null;
  }
  function installStyle(css: string) {
    if (typeof window.CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
      if (!sheet) sheet = new window.CSSStyleSheet();
      sheet.replaceSync(css);
      if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      return;
    }
    if (isolatedPreview) throw new Error('Preview styles are unavailable.');
    if (!styleElement) {
      styleElement = document.createElement('style');
      styleElement.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(styleElement);
    }
    styleElement.textContent = css;
  }
  function clearHighlights() {
    window.CSS?.highlights?.delete('sl-model-quotes');
    window.CSS?.highlights?.delete('sl-user-quotes');
  }
  function clearHeaders() {
    document.querySelectorAll('[data-sl-roleplay-header]').forEach(node => node.remove());
    document.querySelectorAll('ms-chat-turn[data-sl-bubble-pos]').forEach(node => node.removeAttribute('data-sl-bubble-pos'));
    headerRecords = new WeakMap();
  }
  function processAllChatTurns() {
    if (!activeConfig) return;
    const roleplay = activeConfig.roleplay, typography = activeConfig.typography;
    const ranges: Record<'user' | 'model', Range[]> = { user: [], model: [] };
    const groups: TurnGroup[] = [];
    let group: TurnGroup | null = null;
    document.querySelectorAll('ms-chat-turn').forEach(turn => {
      const container = turn.querySelector('.chat-turn-container');
      const role = container?.classList.contains('user') ? 'user' : container?.classList.contains('model') ? 'model' : null;
      if (!role || !container) return;
      if (!group || group.role !== role) { group = { role, turns: [], headerPlaced: false }; groups.push(group); }
      const thoughtOnly = role === 'model' && turn.querySelector('ms-thought-chunk') && !turn.querySelector('ms-text-chunk:not(ms-thought-chunk *)');
      if (!thoughtOnly) group.turns.push(turn);
      const showHeader = !thoughtOnly && !group.headerPlaced;
      if (showHeader) group.headerPlaced = true;
      const showAvatar = roleplay.enableAvatarCustom && (role === 'user' ? roleplay.showUserAvatar : roleplay.showModelAvatar);
      const name = role === 'user' ? roleplay.userName : roleplay.modelName;
      const source = role === 'user' ? roleplay.userAvatarUrl : roleplay.modelAvatarUrl;
      let header = container.querySelector<HTMLElement>(':scope > [data-sl-roleplay-header]');
      const signature = `${showAvatar}|${roleplay.enableNameCustom}|${name}`;
      const previous = headerRecords.get(turn);
      if (!showHeader || (!showAvatar && !roleplay.enableNameCustom)) { header?.remove(); headerRecords.delete(turn); }
      else if (!header || header.dataset.slSignature !== signature || previous?.source !== source) {
        header?.remove();
        header = document.createElement('div');
        header.dataset.slRoleplayHeader = '';
        header.dataset.slSignature = signature;
        header.className = 'sl-rp-turn-header';
        if (showAvatar) {
          const avatar = document.createElement('span');
          avatar.className = 'sl-rp-avatar';
          avatar.setAttribute('aria-hidden', 'true');
          if (source) {
            const image = document.createElement('img'); image.src = source; image.alt = ''; avatar.appendChild(image);
          } else avatar.textContent = name.charAt(0).toUpperCase();
          header.appendChild(avatar);
        }
        if (roleplay.enableNameCustom) {
          const label = document.createElement('span');
          label.textContent = name;
          header.appendChild(label);
        }
        container.prepend(header);
        headerRecords.set(turn, { source });
      }
      if (!typography.quoteHighlightEnabled || !window.CSS?.highlights || typeof window.Highlight !== 'function') return;
      const content = container.querySelector('.turn-content');
      if (!content) return;
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (node.parentElement?.closest?.('pre, code, script, style')) continue;
        const matches = node.data.matchAll(/"[^"\n]{1,500}"/g);
        for (const match of matches) {
          if (ranges[role].length >= 512) break;
          const range = document.createRange();
          const start = match.index ?? 0;
          range.setStart(node, start); range.setEnd(node, start + match[0].length);
          ranges[role].push(range);
        }
      }
    });
    for (const item of groups) item.turns.forEach((turn, index) => {
      const position = item.turns.length === 1 ? 'single' : index === 0 ? 'first' : index === item.turns.length - 1 ? 'last' : 'middle';
      if (turn.getAttribute('data-sl-bubble-pos') !== position) turn.setAttribute('data-sl-bubble-pos', position);
    });
    if (window.CSS?.highlights && typeof window.Highlight === 'function') {
      window.CSS.highlights.set('sl-user-quotes', new window.Highlight(...ranges.user));
      window.CSS.highlights.set('sl-model-quotes', new window.Highlight(...ranges.model));
    }
  }
  function stopChat() {
    chatGeneration++;
    discovery?.abort(); discovery = null;
    chatScope?.dispose(); chatScope = null;
    anchorScope?.dispose(); anchorScope = null; chatRoot = null;
    clearHeaders(); clearHighlights();
  }
  function stopAmbient() {
    ambientScope?.dispose(); ambientScope = null;
    document.body?.removeAttribute('data-sl-snow-paused');
  }
  function syncAmbient(config: any, shapeOverride?: ThemeShape | null) {
    stopAmbient();
    const selected = presets.getCustomStyleById(config.style.stylePreset);
    const base = shapeOverride?.base || selected?.base || config.style.stylePreset;
    if (!config.style.ambientEffectEnabled || !['winter-frost', 'custom-starlit-snowglass', 'custom-imperial-jade-scroll-novel'].includes(base)) return;
    const app = document.querySelector('ms-app');
    if (!app) return;
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    ambientScope = core.scope();
    const control = document.createElement('button');
    control.type = 'button'; control.setAttribute('data-sl-snow-control', '');
    function update() {
      control.hidden = Boolean(media?.matches);
      control.textContent = ambientPaused ? 'Resume snow' : 'Pause snow';
      control.setAttribute('aria-pressed', String(ambientPaused));
      if (ambientPaused || document.hidden || media?.matches) document.body.setAttribute('data-sl-snow-paused', '');
      else document.body.removeAttribute('data-sl-snow-paused');
    }
    ambientScope.on(control, 'click', () => { ambientPaused = !ambientPaused; update(); });
    ambientScope.on(document, 'visibilitychange', update);
    if (typeof media?.addEventListener === 'function') ambientScope.on(media, 'change', update);
    app.appendChild(control); ambientScope.add(() => control.remove()); update();
  }
  async function bindChat() {
    stopChat();
    if (!activeConfig) return;
    const current = chatGeneration;
    discovery = new AbortController();
    const anchor = await core.waitFor(() => document.querySelector('ms-app,app-root'),
      { timeout: 12000, interval: 150, signal: discovery.signal });
    if (!anchor || current !== chatGeneration || !activeConfig) return;
    if (!ambientScope) syncAmbient(activeConfig, activeShapeOverride);
    anchorScope = core.scope();
    function bindCurrentRoot() {
      if (chatRoot && anchor.contains(chatRoot)) return;
      chatScope?.dispose(); chatScope = null;
      chatRoot = anchor.querySelector('ms-chat-session,ms-autoscroll-container');
      clearHeaders(); clearHighlights();
      if (!chatRoot) return;
      chatScope = core.scope();
      const currentScope = chatScope;
      let cancelPending: (() => void) | null = null;
      const observer = new MutationObserver(records => {
        if (chatScope !== currentScope || !activeConfig) return;
        if (records.every(record => record.target.nodeType === 1 && (record.target as Element).closest?.('[data-sl-roleplay-header]'))) return;
        cancelPending?.();
        cancelPending = currentScope.timeout(processAllChatTurns, 100);
      });
      currentScope.observe(observer, chatRoot, { childList: true, subtree: true, characterData: true });
      processAllChatTurns();
    }
    const replacements = new MutationObserver(bindCurrentRoot);
    anchorScope.observe(replacements, anchor, { childList: true, subtree: true });
    bindCurrentRoot();
  }
  function clearCustomTheme() {
    configGeneration++;
    activeConfig = null; activeMode = null;
    activeShapeOverride = null; ambientPaused = false;
    bodyDiscovery?.abort(); bodyDiscovery = null;
    stopChat(); stopAmbient(); removeStyle();
    document.body?.removeAttribute(MARKER);
    document.body?.removeAttribute('data-sl-theme-mode');
    window.dispatchEvent(new Event('sl-editor-theme-changed'));
  }
  async function applyConfig(raw: any, options: { shape?: ThemeShape | null } = {}) {
    bodyDiscovery?.abort();
    bodyDiscovery = new AbortController();
    const current = ++configGeneration;
    let cfg;
    try { cfg = await presets.sanitizeThemeImages(raw); }
    catch (error) {
      if (current === configGeneration) clearCustomTheme();
      if (isolatedPreview) throw error;
      return false;
    }
    if (current !== configGeneration) return false;
    activeConfig = cfg; activeMode = isLight(cfg.mainInterface.uiBase) ? 'light' : 'dark';
    activeShapeOverride = options.shape || null;
    if (!document.body || !document.head) {
      const ready = await core.waitFor(() => document.body && document.head,
        { timeout: 12000, interval: 100, signal: bodyDiscovery.signal });
      if (!ready || current !== configGeneration || !activeConfig) return;
    }
    document.body.setAttribute(MARKER, 'true');
    document.body.setAttribute('data-sl-theme-mode', activeMode);
    try { installStyle(buildThemeStylesheet(cfg, options.shape, { validatedImages: true })); }
    catch (_) { clearCustomTheme(); return; }
    syncAmbient(cfg, options.shape);
    if (isolatedPreview) processAllChatTurns();
    else bindChat();
    window.dispatchEvent(new Event('sl-editor-theme-changed'));
    return true;
  }
  function syncFromState(state: any) {
    lastState = state;
    if (!state || state.modernWebChatEnabled === false || !state.activeThemeId || state.activeThemeId === 'original') {
      clearCustomTheme(); return { ok: true };
    }
    const theme = (Array.isArray(state.customThemes) ? state.customThemes : []).find((item: any) => item?.id === state.activeThemeId);
    if (!theme?.config) { clearCustomTheme(); return { ok: false, error: 'The selected theme is unavailable.' }; }
    try {
      if (presets.hasUnsupportedThemeData(theme.config)) throw new Error('This theme contains an unsupported image URL or legacy CSS style. Export the original and choose supported replacements.');
      const clean = presets.validateThemeContrast(theme.config);
      applyConfig(clean);
      return { ok: true };
    } catch (error) {
      clearCustomTheme();
      return { ok: false, error: (error as any).message };
    }
  }
  if (!isolatedPreview) {
    lifetime.on(window, '__sl_routeChanged', () => { if (activeConfig) bindChat(); });
    lifetime.on(window, 'sl-custom-styles-changed', () => { if (lastState) syncFromState(lastState); });
    lifetime.add(window.StudioLab.onExtensionInvalidated(() => { clearCustomTheme(); lifetime.dispose(); }));
  }
  function previewInIsolated(raw: any) {
    if (!isolatedPreview) throw new Error('Preview is only available in the sample document.');
    const clean = presets.validateEditorPreview(raw);
    return applyConfig(clean, { shape: clean.style });
  }
  window.StudioLab.themeEngine = {
    applyConfig, applyThemeConfig: applyConfig, previewDraftConfig() {}, clearCustomTheme, syncFromState,
    previewInIsolated, processAllChatTurns, buildThemeStylesheet, isDraftActive: () => false,
    getActiveConfig: () => activeConfig, getActiveMode: () => activeMode
  };
})();
