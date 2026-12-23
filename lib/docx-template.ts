// Humanize a Word file while keeping its original formatting.
//
// On upload the .docx is kept as-is. Only "body" paragraphs are sent to the
// humanizer (one per blank-line-separated block). Headings, titles, table
// cells, tables of contents, captions, fields, images, very short lines and
// everything after a "References"/"Bibliography" heading are left untouched.
// On download the humanized paragraphs are written back into the same
// paragraphs of the same file, so styles, numbering, tables, images, headers,
// footers and page layout all stay exactly as they were.
//
// Inside a rewritten paragraph the new text takes the formatting (font, size,
// colour, bold...) of the run that held most of the old text; mixed formatting
// inside one paragraph (e.g. a single bold word) cannot survive a rewrite.

import JSZip from 'jszip';
import { splitIntoSentences } from './text-utils';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const DOC_PATH = 'word/document.xml';
const MIN_WORDS = 8;
const SKIP_STYLE = /heading|title|subtitle|toc|caption|tableofcontents|bibliography|quote/i;
const STOP_HEADING = /^\s*(\d+[.)]?\s*)?(references|bibliography|works cited|citations)\s*$/i;

export interface DocxTemplate {
  fileName: string;
  bytes: ArrayBuffer;
  /** Original text of each paragraph sent to the humanizer, in order. */
  paragraphs: string[];
  /** The exact text placed in the input box (paragraphs joined by blank lines). */
  inputText: string;
  /** Uncollapsed text of each paragraph, character-aligned with the file (for sentence edits). */
  rawParagraphs: string[];
}

/** Replace characters [start, end) of eligible paragraph `paragraph` (raw text offsets). */
export interface SentenceEdit {
  paragraph: number;
  start: number;
  end: number;
  replacement: string;
}

interface TextSegment {
  /** w:t element holding this text, or null for a tab/break (counted as one space). */
  el: Element | null;
  /** The w:tab / w:br element when el is null. */
  marker: Element | null;
  start: number;
  text: string;
}

/** The paragraph's visible text pieces in order, with their offsets. */
function paragraphSegments(p: Element): TextSegment[] {
  const segs: TextSegment[] = [];
  let pos = 0;
  const walk = (el: Element) => {
    for (const c of Array.from(el.children)) {
      if (c.namespaceURI !== W_NS) continue;
      if (c.localName === 'del' || c.localName === 'pPr' || c.localName === 'rPr') continue;
      if (c.localName === 't') {
        const text = c.textContent || '';
        segs.push({ el: c, marker: null, start: pos, text });
        pos += text.length;
      } else if (c.localName === 'tab' || c.localName === 'br' || c.localName === 'cr') {
        segs.push({ el: null, marker: c, start: pos, text: ' ' });
        pos += 1;
      } else walk(c);
    }
  };
  walk(p);
  return segs;
}

function rawParagraphText(p: Element): string {
  return paragraphSegments(p).map((s) => s.text).join('');
}

/** Replace [start, end) of a paragraph's raw text, touching only the runs involved. */
function applyEditToParagraph(p: Element, start: number, end: number, replacement: string): void {
  const segs = paragraphSegments(p).filter((s) => s.start < end && s.start + s.text.length > start);
  let inserted = false;
  for (const seg of segs) {
    const from = Math.max(start, seg.start) - seg.start;
    const to = Math.min(end, seg.start + seg.text.length) - seg.start;
    if (!seg.el) {
      // A tab or line break inside the replaced range is dropped.
      seg.marker?.parentNode?.removeChild(seg.marker);
      continue;
    }
    const before = seg.text.slice(0, from);
    const after = seg.text.slice(to);
    seg.el.textContent = before + (inserted ? '' : replacement) + after;
    seg.el.setAttributeNS(XML_NS, 'xml:space', 'preserve');
    inserted = true;
  }
}

