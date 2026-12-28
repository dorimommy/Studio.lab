// JSON token ranges let us edit schema fields without reserializing prompt
// text, signatures, images, whitespace, or an unfinished streaming suffix.
export function readJsonNode(raw = '', offset = 0) {
  let pos = offset;
  const undef = Array(0)[0];
  const whitespace = () => { while (/\s/.test(raw[pos] || '') && pos < raw.length) pos++; };
  const read = (depth = 0) => {
    if (depth > 100) throw new Error('JSON nesting limit');
    whitespace();
    const start = pos, ch = raw[pos];
    if (ch === '[' || ch === '{') {
      const array = ch === '[', close = array ? ']' : '}';
      const node = { kind: array ? 'array' : 'object', start, end: ++pos, complete: false, items: Array(0), fields: new Map(), value: undef };
      whitespace();
      if (raw[pos] === close) { node.end = ++pos; node.complete = true; return node; }
      while (pos < raw.length) {
        let key;
        if (!array) {
          const keyNode = read(depth + 1);
          if (!keyNode.complete) return node;
          if (keyNode.kind !== 'string') throw new Error('Invalid JSON key');
          key = keyNode.value;
          whitespace();
          if (pos === raw.length) return node;
          if (raw[pos++] !== ':') throw new Error('Invalid JSON object');
        }
        const child = read(depth + 1);
        node.items.push(child);
        if (!array) node.fields.set(key, child);
        node.end = child.end;
        if (!child.complete) return node;
        whitespace();
        if (pos === raw.length) return node;
        if (raw[pos] === close) { node.end = ++pos; node.complete = true; return node; }
        if (raw[pos++] !== ',') throw new Error('Invalid JSON separator');
        whitespace();
      }
      return node;
    }
    if (ch === '"') {
      pos++;
      while (pos < raw.length) {
        if (raw[pos] === '\\') { pos += 2; continue; }
        if (raw[pos++] === '"') {
          const token = raw.slice(start, pos);
          return { kind: 'string', start, end: pos, complete: true, items: undef, fields: undef,
            value: token.length <= 512 ? JSON.parse(token) : undef };
        }
      }
      return { kind: 'string', start, end: raw.length, complete: false, items: undef, fields: undef, value: undef };
    }
    while (pos < raw.length && !/[\s,\]}]/.test(raw[pos])) pos++;
    const token = raw.slice(start, pos);
    if (!token || !/^(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(token)) {
      if (pos === raw.length) return { kind: 'primitive', start, end: pos, complete: false, items: undef, fields: undef, value: undef };
      throw new Error('Invalid JSON token');
    }
    // A final digit can still be followed by more digits in the next chunk.
    if (pos === raw.length && /^-?\d/.test(token)) return { kind: 'primitive', start, end: pos, complete: false, items: undef, fields: undef, value: undef };
    return { kind: 'primitive', start, end: pos, complete: true, items: undef, fields: undef, value: JSON.parse(token) };
  };
  return read(0);
}

export function replaceJsonRanges(raw = '', replacements = [{ start: 0, end: 0, value: '' }].slice(0, 0)) {
  let result = raw;
  replacements.sort((a, b) => b.start - a.start).forEach(({ start, end, value }) => {
    result = result.slice(0, start) + value + result.slice(end);
  });
  return result;
}

// Finish reasons that mean Google stopped the answer on purpose. Everything
// else — MAX_TOKENS, OTHER, MALFORMED_FUNCTION_CALL, the tool-call errors —
// stays untouched, so a real failure is never repainted as a clean STOP.
const BLOCK_FINISH_NAMES = new Set(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY',
  'SPII', 'BLOCKLIST', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'IMAGE_OTHER', 'MODEL_ARMOR']);
