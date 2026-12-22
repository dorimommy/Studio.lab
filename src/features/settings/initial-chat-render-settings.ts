import { slWindow, type ModuleContext } from '../types.ts';

function initInitialChatRenderSettings(): void {
  if (!slWindow.StudioLab || typeof slWindow.StudioLab.registerModule !== 'function') return;
  let ctxRef: ModuleContext | null = null;

  function publish(enabled: boolean, persist: boolean): void {
    window.dispatchEvent(new CustomEvent('__sl_initialChatRenderToggle', { detail: { enabled, persist } }));
  }

  function sync(): void {
    if (ctxRef) publish(ctxRef.state.initialChatRenderEnabled !== false, true);
  }

  slWindow.StudioLab.registerModule({
    id: 'initial-chat-render',
    group: 'chat-loading',
    order: 0,
    title: 'Fast chat opening',
    subtitle: 'Load long chats progressively',
    icon: 'speed',
    stateKey: 'initialChatRenderEnabled',
    defaults: { initialChatRenderEnabled: true },
    details: [
      { icon: 'speed', text: 'Shows the latest 20 messages first and loads earlier messages in batches as you scroll up or use history controls.' },
      { icon: 'edit', text: 'Keeps the complete conversation available for model context, editing, and saving.' }
    ],
    init(ctx) {
      ctxRef = ctx;
      sync();
    },
    onStateChange: sync,
    dispose() {
      ctxRef = null;
      publish(false, false);
    }
  });
}

initInitialChatRenderSettings();
