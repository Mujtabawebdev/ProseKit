// Document-level AI detection for long texts.
//
// The calibrated detector (`detectAI`) was trained on 40-800 word texts, so a
// single score for a 4,000-word document is unreliable: one AI-heavy section
// gets averaged away, or a long human document drifts towards "AI". Instead we
// split the document into chunks of roughly 150-300 words on paragraph
// boundaries, score every chunk on its own, and report the share of words in
// chunks judged AI (the "X% of the document is likely AI" figure that
// commercial detectors show), plus which chunks were flagged.
//
// Pure and client-safe: no server imports.

import { detectAI } from './detector';
import { splitSentenceSpans } from './sentence-spans';
import type { DetectionResult } from './types';

/** Must match `detectSchema` in lib/validation.ts (kept in sync by a unit test). */
export const DETECT_API_MAX_CHARS = 20_000;

/** Texts shorter than this are scored as a single chunk. */
export const SINGLE_CHUNK_MAX_WORDS = 300;
/** A chunk is closed once it reaches this many words... */
export const CHUNK_MIN_WORDS = 150;
/** ...and is never grown past this (unless one sentence alone is longer). */
export const CHUNK_MAX_WORDS = 300;
/** Chunks with fewer prose words than this are not scored. */
export const MIN_SCORED_WORDS = 25;

export type ChunkVerdict = 'human' | 'mixed' | 'ai' | 'skipped';

export interface DocumentChunk {
  index: number;
  /** Offsets of the chunk in the original text (text.slice(start, end)). */
  start: number;
  end: number;
  /** The chunk as it appears in the document. */
  text: string;
  /** Words that were scored (prose only; headings/labels are excluded). */
  wordCount: number;
  /** 0-1, from the calibrated detector. 0 for skipped chunks. */
  aiProbability: number;
  verdict: ChunkVerdict;
}

export interface DocumentDetection {
  chunks: DocumentChunk[];
  /** Words that were scored (sum of non-skipped chunk word counts). */
  scoredWords: number;
  /** Share (0-1) of scored words in chunks with verdict 'ai'. */
  aiShare: number;
  /** Share (0-1) of scored words in chunks with verdict 'mixed'. */
  mixedShare: number;
  /** Word-weighted mean AI probability over scored chunks (0-1). */
  aiProbability: number;
}

interface Para { start: number; end: number; words: number; prose: boolean }

const countWords = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * A paragraph counts as prose unless it is short and has no sentence-ending
 * punctuation: headings, table-of-contents lines, signature/name fields and
 * captions. Those stay inside the chunk text but are not scored.
 */