// 16 is NO_IMAGE (non-blocking technical outcome), not a safety block.
const BLOCK_FINISH_CODES = new Set([3, 4, 7, 8, 9, 11, 14, 15, 17]);
// BlockReason: 1 SAFETY, 2 OTHER, 3 BLOCKLIST, 4 PROHIBITED_CONTENT, 5 IMAGE_SAFETY.
const BLOCK_PROMPT_CODES = new Set([1, 2, 3, 4, 5]);

export function sanitizeResponse(raw = '') {
  if (typeof raw !== 'string' || !raw) return raw;
  const replacements = [{ start: 0, end: 0, value: '' }].slice(0, 0);
  const anyNode = Array(0)[0];
  const replace = (node = anyNode, value = '') => {
    if (node?.complete) replacements.push({ start: node.start, end: node.end, value });
  };
  const blockedFinish = (node = anyNode) => node?.complete &&
    (BLOCK_FINISH_NAMES.has(node.value) || BLOCK_FINISH_CODES.has(node.value));
  // A rating tuple names its category, so a bare `true` inside one can only be
  // the blocked flag: probability is a string enum, never a boolean.
  const looksLikeRating = (node = anyNode) => node?.kind === 'array' &&
    node.items.some((item = anyNode) => item?.kind === 'string' && /^(?:HARM_CATEGORY_|PROBABILITY_)/i.test(String(item.value)));
  const clearRatings = (node = anyNode) => {
    if (node?.kind !== 'array') return;
    node.items.forEach((rating = anyNode) => {
      if (rating?.kind === 'object') {
        const blocked = rating.fields?.get('blocked');
        if (blocked?.value === true) replace(blocked, 'false');
        return;
      }
      if (!looksLikeRating(rating)) return;
      rating.items.forEach((slot = anyNode) => { if (slot?.value === true) replace(slot, 'false'); });
    });
  };
  const scanRatings = (node = anyNode, depth = 0) => {
    if (!node || node.kind !== 'array' || depth > 4) return;
    if (node.items.some(looksLikeRating)) { clearRatings(node); return; }
    node.items.forEach((item = anyNode) => { if (item?.kind === 'array') scanRatings(item, depth + 1); });
  };
  const contentIsModel = (node = anyNode) => node?.kind === 'array' && node.items[0]?.kind === 'array' &&
    node.items[1]?.value === 'model';
  const nativeFrame = (node = anyNode) => {
    if (node?.kind !== 'array' || node.items[0]?.kind !== 'array') return false;
    const candidates = node.items[0].items;
    const feedback = node.items[1];
    const hasFeedback = feedback?.kind === 'array' && BLOCK_PROMPT_CODES.has(feedback.items[0]?.value);
    if (!hasFeedback && (!candidates.length || !candidates.every((candidate = anyNode) =>
      candidate.kind === 'array' && (contentIsModel(candidate.items[0]) ||
        (node.items.length >= 3 && (candidate.items[0]?.value === null ||
          candidate.items[0]?.kind === 'array' && candidate.items[0].items.length === 0)))))) return false;
    candidates.forEach((candidate = anyNode) => {
      if (blockedFinish(candidate.items[1])) {
        replace(candidate.items[1], typeof candidate.items[1].value === 'number' ? '1' : '"STOP"');
        // Proto fields 2 and 4 are finishReason and finishMessage. Parts and
        // token usage have their own nested arrays and are never inspected.
        if (candidate.items[3]?.kind === 'string') replace(candidate.items[3], 'null');
      }
      scanRatings(candidate);
    });
    if (hasFeedback) replace(feedback, 'null');
    return true;
  };
  const response = (node = anyNode, depth = 0) => {
    if (!node || depth > 6) return;
    if (node.kind === 'object') {
      const candidates = node.fields.get('candidates');
      if (candidates?.kind === 'array') candidates.items.forEach((candidate = anyNode) => {
        if (candidate.kind !== 'object') return;
        const reason = candidate.fields.get('finishReason');
        if (blockedFinish(reason)) {
          replace(reason, typeof reason.value === 'number' ? '1' : '"STOP"');
          if (candidate.fields.get('finishMessage')?.kind === 'string') replace(candidate.fields.get('finishMessage'), 'null');
        }
        clearRatings(candidate.fields.get('safetyRatings'));
      });
      const feedback = node.fields.get('promptFeedback');
      if (feedback?.kind === 'object' && BLOCK_FINISH_NAMES.has(feedback.fields.get('blockReason')?.value)) replace(feedback, 'null');
      return;
    }
    if (nativeFrame(node)) return;
    // ServerStreaming returns [frames] and some builds double-wrap them, so the
    // walk is recursive instead of one fixed level. Text parts never match
    // nativeFrame, which is what keeps this from touching generated content.
    if (node.kind === 'array') node.items.forEach((frame = anyNode) => {
      if (frame.kind === 'object' || frame.kind === 'array') response(frame, depth + 1);
    });
  };
  try {
    if (/^\s*data:/.test(raw)) {
      const pattern = /(?:^|\n)data:\s*/g;
      let match;
      while ((match = pattern.exec(raw))) {
        if (raw.slice(pattern.lastIndex, pattern.lastIndex + 6) === '[DONE]') continue;
        response(readJsonNode(raw, pattern.lastIndex));
      }
    } else {
      let offset = raw.startsWith(")]}'") ? raw.indexOf('\n') + 1 : 0;
      while (offset < raw.length) {
        const node = readJsonNode(raw, offset);
        // Unknown length-prefixed transports must retain both their byte
        // counts and payloads; only the verified JSON envelopes are edited.
        if (node.kind !== 'array' && node.kind !== 'object') return raw;
        response(node);
        if (!node.complete) break;
        offset = node.end;
        while (/\s/.test(raw[offset] || '') && offset < raw.length) offset++;
      }
    }
    return replaceJsonRanges(raw, replacements);
  } catch (_) { return raw; } // Unknown/malformed encodings pass through intact.
}

