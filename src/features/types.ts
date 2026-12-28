export interface CoreScope {
  readonly disposed: boolean;
  add(cleanup: () => void): () => void;
  on(target: EventTarget | null | undefined, type: string, handler: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): () => void;
  listen(target: EventTarget | null | undefined, type: string, handler: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): () => void;
  timeout(fn: () => void, ms: number): () => void;
  every(ms: number, fn: () => void): () => void;
  frame(fn: FrameRequestCallback): () => void;
  observe(observer: MutationObserver, target: Node, options: MutationObserverInit): () => void;
  dispose(): void;
}

export interface CoreStore {
  get(keys?: string | string[] | Record<string, unknown> | null, fallback?: unknown): Promise<unknown>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  onChange(listener: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void): () => void;
}

export interface CoreApi {
  $<T extends Element = Element>(selector: string, root?: ParentNode): T | null;
  $$<T extends Element = Element>(selector: string, root?: ParentNode): T[];
  el<T extends HTMLElement = HTMLElement>(html: string, doc?: Document): T;
  escapeHtml(value: unknown): string;
  downloadBlob(content: BlobPart | Blob, filename: string, mimeType?: string): void;
  downloadJson(data: unknown, filename: string, trailingNewline?: boolean): void;
  rafBatch(fn: () => void): (() => void) & { cancel: () => void };
  waitFor<T>(predicate: () => T | null | undefined | false, options?: { timeout?: number; interval?: number; signal?: AbortSignal }): Promise<T | null>;
  observe(target: Node | null | undefined, options: MutationObserverInit, callback: MutationCallback): () => void;
  onAdded(root: Node | null | undefined, selector: string, callback: (node: Element) => void): () => void;
  scope(): CoreScope;
  store: CoreStore;
}

export interface ModuleContext {
  state: Record<string, unknown>;
  currentUrl?: string;
  announceSettings?: (message: string, isError?: boolean) => void;
  setState?: (patch: Record<string, unknown>) => void;
  previewControls?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface StudioLabModule {
  id: string;
  group?: string;
  order?: number;
  title?: string;
  subtitle?: string;
  icon?: string;
  stateKey?: string;
  alwaysSelected?: boolean;
  defaults?: Record<string, unknown>;
  details?: Array<{ icon: string; text: string }>;
  init?: (ctx: ModuleContext) => void;
  onStateChange?: (ctx: ModuleContext, prev?: Record<string, unknown>) => void;
  onRouteChange?: (ctx: ModuleContext) => void;
  dispose?: () => void;
  renderControls?: (ctx?: ModuleContext) => string;
  bindControls?: (modalEl: Element, ctx?: ModuleContext) => (() => void) | void;
  [key: string]: unknown;
}

export interface StudioLabNamespace {
  registerModule(module: StudioLabModule): void;
  getModules(): StudioLabModule[];
  createScope(): CoreScope;
  isExtensionActive(): boolean;
  handleExtensionError(error: unknown): boolean;
  onExtensionInvalidated(listener: () => void): () => void;
  SELECTORS: Record<string, string | string[]>;
  log(message: string, type?: 'info' | 'success' | 'warn' | 'error'): void;
  i18n?: {
    LANGUAGES: ReadonlyArray<{ code: string; nativeName: string; englishName: string; badge: string }>;
    getLang(): string;
    getLanguage(): string;
    t(key: string, fallback?: string): string;
    extendTranslations(dictionaries: Record<string, Record<string, string>>): void;
    applyLanguage(): string;
    setLanguage(): string;
  };
  NativeSettings?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface SelectInstance {
  button: HTMLButtonElement;
  popup: HTMLDivElement;
  refresh(): void;
  dispose(): void;
}

export interface SelectSettings {
  label?: string;
  getViewport?: () => { top: number; height: number } | null | undefined;
}

export interface StudioLabWindow extends Window {
  StudioLab?: StudioLabNamespace;
  StudioLabCore?: CoreApi;
  StudioLabSelect?: Readonly<{ enhance(select: HTMLSelectElement | null, settings?: SelectSettings): SelectInstance | null }>;
  StudioLabCatalogSchema?: {
    validateAsset(item: unknown): { id: string; kind: string; title: string; payload: { text: string; [key: string]: unknown } };
    [key: string]: unknown;
  };
  StudioLabAnswers?: {
    LIMITS: { source: number };
    validateDocument(value: unknown): { ok: boolean; document?: unknown };
    renderDocument(doc: unknown, options?: { state?: unknown; onChange?: () => void }): {
      element: HTMLElement;
      getState(): unknown;
      dispose(): void;
    };
  };
}

export const slWindow = window as unknown as StudioLabWindow;
