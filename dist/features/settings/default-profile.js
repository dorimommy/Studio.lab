"use strict";
(() => {
  // src/features/types.ts
  var slWindow = window;

  // src/shared/gais-route.ts
  var RESERVED_GAIS_PROMPT_IDS = /* @__PURE__ */ new Set([
    "new_chat",
    "new_comparison",
    "new_image",
    "new_video",
    "new_music",
    "new_multiturn",
    "new_chunk",
    "new_structured",
    "new_freeform"
  ]);
  var ROUTE_PREFIX_RE = /^\/(?:app(?:\/|$))?(?:u\/(\d+)(?:\/|$))?/;
  var PROMPT_SEGMENT_RE = /^\/prompts\/([A-Za-z0-9_-]+)$/;
  function extractPathname(input) {
    const raw = String(input || "").trim();
    if (!raw) return "/";
    if (/^https?:\/\//i.test(raw)) {
      try {
        return new URL(raw).pathname || "/";
      } catch {
        const strippedUrl = raw.replace(/^https?:\/\/[^/?#]*/i, "").split(/[?#]/, 1)[0];
        if (!strippedUrl) return "/";
        return strippedUrl.startsWith("/") ? strippedUrl : "/" + strippedUrl;
      }
    }
    const stripped = raw.split(/[?#]/, 1)[0];
    if (!stripped) return "/";
    return stripped.startsWith("/") ? stripped : "/" + stripped;
  }
  function parseGaisRoute(pathname) {
    const normalized = extractPathname(pathname);
    const prefixMatch = normalized.match(ROUTE_PREFIX_RE);
    const accountIndex = prefixMatch?.[1] ?? null;
    const accountPrefix = accountIndex !== null ? `/u/${accountIndex}` : "";
    const remainder = prefixMatch ? normalized.slice(prefixMatch[0].length) : normalized.replace(/^\/+/, "");
    const trimmed = remainder.replace(/\/+$/, "");
    const canonicalPath = trimmed ? `/${trimmed}` : "/";
    const isPromptRoute = canonicalPath === "/prompts" || canonicalPath.startsWith("/prompts/");
    const promptMatch = canonicalPath.match(PROMPT_SEGMENT_RE);
    const rawId = promptMatch ? promptMatch[1] : null;
    const isReservedPrompt = rawId !== null && RESERVED_GAIS_PROMPT_IDS.has(rawId);
    const isNewChat = rawId === "new_chat";
    const promptId = rawId !== null && !isReservedPrompt ? rawId : null;
    const isSavedChat = promptId !== null;
    return {
      accountPrefix,
      accountIndex,
      canonicalPath,
      promptId,
      isPromptRoute,
      isReservedPrompt,
      isNewChat,
      isSavedChat
    };
  }

  // src/features/settings/default-profile.ts
  function initDefaultProfile() {
    if (!slWindow.StudioLab || typeof slWindow.StudioLab.registerModule !== "function") return;
    const studio = slWindow.StudioLab;
    const { $, scope, store } = slWindow.StudioLabCore;
    const STORAGE_KEY = "sl_defaultProfile";
    const LIBRARY_KEY = "sl_sysInstLibrary";
    const INSTALLED_KEY = "slInstalledAssets";
    const lifetime = studio.createScope();
    let nativeInstructions = [];
    let installedInstructions = [];
    function isActive() {
      return !lifetime.disposed && studio.isExtensionActive();
    }
    function contextError() {
      return new Error("Extension context invalidated");
    }
    function handleError(error) {
      if (!studio.handleExtensionError(error)) return false;
      lifetime.dispose();
      return true;
    }
    function storageOperation(method, value) {
      if (!isActive()) return Promise.reject(contextError());
      return new Promise((resolve, reject) => {
        let settled = false;
        const cancel = lifetime.add(() => {
          if (settled) return;
          settled = true;
          reject(contextError());
        });
        function finish(error, result) {
          if (settled) return;
          settled = true;
          cancel();
          if (error) {
            handleError(error);
            reject(error);
          } else resolve(result);
        }
        try {
          const call = method === "get" ? store.get(value) : method === "set" ? store.set(value) : store.remove(value);
          call.then(
            (result) => {
              if (!isActive()) {
                finish(contextError());
                return;
              }
              finish(null, result);
            },
            (error) => finish(error instanceof Error ? error : new Error(String(error?.message || error)))
          );
        } catch (error) {
          finish(error);
        }
      });
    }
    function readStorage(keys) {
      return storageOperation("get", keys).then((data) => data || {});
    }
    function readInstalledPrompts(items) {
      const result = [];
      if (!Array.isArray(items) || !slWindow.StudioLabCatalogSchema) return result;
      for (const item of items.slice(0, 100)) {
        try {
          const clean = slWindow.StudioLabCatalogSchema.validateAsset(item);
          if (clean.kind === "prompt") {
            result.push({
              id: "studio-lab:" + clean.id,
              text: clean.title + " \xB7 Studio.lab",
              instructionText: clean.payload.text
            });
          }
        } catch (_) {
        }
      }
      return result;
    }
    function executeInMainWorld(eventName, payload = {}) {
      if (!isActive()) return Promise.resolve({ error: "Extension context invalidated" });
      return new Promise((resolve) => {
        const eventId = Math.random().toString(36).slice(2, 11);
        let settled = false;
        let cancelTimeout = () => {
        };
        let cancel = () => {
        };
        function finish(result) {
          if (settled) return;
          settled = true;
          cancelTimeout();
          cancel();
          window.removeEventListener("__sl_result_" + eventId, listener);
          resolve(result);
        }
        const listener = (e) => {
          const detail = e?.detail;
          if (detail?.error) handleError(new Error(detail.error));
          if (!isActive()) {
            finish({ error: "Extension context invalidated" });
            return;
          }
          finish(detail);
        };
        cancel = lifetime.add(() => finish({ error: "Extension context invalidated" }));
        cancelTimeout = lifetime.timeout(() => {
          finish({ error: "Timeout waiting for MAIN world" });
        }, 5e3);
        window.addEventListener("__sl_result_" + eventId, listener);
        payload.eventId = eventId;
        window.dispatchEvent(new CustomEvent(eventName, { detail: payload }));
      });
    }
    let selectedInstructionId = "";
    let instructionOptions = [];
    let rebuildInstructionSelect = null;
    function writeStorage(method, value) {
      return storageOperation(method, value);
    }
    function renderLibraryOptions(items) {
      nativeInstructions = Array.isArray(items) ? items : [];
      instructionOptions = [{ value: "", text: "No saved instruction" }];
      [...nativeInstructions, ...installedInstructions].forEach((item) => {
        instructionOptions.push({ value: item.id, text: item.text });
      });
      if (rebuildInstructionSelect) rebuildInstructionSelect();
    }
    async function syncLibrary() {
      const items = await executeInMainWorld("__sl_syncLibrary");
      if (!isActive()) return "Reload AI Studio to reconnect Studio.lab.";
      if (!Array.isArray(items) || items.error) {
        studio.log("Could not sync library. " + (items?.error || "Make sure you are in a chat."));
        return "Could not sync instructions. " + (items?.error || "Open a chat and try again.");
      }
      await writeStorage("set", { [LIBRARY_KEY]: items });
      if (!isActive()) return "Reload AI Studio to reconnect Studio.lab.";
      renderLibraryOptions(items);
      studio.log("Synced " + items.length + " instructions from your library!");
      return "Synced " + items.length + " saved instructions from AI Studio.";
    }
    async function saveCurrentAsDefault() {
      const selectedId = selectedInstructionId;
      const profile = await executeInMainWorld("__sl_captureProfile");
      if (!isActive()) return "Reload AI Studio to reconnect Studio.lab.";
      if (!profile || profile.error) {
        studio.log("Could not capture settings. Ensure you have loaded a chat and selected a model.");
        return "Could not read current settings. Open a chat and select a model first.";
      }
      if (selectedId !== null && selectedId !== "") {
        profile.systemInstructionId = selectedId;
        const data = await readStorage([LIBRARY_KEY, INSTALLED_KEY]);
        const options = [
          ...Array.isArray(data[LIBRARY_KEY]) ? data[LIBRARY_KEY] : [],
          ...readInstalledPrompts(data[INSTALLED_KEY])
        ];
        const found = options.find((item) => item.id === selectedId);
        if (found) profile.systemInstructions = found.instructionText || found.text;
      } else {
        profile.systemInstructionId = null;
        profile.systemInstructions = null;
      }
      await writeStorage("set", { [STORAGE_KEY]: profile });
      if (!isActive()) return "Reload AI Studio to reconnect Studio.lab.";
      window.dispatchEvent(new Event("__sl_profile_updated"));
      studio.log("Default Profile Saved!");
      return "Current model and run settings saved as the default profile.";
    }
    async function clearDefaultProfile() {
      await writeStorage("remove", STORAGE_KEY);
      if (!isActive()) return "Reload AI Studio to reconnect Studio.lab.";
      selectedInstructionId = "";
      if (rebuildInstructionSelect) rebuildInstructionSelect();
      window.dispatchEvent(new Event("__sl_profile_updated"));
      studio.log("Default Profile Cleared.");
      return "Default profile removed. Your current chat settings are retained.";
    }
    let isAutoApplying = false;
    let autoApplyTimeout = null;
    function isNewChatRoute(pathOrUrl = location.pathname) {
      const raw = String(pathOrUrl || "").trim();
      const path = /^https?:\/\//i.test(raw) ? raw.replace(/^https?:\/\/[^/?#]*/i, "") || "/" : raw;
      return parseGaisRoute(path).isNewChat;
    }
    function triggerAutoApply() {
      if (!isActive()) return;
      if (!isNewChatRoute()) return;
      if (isAutoApplying) return;
      if (autoApplyTimeout) autoApplyTimeout();
      autoApplyTimeout = lifetime.timeout(() => {
        autoApplyTimeout = null;
        if (!isActive()) return;
        if (!isNewChatRoute()) return;
        if (isAutoApplying) return;
        readStorage([STORAGE_KEY]).then((res) => {
          if (!isActive()) return;
          if (!res[STORAGE_KEY]) return;
          if (!isNewChatRoute()) return;
          isAutoApplying = true;
          let attempts = 0;
          async function attemptApply() {
            if (!isActive() || !isNewChatRoute()) {
              isAutoApplying = false;
              return;
            }
            attempts++;
            try {
              const result = await executeInMainWorld("__sl_applyProfile", { profile: res[STORAGE_KEY] });
              if (!isActive()) {
                isAutoApplying = false;
                return;
              }
              if (result === true) {
                studio.log("Default Profile: Applied successfully.");
                isAutoApplying = false;
                return;
              }
            } catch (error) {
              if (handleError(error)) {
                isAutoApplying = false;
                return;
              }
              studio.log("Default Profile could not apply. " + error.message, "warn");
            }
            if (isActive() && attempts <= 30 && isNewChatRoute()) {
              lifetime.timeout(() => {
                void attemptApply();
              }, 500);
            } else {
              isAutoApplying = false;
            }
          }
          void attemptApply();
        }).catch((error) => {
          if (!handleError(error)) studio.log("Could not read the default profile. " + error.message, "warn");
        });
      }, 150);
    }
    lifetime.add(studio.onExtensionInvalidated(() => lifetime.dispose()));
    lifetime.add(() => {
      isAutoApplying = false;
      autoApplyTimeout = null;
    });
    lifetime.listen(window, "__sl_routeChanged", (e) => {
      const url = e?.detail?.url || location.href;
      if (url && isNewChatRoute(url)) triggerAutoApply();
    });
    if (document.readyState === "complete" || document.readyState === "interactive") {
      lifetime.timeout(triggerAutoApply, 1e3);
    } else {
      lifetime.listen(window, "DOMContentLoaded", () => lifetime.timeout(triggerAutoApply, 1e3), { once: true });
    }
    studio.registerModule({
      id: "default-profile",
      group: "modules",
      order: 10,
      title: "Default Profile",
      subtitle: "Auto-apply your preferred model and instructions",
      alwaysSelected: true,
      dispose() {
        lifetime.dispose();
      },
      onRouteChange(ctx) {
        const url = ctx && ctx.currentUrl || location.href;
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
        if (!isActive()) return () => {
        };
        const select = $("#sl-profile-instruction", modalEl);
        const save = $("#sl-profile-save", modalEl);
        const clear = $("#sl-profile-clear", modalEl);
        const syncButton = $("#sl-profile-sync", modalEl);
        const status = $("#sl-profile-status", modalEl);
        const fields = $('[data-sl-controls-for="default-profile"]', modalEl);
        const styledSelect = slWindow.StudioLabSelect?.enhance(select);
        const bindScope = scope();
        let disposed = false;
        let busy = false;
        let pendingClearHide = false;
        let selectionRevision = 0;
        let libraryRevision = 0;
        let statsRevision = 0;
        selectedInstructionId = "";
        const disposeBinding = lifetime.add(() => {
          disposed = true;
          styledSelect?.dispose();
          bindScope.dispose();
          if (rebuildInstructionSelect === rebuildSelect) rebuildInstructionSelect = null;
        });
        function listen(target, type, callback) {
          if (!target) return;
          bindScope.on(target, type, callback);
        }
        function report(message) {
          if (disposed) return;
          if (status) status.textContent = message;
          else ctx?.announceSettings?.(message);
        }
        function setBusy(value, invoker) {
          busy = value;
          fields?.setAttribute("aria-busy", String(value));
          for (const control of [select, save, clear, syncButton]) {
            if (!control) continue;
            control.disabled = value && control !== invoker;
            if (value && control === invoker) control.setAttribute("aria-disabled", "true");
            else control.removeAttribute("aria-disabled");
          }
          styledSelect?.refresh();
        }
        function hideClear() {
          if (!clear) return;
          const returnFocus = document.activeElement === clear;
          clear.hidden = true;
          pendingClearHide = false;
          if (returnFocus) save?.focus();
        }
        function rebuildSelect() {
          if (!select || disposed) return;
          select.replaceChildren();
          const items = instructionOptions.length ? instructionOptions : [{ value: "", text: "No saved instruction" }];
          if (!items.some((item) => item.value === selectedInstructionId)) selectedInstructionId = "";
          for (const item of items) {
            const option = document.createElement("option");
            option.value = item.value;
            option.textContent = item.text || "";
            select.appendChild(option);
          }
          select.value = selectedInstructionId;
          styledSelect?.refresh();
        }
        rebuildInstructionSelect = rebuildSelect;
        function applySavedSelection(profile) {
          selectedInstructionId = typeof profile?.systemInstructionId === "string" ? profile.systemInstructionId : "";
          rebuildSelect();
        }
        function reloadSavedSelection() {
          const revision = ++selectionRevision;
          readStorage([STORAGE_KEY]).then((data) => {
            if (!disposed && selectionRevision === revision) applySavedSelection(data[STORAGE_KEY]);
          }).catch((error) => {
            if (!handleError(error)) report("Could not read the default profile. " + error.message);
          });
        }
        function updateStatsDisplay() {
          const revision = ++statsRevision;
          readStorage([STORAGE_KEY, LIBRARY_KEY, INSTALLED_KEY]).then((data) => {
            if (disposed || statsRevision !== revision) return;
            const stats = $("#sl-current-profile-stats", modalEl);
            const profile = data[STORAGE_KEY];
            if (!stats) return;
            if (clear) {
              if (profile) {
                clear.hidden = false;
                pendingClearHide = false;
              } else if (busy && document.activeElement === clear) pendingClearHide = true;
              else hideClear();
            }
            if (!profile?.model) {
              stats.textContent = "No default profile saved.";
              return;
            }
            let instruction = "No saved instruction";
            if (profile.systemInstructionId) {
              const options = [
                ...Array.isArray(data[LIBRARY_KEY]) ? data[LIBRARY_KEY] : [],
                ...readInstalledPrompts(data[INSTALLED_KEY])
              ];
              const found = options.find((item) => item.id === profile.systemInstructionId);
              if (found) instruction = found.text;
              else if (profile.systemInstructions) instruction = "Saved instruction";
            } else if (profile.systemInstructions) {
              instruction = "Saved instruction";
            }
            const tools = (profile.tools || []).filter((tool) => tool.checked).length;
            stats.textContent = profile.model + " \xB7 " + instruction + (tools ? " \xB7 " + tools + " enabled tools" : "");
          }).catch((error) => {
            if (!handleError(error)) report("Could not read the default profile. " + error.message);
          });
        }
        async function run(action, pending, invoker) {
          if (busy || disposed) return;
          setBusy(true, invoker);
          report(pending);
          try {
            report(await action());
            if (!disposed) updateStatsDisplay();
          } catch (error) {
            if (!handleError(error)) report("The profile action could not finish. " + (error.message || "Try again."));
          } finally {
            if (!disposed) {
              setBusy(false);
              if (pendingClearHide) hideClear();
            }
          }
        }
        listen(select, "change", () => {
          selectedInstructionId = select.value;
          selectionRevision++;
        });
        listen(save, "click", () => {
          void run(saveCurrentAsDefault, "Reading current settings\u2026", save);
        });
        listen(clear, "click", () => {
          void run(clearDefaultProfile, "Removing default profile\u2026", clear);
        });
        listen(syncButton, "click", () => {
          void run(syncLibrary, "Syncing saved instructions\u2026", syncButton);
        });
        listen(window, "__sl_profile_updated", () => {
          updateStatsDisplay();
          reloadSavedSelection();
        });
        let storageChanges;
        try {
          if (isActive()) storageChanges = chrome.storage.onChanged;
        } catch (error) {
          if (!handleError(error)) throw error;
        }
        if (storageChanges?.addListener) {
          const changed = (changes, area) => {
            if (disposed || area !== "local") return;
            if (changes[INSTALLED_KEY]) installedInstructions = readInstalledPrompts(changes[INSTALLED_KEY].newValue);
            if (changes[LIBRARY_KEY] || changes[INSTALLED_KEY]) {
              libraryRevision++;
              renderLibraryOptions(changes[LIBRARY_KEY] ? changes[LIBRARY_KEY].newValue : nativeInstructions);
            }
            if (changes[STORAGE_KEY]) {
              selectionRevision++;
              applySavedSelection(changes[STORAGE_KEY].newValue);
              updateStatsDisplay();
            }
          };
          try {
            storageChanges.addListener(changed);
            bindScope.add(() => {
              try {
                storageChanges.removeListener(changed);
              } catch (error) {
                if (!handleError(error)) throw error;
              }
            });
          } catch (error) {
            if (!handleError(error)) throw error;
          }
        }
        updateStatsDisplay();
        const initialSelectionRevision = selectionRevision;
        const initialLibraryRevision = libraryRevision;
        readStorage([STORAGE_KEY, LIBRARY_KEY, INSTALLED_KEY]).then((data) => {
          if (disposed) return;
          if (libraryRevision === initialLibraryRevision) {
            installedInstructions = readInstalledPrompts(data[INSTALLED_KEY]);
            renderLibraryOptions(data[LIBRARY_KEY] || []);
          }
          if (selectionRevision === initialSelectionRevision) applySavedSelection(data[STORAGE_KEY]);
        }).catch((error) => {
          if (!handleError(error)) report("Could not read saved instructions. " + error.message);
        });
        return disposeBinding;
      }
    });
  }
  initDefaultProfile();
})();