/** Write sentence-level edits into the original file; everything else is untouched. */
export async function buildDocxWithSentenceEdits(template: DocxTemplate, edits: SentenceEdit[]): Promise<Blob> {
  const { zip, doc } = await loadDocument(template.bytes);
  const targets = eligibleParagraphs(doc);
  if (targets.length !== template.rawParagraphs.length) {
    throw new Error('The document structure changed; please upload it again.');
  }
  // Apply from the end of each paragraph backwards so earlier offsets stay valid.
  const sorted = [...edits].sort((a, b) => a.paragraph - b.paragraph || b.start - a.start);
  for (const e of sorted) {
    const p = targets[e.paragraph];
    if (!p) continue;
    if (rawParagraphText(p).slice(e.start, e.end).length !== e.end - e.start) continue;
    applyEditToParagraph(p, e.start, e.end, e.replacement);
  }
  return serializeDocx(zip, doc);
}

async function serializeDocx(zip: JSZip, doc: Document): Promise<Blob> {
  const xml = new XMLSerializer().serializeToString(doc);
  zip.file(DOC_PATH, xml.startsWith('<?xml') ? xml : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml}`);
  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    compression: 'DEFLATE',
  });
}

function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

function wChildren(el: Element, local: string): Element[] {
  return Array.from(el.getElementsByTagNameNS(W_NS, local));
}

function hasAncestor(el: Element, local: string): boolean {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p.namespaceURI === W_NS && p.localName === local) return true;
  }
  return false;
}

function paragraphStyle(p: Element): string {
  const ppr = Array.from(p.children).find((c) => c.localName === 'pPr');
  const ps = ppr && Array.from(ppr.children).find((c) => c.localName === 'pStyle');
  return ps?.getAttributeNS(W_NS, 'val') || ps?.getAttribute('w:val') || '';
}

function isOutline(p: Element): boolean {
  const ppr = Array.from(p.children).find((c) => c.localName === 'pPr');
  return !!ppr && Array.from(ppr.children).some((c) => c.localName === 'outlineLvl');
}

/** Visible text of a paragraph, ignoring deleted (tracked) text. */
function paragraphText(p: Element): string {
  let out = '';
  const walk = (el: Element) => {
    for (const c of Array.from(el.children)) {
      if (c.namespaceURI !== W_NS) continue;
      if (c.localName === 'del' || c.localName === 'pPr' || c.localName === 'rPr') continue;
      if (c.localName === 't') out += c.textContent || '';
      else if (c.localName === 'tab') out += ' ';
      else if (c.localName === 'br' || c.localName === 'cr') out += ' ';
      else walk(c);
    }
  };
  walk(p);
  return out.replace(/\s+/g, ' ').trim();
}

/** Paragraph elements that should be humanized, in document order. */
function eligibleParagraphs(doc: Document): Element[] {
  const body = doc.getElementsByTagNameNS(W_NS, 'body')[0];
  if (!body) return [];
  const result: Element[] = [];
  for (const p of wChildren(body, 'p')) {
    const style = paragraphStyle(p);
    const text = paragraphText(p);
    const heading = SKIP_STYLE.test(style) || isOutline(p);
    if ((heading || wordCount(text) <= 4) && STOP_HEADING.test(text)) break; // references start
    if (heading) continue;
    if (hasAncestor(p, 'tbl') || hasAncestor(p, 'sdt') || hasAncestor(p, 'txbxContent')) continue;
    if (wChildren(p, 'fldChar').length || wChildren(p, 'instrText').length || wChildren(p, 'fldSimple').length) continue;
    if (wChildren(p, 'drawing').length || wChildren(p, 'pict').length || wChildren(p, 'object').length) continue;
    if (wChildren(p, 'oMath').length) continue;
    if (wordCount(text) < MIN_WORDS) continue;
    result.push(p);
  }
  return result;
}

async function loadDocument(bytes: ArrayBuffer): Promise<{ zip: JSZip; doc: Document }> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file(DOC_PATH)?.async('string');
  if (!xml) throw new Error('This file is not a valid Word document (word/document.xml missing).');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Could not read the Word document.');
  return { zip, doc };
}

/** Read a .docx and pick out the paragraphs to humanize. */
export async function createDocxTemplate(file: File): Promise<DocxTemplate> {
  const bytes = await file.arrayBuffer();
  const { doc } = await loadDocument(bytes);
  const els = eligibleParagraphs(doc);
  const paragraphs = els.map(paragraphText);
  if (!paragraphs.length) throw new Error('No body paragraphs found to humanize in this document.');
  return { fileName: file.name, bytes, paragraphs, inputText: paragraphs.join('\n\n'), rawParagraphs: els.map(rawParagraphText) };
}

// ------------------------------------------------------------ alignment

function cleanOutputParagraph(s: string): string {
  return s
    .replace(/^\s*#{1,6}\s+/, '') // markdown heading
    .replace(/\*\*(.+?)\*\*/g, '$1') // **bold**
    .replace(/(^|\s)\*(\S.*?\S)\*(?=\s|$)/g, '$1$2') // *italic*
    .replace(/\s+/g, ' ')
    .trim();
}

function words(s: string): Set<string> {
  return new Set(s.toLowerCase().match(/[a-z0-9À-￿]+/g) || []);
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / Math.min(a.size, b.size);
}

/**
 * Map each original paragraph to its humanized version. Same count: one to
 * one. Otherwise an order-preserving best-overlap alignment is used; an
 * original paragraph with no match keeps its original text, and extra
 * output paragraphs are appended to the preceding matched one.
 */
export function alignParagraphs(original: string[], humanized: string): { texts: string[]; matched: number } {
  const out = humanized.split(/\n\s*\n/).map(cleanOutputParagraph).filter(Boolean);
  if (out.length === original.length) return { texts: out, matched: out.length };
  // Fewer output paragraphs than originals: the model merged (or dropped)
  // paragraphs, often returning the whole document as one block. Matching
  // whole paragraphs would then pour everything into a single original
  // paragraph and leave the rest unchanged, so align sentence by sentence.
  if (out.length < original.length) return alignBySentence(original, humanized);

  const A = original.map(words);
  const B = out.map(words);
  const n = A.length;
  const m = B.length;
  // dp[i][j]: best score aligning original[0..i) with out[0..j)
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sim = similarity(A[i - 1], B[j - 1]);
      dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1] + (sim >= 0.2 ? sim : -1));
    }
  }
  const pairOf: number[] = new Array(n).fill(-1);
  for (let i = n, j = m; i > 0 && j > 0;) {
    const sim = similarity(A[i - 1], B[j - 1]);
    if (sim >= 0.2 && dp[i][j] === dp[i - 1][j - 1] + sim) { pairOf[i - 1] = j - 1; i--; j--; }
    else if (dp[i][j] === dp[i - 1][j]) i--;
    else j--;
  }

  const texts = original.slice();
  let matched = 0;
  let lastOrig = -1;
  const usedOut = new Set<number>();
  for (let i = 0; i < n; i++) {
    if (pairOf[i] >= 0) { texts[i] = out[pairOf[i]]; usedOut.add(pairOf[i]); matched++; lastOrig = i; }
  }
  // Attach unmatched output paragraphs to the nearest earlier matched original.
  for (let j = 0; j < m; j++) {
    if (usedOut.has(j)) continue;
    let target = -1;
    for (let i = 0; i < n; i++) if (pairOf[i] >= 0 && pairOf[i] < j) target = i;
    if (target < 0) target = lastOrig;
    if (target >= 0) texts[target] = `${texts[target]} ${out[j]}`;
  }
  return { texts, matched };
}

/**
 * Split the humanized text into sentences and give each one, in order, to
 * the original paragraph it overlaps most. Paragraphs that receive no
 * sentence keep their original text.
 */
function alignBySentence(original: string[], humanized: string): { texts: string[]; matched: number } {
  const sentences = humanized
    .split(/\n+/)
    .map(cleanOutputParagraph)
    .filter(Boolean)
    .flatMap((line) => splitIntoSentences(line).map((s) => s.trim()).filter(Boolean));
  const n = original.length;
  const m = sentences.length;
  if (!m || !n) return { texts: original.slice(), matched: 0 };

  const A = original.map(words);
  const B = sentences.map(words);
  const STAY = 0.05; // small preference for keeping a sentence with the previous one's paragraph

  // f[j][i]: best total similarity with sentence j assigned to paragraph i,
  // assignments non-decreasing in i. back[j][i]: paragraph of sentence j-1.
  const f: number[][] = Array.from({ length: m }, () => new Array(n).fill(-Infinity));
  const back: number[][] = Array.from({ length: m }, () => new Array(n).fill(-1));
  for (let i = 0; i < n; i++) f[0][i] = similarity(B[0], A[i]);
  for (let j = 1; j < m; j++) {
    let bestPrev = -Infinity;
    let bestPrevIdx = -1;
    for (let i = 0; i < n; i++) {
      if (f[j - 1][i] > bestPrev) { bestPrev = f[j - 1][i]; bestPrevIdx = i; }
      const stay = f[j - 1][i] + STAY;
      const [prevScore, prevIdx] = stay >= bestPrev ? [stay, i] : [bestPrev, bestPrevIdx];
      f[j][i] = similarity(B[j], A[i]) + prevScore;
      back[j][i] = prevIdx;
    }
  }

  let i = 0;
  for (let k = 1; k < n; k++) if (f[m - 1][k] > f[m - 1][i]) i = k;
  const assigned: number[] = new Array(m);
  for (let j = m - 1; j >= 0; j--) { assigned[j] = i; i = back[j][i]; }

  const groups: string[][] = Array.from({ length: n }, () => []);
  sentences.forEach((s, j) => groups[assigned[j]].push(s));
  let matched = 0;
  const texts = original.map((orig, k) => {
    if (!groups[k].length) return orig;
    matched++;
    return groups[k].join(' ');
  });
  return { texts, matched };
}

// ------------------------------------------------------------ writing

function textRuns(p: Element): Element[] {
  // Runs that hold text, excluding deleted (tracked) text.
  return wChildren(p, 'r').filter((r) => !hasAncestor(r, 'del') && wChildren(r, 't').length > 0);
}

function setParagraphText(p: Element, text: string): void {
  const runs = textRuns(p);
  if (!runs.length) return;
  // Formatting donor: the run that held the most text.
  const donor = runs.reduce((best, r) =>
    (r.textContent || '').length > (best.textContent || '').length ? r : best, runs[0]);

  for (const r of runs) {
    for (const c of Array.from(r.children)) {
      if (c.namespaceURI === W_NS && (c.localName === 't' || c.localName === 'tab' || c.localName === 'br' || c.localName === 'cr')) {
        r.removeChild(c);
      }
    }
    // Drop runs left with nothing but formatting.
    if (r !== donor && Array.from(r.children).every((c) => c.localName === 'rPr')) r.parentNode?.removeChild(r);
  }
  const t = p.ownerDocument.createElementNS(W_NS, 'w:t');
  t.setAttributeNS(XML_NS, 'xml:space', 'preserve');
  t.textContent = text;
  donor.appendChild(t);
}

/**
 * Build the humanized .docx: the original file with the humanized text
 * written into the same paragraphs. Returns the file and how many
 * paragraphs were replaced.
 */
export async function buildHumanizedDocx(
  template: DocxTemplate,
  humanizedText: string,
): Promise<{ blob: Blob; replaced: number; total: number }> {
  const { zip, doc } = await loadDocument(template.bytes);
  const targets = eligibleParagraphs(doc);
  if (targets.length !== template.paragraphs.length) {
    throw new Error('The document structure changed; please upload it again.');
  }
  const { texts } = alignParagraphs(template.paragraphs, humanizedText);
  let replaced = 0;
  targets.forEach((p, i) => {
    const next = texts[i];
    if (next && next !== template.paragraphs[i]) { setParagraphText(p, next); replaced++; }
  });
  const blob = await serializeDocx(zip, doc);
  return { blob, replaced, total: targets.length };
}

export function humanizedFileName(original: string): string {
  const base = original.replace(/\.docx$/i, '') || 'document';
  return `${base} (humanized).docx`;
}
