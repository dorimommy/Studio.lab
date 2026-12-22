// Shared UI helpers for extension-origin private pages (Account, Market, Preview).

declare const chrome: any;

export interface BadgeProfile {
  badges?: {
    verified?: boolean;
    staff?: boolean;
    moderator?: boolean;
  };
}

export interface RpcError extends Error {
  code?: string;
}

const BADGE_SPECS: ReadonlyArray<readonly ['verified' | 'staff' | 'moderator', string]> = [
  ['verified', 'Verified subscriber'],
  ['staff', 'Studio.lab team or affiliate'],
  ['moderator', 'Market moderator']
];

export function safeErrorMessage(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, 500);
  if (value && typeof (value as { message?: unknown }).message === 'string') {
    return ((value as { message: string }).message).slice(0, 500);
  }
  return '';
}

export function appendIdentityBadges(container: Element, profile: BadgeProfile | null | undefined): void {
  for (const [kind, label] of BADGE_SPECS) {
    if (profile?.badges?.[kind] !== true) continue;
    const mark = document.createElement('span');
    mark.className = 'identity-mark ' + kind;
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', label);
    mark.title = label;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const shape = document.createElementNS(svg.namespaceURI, 'path');
    shape.setAttribute('d', kind === 'moderator'
      ? 'M12 2 3.5 5.5V11c0 5.5 3.8 9.2 8.5 11 4.7-1.8 8.5-5.5 8.5-11V5.5Z'
      : 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z');
    const check = document.createElementNS(svg.namespaceURI, 'path');
    check.setAttribute('class', 'badge-check');
    check.setAttribute('d', 'm7 12 3 3 6-6');
    svg.append(shape, check);
    mark.append(svg);
    container.append(mark);
  }
}

export async function sendAccountCommand(
  command: string,
  payload: Record<string, unknown> = {},
  options: {
    fallbackError: string;
    onAccountChanged?: (status: any) => void;
    isStopped?: () => boolean;
  }
): Promise<any> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('Open this page from the installed Studio.lab extension.');
  }
  const response = await chrome.runtime.sendMessage({ action: 'slAccount', command, ...payload });
  if (!response || response.ok !== true) {
    if (response?.code === 'account_changed' && command !== 'status' && options.onAccountChanged) {
      try {
        const fresh = await chrome.runtime.sendMessage({ action: 'slAccount', command: 'status' });
        if (fresh?.ok === true && !options.isStopped?.()) options.onAccountChanged(fresh.status || null);
      } catch (_) {}
    }
    const error = new Error(safeErrorMessage(response?.error) || options.fallbackError) as RpcError;
    error.code = response?.code || 'unavailable';
    throw error;
  }
  return response;
}

export function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, limit = 500): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}
