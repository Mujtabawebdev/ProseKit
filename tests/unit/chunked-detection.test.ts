import { describe, expect, it } from 'vitest';
import {
  chunkDocument, detectDocument, CHUNK_MAX_WORDS, DETECT_API_MAX_CHARS, MIN_SCORED_WORDS,
} from '../../lib/chunked-detection';
import { detectAI } from '../../lib/detector';
import { detectSchema } from '../../lib/validation';

// Deterministic fake detector: text containing "ROBOT" is AI, "MAYBE" mixed.
const fake = (t: string) =>
  t.includes('ROBOT') ? { score: 10, overallVerdict: 'ai' as const }
  : t.includes('MAYBE') ? { score: 50, overallVerdict: 'mixed' as const }
  : { score: 90, overallVerdict: 'human' as const };

const sentence = (tag: string, i: number) => `This is sentence number ${i} about the ${tag} topic here.`; // 10 words
const para = (tag: string, sentences: number) =>
  Array.from({ length: sentences }, (_, i) => sentence(tag, i)).join(' ');
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

describe('chunked detection', () => {
  it('keeps the client limit in sync with the API schema', () => {
    expect(detectSchema.safeParse({ text: 'a'.repeat(DETECT_API_MAX_CHARS) }).success).toBe(true);
    expect(detectSchema.safeParse({ text: 'a'.repeat(DETECT_API_MAX_CHARS + 1) }).success).toBe(false);
  });

  it('scores a short text as a single chunk, same as detectAI', () => {
    const text = para('cats', 10); // 100 words
    const d = detectDocument(text);
    expect(d.chunks).toHaveLength(1);
    expect(d.chunks[0].text).toBe(text);
    expect(d.aiProbability).toBeCloseTo(1 - detectAI(text).score / 100, 5);
  });

  it('returns zeros for empty text', () => {
    const d = detectDocument('   ');
    expect(d).toMatchObject({ chunks: [], scoredWords: 0, aiShare: 0, mixedShare: 0, aiProbability: 0 });
  });

  it('chunks on paragraph boundaries within the size limits', () => {
    const paras = Array.from({ length: 12 }, (_, i) => para(`p${i}`, 8)); // 80 words each
    const text = paras.join('\n\n');
    const chunks = chunkDocument(text);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      const body = text.slice(c.start, c.end);
      expect(words(body)).toBeLessThanOrEqual(CHUNK_MAX_WORDS);
      // Starts and ends on a paragraph boundary.
      expect(paras.some(p => body.startsWith(p))).toBe(true);
      expect(paras.some(p => body.endsWith(p))).toBe(true);
    }
    // Chunks cover every paragraph, in order, without overlap.
    for (let i = 1; i < chunks.length; i++) expect(chunks[i].start).toBeGreaterThan(chunks[i - 1].end);
  });

  it('splits a very long paragraph on sentence boundaries', () => {
    const text = para('long', 70); // one 700-word paragraph
    const chunks = chunkDocument(text);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const c of chunks) {
      expect(words(text.slice(c.start, c.end))).toBeLessThanOrEqual(CHUNK_MAX_WORDS);
      expect(text.slice(c.start, c.end)).toMatch(/\.$/);
    }
  });

  it('merges headings into the next chunk and does not score them', () => {
    const text = ['1. Introduction', para('intro', 20), '2. Method', para('method', 20)].join('\n\n');
    const d = detectDocument(text, fake);
    expect(d.chunks.every(c => c.verdict !== 'skipped')).toBe(true);
    expect(d.scoredWords).toBe(400); // headings excluded
    expect(d.chunks[0].text.startsWith('1. Introduction')).toBe(true);
  });

  it('skips chunks with too few prose words', () => {
    const cover = ['TITLE PAGE', 'Name: ____________', 'Date: ____________', 'Supervisor'].join('\n\n');
    const text = cover + '\n\n' + para('x', 40);
    const d = detectDocument(text, fake);
    for (const c of d.chunks) if (c.verdict === 'skipped') expect(c.wordCount).toBeLessThan(MIN_SCORED_WORDS);
    expect(d.scoredWords).toBe(400);
  });

  it('computes word-weighted shares', () => {
    // 3 paragraphs of 200 words each -> three chunks: AI, mixed, human.
    const text = [para('ROBOT', 20), para('MAYBE', 20), para('plain', 20)].join('\n\n');
    const d = detectDocument(text, fake);
    expect(d.chunks.map(c => c.verdict)).toEqual(['ai', 'mixed', 'human']);
    expect(d.aiShare).toBeCloseTo(1 / 3, 5);
    expect(d.mixedShare).toBeCloseTo(1 / 3, 5);
    expect(d.aiProbability).toBeCloseTo((0.9 + 0.5 + 0.1) / 3, 5);
  });
});
