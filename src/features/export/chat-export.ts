// Chat Export: full-history export via AI Studio's own RPC (MAIN-world
// transport in rpc-transport.js), with the live network capture as fallback.
//
// The RPC path fetches the whole saved conversation by its Drive id, so
// export works on any opened chat instantly — no need to send a message
// first and no lazy-loading gaps. Both paths produce the same normalized
// conversation model; the formatters below only ever see that model, so a
// new format is one small pure function.
import { parseGaisRoute, withGaisAccountPrefix } from '../../shared/gais-route.ts';

(function () {
  'use strict';

  const { $, el, scope, store } = window.StudioLabCore;
  const lifetime = scope();
  interface ExportOperation {
    signal: AbortSignal;
    route: string | null;
    finish: () => void;
  }

  type TranscriptEntry = [string, boolean, string];

  interface CaptureState {
    route: string;
    requestRoute: string;
    epoch: number | null;
    requestId: string | null;
    payload: any;
    reply: [any[], 'model'] | null;
    completed: boolean;
    promotion?: string | null;
    quarantineRoute?: string | null;
  }

  interface PendingSave {
    owner: CaptureState;
    saveId: string;
    operation: string;
    route: string;
    epoch: number;
    history: TranscriptEntry[];
    resultRoute: string | null;
  }

  interface ExportPart {
    type: 'image' | 'file';
    name: string | null;
    mimeType: string | null;
    driveId: string | null;
    dataBase64?: string | null;
    exportedExtension?: string | null;
    fileName?: string;
  }

  interface ExportTurn {
    role: 'user' | 'model';
    isThought: boolean;
    text: string;
    parts: ExportPart[];
    tokenCount: number | null;
    timestamp: number | null;
    conversation?: string;
  }

  interface ExportStats {
    turnCount: number;
    userTurns: number;
    modelTurns: number;
    thoughtTurns: number;
    totalTokens: number | null;
    attachments: number;
  }

  interface ExportConfig {
    model: string | null;
    temperature: number | null;
    topP: number | null;
    topK: number | null;
    maxOutputTokens: number | null;
  }

  interface ExportConversation {
    id: string;
    title: string;
    url: string;
    source: 'api' | 'live';
    exportedAt: number;
    modifiedAt: number | null;
    config: ExportConfig | null;
    systemInstruction: string | null;
    turns: ExportTurn[];
    stats: ExportStats | null;
  }

  interface ExportOpts {
    reasoning: string;
    timestamps: boolean;
    tokenCounts: boolean;
    systemInstruction: boolean;
    modelConfig: boolean;
    attachments: boolean;
  }

  interface FormatterDef {
    ext: string;
    mime: string;
    fn: (conv: any, opts?: any) => string;
    label: string;
    zip?: boolean;
  }

  interface PromptListItem {
    id: string;
    title: string;
    modifiedAt: number | null;
    promptType: string | null;
    hasImages: boolean;
  }

  interface ZipEntry {
    name: string;
    data: Uint8Array;
  }

  const conversationOperations = new Set<AbortController>();

  function beginExport(routeBound: boolean): ExportOperation {
    const controller = new AbortController();
    const operation: ExportOperation = { signal: controller.signal, route: routeBound ? currentRoute() : null, finish: () => {} };
    const release = lifetime.add(() => controller.abort());
    if (routeBound) conversationOperations.add(controller);
    operation.finish = () => { conversationOperations.delete(controller); release(); };
    return operation;
  }

  function assertActive(operation: ExportOperation | null | undefined) {
    if (lifetime.disposed || operation?.signal.aborted ||
        (operation?.route !== null && operation?.route !== undefined && operation.route !== currentRoute())) {
      const error = new Error('Export cancelled');
      error.name = 'AbortError';
      throw error;
    }
  }

  // Live capture (fallback). Captures network payloads because Angular
  // virtualizes the chat DOM. Kept as-is: it is also the only path that sees
  // the current unsent session state.

  let capture: CaptureState | null = null;
  let chatEpoch = 0;
  const pendingSaves = new Map<string, PendingSave>();

  function currentRoute() {
    return location.pathname.replace(/\/+$/, '') || '/';
  }

  function routeKey(path: unknown): string | null {
    return typeof path === 'string' ? path.replace(/\/+$/, '') || '/' : null;
  }

  function savedRoute(name: unknown, refRoute?: string): string | null {
    if (typeof name !== 'string' || !/^prompts\/[A-Za-z0-9_-]+$/.test(name)) return null;
    const parsed = parseGaisRoute('/' + name);
    if (!parsed.isSavedChat || !parsed.promptId) return null;
    return withGaisAccountPrefix('/prompts/' + parsed.promptId, refRoute ?? currentRoute());
  }

  function driveIdFromRoute(route: string | null | undefined): string | null {
    if (!route) return null;
    return parseGaisRoute(route).promptId;
  }

  function discardCapture() {
    capture = null;
    pendingSaves.clear();
  }

  function currentCapture(allowPending = false) {
    if (!capture) return null;
    const route = currentRoute();
    if (capture.quarantineRoute && capture.quarantineRoute !== route) {
      discardCapture();
      return null;
    }
    if (capture.route !== route) {
      const captureParsed = parseGaisRoute(capture.route);
      const routeParsed = parseGaisRoute(route);
      if (capture.promotion === route) {
        capture.route = route;
        capture.promotion = null;
        capture.quarantineRoute = null;
        pendingSaves.clear();
      } else if (captureParsed.isNewChat && routeParsed.isSavedChat &&
                 captureParsed.accountPrefix === routeParsed.accountPrefix &&
                 [...pendingSaves.values()].some(save => save.owner === capture)) {
        // Native navigation can beat the save response clone. Retain the
        // candidate privately, but never export on an unconfirmed route.
        capture.quarantineRoute = route;
        return allowPending ? capture : null;
      } else {
        discardCapture();
        return null;
      }
    }
    return capture;
  }

  lifetime.on(window, '__sl_chatReset', (e: any) => {
    const detail = e.detail;
    if (detail?.version !== 1 || !Number.isSafeInteger(detail.epoch) || detail.epoch <= chatEpoch) return;
    chatEpoch = detail.epoch;
    discardCapture();
  });

  lifetime.on(window, '__sl_requestPayload', (e: any) => {
    const detail = e.detail;
    const route = routeKey(detail?.route) || currentRoute();
    if (route !== currentRoute()) return;
    const epoch = Number.isSafeInteger(detail?.epoch) && detail.epoch >= 0 ? detail.epoch : null;
    if (epoch !== null && epoch < chatEpoch) return;
    if (epoch !== null) chatEpoch = epoch;
    discardCapture();
    try {
      const raw = typeof detail === 'string' ? detail : (detail?.body ?? detail?.payload);
      if (!raw || (typeof raw !== 'string' && typeof raw !== 'object')) return;
      const payload = JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw));
      if (!payload || typeof payload !== 'object') return;
      capture = { route, requestRoute: route, epoch, requestId: detail?.requestId || null, payload, reply: null, completed: false };
      if (window.StudioLab?.log) {
        window.StudioLab.log('📦 Chat payload captured (' + (payload[1]?.length ?? payload.contents?.length ?? '?') + ' turns)', 'info');
      }
    } catch (err) {
      if (window.StudioLab && window.StudioLab.log) {
        window.StudioLab.log('Failed to parse request payload for export', 'warn');
      }
    }
  });

  lifetime.on(window, '__sl_responsePayload', (e: any) => {
    const detail = e.detail;
    const active = currentCapture(true);
    if (!active || !active.requestId || detail?.version !== 1 || !detail.ok || detail.complete !== true ||
        detail.requestId !== active.requestId || routeKey(detail.route) !== active.requestRoute || typeof detail.body !== 'string' ||
        (active.epoch !== null && detail.epoch !== active.epoch)) return;
    try {
      const parts = responseParts(detail.body);
      active.reply = parts.length ? [parts, 'model'] : null;
      active.completed = !!active.reply;
      [...pendingSaves.values()].forEach(tryConfirmSave);
    } catch (_) {
      window.StudioLab?.log?.('Could not capture the completed reply for export.', 'warn');
    }
  });

  lifetime.on(window, '__sl_promptSaveRequest', (e: any) => {
    const detail = e.detail;
    const active = currentCapture();
    if (!active || active.epoch === null || detail?.version !== 1 || !detail.saveId || detail.epoch !== active.epoch ||
        routeKey(detail.route) !== active.route || !['CreatePrompt', 'UpdatePrompt'].includes(detail.operation) || typeof detail.body !== 'string') return;
    try {
      const root = JSON.parse(detail.body);
      const saved = savedTranscript(Array.isArray(root) ? root[0] : null);
      const input = requestTranscript(active.payload);
      if (!saved || !input || saved.model !== input.model || saved.system !== input.system) return;
      if (detail.operation === 'CreatePrompt'
        ? !parseGaisRoute(active.route).isNewChat || !!saved.name
        : savedRoute(saved.name, active.route) !== active.route) return;
      if (input.history[input.history.length - 1]?.[0] !== 'user' || saved.history.length <= input.history.length ||
          !sameTranscript(saved.history.slice(0, input.history.length), input.history) ||
          saved.history.slice(input.history.length).some(part => part[0] !== 'model')) return;
      const save = { owner: active, saveId: detail.saveId, operation: detail.operation, route: active.route,
        epoch: active.epoch, history: saved.history, resultRoute: null };
      if (active.completed && !matchesCompleted(save)) return;
      pendingSaves.set(save.saveId, save);
      if (pendingSaves.size > 8) discardCapture();
    } catch (_) {}
  });

  lifetime.on(window, '__sl_promptSaveResult', (e: any) => {
    const detail = e.detail;
    const save = pendingSaves.get(detail?.saveId);
    if (!save || detail?.version !== 1 || detail.epoch !== save.epoch || detail.operation !== save.operation ||
        routeKey(detail.route) !== save.route || save.owner !== currentCapture(true)) return;
    const target = savedRoute(detail.name, save.route);
    if (detail.complete !== true || !detail.ok || !target || (save.operation === 'UpdatePrompt' && target !== save.route)) {
      pendingSaves.delete(save.saveId);
      currentCapture();
      return;
    }
    save.resultRoute = target;
    tryConfirmSave(save);
  });

  function sameTranscript(left: unknown, right: unknown): boolean { return JSON.stringify(left) === JSON.stringify(right); }

  function matchesCompleted(save: PendingSave): boolean {
    const active = save.owner;
    const input = requestTranscript(active.payload);
    const reply = textTurn(active.reply);
    return !!input && !!reply && active.completed && sameTranscript(save.history, input.history.concat(reply));
  }

  function tryConfirmSave(save: PendingSave) {
    if (!save.resultRoute || save.owner !== capture || save.epoch !== chatEpoch || !save.owner.completed) return;
    if (!matchesCompleted(save)) {
      pendingSaves.delete(save.saveId);
      currentCapture();
      return;
    }
    const route = currentRoute();
    if (route !== save.route && route !== save.resultRoute) { discardCapture(); return; }
    capture!.promotion = save.resultRoute;
    pendingSaves.clear();
    currentCapture();
  }

  function addText(history: TranscriptEntry[], role: string, thought: boolean, text: string) {
    if (!text) return;
    const previous = history[history.length - 1];
    if (previous?.[0] === role && previous[1] === thought) previous[2] += text;
    else history.push([role, thought, text]);
  }

  const ALLOWED_PART_SLOTS = new Set([1, 7, 8, 10, 11, 12, 14, 25, 26]);
  const TOOL_PART_SLOTS = [7, 8, 10, 11, 25, 26] as const;

  function hasToolPart(part: unknown[]): boolean {
    return TOOL_PART_SLOTS.some(index => part[index] != null);
  }

  function textTurn(turn: any): TranscriptEntry[] | null {
    if (!Array.isArray(turn?.[0]) || !['user', 'model'].includes(turn[1])) return null;
    const history: TranscriptEntry[] = [];
    for (const part of turn[0]) {
      if (!Array.isArray(part) || part[0] != null ||
          (part[12] != null && ![0, 1, false, true].includes(part[12])) ||
          (part[14] != null && typeof part[14] !== 'string') ||
          part.some((value, index) => !ALLOWED_PART_SLOTS.has(index) && value != null)) return null;
      const isTool = hasToolPart(part);
      if (part[1] != null && typeof part[1] !== 'string') return null;
      if (part[1] == null && !isTool) return null;
      if (typeof part[1] === 'string') addText(history, turn[1], !!part[12], part[1]);
    }
    return history;
  }

  function modelName(value: unknown): string | null {
    return typeof value === 'string' && /^(?:models\/)?[\w.-]+$/.test(value) ? value.replace(/^models\//, '') : null;
  }

  function requestTranscript(payload: any) {
    const model = Array.isArray(payload) && modelName(payload[0]);
    if (!model || !Array.isArray(payload[1]) || !payload[1].length) return null;
    const history: TranscriptEntry[] = [];
    for (const turn of payload[1]) {
      const parts = textTurn(turn);
      if (!parts) return null;
      for (const [role, thought, text] of parts) addText(history, role, thought, text);
    }
    let system = '';
    if (payload[5] != null) {
      const instruction = textTurn(payload[5]);
      if (!instruction || instruction.some(part => part[0] !== 'user' || part[1])) return null;
      system = instruction.map(part => part[2]).join('');
    }
    return { model, system, history };
  }

  function savedTranscript(prompt: any) {
    if (!Array.isArray(prompt) || !Array.isArray(prompt[13]?.[0])) return null;
    const model = modelName(prompt[3]?.[2]);
    const system = prompt[12]?.[0] ?? '';
    if (!model || typeof system !== 'string' || (prompt[0] != null && typeof prompt[0] !== 'string')) return null;
    const history: TranscriptEntry[] = [];
    for (const chunk of prompt[13][0]) {
      if (!Array.isArray(chunk) || (chunk[0] != null && typeof chunk[0] !== 'string') || !['user', 'model'].includes(chunk[8]) ||
          (chunk[19] != null && ![0, 1, false, true].includes(chunk[19])) ||
          [1, 2, 3, 4, 5, 6, 7, 10, 12, 13, 17, 20, 23].some(index => chunk[index] != null)) return null;
      const chunkText = typeof chunk[0] === 'string' ? chunk[0] : '';
      if (chunk[0] == null && chunk[11] == null && chunk[29] == null) return null;
      if (chunk[29] != null) {
        const parts = textTurn([chunk[29], chunk[8]]);
        if (!parts || parts.map(part => part[2]).join('') !== chunkText || parts.some(part => part[1] !== !!chunk[19])) return null;
      }
      addText(history, chunk[8], !!chunk[19], chunkText);
    }
    return { name: prompt[0] || '', model, system, history };
  }

  function responseParts(body: string): any[] {
    const decoded = JSON.parse(body.replace(/^\s*\)\]\}'[^\r\n]*[\r\n]+/, ''));
    const parts: any[] = [];
    function addPart(part: any) {
      const previous = parts[parts.length - 1];
      // Server streaming sends text deltas. Join adjacent deltas while retaining
      // the separation between reasoning and the answer and preserving media.
      if (Array.isArray(part) && part[0] === null && typeof part[1] === 'string' && part[1] && !hasToolPart(part) &&
          Array.isArray(previous) && previous[0] === null && typeof previous[1] === 'string' && !hasToolPart(previous) &&
          !!previous[12] === !!part[12]) previous[1] += part[1];
      else parts.push(part);
    }
    function visit(value: unknown) {
      if (!Array.isArray(value)) return;
      const candidates = value[0];
      if (Array.isArray(candidates) && candidates.some(candidate => Array.isArray(candidate?.[0]?.[0]) && candidate[0][1] === 'model')) {
        const candidate = candidates.find(item => item?.[2] === 0) || candidates[0];
        const content = candidate?.[0];
        if (content?.[1] === 'model' && Array.isArray(content[0])) content[0].forEach(addPart);
        return;
      }
      value.forEach(visit);
    }
    visit(decoded);
    return parts;
  }

  // MAIN-world bridge. The isolated world cannot call the MakerSuite RPC
  // directly (CORS); rpc-transport.js runs in MAIN and answers over the
  // __sl_result_<eventId> channel.

  // Prompt payloads can be enormous (image chats inline generated images as
  // base64 — 77 MB / 80 s observed, worst case 259 MB / 274 s), so fetches
  // get a far longer leash than the small control calls the 20 s default
  // was sized for. Normal chats answer in seconds; the leash only bites
  // on payloads that would fail anyway.
  const FETCH_TIMEOUT_MS = 360000;

  function callMainWorld(eventName: string, payload: Record<string, any>, timeoutMs = 20000, operation: ExportOperation | null = null): Promise<any> {
    return new Promise((resolve) => {
      const s = scope();
      const eventId = 'sl' + Math.random().toString(36).slice(2, 11);
      let done = false;
      const finish = (result: any) => {
        if (done) return;
        done = true;
        s.dispose();
        resolve(result);
      };
      s.on(window, '__sl_result_' + eventId,
        (e: any) => finish(e.detail || { ok: false, error: 'Empty response from MAIN world' }));
      s.timeout(() => {
        window.dispatchEvent(new CustomEvent('__sl_cancelRpc', { detail: { eventId } }));
        finish({ ok: false, error: 'MAIN world did not answer in time' });
      }, timeoutMs);
      if (operation?.signal) {
        const cancel = () => {
          window.dispatchEvent(new CustomEvent('__sl_cancelRpc', { detail: { eventId } }));
          finish({ ok: false, error: 'Export cancelled', cancelled: true });
        };
        if (operation.signal.aborted) { cancel(); return; }
        s.on(operation.signal, 'abort', cancel, { once: true });
      }
      window.dispatchEvent(new CustomEvent(eventName, { detail: Object.assign({}, payload, { eventId }) }));
    });
  }

  // Normalized conversation model. Every extractor (RPC or live capture)
  // produces this shape; every formatter consumes only this shape.
  //
  // Conversation: { id, title, url, source: 'api'|'live', exportedAt,
  //   modifiedAt, config: {model, temperature, topP, topK, maxOutputTokens}|null,
  //   systemInstruction: string|null, turns: Turn[], stats }
  // Turn: { role: 'user'|'model', isThought, text, parts: Part[],
  //   tokenCount: number|null, timestamp: epochMs|null }
  // Part: { type: 'image'|'file', name, mimeType, driveId, dataBase64 }

  // Wire-format index maps for the ResolveDriveResource response
  // (protobuf-JSON positional arrays). Verified against live responses; every
  // read below is tolerant, so a renumbered field degrades to null metadata.
  const WIRE = {
    PROMPT: { NAME: 0, RUN_SETTINGS: 3, METADATA: 4, SYSTEM: 12, CHUNKED: 13 },
    RUN_SETTINGS: { TEMPERATURE: 0, MODEL: 2, TOP_P: 4, TOP_K: 5, MAX_TOKENS: 6 },
    METADATA: { TITLE: 0, MODIFIED: 4, KEY_VALUES: 11 },
    TURN: { TEXT: 0, DRIVE_REF: 3, ROLE: 8, INLINE_IMAGE: 12, ANSWER_FLAG: 16, TOKEN_COUNT: 18,
            INLINE_FILE: 23, PARTS: 29, TIMESTAMP: 32 },
    PART: { TEXT: 1, INLINE_IMAGE: 2, THOUGHT: 12 },
  };

  const at = (arr: unknown, i: number): any => (Array.isArray(arr) ? arr[i] : undefined);
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const arrOf = (v: unknown): any[] => (Array.isArray(v) ? v : []);

  function epochMs(ts: unknown): number | null {
    if (!Array.isArray(ts)) return null;
    const seconds = Number(ts[0]);
    if (!Number.isFinite(seconds)) return null;
    return Math.round(seconds * 1000 + (Number(ts[1]) || 0) / 1e6);
  }

  function decodeConfig(raw: unknown): ExportConfig | null {
    if (!Array.isArray(raw)) return null;
    const R = WIRE.RUN_SETTINGS;
    return {
      model: modelName(str(at(raw, R.MODEL))) || str(at(raw, R.MODEL)) || null,
      temperature: num(at(raw, R.TEMPERATURE)),
      topP: num(at(raw, R.TOP_P)),
      topK: num(at(raw, R.TOP_K)),
      maxOutputTokens: num(at(raw, R.MAX_TOKENS)),
    };
  }

  // Generated images arrive as a [mimeType, base64] pair — at turn level
  // (TURN.INLINE_IMAGE) and mirrored inside the part (PART.INLINE_IMAGE).
  // Neither is TURN.INLINE_FILE; without reading them, image chats export
  // as empty text and their pictures are lost.
  function inlineImagePart(pair: unknown): ExportPart | null {
    if (!Array.isArray(pair)) return null;
    const mime = str(pair[0]);
    const b64 = pair[1];
    if (!mime.includes('/') || /\s/.test(mime)) return null;
    if (typeof b64 !== 'string' || b64.length < 100) return null;
    if (!/^[A-Za-z0-9+/]/.test(b64)) return null;
    return {
      type: mime.startsWith('image/') ? 'image' : 'file',
      name: null, mimeType: mime, driveId: null, dataBase64: b64,
    };
  }

  function decodeParts(rawTurn: unknown): ExportPart[] {
    const parts: any[] = [];
    const seenBytes = new Set<string>();
    const push = (part: ExportPart | null) => {
      if (!part) return;
      if (part.dataBase64) {
        if (seenBytes.has(part.dataBase64)) return; // turn/part mirrors
        seenBytes.add(part.dataBase64);
      }
      parts.push(part);
    };
    const inline = at(rawTurn, WIRE.TURN.INLINE_FILE);
    if (Array.isArray(inline) && typeof inline[1] === 'string' && inline[1]) {
      const label = str(inline[0]);
      const mime = label.includes('/');
      push({
        type: mime && label.startsWith('image/') ? 'image' : 'file',
        name: mime ? null : (label || null),
        mimeType: mime ? label : null,
        driveId: null,
        dataBase64: inline[1], // bytes inlined by the API; used by zip/html exports
      });
    }
    push(inlineImagePart(at(rawTurn, WIRE.TURN.INLINE_IMAGE)));
    for (const rawPart of arrOf(at(rawTurn, WIRE.TURN.PARTS))) {
      push(inlineImagePart(at(rawPart, WIRE.PART.INLINE_IMAGE)));
    }
    const ref = at(rawTurn, WIRE.TURN.DRIVE_REF);
    const driveId = Array.isArray(ref) ? str(ref[0]) : '';
    if (driveId && !parts.some(p => p.driveId === driveId)) {
      parts.push({ type: 'file', name: null, mimeType: null, driveId, dataBase64: null });
    }
    return parts;
  }

  function decodeText(rawTurn: unknown): string {
    const flat = str(at(rawTurn, WIRE.TURN.TEXT));
    if (flat) return flat;
    return arrOf(at(rawTurn, WIRE.TURN.PARTS)).map(p => str(at(p, WIRE.PART.TEXT))).join('');
  }

  function isThoughtTurn(rawTurn: unknown, role: string): boolean {
    if (role !== 'model') return false;
    const parts = arrOf(at(rawTurn, WIRE.TURN.PARTS));
    // Part-level marker states it directly. The turn-level flag has inverted
    // polarity: it is set on answers, so its absence means reasoning.
    if (parts.length) return parts.every(p => at(p, WIRE.PART.THOUGHT) === 1);
    return at(rawTurn, WIRE.TURN.ANSWER_FLAG) !== 1;
  }

  function decodeConversation(data: unknown): ExportConversation {
    const prompt = at(data, 0);
    if (!Array.isArray(prompt)) throw new Error('Unexpected prompt payload');
    const P = WIRE.PROMPT;
    const id = str(at(prompt, P.NAME)).replace(/^prompts\//, '');
    const metadata = at(prompt, P.METADATA);
    const rawTurns = arrOf(at(arrOf(at(prompt, P.CHUNKED)), 0));
    const turns: ExportTurn[] = [];
    for (const rawTurn of rawTurns) {
      if (!Array.isArray(rawTurn)) continue;
      const role: 'user' | 'model' = str(at(rawTurn, WIRE.TURN.ROLE)) === 'model' ? 'model' : 'user';
      const text = decodeText(rawTurn);
      const parts = decodeParts(rawTurn);
      if (!text.trim() && !parts.length) continue; // placeholder rows carry nothing
      turns.push({
        role,
        isThought: isThoughtTurn(rawTurn, role),
        text,
        parts,
        tokenCount: num(at(rawTurn, WIRE.TURN.TOKEN_COUNT)),
        timestamp: epochMs(at(rawTurn, WIRE.TURN.TIMESTAMP)),
      });
    }
    const conv: ExportConversation = {
      id,
      title: str(at(metadata, WIRE.METADATA.TITLE)) || 'Untitled Conversation',
      url: id ? 'https://aistudio.google.com' + withGaisAccountPrefix('/prompts/' + id, currentRoute()) : location.href,
      source: 'api',
      exportedAt: Date.now(),
      modifiedAt: epochMs(at(arrOf(at(metadata, WIRE.METADATA.MODIFIED)), 0)),
      config: decodeConfig(at(prompt, P.RUN_SETTINGS)),
      systemInstruction: str(at(at(prompt, P.SYSTEM), 0)) || null,
      turns,
      stats: null,
    };
    condenseAttachmentTurns(conv);
    conv.stats = computeStats(conv);
    return conv;
  }

  // Live-capture payloads → the same normalized model (fallback path).
  function modelFromPayload(payload: any): ExportConversation | null {
    const input = requestTranscript(payload);
    if (!input) return null;
    const turns = input.history.map(([role, thought, text]) => ({
      role: role as 'user' | 'model', isThought: !!thought, text, parts: [],
      tokenCount: null, timestamp: null,
    }));
    const conv: ExportConversation = {
      id: driveIdFromRoute(currentRoute()) || '',
      title: document.title.replace(/\s*-\s*Google AI Studio\s*$/, '') || 'Untitled Conversation',
      url: location.href,
      source: 'live',
      exportedAt: Date.now(),
      modifiedAt: null,
      config: input.model ? { model: input.model, temperature: null, topP: null, topK: null, maxOutputTokens: null } : null,
      systemInstruction: input.system || null,
      turns,
      stats: null,
    };
    condenseAttachmentTurns(conv);
    conv.stats = computeStats(conv);
    return conv;
  }

  // AI Studio files each attachment as its own turn, so a message with three
  // images arrives as four turns. Fold each run of attachment-only turns into
  // the same-role turn that follows it, so exports read like the chat.
  function condenseAttachmentTurns(conv: ExportConversation): ExportConversation {
    const turns = conv.turns;
    const out: ExportTurn[] = [];
    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      const attachmentOnly = !turn.text.trim() && turn.parts.length > 0;
      const next = turns[i + 1];
      if (!attachmentOnly || !next || next.role !== turn.role || next.isThought !== turn.isThought) {
        out.push(turn);
        continue;
      }
      next.parts = turn.parts.concat(next.parts);
      if (typeof turn.tokenCount === 'number') {
        next.tokenCount = (next.tokenCount || 0) + turn.tokenCount;
      }
      if (turn.timestamp && (!next.timestamp || turn.timestamp < next.timestamp)) {
        next.timestamp = turn.timestamp;
      }
    }
    conv.turns = out;
    return conv;
  }

  function computeStats(conv: ExportConversation): ExportStats {
    const turns = conv.turns;
    let totalTokens: number | null = null;
    let attachments = 0;
    for (const t of turns) {
      if (typeof t.tokenCount === 'number') totalTokens = (totalTokens || 0) + t.tokenCount;
      attachments += t.parts.length;
    }
    return {
      turnCount: turns.length,
      userTurns: turns.filter(t => t.role === 'user').length,
      modelTurns: turns.filter(t => t.role === 'model' && !t.isThought).length,
      thoughtTurns: turns.filter(t => t.isThought).length,
      totalTokens,
      attachments,
    };
  }

  // Settings. One store object; the UI below edits it in place.

  const OPTS_KEY = 'sl_export_opts';
  const DEFAULT_OPTS: ExportOpts = {
    reasoning: 'separate', // 'separate' | 'inline' | 'exclude'
    timestamps: true,
    tokenCounts: false,
    systemInstruction: true,
    modelConfig: true,
    attachments: true,
  };

  function loadOpts(): Promise<ExportOpts> {
    return store.get(OPTS_KEY, null).then((saved: any) =>
      Object.assign({}, DEFAULT_OPTS, saved || {}));
  }

  function applyOpts(conv: ExportConversation, opts: ExportOpts): ExportConversation {
    const out = Object.assign({}, conv, {
      turns: conv.turns.map(t => Object.assign({}, t, {
        parts: t.parts.map(p => Object.assign({}, p)),
      })),
    });
    if (opts.reasoning === 'exclude') out.turns = out.turns.filter(t => !t.isThought);
    if (!opts.systemInstruction) out.systemInstruction = null;
    if (!opts.modelConfig) out.config = null;
    if (!opts.timestamps) out.turns.forEach(t => { t.timestamp = null; });
    if (!opts.tokenCounts) out.turns.forEach(t => { t.tokenCount = null; });
    out.stats = computeStats(out);
    return out;
  }

  // Formatters. Pure functions over the normalized model: adding a format is
  // adding one function here plus one button below.

  function fmtDate(ms: number | null | undefined): string {
    if (!ms) return '';
    try { return new Date(ms).toLocaleString(); } catch (_) { return ''; }
  }

  function turnMetaLine(t: ExportTurn): string {
    const bits = [];
    if (t.timestamp) bits.push(fmtDate(t.timestamp));
    if (typeof t.tokenCount === 'number') bits.push(t.tokenCount + ' tokens');
    return bits.length ? bits.join(' · ') : '';
  }

  function mdEscape(text: unknown): string { return String(text); }

  function formatMarkdown(conv: ExportConversation, opts: ExportOpts): string {
    const lines = ['# ' + conv.title, ''];
    const headerBits = [];
    if (conv.config?.model) headerBits.push('Model: ' + conv.config.model);
    if (conv.modifiedAt) headerBits.push('Last modified: ' + fmtDate(conv.modifiedAt));
    headerBits.push('Exported: ' + fmtDate(conv.exportedAt));
    headerBits.push(conv.source === 'api' ? 'Source: full history via API' : 'Source: live session capture');
    lines.push('> ' + headerBits.join(' · '), '');
    if (conv.config && (conv.config.temperature != null || conv.config.topP != null ||
        conv.config.topK != null || conv.config.maxOutputTokens != null)) {
      lines.push('**Settings:** ' + [
        conv.config.temperature != null && 'temperature ' + conv.config.temperature,
        conv.config.topP != null && 'topP ' + conv.config.topP,
        conv.config.topK != null && 'topK ' + conv.config.topK,
        conv.config.maxOutputTokens != null && 'max tokens ' + conv.config.maxOutputTokens,
      ].filter(Boolean).join(', '), '');
    }
    if (conv.systemInstruction) {
      lines.push('**System instruction:**', '', conv.systemInstruction, '');
    }
    for (const t of conv.turns) {
      const heading = t.role === 'user' ? '## User'
        : t.isThought ? '## Model (reasoning)' : '## Model';
      lines.push(heading, '');
      const meta = turnMetaLine(t);
      if (meta) lines.push('*' + meta + '*', '');
      if (opts.reasoning === 'inline' && t.isThought) lines.push('*Reasoning:*', '');
      lines.push(mdEscape(t.text));
      for (const p of t.parts) lines.push('', mdAttachmentLine(p));
      lines.push('', '---', '');
    }
    return lines.join('\n');
  }

  // Link into the zip's attachments/ folder when the bytes were fetched;
  // otherwise a plain note so the reader knows something was attached.
  function mdAttachmentLine(p: ExportPart): string {
    if (p.fileName) {
      const target = 'attachments/' + p.fileName
        .replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
      return p.type === 'image'
        ? '![' + (p.name || 'image') + '](' + target + ')'
        : '[' + (p.name || p.fileName) + '](' + target + ')';
    }
    return '*[Attachment: ' + (p.name || p.driveId || p.type) + ']*';
  }

  function formatText(conv: ExportConversation, opts?: ExportOpts): string {
    const lines = [conv.title, '='.repeat(Math.min(conv.title.length, 60)), ''];
    for (const t of conv.turns) {
      const who = t.role === 'user' ? 'USER' : (t.isThought ? 'MODEL (reasoning)' : 'MODEL');
      const meta = turnMetaLine(t);
      lines.push(who + (meta ? ' [' + meta + ']' : '') + ':');
      lines.push(t.text);
      for (const p of t.parts) lines.push('[Attachment: ' + (p.fileName || p.name || p.driveId || p.type) + ']');
      lines.push('');
    }
    return lines.join('\n');
  }

  function formatJson(conv: ExportConversation): string {
    // Attachment bytes travel as files in the zip, not as base64 in the JSON.
    const clean = Object.assign({}, conv, {
      turns: conv.turns.map(t => Object.assign({}, t, {
        parts: t.parts.map(p => {
          const copy = Object.assign({}, p);
          delete copy.dataBase64;
          return copy;
        }),
      })),
    });
    return JSON.stringify(clean, null, 2);
  }

  // Parts that reference a Drive file are downloaded at full fidelity through
  // the MAIN-world transport; inline parts already carry their bytes.

  const MIME_EXT: Record<string, string> = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
    'image/svg+xml': 'svg', 'application/pdf': 'pdf', 'text/plain': 'txt',
    'text/markdown': 'md', 'text/csv': 'csv', 'application/json': 'json',
    'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'video/mp4': 'mp4',
  };

  function attachmentFileName(part: ExportPart, used: Set<string>): string {
    let name = (part.name || ('attachment-' + (part.driveId || 'inline')))
      .replace(/[\\/:*?"<>|]/g, '').trim() || 'attachment';
    if (part.exportedExtension) {
      name = name.replace(/\.[^.]+$/, '') + '.' + part.exportedExtension;
    } else if (!/\.[A-Za-z0-9]{1,5}$/.test(name)) {
      name += '.' + ((part.mimeType && MIME_EXT[part.mimeType]) || 'bin');
    }
    let candidate = name;
    let n = 2;
    while (used.has(candidate)) {
      candidate = name.replace(/(\.[^.]+)?$/, (m) => ' (' + n++ + ')' + (m || ''));
    }
    used.add(candidate);
    return candidate;
  }

  async function fetchAttachments(conv: ExportConversation, operation: ExportOperation): Promise<number> {
    const used = new Set<string>();
    let fetched = 0;
    for (const turn of conv.turns) {
      for (const part of turn.parts) {
        assertActive(operation);
        if (part.driveId && !part.dataBase64) {
          try {
            const res = await callMainWorld('__sl_driveDownload', { fileId: part.driveId }, 120000, operation);
            assertActive(operation);
            if (res?.ok && res.base64) {
              part.dataBase64 = res.base64;
              part.name = part.name || res.meta?.name || null;
              part.mimeType = res.effectiveMimeType || part.mimeType;
              part.exportedExtension = res.exportedExtension || null;
            }
          } catch (error) {
            if ((error as any)?.name === 'AbortError') throw error;
          }
        }
        if (part.dataBase64) {
          part.fileName = attachmentFileName(part, used);
          fetched++;
        }
      }
    }
    return fetched;
  }

  // Zero-dependency by design: ~60 lines instead of bundling JSZip. STORE is
  // fine for exports; most attachments (images, PDFs) barely compress anyway.

  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c;
    }
    return t;
  })();

  function crc32(bytes: Uint8Array): number {
    let c = -1;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }

  function base64ToBytes(b64: string): Uint8Array {
    const normalized = String(b64).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 ? '='.repeat(4 - (normalized.length % 4)) : '';
    const bin = atob(normalized + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  const textToBytes = (s: string): Uint8Array => new TextEncoder().encode(s);

  function makeZip(entries: ZipEntry[]): Blob { // entries: [{ name, data: Uint8Array }]
    const now = new Date();
    const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    const dosDate = (((Math.max(now.getFullYear(), 1980) - 1980) & 127) << 9) |
      (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    const chunks: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const entry of entries) {
      const nameBytes = textToBytes(entry.name);
      const crc = crc32(entry.data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 names
      local.setUint16(8, 0, true);      // STORE
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, entry.data.length, true);
      local.setUint32(22, entry.data.length, true);
      local.setUint16(26, nameBytes.length, true);
      chunks.push(new Uint8Array(local.buffer), nameBytes, entry.data);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true);
      cen.setUint16(12, dosTime, true);
      cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, entry.data.length, true);
      cen.setUint32(24, entry.data.length, true);
      cen.setUint16(28, nameBytes.length, true);
      cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), nameBytes);
      offset += 30 + nameBytes.length + entry.data.length;
    }
    const centralSize = central.reduce((n, c) => n + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...chunks, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/zip' });
  }


  function htmlEscape(s: unknown): string {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Small Markdown→HTML renderer: fences, headings, lists, paragraphs, and
  // inline code/bold/italic/links. Enough for a readable standalone page.
  function mdToHtml(text: unknown): string {
    const out: string[] = [];
    const lines = String(text).split('\n');
    let inCode = false;
    let para: string[] = [];
    const flushPara = () => {
      if (!para.length) return;
      out.push('<p>' + para.map(inlineHtml).join('<br>') + '</p>');
      para = [];
    };
    const inlineHtml = (line: string) => htmlEscape(line)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    for (const line of lines) {
      if (/^```/.test(line)) {
        if (inCode) { out.push('</code></pre>'); inCode = false; }
        else { flushPara(); out.push('<pre><code>'); inCode = true; }
        continue;
      }
      if (inCode) { out.push(htmlEscape(line)); continue; }
      const h = /^(#{1,4})\s+(.*)$/.exec(line);
      if (h) { flushPara(); out.push('<h' + (h[1].length + 1) + '>' + inlineHtml(h[2]) + '</h' + (h[1].length + 1) + '>'); continue; }
      if (/^\s*[-*]\s+/.test(line)) { flushPara(); out.push('<div class="li">' + inlineHtml(line.replace(/^\s*[-*]\s+/, '• ')) + '</div>'); continue; }
      if (!line.trim()) { flushPara(); continue; }
      para.push(line);
    }
    if (inCode) out.push('</code></pre>');
    flushPara();
    return out.join('\n');
  }

  const EXPORT_PRINT_CSS =
    ':root{--sl-export-page:#fff;--sl-export-text:#1b1b1f;--sl-export-muted:#555;--sl-export-divider:#ddd;' +
    '--sl-export-user:#f6f8ff;--sl-export-thought:#fdf6ec;--sl-export-thought-text:#554433;' +
    '--sl-export-code-block:#f4f4f4;--sl-export-code:#f0f0f0;--sl-export-font:system-ui,sans-serif;' +
    '--sl-export-space:1rem;--sl-export-radius:8px;--sl-export-radius-inline:4px}' +
    'body{font-family:var(--sl-export-font);max-width:820px;margin:calc(var(--sl-export-space)*2) auto;' +
    'padding:0 var(--sl-export-space);line-height:1.55;background:var(--sl-export-page);color:var(--sl-export-text);overflow-wrap:anywhere}' +
    '.meta{color:var(--sl-export-muted);font-size:.85em}section.turn{border-top:1px solid var(--sl-export-divider);padding:var(--sl-export-space) 0}' +
    'section.user{background:var(--sl-export-user);padding:var(--sl-export-space);border-radius:var(--sl-export-radius)}' +
    'section.thought{background:var(--sl-export-thought);color:var(--sl-export-thought-text);padding:var(--sl-export-space);border-radius:var(--sl-export-radius)}' +
    'pre{background:var(--sl-export-code-block);padding:calc(var(--sl-export-space)*.75);overflow:auto;border-radius:var(--sl-export-radius);white-space:pre-wrap}' +
    'code{background:var(--sl-export-code);padding:0 .25em;border-radius:var(--sl-export-radius-inline)}' +
    'pre code{background:none;padding:0}img{max-width:100%}.li{margin-left:var(--sl-export-space)}' +
    '.book-toc li{margin:.35rem 0}.book-toc a{color:#1a73e8;text-decoration:none}.book-toc a:hover{text-decoration:underline}' +
    '.book-conv{margin-top:2.5rem;padding-top:1.5rem;border-top:2px solid var(--sl-export-divider)}' +
    '@media print{' +
      'body{max-width:none;margin:0;padding:0;background:#fff;color:#000}' +
      '.print-hint{display:none!important}' +
      '.book-conv{break-before:page;page-break-before:always;margin-top:0;padding-top:0;border-top:0}' +
      'section.user,section.thought,pre{-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'section.turn,pre,img{break-inside:avoid;page-break-inside:avoid}' +
      'h1,h2,h3{break-after:avoid;page-break-after:avoid}' +
    '}';

  function renderConversationHtmlBody(conv: ExportConversation, headingTag = 'h1'): string[] {
    const body: string[] = [];
    body.push('<' + headingTag + '>' + htmlEscape(conv.title) + '</' + headingTag + '>');
    const meta: string[] = [];
    if (conv.config?.model) meta.push('Model: ' + htmlEscape(conv.config.model));
    if (conv.modifiedAt) meta.push('Last modified: ' + htmlEscape(fmtDate(conv.modifiedAt)));
    meta.push('Exported: ' + htmlEscape(fmtDate(conv.exportedAt)));
    body.push('<p class="meta">' + meta.join(' · ') + '</p>');
    if (conv.systemInstruction) {
      body.push('<h3>System instruction</h3>', mdToHtml(conv.systemInstruction));
    }
    for (const t of conv.turns) {
      const cls = t.role === 'user' ? 'user' : (t.isThought ? 'thought' : 'model');
      const label = t.role === 'user' ? 'User' : (t.isThought ? 'Model (reasoning)' : 'Model');
      body.push('<section class="turn ' + cls + '"><h3>' + label + '</h3>');
      const m = turnMetaLine(t);
      if (m) body.push('<p class="meta">' + htmlEscape(m) + '</p>');
      body.push(mdToHtml(t.text));
      for (const p of t.parts) {
        const safeMime = typeof p.mimeType === 'string' && /^image\/(?:png|jpeg|webp|gif)$/i.test(p.mimeType.trim())
          ? p.mimeType.trim() : null;
        const safeB64 = typeof p.dataBase64 === 'string' && /^[A-Za-z0-9+/=\s_-]+$/.test(p.dataBase64)
          ? p.dataBase64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/') : null;
        if (p.type === 'image' && safeMime && safeB64) {
          body.push('<p><img alt="' + htmlEscape(p.name || 'image') + '" src="data:' +
            htmlEscape(safeMime) + ';base64,' + htmlEscape(safeB64) + '"></p>');
        } else {
          body.push('<p class="meta">[Attachment: ' + htmlEscape(p.name || p.fileName || p.type) + ']</p>');
        }
      }
      body.push('</section>');
    }
    return body;
  }

  function formatHtml(conv: ExportConversation): string {
    return '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>' + htmlEscape(conv.title) + '</title><style>' + EXPORT_PRINT_CSS + '</style></head><body>' +
      renderConversationHtmlBody(conv, 'h1').join('\n') + '</body></html>';
  }

  function formatPrintableLibraryHtml(
    items: Array<{ title: string; modifiedAt: number | null; conv: ExportConversation }>,
    failures: Array<{ id: string; title: string; error: string }>,
    incremental: boolean
  ): string {
    const out: string[] = [
      '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<title>AI Studio Library</title><style>', EXPORT_PRINT_CSS, '</style></head><body>',
      '<header><h1>AI Studio library</h1>',
      '<p class="meta">Exported: ' + htmlEscape(fmtDate(Date.now())) +
        (incremental ? ' · incremental (changed conversations only)' : '') +
        ' · Conversations: ' + items.length +
        (failures.length ? ' · Failed: ' + failures.length : '') + '</p>',
      '<p class="meta print-hint">To save as PDF, press Ctrl+P (Cmd+P on macOS) and choose Save as PDF.</p>',
      '</header>',
      '<nav class="book-toc"><h2>Contents</h2><ol>'
    ];
    items.forEach((item, idx) => {
      out.push('<li><a href="#conv-' + (idx + 1) + '">' + htmlEscape(item.title) + '</a>' +
        (item.modifiedAt ? ' <span class="meta">— ' + htmlEscape(fmtDate(item.modifiedAt)) + '</span>' : '') + '</li>');
    });
    out.push('</ol></nav>');
    items.forEach((item, idx) => {
      out.push('<article class="book-conv" id="conv-' + (idx + 1) + '">');
      out.push(...renderConversationHtmlBody(item.conv, 'h2'));
      out.push('</article>');
    });
    if (failures.length) {
      out.push('<section class="book-conv"><h2>Failed exports</h2><ul>');
      for (const f of failures) {
        out.push('<li><strong>' + htmlEscape(f.title) + '</strong>: ' + htmlEscape(f.error) + '</li>');
      }
      out.push('</ul></section>');
    }
    out.push('</body></html>');
    return out.join('\n');
  }

  function formatObsidian(conv: ExportConversation, opts?: ExportOpts): string {
    const fm = ['---',
      'title: ' + JSON.stringify(conv.title),
      'date: ' + new Date(conv.exportedAt).toISOString(),
      conv.config?.model ? 'model: ' + conv.config.model : null,
      'source: ' + conv.url,
      'tags: [ai-studio]',
      '---', ''].filter(x => x !== null);
    const lines = fm.slice();
    if (conv.systemInstruction) {
      lines.push('## System instruction', '', conv.systemInstruction, '');
    }
    for (const t of conv.turns) {
      if (t.isThought) {
        lines.push('> [!note]- Reasoning');
        for (const l of t.text.split('\n')) lines.push('> ' + l);
        lines.push('');
      } else {
        lines.push(t.role === 'user' ? '## User' : '## Model', '');
        const meta = turnMetaLine(t);
        if (meta) lines.push('*' + meta + '*', '');
        lines.push(t.text, '');
      }
      for (const p of t.parts) {
        lines.push(p.fileName ? '![[' + p.fileName + ']]'
          : '*[Attachment: ' + (p.name || p.driveId || p.type) + ']*', '');
      }
    }
    return lines.join('\n');
  }

  function csvCell(v: unknown): string {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function formatCsv(conv: { title?: string; turns: ExportTurn[] }): string {
    const rows: Array<Array<string | number>> = [['conversation', 'role', 'is_thought', 'timestamp', 'token_count', 'text', 'attachments']];
    for (const t of conv.turns) {
      rows.push([
        t.conversation || conv.title || '', t.role, t.isThought ? 'true' : 'false',
        t.timestamp ? new Date(t.timestamp).toISOString() : '',
        t.tokenCount ?? '', t.text,
        t.parts.map(p => p.fileName || p.name || p.type).join('; '),
      ]);
    }
    return rows.map(r => r.map(csvCell).join(',')).join('\n');
  }

  function formatJsonl(conv: { title?: string; turns: ExportTurn[] }): string {
    return conv.turns.map(t => JSON.stringify({
      conversation: t.conversation || conv.title || '',
      role: t.role,
      isThought: t.isThought,
      timestamp: t.timestamp ? new Date(t.timestamp).toISOString() : null,
      tokenCount: t.tokenCount,
      text: t.text,
      attachments: t.parts.map(p => p.fileName || p.name || p.type),
    })).join('\n');
  }

  const FORMATTERS: Record<string, FormatterDef> = {
    md: { ext: 'md', mime: 'text/markdown', fn: formatMarkdown, label: 'Markdown', zip: true },
    txt: { ext: 'txt', mime: 'text/plain', fn: formatText, label: 'Text', zip: true },
    json: { ext: 'json', mime: 'application/json', fn: formatJson, label: 'JSON', zip: true },
    html: { ext: 'html', mime: 'text/html', fn: formatHtml, label: 'HTML' },
    obsidian: { ext: 'md', mime: 'text/markdown', fn: formatObsidian, label: 'Obsidian', zip: true },
    csv: { ext: 'csv', mime: 'text/csv', fn: formatCsv, label: 'CSV' },
    jsonl: { ext: 'jsonl', mime: 'application/json', fn: formatJsonl, label: 'JSONL' },
  };
  const LIBRARY_FORMATTERS: Record<string, FormatterDef> = Object.assign({}, FORMATTERS, {
    print: { ext: 'html', mime: 'text/html', fn: formatHtml, label: 'Printable HTML (PDF)' },
  });

  function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = el('<a></a>');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function downloadFile(content: string, filename: string, type: string) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = el('<a></a>');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function safeFileName(title: string): string {
    const base = (title || 'chat-export').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 80) || 'chat-export';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return base + ' - ' + stamp;
  }

  async function buildModel(operation: ExportOperation) {
    assertActive(operation);
    // 1. API path: full saved history, instant, any opened chat.
    const driveId = driveIdFromRoute(currentRoute());
    let apiError: string | null = null;
    if (driveId) {
      try {
        const res = await callMainWorld('__sl_fetchPrompt', { driveId }, FETCH_TIMEOUT_MS, operation);
        assertActive(operation);
        if (res?.ok && res.data) {
          const conv = decodeConversation(res.data);
          if (conv.turns.length) return { conv, apiError };
          apiError = 'The API returned no turns for this chat.';
        } else {
          apiError = res?.error || 'API request failed.';
        }
      } catch (err) {
        if ((err as any)?.name === 'AbortError') throw err;
        apiError = ((err as any) && (err as any).message) || String(err);
      }
    }
    // 2. Fallback: live network capture of the current session.
    const active = currentCapture();
    if (active) {
      const payload = typeof structuredClone === 'function'
        ? structuredClone(active.payload) : JSON.parse(JSON.stringify(active.payload));
      if (active.reply && Array.isArray(payload[1])) payload[1].push(active.reply);
      const conv = modelFromPayload(payload);
      if (conv && conv.turns.length) {
        return { conv, apiError: apiError ? 'API unavailable (' + apiError + ') — used live capture.' : null };
      }
    }
    return { conv: null, apiError };
  }

  // Library export + scheduled backups (phase 4).
  //
  // Library: ListPrompts pages the whole account library; each conversation
  // is fetched, formatted and filed under its own folder in one zip, with an
  // index.md and a manifest.json that names every failure (the run continues
  // past them on purpose). CSV/JSONL produce one combined dataset instead.
  //
  // Backups: background.js owns a chrome.alarms schedule and pings open AI
  // Studio tabs; the export itself runs here, incrementally — only prompts
  // whose modifiedAt changed since the last successful run are fetched.

  function decodePromptList(data: unknown) {
    if (!Array.isArray(data)) {
      throw new Error('Unexpected ListPrompts response format (expected array).');
    }
    if (data[0] != null && !Array.isArray(data[0])) {
      throw new Error('Unexpected ListPrompts response format (expected prompt list array).');
    }
    const items = arrOf(data[0]).map(entry => {
      const meta = at(entry, WIRE.PROMPT.METADATA);
      const kv: Record<string, any> = {};
      for (const pair of arrOf(at(meta, WIRE.METADATA.KEY_VALUES))) {
        if (Array.isArray(pair)) kv[pair[0]] = pair[1];
      }
      return {
        id: str(at(entry, WIRE.PROMPT.NAME)).replace(/^prompts\//, ''),
        title: str(at(meta, WIRE.METADATA.TITLE)) || 'Untitled Conversation',
        modifiedAt: epochMs(at(arrOf(at(meta, WIRE.METADATA.MODIFIED)), 0)),
        promptType: kv.promptType || null,
        hasImages: kv.hasImages === 'true',
      };
    }).filter(item => item.id);
    return { items, nextPageToken: str(at(data, 1)) || null };
  }

  const MAX_PROMPT_LIST_PAGES = 200;

  async function listAllPrompts(operation: ExportOperation): Promise<PromptListItem[]> {
    const all: PromptListItem[] = [];
    const seenTokens = new Set<string>();
    let token: string | null = null;
    let hitCap = false;
    for (let page = 0; page < MAX_PROMPT_LIST_PAGES; page++) { // 200 pages bounds a runaway token loop
      assertActive(operation);
      const res = await callMainWorld('__sl_listPrompts', { pageSize: 100, pageToken: token }, 20000, operation);
      assertActive(operation);
      if (!res?.ok) throw new Error(res?.error || 'Could not list the library.');
      const decoded = decodePromptList(res.data);
      all.push(...decoded.items);
      const nextToken = decoded.nextPageToken;
      if (!nextToken || !decoded.items.length) {
        token = null;
        break;
      }
      if (seenTokens.has(nextToken)) {
        window.StudioLab?.log?.('Library listing stopped: repeated pagination token detected.', 'warn');
        token = null;
        break;
      }
      seenTokens.add(nextToken);
      token = nextToken;
      if (page === MAX_PROMPT_LIST_PAGES - 1) hitCap = true;
    }
    if (hitCap && token) {
      window.StudioLab?.log?.('Library listing reached the 200-page safety limit; results may be truncated.', 'warn');
    }
    return all;
  }

  function uniqueFolder(title: string, used: Set<string>): string {
    let base = (title || 'Untitled Conversation')
      .replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 80) || 'Untitled Conversation';
    let candidate = base;
    let n = 2;
    while (used.has(candidate)) candidate = base + ' (' + n++ + ')';
    used.add(candidate);
    return candidate;
  }

  async function exportLibrary({
    fmt, opts, incremental, selectedIds, dateFromMs, dateToMs, onProgress, operation
  }: {
    fmt: FormatterDef;
    opts: ExportOpts;
    incremental: boolean;
    selectedIds?: Set<string> | null;
    dateFromMs?: number | null;
    dateToMs?: number | null;
    onProgress: ((done: number, total: number, title: string) => void) | null;
    operation: ExportOperation;
  }) {
    const allItems = await listAllPrompts(operation);
    assertActive(operation);
    const state = incremental ? (await store.get('sl_export_state', null)) : null;
    assertActive(operation);
    const known = state?.knownModified || {};
    const targets = allItems.filter(i => {
      if (selectedIds && !selectedIds.has(i.id)) return false;
      if (dateFromMs != null && (i.modifiedAt == null || i.modifiedAt < dateFromMs)) return false;
      if (dateToMs != null && (i.modifiedAt == null || i.modifiedAt > dateToMs)) return false;
      if (incremental && (i.id in known) && known[i.id] === i.modifiedAt) return false;
      return true;
    });

    // Single printable HTML book ready for Ctrl+P -> Save as PDF.
    if (fmt === LIBRARY_FORMATTERS.print) {
      const bookItems: Array<{ title: string; modifiedAt: number | null; conv: ExportConversation }> = [];
      const failures: Array<{ id: string; title: string; error: string }> = [];
      const exportedIds: string[] = [];
      let done = 0;
      for (const item of targets) {
        assertActive(operation);
        done++;
        onProgress?.(done, targets.length, item.title);
        try {
          const res = await callMainWorld('__sl_fetchPrompt', { driveId: item.id }, FETCH_TIMEOUT_MS, operation);
          assertActive(operation);
          if (!res?.ok) throw new Error(res?.error || 'fetch failed');
          const conv = applyOpts(decodeConversation(res.data), opts);
          if (opts.attachments) await fetchAttachments(conv, operation);
          assertActive(operation);
          bookItems.push({ title: item.title, modifiedAt: item.modifiedAt, conv });
          exportedIds.push(item.id);
        } catch (err) {
          if ((err as any)?.name === 'AbortError') throw err;
          failures.push({ id: item.id, title: item.title, error: ((err as any) && (err as any).message) || String(err) });
        }
      }
      return {
        flat: formatPrintableLibraryHtml(bookItems, failures, incremental),
        count: exportedIds.length,
        failures,
        allItems,
        changedOnly: incremental,
        exportedIds
      };
    }

    // Flat dataset formats: one file for the whole library, no folders/zip.
    if (fmt === FORMATTERS.csv || fmt === FORMATTERS.jsonl) {
      const combined: { turns: ExportTurn[] } = { turns: [] };
      const failures: Array<{ id: string; title: string; error: string }> = [];
      let done = 0;
      for (const item of targets) {
        assertActive(operation);
        done++;
        onProgress?.(done, targets.length, item.title);
        try {
          const res = await callMainWorld('__sl_fetchPrompt', { driveId: item.id }, FETCH_TIMEOUT_MS, operation);
          assertActive(operation);
          if (!res?.ok) throw new Error(res?.error || 'fetch failed');
          const conv = applyOpts(decodeConversation(res.data), opts);
          for (const t of conv.turns) {
            combined.turns.push(Object.assign({ conversation: item.title }, t));
          }
        } catch (err) {
          if ((err as any)?.name === 'AbortError') throw err;
          failures.push({ id: item.id, title: item.title, error: ((err as any) && (err as any).message) || String(err) });
        }
      }
      const failedIds = new Set(failures.map(f => f.id));
      return { flat: fmt.fn(combined, opts), count: targets.length - failures.length,
        failures, allItems, changedOnly: incremental,
        exportedIds: targets.filter(t => !failedIds.has(t.id)).map(t => t.id) };
    }

    const entries: ZipEntry[] = [];
    const manifestItems: Array<Record<string, any>> = [];
    const failures: Array<{ id: string; title: string; error: string }> = [];
    const usedFolders = new Set<string>();
    let done = 0;
    for (const item of targets) {
      assertActive(operation);
      done++;
      onProgress?.(done, targets.length, item.title);
      try {
        const res = await callMainWorld('__sl_fetchPrompt', { driveId: item.id }, FETCH_TIMEOUT_MS, operation);
        assertActive(operation);
        if (!res?.ok) throw new Error(res?.error || 'fetch failed');
        const conv = applyOpts(decodeConversation(res.data), opts);
        let attached = 0;
        if (opts.attachments && (fmt.zip || fmt === FORMATTERS.html)) attached = await fetchAttachments(conv, operation);
        assertActive(operation);
        const folder = uniqueFolder(item.title, usedFolders);
        entries.push({ name: folder + '/conversation.' + fmt.ext, data: textToBytes(fmt.fn(conv, opts)) });
        for (const t of conv.turns) {
          for (const p of t.parts) {
            if (p.fileName && p.dataBase64) {
              try {
                entries.push({ name: folder + '/attachments/' + p.fileName, data: base64ToBytes(p.dataBase64) });
              } catch (_) { /* skip corrupt attachment bytes rather than aborting export */ }
            }
          }
        }
        manifestItems.push({ id: item.id, title: item.title, folder,
          modifiedAt: item.modifiedAt, turns: conv.stats!.turnCount, attachments: attached, ok: true });
      } catch (err) {
        if ((err as any)?.name === 'AbortError') throw err;
        const message = ((err as any) && (err as any).message) || String(err);
        failures.push({ id: item.id, title: item.title, error: message });
        manifestItems.push({ id: item.id, title: item.title, ok: false, error: message });
      }
    }

    const indexLines = ['# AI Studio library', '',
      'Exported: ' + fmtDate(Date.now()) + (incremental ? ' · incremental (changed conversations only)' : ''),
      'Conversations: ' + manifestItems.filter(i => i.ok).length +
        (failures.length ? ' · Failed: ' + failures.length : ''), ''];
    for (const item of manifestItems) {
      if (item.ok) {
        indexLines.push('- [' + item.title + '](' +
          (item.folder + '/conversation.' + fmt.ext).replace(/ /g, '%20') + ')' +
          (item.modifiedAt ? ' — ' + fmtDate(item.modifiedAt) : ''));
      } else {
        indexLines.push('- ' + item.title + ' — FAILED: ' + item.error);
      }
    }
    const manifest = {
      exportedAt: new Date().toISOString(),
      incremental: !!incremental,
      format: fmt.ext,
      total: allItems.length,
      exported: manifestItems.filter(i => i.ok).length,
      failed: failures.length,
      items: manifestItems,
    };
    entries.unshift(
      { name: 'index.md', data: textToBytes(indexLines.join('\n')) },
      { name: 'manifest.json', data: textToBytes(JSON.stringify(manifest, null, 2)) }
    );
    if (fmt === FORMATTERS.html) {
      const idxHtml: string[] = [
        '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
        '<title>AI Studio Library</title><style>', EXPORT_PRINT_CSS, '</style></head><body>',
        '<h1>AI Studio library</h1>',
        '<p class="meta">Exported: ' + htmlEscape(fmtDate(Date.now())) +
          (incremental ? ' · incremental (changed conversations only)' : '') +
          ' · Conversations: ' + manifest.exported +
          (failures.length ? ' · Failed: ' + failures.length : '') + '</p><ul class="book-toc">'
      ];
      for (const item of manifestItems) {
        if (item.ok) {
          idxHtml.push('<li><a href="' + htmlEscape((item.folder + '/conversation.html').replace(/ /g, '%20')) + '">' +
            htmlEscape(item.title) + '</a>' +
            (item.modifiedAt ? ' <span class="meta">— ' + htmlEscape(fmtDate(item.modifiedAt)) + '</span>' : '') + '</li>');
        } else {
          idxHtml.push('<li>' + htmlEscape(item.title) + ' — FAILED: ' + htmlEscape(item.error) + '</li>');
        }
      }
      idxHtml.push('</ul></body></html>');
      entries.unshift({ name: 'index.html', data: textToBytes(idxHtml.join('\n')) });
    }
    return { blob: makeZip(entries), count: manifest.exported, failures, allItems,
      changedOnly: incremental,
      exportedIds: manifestItems.filter(i => i.ok).map(i => i.id) };
  }

  const BACKUP_KEY = 'sl_export_backup'; // { schedule: 'off'|'daily'|'weekly', format }
  const BACKUP_STATE_KEY = 'sl_export_state'; // { lastRunAt, lastOkAt, lastCount, knownModified, runningAt }

  async function runScheduledBackup() {
    const operation = beginExport(false);
    try {
      assertActive(operation);
      const backup = await store.get(BACKUP_KEY, null);
      assertActive(operation);
      if (!backup || !backup.schedule || backup.schedule === 'off') return { started: false };
      const prev = await store.get(BACKUP_STATE_KEY, null);
      assertActive(operation);
      if (prev?.runningAt && Date.now() - prev.runningAt < 30 * 60 * 1000) return { started: false };
      await store.set({ [BACKUP_STATE_KEY]: Object.assign({}, prev, { runningAt: Date.now() }) });
      assertActive(operation);
      const opts = await loadOpts();
      assertActive(operation);
      const fmt = LIBRARY_FORMATTERS[backup.format] || FORMATTERS.md;
      const result = await exportLibrary({ fmt, opts, incremental: true, onProgress: null, operation });
      assertActive(operation);
      if (typeof result.flat === 'string') {
        downloadFile(result.flat, 'ai-studio-library-backup.' + fmt.ext, fmt.mime);
      } else if (result.count > 0) {
        downloadBlob(result.blob!, 'ai-studio-library-backup - ' +
          new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.zip');
      }
      const exportedIds = new Set(result.exportedIds || []);
      const prevKnown = prev?.knownModified || {};
      const knownModified: Record<string, number | null> = {};
      for (const item of result.allItems) {
        if (exportedIds.has(item.id)) {
          knownModified[item.id] = item.modifiedAt;
        } else if (prevKnown[item.id] != null) {
          knownModified[item.id] = prevKnown[item.id];
        }
        // A conversation that failed and was never exported stays unknown
        // on purpose: the next backup retries it instead of believing it
        // is safely stored.
      }
      await store.set({ [BACKUP_STATE_KEY]: {
        lastRunAt: Date.now(), lastOkAt: Date.now(),
        lastCount: result.count, knownModified, runningAt: 0,
      } });
      window.StudioLab?.log?.('📦 Library backup done: ' + result.count + ' conversations.', 'info');
      return { started: true, count: result.count };
    } catch (err) {
      if ((err as any)?.name === 'AbortError') return { started: false };
      const prev2 = await store.get(BACKUP_STATE_KEY, null);
      await store.set({ [BACKUP_STATE_KEY]: Object.assign({}, prev2, { runningAt: 0, lastRunAt: Date.now() }) });
      return { started: true, error: ((err as any) && (err as any).message) || String(err) };
    } finally {
      operation.finish();
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    const onBackupMessage = (message: any, sender: any, sendResponse: (response?: any) => void) => {
      if (message?.action !== 'slRunBackup') return;
      runScheduledBackup().then(sendResponse).catch(() => sendResponse({ started: false }));
      return true;
    };
    chrome.runtime.onMessage.addListener(onBackupMessage);
    lifetime.add(() => chrome.runtime.onMessage.removeListener(onBackupMessage));
  }

  // Module UI — native settings-panel styling, nothing custom.

  function reasoningOptions(selected: string): string {
    const options = [
      ['separate', 'Separate section'],
      ['inline', 'Inline with answers'],
      ['exclude', 'Exclude'],
    ];
    return options.map(([value, label]) =>
      '<option value="' + value + '"' + (selected === value ? ' selected' : '') + '>' + label + '</option>').join('');
  }

  function checkboxRow(id: string, label: string, help: string, checked: boolean): string {
    return '<div class="sl-setting-row">' +
      '<div class="sl-setting-copy">' +
        '<label class="sl-setting-label" for="' + id + '">' + label + '</label>' +
        '<p class="sl-setting-help" id="' + id + '-help">' + help + '</p>' +
      '</div>' +
      '<div class="sl-setting-control"><span class="sl-setting-checkbox-hit">' +
        '<input type="checkbox" role="switch" class="sl-setting-checkbox" id="' + id + '"' +
        ' aria-describedby="' + id + '-help"' + (checked ? ' checked' : '') + '>' +
      '</span></div></div>';
  }

  window.StudioLab.registerModule({
    id: 'chat-export',
    group: 'export',
    order: 5,
    title: 'Chat Export',
    subtitle: 'Export full chat history, with attachments, in seven formats.',
    alwaysSelected: true,
    onRouteChange(currentContext: any, current: any, previous: any) {
      if (!current || !previous || current.key !== previous.key) {
        for (const controller of conversationOperations) controller.abort();
        conversationOperations.clear();
      }
      currentCapture();
    },
    dispose() { lifetime.dispose(); discardCapture(); },
    renderControls: () => `
      <div class="sl-setting-tool-fields" data-sl-search-item data-sl-search="Chat Export download markdown text json html obsidian csv jsonl history attachments">
        <div class="sl-export-row">
          <label class="sl-setting-label" for="sl-export-format">Conversation format</label>
          <div class="sl-setting-actions sl-export-actions">
            <select class="sl-setting-input" id="sl-export-format" aria-describedby="sl-export-help"></select>
            <button type="button" class="sl-settings-button primary" id="sl-export-conversation" aria-describedby="sl-export-help">Export conversation</button>
          </div>
        </div>
        <div class="sl-export-row sl-export-library-row">
          <label class="sl-setting-label" for="sl-export-lib-format">Library format</label>
          <div class="sl-setting-actions sl-export-actions">
            <select class="sl-setting-input" id="sl-export-lib-format"></select>
            <button type="button" class="sl-settings-button" id="sl-export-library">Export library</button>
          </div>
        </div>
        <details class="sl-setting-advanced sl-export-filter">
          <summary><span class="sl-setting-label">Select chats &amp; date filter</span><svg class="sl-setting-disclosure-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
          <div class="sl-setting-disclosure-content">
            ${checkboxRow('sl-export-incremental', 'Changed only (incremental)', 'Export only conversations added or modified since the last incremental backup.', false)}
            <div class="sl-setting-row">
              <div class="sl-setting-copy">
                <span class="sl-setting-label">Modified date range</span>
                <p class="sl-setting-help">Leave empty to include all dates.</p>
              </div>
              <div class="sl-setting-control sl-export-dates">
                <input type="date" class="sl-setting-input" id="sl-export-date-from" aria-label="From date">
                <input type="date" class="sl-setting-input" id="sl-export-date-to" aria-label="To date">
              </div>
            </div>
            <div class="sl-setting-row">
              <div class="sl-setting-copy">
                <span class="sl-setting-label">Specific conversations</span>
                <p class="sl-setting-help" id="sl-export-selection-count">All conversations will be exported.</p>
              </div>
              <div class="sl-setting-actions">
                <button type="button" class="sl-settings-button" id="sl-export-load-list">Load chat list</button>
                <button type="button" class="sl-settings-button" id="sl-export-select-all" hidden>Select all</button>
                <button type="button" class="sl-settings-button" id="sl-export-select-none" hidden>Clear</button>
              </div>
            </div>
            <div class="sl-export-chat-list" id="sl-export-chat-list" hidden></div>
          </div>
        </details>
        <details class="sl-setting-advanced sl-export-options">
          <summary><span class="sl-setting-label">Export options</span><svg class="sl-setting-disclosure-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
          <div class="sl-setting-disclosure-content">
            <div class="sl-setting-row">
              <div class="sl-setting-copy">
                <label class="sl-setting-label" for="sl-export-reasoning">Reasoning</label>
                <p class="sl-setting-help" id="sl-export-reasoning-help">How model thinking is exported.</p>
              </div>
              <div class="sl-setting-control">
                <select class="sl-setting-input" id="sl-export-reasoning" aria-describedby="sl-export-reasoning-help"></select>
              </div>
            </div>
            ${checkboxRow('sl-export-timestamps', 'Timestamps', 'Show per-message date and time.', true)}
            ${checkboxRow('sl-export-tokens', 'Token counts', 'Show per-message token counts when available.', false)}
            ${checkboxRow('sl-export-system', 'System instruction', 'Include the system instruction.', true)}
            ${checkboxRow('sl-export-config', 'Model settings', 'Include model, temperature, top-P/K and limits.', true)}
            ${checkboxRow('sl-export-attachments', 'Attachments', 'Download attached files at full quality into a zip.', true)}
            <div class="sl-setting-row">
              <div class="sl-setting-copy">
                <label class="sl-setting-label" for="sl-export-backup">Scheduled backups</label>
                <p class="sl-setting-help" id="sl-export-backup-help">Incremental library backup. Runs while an AI Studio tab is open.</p>
              </div>
              <div class="sl-setting-control">
                <select class="sl-setting-input" id="sl-export-backup" aria-describedby="sl-export-backup-help"></select>
              </div>
            </div>
          </div>
        </details>
        <p class="sl-setting-help sl-sr-only" id="sl-export-help">Downloads this conversation in the selected format.</p>
        <p class="sl-setting-help" id="sl-export-status" data-sl-export-status hidden></p>
      </div>
    `,
    bindControls: (modalEl: HTMLElement, ctx: any) => {
      const s = scope();
      const status = $('#sl-export-status', modalEl);
      const say = (message: string, isError?: boolean) => {
        if (s.disposed || lifetime.disposed) return;
        if (status) { status.textContent = message; status.hidden = false; }
        ctx?.announceSettings?.(message, !!isError);
      };

      // Options: load, render, persist.
      const reasoningSel = $('#sl-export-reasoning', modalEl);
      const optInputs = {
        timestamps: $('#sl-export-timestamps', modalEl),
        tokenCounts: $('#sl-export-tokens', modalEl),
        systemInstruction: $('#sl-export-system', modalEl),
        modelConfig: $('#sl-export-config', modalEl),
        attachments: $('#sl-export-attachments', modalEl),
      };
      let opts = Object.assign({}, DEFAULT_OPTS);
      const readUi = () => ({
        reasoning: reasoningSel ? reasoningSel.value : opts.reasoning,
        timestamps: optInputs.timestamps ? optInputs.timestamps.checked : opts.timestamps,
        tokenCounts: optInputs.tokenCounts ? optInputs.tokenCounts.checked : opts.tokenCounts,
        systemInstruction: optInputs.systemInstruction ? optInputs.systemInstruction.checked : opts.systemInstruction,
        modelConfig: optInputs.modelConfig ? optInputs.modelConfig.checked : opts.modelConfig,
        attachments: optInputs.attachments ? optInputs.attachments.checked : opts.attachments,
      });
      const paintUi = () => {
        if (reasoningSel) reasoningSel.innerHTML = reasoningOptions(opts.reasoning);
        for (const [key, input] of Object.entries(optInputs)) {
          if (input) input.checked = !!(opts as any)[key];
        }
      };
      loadOpts().then(saved => { opts = saved; paintUi(); });
      paintUi();
      const persist = () => {
        opts = readUi();
        store.set({ [OPTS_KEY]: opts }).catch(() => {});
      };
      if (reasoningSel) s.on(reasoningSel, 'change', persist);
      for (const input of Object.values(optInputs)) {
        if (input) s.on(input, 'change', persist);
      }

      let busy = false;
      async function runExport(kind: string) {
        if (busy) return;
        busy = true;
        const operation = beginExport(true);
        try {
          assertActive(operation);
          say('Preparing export…');
          const { conv, apiError } = await buildModel(operation);
          assertActive(operation);
          if (!conv) {
            say(apiError
              ? 'Nothing to export yet: ' + apiError
              : 'No chat history captured yet. Send a message in this chat, then try again.', true);
            return;
          }
          const current = readUi();
          const final = applyOpts(conv, current);
          const fmt = FORMATTERS[kind];
          let attached = 0;
          if (current.attachments && (fmt.zip || kind === 'html')) {
            say('Fetching attachments…');
            attached = await fetchAttachments(final, operation);
          }
          assertActive(operation);
          const sourceNote = final.source === 'api' ? 'full history' :
            'live capture' + (apiError ? ' (' + apiError + ')' : '');
          const hasFiles = attached > 0 &&
            final.turns.some(t => t.parts.some(p => p.fileName));
          if (fmt.zip && hasFiles) {
            const entries = [{ name: 'conversation.' + fmt.ext, data: textToBytes(fmt.fn(final, current)) }];
            for (const t of final.turns) {
              for (const p of t.parts) {
                if (p.fileName && p.dataBase64) {
                  entries.push({ name: 'attachments/' + p.fileName, data: base64ToBytes(p.dataBase64) });
                }
              }
            }
            downloadBlob(makeZip(entries), safeFileName(final.title) + '.zip');
            say(fmt.label + ' zip started — ' + final.stats!.turnCount + ' turns, ' +
              attached + ' attachments, ' + sourceNote + '.');
          } else {
            downloadFile(fmt.fn(final, current), safeFileName(final.title) + '.' + fmt.ext, fmt.mime);
            say(fmt.label + ' download started — ' + final.stats!.turnCount + ' turns, ' + sourceNote + '.');
          }
        } catch (err) {
          if ((err as any)?.name !== 'AbortError') say('The download could not start. Try again.', true);
        } finally {
          operation.finish();
          busy = false;
        }
      }

      const formatOptions = Object.entries(FORMATTERS)
        .map(([kind, format]) => '<option value="' + kind + '">' + format.label + '</option>').join('');
      const libraryFormatOptions = Object.entries(LIBRARY_FORMATTERS)
        .map(([kind, format]) => '<option value="' + kind + '">' + format.label + '</option>').join('');
      const formatSel = $('#sl-export-format', modalEl);
      const exportBtn = $('#sl-export-conversation', modalEl);
      if (formatSel) { formatSel.innerHTML = formatOptions; formatSel.value = 'md'; }
      if (exportBtn) s.on(exportBtn, 'click', (event: Event) => {
        event.stopPropagation();
        const kind = formatSel && Object.prototype.hasOwnProperty.call(FORMATTERS, formatSel.value) ? formatSel.value : 'md';
        runExport(kind);
      });

      // Library export + backup schedule.
      const libFormatSel = $('#sl-export-lib-format', modalEl);
      const libBtn = $('#sl-export-library', modalEl);
      const incrementalChk = $('#sl-export-incremental', modalEl) as HTMLInputElement | null;
      const dateFromInput = $('#sl-export-date-from', modalEl) as HTMLInputElement | null;
      const dateToInput = $('#sl-export-date-to', modalEl) as HTMLInputElement | null;
      const loadListBtn = $('#sl-export-load-list', modalEl) as HTMLButtonElement | null;
      const selectAllBtn = $('#sl-export-select-all', modalEl) as HTMLButtonElement | null;
      const selectNoneBtn = $('#sl-export-select-none', modalEl) as HTMLButtonElement | null;
      const chatListBox = $('#sl-export-chat-list', modalEl) as HTMLElement | null;
      const selectionCount = $('#sl-export-selection-count', modalEl) as HTMLElement | null;
      let loadedChats: PromptListItem[] | null = null;
      const selectedChatIds = new Set<string>();

      const updateSelectionCount = () => {
        if (!selectionCount) return;
        if (!loadedChats) { selectionCount.textContent = 'All conversations will be exported.'; return; }
        selectionCount.textContent = 'Selected: ' + selectedChatIds.size + ' / ' + loadedChats.length + ' conversations.';
      };

      const renderLoadedChats = () => {
        if (!chatListBox || !loadedChats) return;
        chatListBox.replaceChildren();
        for (const item of loadedChats) {
          const row = el('<label class="sl-export-chat-item"></label>');
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = selectedChatIds.has(item.id);
          cb.dataset.slExportId = item.id;
          cb.addEventListener('change', () => {
            if (cb.checked) selectedChatIds.add(item.id);
            else selectedChatIds.delete(item.id);
            updateSelectionCount();
          });
          const label = document.createElement('span');
          label.className = 'sl-export-chat-title';
          label.textContent = item.title;
          const date = document.createElement('span');
          date.className = 'sl-setting-help';
          date.textContent = item.modifiedAt ? fmtDate(item.modifiedAt) : '';
          row.append(cb, label, date);
          chatListBox.appendChild(row);
        }
        chatListBox.hidden = !loadedChats.length;
        if (selectAllBtn) selectAllBtn.hidden = !loadedChats.length;
        if (selectNoneBtn) selectNoneBtn.hidden = !loadedChats.length;
        updateSelectionCount();
      };

      if (loadListBtn) s.on(loadListBtn, 'click', async (event: Event) => {
        event.stopPropagation();
        if (libBusy || busy) return;
        const operation = beginExport(false);
        try {
          say('Loading conversation list…');
          const items = await listAllPrompts(operation);
          assertActive(operation);
          loadedChats = items;
          selectedChatIds.clear();
          for (const item of items) selectedChatIds.add(item.id);
          renderLoadedChats();
          say('Loaded ' + items.length + ' conversations.');
        } catch (err) {
          if ((err as any)?.name !== 'AbortError') say('Could not load conversation list: ' + (((err as any)?.message) || err), true);
        } finally {
          operation.finish();
        }
      });
      if (selectAllBtn) s.on(selectAllBtn, 'click', () => {
        if (!loadedChats) return;
        for (const item of loadedChats) selectedChatIds.add(item.id);
        renderLoadedChats();
      });
      if (selectNoneBtn) s.on(selectNoneBtn, 'click', () => {
        if (!loadedChats) return;
        selectedChatIds.clear();
        renderLoadedChats();
      });

      const parseDateStart = (raw: string | undefined): number | null => {
        if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
        const [y, m, d] = raw.split('-').map(Number);
        const ts = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
        return Number.isFinite(ts) ? ts : null;
      };
      const parseDateEnd = (raw: string | undefined): number | null => {
        if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
        const [y, m, d] = raw.split('-').map(Number);
        const ts = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
        return Number.isFinite(ts) ? ts : null;
      };
      const backupSel = $('#sl-export-backup', modalEl);
      const backupHelp = $('#sl-export-backup-help', modalEl);
      if (libFormatSel) {
        libFormatSel.innerHTML = libraryFormatOptions;
        libFormatSel.value = 'md';
      }
      const paintBackup = async () => {
        const backup = await store.get(BACKUP_KEY, null);
        const state = await store.get(BACKUP_STATE_KEY, null);
        if (backupSel) {
          backupSel.innerHTML = [['off', 'Off'], ['daily', 'Daily'], ['weekly', 'Weekly']]
            .map(([v, l]) => '<option value="' + v + '"' +
              ((backup?.schedule || 'off') === v ? ' selected' : '') + '>' + l + '</option>').join('');
        }
        if (libFormatSel && backup?.format) libFormatSel.value = backup.format;
        if (backupHelp && state?.lastOkAt) {
          backupHelp.textContent = 'Incremental library backup. Last backup: ' +
            fmtDate(state.lastOkAt) + ' (' + (state.lastCount || 0) + ' conversations). ' +
            'Runs while an AI Studio tab is open.';
        }
      };
      paintBackup();
      const saveBackupPrefs = () => {
        const prefs = { schedule: backupSel ? backupSel.value : 'off',
          format: libFormatSel ? libFormatSel.value : 'md' };
        store.set({ [BACKUP_KEY]: prefs }).catch(() => {});
        try { chrome.runtime.sendMessage({ action: 'slSyncBackupAlarm' }).catch(() => {}); } catch (_) {}
      };
      if (backupSel) s.on(backupSel, 'change', saveBackupPrefs);
      if (libFormatSel) s.on(libFormatSel, 'change', saveBackupPrefs);

      let libBusy = false;
      async function runLibrary() {
        if (libBusy || busy) return;
        if (loadedChats && selectedChatIds.size === 0) {
          say('Select at least one conversation to export.', true);
          return;
        }
        libBusy = true;
        const operation = beginExport(false);
        try {
          assertActive(operation);
          const current = readUi();
          const fmt = LIBRARY_FORMATTERS[libFormatSel ? libFormatSel.value : 'md'] || FORMATTERS.md;
          const incremental = !!(incrementalChk?.checked);
          const dateFromMs = parseDateStart(dateFromInput?.value);
          const dateToMs = parseDateEnd(dateToInput?.value);
          const selectedIds = loadedChats ? new Set(selectedChatIds) : null;
          say('Listing library…');
          const result = await exportLibrary({
            fmt, opts: current, incremental, selectedIds, dateFromMs, dateToMs, operation,
            onProgress: (done, total, title) =>
              say('Exporting library… ' + done + '/' + total + ' — ' + title),
          });
          assertActive(operation);
          if (incremental && result.count > 0) {
            const prev = await store.get(BACKUP_STATE_KEY, null);
            const exportedSet = new Set(result.exportedIds || []);
            const knownModified: Record<string, number | null> = Object.assign({}, prev?.knownModified || {});
            for (const item of result.allItems) {
              if (exportedSet.has(item.id)) knownModified[item.id] = item.modifiedAt;
            }
            await store.set({ [BACKUP_STATE_KEY]: {
              lastRunAt: Date.now(), lastOkAt: Date.now(), lastCount: result.count, knownModified, runningAt: 0
            } }).catch(() => {});
          }
          const failNote = result.failures.length
            ? ', ' + result.failures.length + ' failed (see manifest)' : '';
          if (incremental && result.count === 0 && !result.failures.length) {
            say('No new or modified conversations since the last incremental backup.');
            return;
          }
          if (typeof result.flat === 'string') {
            downloadFile(result.flat, 'ai-studio-library.' + fmt.ext, fmt.mime);
            say('Library ' + fmt.label + ' started — ' + result.count + ' conversations' + failNote + '.');
          } else {
            downloadBlob(result.blob!, 'ai-studio-library - ' +
              new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.zip');
            say('Library zip started — ' + result.count + ' conversations' + failNote + '.');
          }
        } catch (err) {
          if ((err as any)?.name !== 'AbortError') say('Library export failed: ' + (((err as any) && (err as any).message) || err), true);
        } finally {
          operation.finish();
          libBusy = false;
        }
      }
      if (libBtn) s.on(libBtn, 'click', (event: Event) => { event.stopPropagation(); runLibrary(); });
      return () => s.dispose();
    }
  });
})();
