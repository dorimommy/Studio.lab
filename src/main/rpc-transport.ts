// MAIN-world transport: MakerSuite RPC rejects isolated-world CORS origins and
// requires page cookies (SAPISID). Read-only methods live in ALLOWED_METHODS;
// destructive/write methods live in MUTATING_ALLOWED_METHODS and require
// confirmedByUser: true plus strict schema validation.
import type { MainCoreApi, MainScope } from './shared.ts';
import { parseGaisRoute } from '../shared/gais-route.ts';

interface ExportSpec {
  mimeType: string;
  extension: string;
}

interface DriveMeta {
  id: string;
  name: string | null;
  mimeType: string | null;
  size: number | null;
}

interface DriveDownloadResult {
  meta: DriveMeta;
  base64: string;
  effectiveMimeType: string;
  exportedExtension: string | null;
}

interface TokenCache {
  token: string;
  expiresAt: number;
}

interface MutatingRpcAuth {
  confirmedByUser: boolean;
  eventId: string;
}

interface RpcHttpError extends Error {
  status?: number;
}

type RpcDetail = Record<string, unknown>;

const core = (window as unknown as { StudioLabCore: MainCoreApi }).StudioLabCore;
const bridgeScope = core.scope();
const pendingRequests = new Map<string, MainScope>();

function validEventId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const error = new Error('Request cancelled');
  error.name = 'AbortError';
  throw error;
}

function answer(eventId: string, detail: RpcDetail): void {
  window.dispatchEvent(new CustomEvent('__sl_result_' + eventId, { detail }));
}

function runRequest(eventId: string, work: (signal: AbortSignal) => Promise<RpcDetail>): void {
  if (!validEventId(eventId) || pendingRequests.has(eventId)) return;
  const owner = core.scope();
  const controller = new AbortController();
  owner.add(() => { controller.abort(); });
  pendingRequests.set(eventId, owner);
  Promise.resolve()
    .then(() => {
      throwIfAborted(controller.signal);
      return work(controller.signal);
    })
    .then(result => {
      if (!controller.signal.aborted) answer(eventId, result);
    })
    .catch((err: unknown) => {
      if (!controller.signal.aborted) {
        const msg = err && typeof err === 'object' && 'message' in err && typeof (err as Error).message === 'string'
          ? (err as Error).message
          : String(err);
        const status = err && typeof err === 'object' && 'status' in err && typeof (err as RpcHttpError).status === 'number'
          ? (err as RpcHttpError).status
          : undefined;
        answer(eventId, status !== undefined ? { ok: false, error: msg, status } : { ok: false, error: msg });
      }
    })
    .finally(() => {
      if (pendingRequests.get(eventId) === owner) pendingRequests.delete(eventId);
      owner.dispose();
    });
}

bridgeScope.on(window, '__sl_cancelRpc', (event: Event) => {
  const detail = (event as CustomEvent)?.detail as RpcDetail | undefined;
  const eventId = detail?.eventId;
  if (!validEventId(eventId)) return;
  const owner = pendingRequests.get(eventId);
  if (!owner) return;
  pendingRequests.delete(eventId);
  owner.dispose();
});

const ORIGIN = 'https://aistudio.google.com';
const RPC_BASE = 'https://alkalimakersuite-pa.clients6.google.com/$rpc/' +
  'google.internal.alkali.applications.makersuite.v1.MakerSuiteService/';

const ALLOWED_METHODS: Record<string, true> = {
  ResolveDriveResource: true,
  ListPrompts: true,
  GenerateAccessToken: true,
  GetModelQuota: true,
  CountTokens: true
};

const MUTATING_ALLOWED_METHODS: Record<string, true> = {
  DeletePrompt: true,
  CreatePrompt: true
};

const MODEL_NAME_RE = /^models\/[A-Za-z0-9._-]{1,120}$/;
const PROMPT_NAME_RE = /^prompts\/[A-Za-z0-9_-]{8,128}$/;
const MAX_COUNT_TOKENS_BYTES = 2 * 1024 * 1024;
const MAX_CREATE_PROMPT_BYTES = 16 * 1024 * 1024;
const MAX_DELETE_PROMPT_BYTES = 256 * 1024;