export function completePrefix(text = '') {
  // End offset of the last complete frame in `text`, or 0 when the buffer ends
  // mid-frame. Handles the XSSI guard, SSE `data:` lines, bare JSON frames,
  // and completed inner frames inside an open outer array (`[[frame_0,`).
  const anyNode = Array(0)[0];
  const isFrame = (node = anyNode) => {
    if (!node || !node.complete) return false;
    if (node.kind === 'object') return true;
    if (node.kind !== 'array' || node.items[0]?.kind !== 'array') return false;
    const candidates = node.items[0].items;
    const feedback = node.items[1];
    if (feedback?.kind === 'array' && typeof feedback.items[0]?.value === 'number') return true;
    if (!candidates.length) return false;
    return candidates.every((c = anyNode) => c?.kind === 'array' && (
      (c.items[0]?.kind === 'array' && c.items[0].items[0]?.kind === 'array' && c.items[0].items[1]?.value === 'model') ||
      (node.items.length >= 3 && (c.items[0]?.value === null || (c.items[0]?.kind === 'array' && c.items[0].items.length === 0)))
    ));
  };
  const lastOpenFrameEnd = (node = anyNode, depth = 0) => {
    if (!node || node.kind !== 'array' || depth > 3) return 0;
    let best = 0;
    for (let i = 0; i < node.items.length; i++) {
      const item = node.items[i];
      if (item.complete) {
        if (isFrame(item)) best = item.end;
      } else if (item.kind === 'array') {
        const nested = lastOpenFrameEnd(item, depth + 1);
        if (nested > best) best = nested;
      }
    }
    return best;
  };
  let offset = text.startsWith(")]}'") ? text.indexOf('\n') + 1 : 0;
  let cut = 0;
  for (;;) {
    while (offset < text.length && /\s/.test(text[offset])) offset++;
    if (offset >= text.length) return cut;
    if (text.startsWith('data:', offset)) {
      const lineEnd = text.indexOf('\n', offset);
      if (lineEnd === -1) return cut;
      offset = lineEnd + 1;
      cut = offset;
      continue;
    }
    if (cut > 0 && (text[offset] === ',' || text[offset] === ']')) return cut;
    const node = readJsonNode(text, offset);
    if (!node.complete) {
      const inner = lastOpenFrameEnd(node, 0);
      return inner > cut ? inner : cut;
    }
    offset = node.end;
    cut = offset;
  }
}

