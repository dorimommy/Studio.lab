// Apply the saved model, system instructions, and run settings whenever a new chat starts.
import { slWindow, type ModuleContext } from '../types.ts';
import { parseGaisRoute } from '../../shared/gais-route.ts';

interface InstructionItem {
  id: string;
  text: string;
  instructionText?: string;
}

interface InstructionOption {
  value: string;
  text: string;
}

interface SavedProfile {
  model?: string;
  systemInstructionId?: string | null;
  systemInstructions?: string | null;
  tools?: Array<{ checked?: boolean }>;
  advanced?: Record<string, number | string | string[] | Array<[number, number]>>;
  error?: string;
  [key: string]: unknown;
}

interface NamedProfile {
  id: string;
  name: string;
  profile: SavedProfile;
  updatedAt: number;
}

const MAX_NAMED_PROFILES = 20;
const MAX_PRESET_NAME_LEN = 60;

function normalizeNamedProfiles(raw: unknown): NamedProfile[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: NamedProfile[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Partial<NamedProfile>;
    const id = typeof entry.id === 'string' ? entry.id.trim().slice(0, 64) : '';
    const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, MAX_PRESET_NAME_LEN) : '';
    if (!id || !name || seen.has(id) || !entry.profile || typeof entry.profile !== 'object' || Array.isArray(entry.profile)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      profile: entry.profile as SavedProfile,
      updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now()
    });
    if (out.length >= MAX_NAMED_PROFILES) break;
  }
  return out;
}