const mutatingAuditCounts: Record<string, number> = {
  DeletePrompt: 0,
  CreatePrompt: 0
};

const DRIVE_BASE = 'https://content.googleapis.com/drive/v3/files/';
const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

// Google-native documents have no raw byte stream and require Drive export conversion.
const NATIVE_EXPORT_TYPES: Record<string, ExportSpec> = {
  'application/vnd.google-apps.document': { mimeType: 'text/markdown', extension: 'md' },
  'application/vnd.google-apps.spreadsheet': { mimeType: 'text/csv', extension: 'csv' },
  'application/vnd.google-apps.presentation': { mimeType: 'application/pdf', extension: 'pdf' },
  'application/vnd.google-apps.drawing': { mimeType: 'image/png', extension: 'png' },
  'application/vnd.google-apps.script': { mimeType: 'application/vnd.google-apps.script+json', extension: 'json' }
};
const NATIVE_FALLBACK: ExportSpec = { mimeType: 'application/pdf', extension: 'pdf' };

// Discover AI Studio's public API key from inline bootstrap scripts at runtime instead of hardcoding it.
const API_KEY_PATTERN = /["'](AIza[\w-]{35})["']/g;

let keyCandidates: string[] | null = null;
let activeKeyIndex = 0;
let verifiedKeyIndex = -1;

function collectApiKeys(): string[] {
  if (keyCandidates && keyCandidates.length) return keyCandidates;
  const discovered: string[] = [];
  try {
    const scripts = document.querySelectorAll('script:not([src])');
    for (let i = 0; i < scripts.length; i++) {
      const text = scripts[i].textContent || '';
      API_KEY_PATTERN.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = API_KEY_PATTERN.exec(text)) !== null) {
        if (discovered.indexOf(match[1]) === -1) discovered.push(match[1]);
      }
    }
  } catch (_) {}
  keyCandidates = discovered;
  activeKeyIndex = 0;
  return keyCandidates;
}

function currentApiKey(): string {
  const keys = collectApiKeys();
  return keys[activeKeyIndex] || '';
}

function advanceApiKey(): boolean {
  const keys = collectApiKeys();
  if (activeKeyIndex + 1 >= keys.length) return false;
  activeKeyIndex++;
  return true;
}

function findAuthUser(): string {
  return parseGaisRoute(location.pathname).accountIndex ?? '0';
}

function readCookie(name: string): string | null {
  const prefix = name + '=';
  const parts = document.cookie.split(';');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].trim();
    if (part.indexOf(prefix) === 0) {
      const value = part.slice(prefix.length);
      return value || null;
    }
  }
  return null;
}

function sha1Hex(input: string): Promise<string> {
  return crypto.subtle.digest('SHA-1', new TextEncoder().encode(input)).then(digest =>
    Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('')
  );
}

// Re-derives Google's SAPISIDHASH / SAPISID1PHASH / SAPISID3PHASH authorization header
// from page session cookies, preserving single-cookie fallback when only one cookie exists.
function buildAuthHeader(): Promise<string> {
  const sapisid = readCookie('SAPISID');
  const sapisid1p = readCookie('__Secure-1PAPISID');
  const sapisid3p = readCookie('__Secure-3PAPISID');
  const primary = sapisid || sapisid3p || sapisid1p;
  if (!primary) return Promise.reject(new Error('Not signed in to Google (no SAPISID cookie)'));
  const seconds = Math.floor(Date.now() / 1000);
  const schemes: Array<{ scheme: string; cookie: string }> = [
    { scheme: 'SAPISIDHASH', cookie: primary }
  ];
  if (sapisid1p) {
    schemes.push({ scheme: 'SAPISID1PHASH', cookie: sapisid1p });
  }
  if (sapisid3p && (sapisid || sapisid1p)) {
    schemes.push({ scheme: 'SAPISID3PHASH', cookie: sapisid3p });
  }
  return Promise.all(
    schemes.map(entry =>
      sha1Hex(`${seconds} ${entry.cookie} ${ORIGIN}`).then(hash => `${entry.scheme} ${seconds}_${hash}`)
    )
  ).then(parts => parts.join(' '));
}