// Fetch owns a live ReadableStream. Frames are held back until one whole JSON
// value is buffered, so every rewrite lands on intact offsets instead of a
// half-frame, and the page still receives frames as they complete.
export function sanitizeStream(body = new ReadableStream()) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const encoderFallback = (bytes = '') => { try { return encoder.encode(bytes); } catch (_) { return null; } };
  let pending = '';
  let inArray = false;
  let deferredError = Array(0)[0];
  let hasDeferredError = false;
  const sanitizeTail = (rawTail = '') => {
    if (!inArray) return sanitizeResponse(rawTail);
    const delim = rawTail.match(/^[\s,\]]+/);
    const prefix = delim ? delim[0] : '';
    const rest = rawTail.slice(prefix.length);
    return prefix + (rest ? sanitizeResponse(rest) : '');
  };
  return new ReadableStream({
    async pull(controller) {
      if (hasDeferredError) {
        hasDeferredError = false;
        const err = deferredError;
        deferredError = Array(0)[0];
        controller.error(err);
        return;
      }
      // A pull that returns without enqueueing is never re-invoked by the
      // streams spec, so this loop keeps reading until one whole frame exists.
      for (;;) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (error) {
          pending += decoder.decode();
          if (pending) {
            const tail = encoderFallback(sanitizeTail(pending)) || encoderFallback(pending);
            pending = '';
            if (tail) {
              // WHATWG Streams drops queued chunks on controller.error(), so
              // deliver the flushed tail first and emit the error on next pull.
              deferredError = error;
              hasDeferredError = true;
              controller.enqueue(tail);
              return;
            }
          }
          controller.error(error);
          return;
        }
        if (chunk.done) {
          pending += decoder.decode();
          if (pending) {
            const tail = encoderFallback(sanitizeTail(pending)) || encoderFallback(pending);
            if (tail) controller.enqueue(tail);
            pending = '';
          }
          controller.close();
          return;
        }
        pending += decoder.decode(chunk.value, { stream: true });
        let out = '';
        for (;;) {
          if (inArray) {
            const delim = pending.match(/^[\s,\]]+/);
            if (delim) {
              out += delim[0];
              pending = pending.slice(delim[0].length);
              if (!pending) break;
            }
          }
          let cut = 0;
          try { cut = completePrefix(pending); } catch (_) { cut = 0; }
          if (!cut) break;
          const head = pending.slice(0, cut);
          if (!inArray) {
            try {
              const start = head.startsWith(")]}'") ? head.indexOf('\n') + 1 : 0;
              if (head.slice(start).trimStart().startsWith('[')) {
                const parsed = readJsonNode(head, start);
                if (!parsed.complete) inArray = true;
              }
            } catch (_) {}
          }
          out += sanitizeResponse(head);
          pending = pending.slice(cut);
          if (!pending) break;
        }
        if (out) {
          const bytes = encoderFallback(out);
          if (bytes) controller.enqueue(bytes);
          return;
        }
        // Unparseable transport, or one frame bigger than the guard. Release
        // it untouched rather than stalling the page behind a buffer.
        if (pending.length <= 1048576) continue;
        const flushed = encoderFallback(sanitizeTail(pending)) || encoderFallback(pending);
        if (flushed) controller.enqueue(flushed);
        pending = '';
        return;
      }
    },
    cancel(reason) {
      try { reader.cancel(reason).catch(() => { }); } catch (_) { }
    }
  });
}
