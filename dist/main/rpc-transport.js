"use strict";
(() => {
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

  // src/main/rpc-transport.ts
  var core = window.StudioLabCore;
  var bridgeScope = core.scope();
  var pendingRequests = /* @__PURE__ */ new Map();
  function validEventId(id) {
    return typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id);
  }
  function throwIfAborted(signal) {
    if (!signal.aborted) return;
    const error = new Error("Request cancelled");
    error.name = "AbortError";
    throw error;
  }
  function answer(eventId, detail) {
    window.dispatchEvent(new CustomEvent("__sl_result_" + eventId, { detail }));
  }
  function runRequest(eventId, work) {
    if (!validEventId(eventId) || pendingRequests.has(eventId)) return;
    const owner = core.scope();
    const controller = new AbortController();
    owner.add(() => {
      controller.abort();
    });
    pendingRequests.set(eventId, owner);
    Promise.resolve().then(() => {
      throwIfAborted(controller.signal);
      return work(controller.signal);
    }).then((result) => {
      if (!controller.signal.aborted) answer(eventId, result);
    }).catch((err) => {
      if (!controller.signal.aborted) {
        const msg = err && typeof err === "object" && "message" in err && typeof err.message === "string" ? err.message : String(err);
        const status = err && typeof err === "object" && "status" in err && typeof err.status === "number" ? err.status : void 0;
        answer(eventId, status !== void 0 ? { ok: false, error: msg, status } : { ok: false, error: msg });
      }
    }).finally(() => {
      if (pendingRequests.get(eventId) === owner) pendingRequests.delete(eventId);
      owner.dispose();
    });
  }
  bridgeScope.on(window, "__sl_cancelRpc", (event) => {
    const detail = event?.detail;
    const eventId = detail?.eventId;
    if (!validEventId(eventId)) return;
    const owner = pendingRequests.get(eventId);
    if (!owner) return;
    pendingRequests.delete(eventId);
    owner.dispose();
  });
  var ORIGIN = "https://aistudio.google.com";
  var RPC_BASE = "https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/";
  var ALLOWED_METHODS = {
    ResolveDriveResource: true,
    ListPrompts: true,
    GenerateAccessToken: true,
    GetModelQuota: true,
    CountTokens: true
  };
  var MUTATING_ALLOWED_METHODS = {
    DeletePrompt: true,
    CreatePrompt: true
  };
  var MODEL_NAME_RE = /^models\/[A-Za-z0-9._-]{1,120}$/;
  var PROMPT_NAME_RE = /^prompts\/[A-Za-z0-9_-]{8,128}$/;
  var MAX_COUNT_TOKENS_BYTES = 2 * 1024 * 1024;
  var MAX_CREATE_PROMPT_BYTES = 16 * 1024 * 1024;
  var MAX_DELETE_PROMPT_BYTES = 256 * 1024;
  var mutatingAuditCounts = {
    DeletePrompt: 0,
    CreatePrompt: 0
  };
  var DRIVE_BASE = "https://content.googleapis.com/drive/v3/files/";
  var MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
  var NATIVE_EXPORT_TYPES = {
    "application/vnd.google-apps.document": { mimeType: "text/markdown", extension: "md" },
    "application/vnd.google-apps.spreadsheet": { mimeType: "text/csv", extension: "csv" },
    "application/vnd.google-apps.presentation": { mimeType: "application/pdf", extension: "pdf" },
    "application/vnd.google-apps.drawing": { mimeType: "image/png", extension: "png" },
    "application/vnd.google-apps.script": { mimeType: "application/vnd.google-apps.script+json", extension: "json" }
  };
  var NATIVE_FALLBACK = { mimeType: "application/pdf", extension: "pdf" };
  var API_KEY_PATTERN = /["'](AIza[\w-]{35})["']/g;
  var keyCandidates = null;
  var activeKeyIndex = 0;
  var verifiedKeyIndex = -1;
  function collectApiKeys() {
    if (keyCandidates && keyCandidates.length) return keyCandidates;
    const discovered = [];
    try {
      const scripts = document.querySelectorAll("script:not([src])");
      for (let i = 0; i < scripts.length; i++) {
        const text = scripts[i].textContent || "";
        API_KEY_PATTERN.lastIndex = 0;
        let match;
        while ((match = API_KEY_PATTERN.exec(text)) !== null) {
          if (discovered.indexOf(match[1]) === -1) discovered.push(match[1]);
        }
      }
    } catch (_) {
    }
    keyCandidates = discovered;
    activeKeyIndex = 0;
    return keyCandidates;
  }
  function currentApiKey() {
    const keys = collectApiKeys();
    return keys[activeKeyIndex] || "";
  }
  function advanceApiKey() {
    const keys = collectApiKeys();
    if (activeKeyIndex + 1 >= keys.length) return false;
    activeKeyIndex++;
    return true;
  }
  function findAuthUser() {
    return parseGaisRoute(location.pathname).accountIndex ?? "0";
  }
  function readCookie(name) {
    const prefix = name + "=";
    const parts = document.cookie.split(";");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim();
      if (part.indexOf(prefix) === 0) {
        const value = part.slice(prefix.length);
        return value || null;
      }
    }
    return null;
  }
  function sha1Hex(input) {
    return crypto.subtle.digest("SHA-1", new TextEncoder().encode(input)).then(
      (digest) => Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("")
    );
  }
  function buildAuthHeader() {
    const sapisid = readCookie("SAPISID");
    const sapisid1p = readCookie("__Secure-1PAPISID");
    const sapisid3p = readCookie("__Secure-3PAPISID");
    const primary = sapisid || sapisid3p || sapisid1p;
    if (!primary) return Promise.reject(new Error("Not signed in to Google (no SAPISID cookie)"));
    const seconds = Math.floor(Date.now() / 1e3);
    const schemes = [
      { scheme: "SAPISIDHASH", cookie: primary }
    ];
    if (sapisid1p) {
      schemes.push({ scheme: "SAPISID1PHASH", cookie: sapisid1p });
    }
    if (sapisid3p && (sapisid || sapisid1p)) {
      schemes.push({ scheme: "SAPISID3PHASH", cookie: sapisid3p });
    }
    return Promise.all(
      schemes.map(
        (entry) => sha1Hex(`${seconds} ${entry.cookie} ${ORIGIN}`).then((hash) => `${entry.scheme} ${seconds}_${hash}`)
      )
    ).then((parts) => parts.join(" "));
  }
  function describeRpcError(status, text, method) {
    let detail = String(text).slice(0, 200);
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed) && typeof parsed[1] === "string") detail = parsed[1];
    } catch (_) {
    }
    const error = new Error(`${method} failed (${status}): ${detail}`);
    error.status = status;
    return error;
  }
  function serializeBoundedJson(body, maxBytes, method) {
    let serialized;
    try {
      serialized = JSON.stringify(body);
    } catch (_) {
      throw new Error(`Invalid ${method} body: JSON serialization failed`);
    }
    if (typeof serialized !== "string") {
      throw new Error(`Invalid ${method} body: expected JSON-serializable array`);
    }
    const byteLength = new TextEncoder().encode(serialized).byteLength;
    if (byteLength > maxBytes) {
      throw new Error(`${method} body exceeds ${Math.round(maxBytes / 1024 / 1024)}MiB limit`);
    }
    return serialized;
  }
  function validateReadOnlyBody(method, body) {
    if (!Array.isArray(body)) {
      throw new Error(`Invalid ${method} body: expected array`);
    }
    if (method === "GetModelQuota") {
      if (body.length !== 1 || typeof body[0] !== "string" || !MODEL_NAME_RE.test(body[0])) {
        throw new Error('Invalid GetModelQuota body: expected ["models/<slug>"]');
      }
      return JSON.stringify(body);
    }
    if (method === "CountTokens") {
      if (body.length < 1 || body.length > 4 || typeof body[0] !== "string" || !MODEL_NAME_RE.test(body[0])) {
        throw new Error('Invalid CountTokens body: expected ["models/<slug>", ...]');
      }
      return serializeBoundedJson(body, MAX_COUNT_TOKENS_BYTES, "CountTokens");
    }
    return JSON.stringify(body);
  }
  function validateMutatingBody(method, body) {
    if (!Array.isArray(body) || body.length < 1 || body.length > 3) {
      throw new Error(`Invalid ${method} body: expected array of length 1..3`);
    }
    if (method === "DeletePrompt") {
      if (typeof body[0] !== "string" || !PROMPT_NAME_RE.test(body[0])) {
        throw new Error("Invalid DeletePrompt body: body[0] must match prompts/<id>");
      }
      if (body.length >= 3 && body[2] !== null && body[2] !== void 0) {
        if (!Array.isArray(body[2]) || !body[2].every((item) => typeof item === "string")) {
          throw new Error("Invalid DeletePrompt body: fileIds must be an array of strings");
        }
      }
      return serializeBoundedJson(body, MAX_DELETE_PROMPT_BYTES, "DeletePrompt");
    }
    if (method === "CreatePrompt") {
      if (!Array.isArray(body[0])) {
        throw new Error("Invalid CreatePrompt body: body[0] must be a PromptProto array");
      }
      return serializeBoundedJson(body, MAX_CREATE_PROMPT_BYTES, "CreatePrompt");
    }
    throw new Error("Refusing non-allowlisted mutating RPC method: " + method);
  }
  function executeRpc(method, serializedBody, signal) {
    const keys = collectApiKeys();
    const startIndex = activeKeyIndex;
    let attempt = 0;
    let lastError = null;
    function tryOnce() {
      return buildAuthHeader().then((authHeader) => {
        throwIfAborted(signal);
        return fetch(RPC_BASE + method, {
          method: "POST",
          credentials: "include",
          headers: {
            "content-type": "application/json+protobuf",
            "x-goog-api-key": currentApiKey(),
            "x-goog-authuser": findAuthUser(),
            "x-user-agent": "grpc-web-javascript/0.1",
            authorization: authHeader
          },
          body: serializedBody,
          signal
        });
      }).then(
        (response) => response.text().then((text) => {
          throwIfAborted(signal);
          if (response.ok) {
            verifiedKeyIndex = activeKeyIndex;
            return JSON.parse(text);
          }
          lastError = describeRpcError(response.status, text, method);
          if ((response.status === 401 || response.status === 403) && verifiedKeyIndex < 0 && advanceApiKey()) {
            attempt++;
            if (attempt < keys.length) return tryOnce();
          }
          activeKeyIndex = verifiedKeyIndex >= 0 ? verifiedKeyIndex : startIndex;
          throw lastError;
        })
      );
    }
    return tryOnce().catch((err) => {
      if (err && typeof err === "object" && err.name === "AbortError") throw err;
      throw err || lastError;
    });
  }
  function callRpc(method, body, signal) {
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_METHODS, method)) {
      return Promise.reject(new Error("Refusing non-allowlisted RPC method: " + method));
    }
    let serializedBody;
    try {
      serializedBody = validateReadOnlyBody(method, body);
    } catch (err) {
      return Promise.reject(err);
    }
    return executeRpc(method, serializedBody, signal);
  }
  function callMutatingRpc(method, body, auth, signal) {
    if (!Object.prototype.hasOwnProperty.call(MUTATING_ALLOWED_METHODS, method)) {
      return Promise.reject(new Error("Refusing non-allowlisted mutating RPC method: " + method));
    }
    if (auth.confirmedByUser !== true) {
      return Promise.reject(new Error(`${method} requires confirmedByUser: true`));
    }
    if (!validEventId(auth.eventId)) {
      return Promise.reject(new Error(`${method} requires a valid eventId`));
    }
    let serializedBody;
    try {
      serializedBody = validateMutatingBody(method, body);
    } catch (err) {
      return Promise.reject(err);
    }
    mutatingAuditCounts[method] = (mutatingAuditCounts[method] || 0) + 1;
    return executeRpc(method, serializedBody, signal);
  }
  bridgeScope.on(window, "__sl_fetchPrompt", (event) => {
    const detail = event?.detail || {};
    const eventId = detail.eventId;
    const driveId = detail.driveId;
    if (!validEventId(eventId) || typeof driveId !== "string" || !driveId) {
      if (validEventId(eventId)) answer(eventId, { ok: false, error: "Missing driveId" });
      return;
    }
    runRequest(
      eventId,
      (signal) => callRpc("ResolveDriveResource", [driveId], signal).then((data) => ({ ok: true, data }))
    );
  });
  bridgeScope.on(window, "__sl_listPrompts", (event) => {
    const detail = event?.detail || {};
    const eventId = detail.eventId;
    if (!validEventId(eventId)) return;
    const pageSize = detail.pageSize || 100;
    const body = detail.pageToken ? [pageSize, detail.pageToken] : [pageSize];
    runRequest(
      eventId,
      (signal) => callRpc("ListPrompts", body, signal).then((data) => ({ ok: true, data }))
    );
  });
  bridgeScope.on(window, "__sl_getModelQuota", (event) => {
    const detail = event?.detail || {};
    const eventId = detail.eventId;
    if (!validEventId(eventId)) return;
    const body = detail.body !== void 0 ? detail.body : typeof detail.model === "string" ? [detail.model] : null;
    try {
      validateReadOnlyBody("GetModelQuota", body);
    } catch (err) {
      answer(eventId, { ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    runRequest(
      eventId,
      (signal) => callRpc("GetModelQuota", body, signal).then((data) => ({ ok: true, data }))
    );
  });
  bridgeScope.on(window, "__sl_countTokens", (event) => {
    const detail = event?.detail || {};
    const eventId = detail.eventId;
    if (!validEventId(eventId)) return;
    let body = detail.body;
    if (body === void 0 && typeof detail.model === "string") {
      if (detail.generateContentRequest !== void 0) {
        body = [detail.model, detail.contents ?? null, detail.generateContentRequest];
      } else if (detail.contents !== void 0) {
        body = [detail.model, detail.contents];
      } else {
        body = [detail.model];
      }
    }
    try {
      validateReadOnlyBody("CountTokens", body);
    } catch (err) {
      answer(eventId, { ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    runRequest(
      eventId,
      (signal) => callRpc("CountTokens", body, signal).then((data) => ({ ok: true, data }))
    );
  });
  bridgeScope.on(window, "__sl_deletePrompt", (event) => {
    const detail = event?.detail || {};
    const eventId = detail.eventId;
    if (!validEventId(eventId)) return;
    if (detail.confirmedByUser !== true) {
      answer(eventId, { ok: false, error: "DeletePrompt requires confirmedByUser: true" });
      return;
    }
    let body = detail.body;
    if (body === void 0) {
      const promptName = typeof detail.promptName === "string" ? detail.promptName : typeof detail.promptId === "string" ? detail.promptId : null;
      if (promptName !== null) {
        body = [
          promptName,
          detail.driveVersionInfo ?? null,
          detail.fileIds !== void 0 ? detail.fileIds : []
        ];
      }
    }
    try {
      validateMutatingBody("DeletePrompt", body);
    } catch (err) {
      answer(eventId, { ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    runRequest(
      eventId,
      (signal) => callMutatingRpc("DeletePrompt", body, { confirmedByUser: true, eventId }, signal).then((data) => ({ ok: true, data }))
    );
  });
  bridgeScope.on(window, "__sl_createPrompt", (event) => {
    const detail = event?.detail || {};
    const eventId = detail.eventId;
    if (!validEventId(eventId)) return;
    if (detail.confirmedByUser !== true) {
      answer(eventId, { ok: false, error: "CreatePrompt requires confirmedByUser: true" });
      return;
    }
    let body = detail.body;
    if (body === void 0 && detail.promptProto !== void 0) {
      body = [detail.promptProto, detail.driveVersionInfo ?? null];
    }
    try {
      validateMutatingBody("CreatePrompt", body);
    } catch (err) {
      answer(eventId, { ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    runRequest(
      eventId,
      (signal) => callMutatingRpc("CreatePrompt", body, { confirmedByUser: true, eventId }, signal).then((data) => ({ ok: true, data }))
    );
  });
  var tokenCache = /* @__PURE__ */ new Map();
  function getAccessToken(signal, authUser = findAuthUser()) {
    throwIfAborted(signal);
    const cached = tokenCache.get(authUser);
    if (cached && Date.now() < cached.expiresAt) {
      return Promise.resolve(cached.token);
    }
    return callRpc("GenerateAccessToken", ["users/me"], signal).then((result) => {
      const token = Array.isArray(result) ? result[0] : null;
      if (typeof token !== "string" || !token) {
        throw new Error("GenerateAccessToken returned no token");
      }
      tokenCache.set(authUser, { token, expiresAt: Date.now() + 45 * 60 * 1e3 });
      return token;
    });
  }
  function driveFetch(url, signal) {
    const authUser = findAuthUser();
    return getAccessToken(signal, authUser).then((token) => {
      throwIfAborted(signal);
      return fetch(url, { headers: { authorization: "Bearer " + token }, signal });
    }).then((response) => {
      if (response.status !== 401) return response;
      tokenCache.delete(authUser);
      return getAccessToken(signal, authUser).then((token) => {
        throwIfAborted(signal);
        return fetch(url, { headers: { authorization: "Bearer " + token }, signal });
      });
    });
  }
  function driveUrl(id, query) {
    return DRIVE_BASE + encodeURIComponent(id) + query + "&key=" + currentApiKey();
  }
  function driveMetadata(fileId, signal) {
    return driveFetch(driveUrl(fileId, "?supportsAllDrives=true&fields=id,name,mimeType,size"), signal).then((response) => {
      if (!response.ok) throw new Error(`Drive metadata failed (${response.status}) for ${fileId}`);
      return response.json();
    }).then((meta) => ({
      id: String(meta.id || ""),
      name: typeof meta.name === "string" ? meta.name : null,
      mimeType: typeof meta.mimeType === "string" ? meta.mimeType : null,
      size: meta.size ? Number(meta.size) : null
    }));
  }
  function bufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const CHUNK = 32768;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }
  function driveDownload(fileId, signal) {
    return driveMetadata(fileId, signal).then((meta) => {
      throwIfAborted(signal);
      const mimeType = meta.mimeType || "";
      const isNative = mimeType.indexOf("application/vnd.google-apps") === 0;
      if (meta.size && meta.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(`Attachment exceeds ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB limit`);
      }
      const exportAs = isNative ? NATIVE_EXPORT_TYPES[mimeType] || NATIVE_FALLBACK : null;
      const url = exportAs ? driveUrl(fileId, "/export?mimeType=" + encodeURIComponent(exportAs.mimeType)) : driveUrl(fileId, "?alt=media&supportsAllDrives=true");
      return driveFetch(url, signal).then((response) => {
        if (!response.ok) throw new Error(`Drive download failed (${response.status}) for ${fileId}`);
        const contentLength = response.headers && typeof response.headers.get === "function" ? Number(response.headers.get("content-length")) : 0;
        if (Number.isFinite(contentLength) && contentLength > MAX_ATTACHMENT_BYTES) {
          throw new Error("Attachment exceeded size limit while downloading");
        }
        if (response.body && typeof response.body.getReader === "function") {
          const reader = response.body.getReader();
          const chunks = [];
          let total = 0;
          const pump = () => reader.read().then((part) => {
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
              try {
                reader.cancel().catch(() => {
                });
              } catch (_) {
              }
              throw new Error("Attachment exceeded size limit while downloading");
            }
            chunks.push(part.value);
            return pump();
          });
          return pump();
        }
        return response.arrayBuffer();
      }).then((buffer) => {
        throwIfAborted(signal);
        if (buffer.byteLength > MAX_ATTACHMENT_BYTES) {
          throw new Error("Attachment exceeded size limit while downloading");
        }
        return {
          meta,
          base64: bufferToBase64(buffer),
          effectiveMimeType: exportAs ? exportAs.mimeType : mimeType || "application/octet-stream",
          exportedExtension: exportAs ? exportAs.extension : null
        };
      });
    });
  }
  bridgeScope.on(window, "__sl_driveMeta", (event) => {
    const detail = event?.detail || {};
    const eventId = detail.eventId;
    if (!validEventId(eventId)) return;
    if (typeof detail.fileId !== "string" || !detail.fileId) {
      answer(eventId, { ok: false, error: "Missing fileId" });
      return;
    }
    const fileId = detail.fileId;
    runRequest(
      eventId,
      (signal) => driveMetadata(fileId, signal).then((meta) => ({ ok: true, meta }))
    );
  });
  bridgeScope.on(window, "__sl_driveDownload", (event) => {
    const detail = event?.detail || {};
    const eventId = detail.eventId;
    if (!validEventId(eventId)) return;
    if (typeof detail.fileId !== "string" || !detail.fileId) {
      answer(eventId, { ok: false, error: "Missing fileId" });
      return;
    }
    const fileId = detail.fileId;
    runRequest(
      eventId,
      (signal) => driveDownload(fileId, signal).then((result) => ({
        ok: true,
        meta: result.meta,
        base64: result.base64,
        effectiveMimeType: result.effectiveMimeType,
        exportedExtension: result.exportedExtension
      }))
    );
  });
})();