function describeRpcError(status: number, text: string, method: string): RpcHttpError {
  let detail = String(text).slice(0, 200);
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed) && typeof parsed[1] === 'string') detail = parsed[1];
  } catch (_) {}
  const error: RpcHttpError = new Error(`${method} failed (${status}): ${detail}`);
  error.status = status;
  return error;
}

function serializeBoundedJson(body: unknown, maxBytes: number, method: string): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(body);
  } catch (_) {
    throw new Error(`Invalid ${method} body: JSON serialization failed`);
  }
  if (typeof serialized !== 'string') {
    throw new Error(`Invalid ${method} body: expected JSON-serializable array`);
  }
  const byteLength = new TextEncoder().encode(serialized).byteLength;
  if (byteLength > maxBytes) {
    throw new Error(`${method} body exceeds ${Math.round(maxBytes / 1024 / 1024)}MiB limit`);
  }
  return serialized;
}

function validateReadOnlyBody(method: string, body: unknown): string {
  if (!Array.isArray(body)) {
    throw new Error(`Invalid ${method} body: expected array`);
  }
  if (method === 'GetModelQuota') {
    if (body.length !== 1 || typeof body[0] !== 'string' || !MODEL_NAME_RE.test(body[0])) {
      throw new Error('Invalid GetModelQuota body: expected ["models/<slug>"]');
    }
    return JSON.stringify(body);
  }
  if (method === 'CountTokens') {
    if (body.length < 1 || body.length > 4 || typeof body[0] !== 'string' || !MODEL_NAME_RE.test(body[0])) {
      throw new Error('Invalid CountTokens body: expected ["models/<slug>", ...]');
    }
    return serializeBoundedJson(body, MAX_COUNT_TOKENS_BYTES, 'CountTokens');
  }
  return JSON.stringify(body);
}

function validateMutatingBody(method: string, body: unknown): string {
  if (!Array.isArray(body) || body.length < 1 || body.length > 3) {
    throw new Error(`Invalid ${method} body: expected array of length 1..3`);
  }
  if (method === 'DeletePrompt') {
    if (typeof body[0] !== 'string' || !PROMPT_NAME_RE.test(body[0])) {
      throw new Error('Invalid DeletePrompt body: body[0] must match prompts/<id>');
    }
    if (body.length >= 3 && body[2] !== null && body[2] !== undefined) {
      if (!Array.isArray(body[2]) || !body[2].every(item => typeof item === 'string')) {
        throw new Error('Invalid DeletePrompt body: fileIds must be an array of strings');
      }
    }
    return serializeBoundedJson(body, MAX_DELETE_PROMPT_BYTES, 'DeletePrompt');
  }
  if (method === 'CreatePrompt') {
    if (!Array.isArray(body[0])) {
      throw new Error('Invalid CreatePrompt body: body[0] must be a PromptProto array');
    }
    return serializeBoundedJson(body, MAX_CREATE_PROMPT_BYTES, 'CreatePrompt');
  }
  throw new Error('Refusing non-allowlisted mutating RPC method: ' + method);
}

function executeRpc(method: string, serializedBody: string, signal: AbortSignal): Promise<unknown> {
  const keys = collectApiKeys();
  const startIndex = activeKeyIndex;
  let attempt = 0;
  let lastError: Error | null = null;

  function tryOnce(): Promise<unknown> {
    return buildAuthHeader()
      .then(authHeader => {
        throwIfAborted(signal);
        return fetch(RPC_BASE + method, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/json+protobuf',
            'x-goog-api-key': currentApiKey(),
            'x-goog-authuser': findAuthUser(),
            'x-user-agent': 'grpc-web-javascript/0.1',
            authorization: authHeader
          },
          body: serializedBody,
          signal
        });
      })
      .then(response =>
        response.text().then(text => {
          throwIfAborted(signal);
          if (response.ok) {
            verifiedKeyIndex = activeKeyIndex;
            return JSON.parse(text) as unknown;
          }
          lastError = describeRpcError(response.status, text, method);
          // Only probe alternate keys before a working key is verified so a 403 on one prompt cannot poison it.
          if ((response.status === 401 || response.status === 403) && verifiedKeyIndex < 0 && advanceApiKey()) {
            attempt++;
            if (attempt < keys.length) return tryOnce();
          }
          activeKeyIndex = verifiedKeyIndex >= 0 ? verifiedKeyIndex : startIndex;
          throw lastError;
        })
      );
  }

  return tryOnce().catch((err: unknown) => {
    if (err && typeof err === 'object' && (err as Error).name === 'AbortError') throw err;
    throw err || lastError;
  });
}

