// Restyle native AI Studio controls while retaining Angular ownership.
import { parseGaisRoute } from '../../shared/gais-route.ts';

(function () {
  'use strict';

  if (!window.StudioLab || typeof window.StudioLab.registerModule !== 'function') return;

  // window.StudioLabCore (packages/core) is bundled before this module.
  // `el` is intentionally not destructured: this file already binds `el`
  // locally (updateStyles, dispatchPointerClick, cleanup callbacks).
  const { $, $$, waitFor, observe, scope, escapeHtml } = window.StudioLabCore;

  interface NativeOp { signal: AbortSignal; route: string; }
  interface FeaturedModel { id: string; name: string; }
  interface NativeToolControl {
    toggle: Element;
    button: HTMLButtonElement | null;
    input: HTMLInputElement | null;
    source: 'run-settings' | 'tools-popup';
    overlayPane: Element | null;
  }

  function currentRouteKey(pathname = window.location.pathname): string {
    const parsed = parseGaisRoute(pathname);
    return parsed.accountPrefix ? `${parsed.accountPrefix}${parsed.canonicalPath}` : parsed.canonicalPath;
  }

  const AGENT_MODEL_RE = /(?:^|[-_.])(?:antigravity|deep-research|agent)(?:$|[-_.\d])/i;
  const NON_CHAT_MODEL_RE = /(?:^|[-_.])(?:antigravity|deep-research|agent|imagen|veo|lyria|tts|audio|image|video|music|live|bidi|embedding|embed|aqa|robotics|computer-use|nano-banana|transcribe|speech)(?:$|[-_.\d])/i;
  const NON_CHAT_NAME_RE = /\b(?:antigravity|deep\s+research|agent|imagen|veo|lyria|tts|embedding|robotics|nano\s+banana|transcribe)\b/i;
  const DIRECT_CHAT_MODEL_RE = /^(?:gemini-(?:[1-9]\d*(?:\.\d+)?|decision|exp|pro|flash|latest)(?:[-_.][a-z0-9._-]+)*|gemma-\d+(?:\.\d+)?(?:[-_.][a-z0-9._-]+)*)$/i;

  function isDirectSwitchableChatModel(modelId: string): boolean {
    const slug = (modelId || '').replace(/^models\//, '').trim();
    if (!slug || NON_CHAT_MODEL_RE.test(slug)) return false;
    return DIRECT_CHAT_MODEL_RE.test(slug);
  }

  function filterFeaturedModels(rawList: any[], limit = 4): FeaturedModel[] {
    const cleaned = rawList
      .map((m: any) => ({
        id: String(m?.id || '').replace(/^models\//, '').trim(),
        name: String(m?.name || '').trim()
      }))
      .filter(m => m.id && m.name && !NON_CHAT_MODEL_RE.test(m.id) && !NON_CHAT_NAME_RE.test(m.name));
    const chatModels = cleaned.filter(m => isDirectSwitchableChatModel(m.id));
    return (chatModels.length > 0 ? chatModels : cleaned).slice(0, limit);
  }

  let ctxRef: any = null;
  let styleEl: HTMLElement | null = null;
  let mainObserver: (() => void) | null = null; // SDK observe() disposer (was MutationObserver)
  let overlayObserver: (() => void) | null = null; // SDK observe() disposer (was MutationObserver)
  let updateScheduled = false;
  let globalHandlersAttached = false;
  let globalHandlerScope: any = null;
  const hiddenNativeButtons = new Map<HTMLElement, { value: string; priority: string }>();
  const viewerHandlers = new Map<Element, EventListener>();
  const decoratedMediaPanels = new Set<Element>();
  const modifiedMenuContents = new Set<Element>();
  const injectedRoots = new Set<Element>();
  let dropdownGeneration = 0;
  let tokenExtractionTimeout: ReturnType<typeof setTimeout> | null = null;
  let domUpdateTimeout: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let nativeOperationController = new AbortController();
  let nativeOperationRoute = currentRouteKey();
  const thinkingReadLeases = new Set<object>();
  const observedToolStates = new Map<string, { active: boolean; disabled: boolean; route: string }>();

  function nativeOperation(): NativeOp {
    const route = currentRouteKey();
    if (nativeOperationRoute !== route) cancelNativeOperations();
    return { signal: nativeOperationController.signal, route };
  }

  function operationActive(operation: NativeOp) {
    return isEnabled() && !operation.signal.aborted && operation.route === currentRouteKey();
  }

  function cancelNativeOperations() {
    nativeOperationController.abort();
    nativeOperationController = new AbortController();
    nativeOperationRoute = currentRouteKey();
    featuredSyncPromise = null;
    modelDropdownOpening = false;
    thinkingReadLeases.clear();
    observedToolStates.clear();
    document.body?.classList.remove('sl-reading-thinking-options', 'sl-syncing-model-picker');
  }

  function beginThinkingRead(operation: NativeOp) {
    if (!operationActive(operation)) return () => {};
    const lease = {};
    thinkingReadLeases.add(lease);
    document.body.classList.add('sl-reading-thinking-options');
    return () => {
      if (!thinkingReadLeases.delete(lease)) return;
      if (!thinkingReadLeases.size) document.body.classList.remove('sl-reading-thinking-options');
    };
  }

  // The packaged theme preview uses the same controls and styles with a local
  // provider. It never invokes AI Studio's model picker, account, or chat APIs.
  function getPreviewControls() {
    return ctxRef?.previewControls || null;
  }

  function markCreated(node: Element) {
    node.setAttribute('data-sl-modern-created', '');
    injectedRoots.add(node);
  }

  function rememberNativeDisplay(node: HTMLElement) {
    if (!hiddenNativeButtons.has(node)) {
      hiddenNativeButtons.set(node, {
        value: node.style.getPropertyValue('display'),
        priority: node.style.getPropertyPriority('display')
      });
    }
  }

  function createNativeMenuProxy(nativeItem: HTMLButtonElement) {
    const proxy = document.createElement('button');
    proxy.type = 'button';
    proxy.className = nativeItem.className + ' sl-native-menu-proxy';
    proxy.setAttribute('role', 'menuitem');
    const label = nativeItem.getAttribute('aria-label');
    if (label) proxy.setAttribute('aria-label', label);
    for (const child of nativeItem.childNodes) proxy.appendChild(child.cloneNode(true));
    // Clones have no Angular listeners and must not duplicate native ID references.
    proxy.querySelectorAll('[id], [aria-describedby], [aria-labelledby], [aria-controls]').forEach(node => {
      for (const attribute of ['id', 'aria-describedby', 'aria-labelledby', 'aria-controls']) node.removeAttribute(attribute);
    });
    proxy.disabled = nativeItem.disabled || nativeItem.getAttribute('aria-disabled') === 'true';
    proxy.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      if (!isEnabled() || !nativeItem.isConnected || nativeItem.disabled || nativeItem.getAttribute('aria-disabled') === 'true') return;
      nativeItem.click();
    };
    return proxy;
  }

  function getNativeRunSettingsToggle(): HTMLElement | null {
    return ($$('button.runsettings-toggle-button, button[aria-label="Toggle run settings panel"], button[aria-label="Run Settings"], button[aria-label*="run settings" i]') as HTMLElement[])
      .find(button => !button.closest('.sl-header-btn, [data-sl-modern-created]')) || null;
  }

  function getOverlayBackdrop(overlay: Element | null): HTMLElement | null {
    for (let owner = overlay?.closest('.cdk-overlay-pane'); owner?.parentElement; owner = owner.parentElement) {
      const parent = owner.parentElement;
      const previous = owner.previousElementSibling;
      if (previous?.classList.contains('cdk-overlay-backdrop')) return previous as HTMLElement;
      if (parent.classList.contains('cdk-overlay-container')) break;
      if (parent.matches('.cdk-overlay-popover, .cdk-overlay-connected-position-bounding-box, .cdk-global-overlay-wrapper')) {
        const backdrops = Array.from(parent.children).filter(node => node.classList.contains('cdk-overlay-backdrop'));
        if (backdrops.length === 1) return backdrops[0] as HTMLElement;
        if (parent.classList.contains('cdk-overlay-popover')) return null;
      }
    }
    return null;
  }

  function isEnabled() {
    if (disposed) return false;
    if (!getPreviewControls() && window.StudioLab.isExtensionActive && !window.StudioLab.isExtensionActive()) return false;
    if (ctxRef?.state && typeof ctxRef.state.modernWebChatEnabled !== 'undefined') {
      return !!ctxRef.state.modernWebChatEnabled;
    }
    if (ctxRef?.config) return !!(ctxRef.config['modern-web-chat'] || ctxRef.config.modernWebChatEnabled);
    return false;
  }


  function normalizeToolLabel(text: string | null | undefined): string {
    return (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  const TOOL_DEFINITIONS = [
    { id: 'grounding with google search', short: 'Search', label: 'Grounding with Google Search', aliases: ['grounding with google search'], icon: 'travel_explore' },
    { id: 'code execution', short: 'Code', label: 'Code execution', aliases: ['code execution'], icon: 'terminal' },
    { id: 'structured outputs', short: 'JSON', label: 'Structured outputs', aliases: ['structured outputs'], icon: 'data_object' },
    { id: 'function calling', short: 'Functions', label: 'Function calling', aliases: ['function calling'], icon: 'function' },
    { id: 'grounding with google maps', short: 'Maps', label: 'Grounding with Google Maps', aliases: ['grounding with google maps'], icon: 'map' },
    { id: 'url context', short: 'URL', label: 'URL context', aliases: ['url context', 'browse the url context'], icon: 'link' }
  ];

  function getToolAliases(toolName: string): string[] {
    const normalized = normalizeToolLabel(toolName);
    const def = TOOL_DEFINITIONS.find(item => item.id === normalized || item.aliases.includes(normalized));
    return def ? def.aliases : (normalized ? [normalized] : []);
  }

  function hasFullRunSettingsTools(): boolean {
    const roots = $$('ms-run-settings, ms-prompt-run-settings') as Element[];
    if (!roots.length) return false;
    const matched = TOOL_DEFINITIONS.filter(tool => !!findToolControlInRoots(roots, tool.id, 'run-settings'));
    return matched.length >= 3;
  }

  function isToolAvailable(toolName: string): boolean {
    if (getToolControl(toolName)) return true;
    return !hasFullRunSettingsTools();
  }

  function getNativeToolsMenuTrigger(): HTMLElement | null {
    return (
      $('ms-prompt-box-tools button[aria-label="Open tools menu"]') ||
      $('ms-prompt-box-tools button') ||
      $('.prompt-box-tools button')
    ) as HTMLElement | null;
  }

  function extractLabelledByText(node: Element | null): string {
    const ids = node?.getAttribute('aria-labelledby')?.trim();
    if (!ids) return '';
    return ids
      .split(/\s+/)
      .map(id => document.getElementById(id)?.textContent || '')
      .join(' ');
  }

  function countSwitchesInContainer(container: Element): number {
    const slideToggles = container.querySelectorAll('mat-slide-toggle').length;
    if (slideToggles > 0) return slideToggles;
    return container.querySelectorAll('button.mdc-switch, button[role="switch"]').length;
  }

  function toggleMatchesToolName(toggle: Element, name: string): boolean {
    const aliases = new Set(getToolAliases(name));
    if (!aliases.size) return false;
    const isButton = toggle.tagName.toLowerCase() === 'button';
    const button = (isButton
      ? toggle
      : toggle.querySelector('button.mdc-switch, button[role="switch"], button')) as HTMLButtonElement | null;
    const input = toggle.querySelector('input') as HTMLInputElement | null;
    const directLabels = [
      toggle.getAttribute('aria-label'),
      button?.getAttribute('aria-label'),
      input?.getAttribute('aria-label'),
      extractLabelledByText(toggle),
      extractLabelledByText(button),
      extractLabelledByText(input),
      toggle.querySelector('label, .mdc-label')?.textContent,
      isButton ? button?.textContent : null
    ];
    if (directLabels.some(value => aliases.has(normalizeToolLabel(value)))) return true;

    const row = toggle.closest('.settings-item.settings-tool, ms-run-settings-slide-toggle, .settings-item');
    const container = row && !row.classList.contains('settings-group-header')
      ? row
      : (toggle.parentElement && !toggle.parentElement.classList.contains('settings-group-header') ? toggle.parentElement : null);
    if (container && countSwitchesInContainer(container) <= 1) {
      const headings = Array.from(
        container.querySelectorAll('h3, h4, label, .settings-item-label, .tool-label, .tool-title, .title, .label, span, p')
      );
      if (headings.some(node => aliases.has(normalizeToolLabel(node.textContent)))) return true;
      if (container.tagName.toLowerCase() === 'ms-run-settings-slide-toggle' && aliases.has(normalizeToolLabel(container.textContent))) {
        return true;
      }
    }
    return false;
  }

  function buildToolControl(toggle: Element, source: 'run-settings' | 'tools-popup'): NativeToolControl {
    const button = (toggle.tagName.toLowerCase() === 'button'
      ? toggle
      : toggle.querySelector('button.mdc-switch, button[role="switch"], button')) as HTMLButtonElement | null;
    const input = toggle.querySelector('input') as HTMLInputElement | null;
    const overlayPane = source === 'tools-popup' ? toggle.closest('.cdk-overlay-pane, xap-inline-dialog') : null;
    return { toggle, button, input, source, overlayPane };
  }

  function findToolControlInRoots(
    roots: Element[],
    name: string,
    source: 'run-settings' | 'tools-popup'
  ): NativeToolControl | null {
    const seen = new Set<Element>();
    for (const root of roots) {
      if (!root || root.closest('[data-sl-modern-created], .sl-custom-submenu, .sl-custom-dropdown')) continue;
      const candidates = [
        ...Array.from(root.querySelectorAll('mat-slide-toggle')),
        ...Array.from(root.querySelectorAll('button.mdc-switch, button[role="switch"]'))
          .filter(btn => !btn.closest('mat-slide-toggle'))
      ];
      for (const candidate of candidates) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        if (candidate.closest('[data-sl-modern-created], .sl-custom-submenu, .sl-custom-dropdown')) continue;
        if (toggleMatchesToolName(candidate, name)) {
          return buildToolControl(candidate, source);
        }
      }
    }
    return null;
  }

  function getToolControl(toolName: string): NativeToolControl | null {
    const name = normalizeToolLabel(toolName);
    if (!name) return null;

    // 1. Legacy & modern Run Settings (.settings-item.settings-tool, ms-run-settings-slide-toggle, .settings-item)
    const runSettingsRoots = $$('ms-run-settings, ms-prompt-run-settings') as Element[];
    const runSettingsMatch = findToolControlInRoots(runSettingsRoots, name, 'run-settings');
    if (runSettingsMatch) return runSettingsMatch;

    // 2. Relocated composer tools popup (ms-prompt-box-tools / xap-inline-dialog / .cdk-overlay-pane)
    const popupRoots = $$(
      'ms-prompt-box-tools, .prompt-box-tools, xap-inline-dialog, .cdk-overlay-container .cdk-overlay-pane'
    ) as Element[];
    return findToolControlInRoots(popupRoots, name, 'tools-popup');
  }

  function isToolActive(toolName: string) {
    const key = normalizeToolLabel(toolName);
    const control = getToolControl(toolName);
    if (control) {
      const active = control.toggle.classList.contains('mat-mdc-slide-toggle-checked') ||
        !!control.button?.classList.contains('mdc-switch--selected') ||
        control.button?.getAttribute('aria-checked') === 'true' ||
        control.toggle.getAttribute('aria-checked') === 'true' ||
        !!control.input?.checked;
      const disabled = !!(control.button?.disabled || control.input?.disabled ||
        control.button?.getAttribute('aria-disabled') === 'true' ||
        control.toggle.getAttribute('aria-disabled') === 'true' ||
        control.toggle.classList.contains('mat-mdc-slide-toggle-disabled') ||
        control.button?.classList.contains('mdc-switch--disabled'));
      observedToolStates.set(key, { active, disabled, route: currentRouteKey() });
      return active;
    }
    const chipActive = ($$('.enabled-tool-container .enabled-tool, ms-horizontal-scroll .enabled-tool') as Element[])
      .some(chip => (chip.textContent || '').toLowerCase().includes(key));
    if (chipActive) return true;
    if (hasFullRunSettingsTools()) return false;
    const cached = observedToolStates.get(key);
    return cached?.route === currentRouteKey() ? cached.active : false;
  }

  function isToolDisabled(toolName: string) {
    const key = normalizeToolLabel(toolName);
    const control = getToolControl(toolName);
    if (!control) {
      if (hasFullRunSettingsTools()) return true;
      const cached = observedToolStates.get(key);
      return cached?.route === currentRouteKey() ? cached.disabled : false;
    }
    return !!(control.button?.disabled || control.input?.disabled ||
      control.button?.getAttribute('aria-disabled') === 'true' ||
      control.toggle.getAttribute('aria-disabled') === 'true' ||
      control.toggle.classList.contains('mat-mdc-slide-toggle-disabled') ||
      control.button?.classList.contains('mdc-switch--disabled'));
  }

  function adjustSubmenuPosition(submenu: HTMLElement | null) {
    if (!submenu) return;
    submenu.style.transform = 'none';
    const rect = submenu.getBoundingClientRect();
    const pad = 8;
    if (rect.right > window.innerWidth - pad) {
      const overflow = rect.right - (window.innerWidth - pad);
      submenu.style.transform = `translateX(-${overflow}px)`;
    }
  }

  async function dismissToolsPopup(overlayPane: Element | null, trigger: HTMLElement | null, operation: NativeOp) {
    if (!operationActive(operation) || !overlayPane?.isConnected) return;
    const backdrop = getOverlayBackdrop(overlayPane);
    if (backdrop) {
      backdrop.click();
      if (await waitForModelValue(() => !overlayPane.isConnected, 400, operation)) return;
    }
    if (!operationActive(operation) || !overlayPane.isConnected) return;
    if (trigger?.isConnected) {
      trigger.click();
      if (await waitForModelValue(() => !overlayPane.isConnected, 400, operation)) return;
    }
    if (!operationActive(operation) || !overlayPane.isConnected) return;
    overlayPane.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true, composed: true
    }));
  }

  async function ensureToolsControlMounted(
    toolName: string,
    operation = nativeOperation()
  ): Promise<{ control: NativeToolControl; openedPopup: boolean; trigger: HTMLElement | null } | null> {
    if (!operationActive(operation)) return null;
    const existing = getToolControl(toolName);
    if (existing) return { control: existing, openedPopup: false, trigger: null };

    let triggeredSettings = false;
    const panel = $('ms-run-settings');
    const openBtn = getNativeRunSettingsToggle();
    if ((!panel || !panel.classList.contains('expanded')) && openBtn) {
      openBtn.click();
      triggeredSettings = true;
      await waitForModelValue(() => $('ms-run-settings, ms-prompt-run-settings'), 400, operation);
    }
    if (!operationActive(operation)) return null;
    const toolsGroup = ($$('ms-prompt-run-settings .field-group, ms-run-settings .field-group') as Element[])
      .find(group => /\bTools\b/i.test(group.textContent || ''));
    if (toolsGroup && !toolsGroup.querySelector('mat-slide-toggle, ms-run-settings-slide-toggle')) {
      const expandBtn = toolsGroup.querySelector('button[aria-label*="xpand" i], button[aria-label*="tools" i], button.expand-icon, .group-header') as HTMLElement | null;
      if (expandBtn) {
        expandBtn.click();
        triggeredSettings = true;
      }
    }
    const immediateSettings = getToolControl(toolName);
    if (immediateSettings) return { control: immediateSettings, openedPopup: false, trigger: null };
    if (triggeredSettings) {
      const mountedInSettings = await waitForModelValue(() => getToolControl(toolName), 800, operation);
      if (mountedInSettings) return { control: mountedInSettings, openedPopup: false, trigger: null };
    }

    // Fallback to Google's relocated tools popup only if Run Settings lacks the control.
    // Silence the popup visually so Google's native card never flashes on screen.
    if (!operationActive(operation)) return null;
    const toolsTrigger = getNativeToolsMenuTrigger();
    if (toolsTrigger && !(toolsTrigger as HTMLButtonElement).disabled && toolsTrigger.getAttribute('aria-disabled') !== 'true') {
      document.documentElement?.setAttribute('data-sl-tools-silenced', '');
      toolsTrigger.click();
      const mountedInPopup = await waitForModelValue(() => getToolControl(toolName), 1200, operation);
      if (mountedInPopup) {
        return { control: mountedInPopup, openedPopup: mountedInPopup.source === 'tools-popup', trigger: toolsTrigger };
      }
      document.documentElement?.removeAttribute('data-sl-tools-silenced');
    }

    const lateControl = await waitForModelValue(() => getToolControl(toolName), 250, operation);
    return lateControl ? { control: lateControl, openedPopup: false, trigger: null } : null;
  }

  async function toggleNativeTool(toolName: string) {
    if (isToolDisabled(toolName)) return false;
    const operation = nativeOperation();
    const mounted = await ensureToolsControlMounted(toolName, operation);
    if (!mounted || !operationActive(operation)) {
      document.documentElement?.removeAttribute('data-sl-tools-silenced');
      return false;
    }
    const { control, openedPopup, trigger } = mounted;
    try {
      const clickTarget = (control.button || control.input || control.toggle) as HTMLElement | null;
      if (!clickTarget || isToolDisabled(toolName)) return false;
      const expected = !isToolActive(toolName);
      // Mixing a native click with synthetic pointer events can toggle twice.
      clickTarget.click();
      return !!(await waitForModelValue(() => isToolActive(toolName) === expected, 1200, operation));
    } finally {
      if (openedPopup && operationActive(operation)) {
        await dismissToolsPopup(control.overlayPane, trigger, operation);
      }
      document.documentElement?.removeAttribute('data-sl-tools-silenced');
    }
  }

  function buildToolMenuButton(tool: (typeof TOOL_DEFINITIONS)[number]): HTMLButtonElement {
    const tItem = document.createElement('button');
    tItem.className = 'mat-mdc-menu-item mat-mdc-focus-indicator sl-tools-menu-item';
    tItem.type = 'button';
    tItem.setAttribute('role', 'menuitemcheckbox');
    tItem.dataset.slTool = tool.id;
    const tWrap = document.createElement('span');
    tWrap.className = 'mat-mdc-menu-item-text';
    tWrap.style.cssText = 'display:flex; align-items:center; width:100%; min-width:0; justify-content:space-between; gap:var(--sl-space-3);';

    const tLeft = document.createElement('div');
    tLeft.style.cssText = 'display:flex; align-items:center; gap:var(--sl-space-2); flex:1 1 auto; min-width:0; overflow:hidden;';

    const tIcon = document.createElement('span');
    tIcon.className = 'material-symbols-outlined notranslate';
    tIcon.style.cssText = 'font-size:var(--sl-icon-compact); flex:0 0 auto; margin-right:0;';
    tIcon.textContent = tool.icon;

    const tLabel = document.createElement('span');
    tLabel.textContent = t(
      tool.id === 'grounding with google search' ? 'mwc_tool_google_search'
        : tool.id === 'code execution' ? 'mwc_tool_code_exec'
          : tool.id === 'structured outputs' ? 'mwc_tool_structured_outputs'
            : tool.id === 'function calling' ? 'mwc_tool_function_calling'
              : tool.id === 'grounding with google maps' ? 'mwc_tool_google_maps'
                : 'mwc_tool_url_context',
      tool.label
    );
    tLabel.style.cssText = 'flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';

    tLeft.appendChild(tIcon);
    tLeft.appendChild(tLabel);

    const tActive = isToolActive(tool.id);
    const tCheck = document.createElement('span');
    tCheck.className = 'material-symbols-outlined notranslate sl-tool-check';
    tCheck.style.cssText = 'font-size:var(--sl-icon-compact); color:var(--sl-mwc-accent, var(--sl-chat-accent)); flex:0 0 auto; margin-left:auto; margin-right:0;';
    tCheck.style.opacity = tActive ? '1' : '0';
    tCheck.textContent = 'check';

    tWrap.appendChild(tLeft);
    tWrap.appendChild(tCheck);
    tItem.appendChild(tWrap);

    tItem.onclick = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isToolDisabled(tool.id)) return;
      tItem.disabled = true;
      try { await toggleNativeTool(tool.id); }
      finally {
        ($$('.sl-tools-submenu') as Element[]).forEach((sub: Element) => { if (sub.isConnected) syncToolsSubmenu(sub); });
        syncActiveToolsChips();
      }
    };
    return tItem;
  }

  function syncActiveToolsChips() {
    const buttonsRow = $('ms-prompt-box .buttons-row');
    const existing = buttonsRow?.querySelector('.sl-active-tools') as HTMLElement | null;
    if (!buttonsRow) {
      if (existing) existing.remove();
      return;
    }
    const active = TOOL_DEFINITIONS.filter(tool => isToolActive(tool.id));
    if (!active.length) {
      if (existing) existing.remove();
      return;
    }
    const sig = active.map(t => t.id).join('|');
    if (existing && existing.dataset.slSig === sig) return;

    const bar = existing || document.createElement('div');
    if (!existing) {
      bar.className = 'sl-active-tools';
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'Active tools');
      markCreated(bar);
      buttonsRow.appendChild(bar);
    }
    bar.dataset.slSig = sig;
    bar.replaceChildren();
    for (const tool of active) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'sl-active-tool-chip';
      chip.dataset.slActiveTool = tool.id;
      chip.setAttribute('aria-label', `Turn off ${tool.label}`);
      chip.title = `Turn off ${tool.label}`;

      const icon = document.createElement('span');
      icon.className = 'material-symbols-outlined notranslate sl-active-tool-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = tool.icon;

      const label = document.createElement('span');
      label.className = 'sl-active-tool-label';
      label.textContent = tool.short;

      const close = document.createElement('span');
      close.className = 'material-symbols-outlined notranslate sl-active-tool-close';
      close.setAttribute('aria-hidden', 'true');
      close.textContent = 'close';

      chip.append(icon, label, close);
      chip.onclick = async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (chip.disabled) return;
        chip.disabled = true;
        try { await toggleNativeTool(tool.id); }
        finally {
          chip.disabled = false;
          syncActiveToolsChips();
          ($$('.sl-tools-submenu') as Element[]).forEach((sub: Element) => {
            if (sub.isConnected) syncToolsSubmenu(sub);
          });
        }
      };
      bar.appendChild(chip);
    }
  }

  function syncToolsSubmenu(submenu: Element) {
    (submenu.querySelectorAll('.sl-tools-menu-item') as NodeListOf<HTMLButtonElement>).forEach(item => {
      const name = item.dataset.slTool || '';
      const available = isToolAvailable(name);
      item.hidden = !available;
      item.style.display = available ? '' : 'none';
      if (!available) {
        item.disabled = true;
        item.setAttribute('aria-pressed', 'false');
        item.setAttribute('aria-checked', 'false');
        item.classList.remove('sl-tool-disabled');
        item.title = '';
        const check = item.querySelector('.sl-tool-check') as HTMLElement | null;
        if (check) check.style.opacity = '0';
        return;
      }
      const active = isToolActive(name);
      const disabled = isToolDisabled(name);
      item.setAttribute('aria-pressed', String(active));
      item.setAttribute('aria-checked', String(active));
      item.disabled = disabled;
      item.classList.toggle('sl-tool-disabled', disabled);
      item.title = disabled ? t('mwc_tool_unavailable', 'Tool unavailable with current settings') : '';
      const check = item.querySelector('.sl-tool-check') as HTMLElement | null;
      if (check) check.style.opacity = active ? '1' : '0';
    });
  }

  function makeSubmenuAccessible(wrapper: HTMLElement, button: HTMLButtonElement, submenu: HTMLElement) {
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    submenu.setAttribute('role', 'menu');
    const focusFirst = () => (submenu.querySelector('button:not(:disabled):not([hidden])') as HTMLElement | null)?.focus();
    const onClick = button.onclick;
    button.onclick = event => {
      onClick?.call(button, event);
      const open = wrapper.classList.contains('sl-submenu-open');
      button.setAttribute('aria-expanded', String(open));
      if (open && event.detail === 0) focusFirst();
    };
    button.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      event.stopPropagation();
      wrapper.classList.add('sl-submenu-open');
      button.setAttribute('aria-expanded', 'true');
      adjustSubmenuPosition(submenu);
      focusFirst();
    });
    submenu.addEventListener('keydown', event => {
      const items = Array.from(submenu.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[];
      if (event.key === 'Escape' || event.key === 'ArrowLeft') {
        event.preventDefault(); event.stopPropagation();
        wrapper.classList.remove('sl-submenu-open');
        button.setAttribute('aria-expanded', 'false');
        button.focus();
      } else if (items.length && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
        items[next].focus();
      }
    });
  }

  function modifyPlusMenu() {
    const contents = $$('.mat-mdc-menu-content:not([data-sl-injected])') as HTMLElement[];
    if (contents.length > 0) {
      if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Found ' + contents.length + ' uninjected menu contents', 'info');
    }

    contents.forEach(content => {
      // The native Drive action distinguishes this from other menus.
      const driveBtn = content.querySelector('.drive-file-menu-item');
      if (!driveBtn) return; // Silent return for other menus

      if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Target + menu container detected. Injecting...', 'info');
      content.dataset.slInjected = 'true';
      modifiedMenuContents.add(content);
      const panel = content.closest('.mat-mdc-menu-panel');
      if (panel) panel.setAttribute('data-sl-injected', 'true');

      const allItems = Array.from(content.querySelectorAll('button[mat-menu-item], button.mat-mdc-menu-item, button[role="menuitem"]')) as HTMLButtonElement[];
      if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Found ' + allItems.length + ' core items inside the menu', 'info');

      const itemsToMove: HTMLButtonElement[] = [];
      let insertAfterNode: Element = driveBtn; // We will insert our stuff after the core items

      allItems.forEach(item => {
        if (item.classList.contains('camera-menu-item') ||
          item.classList.contains('youtube-video-menu-item') ||
          item.classList.contains('sample-media-picker-menu-item')) {
          itemsToMove.push(item);
          if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Queued for submenu: ' + item.className, 'info');
        } else {
          insertAfterNode = item; // Keep updating to the last kept item
        }
      });

      if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Total items to move to submenu: ' + itemsToMove.length, 'info');

      if (itemsToMove.length > 0) {
        const otherWrapper = document.createElement('div');
        otherWrapper.className = 'sl-hover-wrapper';
        markCreated(otherWrapper);

        const otherBtn = document.createElement('button');
        otherBtn.className = 'mat-mdc-menu-item mat-mdc-focus-indicator';
        const otherWrap = document.createElement('span');
        otherWrap.className = 'mat-mdc-menu-item-text';
        otherWrap.style.cssText = 'display:flex; align-items:center; width:100%;';

        const otherIcon = document.createElement('span');
        otherIcon.className = 'start-icon material-symbols-outlined notranslate';
        otherIcon.textContent = 'more_horiz';

        const otherLabel = document.createElement('span');
        otherLabel.style.flex = '1';
        otherLabel.textContent = t('mwc_other_uploads', 'Other uploads');

        const otherChevron = document.createElement('span');
        otherChevron.className = 'material-symbols-outlined';
        otherChevron.style.cssText = 'font-size:var(--sl-icon-compact); opacity:0.7;';
        otherChevron.textContent = 'chevron_right';

        otherWrap.appendChild(otherIcon);
        otherWrap.appendChild(otherLabel);
        otherWrap.appendChild(otherChevron);
        otherBtn.appendChild(otherWrap);

        const submenu = document.createElement('div');
        submenu.className = 'sl-custom-submenu';

        const submenuContent = document.createElement('div');
        submenuContent.className = 'sl-custom-submenu-content';
        submenuContent.dataset.slInjected = 'true';
        submenu.appendChild(submenuContent);

        itemsToMove.forEach(item => {
          rememberNativeDisplay(item);
          item.style.setProperty('display', 'none');
          submenuContent.appendChild(createNativeMenuProxy(item));
        });

        otherWrapper.appendChild(otherBtn);
        otherWrapper.appendChild(submenu);

        if (insertAfterNode && insertAfterNode.parentNode) {
          insertAfterNode.after(otherWrapper);
        } else {
          content.appendChild(otherWrapper);
        }

        otherBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          content.querySelectorAll('.sl-hover-wrapper.sl-submenu-open').forEach(w => {
            if (w !== otherWrapper) {
              w.classList.remove('sl-submenu-open');
              w.querySelector(':scope > button')?.setAttribute('aria-expanded', 'false');
            }
          });
          const isOpen = otherWrapper.classList.toggle('sl-submenu-open');
          if (isOpen) adjustSubmenuPosition(submenu);
        };
        otherWrapper.onmouseenter = () => adjustSubmenuPosition(submenu);
        makeSubmenuAccessible(otherWrapper, otherBtn, submenu);
        if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Submenu created and injected successfully.', 'success');
      } else {
        if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('No items found to move to submenu.', 'warn');
      }

      const divider = document.createElement('mat-divider');
      markCreated(divider);
      divider.setAttribute('role', 'separator');
      divider.style.borderTopColor = 'var(--mat-divider-color, var(--sl-chat-white-12))';
      divider.style.borderTopWidth = '1px';
      divider.style.borderTopStyle = 'solid';
      divider.style.display = 'block';
      divider.style.margin = 'var(--sl-space-1) 0';
      content.appendChild(divider);
      if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Divider added.', 'info');

      const nativeTools = getNativeToolsMenuTrigger();
      if (nativeTools) {
        if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Found native Tools button, adding flyout submenu to menu.', 'info');
        const toolsWrapper = document.createElement('div');
        toolsWrapper.className = 'sl-hover-wrapper sl-tools-hover-wrapper';
        markCreated(toolsWrapper);

        const toolsBtn = document.createElement('button');
        toolsBtn.className = 'mat-mdc-menu-item mat-mdc-focus-indicator';
        const toolsWrap = document.createElement('span');
        toolsWrap.className = 'mat-mdc-menu-item-text';
        toolsWrap.style.cssText = 'display:flex; align-items:center; width:100%;';

        const toolsIcon = document.createElement('span');
        toolsIcon.className = 'start-icon material-symbols-outlined notranslate';
        toolsIcon.textContent = 'widgets';

        const toolsLabel = document.createElement('span');
        toolsLabel.style.flex = '1';
        toolsLabel.textContent = t('mwc_tools', 'Tools');

        const toolsChevron = document.createElement('span');
        toolsChevron.className = 'material-symbols-outlined';
        toolsChevron.style.cssText = 'font-size:var(--sl-icon-compact); opacity:0.7;';
        toolsChevron.textContent = 'chevron_right';

        toolsWrap.appendChild(toolsIcon);
        toolsWrap.appendChild(toolsLabel);
        toolsWrap.appendChild(toolsChevron);
        toolsBtn.appendChild(toolsWrap);

        const toolsSubmenu = document.createElement('div');
        toolsSubmenu.className = 'sl-custom-submenu sl-tools-submenu';

        TOOL_DEFINITIONS.forEach(tool => {
          toolsSubmenu.appendChild(buildToolMenuButton(tool));
        });

        toolsWrapper.appendChild(toolsBtn);
        toolsWrapper.appendChild(toolsSubmenu);
        content.appendChild(toolsWrapper);
        syncToolsSubmenu(toolsSubmenu);

        toolsBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          content.querySelectorAll('.sl-hover-wrapper.sl-submenu-open').forEach(w => {
            if (w !== toolsWrapper) {
              w.classList.remove('sl-submenu-open');
              w.querySelector(':scope > button')?.setAttribute('aria-expanded', 'false');
            }
          });
          const isOpen = toolsWrapper.classList.toggle('sl-submenu-open');
          if (isOpen) {
            syncToolsSubmenu(toolsSubmenu);
            adjustSubmenuPosition(toolsSubmenu);
          }
        };
        toolsWrapper.onmouseenter = () => {
          syncToolsSubmenu(toolsSubmenu);
          adjustSubmenuPosition(toolsSubmenu);
        };
        makeSubmenuAccessible(toolsWrapper, toolsBtn, toolsSubmenu);
      } else {
        if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Native Tools button NOT FOUND in DOM.', 'warn');
      }

      const nativeKey = $('ms-paid-api-key-button button') || $('.paid-api-key-button');
      if (nativeKey) {
        if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Found native Paid API Key button, adding proxy to menu.', 'info');
        const keyBtn = document.createElement('button');
        keyBtn.type = 'button';
        markCreated(keyBtn);
        keyBtn.className = 'mat-mdc-menu-item mat-mdc-focus-indicator';
        const keyWrap = document.createElement('span');
        keyWrap.className = 'mat-mdc-menu-item-text';
        const keyIcon = document.createElement('span');
        keyIcon.className = 'start-icon material-symbols-outlined notranslate';
        keyIcon.textContent = 'key';
        const keyLabel = document.createElement('span');
        keyLabel.textContent = t('mwc_link_paid_api', 'Link a paid API');
        keyWrap.appendChild(keyIcon);
        keyWrap.appendChild(keyLabel);
        keyBtn.appendChild(keyWrap);
        keyBtn.onclick = () => {
          nativeKey.click();
        };
        content.appendChild(keyBtn);
      } else {
        if (window.StudioLab && window.StudioLab.log) window.StudioLab.log('Native Paid API Key button NOT FOUND in DOM.', 'warn');
      }
    });
  }


  function dispatchPointerClick(el: HTMLElement | null) {
    if (!el) return;
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(type => {
      try {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      } catch (e) {
        try { el.click(); } catch (e2) {}
      }
    });
  }

  function modifyHeaderMenu() {
    const menuContent = $('.toolbar-overflow-menu .mat-mdc-menu-content:not([data-sl-header-injected])');
    if (!menuContent) return;

    menuContent.dataset.slHeaderInjected = 'true';
    modifiedMenuContents.add(menuContent);

    const hasTurns = !!$('ms-chat-turn');
    const promptValue = $('ms-prompt-box textarea')?.value?.trim();
    const isEmptyChat = !hasTurns && !promptValue;

    if (isEmptyChat) {
      const items = menuContent.querySelectorAll('button.mat-mdc-menu-item') as NodeListOf<HTMLElement>;
      items.forEach((item: HTMLElement) => {
        const txt = (item.textContent || '').trim().toLowerCase();
        if (
          txt.includes('save') ||
          txt.includes('copy') ||
          txt.includes('delete') ||
          item.classList.contains('mat-mdc-menu-item-disabled') ||
          item.getAttribute('aria-disabled') === 'true'
        ) {
          hideNativeButton(item);
        }
      });
      // Unsaved chats keep native toggles but have no title/share/app actions yet.
      return;
    }

    // The injected Share prompt action replaces the native item.
    const nativeItems = menuContent.querySelectorAll('button.mat-mdc-menu-item:not(.sl-injected-header-item)') as NodeListOf<HTMLElement>;
    nativeItems.forEach((item: HTMLElement) => {
      const txt = (item.textContent || '').trim().toLowerCase();
      const iconTxt = item.querySelector('.material-symbols-outlined, mat-icon')?.textContent?.trim().toLowerCase();
      if (txt === 'share' || txt.startsWith('share') || iconTxt === 'share') {
        hideNativeButton(item);
      }
    });

    const divider = document.createElement('div');
    divider.className = 'mat-divider sl-header-menu-divider';
    divider.setAttribute('role', 'separator');
    divider.style.borderTop = '1px solid var(--mat-divider-color, var(--sl-chat-white-12))';
    divider.style.margin = 'var(--sl-space-1) 0';
    menuContent.appendChild(divider);

    const proxyItems = [
      {
        id: 'edit_title',
        icon: 'edit',
        label: t('mwc_edit_title', 'Edit title'),
        targetSelector: 'button[aria-label*="Edit prompt title" i], .page-title button, button[aria-label*="Edit title" i]',
      },
      {
        id: 'share_prompt',
        icon: 'share',
        label: t('mwc_share_prompt', 'Share prompt'),
        targetSelector: 'ms-share-prompt button, button[aria-label="Share prompt"]',
      }
    ];

    if (window.innerWidth > 768 && $('button.compare-button, button[aria-label*="Compare"]')) {
      proxyItems.push({
        id: 'compare_mode',
        icon: 'compare_arrows',
        label: t('mwc_compare_mode', 'Compare mode'),
        targetSelector: 'button.compare-button, button[aria-label*="Compare"]',
      });
    }

    proxyItems.push({
      id: 'make_app',
      icon: 'design_services',
      label: t('mwc_make_app', 'Make this an app'),
      targetSelector: 'button[aria-label="Make this an app"]',
    });

    proxyItems.forEach(item => {
      const btn = document.createElement('button');
      btn.setAttribute('mat-menu-item', '');
      btn.className = 'mat-mdc-menu-item mat-focus-indicator sl-injected-header-item';
      btn.setAttribute('role', 'menuitem');
      btn.style.cssText = 'height: var(--sl-chat-control-size); min-height: var(--sl-chat-control-size); padding: var(--sl-space-1-5) var(--sl-space-2); font-size: var(--sl-text-body);';

      const textSpan = document.createElement('span');
      textSpan.className = 'mat-mdc-menu-item-text';
      textSpan.style.cssText = 'display: flex; align-items: center; font-size: var(--sl-text-body);';

      const iconSpan = document.createElement('span');
      iconSpan.className = 'material-symbols-outlined notranslate';
      iconSpan.textContent = item.icon;
      iconSpan.style.cssText = 'font-size: var(--sl-icon-compact); width: var(--sl-icon-compact); height: var(--sl-icon-compact); margin-right: var(--sl-space-2); display: inline-flex; align-items: center; justify-content: center;';

      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.label;

      textSpan.appendChild(iconSpan);
      textSpan.appendChild(labelSpan);
      btn.appendChild(textSpan);

      btn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();

        // Dismiss only this menu's backdrop so newly opened dialogs stay intact.
        const menuBackdrop = $('.mat-mdc-menu-backdrop');
        if (menuBackdrop) {
          menuBackdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        }

        if (item.id === 'edit_title') {
          const target = $('button[aria-label*="Edit prompt title" i], .page-title button, button[aria-label*="Edit title" i]');
          if (target) {
            try {
              target.click();
            } catch (_) {
              dispatchPointerClick(target);
            }
          } else {
            window.dispatchEvent(new CustomEvent('__sl_openEditPromptTitle'));
          }
          return;
        }

        const target = item.targetSelector ? $(item.targetSelector) : null;
        if (target) {
          try {
            target.click();
          } catch (_) {
            dispatchPointerClick(target);
          }
        }
      };

      menuContent.appendChild(btn);
    });
  }


  let cachedModelName = '';
  let cachedModelId = '';
  let cachedModelRoute = currentRouteKey();
  let staleNativeModelId = '';
  let staleNativeModelName = '';
  const modelsByChatRoute = new Map<string, FeaturedModel>();

  let cachedThinkingLevel = '';
  let staleThinkingDomValue = '';
  let cachedThinkingRoute = currentRouteKey();

  function t(key: string, fallback?: string): string {
    return window.StudioLab?.i18n ? window.StudioLab.i18n.t(key, fallback) : (fallback || key);
  }

  function syncModelRoute() {
    const route = currentRouteKey();
    if (route === cachedModelRoute) return;
    cachedModelRoute = route;
    staleNativeModelId = '';
    staleNativeModelName = '';
    const saved = modelsByChatRoute.get(route);
    cachedModelId = saved?.id || '';
    cachedModelName = saved?.name || '';
  }

  function rememberModel(id: string, name: string) {
    syncModelRoute();
    cachedModelId = (id || '').replace(/^models\//, '');
    cachedModelName = name || formatModelSlug(cachedModelId);
    const parsed = parseGaisRoute(window.location.pathname);
    const route = currentRouteKey();
    if (cachedModelName && parsed.isPromptRoute && parsed.canonicalPath !== '/prompts') {
      modelsByChatRoute.delete(route);
      modelsByChatRoute.set(route, { id: cachedModelId, name: cachedModelName });
      if (modelsByChatRoute.size > 32) modelsByChatRoute.delete(modelsByChatRoute.keys().next().value as string);
    }
  }

  let featuredModels: FeaturedModel[] = [];
  let featuredSyncedAt = 0;
  let featuredSyncPromise: Promise<boolean> | null = null;
  let modelDropdownOpening = false;

  function loadStoredFeaturedModels() {
    try {
      const raw = localStorage.getItem('sl_featured_models');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const valid = filterFeaturedModels(parsed, 4);
        if (valid.length > 0) {
          featuredModels = valid;
          if (valid.length >= 3) featuredSyncedAt = Date.now();
        }
      }
    } catch (_) {}
  }
  loadStoredFeaturedModels();

  function onFeaturedModelsEvent(e: any) {
    const list = Array.isArray(e?.detail) ? e.detail : e?.detail?.models;
    if (Array.isArray(list) && list.length > 0) {
      const valid = filterFeaturedModels(list, 4);
      if (valid.length > 0) {
        featuredModels = valid;
        if (valid.length >= 3) featuredSyncedAt = Date.now();
      }
    }
  }

  function getFeaturedModels(): FeaturedModel[] {
    if (getPreviewControls()) return getPreviewControls().getModels();
    if (featuredModels.length === 0) loadStoredFeaturedModels();
    return featuredModels;
  }

  const thinkingSelectSelector = 'mat-select[aria-label="Thinking Level"], ms-thinking-level-setting mat-select, ms-run-settings mat-select[aria-label*="hinking"], ms-run-settings .thinking-level mat-select';
  let cachedThinking: { available: boolean; value: string; disabled: boolean; route: string; model: string } | null = null;

  function getThinkingSelect(): HTMLElement | null {
    return $(thinkingSelectSelector);
  }

  function getThinkingPanel(select: Element | null): Element | null {
    const panelId = select?.getAttribute('aria-controls') || select?.getAttribute('aria-owns') || (select?.id ? select.id + '-panel' : null);
    return panelId ? document.getElementById(panelId) : $('.mat-mdc-select-panel');
  }

  function getAvailableThinkingLevels(panel: Element | null): string[] {
    return Array.from(panel?.querySelectorAll('mat-option') || [])
      .filter(option => option.getAttribute('aria-disabled') !== 'true' && !option.classList.contains('mat-mdc-option-disabled'))
      .map(option => (option.textContent || '').trim()).filter(Boolean);
  }

  function formatModelSlug(slug: string) {
    if (!slug) return t('mwc_select_model', 'Select model');
    return slug
      .replace(/^models\//, '')
      .replace(/^gemini-/i, 'Gemini ')
      .replace(/-/g, ' ')
      .replace(/\bflash\b/i, 'Flash')
      .replace(/\bpro\b/i, 'Pro')
      .replace(/\bultra\b/i, 'Ultra')
      .replace(/\bthinking\b/i, 'Thinking')
      .replace(/\blite\b/i, 'Lite')
      .replace(/\bpreview\b/i, 'Preview')
      .replace(/\bexp\b/i, 'Exp')
      .trim();
  }

  function getModelDisplayName() {
    const previewModel = getPreviewControls()?.getModel();
    if (previewModel) return previewModel.name;
    syncModelRoute();

    const rawNativeModel = $('ms-model-selector [data-test-id="model-name"]')?.textContent.trim() || '';
    const cleanNativeModel = rawNativeModel.replace(/^models\//, '');
    const nativeName = $('ms-model-selector .title')?.textContent.trim() || '';

    // Clear stale markers once Angular flushes the new values into ms-model-selector
    if (cleanNativeModel && staleNativeModelId && cleanNativeModel !== staleNativeModelId) {
      staleNativeModelId = '';
    }
    if (nativeName && staleNativeModelName && nativeName !== staleNativeModelName) {
      staleNativeModelName = '';
    }

    const isNativeDomStale = Boolean(
      (staleNativeModelId && cleanNativeModel === staleNativeModelId) ||
      (staleNativeModelName && nativeName === staleNativeModelName)
    );

    if (!isNativeDomStale && cleanNativeModel && nativeName) {
      rememberModel(cleanNativeModel, nativeName);
      return cachedModelName;
    }

    const urlModel = new URLSearchParams(window.location.search).get('model');
    if (urlModel) {
      const id = urlModel.replace(/^models\//, '');
      if (!staleNativeModelId || id !== staleNativeModelId) {
        if (cachedModelId !== id || !cachedModelName) {
          rememberModel(id, getFeaturedModels().find(model => model.id === id)?.name || formatModelSlug(id));
        }
        return cachedModelName;
      }
    }

    if (cachedModelName) return cachedModelName;

    try {
      if (typeof window.DynamicStudioAPI !== 'undefined' && typeof window.DynamicStudioAPI.getModel === 'function') {
        const m = window.DynamicStudioAPI.getModel();
        if (m) {
          rememberModel(m, formatModelSlug(m));
          return cachedModelName;
        }
      }
    } catch (_) {}

    const titleEl = $('ms-run-settings ms-model-selector .title, ms-run-settings ms-model-selector .model-title, ms-run-settings .model-card .title, ms-model-selector .title, ms-model-selector h3');
    if (titleEl && titleEl.textContent.trim()) {
      const tText = titleEl.textContent.trim();
      if (!staleNativeModelName || tText !== staleNativeModelName) {
        rememberModel('', tText);
        return cachedModelName;
      }
    }
    const nativeModelTag = $('ms-model-selector span[data-test-id="model-name"], ms-model-selector .model-name, ms-model-selector .subtitle');
    if (nativeModelTag && nativeModelTag.textContent.trim()) {
      const tagId = nativeModelTag.textContent.trim().replace(/^models\//, '');
      if (!staleNativeModelId || tagId !== staleNativeModelId) {
        rememberModel(tagId, formatModelSlug(tagId));
        return cachedModelName;
      }
    }
    return cachedModelName || t('mwc_select_model', 'Select model');
  }

  function getThinkingState() {
    if (getPreviewControls()) return {
      available: getPreviewControls().getThinkingLevels().length > 0,
      value: getPreviewControls().getThinkingLevel(),
      disabled: false
    };
    getModelDisplayName();
    const route = currentRouteKey();
    const model = cachedModelId || cachedModelName;
    if (cachedThinking && (cachedThinking.route !== route || cachedThinking.model !== model)) cachedThinking = null;
    const select = getThinkingSelect();
    if (select) {
      const valText = select.querySelector('.mat-mdc-select-value-text, .mat-mdc-select-value, .mat-select-value-text');
      const value = valText?.textContent.trim() || cachedThinking?.value || '';
      const state = { available: true, value, disabled: select.getAttribute('aria-disabled') === 'true' };
      if (model) cachedThinking = { ...state, route, model };
      return state;
    }
    // Closing native Run Settings unmounts its controls. Retain only capabilities
    // observed for this exact chat/model, never infer support from a model name.
    return cachedThinking || { available: false, value: '', disabled: false };
  }

  function getSelectedThinkingLevel() {
    return getThinkingState().value;
  }

  function updateEmptyChatState() {
    if (getPreviewControls()) {
      document.body.classList.toggle('sl-empty-chat', !$('ms-chat-turn'));
      return;
    }
    const isNew = parseGaisRoute(window.location.pathname).isNewChat;
    const turns = $$('ms-chat-turn');
    const isEmpty = isNew || turns.length === 0;
    if (isEmpty) {
      document.body.classList.add('sl-empty-chat');
    } else {
      document.body.classList.remove('sl-empty-chat');
    }
  }

  function closeCustomDropdowns(restoreFocus = false) {
    dropdownGeneration++;
    ($$('.sl-custom-dropdown') as any[]).forEach(dropdown => {
      const owner = dropdown.slOwner;
      owner?.setAttribute('aria-expanded', 'false');
      owner?.removeAttribute('aria-controls');
      dropdown.remove();
      if (restoreFocus && owner?.isConnected) owner.focus();
    });
  }

  function mountCustomDropdown(dropdown: HTMLElement & { slOwner?: HTMLElement }, button: HTMLElement) {
    dropdown.id = 'sl-dropdown-' + dropdownGeneration;
    dropdown.slOwner = button;
    dropdown.setAttribute('role', 'menu');
    dropdown.setAttribute('aria-label', button.getAttribute('aria-label') || (button.textContent || '').trim());
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-controls', dropdown.id);
    dropdown.addEventListener('keydown', event => {
      const items = Array.from(dropdown.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[];
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeCustomDropdowns(true);
      } else if (event.key === 'Tab') {
        closeCustomDropdowns();
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && items.length) {
        event.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
        items[next].focus();
      }
    });
    document.body.appendChild(dropdown);
    const rect = button.getBoundingClientRect();
    dropdown.style.top = `${rect.bottom + 6}px`;
    dropdown.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;
    ((dropdown.querySelector('[aria-checked="true"]') || dropdown.querySelector('button:not(:disabled)')) as HTMLElement | null)?.focus();
  }

  async function ensureRunSettingsMounted(operation = nativeOperation()) {
    if (getPreviewControls()) return $('ms-model-selector button');
    if (!operationActive(operation)) return null;
    const triggerSelector = 'ms-model-selector button.model-selector-card, ms-model-selector button';
    const nativeTrigger = $(triggerSelector);
    if (nativeTrigger) return nativeTrigger;

    const toggleBtn = getNativeRunSettingsToggle();
    if (toggleBtn) {
      toggleBtn.click();
      // Was a hand-rolled requestAnimationFrame poll for up to 800 ms.
      return await waitForModelValue(() => $(triggerSelector), 800, operation);
    }
    return $(triggerSelector);
  }

  function toggleSettingsDrawer(forceOpen?: boolean) {
    const hasPanel = !!$('ms-run-settings');
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : !document.body.classList.contains('sl-settings-open');

    if (getPreviewControls()) {
      closeCustomDropdowns();
      document.body.classList.toggle('sl-settings-open', shouldOpen);
      $('.sl-header-settings-btn')?.setAttribute('aria-expanded', String(shouldOpen));
      getPreviewControls().onSettingsToggle?.(shouldOpen);
      return;
    }

    if (shouldOpen) {
      // On narrow screens the drawers overlap; on desktop they can coexist.
      if (window.innerWidth <= 768) {
        const leftNavOverlay = $('.sidebar-overlay');
        if (leftNavOverlay) {
          leftNavOverlay.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        }
        const leftNavClose = $('.v3-left-nav.expanded button[aria-label*="close" i], button[aria-label="Close navigation menu"]');
        if (leftNavClose) leftNavClose.click();
      }

      closeCustomDropdowns();
      document.body.classList.add('sl-settings-open');
      if (!hasPanel) {
        const openBtn = getNativeRunSettingsToggle();
        if (openBtn) openBtn.click();
      }
    } else {
      document.body.classList.remove('sl-settings-open');
    }
    $('.sl-header-settings-btn')?.setAttribute('aria-expanded', String(shouldOpen && !!$('ms-run-settings')));
  }

  if (window._slGlobalDrawerHandler) {
    document.removeEventListener('pointerdown', window._slGlobalDrawerHandler, true);
    document.removeEventListener('click', window._slGlobalDrawerHandler, true);
  }
  window._slGlobalDrawerHandler = (e: any) => {
    if (!isEnabled()) return;
    if (e.type === 'click' && window._slMediaPointerListener) window._slMediaPointerListener(e);
    if ((e.isTrusted || (!document.body.classList.contains('sl-syncing-model-picker') && !document.body.classList.contains('sl-reading-thinking-options'))) &&
      !e.target.closest('.sl-custom-dropdown') && !e.target.closest('.sl-header-btn')) {
      closeCustomDropdowns();
    }

    // If user manually picks a model inside AI Studio's full Model Picker dialog ("More models...")
    if (e.type === 'click' && e.isTrusted && !document.body.classList.contains('sl-syncing-model-picker')) {
      const modelRow = e.target.closest('button.content-button[id^="model-carousel-row-"]');
      if (modelRow) {
        const pickedId = modelRow.id.replace(/^model-carousel-row-(?:models\/)?/, '').trim();
        const pickedName = modelRow.querySelector('.model-title-text')?.textContent.trim() || formatModelSlug(pickedId);
        if (pickedId) {
          const prevDomId = ($('ms-model-selector [data-test-id="model-name"]')?.textContent.trim() || '').replace(/^models\//, '');
          const prevDomName = $('ms-model-selector .title')?.textContent.trim() || '';
          staleNativeModelId = (prevDomId && prevDomId !== pickedId) ? prevDomId : '';
          staleNativeModelName = (prevDomName && prevDomName !== pickedName) ? prevDomName : '';
          rememberModel(pickedId, pickedName);
          const lbl = $('.sl-header-model-btn .model-label');
          if (lbl && cachedModelName) lbl.textContent = cachedModelName;
        }
      }
      const nativeOption = e.target.closest('.mat-mdc-select-panel mat-option');
      if (nativeOption && !document.body.classList.contains('sl-reading-thinking-options')) {
        const optText = nativeOption.textContent?.trim();
        if (optText) {
          staleThinkingDomValue = '';
          cachedThinkingRoute = currentRouteKey();
          cachedThinkingLevel = optText;
          const tLbl = $('.sl-header-thinking-btn .thinking-label');
          if (tLbl) tLbl.textContent = optText;
        }
      }
    }

    const leftNavToggle = e.target.closest('button[aria-label*="navigation menu" i], .navbar-toggle-button, button[aria-label*="Open nav" i]');
    // Mutual closing remains necessary on mobile, where the drawers overlap.
    if (window.innerWidth <= 768 && leftNavToggle && document.body.classList.contains('sl-settings-open')) {
      toggleSettingsDrawer(false);
    }

    // A close button in another dialog must not close Run Settings.
    const panel = e.target.closest('ms-right-side-panel, ms-run-settings, .drawer-container:has(ms-run-settings)');
    if (panel) {
      const closeBtn = e.target.closest('button[aria-label="Close run settings panel"], button[aria-label*="close" i], .close-button');
      if (closeBtn && e.type === 'click') {
        window._slLastDrawerCloseTime = Date.now();
        toggleSettingsDrawer(false);
        return;
      }
    }

    if (document.body.classList.contains('sl-settings-open')) {
      const btn = e.target.closest('.sl-header-settings-btn, button.runsettings-toggle-button, button[aria-label="Toggle run settings panel"]');
      const overlay = e.target.closest('.cdk-overlay-container, .sl-custom-dropdown, mat-dialog-container');
      const desktopLeftNav = window.innerWidth > 768 && (leftNavToggle || e.target.closest('.v3-left-nav, .nav-content, ms-nav-items-main-v2, .sidebar-overlay'));
      if (!panel && !btn && !overlay && !desktopLeftNav) {
        window._slLastDrawerCloseTime = Date.now();
        toggleSettingsDrawer(false);
      }
    }
  };

  function attachGlobalHandlers() {
    if (globalHandlersAttached) return;
    globalHandlerScope = scope();
    globalHandlerScope.on(document, 'pointerdown', window._slGlobalDrawerHandler, true);
    globalHandlerScope.on(document, 'click', window._slGlobalDrawerHandler, true);
    if (window._slThoughtFooterClickListener) globalHandlerScope.on(document, 'click', window._slThoughtFooterClickListener);
    if (!getPreviewControls() && window._slMediaPointerListener) globalHandlerScope.on(document, 'pointerdown', window._slMediaPointerListener, true);
    if (window._slKeydownListener) globalHandlerScope.on(window, 'keydown', window._slKeydownListener);
    if (!getPreviewControls()) {
      globalHandlerScope.on(window, '__sl_modelChanged', onModelChanged);
      globalHandlerScope.on(window, '__sl_featuredModels', onFeaturedModelsEvent);
      globalHandlerScope.on(window, '__sl_savingState', onSavingState);
    }
    globalHandlersAttached = true;
  }

  function detachGlobalHandlers() {
    if (!globalHandlersAttached) return;
    globalHandlerScope?.dispose();
    globalHandlerScope = null;
    globalHandlersAttached = false;
  }

  function findModelDialog(): Element | null {
    return ([...$$('mat-dialog-container, .mat-mdc-dialog-container'), ...$$('.ms-sliding-right-panel-dialog')] as Element[])
      .find(dialog =>
        findFeaturedTabButton(dialog) || dialog.querySelector('ms-model-carousel, button.content-button[id^="model-carousel-row-"]')
      ) || null;
  }

  async function closeModelDialog(dialog: Element | null) {
    const activeDialog = dialog?.isConnected ? dialog : findModelDialog();
    if (!activeDialog) return true;
    const closeBtn = activeDialog.querySelector(
      'button[aria-label="Close panel"], button[aria-label*="Close" i], button[mat-dialog-close], button.close-button'
    ) as HTMLElement | null;
    if (closeBtn) closeBtn.click();
    if (await waitForModelValue(() => !findModelDialog(), 800)) return true;

    const backdrop = getOverlayBackdrop(activeDialog) || $('.cdk-overlay-backdrop:not(.mat-mdc-menu-backdrop)');
    if (backdrop) backdrop.click();
    if (await waitForModelValue(() => !findModelDialog(), 600)) return true;

    activeDialog.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true, composed: true
    }));
    return !!(await waitForModelValue(() => !findModelDialog(), 600));
  }

  function getModelSearchInput(dialog: Element | null): HTMLInputElement | null {
    return (dialog?.querySelector('input[aria-label="Search"], input[aria-label="Search models"], input[placeholder*="search" i], input[type="search"]') as HTMLInputElement | null) ||
      (Array.from(dialog?.querySelectorAll('input') || []) as HTMLInputElement[]).find(input => input.type === 'text' || input.type === 'search') || null;
  }

  function findFeaturedTabButton(dialog: Element | null): HTMLButtonElement | null {
    return (Array.from(dialog?.querySelectorAll('button[data-test-category-button]') || []) as HTMLButtonElement[])
      .find(button => (button.textContent || '').trim() === 'Featured') || null;
  }

  async function prepareFeaturedModels(dialog: Element | null, operation = nativeOperation()) {
    if (!dialog?.isConnected || !operationActive(operation)) return false;
    const search = getModelSearchInput(dialog);
    const clearButton = (dialog.querySelector('button[aria-label="Clear search query"]') ||
      dialog.querySelector('button[aria-label*="Clear" i]')) as HTMLButtonElement | null;
    if (search?.value || (!search && clearButton)) {
      if (clearButton && !clearButton.disabled && clearButton.getAttribute('aria-disabled') !== 'true') clearButton.click();
      const remainingSearch = getModelSearchInput(dialog);
      if (remainingSearch?.value) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(remainingSearch, '');
        else remainingSearch.value = '';
        remainingSearch.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      }
      if (!(await waitForModelValue(() => !getModelSearchInput(dialog)?.value, 1200, operation))) return false;
    }
    const tab = await waitForModelValue(() => (Array.from(dialog.querySelectorAll('button[data-test-category-button]')) as HTMLButtonElement[])
      .find(button => (button.textContent || '').trim() === 'Featured' && !button.disabled && button.getAttribute('aria-disabled') !== 'true'), 1200, operation);
    if (!tab?.isConnected || !dialog.isConnected || !operationActive(operation)) return false;
    if (tab.getAttribute('aria-selected') !== 'true') tab.click();
    return !!(await waitForModelValue(() => tab.getAttribute('aria-selected') === 'true', 1200, operation));
  }

  function syncFeaturedModelsFromDialog(dialog: Element | null) {
    if (!dialog) return false;
    if (getModelSearchInput(dialog)?.value) return false;
    const featuredTab = findFeaturedTabButton(dialog);
    if (featuredTab && featuredTab.getAttribute('aria-selected') !== 'true') return false;

    const prefix = 'model-carousel-row-models/';
    const rows = Array.from(dialog.querySelectorAll('button.content-button[id^="' + prefix + '"]'));
    const models = rows.map(row => ({
      id: row.id.slice(prefix.length).replace(/^models\//, ''),
      name: row.querySelector('.model-title-text')?.textContent?.trim() || formatModelSlug(row.id.slice(prefix.length))
    })).filter(model => model.id && model.name && !AGENT_MODEL_RE.test(model.id));
    if (models.length === 0) return false;

    featuredModels = models.slice(0, 3);
    featuredSyncedAt = Date.now();
    try {
      localStorage.setItem('sl_featured_models', JSON.stringify(featuredModels));
    } catch (_) {}
    return true;
  }

  // Polls until read() is truthy. Thin wrapper over the SDK waitFor that keeps
  // the original semantics: stops on route change or module shutdown, resolves
  // falsy on timeout, and lets read() exceptions propagate immediately.
  async function waitForModelValue(read: () => any, timeout = 2500, operation = nativeOperation()) {
    const ABORTED = Symbol('waitForModelValue.aborted');
    let failure: unknown = null;
    const result = await waitFor(() => {
      if (!operationActive(operation)) return ABORTED;
      try {
        return read() || null;
      } catch (error) {
        failure = error;
        return ABORTED;
      }
    }, { timeout, interval: 16, signal: operation.signal });
    if (failure) throw failure;
    return result === ABORTED ? null : result;
  }

  async function refreshFeaturedModels(operation = nativeOperation()) {
    if (!operationActive(operation)) return false;
    if (featuredSyncPromise) return featuredSyncPromise;
    const pending = (async () => {
      let dialog = findModelDialog();
      const openedByUs = !dialog;
      const hadNativeSelector = !!$('ms-model-selector button.model-selector-card, ms-model-selector button');
      const wasSyncing = document.body.classList.contains('sl-syncing-model-picker');
      document.body.classList.add('sl-syncing-model-picker');
      try {
        if (!dialog) {
          const trigger = await ensureRunSettingsMounted(operation);
          if (!trigger || !operationActive(operation)) return false;
          trigger.click();
          dialog = await waitForModelValue(findModelDialog, 2500, operation);
        }
        if (!dialog) return false;
        if (!(await prepareFeaturedModels(dialog, operation))) return false;
        const synced = await waitForModelValue(() => syncFeaturedModelsFromDialog(dialog), 2500, operation);
        return !!synced;
      } finally {
        if (openedByUs && operationActive(operation)) {
          (dialog?.querySelector('button[aria-label="Close panel"]') as HTMLElement | null)?.click();
          await waitForModelValue(() => !findModelDialog(), 2000, operation);
          if (!hadNativeSelector && operationActive(operation)) $('button[aria-label="Close run settings panel"]')?.click();
        }
        if (!wasSyncing && !operation.signal.aborted) document.body.classList.remove('sl-syncing-model-picker');
      }
    })();
    featuredSyncPromise = pending;
    try { return await pending; }
    finally { if (featuredSyncPromise === pending) featuredSyncPromise = null; }
  }

  async function selectNativeModel(modelId: string, modelName?: string) {
    const cleanId = (modelId || '').replace(/^models\//, '');
    const displayTitle = modelName || formatModelSlug(cleanId);

    if (getPreviewControls()) {
      const changed = getPreviewControls().setModel(cleanId);
      reorganizeHeader();
      return changed;
    }
    const operation = nativeOperation();
    if (!operationActive(operation)) return false;
    // Direct signals require an existing text chat and native-card confirmation;
    // new chats and specialized models need AI Studio's route flow.
    const canTryDirect = parseGaisRoute(window.location.pathname).isSavedChat &&
      isDirectSwitchableChatModel(cleanId);
    if (canTryDirect) {
      const requestId = 'sl-model-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      const directResult = await new Promise<boolean>(resolve => {
        const pending = scope();
        let settled = false;
        const finish = (applied: boolean) => {
          if (settled) return;
          settled = true;
          pending.dispose();
          resolve(applied);
        };
        const onResult = (event: any) => {
          if (event.detail?.requestId !== requestId) return;
          finish(operationActive(operation) && !!event.detail.applied);
        };
        pending.timeout(() => finish(false), 500);
        pending.on(window, '__sl_modelDirectResult', onResult);
        pending.on(operation.signal, 'abort', () => finish(false), { once: true });
        window.dispatchEvent(new CustomEvent('__sl_trySetModel', { detail: { modelId: cleanId, requestId } }));
      });
      if (!operationActive(operation)) return false;
      if (directResult && await waitForModelValue(() =>
        $('ms-model-selector [data-test-id="model-name"]')?.textContent.trim().replace(/^models\//, '') === cleanId, 1000, operation)) {
        rememberModel(cleanId, displayTitle);
        const label = $('.sl-header-model-btn .model-label');
        if (label) label.textContent = cachedModelName;
        return true;
      }
    }

    if (!operationActive(operation)) return false;

    // The native picker completes URL and capability updates for these models.
    const hadNativeSelector = !!$('ms-model-selector button.model-selector-card');
    let selected = false;
    document.body.classList.add('sl-syncing-model-picker');
    try {
      const trigger = await ensureRunSettingsMounted(operation);
      if (!trigger || !operationActive(operation)) return false;
      trigger.click();
      const dialog = await waitForModelValue(findModelDialog, 2500, operation);
      if (!dialog) return false;
      if (!(await prepareFeaturedModels(dialog, operation))) return false;
      await waitForModelValue(() => syncFeaturedModelsFromDialog(dialog), 2500, operation);
      const row = await waitForModelValue(() => (Array.from(dialog.querySelectorAll('button.content-button[id]')) as HTMLButtonElement[])
        .find(button => button.id === 'model-carousel-row-models/' + cleanId), 2500, operation);
      if (!row?.isConnected || !dialog.isConnected || !operationActive(operation)) return false;

      window.dispatchEvent(new CustomEvent('__sl_clearModelOverride'));
      row.click();
      selected = !!(await waitForModelValue(() => {
        const nativeId = $('ms-model-selector [data-test-id="model-name"]')?.textContent.trim().replace(/^models\//, '');
        const urlId = (new URLSearchParams(window.location.search).get('model') || '').replace(/^models\//, '');
        return nativeId === cleanId &&
          (!parseGaisRoute(window.location.pathname).isNewChat || urlId === cleanId);
      }, 2500, operation));
      if (!selected) return false;
      rememberModel(cleanId, displayTitle);
      const label = $('.sl-header-model-btn .model-label');
      if (label) label.textContent = cachedModelName;
      return true;
    } finally {
      if (operationActive(operation)) {
        if (selected) {
          await waitForModelValue(() => !findModelDialog(), 2000, operation);
        } else {
          const openDialog = findModelDialog();
          if (openDialog) {
            ((openDialog.querySelector('button[aria-label="Close"], button[mat-dialog-close], .close-button') || $('.cdk-overlay-backdrop')) as HTMLElement | null)?.click();
          }
        }
        if (!hadNativeSelector && operationActive(operation)) $('button[aria-label="Close run settings panel"]')?.click();
      }
      if (!operation.signal.aborted) document.body.classList.remove('sl-syncing-model-picker');
    }
  }

  function onModelChanged(e: any) {
    if (e.detail?.modelId || e.detail?.modelName) {
      const nextId = (e.detail.modelId || '').replace(/^models\//, '');
      const nextName = e.detail.modelName || formatModelSlug(nextId);
      const prevDomId = ($('ms-model-selector [data-test-id="model-name"]')?.textContent.trim() || '').replace(/^models\//, '');
      const prevDomName = $('ms-model-selector .title')?.textContent.trim() || '';
      if (prevDomId && nextId && prevDomId !== nextId) {
        staleNativeModelId = prevDomId;
        observedToolStates.clear();
        syncActiveToolsChips();
        ($$('.sl-tools-submenu') as Element[]).forEach((sub: Element) => {
          if (sub.isConnected) syncToolsSubmenu(sub);
        });
      }
      if (prevDomName && nextName && prevDomName !== nextName) staleNativeModelName = prevDomName;
      rememberModel(nextId, nextName);
      const lbl = $('.sl-header-model-btn .model-label');
      if (lbl && cachedModelName) {
        lbl.textContent = cachedModelName;
      }
    }
  }

  async function selectNativeThinkingLevel(level: string) {
    if (getPreviewControls()) {
      const changed = getPreviewControls().setThinkingLevel(level);
      reorganizeHeader();
      return changed;
    }
    const operation = nativeOperation();
    await ensureRunSettingsMounted(operation);
    if (!operationActive(operation)) return false;
    let select = getThinkingSelect();
    if (!select && getThinkingState().available) select = await waitForModelValue(getThinkingSelect, 800, operation);
    if (!operationActive(operation) || !select || select.getAttribute('aria-disabled') === 'true') return false;
    const endThinkingRead = beginThinkingRead(operation);
    let panel: Element | null = null;
    try {
      const trigger = (select.querySelector('.mat-mdc-select-trigger') || select) as HTMLElement;
      trigger.click();
      panel = await waitForModelValue(() => getThinkingPanel(select), 800, operation);
      if (!panel || !operationActive(operation)) return false;
      const target = (Array.from(panel.querySelectorAll('mat-option')) as HTMLElement[]).find(option =>
        (option.textContent || '').trim().toLowerCase() === level.toLowerCase() &&
        option.getAttribute('aria-disabled') !== 'true' && !option.classList.contains('mat-mdc-option-disabled'));
      if (!target) return false;
      target.click();
      const applied = !!(await waitForModelValue(() => getSelectedThinkingLevel().toLowerCase() === level.toLowerCase(), 800, operation));
      if (applied) {
        const label = $('.sl-header-thinking-btn .thinking-label');
        if (label) label.textContent = getSelectedThinkingLevel();
      }
      return applied;
    } finally {
      try { if (operationActive(operation)) await dismissThinkingPanel(panel, select, operation); }
      finally { endThinkingRead(); }
    }
  }

  async function dismissThinkingPanel(panel: Element | null, select: Element | null, operation = nativeOperation()) {
    if (!operationActive(operation)) return false;
    let backdrop = getOverlayBackdrop(panel);
    const isClosed = () => (!select?.isConnected || select.getAttribute('aria-expanded') === 'false') &&
      !panel?.isConnected && !backdrop?.isConnected && !getThinkingPanel(select)?.isConnected;
    if (isClosed()) return true;
    if (backdrop) {
      backdrop.click();
      if (await waitForModelValue(isClosed, 800, operation)) return true;
    }
    if (!operationActive(operation)) return false;
    panel = getThinkingPanel(select) || panel;
    backdrop = getOverlayBackdrop(panel) || backdrop;
    (panel?.isConnected ? panel : select)?.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true, composed: true
    }));
    return !!(await waitForModelValue(isClosed, 800, operation));
  }

  async function openModelDropdown(button: HTMLElement) {
    const existing = $('.sl-model-dropdown');
    if (existing) {
      closeCustomDropdowns(true);
      return;
    }
    if (modelDropdownOpening) return;
    modelDropdownOpening = true;
    closeCustomDropdowns();
    const generation = dropdownGeneration;
    const operation = nativeOperation();
    try {
      if (!getPreviewControls() && (featuredModels.length < 3 || Date.now() - featuredSyncedAt > 5 * 60 * 1000)) {
        await refreshFeaturedModels(operation);
      }
    } catch (_) {
      // The native picker remains available through "More models" below.
    } finally {
      if (!operation.signal.aborted) modelDropdownOpening = false;
    }
    if (!operationActive(operation) || generation !== dropdownGeneration || !button.isConnected) return;

    const currentName = getModelDisplayName();
    const rawNativeId = ($('ms-model-selector [data-test-id="model-name"]')?.textContent.trim() || '').replace(/^models\//, '');
    const nativeId = (staleNativeModelId && rawNativeId === staleNativeModelId) ? cachedModelId : rawNativeId;
    const urlId = new URLSearchParams(window.location.search).get('model')?.replace(/^models\//, '');
    const currentId = getPreviewControls()?.getModel().id || (parseGaisRoute(window.location.pathname).isNewChat
      ? (cachedModelId || urlId || nativeId)
      : (cachedModelId || nativeId || urlId));
    const dropdown = document.createElement('div');
    dropdown.className = 'sl-custom-dropdown sl-model-dropdown';

    const models = getFeaturedModels();
    models.forEach(m => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'sl-dropdown-item';
      const isSelected = currentId ? currentId === m.id : currentName === m.name;
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(isSelected));
      if (isSelected) item.classList.add('active');

      const itemTitle = document.createElement('span');
      itemTitle.className = 'sl-dropdown-item-title';
      itemTitle.textContent = m.name;

      const check = document.createElement('span');
      check.className = 'material-symbols-outlined notranslate sl-dropdown-check';
      check.textContent = 'check';
      check.setAttribute('aria-hidden', 'true');

      item.appendChild(itemTitle);
      item.appendChild(check);

      item.onclick = async (e) => {
        e.stopPropagation();
        closeCustomDropdowns(true);
        await selectNativeModel(m.id, m.name);
      };

      dropdown.appendChild(item);
    });

    if (models.length === 0) {
      const unavailable = document.createElement('div');
      unavailable.className = 'sl-dropdown-item';
      unavailable.textContent = t('mwc_featured_unavailable', 'Featured models unavailable');
      dropdown.appendChild(unavailable);
    }

    if (getPreviewControls()) {
      mountCustomDropdown(dropdown, button);
      return;
    }

    const divider = document.createElement('div');
    divider.className = 'sl-dropdown-divider';
    dropdown.appendChild(divider);

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.setAttribute('role', 'menuitem');
    moreBtn.className = 'sl-dropdown-item sl-dropdown-more-btn';
    const moreLeft = document.createElement('div');
    moreLeft.style.display = 'flex';
    moreLeft.style.alignItems = 'center';
    moreLeft.style.gap = 'var(--sl-space-2)';

    const moreIcon = document.createElement('span');
    moreIcon.className = 'material-symbols-outlined notranslate';
    moreIcon.style.fontSize = 'var(--sl-icon-compact)';
    moreIcon.style.color = 'var(--sl-mwc-accent, var(--sl-chat-accent))';
    moreIcon.textContent = 'apps';
    moreIcon.setAttribute('aria-hidden', 'true');

    const moreText = document.createElement('span');
    moreText.textContent = t('mwc_more_models', 'More models...');

    moreLeft.appendChild(moreIcon);
    moreLeft.appendChild(moreText);
    moreBtn.appendChild(moreLeft);

    moreBtn.onclick = async (e) => {
      e.stopPropagation();
      closeCustomDropdowns();
      const operation = nativeOperation();
      const nativeTrigger = await ensureRunSettingsMounted(operation);
      if (nativeTrigger && operationActive(operation)) {
        nativeTrigger.click();
      }
    };
    dropdown.appendChild(moreBtn);

    mountCustomDropdown(dropdown, button);
  }

  async function openThinkingDropdown(button: HTMLElement) {
    const existing = $('.sl-thinking-dropdown');
    if (existing) {
      closeCustomDropdowns(true);
      return;
    }
    closeCustomDropdowns();
    const generation = dropdownGeneration;
    const operation = nativeOperation();
    const endThinkingRead = getPreviewControls() ? () => {} : beginThinkingRead(operation);
    let levels: string[] = [];
    let nativeDismissed = true;
    try {
      await ensureRunSettingsMounted(operation);
      if (!operationActive(operation) || generation !== dropdownGeneration || !button.isConnected) return;
      let select = getThinkingSelect();
      if (!select && !getPreviewControls() && getThinkingState().available) select = await waitForModelValue(getThinkingSelect, 800, operation);
      if (!operationActive(operation)) return;
      if (!getPreviewControls() && (!select || select.getAttribute('aria-disabled') === 'true')) return;
      if (getPreviewControls()) levels = getPreviewControls().getThinkingLevels();
      else {
        let panel: Element | null = null;
        try {
          ((select!.querySelector('.mat-mdc-select-trigger') || select!) as HTMLElement).click();
          panel = await waitForModelValue(() => getThinkingPanel(select), 800, operation);
          levels = getAvailableThinkingLevels(panel);
        } finally {
          nativeDismissed = await dismissThinkingPanel(panel, select, operation);
        }
      }
    } finally { endThinkingRead(); }
    if (!nativeDismissed || !levels.length || !operationActive(operation) || generation !== dropdownGeneration || !button.isConnected) return;

    const currentThinking = getSelectedThinkingLevel();
    const dropdown = document.createElement('div');
    dropdown.className = 'sl-custom-dropdown sl-thinking-dropdown';

    levels.forEach(lvl => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'sl-dropdown-item';
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(currentThinking.toLowerCase() === lvl.toLowerCase()));
      if (currentThinking.toLowerCase() === lvl.toLowerCase()) {
        item.classList.add('active');
      }

      const itemTitle = document.createElement('span');
      itemTitle.className = 'sl-dropdown-item-title';
      itemTitle.textContent = lvl;

      const check = document.createElement('span');
      check.className = 'material-symbols-outlined notranslate sl-dropdown-check';
      check.textContent = 'check';
      check.setAttribute('aria-hidden', 'true');

      item.appendChild(itemTitle);
      item.appendChild(check);

      item.onclick = (e) => {
        e.stopPropagation();
        closeCustomDropdowns(true);
        selectNativeThinkingLevel(lvl);
      };

      dropdown.appendChild(item);
    });

    mountCustomDropdown(dropdown, button);
  }

  function openTrashDropdown(button: HTMLElement) {
    const existing = $('.sl-trash-dropdown');
    if (existing) {
      closeCustomDropdowns(true);
      return;
    }
    closeCustomDropdowns();

    const dropdown = document.createElement('div');
    dropdown.className = 'sl-custom-dropdown sl-trash-dropdown';

    const actions = [
      {
        label: 'Delete loaded turns with thoughts',
        svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="width:18px;height:18px;display:block;"><path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 4.44-2.04Z"/><path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-4.44-2.04Z"/></svg>`,
        color: 'var(--sl-chat-trash-accent, #a8c7fa)',
        onClick: () => window.StudioLab?.ChatCleanup?.deleteAllThoughts?.()
      },
      {
        label: 'Delete loaded turns with media',
        svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="width:18px;height:18px;display:block;"><rect width="18" height="18" x="3" y="3" rx="3" ry="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>`,
        color: 'var(--sl-chat-trash-accent, #a8c7fa)',
        onClick: () => window.StudioLab?.ChatCleanup?.deleteAllMedia?.()
      },
      {
        label: 'Delete loaded turns with code execution',
        svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="width:18px;height:18px;display:block;"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
        color: 'var(--sl-chat-trash-accent, #a8c7fa)',
        onClick: () => window.StudioLab?.ChatCleanup?.deleteAllCodeExecutions?.()
      },
      { divider: true },
      {
        label: 'Delete loaded turns with media or code execution',
        svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="width:18px;height:18px;display:block;"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`,
        color: 'var(--sl-chat-trash-success, #81c995)',
        onClick: () => window.StudioLab?.ChatCleanup?.fixShareChatError?.()
      }
    ];

    actions.forEach((action: any) => {
      if (action.divider) {
        const div = document.createElement('div');
        div.className = 'sl-dropdown-divider';
        dropdown.appendChild(div);
        return;
      }

      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'sl-dropdown-item sl-trash-dropdown-item';
      item.setAttribute('role', 'menuitem');

      const leftWrap = document.createElement('div');
      leftWrap.style.cssText = 'display: flex; align-items: center; gap: 10px; width: 100%;';

      const iconSpan = document.createElement('span');
      iconSpan.style.cssText = `display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; color: ${action.color}; flex-shrink: 0;`;
      iconSpan.innerHTML = action.svg;
      iconSpan.setAttribute('aria-hidden', 'true');

      const textSpan = document.createElement('span');
      textSpan.className = 'sl-dropdown-item-title';
      textSpan.textContent = action.label;

      leftWrap.appendChild(iconSpan);
      leftWrap.appendChild(textSpan);
      item.appendChild(leftWrap);

      item.onclick = (e) => {
        e.stopPropagation();
        closeCustomDropdowns();
        action.onClick();
      };

      dropdown.appendChild(item);
    });

    mountCustomDropdown(dropdown, button);
  }

  function hideNativeButton(button: HTMLElement) {
    rememberNativeDisplay(button);
    button.style.setProperty('display', 'none', 'important');
  }

  function reorganizeHeader() {
    const toolbarLeft = $('.toolbar-left');
    const toolbarRight = $('.toolbar-right');
    if (!toolbarLeft || !toolbarRight) return;

    updateEmptyChatState();

    // Hide the header's redundant New Chat controls without removing Angular-owned nodes.
    const newChatSelector = 'button[data-test-clear="outside"], button[data-test-clear], button[aria-label*="New chat" i], button[aria-label*="New prompt" i]';
    ([...toolbarLeft.querySelectorAll(':scope > button'), ...toolbarRight.querySelectorAll(':scope > button')] as HTMLElement[])
      .filter(button => button.matches(newChatSelector))
      .forEach(hideNativeButton);
    (toolbarLeft.querySelectorAll(':scope > button') as NodeListOf<HTMLElement>).forEach(b => {
      const isNav = b.getAttribute('aria-label')?.toLowerCase().includes('nav') || b.getAttribute('aria-label')?.toLowerCase().includes('menu');
      const isAdd = (b.textContent || '').trim() === 'add' || b.querySelector('.material-symbols-outlined')?.textContent?.trim() === 'add';
      if (!isNav && isAdd) {
        hideNativeButton(b);
      }
    });
    (toolbarRight.querySelectorAll(':scope > button') as NodeListOf<HTMLElement>).forEach(b => {
      const isAdd = (b.textContent || '').trim() === 'add' || b.querySelector('.material-symbols-outlined')?.textContent?.trim() === 'add';
      if (isAdd && !b.classList.contains('sl-header-btn')) {
        hideNativeButton(b);
      }
    });

    let trashBtn = toolbarRight.querySelector('.sl-header-trash-btn');
    if (getPreviewControls()) {
      trashBtn?.remove();
      trashBtn = null;
    } else if (!trashBtn) {
      trashBtn = document.createElement('button');
      trashBtn.type = 'button';
      trashBtn.className = 'sl-header-btn sl-header-trash-btn';
      const trashTitle = 'Delete loaded turns';
      trashBtn.title = trashTitle;
      trashBtn.setAttribute('aria-label', trashTitle);
      trashBtn.setAttribute('aria-haspopup', 'menu');
      trashBtn.setAttribute('aria-expanded', 'false');

      const icon = document.createElement('span');
      icon.className = 'material-symbols-outlined notranslate';
      icon.textContent = 'delete';
      icon.setAttribute('aria-hidden', 'true');

      trashBtn.appendChild(icon);

      trashBtn.onclick = (e: MouseEvent) => {
        e.stopPropagation();
        openTrashDropdown(trashBtn);
      };
      toolbarRight.appendChild(trashBtn);
    } else {
      const trashTitle = 'Delete loaded turns';
      if (trashBtn.title !== trashTitle) {
        trashBtn.title = trashTitle;
        trashBtn.setAttribute('aria-label', trashTitle);
      }
    }

    let modelBtn = toolbarRight.querySelector('.sl-header-model-btn');
    if (!modelBtn) {
      modelBtn = document.createElement('button');
      modelBtn.type = 'button';
      modelBtn.className = 'sl-header-btn sl-header-model-btn';
      modelBtn.setAttribute('aria-haspopup', 'menu');
      modelBtn.setAttribute('aria-expanded', 'false');

      const label = document.createElement('span');
      label.className = 'sl-header-btn-label model-label';
      label.textContent = getModelDisplayName();

      const chevron = document.createElement('span');
      chevron.className = 'material-symbols-outlined notranslate chevron';
      chevron.textContent = 'expand_more';
      chevron.setAttribute('aria-hidden', 'true');

      modelBtn.appendChild(label);
      modelBtn.appendChild(chevron);

      modelBtn.onclick = (e: MouseEvent) => {
        e.stopPropagation();
        openModelDropdown(modelBtn);
      };
      toolbarRight.appendChild(modelBtn);
    } else {
      const label = modelBtn.querySelector('.model-label');
      if (label) {
        const currentTitle = getModelDisplayName();
        if (currentTitle && label.textContent !== currentTitle && !$('.sl-model-dropdown')) {
          label.textContent = currentTitle;
        }
      }
    }

    // Ensure trashBtn is positioned right before modelBtn
    if (trashBtn && modelBtn && trashBtn.nextElementSibling !== modelBtn) {
      toolbarRight.insertBefore(trashBtn, modelBtn);
    }

    let thinkingBtn = toolbarRight.querySelector('.sl-header-thinking-btn');
    const thinkingState = getThinkingState();
    if (!thinkingBtn) {
      thinkingBtn = document.createElement('button');
      thinkingBtn.type = 'button';
      thinkingBtn.className = 'sl-header-btn sl-header-thinking-btn';
      thinkingBtn.setAttribute('aria-haspopup', 'menu');
      thinkingBtn.setAttribute('aria-expanded', 'false');

      const label = document.createElement('span');
      label.className = 'sl-header-btn-label thinking-label';
      label.textContent = getSelectedThinkingLevel();

      const chevron = document.createElement('span');
      chevron.className = 'material-symbols-outlined notranslate chevron';
      chevron.textContent = 'expand_more';
      chevron.setAttribute('aria-hidden', 'true');

      thinkingBtn.appendChild(label);
      thinkingBtn.appendChild(chevron);

      thinkingBtn.onclick = (e: MouseEvent) => {
        e.stopPropagation();
        openThinkingDropdown(thinkingBtn);
      };
      toolbarRight.appendChild(thinkingBtn);
    } else {
      const label = thinkingBtn.querySelector('.thinking-label');
      if (label) {
        const currentThinking = getSelectedThinkingLevel();
        if (currentThinking && label.textContent !== currentThinking && !$('.sl-thinking-dropdown')) {
          label.textContent = currentThinking;
        }
      }
    }
    if (thinkingBtn) {
      const isMobile = window.innerWidth <= 768;
      thinkingBtn.hidden = !thinkingState.available || isMobile;
      thinkingBtn.disabled = thinkingState.disabled;
    }

    let settingsBtn = toolbarRight.querySelector('.sl-header-settings-btn');
    if (!settingsBtn) {
      settingsBtn = document.createElement('button');
      settingsBtn.type = 'button';
      settingsBtn.className = 'sl-header-btn sl-header-settings-btn';
      const settingsTitle = t('mwc_run_settings', 'Run Settings');
      settingsBtn.title = settingsTitle;
      settingsBtn.setAttribute('aria-label', settingsTitle);

      const icon = document.createElement('span');
      icon.className = 'material-symbols-outlined notranslate';
      icon.textContent = 'tune';

      settingsBtn.appendChild(icon);

      settingsBtn.onclick = (e: MouseEvent) => {
        e.stopPropagation();
        if (Date.now() - (window._slLastDrawerCloseTime || 0) < 400) return;
        toggleSettingsDrawer();
      };
      toolbarRight.appendChild(settingsBtn);
    } else {
      const settingsTitle = t('mwc_run_settings', 'Run Settings');
      if (settingsBtn.title !== settingsTitle) {
        settingsBtn.title = settingsTitle;
        settingsBtn.setAttribute('aria-label', settingsTitle);
      }
    }
    settingsBtn.setAttribute('aria-expanded', String(document.body.classList.contains('sl-settings-open') &&
      (!!getPreviewControls() || !!$('ms-run-settings'))));
  }


  let lastTokenCountText = '';
  let isExtractingTokens = false;
  let cachedTokenBreakdown = {
    usageStr: '',
    inputTokens: '—',
    outputTokens: '—',
    estCost: '—'
  };

  function renderTokensCard(card: Element, data: { usageStr?: string; inputTokens?: string; outputTokens?: string; estCost?: string }) {
    let displayUsage = data.usageStr || '0';
    let maxLabel = '';
    if (data.usageStr && data.usageStr.includes('/')) {
      const parts = data.usageStr.split('/');
      const currNum = parseInt(parts[0].replace(/,/g, '').trim());
      const maxNum = parseInt(parts[1].replace(/,/g, '').trim());
      const currFormatted = isNaN(currNum) ? parts[0].trim() : currNum.toLocaleString();
      if (!isNaN(maxNum)) {
        maxLabel = maxNum >= 1000000 ? ` / ${Math.round(maxNum / 1000000)}M` : ` / ${Math.round(maxNum / 1000)}k`;
      }
      displayUsage = currFormatted;
    }

    card.replaceChildren();

    const hero = document.createElement('div');
    hero.className = 'sl-tokens-hero';

    const usageLbl = document.createElement('span');
    usageLbl.className = 'sl-tokens-hero-label';
    usageLbl.textContent = t('mwc_total_tokens', 'Total tokens');

    const usageVal = document.createElement('span');
    usageVal.className = 'sl-tokens-hero-value';
    usageVal.textContent = displayUsage;

    if (maxLabel) {
      const maxSpan = document.createElement('span');
      maxSpan.style.cssText = 'font-size: var(--sl-chat-token-limit-size); font-weight: 400; color: var(--sl-chat-token-limit-text); margin-left: var(--sl-space-1);';
      maxSpan.textContent = maxLabel;
      usageVal.appendChild(maxSpan);
    }

    hero.appendChild(usageLbl);
    hero.appendChild(usageVal);
    card.appendChild(hero);

    const list = document.createElement('div');
    list.className = 'sl-tokens-list';

    const items = [
      { label: t('mwc_tokens_input', 'Input'), val: data.inputTokens || '—' },
      { label: t('mwc_tokens_output', 'Output'), val: data.outputTokens || '—' },
      { label: t('mwc_tokens_cost', 'Est. cost'), val: data.estCost || '—', highlight: true }
    ];

    items.forEach(it => {
      const row = document.createElement('div');
      row.className = 'sl-tokens-row';

      const l = document.createElement('span');
      l.textContent = it.label;

      const v = document.createElement('span');
      v.textContent = it.val;
      if (it.highlight) v.className = 'sl-highlight';

      row.appendChild(l);
      row.appendChild(v);
      list.appendChild(row);
    });

    card.appendChild(list);
  }

  function isChatPromptActive() {
    const parsed = parseGaisRoute(window.location.pathname);
    const path = parsed.canonicalPath;
    const isNonChatPage =
      path === '/' ||
      path === '/prompts' ||
      path === '/library' || path.startsWith('/library/') ||
      path === '/apps' || path.startsWith('/apps/') ||
      path === '/api-keys' || path.startsWith('/api-keys/') ||
      path === '/apikey' || path.startsWith('/apikey/') ||
      path === '/tune' || path.startsWith('/tune/') ||
      path === '/live' || path.startsWith('/live/') ||
      path === '/agents' || path.startsWith('/agents/') ||
      path === '/docs' || path.startsWith('/docs/');
    if (isNonChatPage) return false;
    const isPromptPage = (parsed.isPromptRoute && path !== '/prompts') || path.includes('/prompt/');
    const hasPromptUI = !!$('ms-prompt-box, ms-chunk-editor, ms-prompt-renderer');
    return isPromptPage && hasPromptUI;
  }

  function shouldShowSidebarTokens() {
    if (!isChatPromptActive()) return false;
    const parsed = parseGaisRoute(window.location.pathname);
    if (parsed.isNewChat || parsed.canonicalPath.includes('/new_chat')) return false;

    const turns = $$('ms-chat-turn');
    if (turns.length === 0) return false;

    const tokenSpan = $('ms-token-count .v3-token-count-value');
    const currentText = tokenSpan ? tokenSpan.textContent?.trim().replace(/\s+/g, ' ') : '';
    if (!currentText || currentText === '0' || currentText === '0 tokens') return false;

    return true;
  }

  function updateSidebarTokens() {
    const mainNav = $('ms-nav-items-main-v2');
    if (!mainNav) return;

    if (!shouldShowSidebarTokens()) {
      const header = $('.sl-token-section-header');
      if (header) header.remove();
      const card = $('.sl-tokens-card');
      if (card) card.remove();
      lastTokenCountText = '';
      return;
    }

    const tokenSpan = $('ms-token-count .v3-token-count-value');
    const currentText = tokenSpan ? tokenSpan.textContent?.trim().replace(/\s+/g, ' ') : '';

    let header = $('.sl-token-section-header');
    let card = $('.sl-tokens-card');

    if (!header || header.parentElement !== mainNav || !card || card.parentElement !== mainNav) {
      if (header) header.remove();
      if (card) card.remove();

      header = document.createElement('div');
      header.className = 'section-header sl-token-section-header';
      header.textContent = t('mwc_tokens_header', 'Tokens');

      card = document.createElement('div');
      card.className = 'sl-tokens-card';

      mainNav.appendChild(header);
      mainNav.appendChild(card);
      renderTokensCard(card, cachedTokenBreakdown.usageStr ? cachedTokenBreakdown : { usageStr: currentText });
      lastTokenCountText = '';
    }

    if (!currentText) return;
    if (currentText === lastTokenCountText && card.hasChildNodes()) return;
    if (isExtractingTokens) return;

    lastTokenCountText = currentText;
    isExtractingTokens = true;

    if (tokenSpan) {
      try {
        tokenSpan.click();
        tokenExtractionTimeout = setTimeout(() => {
          tokenExtractionTimeout = null;
          if (!isEnabled()) { isExtractingTokens = false; return; }
          try {
            const tooltip = $('.token-count-tooltip');
            if (tooltip) {
              const rows = Array.from(tooltip.querySelectorAll('.tooltip-row')) as Element[];
              rows.forEach((r: Element) => {
                const spans = Array.from(r.querySelectorAll('span')) as Element[];
                const label = spans[0]?.textContent?.trim() || '';
                const val = spans[1]?.textContent?.trim() || '';
                if (label.includes('Usage')) cachedTokenBreakdown.usageStr = val;
                else if (label.includes('Input tokens')) cachedTokenBreakdown.inputTokens = val;
                else if (label.includes('Output tokens')) cachedTokenBreakdown.outputTokens = val;
                else if (label.includes('Total cost')) {
                  const num = parseFloat(val.replace('$', ''));
                  cachedTokenBreakdown.estCost = isNaN(num) ? val : ('$' + num.toFixed(2));
                }
              });
            }
            getOverlayBackdrop(tooltip)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          } catch (err) {}
          if (!cachedTokenBreakdown.usageStr) cachedTokenBreakdown.usageStr = currentText;
          const currentCard = $('.sl-tokens-card');
          if (currentCard) renderTokensCard(currentCard, cachedTokenBreakdown);
          isExtractingTokens = false;
        }, 50);
      } catch (e) {
        isExtractingTokens = false;
      }
    } else {
      isExtractingTokens = false;
    }
  }




  function injectViewerElements() {
    const dialog = $('ms-view-media-dialog');
    if (!dialog) return;

    const pane = dialog.closest('.cdk-overlay-pane');
    if (pane && pane.previousElementSibling && pane.previousElementSibling.classList.contains('cdk-overlay-backdrop')) {
      pane.previousElementSibling.classList.add('sl-backdrop-tint');
    }

    const main = dialog.querySelector('main');
    if (main && !viewerHandlers.has(main)) {
      const onClick = (e: Event) => {
        if (e.target === main) {
          const closeBtn = dialog.querySelector('button[aria-label="Close"]');
          if (closeBtn) closeBtn.click();
        }
      };
      main.addEventListener('click', onClick);
      viewerHandlers.set(main, onClick);
    }
  }


  let savingPillEl: HTMLElement | null = null;
  let savingHideTimeout: ReturnType<typeof setTimeout> | null = null;

  function getOrCreateSavingPill(): HTMLElement {
    if (savingPillEl && savingPillEl.isConnected) return savingPillEl;
    const existing = $('.sl-saving-pill');
    if (existing) {
      savingPillEl = existing;
      return savingPillEl!;
    }

    const pill = document.createElement('div');
    pill.className = 'sl-saving-pill';

    const icon = document.createElement('span');
    icon.className = 'material-symbols-outlined notranslate sl-spin-icon';
    icon.textContent = 'sync';

    const text = document.createElement('span');
    text.className = 'sl-saving-text';
    text.textContent = t('mwc_saving', 'Saving...');

    pill.appendChild(icon);
    pill.appendChild(text);
    document.body.appendChild(pill);
    savingPillEl = pill;
    return savingPillEl;
  }

  function showSavingIndicator() {
    if (!isEnabled()) return;
    if (savingHideTimeout) {
      clearTimeout(savingHideTimeout);
      savingHideTimeout = null;
    }
    const pill = getOrCreateSavingPill();
    pill.classList.add('sl-visible');
  }

  function hideSavingIndicator(delay = 600) {
    if (savingHideTimeout) clearTimeout(savingHideTimeout);
    savingHideTimeout = setTimeout(() => {
      const pill = $('.sl-saving-pill');
      if (pill) pill.classList.remove('sl-visible');
      savingHideTimeout = null;
    }, delay);
  }

  function checkNativeSavingState() {
    const indicators = $$('.toolbar-saving-indicator, ms-drive-save-indicator, .saving-status.visible') as Element[];
    const isActivelySaving = indicators.some(el => {
      // Menu checkmarks such as Saved to Drive are not live save status.
      if (el.closest('.mat-mdc-menu-panel, .toolbar-overflow-menu, .mat-mdc-menu-content')) return false;
      const text = (el.textContent || '').toLowerCase();
      const hasSpinner = !!el.querySelector('mat-progress-spinner, mat-spinner, .spinner, .saving-spinner');
      const isSavingClass = el.classList.contains('saving') || el.classList.contains('is-saving') || (el.classList.contains('saving-status') && el.classList.contains('visible'));
      return hasSpinner || isSavingClass || text.includes('saving');
    });

    if (isActivelySaving) {
      showSavingIndicator();
    } else if (savingPillEl && savingPillEl.classList.contains('sl-visible') && !savingHideTimeout) {
      hideSavingIndicator(400);
    }
  }

  function onSavingState(e: any) {
    if (e.detail && e.detail.saving) {
      showSavingIndicator();
    } else {
      hideSavingIndicator(500);
    }
  }


  let lastTocButtonCount = 0;
  let lastActiveTocIndex = -1;
  let tocScroller: Element | null = null;
  let tocScrollHandler: EventListener | null = null;
  let tocResizeHandler: EventListener | null = null;
  let tocScrollFrame: number | null = null;
  let tocResizeFrame: number | null = null;
  let lastTocNativeButtons: HTMLElement[] = [];
  let lastTocTitles = '';
  let pendingTurnJump: { controlsId: string; nativeButton: HTMLElement; wasDeferred: boolean; route: string } | null = null;
  let pendingTurnJumpFrame: number | null = null;
  const bufferedTurnSelector = 'ms-chat-turn[data-sl-buffered-turn]';

  function isBufferedTurnHidden(element: Element | null) {
    return !!element?.closest(bufferedTurnSelector);
  }

  function detachTocScrollListener() {
    if (tocScroller && tocScrollHandler) tocScroller.removeEventListener('scroll', tocScrollHandler);
    if (tocScrollFrame !== null) cancelAnimationFrame(tocScrollFrame);
    tocScroller = null;
    tocScrollHandler = null;
    tocScrollFrame = null;
  }

  function detachTurnNavigatorListeners() {
    cancelPendingTurnJump();
    detachTocScrollListener();
    if (tocResizeHandler) window.removeEventListener('resize', tocResizeHandler);
    if (tocResizeFrame !== null) cancelAnimationFrame(tocResizeFrame);
    tocResizeHandler = null;
    tocResizeFrame = null;
  }

  function shouldShowTurnNavigator() {
    if (!isEnabled()) return false;
    if (window.innerWidth <= 768) return false;
    return isChatPromptActive();
  }

  function cleanTurnTitle(raw: string | null, index: number) {
    if (!raw) return `Prompt ${index + 1}`;
    let clean = raw
      .replace(/^[#\s*>-]+/gm, '')
      .replace(/\r?\n+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return clean || `Prompt ${index + 1}`;
  }

  function jumpToTurn(controlsId: string | null, nBtn: HTMLElement) {
    cancelPendingTurnJump();
    let target = controlsId ? document.getElementById(controlsId) : null;
    const wasDeferred = !target || isBufferedTurnHidden(target);

    // The buffer retains native hosts; reveal them before Angular scrolls to one.
    if (window.StudioLab && typeof window.StudioLab.restoreDetached === 'function') {
      window.StudioLab.restoreDetached();
    }
    window.dispatchEvent(new CustomEvent('__sl_restoreAllTurns'));
    target = controlsId ? document.getElementById(controlsId) : null;

    if (!controlsId) return;
    if (!target || isBufferedTurnHidden(target)) {
      pendingTurnJump = { controlsId, nativeButton: nBtn, wasDeferred, route: currentRouteKey() + window.location.search };
      window.addEventListener('__sl_chatRenderCommitted', schedulePendingTurnJump);
      window.addEventListener('popstate', cancelPendingTurnJump);
      return;
    }
    finishTurnJump(controlsId, nBtn, wasDeferred);
  }

  function cancelPendingTurnJump() {
    pendingTurnJump = null;
    if (pendingTurnJumpFrame !== null) cancelAnimationFrame(pendingTurnJumpFrame);
    pendingTurnJumpFrame = null;
    window.removeEventListener('__sl_chatRenderCommitted', schedulePendingTurnJump);
    window.removeEventListener('popstate', cancelPendingTurnJump);
  }

  function schedulePendingTurnJump() {
    if (!pendingTurnJump || pendingTurnJumpFrame !== null) return;
    pendingTurnJumpFrame = requestAnimationFrame(() => {
      pendingTurnJumpFrame = null;
      resumePendingTurnJump();
    });
  }

  function resumePendingTurnJump() {
    const pending = pendingTurnJump;
    if (!pending) return;
    if (!isEnabled() || pending.route !== currentRouteKey() + window.location.search) {
      cancelPendingTurnJump();
      return;
    }
    const target = document.getElementById(pending.controlsId);
    if (!target || isBufferedTurnHidden(target)) return;
    cancelPendingTurnJump();
    finishTurnJump(pending.controlsId, pending.nativeButton, pending.wasDeferred);
  }

  function finishTurnJump(controlsId: string, nBtn: HTMLElement | null, wasDeferred: boolean) {
    const nativeButton = nBtn?.isConnected && nBtn.getAttribute('aria-controls') === controlsId ? nBtn
      : ($$('ms-items-scrollbar .items-scrollbar-item button') as HTMLElement[])
        .find(button => button.getAttribute('aria-controls') === controlsId);
    // The native button updates Angular's active-turn state after its target exists.
    if (nativeButton) {
      try { nativeButton.click(); } catch (e) { }
    }
    const target = document.getElementById(controlsId);
    if (!target || isBufferedTurnHidden(target)) return;

    const scroller = $('ms-autoscroll-container');
    if (!scroller) return;

    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();

    const isAlreadyVisible = targetRect.bottom > scrollerRect.top + 60 && targetRect.top < scrollerRect.bottom - 60;

    if (isAlreadyVisible) {
      // Keep the viewport steady when any part of the target is already visible.
      target.classList.add('sl-turn-highlight');
      setTimeout(() => target.classList.remove('sl-turn-highlight'), 2000);
      return;
    }

    const scrollBehavior = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth';
    target.scrollIntoView({ behavior: scrollBehavior, block: wasDeferred ? 'start' : 'nearest' });
    target.classList.add('sl-turn-highlight');
    setTimeout(() => target.classList.remove('sl-turn-highlight'), 2000);
  }

  function getActiveTurnIndex(nativeBtns: HTMLElement[], scroller: Element | null) {
    if (!nativeBtns.length) return 0;
    if (!scroller) return 0;

    const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (distFromBottom < 80) {
      return nativeBtns.length - 1;
    }

    const targetScroll = scroller.scrollTop + 140;

    let activeIdx = -1;
    for (let i = 0; i < nativeBtns.length; i++) {
      const cid = nativeBtns[i].getAttribute('aria-controls');
      const el = cid ? document.getElementById(cid) : null;
      if (!el || isBufferedTurnHidden(el)) continue;
      if (activeIdx === -1) activeIdx = i;
      if (el.offsetTop <= targetScroll) {
        activeIdx = i;
      } else {
        break;
      }
    }
    return Math.max(0, activeIdx);
  }

  function updateTurnNavigator() {
    const tocEl = $('.sl-chatgpt-toc');

    if (!isEnabled()) return;
    if (!tocResizeHandler) {
      tocResizeHandler = () => {
        if (!isEnabled() || tocResizeFrame !== null) return;
        tocResizeFrame = requestAnimationFrame(() => {
          tocResizeFrame = null;
          if (isEnabled()) updateTurnNavigator();
        });
      };
      window.addEventListener('resize', tocResizeHandler);
    }

    if (!shouldShowTurnNavigator()) {
      detachTocScrollListener();
      if (tocEl) tocEl.style.display = 'none';
      return;
    }

    const chatSession = $('ms-chat-session');
    if (!chatSession) {
      detachTocScrollListener();
      if (tocEl) tocEl.remove();
      lastTocButtonCount = 0;
      lastActiveTocIndex = -1;
      return;
    }

    const nativeBtns = $$('ms-items-scrollbar .items-scrollbar-item button') as HTMLElement[];
    if (nativeBtns.length <= 1) {
      detachTocScrollListener();
      if (tocEl) tocEl.remove();
      lastTocButtonCount = 0;
      lastActiveTocIndex = -1;
      return;
    }

    const scroller = $('ms-autoscroll-container');

    let existingToc = $('.sl-chatgpt-toc');
    const titles = nativeBtns.map((button: HTMLElement) => button.getAttribute('aria-label') || '').join('\n');
    const needsRebuild = !existingToc || existingToc.parentElement !== chatSession ||
      nativeBtns.length !== lastTocButtonCount || titles !== lastTocTitles ||
      nativeBtns.some((button: HTMLElement, index: number) => button !== lastTocNativeButtons[index]);

    if (needsRebuild) {
      if (existingToc) existingToc.remove();
      lastTocButtonCount = nativeBtns.length;
      lastTocNativeButtons = nativeBtns;
      lastTocTitles = titles;
      lastActiveTocIndex = -1;

      const toc = document.createElement('div');
      toc.className = 'sl-chatgpt-toc';

      const wrapper = document.createElement('div');
      wrapper.className = 'sl-toc-wrapper';

      const dashesContainer = document.createElement('div');
      dashesContainer.className = 'sl-toc-dashes-container';

      const VISIBLE_DASHES = 9;
      const visibleCount = Math.min(nativeBtns.length, VISIBLE_DASHES);
      dashesContainer.style.height = `${visibleCount * 3 + (visibleCount - 1) * 5}px`;

      const dashesList = document.createElement('div');
      dashesList.className = 'sl-toc-dashes-list';

      const popover = document.createElement('div');
      popover.className = 'sl-toc-popover';

      const popoverList = document.createElement('ul');
      popoverList.className = 'sl-toc-popover-list';

      nativeBtns.forEach((nBtn, idx) => {
        const cleanTitle = cleanTurnTitle(nBtn.getAttribute('aria-label'), idx);
        const controlsId = nBtn.getAttribute('aria-controls');

        const dash = document.createElement('button');
        dash.type = 'button';
        dash.className = 'sl-toc-dash';
        dash.setAttribute('aria-label', cleanTitle);
        dash.dataset.index = idx.toString();
        dash.onclick = (e) => {
          e.stopPropagation();
          jumpToTurn(controlsId, nBtn);
        };
        dashesList.appendChild(dash);

        const li = document.createElement('li');
        const pBtn = document.createElement('button');
        pBtn.type = 'button';
        pBtn.className = 'sl-toc-item';
        pBtn.dataset.index = idx.toString();

        const txtSpan = document.createElement('span');
        txtSpan.className = 'sl-toc-item-text';
        txtSpan.textContent = cleanTitle;

        pBtn.appendChild(txtSpan);
        pBtn.onclick = (e) => {
          e.stopPropagation();
          jumpToTurn(controlsId, nBtn);
        };
        li.appendChild(pBtn);
        popoverList.appendChild(li);
      });

      dashesContainer.appendChild(dashesList);
      popover.appendChild(popoverList);
      wrapper.appendChild(dashesContainer);
      wrapper.appendChild(popover);
      toc.appendChild(wrapper);

      let hoverTimeout: ReturnType<typeof setTimeout> | null = null;
      toc.addEventListener('mouseenter', () => {
        if (hoverTimeout) clearTimeout(hoverTimeout);
        toc.classList.add('sl-hovered');
        const activeItem = popover.querySelector('.sl-toc-item.active');
        if (activeItem) {
          const scrollBehavior = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth';
          activeItem.scrollIntoView({ block: 'nearest', behavior: scrollBehavior });
        }
      });

      toc.addEventListener('mouseleave', () => {
        hoverTimeout = setTimeout(() => {
          toc.classList.remove('sl-hovered');
        }, 120);
      });

      chatSession.appendChild(toc);
      existingToc = toc;
    }

    existingToc.style.display = '';

    syncTocActiveState();

    // Throttle scroll updates to animation frames to avoid navigator jitter.
    let lastTocScrollCheck = 0;
    if (scroller !== tocScroller) {
      detachTocScrollListener();
      tocScroller = scroller;
    }
    if (!tocScrollHandler && scroller) {
      tocScrollHandler = () => {
        if (!isEnabled()) return;
        const now = Date.now();
        if (now - lastTocScrollCheck < 80) return;
        lastTocScrollCheck = now;
        if (tocScrollFrame !== null) return;
        tocScrollFrame = requestAnimationFrame(() => {
          tocScrollFrame = null;
          if (isEnabled()) syncTocActiveState();
        });
      };
      scroller.addEventListener('scroll', tocScrollHandler, { passive: true });
    }
  }

  function syncTocActiveState() {
    const existingToc = $('.sl-chatgpt-toc');
    if (!existingToc || existingToc.style.display === 'none') return;

    const nativeBtns = $$('ms-items-scrollbar .items-scrollbar-item button');
    if (!nativeBtns.length) return;

    const scroller = $('ms-autoscroll-container');
    const activeIndex = getActiveTurnIndex(nativeBtns, scroller);

    if (activeIndex !== lastActiveTocIndex) {
      lastActiveTocIndex = activeIndex;
      const dashes = existingToc.querySelectorAll('.sl-toc-dash') as NodeListOf<Element>;
      const items = existingToc.querySelectorAll('.sl-toc-item') as NodeListOf<Element>;
      const dashesList = existingToc.querySelector('.sl-toc-dashes-list') as HTMLElement | null;

      dashes.forEach((dash: Element, idx: number) => {
        if (idx === activeIndex) dash.classList.add('active');
        else dash.classList.remove('active');
      });

      items.forEach((it: Element, idx: number) => {
        if (idx === activeIndex) it.classList.add('active');
        else it.classList.remove('active');
      });

      if (dashesList && nativeBtns.length > 9) {
        const DASH_STRIDE = 8; // 3px + 5px
        const maxOffset = (nativeBtns.length - 9) * DASH_STRIDE;
        const targetOffset = Math.max(0, Math.min(maxOffset, (activeIndex - 4) * DASH_STRIDE));
        dashesList.style.transform = `translateY(-${targetOffset}px)`;
      }
    }
  }


  let pendingMediaMenu: { trigger: Element; chunk: Element; at: number; existingPanels: Set<Element> } | null = null;

  function downloadUrl(url: string, filename?: string) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'download';
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 100);
  }

  function downloadData(data: any, filename?: string, mimeType?: string) {
    let blob;
    if (typeof data === 'string') {
      if (data.startsWith('data:')) {
        downloadUrl(data, filename);
        return;
      }
      blob = new Blob([data], { type: mimeType || 'text/plain' });
    } else if (data instanceof Blob) {
      blob = data;
    } else {
      blob = new Blob([data], { type: mimeType || 'application/octet-stream' });
    }
    const blobUrl = URL.createObjectURL(blob);
    downloadUrl(blobUrl, filename);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
  }

  function trackMediaMenu(target: Element) {
    const trigger = target.closest('button[aria-haspopup="menu"], ms-chat-turn-options button');
    const turn = trigger?.closest('ms-chat-turn');
    if (!trigger || !turn) { pendingMediaMenu = null; return; }
    if (pendingMediaMenu?.trigger === trigger && Date.now() - pendingMediaMenu.at < 500) return;
    const chunks = Array.from(turn.querySelectorAll('ms-image-chunk, ms-file-chunk, ms-video-chunk'));
    const chunk = target.closest('ms-image-chunk, ms-file-chunk, ms-video-chunk') ||
      (chunks.length === 1 ? chunks[0] : null);
    // A turn-wide menu with several attachments has no authoritative chunk.
    if (!chunk) { pendingMediaMenu = null; return; }
    pendingMediaMenu = {
      trigger, chunk, at: Date.now(),
      existingPanels: new Set($$('.cdk-overlay-container .mat-mdc-menu-panel') as Element[])
    };
  }

  function handleMediaMenuPanel(panel: Element | null, chunk: Element | null) {
    if (!panel || !chunk?.isConnected || !isEnabled()) return false;

    if (panel.querySelector('.sl-media-download-item')) return true;

    const content = panel.querySelector('.mat-mdc-menu-content') || panel;
    const items = panel.querySelectorAll('button[role="menuitem"], .mat-mdc-menu-item, button');
    if (items.length === 0) return false;

    panel.classList.add('sl-media-menu');
    decoratedMediaPanels.add(panel);

    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'mat-mdc-menu-item mat-mdc-focus-indicator sl-media-download-item';
    downloadBtn.setAttribute('role', 'menuitem');
    downloadBtn.innerHTML = `
      <span class="mat-mdc-menu-item-text">
        <span aria-hidden="true" class="start-icon material-symbols-outlined notranslate">download</span>
        <span>${escapeHtml(t('mwc_download', 'Download'))}</span>
      </span>
      <div matripple="" class="mat-ripple mat-mdc-menu-ripple"></div>
    `;

    downloadBtn.onclick = (e) => {
      e.stopPropagation();
      if (!isEnabled() || !chunk.isConnected) return;
      const pane = panel.closest('.cdk-overlay-pane');
      const backdrop = pane?.previousElementSibling?.classList.contains('cdk-overlay-backdrop')
        ? pane.previousElementSibling : $('.mat-mdc-menu-backdrop');
      if (backdrop) (backdrop as HTMLElement).click();

      if (chunk.matches('ms-image-chunk')) {
        chunk.setAttribute('data-sl-dl-target', 'true');
        window.dispatchEvent(new CustomEvent('__sl_download_media', { detail: { filename: 'image.png' } }));
      }
      else if (chunk.matches('ms-file-chunk')) {
        const nameEl = chunk.querySelector('.name');
        const filename = nameEl ? (nameEl.textContent || '').trim() : 'file';

        chunk.setAttribute('data-sl-dl-target', 'true');
        window.dispatchEvent(new CustomEvent('__sl_download_media', { detail: { filename } }));
      }
      else if (chunk.matches('ms-video-chunk')) {
        const iframe = chunk.querySelector('iframe');
        if (iframe && iframe.src) {
          window.open(iframe.src, '_blank');
        }
      }
    };

    content.insertBefore(downloadBtn, content.firstChild);
    return true;
  }

  function checkOpenMediaMenu() {
    const pending = pendingMediaMenu;
    if (!isEnabled() || !pending) return;
    if (!pending.chunk.isConnected || !pending.trigger.isConnected || Date.now() - pending.at > 2000) {
      pendingMediaMenu = null;
      return;
    }
    const controls = pending.trigger.getAttribute('aria-controls');
    const panel = ($$('.cdk-overlay-container .mat-mdc-menu-panel') as Element[])
      .find(candidate => controls ? candidate.id === controls : !pending.existingPanels.has(candidate));
    if (panel && handleMediaMenuPanel(panel, pending.chunk)) pendingMediaMenu = null;
  }

  function isThoughtOnlyModelTurn(turn: Element | null) {
    if (!turn) return false;
    const hasThought = Boolean(turn.querySelector('ms-thought-chunk, .thought-panel, .thought-chunk'));
    if (!hasThought && !turn.classList?.contains('thought-activity-host')) return false;
    const hasResponseOutsideThought = Array.from(
      turn.querySelectorAll('ms-text-chunk, ms-cmark-node, ms-code-block')
    ).some(el => !el.closest('ms-thought-chunk, .thought-panel, .thought-chunk'));
    return !hasResponseOutsideThought;
  }

  function scheduleThoughtChunkCollapseFallback(thoughtChunk: any) {
    if (!thoughtChunk || !globalHandlerScope) return;
    thoughtChunk._slCollapseFallbackCancel?.();
    const operation = nativeOperation();
    const work = scope();
    const cancel = globalHandlerScope.add(() => work.dispose());
    thoughtChunk._slCollapseFallbackCancel = cancel;
    work.on(operation.signal, 'abort', cancel, { once: true });
    work.timeout(() => {
      cancel();
      thoughtChunk._slCollapseFallbackCancel = null;
      if (!thoughtChunk.isConnected || !operationActive(operation)) return;
      const mainPanel =
        thoughtChunk.querySelector('mat-expansion-panel.thought-panel') ||
        thoughtChunk.querySelector('mat-expansion-panel:not([disabled])');
      const mainHeader = mainPanel?.querySelector('mat-expansion-panel-header');
      const isStillExpanded = Boolean(
        mainPanel?.classList.contains('mat-expanded') ||
        mainHeader?.getAttribute('aria-expanded') === 'true'
      );
      if (isStillExpanded && mainHeader) {
        mainHeader.click();
      }
    }, 75);
  }

  function syncTurnTimestampsAndStatus() {
    const turns = $$('ms-chat-turn:not([data-sl-buffered-turn])') as Element[];
    const lastIdx = turns.length - 1;
    const customThemeOn = document.body?.getAttribute('data-sl-editor-theme') === 'true';
    let userRun: Element[] = [];
    let modelRun: Element[] = [];

    const applyRunPositions = (run: Element[]) => {
      if (customThemeOn || run.length === 0) return;
      if (run.length === 1) {
        run[0].setAttribute('data-sl-bubble-pos', 'single');
      } else {
        run.forEach((rTurn, i) => {
          if (i === 0) rTurn.setAttribute('data-sl-bubble-pos', 'first');
          else if (i === run.length - 1) rTurn.setAttribute('data-sl-bubble-pos', 'last');
          else rTurn.setAttribute('data-sl-bubble-pos', 'middle');
        });
      }
    };

    const flushUserRun = () => {
      applyRunPositions(userRun);
      userRun = [];
    };

    const flushModelRun = () => {
      applyRunPositions(modelRun);
      modelRun = [];
    };

    turns.forEach((turn, idx) => {
      if (idx === lastIdx) {
        turn.setAttribute('data-sl-latest-turn', 'true');
      } else if (turn.hasAttribute('data-sl-latest-turn')) {
        turn.removeAttribute('data-sl-latest-turn');
      }

      const container = turn.querySelector('.chat-turn-container');
      const isModel = container && container.classList.contains('model');
      const isUser = container && container.classList.contains('user');
      const thoughtOnly = isModel && isThoughtOnlyModelTurn(turn);

      if (thoughtOnly) {
        turn.setAttribute('data-sl-thought-turn', 'true');
      } else if (turn.hasAttribute('data-sl-thought-turn')) {
        turn.removeAttribute('data-sl-thought-turn');
      }

      if (!customThemeOn) {
        if (isUser) {
          flushModelRun();
          const hasTextBubble = Boolean(turn.querySelector('ms-prompt-chunk:not(:has(ms-file-chunk)):not(:has(ms-video-chunk)):not(:has(ms-image-chunk)):not(:has(textarea))'));
          if (hasTextBubble) {
            userRun.push(turn);
          } else {
            flushUserRun();
            turn.removeAttribute('data-sl-bubble-pos');
          }
        } else if (isModel) {
          flushUserRun();
          if (!thoughtOnly) {
            modelRun.push(turn);
          } else {
            turn.removeAttribute('data-sl-bubble-pos');
          }
        } else {
          flushUserRun();
          flushModelRun();
          turn.removeAttribute('data-sl-bubble-pos');
        }
      }

      if (!isModel) return;

      turn.querySelectorAll('ms-thought-chunk mat-expansion-panel').forEach(panel => {
        if (panel.classList.contains('thought-panel')) return;
        if (
          panel.hasAttribute('disabled') ||
          panel.querySelector('.thought-panel-footer, .thought-collapsed-text-container, .thought-collapsed-text')
        ) {
          if (!panel.hasAttribute('data-sl-footer-bound')) {
            panel.setAttribute('data-sl-footer-bound', '1');
            panel.addEventListener('click', () => {
              const thoughtChunk = panel.closest('ms-thought-chunk');
              scheduleThoughtChunkCollapseFallback(thoughtChunk);
            });
          }
        }
      });

      const authorLabel = turn.querySelector('.author-label');
      if (!authorLabel) return;

      const footerMsg = turn.querySelector('.turn-footer .status-message, .turn-action-strip .status-message');
      const isEdited = footerMsg && (footerMsg.textContent || '').toLowerCase().includes('edit');

      let editedBadge = authorLabel.querySelector('.sl-model-edited-badge');
      if (isEdited) {
        if (!editedBadge) {
          editedBadge = document.createElement('span');
          editedBadge.className = 'sl-model-edited-badge';
          editedBadge.textContent = t('mwc_edited', ' • Edited');
          authorLabel.appendChild(editedBadge);
        } else {
          editedBadge.textContent = t('mwc_edited', ' • Edited');
        }
      } else if (editedBadge) {
        editedBadge.remove();
      }
    });
    flushUserRun();
    flushModelRun();
  }

  function performDOMUpdates() {
    if (!isEnabled()) return;
    document.body?.classList.add('sl-modern-chat');
    if (getPreviewControls()) {
      reorganizeHeader();
      return;
    }
    syncFeaturedModelsFromDialog(findModelDialog());
    modifyPlusMenu();
    modifyHeaderMenu();
    reorganizeHeader();
    updateSidebarTokens();
    updateTurnNavigator();
    syncTurnTimestampsAndStatus();
    syncActiveToolsChips();
    checkOpenMediaMenu();
    injectViewerElements();
    checkNativeSavingState();
  }

  function cleanup() {
    cancelNativeOperations();
    cachedThinking = null;
    detachGlobalHandlers();
    detachTurnNavigatorListeners();
    closeCustomDropdowns();
    pendingMediaMenu = null;
    if (domUpdateTimeout !== null) clearTimeout(domUpdateTimeout);
    domUpdateTimeout = null;
    if (tokenExtractionTimeout !== null) clearTimeout(tokenExtractionTimeout);
    tokenExtractionTimeout = null;
    isExtractingTokens = false;
    lastTokenCountText = '';
    if (overlayObserver) { overlayObserver(); overlayObserver = null; }
    if (mainObserver) { mainObserver(); mainObserver = null; }
    for (const root of injectedRoots) root.remove();
    injectedRoots.clear();
    for (const content of modifiedMenuContents) {
      content.removeAttribute('data-sl-injected');
      content.removeAttribute('data-sl-header-injected');
      content.closest('.mat-mdc-menu-panel')?.removeAttribute('data-sl-injected');
      content.querySelectorAll('.sl-injected-header-item, .sl-header-menu-divider').forEach(node => node.remove());
    }
    modifiedMenuContents.clear();
    for (const [main, handler] of viewerHandlers) main.removeEventListener('click', handler);
    viewerHandlers.clear();
    for (const panel of decoratedMediaPanels) {
      panel.classList.remove('sl-media-menu');
      panel.querySelectorAll('.sl-media-download-item').forEach(node => node.remove());
    }
    decoratedMediaPanels.clear();
    for (const [button, original] of hiddenNativeButtons) {
      if (original.value) button.style.setProperty('display', original.value, original.priority);
      else button.style.removeProperty('display');
    }
    hiddenNativeButtons.clear();
    if (savingHideTimeout) {
      clearTimeout(savingHideTimeout);
      savingHideTimeout = null;
    }
    const savingPill = $('.sl-saving-pill');
    if (savingPill) savingPill.remove();
    savingPillEl = null;

    const otherBtn = $('.sl-other-uploads');
    if (otherBtn) otherBtn.remove();
    const divider = $('.sl-divider');
    if (divider) divider.remove();
    document.documentElement?.removeAttribute('data-sl-tools-silenced');
    ($$('.sl-active-tools, .sl-injected-header-item, .sl-header-menu-divider, .sl-header-trash-btn, .sl-header-model-btn, .sl-header-thinking-btn, .sl-header-settings-btn, .sl-custom-dropdown, .sl-drawer-backdrop') as Element[]).forEach(el => el.remove());
    document.body?.classList.remove('sl-modern-chat', 'sl-settings-open', 'sl-empty-chat', 'sl-reading-thinking-options', 'sl-switching-model', 'sl-syncing-model-picker');
    ($$('.sl-backdrop-tint') as Element[]).forEach(node => node.classList.remove('sl-backdrop-tint'));
    const tokenHeader = $('.sl-token-section-header');
    if (tokenHeader) tokenHeader.remove();
    const tokenCard = $('.sl-tokens-card');
    if (tokenCard) tokenCard.remove();
    const tokenTooltips = $$('.token-count-tooltip') as Element[];
    tokenTooltips.forEach(t => {
      getOverlayBackdrop(t)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    const toc = $('.sl-chatgpt-toc');
    if (toc) toc.remove();
    ($$('.sl-card-delete-btn, .sl-user-copy-btn, .sl-model-copy-btn, .sl-turn-status-badge, .sl-model-edited-badge, .sl-media-download-item') as Element[]).forEach(el => el.remove());
    if (overlayObserver) {
      (overlayObserver as () => void)();
      overlayObserver = null;
    }
    if (mainObserver) {
      (mainObserver as () => void)();
      mainObserver = null;
    }
    lastTocButtonCount = 0;
    lastActiveTocIndex = -1;
    lastTocNativeButtons = [];
    lastTocTitles = '';
  }


  const modernChatModule = {
    id: 'modern-web-chat',
    group: 'modules',
    order: 40,
    title: 'New layout',
    subtitle: 'Responsive chat, input bar, media gallery, and interactive answers',
    icon: 'forum',
    stateKey: 'modernWebChatEnabled',
    defaults: { modernWebChatEnabled: false },
    init(ctx: any) {
      disposed = false;
      detachGlobalHandlers();
      ctxRef = ctx;
      if (window._slThoughtFooterClickListener) {
        document.removeEventListener('click', window._slThoughtFooterClickListener, false);
      }
      window._slThoughtFooterClickListener = (e: any) => {
        if (!isEnabled()) return;
        const footerHit = e.target?.closest?.(
          'ms-thought-chunk .thought-panel-footer, ms-thought-chunk .thought-collapsed-text-container, ms-thought-chunk .thought-collapsed-text, ms-thought-chunk mat-expansion-panel:not(.thought-panel)[disabled] mat-expansion-panel-header'
        );
        if (footerHit) {
          const thoughtChunk = footerHit.closest('ms-thought-chunk');
          scheduleThoughtChunkCollapseFallback(thoughtChunk);
        }
      };

      if (window._slMediaPointerListener) {
        document.removeEventListener('pointerdown', window._slMediaPointerListener, true);
      }
      window._slMediaPointerListener = (e: any) => {
        if (!isEnabled()) return;
        trackMediaMenu(e.target);
        if ((e.isTrusted || (!document.body.classList.contains('sl-syncing-model-picker') && !document.body.classList.contains('sl-reading-thinking-options'))) &&
          !e.target.closest('.sl-custom-dropdown') && !e.target.closest('.sl-header-model-btn') && !e.target.closest('.sl-header-thinking-btn')) {
          closeCustomDropdowns();
        }
        if (e.target.closest('ms-prompt-box button, .prompt-box-button, button[aria-haspopup="menu"]')) {
          globalHandlerScope?.frame(() => {
            if (!isEnabled()) return;
            modifyPlusMenu();
            modifyHeaderMenu();
          });
        }
      };

      if (getPreviewControls()) window._slMediaPointerListener = null;

      if (window._slKeydownListener) {
        window.removeEventListener('keydown', window._slKeydownListener);
      }
      window._slKeydownListener = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          if (!e.isTrusted && document.body.classList.contains('sl-reading-thinking-options')) return;
          closeCustomDropdowns(true);
          toggleSettingsDrawer(false);
        }
      };
      this.updateStyles();
    },
    onStateChange(ctx: any) {
      if (ctx) ctxRef = ctx;
      this.updateStyles();
    },
    onRouteChange(ctx: any) {
      cancelPendingTurnJump();
      if (nativeOperationRoute !== currentRouteKey()) {
        cancelNativeOperations();
        cachedThinking = null;
        cachedTokenBreakdown = { usageStr: '', inputTokens: '', outputTokens: '', estCost: '' };
      }
      if (getPreviewControls()) return;
      closeCustomDropdowns();
      pendingMediaMenu = null;
      syncModelRoute();
      if (isEnabled()) {
        try { performDOMUpdates(); } catch (e) { }
      }
    },
    setupObservers() {
      if (!isEnabled()) return;
      if (mainObserver) mainObserver();
      if (domUpdateTimeout !== null) clearTimeout(domUpdateTimeout);
      domUpdateTimeout = null;
      let chatOnlyUpdate = true;
      const mainObserverOpts = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-checked', 'aria-disabled', 'disabled', 'aria-selected', 'data-sl-buffered-turn'] };
      const onMainMutations = (mutations: MutationRecord[]) => {
        const relevant = mutations.filter(mutation => {
          const element = (mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement) as Element | null;
          if (!element) return false;
          if (element.closest('ms-autosize-textarea, textarea, input, .mat-ripple, .mat-mdc-button-ripple, .mat-mdc-focus-indicator, #sl-ct-snow-layer, #sl-ct-bg-layer, .sl-quote-highlight, .sl-rp-turn-header, .sl-word-counter, .sl-saving-pill, .sl-active-tools')) {
            return false;
          }
          return true;
        });
        if (!relevant.length) return;
        if (pendingTurnJump && relevant.some(mutation => mutation.addedNodes?.length)) schedulePendingTurnJump();
        chatOnlyUpdate = chatOnlyUpdate && relevant.every(mutation => {
          const element = (mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement) as Element | null;
          return !!element?.closest('ms-chat-session');
        });
        if (domUpdateTimeout !== null) return;
        domUpdateTimeout = setTimeout(() => {
          domUpdateTimeout = null;
          if (!isEnabled()) return;
          const updateChatOnly = chatOnlyUpdate;
          chatOnlyUpdate = true;
          if (mainObserver) mainObserver();
          try {
            if (updateChatOnly) {
              updateTurnNavigator();
              syncTurnTimestampsAndStatus();
            } else performDOMUpdates();
          } catch (e) { }
          if (mainObserver && isEnabled()) {
            mainObserver = observe(document.body || document.documentElement, mainObserverOpts, onMainMutations);
          }
        }, 120);
      };
      mainObserver = observe(document.body || document.documentElement, mainObserverOpts, onMainMutations);

      // Decorate new overlay panels synchronously to avoid an unstyled + menu flash.
      if (overlayObserver) overlayObserver();
      const overlayTarget = $('.cdk-overlay-container') || document.body || document.documentElement;
      // A null root creates a non-observing instance, like the original which
      // always constructed the observer but only observed outside previews.
      overlayObserver = observe(getPreviewControls() ? null : overlayTarget, { childList: true, subtree: true }, (mutations: MutationRecord[]) => {
        if (!isEnabled()) return;
        for (const m of mutations) {
          if (Array.from(m.addedNodes || []).some(node => node.nodeType === 1 &&
            ((node as Element).closest('.cdk-overlay-container, .mat-mdc-menu-panel') || (node as Element).querySelector('.cdk-overlay-container, .mat-mdc-menu-panel')))) {
            modifyPlusMenu();
            modifyHeaderMenu();
            checkOpenMediaMenu();
            break;
          }
        }
      });
    },
    updateStyles() {
      const on = isEnabled();
      window.dispatchEvent(new CustomEvent('__sl_modernWebChatToggle', { detail: { enabled: on } }));
      let el = (styleEl || document.getElementById('sl-modern-web-chat-styles')) as HTMLLinkElement | null;
      if (on) {
        attachGlobalHandlers();
        if (!el) {
          el = document.createElement('link');
          el.id = 'sl-modern-web-chat-styles';
          el.rel = 'stylesheet';
          try {
            el.href = (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime.getURL)
              ? chrome.runtime.getURL('styles/modern-web-chat.css')
              : '';
          } catch (error) {
            if (window.StudioLab.handleExtensionError?.(error)) return;
            throw error;
          }
          el.onload = () => {
            if (isEnabled()) try { performDOMUpdates(); } catch (e) { }
          };
          (document.head || document.documentElement).appendChild(el);
        }
        styleEl = el;
        this.setupObservers();
        try { performDOMUpdates(); } catch (e) { }
      } else {
        if (el) el.remove();
        const existing = document.getElementById('sl-modern-web-chat-styles');
        if (existing) existing.remove();
        styleEl = null;
        cleanup();
      }
    },
    dispose() {
      disposed = true;
      window.dispatchEvent(new CustomEvent('__sl_modernWebChatToggle', { detail: { enabled: false } }));
      cleanup();
      if (styleEl) styleEl.remove();
      styleEl = null;
      ctxRef = null;
    }
  };

  window.StudioLab.registerModule(modernChatModule);
})();
