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
  advanced?: Record<string, number | string>;
  error?: string;
  [key: string]: unknown;
}

function initDefaultProfile(): void {
  if (!slWindow.StudioLab || typeof slWindow.StudioLab.registerModule !== 'function') return;

  const studio = slWindow.StudioLab;
  const { $, scope, store } = slWindow.StudioLabCore!;

  const STORAGE_KEY = 'sl_defaultProfile';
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

  async function saveCurrentAsDefault(): Promise<string> {
    const selectedId = selectedInstructionId;
    const profile = await executeInMainWorld<SavedProfile | null>('__sl_captureProfile');
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    if (!profile || profile.error) {
      studio.log('Could not capture settings. Ensure you have loaded a chat and selected a model.');
      return 'Could not read current settings. Open a chat and select a model first.';
    }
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
    await writeStorage('set', { [STORAGE_KEY]: profile });
    if (!isActive()) return 'Reload AI Studio to reconnect Studio.lab.';
    window.dispatchEvent(new Event('__sl_profile_updated'));
    studio.log('Default Profile Saved!');
    return 'Current model and run settings saved as the default profile.';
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

      readStorage([STORAGE_KEY]).then(res => {
        if (!isActive()) return;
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

  lifetime.add(studio.onExtensionInvalidated(() => lifetime.dispose()));
  lifetime.add(() => { isAutoApplying = false; autoApplyTimeout = null; });
  lifetime.listen(window, '__sl_routeChanged', e => {
    const url = ((e as CustomEvent)?.detail as { url?: string } | undefined)?.url || location.href;
    if (url && isNewChatRoute(url)) triggerAutoApply();
  });

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    lifetime.timeout(triggerAutoApply, 1000);
  } else {
    lifetime.listen(window, 'DOMContentLoaded', () => lifetime.timeout(triggerAutoApply, 1000), { once: true });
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
      const status = $<HTMLElement>('#sl-profile-status', modalEl);
      const fields = $<HTMLElement>('[data-sl-controls-for="default-profile"]', modalEl);
      const styledSelect = slWindow.StudioLabSelect?.enhance(select);
      const bindScope = scope();
      let disposed = false;
      let busy = false;
      let pendingClearHide = false;
      let selectionRevision = 0;
      let libraryRevision = 0;
      let statsRevision = 0;
      selectedInstructionId = '';

      const disposeBinding = lifetime.add(() => {
        disposed = true;
        styledSelect?.dispose();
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
        for (const control of [select, save, clear, syncButton]) {
          if (!control) continue;
          // Keep the invoker focusable while busy; the shared guard prevents repeated activation.
          control.disabled = value && control !== invoker;
          if (value && control === invoker) control.setAttribute('aria-disabled', 'true');
          else control.removeAttribute('aria-disabled');
        }
        styledSelect?.refresh();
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
          const tools = (profile.tools || []).filter(tool => tool.checked).length;
          stats.textContent = profile.model + ' · ' + instruction + (tools ? ' · ' + tools + ' enabled tools' : '');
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
      readStorage([STORAGE_KEY, LIBRARY_KEY, INSTALLED_KEY]).then(data => {
        if (disposed) return;
        if (libraryRevision === initialLibraryRevision) {
          installedInstructions = readInstalledPrompts(data[INSTALLED_KEY]);
          renderLibraryOptions(data[LIBRARY_KEY] || []);
        }
        if (selectionRevision === initialSelectionRevision) applySavedSelection(data[STORAGE_KEY] as SavedProfile | undefined);
      }).catch((error: unknown) => {
        if (!handleError(error)) report('Could not read saved instructions. ' + (error as Error).message);
      });
      return disposeBinding;
    }
  });
}

initDefaultProfile();