function callRpc(method: string, body: unknown[], signal: AbortSignal): Promise<unknown> {
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_METHODS, method)) {
    return Promise.reject(new Error('Refusing non-allowlisted RPC method: ' + method));
  }
  let serializedBody: string;
  try {
    serializedBody = validateReadOnlyBody(method, body);
  } catch (err) {
    return Promise.reject(err);
  }
  return executeRpc(method, serializedBody, signal);
}

function callMutatingRpc(
  method: string,
  body: unknown,
  auth: MutatingRpcAuth,
  signal: AbortSignal
): Promise<unknown> {
  if (!Object.prototype.hasOwnProperty.call(MUTATING_ALLOWED_METHODS, method)) {
    return Promise.reject(new Error('Refusing non-allowlisted mutating RPC method: ' + method));
  }
  if (auth.confirmedByUser !== true) {
    return Promise.reject(new Error(`${method} requires confirmedByUser: true`));
  }
  if (!validEventId(auth.eventId)) {
    return Promise.reject(new Error(`${method} requires a valid eventId`));
  }
  let serializedBody: string;
  try {
    serializedBody = validateMutatingBody(method, body);
  } catch (err) {
    return Promise.reject(err);
  }
  mutatingAuditCounts[method] = (mutatingAuditCounts[method] || 0) + 1;
  return executeRpc(method, serializedBody, signal);
}

bridgeScope.on(window, '__sl_fetchPrompt', (event: Event) => {
  const detail = ((event as CustomEvent)?.detail || {}) as RpcDetail;
  const eventId = detail.eventId;
  const driveId = detail.driveId;
  if (!validEventId(eventId) || typeof driveId !== 'string' || !driveId) {
    if (validEventId(eventId)) answer(eventId, { ok: false, error: 'Missing driveId' });
    return;
  }
  runRequest(eventId, signal =>
    callRpc('ResolveDriveResource', [driveId], signal).then(data => ({ ok: true, data }))
  );
});

bridgeScope.on(window, '__sl_listPrompts', (event: Event) => {
  const detail = ((event as CustomEvent)?.detail || {}) as RpcDetail;
  const eventId = detail.eventId;
  if (!validEventId(eventId)) return;
  const pageSize = detail.pageSize || 100;
  const body = detail.pageToken ? [pageSize, detail.pageToken] : [pageSize];
  runRequest(eventId, signal =>
    callRpc('ListPrompts', body, signal).then(data => ({ ok: true, data }))
  );
});

bridgeScope.on(window, '__sl_getModelQuota', (event: Event) => {
  const detail = ((event as CustomEvent)?.detail || {}) as RpcDetail;
  const eventId = detail.eventId;
  if (!validEventId(eventId)) return;
  const body = detail.body !== undefined
    ? detail.body
    : (typeof detail.model === 'string' ? [detail.model] : null);
  try {
    validateReadOnlyBody('GetModelQuota', body);
  } catch (err) {
    answer(eventId, { ok: false, error: err instanceof Error ? err.message : String(err) });
    return;
  }
  runRequest(eventId, signal =>
    callRpc('GetModelQuota', body as unknown[], signal).then(data => ({ ok: true, data }))
  );
});

bridgeScope.on(window, '__sl_countTokens', (event: Event) => {
  const detail = ((event as CustomEvent)?.detail || {}) as RpcDetail;
  const eventId = detail.eventId;
  if (!validEventId(eventId)) return;
  let body: unknown = detail.body;
  if (body === undefined && typeof detail.model === 'string') {
    if (detail.generateContentRequest !== undefined) {
      body = [detail.model, detail.contents ?? null, detail.generateContentRequest];
    } else if (detail.contents !== undefined) {
      body = [detail.model, detail.contents];
    } else {
      body = [detail.model];
    }
  }
  try {
    validateReadOnlyBody('CountTokens', body);
  } catch (err) {
    answer(eventId, { ok: false, error: err instanceof Error ? err.message : String(err) });
    return;
  }
  runRequest(eventId, signal =>
    callRpc('CountTokens', body as unknown[], signal).then(data => ({ ok: true, data }))
  );
});

