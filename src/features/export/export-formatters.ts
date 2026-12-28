export interface ExportPart {
  type: 'image' | 'file';
  name: string | null;
  mimeType: string | null;
  driveId: string | null;
  dataBase64?: string | null;
  exportedExtension?: string | null;
  fileName?: string;
}

export interface ExportTurn {
  role: 'user' | 'model';
  isThought: boolean;
  text: string;
  parts: ExportPart[];
  tokenCount: number | null;
  timestamp: number | null;
  conversation?: string;
}

export interface ExportStats {
  turnCount: number;
  userTurns: number;
  modelTurns: number;
  thoughtTurns: number;
  totalTokens: number | null;
  attachments: number;
}

export interface ExportConfig {
  model: string | null;
  temperature: number | null;
  topP: number | null;
  topK: number | null;
  maxOutputTokens: number | null;
}

export interface ExportConversation {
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

export interface ExportOpts {
  reasoning: string;
  timestamps: boolean;
  tokenCounts: boolean;
  systemInstruction: boolean;
  modelConfig: boolean;
  attachments: boolean;
}

export interface FormatterDef {
  ext: string;
  mime: string;
  fn: (conv: any, opts?: any) => string;
  label: string;
  zip?: boolean;
}

// Formatters. Pure functions over the normalized model: adding a format is
// adding one function here plus one button below.

export function fmtDate(ms: number | null | undefined): string {
  if (!ms) return '';
  try { return new Date(ms).toLocaleString(); } catch (_) { return ''; }
}

export function turnMetaLine(t: ExportTurn): string {
  const bits = [];
  if (t.timestamp) bits.push(fmtDate(t.timestamp));
  if (typeof t.tokenCount === 'number') bits.push(t.tokenCount + ' tokens');
  return bits.length ? bits.join(' · ') : '';
}

export function mdEscape(text: unknown): string { return String(text); }

export function formatMarkdown(conv: ExportConversation, opts: ExportOpts): string {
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
export function mdAttachmentLine(p: ExportPart): string {
  if (p.fileName) {
    const target = 'attachments/' + p.fileName
      .replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
    return p.type === 'image'
      ? '![' + (p.name || 'image') + '](' + target + ')'
      : '[' + (p.name || p.fileName) + '](' + target + ')';
  }
  return '*[Attachment: ' + (p.name || p.driveId || p.type) + ']*';
}

export function formatText(conv: ExportConversation, opts?: ExportOpts): string {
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

export function formatJson(conv: ExportConversation): string {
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

export function htmlEscape(s: unknown): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Small Markdown→HTML renderer: fences, headings, lists, paragraphs, and
// inline code/bold/italic/links. Enough for a readable standalone page.
export function mdToHtml(text: unknown): string {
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

export const EXPORT_PRINT_CSS =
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

export function renderConversationHtmlBody(conv: ExportConversation, headingTag = 'h1'): string[] {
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

export function formatHtml(conv: ExportConversation): string {
  return '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + htmlEscape(conv.title) + '</title><style>' + EXPORT_PRINT_CSS + '</style></head><body>' +
    renderConversationHtmlBody(conv, 'h1').join('\n') + '</body></html>';
}

export function formatPrintableLibraryHtml(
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

export function formatObsidian(conv: ExportConversation, opts?: ExportOpts): string {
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

export function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function formatCsv(conv: { title?: string; turns: ExportTurn[] }): string {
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

export function formatJsonl(conv: { title?: string; turns: ExportTurn[] }): string {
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

export const FORMATTERS: Record<string, FormatterDef> = {
  md: { ext: 'md', mime: 'text/markdown', fn: formatMarkdown, label: 'Markdown', zip: true },
  txt: { ext: 'txt', mime: 'text/plain', fn: formatText, label: 'Text', zip: true },
  json: { ext: 'json', mime: 'application/json', fn: formatJson, label: 'JSON', zip: true },
  html: { ext: 'html', mime: 'text/html', fn: formatHtml, label: 'HTML' },
  obsidian: { ext: 'md', mime: 'text/markdown', fn: formatObsidian, label: 'Obsidian', zip: true },
  csv: { ext: 'csv', mime: 'text/csv', fn: formatCsv, label: 'CSV' },
  jsonl: { ext: 'jsonl', mime: 'application/json', fn: formatJsonl, label: 'JSONL' },
};
export const LIBRARY_FORMATTERS: Record<string, FormatterDef> = Object.assign({}, FORMATTERS, {
  print: { ext: 'html', mime: 'text/html', fn: formatHtml, label: 'Printable HTML (PDF)' },
});