function initDefaultProfile(): void {
  if (!slWindow.StudioLab || typeof slWindow.StudioLab.registerModule !== 'function') return;

  const studio = slWindow.StudioLab;
  const { $, scope, store } = slWindow.StudioLabCore!;

  const STORAGE_KEY = 'sl_defaultProfile';
  const PROFILES_KEY = 'sl_savedProfiles';
  const LIBRARY_KEY = 'sl_sysInstLibrary';
  const INSTALLED_KEY = 'slInstalledAssets';
  const lifetime = studio.createScope();
  let nativeInstructions: InstructionItem[] = [];
  let installedInstructions: InstructionItem[] = [];

  function isActive(): boolean {
    return !lifetime.disposed && studio.isExtensionActive();
  }

  function contextError(): Error {
    return new Error('Extension context invalidated');
  }

  function handleError(error: unknown): boolean {
    if (!studio.handleExtensionError(error)) return false;
    lifetime.dispose();
    return true;
  }

  function storageOperation<T = unknown>(method: 'get' | 'set' | 'remove', value: unknown): Promise<T> {
    if (!isActive()) return Promise.reject(contextError());
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cancel = lifetime.add(() => {
        if (settled) return;
        settled = true;
        reject(contextError());
      });
      function finish(error: unknown, result?: T): void {
        if (settled) return;
        settled = true;
        cancel();
        if (error) { handleError(error); reject(error); }
        else resolve(result as T);
      }
      try {
        const call = method === 'get'
          ? store.get(value as string | string[])
          : method === 'set'
            ? store.set(value as Record<string, unknown>)
            : store.remove(value as string | string[]);
        (call as Promise<T>).then(
          result => {
            if (!isActive()) { finish(contextError()); return; }
            finish(null, result);
          },
          (error: unknown) => finish(error instanceof Error ? error : new Error(String((error as { message?: string })?.message || error)))
        );
      } catch (error) { finish(error); }
    });
  }

  function readStorage(keys: string[]): Promise<Record<string, unknown>> {
    return storageOperation<Record<string, unknown>>('get', keys).then(data => data || {});
  }

  function readInstalledPrompts(items: unknown): InstructionItem[] {
    const result: InstructionItem[] = [];
    if (!Array.isArray(items) || !slWindow.StudioLabCatalogSchema) return result;
    for (const item of items.slice(0, 100)) {
      try {
        const clean = slWindow.StudioLabCatalogSchema.validateAsset(item);
        if (clean.kind === 'prompt') {
          result.push({
            id: 'studio-lab:' + clean.id,
            text: clean.title + ' · Studio.lab',
            instructionText: clean.payload.text
          });
        }
      } catch (_) {}
    }
    return result;
  }

  function executeInMainWorld<T = unknown>(eventName: string, payload: Record<string, unknown> = {}): Promise<T> {
    if (!isActive()) return Promise.resolve({ error: 'Extension context invalidated' } as T);
    return new Promise<T>(resolve => {
      const eventId = Math.random().toString(36).slice(2, 11);
      let settled = false;
      let cancelTimeout = () => {};
      let cancel = () => {};
      function finish(result: T): void {
        if (settled) return;
        settled = true;
        cancelTimeout();
        cancel();
        window.removeEventListener('__sl_result_' + eventId, listener);
        resolve(result);
      }
      const listener = (e: Event) => {
        const detail = (e as CustomEvent)?.detail as { error?: string } | undefined;
        if (detail?.error) handleError(new Error(detail.error));
        if (!isActive()) { finish({ error: 'Extension context invalidated' } as T); return; }
        finish(detail as T);
      };
      cancel = lifetime.add(() => finish({ error: 'Extension context invalidated' } as T));
      cancelTimeout = lifetime.timeout(() => {
        finish({ error: 'Timeout waiting for MAIN world' } as T);
      }, 5000);
      window.addEventListener('__sl_result_' + eventId, listener);
      payload.eventId = eventId;
      window.dispatchEvent(new CustomEvent(eventName, { detail: payload }));
    });
  }

  let selectedInstructionId = '';
  let instructionOptions: InstructionOption[] = [];
  let rebuildInstructionSelect: (() => void) | null = null;

  function writeStorage(method: 'set' | 'remove', value: unknown): Promise<void> {
    return storageOperation<void>(method, value);
  }

  function renderLibraryOptions(items: unknown): void {
    nativeInstructions = Array.isArray(items) ? (items as InstructionItem[]) : [];
    instructionOptions = [{ value: '', text: 'No saved instruction' }];
    [...nativeInstructions, ...installedInstructions].forEach(item => {
      instructionOptions.push({ value: item.id, text: item.text });
    });
    if (rebuildInstructionSelect) rebuildInstructionSelect();
  }

  async function syncLibrary(): Promise<string> {
    const items = await executeInMainWorld<InstructionItem[] & { error?: string }>('__sl_syncLibrary');
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    if (!Array.isArray(items) || items.error) {
      studio.log('Could not sync library. ' + (items?.error || 'Make sure you are in a chat.'));
      return 'Could not sync instructions. ' + (items?.error || 'Open a chat and try again.');
    }
    await writeStorage('set', { [LIBRARY_KEY]: items });
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    renderLibraryOptions(items);
    studio.log('Synced ' + items.length + ' instructions from your library!');
    return 'Synced ' + items.length + ' saved instructions from AI Studio.';
  }

  async function captureProfileWithInstruction(): Promise<SavedProfile | null> {
    const selectedId = selectedInstructionId;
    const profile = await executeInMainWorld<SavedProfile | null>('__sl_captureProfile');
    if (!isActive() || !profile || profile.error) return null;
    if (selectedId !== null && selectedId !== '') {
      profile.systemInstructionId = selectedId;
      const data = await readStorage([LIBRARY_KEY, INSTALLED_KEY]);
      const options: InstructionItem[] = [
        ...(Array.isArray(data[LIBRARY_KEY]) ? (data[LIBRARY_KEY] as InstructionItem[]) : []),
        ...readInstalledPrompts(data[INSTALLED_KEY])
      ];
      const found = options.find(item => item.id === selectedId);
      if (found) profile.systemInstructions = found.instructionText || found.text;
    } else {
      profile.systemInstructionId = null;
      profile.systemInstructions = null;
    }
    return profile;
  }

  async function saveCurrentAsDefault(): Promise<string> {
    const profile = await captureProfileWithInstruction();
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    if (!profile) {
      studio.log('Could not capture settings. Ensure you have loaded a chat and selected a model.');
      return 'Could not read current settings. Open a chat and select a model first.';
    }
    await writeStorage('set', { [STORAGE_KEY]: profile });
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    window.dispatchEvent(new Event('__sl_profile_updated'));
    studio.log('Default Profile Saved!');
    return 'Current model and run settings saved as the default profile.';
  }

  async function saveNamedPreset(rawName: string): Promise<{ message: string; savedId?: string }> {
    const name = rawName.trim().slice(0, MAX_PRESET_NAME_LEN);
    if (!name) return { message: 'Enter a name for the preset first.' };
    const profile = await captureProfileWithInstruction();
    if (!isActive()) return { message: 'Reload AI Studio to reconnect Studio.lab.' };
    if (!profile) return { message: 'Could not read current settings. Open a chat and select a model first.' };
    const data = await readStorage([PROFILES_KEY]);
    if (!isActive()) return { message: 'Reload AI Studio to reconnect Studio.lab.' };
    const existing = normalizeNamedProfiles(data[PROFILES_KEY]);
    const matchIndex = existing.findIndex(item => item.name.toLowerCase() === name.toLowerCase());
    const id = matchIndex >= 0 ? existing[matchIndex].id : ('preset_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6));
    const entry: NamedProfile = { id, name, profile, updatedAt: Date.now() };
    const next = matchIndex >= 0
      ? existing.map((item, idx) => idx === matchIndex ? entry : item)
      : [entry, ...existing].slice(0, MAX_NAMED_PROFILES);
    if (matchIndex < 0 && existing.length >= MAX_NAMED_PROFILES) {
      return { message: 'Maximum of ' + MAX_NAMED_PROFILES + ' saved presets reached. Delete one first.' };
    }
    await writeStorage('set', { [PROFILES_KEY]: next });
    if (!isActive()) return { message: 'Reload AI Studio to reconnect Studio.lab.' };
    return {
      message: (matchIndex >= 0 ? 'Updated preset "' : 'Saved preset "') + name + '".',
      savedId: id
    };
  }

  async function applyNamedPreset(presetId: string): Promise<string> {
    const data = await readStorage([PROFILES_KEY]);
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    const found = normalizeNamedProfiles(data[PROFILES_KEY]).find(item => item.id === presetId);
    if (!found) return 'Selected preset was not found.';
    const result = await executeInMainWorld<boolean | { error?: string }>('__sl_applyProfile', { profile: found.profile });
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    if (result === true) return 'Applied preset "' + found.name + '" to the current chat.';
    return 'Could not apply preset "' + found.name + '". Open a chat and try again.';
  }

  async function promoteNamedPreset(presetId: string): Promise<string> {
    const data = await readStorage([PROFILES_KEY]);
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    const found = normalizeNamedProfiles(data[PROFILES_KEY]).find(item => item.id === presetId);
    if (!found) return 'Selected preset was not found.';
    await writeStorage('set', { [STORAGE_KEY]: found.profile });
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    window.dispatchEvent(new Event('__sl_profile_updated'));
    return 'Set "' + found.name + '" as the default profile for new chats.';
  }

  async function deleteNamedPreset(presetId: string): Promise<string> {
    const data = await readStorage([PROFILES_KEY]);
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    const existing = normalizeNamedProfiles(data[PROFILES_KEY]);
    const found = existing.find(item => item.id === presetId);
    if (!found) return 'Selected preset was not found.';
    const next = existing.filter(item => item.id !== presetId);
    await writeStorage('set', { [PROFILES_KEY]: next });
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    return 'Deleted preset "' + found.name + '".';
  }

  async function clearDefaultProfile(): Promise<string> {
    await writeStorage('remove', STORAGE_KEY);
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    selectedInstructionId = '';
    if (rebuildInstructionSelect) rebuildInstructionSelect();
    window.dispatchEvent(new Event('__sl_profile_updated'));
    studio.log('Default Profile Cleared.');
    return 'Default profile removed. Your current chat settings are retained.';
  }

  let isAutoApplying = false;
  let autoApplyTimeout: (() => void) | null = null;

  function isNewChatRoute(pathOrUrl: string = location.pathname): boolean {
    const raw = String(pathOrUrl || '').trim();
    const path = /^https?:\/\//i.test(raw) ? (raw.replace(/^https?:\/\/[^/?#]*/i, '') || '/') : raw;
    return parseGaisRoute(path).isNewChat;
  }

  function triggerAutoApply(): void {
    if (!isActive()) return;
    if (!isNewChatRoute()) return;
    if (isAutoApplying) return;

    if (autoApplyTimeout) autoApplyTimeout();
    autoApplyTimeout = lifetime.timeout(() => {
      autoApplyTimeout = null;
      if (!isActive()) return;
      if (!isNewChatRoute()) return;
      if (isAutoApplying) return;

      readStorage([STORAGE_KEY, PROFILES_KEY]).then(res => {
        if (!isActive()) return;
        switcherPresets = normalizeNamedProfiles(res[PROFILES_KEY]);
        syncSwitcher();
        if (!res[STORAGE_KEY]) return;
        if (!isNewChatRoute()) return;

        isAutoApplying = true;
        let attempts = 0;
        async function attemptApply(): Promise<void> {
          if (!isActive() || !isNewChatRoute()) {
            isAutoApplying = false;
            return;
          }

          attempts++;
          try {
            const result = await executeInMainWorld<boolean>('__sl_applyProfile', { profile: res[STORAGE_KEY] });
            if (!isActive()) { isAutoApplying = false; return; }
            if (result === true) {
              studio.log('Default Profile: Applied successfully.');
              isAutoApplying = false;
              return;
            }
          } catch (error) {
            if (handleError(error)) { isAutoApplying = false; return; }
            studio.log('Default Profile could not apply. ' + (error as Error).message, 'warn');
          }

          if (isActive() && attempts <= 30 && isNewChatRoute()) {
            lifetime.timeout(() => { void attemptApply(); }, 500);
          } else {
            isAutoApplying = false;
          }
        }
        void attemptApply();
      }).catch((error: unknown) => {
        if (!handleError(error)) studio.log('Could not read the default profile. ' + (error as Error).message, 'warn');
      });
    }, 150);
  }

  function onStartupTick(): void {
    if (!isActive()) return;
    if (isNewChatRoute()) {
      triggerAutoApply();
      return;
    }
    readStorage([PROFILES_KEY]).then(data => {
      if (!isActive()) return;
      switcherPresets = normalizeNamedProfiles(data[PROFILES_KEY]);
      syncSwitcher();
    }).catch(() => {});
  }

  lifetime.add(studio.onExtensionInvalidated(() => lifetime.dispose()));
  lifetime.add(() => { isAutoApplying = false; autoApplyTimeout = null; });
  lifetime.listen(window, '__sl_routeChanged', e => {
    const url = ((e as CustomEvent)?.detail as { url?: string } | undefined)?.url || location.href;
    if (url && isNewChatRoute(url)) triggerAutoApply();
    syncSwitcher();
  });

  // Compact in-chat preset switcher pill (shown only on prompt routes when saved presets exist).
  let switcherHost: HTMLElement | null = null;
  let switcherPopover: HTMLElement | null = null;
  let switcherChip: HTMLButtonElement | null = null;
  let switcherPresets: NamedProfile[] = [];
  let switcherFeedbackTimer: (() => void) | null = null;
  let switcherOpen = false;

  function isPromptRoute(): boolean {
    return parseGaisRoute(location.pathname).isPromptRoute;
  }

  function closeSwitcher(restoreFocus = false): void {
    switcherOpen = false;
    if (switcherPopover) switcherPopover.hidden = true;
    switcherChip?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) switcherChip?.focus();
  }

  function removeSwitcher(): void {
    closeSwitcher(false);
    if (switcherFeedbackTimer) { switcherFeedbackTimer(); switcherFeedbackTimer = null; }
    switcherHost?.remove();
    switcherHost = null;
    switcherPopover = null;
    switcherChip = null;
  }

  function positionSwitcher(): void {
    if (!switcherHost || !document.body) return;
    const promptBox = $<HTMLElement>('ms-prompt-box');
    const limitBadge = $<HTMLElement>('.sl-limit-badge');
    let bottomPx = 108;
    if (promptBox && typeof promptBox.getBoundingClientRect === 'function') {
      const rect = promptBox.getBoundingClientRect();
      if (rect && rect.top > 0 && window.innerHeight > rect.top) {
        bottomPx = Math.max(16, Math.round(window.innerHeight - rect.top + 8));
      }
    }
    if (limitBadge && typeof limitBadge.getBoundingClientRect === 'function') {
      const bRect = limitBadge.getBoundingClientRect();
      if (bRect && bRect.height > 0 && bRect.top > 0) {
        const aboveBadge = Math.round(window.innerHeight - bRect.top + 6);
        if (Math.abs(aboveBadge - bottomPx) < 40) bottomPx = aboveBadge;
      }
    }
    switcherHost.style.bottom = bottomPx + 'px';
  }

  function renderSwitcherMenu(): void {
    if (!switcherPopover) return;
    switcherPopover.replaceChildren();
    for (const item of switcherPresets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sl-preset-item';
      btn.setAttribute('role', 'menuitem');
      const title = document.createElement('span');
      title.className = 'sl-preset-item-name';
      title.textContent = item.name;
      const meta = document.createElement('span');
      meta.className = 'sl-preset-item-meta';
      meta.textContent = item.profile.model || '';
      btn.append(title, meta);
      btn.addEventListener('click', async () => {
        closeSwitcher(true);
        const result = await executeInMainWorld<boolean | { error?: string }>('__sl_applyProfile', { profile: item.profile });
        if (!isActive() || !switcherChip) return;
        if (switcherFeedbackTimer) switcherFeedbackTimer();
        switcherChip.textContent = result === true ? 'Applied: ' + item.name : 'Open chat first';
        switcherFeedbackTimer = lifetime.timeout(() => {
          switcherFeedbackTimer = null;
          if (switcherChip) switcherChip.textContent = 'Presets (' + switcherPresets.length + ')';
        }, 2000);
      });
      switcherPopover.appendChild(btn);
    }
  }

  function syncSwitcher(): void {
    if (!isActive() || !document.body || !isPromptRoute() || !switcherPresets.length) {
      removeSwitcher();
      return;
    }
    if (!switcherHost?.isConnected) {
      switcherHost = document.createElement('div');
      switcherHost.className = 'sl-preset-switcher';
      switcherChip = document.createElement('button');
      switcherChip.type = 'button';
      switcherChip.className = 'sl-preset-chip';
      switcherChip.setAttribute('aria-haspopup', 'menu');
      switcherChip.setAttribute('aria-expanded', 'false');
      switcherPopover = document.createElement('div');
      switcherPopover.className = 'sl-preset-popover';
      switcherPopover.setAttribute('role', 'menu');
      switcherPopover.hidden = true;
      switcherChip.addEventListener('click', event => {
        event.stopPropagation();
        switcherOpen = !switcherOpen;
        if (switcherPopover) switcherPopover.hidden = !switcherOpen;
        switcherChip?.setAttribute('aria-expanded', String(switcherOpen));
        if (switcherOpen) {
          positionSwitcher();
          switcherPopover?.querySelector<HTMLButtonElement>('button')?.focus();
        }
      });
      switcherHost.append(switcherPopover, switcherChip);
      document.body.appendChild(switcherHost);
    }
    if (switcherChip && !switcherFeedbackTimer) {
      switcherChip.textContent = 'Presets (' + switcherPresets.length + ')';
    }
    renderSwitcherMenu();
    positionSwitcher();
  }

  lifetime.add(() => removeSwitcher());
  lifetime.listen(document, 'keydown', event => {
    if (switcherOpen && (event as KeyboardEvent).key === 'Escape') {
      event.stopPropagation();
      closeSwitcher(true);
    }
  }, true);
  lifetime.listen(document, 'click', event => {
    if (switcherOpen && switcherHost && !switcherHost.contains(event.target as Node | null)) {
      closeSwitcher(false);
    }
  }, true);
  lifetime.listen(window, 'resize', () => { if (switcherHost) positionSwitcher(); });

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    lifetime.timeout(onStartupTick, 1000);
  } else {
    lifetime.listen(window, 'DOMContentLoaded', () => {
      lifetime.timeout(onStartupTick, 1000);
    }, { once: true });
  }

  studio.registerModule({
    id: 'default-profile',
    group: 'modules',
    order: 10,
    title: 'Default Profile',
    subtitle: 'Auto-apply your preferred model and instructions',
    alwaysSelected: true,
    dispose() { lifetime.dispose(); },
    onRouteChange(ctx: ModuleContext) {
      const url = (ctx && ctx.currentUrl) || location.href;
      if (isNewChatRoute(url) || isNewChatRoute(location.pathname)) {
        triggerAutoApply();
      }
    },
    renderControls: () => `
      <div class="sl-setting-tool-fields" data-sl-controls-for="default-profile" data-sl-search="New chat defaults default profile model saved instruction sync library save current settings remove default">
        <div class="sl-profile-setup">
            <div class="sl-setting-row sl-profile-instruction-row">
              <div class="sl-setting-copy">
                <label class="sl-setting-label" for="sl-profile-instruction">System instruction</label>
                <p class="sl-setting-help" id="sl-profile-instruction-help">Choose a saved instruction for new chats.</p>
              </div>
              <div class="sl-setting-control">
                <select class="sl-setting-input" id="sl-profile-instruction" aria-describedby="sl-profile-instruction-help">
                  <option value="">No saved instruction</option>
                </select>
                <button type="button" class="sl-settings-button" id="sl-profile-sync" aria-describedby="sl-profile-instruction-help">Refresh library</button>
              </div>
            </div>
            <div class="sl-setting-row sl-profile-saved-row">
              <div class="sl-setting-copy"><span class="sl-setting-label">Model and run settings</span><p class="sl-setting-help" id="sl-current-profile-stats">No default profile saved.</p></div>
              <div class="sl-setting-actions">
              <button type="button" class="sl-settings-button" id="sl-profile-save">Use current chat</button>
              <button type="button" class="sl-settings-button destructive" id="sl-profile-clear" hidden>Remove default</button>
              </div>
            </div>
            <div class="sl-setting-row sl-profile-presets-row">
              <div class="sl-setting-copy">
                <label class="sl-setting-label" for="sl-profile-preset-name">Named presets</label>
                <p class="sl-setting-help" id="sl-profile-preset-help">Save multiple model and run-setting setups (Coding, Roleplay, Translation).</p>
              </div>
              <div class="sl-setting-control sl-profile-preset-create">
                <input type="text" class="sl-setting-input" id="sl-profile-preset-name" maxlength="60" placeholder="Preset name" aria-describedby="sl-profile-preset-help">
                <button type="button" class="sl-settings-button" id="sl-profile-preset-save">Save preset</button>
              </div>
            </div>
            <div class="sl-setting-row sl-profile-presets-list-row" id="sl-profile-presets-list-row" hidden>
              <div class="sl-setting-copy">
                <label class="sl-setting-label" for="sl-profile-preset-select">Saved presets</label>
                <p class="sl-setting-help" id="sl-profile-preset-summary"></p>
              </div>
              <div class="sl-setting-control sl-profile-preset-manage">
                <select class="sl-setting-input" id="sl-profile-preset-select" aria-describedby="sl-profile-preset-summary"></select>
                <div class="sl-setting-actions sl-profile-preset-actions">
                  <button type="button" class="sl-settings-button" id="sl-profile-preset-apply">Apply now</button>
                  <button type="button" class="sl-settings-button" id="sl-profile-preset-default">Set as default</button>
                  <button type="button" class="sl-settings-button destructive" id="sl-profile-preset-delete">Delete</button>
                </div>
              </div>
            </div>
            <div class="sl-setting-row sl-profile-presets-transfer-row">
              <div class="sl-setting-copy">
                <span class="sl-setting-label">Transfer presets</span>
                <p class="sl-setting-help">Back up or import saved presets as JSON (up to 20 presets).</p>
              </div>
              <div class="sl-setting-actions sl-profile-preset-actions">
                <button type="button" class="sl-settings-button" id="sl-profile-preset-export">Export JSON</button>
                <button type="button" class="sl-settings-button" id="sl-profile-preset-import">Import JSON</button>
                <input type="file" id="sl-profile-preset-file" accept=".json,application/json" hidden>
              </div>
            </div>
        </div>
        <p class="sl-setting-help" id="sl-profile-status" role="status" aria-live="polite" aria-atomic="true"></p>
      </div>
    `,
    bindControls: (modalEl, ctx) => {
      if (!isActive()) return () => {};
      const select = $<HTMLSelectElement>('#sl-profile-instruction', modalEl);
      const save = $<HTMLButtonElement>('#sl-profile-save', modalEl);
      const clear = $<HTMLButtonElement>('#sl-profile-clear', modalEl);
      const syncButton = $<HTMLButtonElement>('#sl-profile-sync', modalEl);
      const presetNameInput = $<HTMLInputElement>('#sl-profile-preset-name', modalEl);
      const presetSaveBtn = $<HTMLButtonElement>('#sl-profile-preset-save', modalEl);
      const presetListRow = $<HTMLElement>('#sl-profile-presets-list-row', modalEl);
      const presetSelect = $<HTMLSelectElement>('#sl-profile-preset-select', modalEl);
      const presetSummary = $<HTMLElement>('#sl-profile-preset-summary', modalEl);
      const presetApplyBtn = $<HTMLButtonElement>('#sl-profile-preset-apply', modalEl);
      const presetDefaultBtn = $<HTMLButtonElement>('#sl-profile-preset-default', modalEl);
      const presetDeleteBtn = $<HTMLButtonElement>('#sl-profile-preset-delete', modalEl);
      const presetExportBtn = $<HTMLButtonElement>('#sl-profile-preset-export', modalEl);
      const presetImportBtn = $<HTMLButtonElement>('#sl-profile-preset-import', modalEl);
      const presetFileInput = $<HTMLInputElement>('#sl-profile-preset-file', modalEl);
      const status = $<HTMLElement>('#sl-profile-status', modalEl);
      const fields = $<HTMLElement>('[data-sl-controls-for="default-profile"]', modalEl);
      const styledSelect = slWindow.StudioLabSelect?.enhance(select);
      const styledPresetSelect = slWindow.StudioLabSelect?.enhance(presetSelect);
      const bindScope = scope();
      let disposed = false;
      let busy = false;
      let pendingClearHide = false;
      let selectionRevision = 0;
      let libraryRevision = 0;
      let statsRevision = 0;
      let presetsRevision = 0;
      let savedPresets: NamedProfile[] = [];
      let selectedPresetId = '';
      selectedInstructionId = '';

      const disposeBinding = lifetime.add(() => {
        disposed = true;
        styledSelect?.dispose();
        styledPresetSelect?.dispose();
        bindScope.dispose();
        if (rebuildInstructionSelect === rebuildSelect) rebuildInstructionSelect = null;
      });

      function listen(target: EventTarget | null | undefined, type: string, callback: EventListener): void {
        if (!target) return;
        bindScope.on(target, type, callback);
      }

      function report(message: string): void {
        if (disposed) return;
        if (status) status.textContent = message;
        else ctx?.announceSettings?.(message);
      }

      function setBusy(value: boolean, invoker?: HTMLElement | null): void {
        busy = value;
        fields?.setAttribute('aria-busy', String(value));
        for (const control of [select, save, clear, syncButton, presetNameInput, presetSaveBtn, presetSelect, presetApplyBtn, presetDefaultBtn, presetDeleteBtn, presetExportBtn, presetImportBtn]) {
          if (!control) continue;
          // Keep the invoker focusable while busy; the shared guard prevents repeated activation.
          control.disabled = value && control !== invoker;
          if (value && control === invoker) control.setAttribute('aria-disabled', 'true');
          else control.removeAttribute('aria-disabled');
        }
        styledSelect?.refresh();
        styledPresetSelect?.refresh();
      }

      function renderPresetSummary(): void {
        if (!presetSummary) return;
        const found = savedPresets.find(item => item.id === selectedPresetId);
        if (!found) { presetSummary.textContent = ''; return; }
        const adv = found.profile.advanced && typeof found.profile.advanced === 'object' ? Object.keys(found.profile.advanced).length : 0;
        const tools = (found.profile.tools || []).filter(t => t.checked).length;
        presetSummary.textContent = (found.profile.model || 'Unknown model') +
          (tools ? ' · ' + tools + ' enabled tools' : '') +
          (adv ? ' · ' + adv + ' advanced' : '');
      }

      function renderPresets(items: NamedProfile[]): void {
        savedPresets = items;
        switcherPresets = items;
        syncSwitcher();
        if (!presetListRow || !presetSelect || disposed) return;
        if (!items.length) {
          const returnFocus = presetListRow.contains(document.activeElement);
          presetListRow.hidden = true;
          presetSelect.replaceChildren();
          selectedPresetId = '';
          renderPresetSummary();
          styledPresetSelect?.refresh();
          if (returnFocus) presetNameInput?.focus();
          return;
        }
        presetListRow.hidden = false;
        if (!items.some(item => item.id === selectedPresetId)) selectedPresetId = items[0].id;
        presetSelect.replaceChildren();
        for (const item of items) {
          const option = document.createElement('option');
          option.value = item.id;
          option.textContent = item.name;
          presetSelect.appendChild(option);
        }
        presetSelect.value = selectedPresetId;
        renderPresetSummary();
        styledPresetSelect?.refresh();
      }

      function reloadPresets(): void {
        const revision = ++presetsRevision;
        readStorage([PROFILES_KEY]).then(data => {
          if (!disposed && presetsRevision === revision) renderPresets(normalizeNamedProfiles(data[PROFILES_KEY]));
        }).catch((error: unknown) => {
          if (!handleError(error)) report('Could not read saved presets. ' + (error as Error).message);
        });
      }

      function hideClear(): void {
        if (!clear) return;
        const returnFocus = document.activeElement === clear;
        clear.hidden = true;
        pendingClearHide = false;
        if (returnFocus) save?.focus();
      }

      function rebuildSelect(): void {
        if (!select || disposed) return;
        select.replaceChildren();
        const items = instructionOptions.length ? instructionOptions : [{ value: '', text: 'No saved instruction' }];
        if (!items.some(item => item.value === selectedInstructionId)) selectedInstructionId = '';
        for (const item of items) {
          const option = document.createElement('option');
          option.value = item.value;
          option.textContent = item.text || '';
          select.appendChild(option);
        }
        select.value = selectedInstructionId;
        styledSelect?.refresh();
      }
      rebuildInstructionSelect = rebuildSelect;

      function applySavedSelection(profile: SavedProfile | undefined): void {
        selectedInstructionId = typeof profile?.systemInstructionId === 'string' ? profile.systemInstructionId : '';
        rebuildSelect();
      }

      function reloadSavedSelection(): void {
        const revision = ++selectionRevision;
        readStorage([STORAGE_KEY]).then(data => {
          if (!disposed && selectionRevision === revision) applySavedSelection(data[STORAGE_KEY] as SavedProfile | undefined);
        }).catch((error: unknown) => {
          if (!handleError(error)) report('Could not read the default profile. ' + (error as Error).message);
        });
      }

      function updateStatsDisplay(): void {
        const revision = ++statsRevision;
        readStorage([STORAGE_KEY, LIBRARY_KEY, INSTALLED_KEY]).then(data => {
          if (disposed || statsRevision !== revision) return;
          const stats = $<HTMLElement>('#sl-current-profile-stats', modalEl);
          const profile = data[STORAGE_KEY] as SavedProfile | undefined;
          if (!stats) return;
          if (clear) {
            if (profile) { clear.hidden = false; pendingClearHide = false; }
            else if (busy && document.activeElement === clear) pendingClearHide = true;
            else hideClear();
          }
          if (!profile?.model) {
            stats.textContent = 'No default profile saved.';
            return;
          }
          let instruction = 'No saved instruction';
          if (profile.systemInstructionId) {
            const options: InstructionItem[] = [
              ...(Array.isArray(data[LIBRARY_KEY]) ? (data[LIBRARY_KEY] as InstructionItem[]) : []),
              ...readInstalledPrompts(data[INSTALLED_KEY])
            ];
            const found = options.find(item => item.id === profile.systemInstructionId);
            if (found) instruction = found.text;
            else if (profile.systemInstructions) instruction = 'Saved instruction';
          } else if (profile.systemInstructions) {
            instruction = 'Saved instruction';
          }
    const advancedCount = profile.advanced && typeof profile.advanced === 'object' ? Object.keys(profile.advanced).length : 0;
    const tools = (profile.tools || []).filter(tool => tool.checked).length;
    stats.textContent = profile.model + ' · ' + instruction +
      (tools ? ' · ' + tools + ' enabled tools' : '') +
      (advancedCount ? ' · ' + advancedCount + ' advanced' : '');
        }).catch((error: unknown) => {
          if (!handleError(error)) report('Could not read the default profile. ' + (error as Error).message);
        });
      }

      async function run(action: () => Promise<string>, pending: string, invoker: HTMLElement | null): Promise<void> {
        if (busy || disposed) return;
        setBusy(true, invoker);
        report(pending);
        try {
          report(await action());
          if (!disposed) updateStatsDisplay();
        } catch (error) {
          if (!handleError(error)) report('The profile action could not finish. ' + ((error as Error).message || 'Try again.'));
        } finally {
          if (!disposed) {
            setBusy(false);
            if (pendingClearHide) hideClear();
          }
        }
      }

      listen(select, 'change', () => { selectedInstructionId = select!.value; selectionRevision++; });
      listen(save, 'click', () => { void run(saveCurrentAsDefault, 'Reading current settings…', save); });
      listen(clear, 'click', () => { void run(clearDefaultProfile, 'Removing default profile…', clear); });
      listen(syncButton, 'click', () => { void run(syncLibrary, 'Syncing saved instructions…', syncButton); });
      listen(presetSelect, 'change', () => { selectedPresetId = presetSelect!.value; renderPresetSummary(); });
      listen(presetSaveBtn, 'click', () => {
        const raw = presetNameInput ? presetNameInput.value : '';
        void run(async () => {
          const res = await saveNamedPreset(raw);
          if (res.savedId && !disposed) {
            selectedPresetId = res.savedId;
            if (presetNameInput) presetNameInput.value = '';
            reloadPresets();
          }
          return res.message;
        }, 'Saving preset…', presetSaveBtn);
      });
      listen(presetApplyBtn, 'click', () => {
        if (!selectedPresetId) return;
        void run(() => applyNamedPreset(selectedPresetId), 'Applying preset…', presetApplyBtn);
      });
      listen(presetDefaultBtn, 'click', () => {
        if (!selectedPresetId) return;
        void run(() => promoteNamedPreset(selectedPresetId), 'Updating default profile…', presetDefaultBtn);
      });
      listen(presetDeleteBtn, 'click', () => {
        if (!selectedPresetId) return;
        const targetId = selectedPresetId;
        void run(async () => {
          const msg = await deleteNamedPreset(targetId);
          if (!disposed) reloadPresets();
          return msg;
        }, 'Deleting preset…', presetDeleteBtn);
      });
      listen(presetExportBtn, 'click', () => {
        void run(async () => {
          const data = await readStorage([PROFILES_KEY]);
          if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
          const items = normalizeNamedProfiles(data[PROFILES_KEY]);
          if (!items.length) return 'No saved presets to export yet.';
          const payload = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), presets: items }, null, 2);
          const blob = new Blob([payload], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = 'studiolab-presets.json';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          return 'Exported ' + items.length + ' preset' + (items.length === 1 ? '' : 's') + ' to JSON.';
        }, 'Exporting presets…', presetExportBtn);
      });
      listen(presetImportBtn, 'click', () => {
        if (!busy && !disposed) presetFileInput?.click();
      });
      listen(presetFileInput, 'change', () => {
        const file = presetFileInput?.files?.[0];
        if (!file) return;
        void run(async () => {
          try {
            if (file.size > 512 * 1024) return 'Preset file is too large (max 512 KB).';
            const parsed = JSON.parse(await file.text()) as { presets?: unknown } | unknown[];
            const incomingRaw = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? parsed.presets : null);
            const incoming = normalizeNamedProfiles(incomingRaw);
            if (!incoming.length) return 'No valid presets found in that JSON file.';
            const data = await readStorage([PROFILES_KEY]);
            if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
            const merged = normalizeNamedProfiles(data[PROFILES_KEY]).slice();
            let added = 0;
            let updated = 0;
            let skipped = 0;
            for (const item of incoming) {
              const idx = merged.findIndex(m => m.name.toLowerCase() === item.name.toLowerCase());
              if (idx >= 0) {
                merged[idx] = { ...item, id: merged[idx].id, updatedAt: Date.now() };
                updated++;
              } else if (merged.length < MAX_NAMED_PROFILES) {
                merged.push({ ...item, id: 'preset_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6), updatedAt: Date.now() });
                added++;
              } else {
                skipped++;
              }
            }
            await writeStorage('set', { [PROFILES_KEY]: merged });
            if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
            switcherPresets = merged;
            syncSwitcher();
            reloadPresets();
            return 'Imported presets: ' + added + ' added, ' + updated + ' updated' + (skipped ? ', ' + skipped + ' skipped (limit ' + MAX_NAMED_PROFILES + ')' : '') + '.';
          } catch (_) {
            return 'Could not read preset file. Make sure it is valid JSON.';
          } finally {
            if (presetFileInput) presetFileInput.value = '';
          }
        }, 'Importing presets…', presetImportBtn);
      });
      listen(window, '__sl_profile_updated', () => { updateStatsDisplay(); reloadSavedSelection(); });

      let storageChanges: typeof chrome.storage.onChanged | undefined;
      try {
        if (isActive()) storageChanges = chrome.storage.onChanged;
      } catch (error) {
        if (!handleError(error)) throw error;
      }
      if (storageChanges?.addListener) {
        const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
          if (disposed || area !== 'local') return;
          if (changes[INSTALLED_KEY]) installedInstructions = readInstalledPrompts(changes[INSTALLED_KEY].newValue);
          if (changes[LIBRARY_KEY] || changes[INSTALLED_KEY]) {
            libraryRevision++;
            renderLibraryOptions(changes[LIBRARY_KEY] ? changes[LIBRARY_KEY].newValue : nativeInstructions);
          }
          if (changes[STORAGE_KEY]) {
            selectionRevision++;
            applySavedSelection(changes[STORAGE_KEY].newValue as SavedProfile | undefined);
            updateStatsDisplay();
          }
          if (changes[PROFILES_KEY]) {
            presetsRevision++;
            renderPresets(normalizeNamedProfiles(changes[PROFILES_KEY].newValue));
          }
        };
        try {
          storageChanges.addListener(changed);
          bindScope.add(() => {
            try { storageChanges!.removeListener(changed); }
            catch (error) { if (!handleError(error)) throw error; }
          });
        } catch (error) {
          if (!handleError(error)) throw error;
        }
      }

      updateStatsDisplay();
      const initialSelectionRevision = selectionRevision;
      const initialLibraryRevision = libraryRevision;
      const initialPresetsRevision = presetsRevision;
      readStorage([STORAGE_KEY, PROFILES_KEY, LIBRARY_KEY, INSTALLED_KEY]).then(data => {
        if (disposed) return;
        if (libraryRevision === initialLibraryRevision) {
          installedInstructions = readInstalledPrompts(data[INSTALLED_KEY]);
          renderLibraryOptions(data[LIBRARY_KEY] || []);
        }
        if (selectionRevision === initialSelectionRevision) applySavedSelection(data[STORAGE_KEY] as SavedProfile | undefined);
        if (presetsRevision === initialPresetsRevision) renderPresets(normalizeNamedProfiles(data[PROFILES_KEY]));
      }).catch((error: unknown) => {
        if (!handleError(error)) report('Could not read saved instructions. ' + (error as Error).message);
      });
      return disposeBinding;
    }
  });
}

initDefaultProfile();