bridgeScope.on(window, '__sl_deletePrompt', (event: Event) => {
  const detail = ((event as CustomEvent)?.detail || {}) as RpcDetail;
  const eventId = detail.eventId;
  if (!validEventId(eventId)) return;
  if (detail.confirmedByUser !== true) {
    answer(eventId, { ok: false, error: 'DeletePrompt requires confirmedByUser: true' });
    return;
  }
  let body: unknown = detail.body;
  if (body === undefined) {
    const promptName = typeof detail.promptName === 'string'
      ? detail.promptName
      : (typeof detail.promptId === 'string' ? detail.promptId : null);
    if (promptName !== null) {
      body = [
        promptName,
        detail.driveVersionInfo ?? null,
        detail.fileIds !== undefined ? detail.fileIds : []
      ];
    }
  }
  try {
    validateMutatingBody('DeletePrompt', body);
  } catch (err) {
    answer(eventId, { ok: false, error: err instanceof Error ? err.message : String(err) });
    return;
  }
  runRequest(eventId, signal =>
    callMutatingRpc('DeletePrompt', body, { confirmedByUser: true, eventId }, signal)
      .then(data => ({ ok: true, data }))
  );
});

bridgeScope.on(window, '__sl_createPrompt', (event: Event) => {
  const detail = ((event as CustomEvent)?.detail || {}) as RpcDetail;
  const eventId = detail.eventId;
  if (!validEventId(eventId)) return;
  if (detail.confirmedByUser !== true) {
    answer(eventId, { ok: false, error: 'CreatePrompt requires confirmedByUser: true' });
    return;
  }
  let body: unknown = detail.body;
  if (body === undefined && detail.promptProto !== undefined) {
    body = [detail.promptProto, detail.driveVersionInfo ?? null];
  }
  try {
    validateMutatingBody('CreatePrompt', body);
  } catch (err) {
    answer(eventId, { ok: false, error: err instanceof Error ? err.message : String(err) });
    return;
  }
  runRequest(eventId, signal =>
    callMutatingRpc('CreatePrompt', body, { confirmedByUser: true, eventId }, signal)
      .then(data => ({ ok: true, data }))
  );
});

// Drive rejects SAPISIDHASH and requires a short-lived OAuth bearer token (~1h; re-mint at 45m).
// Keyed by account slot so multi-account switches (/u/0 <-> /u/2) never reuse another account's token.
const tokenCache = new Map<string, TokenCache>();

function getAccessToken(signal: AbortSignal, authUser = findAuthUser()): Promise<string> {
  throwIfAborted(signal);
  const cached = tokenCache.get(authUser);
  if (cached && Date.now() < cached.expiresAt) {
    return Promise.resolve(cached.token);
  }
  return callRpc('GenerateAccessToken', ['users/me'], signal).then(result => {
    const token = Array.isArray(result) ? result[0] : null;
    if (typeof token !== 'string' || !token) {
      throw new Error('GenerateAccessToken returned no token');
    }
    tokenCache.set(authUser, { token, expiresAt: Date.now() + 45 * 60 * 1000 });
    return token;
  });
}

function driveFetch(url: string, signal: AbortSignal): Promise<Response> {
  const authUser = findAuthUser();
  return getAccessToken(signal, authUser)
    .then(token => {
      throwIfAborted(signal);
      return fetch(url, { headers: { authorization: 'Bearer ' + token }, signal });
    })
    .then(response => {
      if (response.status !== 401) return response;
      tokenCache.delete(authUser);
      return getAccessToken(signal, authUser).then(token => {
        throwIfAborted(signal);
        return fetch(url, { headers: { authorization: 'Bearer ' + token }, signal });
      });
    });
}

function driveUrl(id: string, query: string): string {
  return DRIVE_BASE + encodeURIComponent(id) + query + '&key=' + currentApiKey();
}

