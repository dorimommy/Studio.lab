import { parseGaisRoute } from '../shared/gais-route.ts';

export interface MainScope {
  add(cleanup: () => void): () => void;
  on(target: EventTarget | null | undefined, type: string, handler: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): () => void;
  dispose(): void;
}

export interface MainCoreApi {
  $<T extends Element = Element>(selector: string, root?: ParentNode): T | null;
  observe(target: Node, options: MutationObserverInit, callback: MutationCallback): () => void;
  scope(): MainScope;
}

export const INITIAL_RENDER_PREFERENCE_KEY = 'sl_initialChatRenderEnabled';

export function isSavedChatRoute(pathname?: string): boolean {
  const loc = window.location;
  if (pathname === undefined) {
    if (loc?.origin !== 'https://aistudio.google.com') return false;
    return parseGaisRoute(loc.pathname).isSavedChat;
  }
  return parseGaisRoute(pathname).isSavedChat;
}
