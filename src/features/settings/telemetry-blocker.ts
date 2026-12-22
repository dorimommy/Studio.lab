// declarativeNetRequest in manifest.json handles network blocking; this module provides controls and logs.
import { slWindow, type CoreScope, type ModuleContext } from '../types.ts';

function initTelemetryBlocker(): void {
  if (!slWindow.StudioLab || typeof slWindow.StudioLab.registerModule !== 'function') return;

  let ctxRef: ModuleContext | null = null;
  let hasLoggedWarning = false;
  let lifetime: CoreScope | null = null;

  function handleNetworkEvent(event: Event): void {
    const enabled = !!(ctxRef && ctxRef.state.telemetryBlockerEnabled);
    if (!enabled) return;
    const detail = ((event as CustomEvent)?.detail || {}) as { url?: string; method?: string; isTelemetry?: boolean };
    if (detail.url && detail.isTelemetry) {
      console.log('%c[Studio.lab] Telemetry request detected: ' + (detail.method || '') + ' ' + detail.url, 'color:#ef5350');
    }
  }

  slWindow.StudioLab.registerModule({
    id: 'telemetry-blocker',
    group: 'modules',
    order: 35,
    title: 'Telemetry Blocker',
    subtitle: 'privacy-shield',
    icon: 'visibility_off',
    stateKey: 'telemetryBlockerEnabled',
    defaults: { telemetryBlockerEnabled: true },
    details: [
      { icon: 'visibility_off', text: 'Blocks Google Analytics, Play logging, CSP reports, and tracking pixels from AI Studio.' },
      { icon: 'check_circle', text: 'Telemetry is dynamically blocked by Manifest V3 network rules.' }
    ],
    init(ctx) {
      ctxRef = ctx;
      lifetime?.dispose();
      lifetime = slWindow.StudioLabCore!.scope();
      lifetime.on(window, '__sl_networkRequest', handleNetworkEvent);
    },
    onStateChange(ctx) {
      if (ctx.state.telemetryBlockerEnabled && !hasLoggedWarning) {
        hasLoggedWarning = true;
        console.log(
          '%c[Studio.lab] Telemetry Blocker is enabled (declarativeNetRequest rules active)',
          'color:#66bb6a;font-weight:bold'
        );
      }
    },
    dispose() {
      lifetime?.dispose();
      lifetime = null;
      ctxRef = null;
    }
  });
}

initTelemetryBlocker();