function driveMetadata(fileId: string, signal: AbortSignal): Promise<DriveMeta> {
  return driveFetch(driveUrl(fileId, '?supportsAllDrives=true&fields=id,name,mimeType,size'), signal)
    .then(response => {
      if (!response.ok) throw new Error(`Drive metadata failed (${response.status}) for ${fileId}`);
      return response.json() as Promise<Record<string, unknown>>;
    })
    .then(meta => ({
      id: String(meta.id || ''),
      name: typeof meta.name === 'string' ? meta.name : null,
      mimeType: typeof meta.mimeType === 'string' ? meta.mimeType : null,
      size: meta.size ? Number(meta.size) : null
    }));
}

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return btoa(binary);
}

function driveDownload(fileId: string, signal: AbortSignal): Promise<DriveDownloadResult> {
  return driveMetadata(fileId, signal).then(meta => {
    throwIfAborted(signal);
    const mimeType = meta.mimeType || '';
    const isNative = mimeType.indexOf('application/vnd.google-apps') === 0;
    if (meta.size && meta.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment exceeds ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB limit`);
    }
    const exportAs = isNative ? (NATIVE_EXPORT_TYPES[mimeType] || NATIVE_FALLBACK) : null;
    const url = exportAs
      ? driveUrl(fileId, '/export?mimeType=' + encodeURIComponent(exportAs.mimeType))
      : driveUrl(fileId, '?alt=media&supportsAllDrives=true');
    return driveFetch(url, signal)
      .then(response => {
        if (!response.ok) throw new Error(`Drive download failed (${response.status}) for ${fileId}`);
        const contentLength = response.headers && typeof response.headers.get === 'function'
          ? Number(response.headers.get('content-length'))
          : 0;
        if (Number.isFinite(contentLength) && contentLength > MAX_ATTACHMENT_BYTES) {
          throw new Error('Attachment exceeded size limit while downloading');
        }
        if (response.body && typeof response.body.getReader === 'function') {
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let total = 0;
          const pump = (): Promise<ArrayBuffer> =>
            reader.read().then(part => {
              throwIfAborted(signal);
              if (part.done) {
                const merged = new Uint8Array(total);
                let offset = 0;
                for (let i = 0; i < chunks.length; i++) {
                  merged.set(chunks[i], offset);
                  offset += chunks[i].byteLength;
                }
                return merged.buffer;
              }
              total += part.value.byteLength;
              if (total > MAX_ATTACHMENT_BYTES) {
                try { reader.cancel().catch(() => {}); } catch (_) {}
                throw new Error('Attachment exceeded size limit while downloading');
              }
              chunks.push(part.value);
              return pump();
            });
          return pump();
        }
        return response.arrayBuffer();
      })
      .then(buffer => {
        throwIfAborted(signal);
        if (buffer.byteLength > MAX_ATTACHMENT_BYTES) {
          throw new Error('Attachment exceeded size limit while downloading');
        }
        return {
          meta,
          base64: bufferToBase64(buffer),
          effectiveMimeType: exportAs ? exportAs.mimeType : (mimeType || 'application/octet-stream'),
          exportedExtension: exportAs ? exportAs.extension : null
        };
      });
  });
}

bridgeScope.on(window, '__sl_driveMeta', (event: Event) => {
  const detail = ((event as CustomEvent)?.detail || {}) as RpcDetail;
  const eventId = detail.eventId;
  if (!validEventId(eventId)) return;
  if (typeof detail.fileId !== 'string' || !detail.fileId) {
    answer(eventId, { ok: false, error: 'Missing fileId' });
    return;
  }
  const fileId = detail.fileId;
  runRequest(eventId, signal =>
    driveMetadata(fileId, signal).then(meta => ({ ok: true, meta }))
  );
});

bridgeScope.on(window, '__sl_driveDownload', (event: Event) => {
  const detail = ((event as CustomEvent)?.detail || {}) as RpcDetail;
  const eventId = detail.eventId;
  if (!validEventId(eventId)) return;
  if (typeof detail.fileId !== 'string' || !detail.fileId) {
    answer(eventId, { ok: false, error: 'Missing fileId' });
    return;
  }
  const fileId = detail.fileId;
  runRequest(eventId, signal =>
    driveDownload(fileId, signal).then(result => ({
      ok: true,
      meta: result.meta,
      base64: result.base64,
      effectiveMimeType: result.effectiveMimeType,
      exportedExtension: result.exportedExtension
    }))
  );
});