function isProse(text: string, words: number): boolean {
  const t = text.trim();
  if (/^[_\-.\s:]*$/.test(t)) return false;
  if (/_{4,}/.test(t)) return false; // "Signature: ______"
  if (words >= 12) return true;
  return /[.!?]["'”’)\]]*$/.test(t) && words >= 6;
}

function makePara(text: string, from: number, to: number): Para | null {
  const raw = text.slice(from, to);
  const body = raw.trim();
  if (!body) return null;
  const start = from + (raw.length - raw.trimStart().length);
  const words = countWords(body);
  return { start, end: start + body.length, words, prose: isProse(body, words) };
}

/**
 * Paragraphs with their offsets. Blocks are separated by blank lines (Word and
 * PDF extraction both produce those). Inside a block, lines are separate
 * paragraphs (cover pages, lists, tables of contents), unless the block looks
 * like hard-wrapped prose: lines of 6+ words that mostly don't end a sentence.
 */
function paragraphs(text: string): Para[] {
  const out: Para[] = [];
  const blockRe = /[^\n]+(?:\n[ \t]*[^\s][^\n]*)*/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(text))) {
    const blockStart = m.index;
    const lines: Array<[number, number]> = [];
    const lineRe = /[^\n]+/g;
    let l: RegExpExecArray | null;
    while ((l = lineRe.exec(m[0]))) {
      if (l[0].trim()) lines.push([blockStart + l.index, blockStart + l.index + l[0].length]);
    }
    const lineWords = lines.map(([a, b]) => countWords(text.slice(a, b)));
    const avgWords = lineWords.reduce((x, y) => x + y, 0) / Math.max(1, lines.length);
    const openLines = lines.filter(([a, b]) => !/[.!?:]["'”’)\]]*\s*$/.test(text.slice(a, b))).length;
    const hardWrapped = lines.length > 1 && avgWords >= 6 && openLines >= lines.length / 2;
    if (hardWrapped) {
      const p = makePara(text, lines[0][0], lines[lines.length - 1][1]);
      if (p) out.push(p);
    } else {
      for (const [a, b] of lines) {
        const p = makePara(text, a, b);
        if (p) out.push(p);
      }
    }
  }
  return out;
}

/** Break a paragraph that is longer than CHUNK_MAX_WORDS on sentence boundaries. */
function splitLongParagraph(text: string, p: Para): Para[] {
  const spans = splitSentenceSpans(text.slice(p.start, p.end));
  const parts: Para[] = [];
  for (const sp of spans) {
    const w = countWords(sp.text);
    const start = p.start + sp.start;
    const end = p.start + sp.end;
    const last = parts.length ? parts[parts.length - 1] : undefined;
    if (last && !(last.words + w > CHUNK_MAX_WORDS && last.words >= CHUNK_MIN_WORDS / 2)) {
      parts[parts.length - 1] = { ...last, end, words: last.words + w };
    } else {
      parts.push({ start, end, words: w, prose: true });
    }
  }
  // Don't leave a tiny tail on its own.
  if (parts.length > 1 && parts[parts.length - 1].words < MIN_SCORED_WORDS) {
    const tail = parts.pop()!;
    const prev = parts[parts.length - 1];
    parts[parts.length - 1] = { ...prev, end: tail.end, words: prev.words + tail.words };
  }
  return parts.length ? parts : [p];
}

/** Group paragraphs into chunks of ~CHUNK_MIN_WORDS..CHUNK_MAX_WORDS prose words. */
export function chunkDocument(text: string): Array<{ start: number; end: number; paras: Para[] }> {
  const paras = paragraphs(text).flatMap(p =>
    p.prose && p.words > CHUNK_MAX_WORDS ? splitLongParagraph(text, p) : [p],
  );
  const chunks: Array<{ start: number; end: number; paras: Para[] }> = [];
  let cur: Para[] = [];
  let curWords = 0;
  const flush = () => {
    if (!cur.length) return;
    chunks.push({ start: cur[0].start, end: cur[cur.length - 1].end, paras: cur });
    cur = [];
    curWords = 0;
  };
  for (const p of paras) {
    const w = p.prose ? p.words : 0;
    // Close the chunk if this paragraph would overflow it and it is not tiny.
    if (curWords >= CHUNK_MIN_WORDS / 2 && curWords + w > CHUNK_MAX_WORDS) flush();
    cur.push(p);
    curWords += w;
    if (curWords >= CHUNK_MAX_WORDS) flush();
  }
  // Trailing paragraphs (headings, a short closing paragraph): merge them into
  // the previous chunk when that is small enough, else keep them on their own.
  if (cur.length) {
    const prev = chunks[chunks.length - 1];
    const prevWords = prev ? prev.paras.reduce((n, p) => n + (p.prose ? p.words : 0), 0) : 0;
    if (prev && (curWords < MIN_SCORED_WORDS || (curWords < CHUNK_MIN_WORDS && prevWords + curWords <= CHUNK_MAX_WORDS))) {
      prev.paras.push(...cur);
      prev.end = cur[cur.length - 1].end;
      cur = [];
    } else {
      flush();
    }
  }
  return chunks;
}

function summarise(chunks: DocumentChunk[]): DocumentDetection {
  let scoredWords = 0;
  let aiWords = 0;
  let mixedWords = 0;
  let probSum = 0;
  for (const c of chunks) {
    if (c.verdict === 'skipped') continue;
    scoredWords += c.wordCount;
    if (c.verdict === 'ai') aiWords += c.wordCount;
    else if (c.verdict === 'mixed') mixedWords += c.wordCount;
    probSum += c.aiProbability * c.wordCount;
  }
  return {
    chunks,
    scoredWords,
    aiShare: scoredWords ? aiWords / scoredWords : 0,
    mixedShare: scoredWords ? mixedWords / scoredWords : 0,
    aiProbability: scoredWords ? probSum / scoredWords : 0,
  };
}

/**
 * Score a document chunk by chunk. `detect` is injectable for tests; it
 * defaults to the calibrated local detector.
 */
export function detectDocument(
  text: string,
  detect: (t: string) => Pick<DetectionResult, 'score' | 'overallVerdict'> = detectAI,
): DocumentDetection {
  const total = countWords(text);
  if (!total) return summarise([]);

  const score = (body: string, start: number, end: number, index: number): DocumentChunk => {
    const words = countWords(body);
    const base = { index, start, end, text: text.slice(start, end), wordCount: words };
    if (words < MIN_SCORED_WORDS) return { ...base, aiProbability: 0, verdict: 'skipped' };
    const r = detect(body);
    return {
      ...base,
      aiProbability: Math.max(0, Math.min(1, 1 - r.score / 100)),
      verdict: r.overallVerdict,
    };
  };

  // Short text: one chunk, scored as a whole (same as detectAI on its own).
  if (total < SINGLE_CHUNK_MAX_WORDS) {
    const lead = text.length - text.trimStart().length;
    const end = text.trimEnd().length;
    return summarise([score(text.trim(), lead, end, 0)]);
  }

  const chunks = chunkDocument(text).map((c, i) => {
    const prose = c.paras.filter(p => p.prose).map(p => text.slice(p.start, p.end)).join('\n\n');
    return score(prose, c.start, c.end, i);
  });
  return summarise(chunks);
}

/** "57%" style percentage of a 0-1 share. */
export function formatShare(share: number): string {
  return `${Math.round(share * 100)}%`;
}
