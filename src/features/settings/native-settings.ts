// Hosts AI Studio's existing settings view; Angular retains controls, persistence, and the CDK dialog.
import { slWindow } from '../types.ts';

interface NativeHost {
  component: HTMLElement;
  surface: HTMLElement;
  container: HTMLElement;
  pane: HTMLElement;
  closeButton: HTMLElement;
}

interface AdapterOptions {
  onClosed?: () => void;
  onChange?: (snapshot: { available: boolean; attached: boolean; sections: Array<{ id: string; label: string; description: string }> }) => void;
  onRestoreFrameFocus?: (frame: HTMLElement) => void;
}

interface Waiter {
  finish(result: boolean): void;
  check(): void;
}

type MoveBeforeNode = ParentNode & {
  moveBefore?: (node: Node, before: Node | null) => void;
  isConnected?: boolean;
  ownerDocument?: Document;
};

function initNativeSettings(): void {
  if (!slWindow.StudioLab) return;

  const studio = slWindow.StudioLab;
  const { $, $$, observe } = slWindow.StudioLabCore!;

  const SETTINGS_BUTTON = 'ms-settings-menu button[data-test-id="settings-menu"], ms-settings-menu button[aria-label="Settings"]';
  const USER_SETTINGS_ITEM = '[data-test-id="user-settings-menu"]';
  const OPEN_TIMEOUT = 3000;
  let adapterSequence = 0;
  let openMaskCount = 0;

  function setOpeningMask(active: boolean): void {
    const root = document.documentElement;
    if (!root) return;
    if (active) {
      openMaskCount++;
      root.setAttribute('data-sl-native-settings-opening', '');
    } else if (openMaskCount > 0) {
      openMaskCount--;
      if (openMaskCount === 0) root.removeAttribute('data-sl-native-settings-opening');
    }
  }

  function text(element: Element | null | undefined, limit = 2000): string {
    return (element?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, limit);
  }

  function isUserSettingsItem(element: Element | null | undefined): boolean {
    if (!element?.closest('.mat-mdc-menu-panel') || element.closest('.sl-overlay')) return false;
    if (element.matches(USER_SETTINGS_ITEM)) return true;
    // Material icon text may prefix the label; match all remaining text to avoid other settings actions.
    return text(element).toLowerCase().replace(/^settings\s*(?=user settings$)/, '') === 'user settings';
  }

  function triggerElement(target: Element | null | undefined): HTMLElement | null {
    const opener = target?.closest?.(SETTINGS_BUTTON) as HTMLElement | null;
    if (opener && !opener.closest('.sl-overlay')) return opener;
    const item = target?.closest?.(USER_SETTINGS_ITEM + ', button, a, [role="menuitem"]') as HTMLElement | null;
    return isUserSettingsItem(item) ? item : null;
  }

  function isSettingsTrigger(target: Element | null | undefined): boolean {
    return !!triggerElement(target);
  }

  function disabled(element: Element | null | undefined): boolean {
    return !element || Boolean((element as HTMLButtonElement).disabled) || element.getAttribute('aria-disabled') === 'true';
  }

  function visible(element: HTMLElement | null | undefined): element is HTMLElement {
    return !!(element?.isConnected && !element.hidden &&
      element.getAttribute('aria-hidden') !== 'true' && element.getClientRects().length);
  }

  // Resolve one overlay's owner without touching neighboring dialogs or select portals.
  function getOverlayParts(pane: Element | null | undefined): { host: Element | null | undefined; backdrop: Element | null } {
    const host = pane?.closest('.cdk-overlay-popover') ||
      pane?.closest('.cdk-global-overlay-wrapper') || pane;
    let backdrop: Element | null = null;
    for (let node: Element | null | undefined = pane; node; node = node.parentElement) {
      // A popover owns its internal backdrop; its previous sibling belongs to another overlay.
      if (node === host && host.matches('.cdk-overlay-popover')) break;
      const previous = node.previousElementSibling;
      if (previous?.matches('.cdk-overlay-backdrop')) { backdrop = previous; break; }
      if (node === host) break;
    }
    return { host, backdrop };
  }

  function createAdapter({ onClosed, onChange, onRestoreFrameFocus }: AdapterOptions = {}) {
    const adapterScope = studio.createScope();
    const waiters = new Set<Waiter>();
    const originalHidden = new Map<HTMLElement, boolean>();
    let host: NativeHost | null = null;
    let shell: HTMLElement | null = null;
    let borrowedSlot: HTMLElement | null = null;
    let requestedShell: HTMLElement | null = null;
    let requestedSlot: HTMLElement | null = null;
    let originalParent: Node | null = null;
    let originalNext: Node | null = null;
    let hadPaneClass = false;
    let hadComponentClass = false;
    let disposed = false;
    let opening = false;
    let openingPromise: Promise<boolean> | null = null;
    let closing = false;
    let closedReported = false;
    let lastSnapshot = '';
    let observerStarted = false;
    let notificationQueued = false;
    let containerAttributes: Array<[string, string | null]> | null = null;
    let stationaryShell = false;
    let previewActive = false;
    const shellDialogAttributes = new Map<Element, Array<[string, string | null]>>();
    const semanticAttributes = new Map<Element, Map<string, string | null>>();
    const semanticClasses = new Map<Element, Set<string>>();
    const popupClasses = new Map<Element, Set<string>>();
    let detachedBackdrop: { node: Element; parent: Node; next: Node | null } | null = null;
    const chipActiveClasses = new WeakMap<Element, boolean>();
    const chipPressedStates = new WeakMap<Element, string>();
    const semanticIdPrefix = 'sl-native-setting-' + (++adapterSequence) + '-';
    let semanticIdSequence = 0;

    function readAttributes(element: Element, names: string[]): Array<[string, string | null]> {
      return names.map(name => [name, element.getAttribute(name)]);
    }

    function restoreAttributes(element: Element, attributes: Iterable<[string, string | null]>): void {
      for (const [name, value] of attributes) {
        if (value === null) element.removeAttribute(name);
        else element.setAttribute(name, value);
      }
    }

    function setSemanticAttribute(element: Element, name: string, value: string | null): void {
      if (element.getAttribute(name) === value) return;
      let attributes = semanticAttributes.get(element);
      if (!attributes) semanticAttributes.set(element, attributes = new Map());
      if (!attributes.has(name)) attributes.set(name, element.getAttribute(name));
      if (value === null) element.removeAttribute(name);
      else element.setAttribute(name, value);
    }

    function addSemanticClass(element: Element, name: string): void {
      if (element.classList.contains(name)) return;
      let classes = semanticClasses.get(element);
      if (!classes) semanticClasses.set(element, classes = new Set());
      classes.add(name);
      element.classList.add(name);
    }

    function semanticId(element: Element): string {
      const existing = element.getAttribute('id');
      if (existing) return existing;
      let id: string;
      do { id = semanticIdPrefix + (++semanticIdSequence); }
      while (document.getElementById(id));
      setSemanticAttribute(element, 'id', id);
      return id;
    }

    function describeControl(element: Element, descriptionId: string | null): void {
      if (!descriptionId) return;
      const ids = (element.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      if (!ids.includes(descriptionId)) ids.push(descriptionId);
      setSemanticAttribute(element, 'aria-describedby', ids.join(' '));
    }

    function enhanceLayout(section: Element, label: Element | null, description: Element | null): void {
      if (label) addSemanticClass(label, 'sl-native-setting-label');
      if (description) addSemanticClass(description, 'sl-native-setting-help');
      const candidates = $$('.button-group, .native-options, mat-select, mat-slide-toggle, mat-checkbox, mat-form-field, select, input, textarea, button, [role="combobox"], [role="switch"]', section)
        .filter(control => !label?.contains(control) && !description?.contains(control));
      const controls = candidates.filter(control => !candidates.some(parent => parent !== control && parent.contains(control)));
      // Classify existing branches without adding wrappers to Angular's view.
      let layout: Element = label?.parentElement || section;
      while (layout !== section && (!layout.contains(description || label) ||
          controls.some(control => !layout.contains(control)))) layout = layout.parentElement || section;
      addSemanticClass(layout, 'sl-native-setting-layout');
      if (layout !== section) addSemanticClass(section, 'sl-native-setting-nested');
      function branch(node: Element | null): Element | null {
        if (!node || node === layout) return null;
        let current: Element | null = node;
        while (current.parentElement && current.parentElement !== layout) current = current.parentElement;
        return current.parentElement === layout ? current : null;
      }
      for (const copy of new Set([branch(label), branch(description)].filter((n): n is Element => Boolean(n)))) {
        if (controls.some(control => copy.contains(control))) continue;
        addSemanticClass(copy, 'sl-native-setting-copy');
        addSemanticClass(copy, 'sl-setting-copy');
        if (label && description && copy.contains(label) && copy.contains(description)) {
          addSemanticClass(copy, 'sl-native-setting-copy-combined');
        }
      }
      const controlBranches = new Set<Element>();
      for (const control of controls) {
        addSemanticClass(control, 'sl-native-setting-control');
        const wrapper = branch(control);
        if (wrapper && !wrapper.contains(label) && !wrapper.contains(description)) {
          addSemanticClass(wrapper, 'sl-native-setting-controls');
          addSemanticClass(wrapper, 'sl-setting-control');
          controlBranches.add(wrapper);
        }
      }
      if (controlBranches.size > 1) addSemanticClass(layout, 'sl-native-setting-multiple-controls');
      for (const group of $$('.button-group, .native-options', section)) {
        addSemanticClass(group, 'sl-native-setting-choice-group');
      }
    }

    function updatePopupClasses(targets: Map<Element, Set<string>>): void {
      for (const [element, classes] of popupClasses) {
        const wanted = targets.get(element);
        for (const name of [...classes]) if (!wanted?.has(name)) {
          element.classList.remove(name);
          classes.delete(name);
        }
        if (!classes.size) popupClasses.delete(element);
      }
      for (const [element, names] of targets) for (const name of names) {
        if (element.classList.contains(name)) continue;
        let classes = popupClasses.get(element);
        if (!classes) popupClasses.set(element, classes = new Set());
        classes.add(name);
        element.classList.add(name);
      }
    }

    function enhanceSelectPanels(): void {
      if (!host) return;
      const targets = new Map<Element, Set<string>>();
      const controls = $$('mat-select, [role="combobox"], select', host.component);
      const expanded = new Set(controls.filter(control => control.getAttribute('aria-expanded') === 'true')
        .map(control => control.closest('mat-select') || control));
      const panels = new Set<Element>();
      const knownPanel = (panel: Element | null): panel is HTMLElement =>
        Boolean(panel?.matches('.mat-mdc-select-panel, .mat-select-panel') &&
          visible(panel as HTMLElement) && !!panel.closest('.cdk-overlay-pane'));
      for (const control of controls) {
        addSemanticClass(control, 'sl-native-setting-select');
        const field = control.closest('mat-form-field');
        if (field && host.component.contains(field)) {
          addSemanticClass(field, 'sl-native-setting-select-field');
          for (const skin of $$('.mat-mdc-text-field-wrapper, .mat-form-field-wrapper', field)) {
            addSemanticClass(skin, 'sl-native-setting-select-skin');
          }
          for (const layout of $$('.mat-mdc-form-field-flex, .mat-form-field-flex', field)) {
            addSemanticClass(layout, 'sl-native-setting-select-layout');
          }
          for (const content of $$('.mat-mdc-form-field-infix, .mat-form-field-infix', field)) {
            addSemanticClass(content, 'sl-native-setting-select-content');
          }
          for (const decoration of $$('.mdc-notched-outline, .mdc-line-ripple, .mat-form-field-underline, .mat-form-field-ripple, .mat-mdc-form-field-focus-overlay', field)) {
            addSemanticClass(decoration, 'sl-native-setting-select-decoration');
          }
        }
        for (const trigger of $$('.mat-mdc-select-trigger, .mat-select-trigger', control)) {
          addSemanticClass(trigger, 'sl-native-setting-select-trigger');
        }
        const ids = ((control.getAttribute('aria-controls') || '') + ' ' +
          (control.getAttribute('aria-owns') || '')).split(/\s+/).filter(Boolean).slice(0, 8);
        const id = control.getAttribute('id');
        if (id && id.length <= 256 && control.matches('mat-select, .mat-mdc-select, .mat-select')) ids.push(id + '-panel');
        for (const panelId of ids) {
          if (panelId.length > 256) continue;
          const panel = document.getElementById(panelId);
          if (knownPanel(panel)) panels.add(panel);
        }
      }
      if (!panels.size && expanded.size === 1) {
        const visiblePanels = $$('.mat-mdc-select-panel, .mat-select-panel').filter(knownPanel);
        if (visiblePanels.length === 1) panels.add(visiblePanels[0]);
      }
      function mark(element: Element, name: string): void {
        let names = targets.get(element);
        if (!names) targets.set(element, names = new Set());
        names.add(name);
      }
      for (const panel of panels) {
        mark(panel, 'sl-native-settings-select-panel');
        const pane = panel.closest('.cdk-overlay-pane');
        if (pane && pane !== host.pane) mark(pane, 'sl-native-settings-select-overlay');
        for (const option of $$('mat-option, [role="option"]', panel)) {
          mark(option, 'sl-native-settings-select-option');
        }
      }
      updatePopupClasses(targets);
    }

    function hostConnected(): boolean {
      // Rebuilding shell content can temporarily detach the borrowed component.
      // Only the original CDK host's removal means the native dialog closed.
      return !!(host?.pane.isConnected && host.container.isConnected && host.surface.isConnected);
    }

    function sections(): HTMLElement[] {
      if (!host) return [];
      const legacy = $$<HTMLElement>('.setting-section', host.component);
      return legacy.length ? legacy : $$<HTMLElement>('.setting-row', host.component);
    }

    function enhanceSemantics(): void {
      if (!hostConnected() || !shell || !host) {
        updatePopupClasses(new Map());
        return;
      }
      for (const content of $$('mat-dialog-content', host.component)) {
        addSemanticClass(content, 'sl-native-settings-list');
        addSemanticClass(content, 'sl-settings-rows');
        if (content.getAttribute('role') === 'dialog') setSemanticAttribute(content, 'role', null);
        if (content.hasAttribute('aria-modal')) setSemanticAttribute(content, 'aria-modal', null);
      }
      if (host.component.getAttribute('role') === 'dialog') setSemanticAttribute(host.component, 'role', null);
      if (host.component.hasAttribute('aria-modal')) setSemanticAttribute(host.component, 'aria-modal', null);
      if (!$$('.setting-section', host.component).length) {
        for (const row of $$('.setting-row', host.component)) {
          addSemanticClass(row, 'sl-native-setting-row');
          addSemanticClass(row, 'sl-setting-row');
        }
        enhanceSelectPanels();
        return;
      }
      for (const section of sections()) {
        addSemanticClass(section, 'sl-native-setting-row');
        addSemanticClass(section, 'sl-setting-row');
        const label = $('.setting-label', section) || $('.title', section) || $('label', section);
        const description = $('.setting-description', section);
        enhanceLayout(section, label, description);
        const labelId = text(label) ? semanticId(label!) : null;
        const descriptionId = text(description) ? semanticId(description!) : null;
        if (labelId && label) {
          addSemanticClass(label, 'sl-setting-label');
          setSemanticAttribute(section, 'role', 'group');
          setSemanticAttribute(section, 'aria-labelledby', labelId);
          if (!/^H[1-6]$/.test(label.tagName) && label.tagName !== 'LABEL' && !label.hasAttribute('role')) {
            setSemanticAttribute(label, 'role', 'heading');
            setSemanticAttribute(label, 'aria-level', '3');
          }
        }
        if (descriptionId && description) {
          addSemanticClass(description, 'sl-setting-help');
          describeControl(section, descriptionId);
        }
        for (const group of $$('.button-group, .native-options', section)) addSemanticClass(group, 'sl-setting-control');
        for (const button of $$('.button-group button, .native-options button', section)) {
          const role = button.getAttribute('role');
          if ((role && role !== 'button') || button.hasAttribute('aria-haspopup')) continue;
          const selected = button.getAttribute('aria-selected');
          const active = button.classList.contains('ms-button-active');
          const previousActive = chipActiveClasses.get(button);
          const nativePressed = button.getAttribute('aria-pressed');
          const externalPressed = /^(true|false)$/.test(nativePressed || '') &&
            (!chipPressedStates.has(button) || chipPressedStates.get(button) !== nativePressed);
          const pressed = selected !== null
            ? selected === 'true' || (selected !== 'false' && active)
            : externalPressed ? nativePressed === 'true'
            : previousActive === undefined || previousActive !== active
              ? active : button.getAttribute('aria-pressed') === 'true';
          setSemanticAttribute(button, 'aria-pressed', String(pressed));
          if ((externalPressed || (chipPressedStates.has(button) && chipPressedStates.get(button) !== nativePressed)) &&
              semanticAttributes.get(button)?.has('aria-pressed')) {
            semanticAttributes.get(button)!.set('aria-pressed', nativePressed);
          }
          if (selected !== null) {
            setSemanticAttribute(button, 'aria-selected', null);
            semanticAttributes.get(button)!.set('aria-selected', selected);
          } else if (previousActive !== undefined && previousActive !== active &&
              semanticAttributes.get(button)?.has('aria-selected')) {
            semanticAttributes.get(button)!.set('aria-selected', String(active));
          }
          chipActiveClasses.set(button, active);
          chipPressedStates.set(button, String(pressed));
          describeControl(button, descriptionId);
        }
        for (const control of $$('[role="combobox"]', section)) {
          addSemanticClass(control, 'sl-setting-control');
          if (labelId && !control.getAttribute('aria-label') && !control.getAttribute('aria-labelledby')) {
            setSemanticAttribute(control, 'aria-labelledby', labelId);
          }
          describeControl(control, descriptionId);
        }
      }
      enhanceSelectPanels();
    }

    function notify<T>(callback: ((value: T) => void) | undefined, value?: T): void {
      if (typeof callback !== 'function' || disposed) return;
      try { callback(value as T); }
      catch (_) { studio.log?.('Native settings callback failed.', 'warn'); }
    }

    function findHost(): NativeHost | null {
      const component = $<HTMLElement>('ms-user-settings-dialog');
      const surface = component?.closest('.mat-mdc-dialog-surface') as HTMLElement | null;
      const container = surface?.closest('mat-dialog-container') as HTMLElement | null;
      const pane = container?.closest('.cdk-overlay-pane') as HTMLElement | null;
      const closeButton = component?.querySelector('[mat-dialog-close]') as HTMLElement | null;
      if (!component?.isConnected || !surface || !container || !pane || !closeButton) return null;
      return { component, surface, container, pane, closeButton };
    }

    function snapshot() {
      if (!hostConnected() || !host) return { available: false, attached: false, sections: [] };
      return {
        available: true,
        attached: !!(shell?.isConnected && shell.contains(host.component)),
        sections: sections().map((section, index) => {
          const label = text($('.setting-label', section) ||
            $('.title', section) || $('label', section));
          return {
            id: section.getAttribute('data-test-id') ||
              label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section-' + index,
            label,
            description: text($('.setting-description', section))
          };
        })
      };
    }

    function announce(): void {
      const current = snapshot();
      const serialized = JSON.stringify(current);
      if (serialized === lastSnapshot) return;
      lastSnapshot = serialized;
      notify(onChange, current);
    }

    function tryAtomicMove(parent: Node, node: Node, before: Node | null = null): boolean {
      const p = parent as MoveBeforeNode;
      if (typeof p.moveBefore === 'function' && p.isConnected && (node as Element).isConnected &&
          p.ownerDocument === (node as Element).ownerDocument) {
        try {
          p.moveBefore(node, before);
          return true;
        } catch (_) {}
      }
      return false;
    }

    function moveNode(parent: Node, node: Node, before: Node | null = null): void {
      if (tryAtomicMove(parent, node, before)) return;
      parent.insertBefore(node, before);
    }

    function detachNativeBackdrop(): void {
      if (closing || !hostConnected() || !host || !shell?.contains(host.component)) return;
      const backdrop = getOverlayParts(host.pane).backdrop;
      if (!backdrop?.parentNode) return;
      detachedBackdrop = { node: backdrop, parent: backdrop.parentNode, next: backdrop.nextSibling };
      backdrop.remove();
    }

    function parkNativeHost(): void {
      if (!host) return;
      const overlay = getOverlayParts(host.pane);
      for (const node of new Set([host.pane, overlay.host])) {
        if (!node) continue;
        addSemanticClass(node, 'sl-native-settings-parked');
        setSemanticAttribute(node, 'hidden', '');
        setSemanticAttribute(node, 'inert', '');
      }
    }

    function preserveFocus(nextShell: HTMLElement, focused: HTMLElement | null): void {
      const initial = $('[cdkFocusInitial]', nextShell);
      if (!focused || focused === initial || !nextShell.contains(focused) || typeof focused.focus !== 'function') return;
      let cancelled = false;
      const cleanups: Array<() => void> = [];
      function finish(): void {
        if (cancelled) return;
        cancelled = true;
        for (const cancel of cleanups) cancel();
      }
      function restore(): void {
        if (cancelled || disposed || closing || shell !== nextShell || !hostConnected() ||
            !focused!.isConnected || !nextShell.contains(focused!) || disabled(focused) || focused!.closest('[inert]')) return;
        const current = document.activeElement;
        if (!current || current === document.body || current === document.documentElement || current === initial) {
          focused!.focus({ preventScroll: true });
          if (focused!.tagName === 'IFRAME' && document.activeElement === focused) {
            notify(onRestoreFrameFocus, focused!);
          }
        }
      }
      cleanups.push(adapterScope.listen(document, 'pointerdown', finish, { capture: true }));
      cleanups.push(adapterScope.listen(document, 'keydown', finish, { capture: true }));
      restore();
      cleanups.push(adapterScope.timeout(restore, 20));
      cleanups.push(adapterScope.timeout(restore, 300));
      cleanups.push(adapterScope.timeout(finish, 350));
    }

    function commitAttachment(): boolean {
      if (previewActive) return false;
      const nextShell = requestedShell;
      const slot = requestedSlot;
      if (disposed || closing || closedReported || !hostConnected() || !host || !nextShell?.contains(slot) ||
          host.component.contains(slot) || host.component.contains(nextShell) ||
          nextShell.contains(host.surface) || slot === host.surface) return false;
      if (shell === nextShell && host.component.parentNode === slot &&
          (stationaryShell || nextShell.parentNode === host.surface)) return true;
      const oldShell = shell;
      const focused = nextShell.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
      moveNode(slot!, host.component);
      host.pane.classList.add('sl-native-settings-host');
      host.component.classList.add('sl-native-settings-component');
      stationaryShell = false;
      if (nextShell.parentNode !== host.surface) {
        if (nextShell.isConnected) stationaryShell = !tryAtomicMove(host.surface, nextShell);
        else moveNode(host.surface, nextShell);
      }
      if (stationaryShell) {
        addSemanticClass(nextShell, 'sl-native-settings-stationary');
        parkNativeHost();
      }
      shell = nextShell;
      borrowedSlot = slot;
      setSemanticAttribute(nextShell, 'aria-hidden', null);
      const shellDialog = $('.sl-dialog', nextShell);
      if (!stationaryShell && shellDialog) {
        if (!containerAttributes) containerAttributes = readAttributes(host.container, ['aria-label', 'aria-labelledby']);
        host.container.setAttribute('aria-label', 'Google AI Studio and Studio.lab Settings');
        host.container.removeAttribute('aria-labelledby');
        if (!shellDialogAttributes.has(shellDialog)) {
          shellDialogAttributes.set(shellDialog, readAttributes(shellDialog, ['role', 'aria-modal', 'aria-label', 'aria-labelledby']));
        }
        shellDialog.removeAttribute('role');
        shellDialog.removeAttribute('aria-modal');
        shellDialog.removeAttribute('aria-label');
        shellDialog.removeAttribute('aria-labelledby');
      }
      if (oldShell && oldShell !== shell && oldShell.parentNode === host.surface) oldShell.remove();
      enhanceSemantics();
      preserveFocus(nextShell, focused);
      return true;
    }

    function reconcile(): void {
      if (disposed) return;
      if (host && !hostConnected()) {
        if (!closedReported) {
          closedReported = true;
          notify(onClosed);
        }
      } else if (!host && !closedReported) {
        host = findHost();
        if (host) {
          originalParent = host.component.parentNode;
          originalNext = host.component.nextSibling;
          hadPaneClass = host.pane.classList.contains('sl-native-settings-host');
          hadComponentClass = host.component.classList.contains('sl-native-settings-component');
        }
      }
      commitAttachment();
      detachNativeBackdrop();
      for (const waiter of [...waiters]) waiter.check();
      enhanceSemantics();
      announce();
    }

    function startObserver(): void {
      if (observerStarted || disposed) return;
      observerStarted = true;
      adapterScope.add(observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-selected', 'aria-pressed', 'aria-expanded', 'aria-controls', 'aria-owns', 'aria-disabled', 'disabled', 'class', 'id']
      }, records => {
        if (records.every(record => record.type === 'attributes' && record.attributeName === 'class' &&
            !(record.target as Element).matches('.button-group button, .native-options button'))) return;
        if (notificationQueued || disposed) return;
        notificationQueued = true;
        Promise.resolve().then(() => {
          notificationQueued = false;
          reconcile();
        });
      }));
      reconcile();
    }

    function waitFor(predicate: () => boolean, deadline: number): Promise<boolean> {
      if (disposed) return Promise.resolve(false);
      return new Promise<boolean>(resolve => {
        let complete = false;
        let cancelTimeout = () => {};
        const waiter: Waiter = {
          finish(result) {
            if (complete) return;
            complete = true;
            waiters.delete(waiter);
            cancelTimeout();
            resolve(result);
          },
          check() {
            if (disposed || closedReported) return waiter.finish(false);
            if (predicate()) waiter.finish(true);
          }
        };
        waiters.add(waiter);
        cancelTimeout = adapterScope.timeout(() => waiter.finish(false), Math.max(0, deadline - Date.now()));
        waiter.check();
      });
    }

    function menuItem(): HTMLElement | null {
      return $$<HTMLElement>('.mat-mdc-menu-panel ' + USER_SETTINGS_ITEM +
        ', .mat-mdc-menu-panel button, .mat-mdc-menu-panel a, .mat-mdc-menu-panel [role="menuitem"]')
        .find(element => isUserSettingsItem(element) && visible(element) && !disabled(element)) || null;
    }

    function uninertAncestors(target: Element | null | undefined, into: Set<HTMLElement>): void {
      for (let node: Element | null | undefined = target; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
        const element = node as HTMLElement;
        if (element.inert && !element.matches('.sl-overlay') && !element.closest('.sl-overlay')) {
          element.inert = false;
          into.add(element);
        }
      }
    }

    function restoreInert(elements: Iterable<HTMLElement>): void {
      if (disposed || closing || closedReported) return;
      for (const element of elements) {
        if (hostConnected() && (element === host!.pane || element.contains(host!.pane))) continue;
        element.inert = true;
      }
    }

    function uninertOverlays(into: Set<HTMLElement>): void {
      for (const overlay of $$<HTMLElement>('.cdk-overlay-container')) {
        uninertAncestors(overlay, into);
      }
    }

    let openedByAdapter = false;
    function setAdapterMask(active: boolean): void {
      if (active === openedByAdapter) return;
      openedByAdapter = active;
      setOpeningMask(active);
    }

    async function performOpen(trigger?: Element | null): Promise<boolean> {
      const deadline = Date.now() + OPEN_TIMEOUT;
      const tempOverlay = new Set<HTMLElement>();
      setAdapterMask(true);
      try {
        startObserver();
        if (hostConnected()) return true;
        if (disposed || closedReported) return false;
        const provided = trigger ? triggerElement(trigger) : null;
        if (trigger && !provided) return false;
        // Yield one task so an enclosing click on the same trigger clears the HTML click-in-progress flag.
        await waitFor(hostConnected, Date.now());
        if (disposed || closedReported) return false;
        if (hostConnected()) return true;
        let item = isUserSettingsItem(provided) ? provided : menuItem();
        if (!item) {
          const opener = provided || $$<HTMLElement>(SETTINGS_BUTTON)
            .find(element => visible(element) && !disabled(element) && !element.closest('.sl-overlay'));
          if (!visible(opener) || disabled(opener)) return false;
          const tempOpener = new Set<HTMLElement>();
          // Keep the fallback shell modal while temporarily allowing Angular to open its menu portal.
          uninertOverlays(tempOverlay);
          uninertAncestors(opener, tempOpener);
          try {
            opener.click();
          } finally {
            if (!hostConnected()) restoreInert(tempOpener);
          }
          if (!(await waitFor(() => hostConnected() || !!menuItem(), deadline))) return false;
          if (hostConnected()) return true;
          item = menuItem();
        }
        if (!visible(item) || disabled(item) || disposed) return false;
        uninertAncestors(item, tempOverlay);
        item.click();
        return await waitFor(hostConnected, deadline);
      } finally {
        restoreInert(tempOverlay);
        setAdapterMask(false);
      }
    }

    function open({ trigger }: { trigger?: Element | null } = {}): Promise<boolean> {
      if (disposed || closing || closedReported) return Promise.resolve(false);
      if (openingPromise) return openingPromise;
      opening = true;
      openingPromise = performOpen(trigger).catch(() => false).finally(() => {
        opening = false;
        openingPromise = null;
      });
      return openingPromise;
    }

    function attach(nextShell: HTMLElement | null, slot: HTMLElement | null): boolean {
      if (disposed || closing || closedReported || !slot?.appendChild || !nextShell?.contains(slot)) return false;
      if (host && (host.component.contains(slot) || host.component.contains(nextShell) ||
          nextShell.contains(host.surface) || slot === host.surface)) return false;
      requestedShell = nextShell;
      requestedSlot = slot;
      startObserver();
      reconcile();
      return !!(shell === nextShell && hostConnected() && host!.component.parentNode === slot);
    }

    function filter(query = ''): number {
      const normalized = String(query).trim().toLocaleLowerCase().slice(0, 256);
      let count = 0;
      for (const section of sections()) {
        if (!originalHidden.has(section)) originalHidden.set(section, Boolean(section.hidden));
        const matches = !normalized || text(section, 6000).toLocaleLowerCase().includes(normalized);
        const hidden = originalHidden.get(section) || !matches;
        if (section.hidden !== hidden) section.hidden = hidden;
        if (!hidden) count++;
      }
      return count;
    }

    function close(): boolean {
      if (disposed || closing || !hostConnected() || !host || !host.closeButton.isConnected ||
          disabled(host.closeButton)) return false;
      closing = true;
      host.closeButton.click();
      return true;
    }

    function dispose(): void {
      if (disposed) return;
      disposed = true;
      setAdapterMask(false);
      for (const waiter of [...waiters]) waiter.finish(false);
      adapterScope.dispose();
      updatePopupClasses(new Map());
      for (const [section, hidden] of originalHidden) section.hidden = hidden;
      originalHidden.clear();
      if (host) {
        if (!hadPaneClass) host.pane.classList.remove('sl-native-settings-host');
        if (!hadComponentClass) host.component.classList.remove('sl-native-settings-component');
        const componentParent = host.component.parentNode;
        const stillOwned = !componentParent || componentParent === originalParent ||
          componentParent === borrowedSlot || shell?.contains(host.component);
        if (stillOwned && host.surface.isConnected && originalParent && (originalParent as Element).isConnected) {
          moveNode(originalParent, host.component,
            originalNext?.parentNode === originalParent ? originalNext : null);
        }
        if (containerAttributes) restoreAttributes(host.container, containerAttributes);
        if (shell?.parentNode === host.surface) shell.remove();
      }
      if (detachedBackdrop) {
        const { node, parent, next } = detachedBackdrop;
        if (!node.parentNode && !closing && !closedReported && hostConnected() && (parent as Element).isConnected) {
          parent.insertBefore(node, next?.parentNode === parent ? next : null);
        }
      }
      detachedBackdrop = null;
      for (const [dialog, attributes] of shellDialogAttributes) restoreAttributes(dialog, attributes);
      shellDialogAttributes.clear();
      for (const [element, attributes] of semanticAttributes) {
        const selected = element.getAttribute('aria-selected');
        const pressed = element.getAttribute('aria-pressed');
        if (attributes.has('aria-pressed') && chipPressedStates.has(element) &&
            chipPressedStates.get(element) !== pressed) attributes.set('aria-pressed', pressed);
        if (attributes.has('aria-selected')) {
          if (selected !== null) attributes.set('aria-selected', selected);
          else if (chipActiveClasses.has(element) &&
              chipActiveClasses.get(element) !== element.classList.contains('ms-button-active')) {
            attributes.set('aria-selected', String(element.classList.contains('ms-button-active')));
          }
        }
        restoreAttributes(element, attributes);
      }
      semanticAttributes.clear();
      for (const [element, classes] of semanticClasses) for (const name of classes) element.classList.remove(name);
      semanticClasses.clear();
      shell = null;
      borrowedSlot = null;
      requestedShell = null;
      requestedSlot = null;
      stationaryShell = false;
      host = null;
    }

    return Object.freeze({
      open,
      isOpening: () => opening,
      setPreviewActive(value: boolean) { previewActive = value === true; if (!previewActive) reconcile(); },
      getHost: () => hostConnected() ? host : null,
      usesNativeFocusTrap: () => !!(hostConnected() && !stationaryShell && shell?.parentNode === host!.surface),
      getOverlayRoot: () => hostConnected() ? host!.pane.closest('.cdk-overlay-container') : null,
      attach,
      snapshot,
      filter,
      close,
      dispose
    });
  }

  studio.NativeSettings = Object.freeze({ createAdapter, isSettingsTrigger, getOverlayParts });
}

initNativeSettings();
