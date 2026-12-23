// Makes "LLM-humanized AI" samples for the detector benchmark by sending AI
// texts through the real humanize route with the Gemini provider, exactly as
// the app does. This is what users actually submit (offline layers alone do
// not fool the detector; the LLM rewrite does).
//
// Needs the dev server running (npm run dev) and GEMINI_API_KEY in .env.local.
// Results are cached in tests/detector-bench/gemini-humanized.jsonl after
// every call, so the script can be stopped and resumed; it never calls Gemini
// twice for the same text.
//
//   test  rows: AI texts of the held-out test pairs (never used in training)
//   train rows: AI texts of training pairs (never in the test set)
//
// After generating, the test rows are written into testset.jsonl with
// source "gemini" (old "gemini" rows are replaced). train.ts picks up the
// train rows with --gemini.
//
// Usage: npm run bench:detector:gemini [-- --test-per-source 20 --train-per-source 60 --delay 4000]

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const PAIRS = path.join(ROOT, 'training/pairs.jsonl');
const TESTSET = path.join(ROOT, 'tests/detector-bench/testset.jsonl');
const CACHE = path.join(ROOT, 'tests/detector-bench/gemini-humanized.jsonl');
const SERVER = process.env.PROSEKIT_URL || 'http://localhost:3000';

const arg = (name: string, def: number) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? Number(process.argv[i + 1]) : def;
};
const TEST_PER_SOURCE = arg('--test-per-source', 20);
const TRAIN_PER_SOURCE = arg('--train-per-source', 60);
const DELAY_MS = arg('--delay', 4000);
// Styles users pick most; cycled so every source gets each one.
const STYLES = ['humanize', 'academic', 'stealth'];

export type GeminiRow = {
  id: string;          // pair id
  split: 'test' | 'train';
  origSource: string;
  style: string;
  model: string;
  text: string;
};

function readKey(): string {
  const env = fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8');
  const m = env.match(/^GEMINI_API_KEY=(.+)$/m);
  if (!m || !m[1].trim()) throw new Error('GEMINI_API_KEY is not set in .env.local');
  return m[1].trim();
}

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle<T>(list: T[], seed: number): T[] {
  const r = rng(seed), s = [...list];
  for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [s[i], s[j]] = [s[j], s[i]]; }
  return s;
}

const words = (s: string) => s.trim().split(/\s+/).length;
const sourceOf = (id: string) => (id.startsWith('https://openalex') ? 'openalex' : id.split('-')[0]);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export function readGeminiCache(): GeminiRow[] {
  if (!fs.existsSync(CACHE)) return [];
  return fs.readFileSync(CACHE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
}

async function humanize(text: string, style: string, apiKey: string): Promise<{ text: string; model: string }> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(`${SERVER}/api/humanize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model: 'gemini', apiKey, style }),
    });
    const body = await res.json().catch(() => null);
    const out = body?.data?.fullText ?? body?.fullText;
    if (res.ok && typeof out === 'string' && out.trim()) {
      return { text: out.trim(), model: body?.data?.model ?? 'gemini' };
    }
    const msg = String(body?.error?.message ?? body?.error ?? body?.message ?? res.status);
    // Rate limits (ours or Gemini's): wait and retry with backoff.
    if (res.status === 429 || /rate|quota|429|exhausted|overloaded|503|high demand|try again/i.test(msg)) {
      const wait = Math.min(120_000, 15_000 * 2 ** attempt);
      console.log(`    rate limited (${msg.slice(0, 80)}), waiting ${wait / 1000}s`);
      await sleep(wait);
      continue;
    }
    throw new Error(`humanize failed: ${res.status} ${msg.slice(0, 200)}`);
  }
  throw new Error('humanize failed: still rate limited after retries');
}

async function main() {
  const apiKey = readKey();
  const test = fs.readFileSync(TESTSET, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const testAi = test.filter((s: { source: string; label: string }) => ['hc3', 'openalex', 'raid'].includes(s.source) && s.label === 'ai');
  const testIds = new Set(test.map((s: { id: string }) => s.id.split('#')[0]));

  // Work list: test texts first (they matter most), then training texts.
  const jobs: { id: string; split: 'test' | 'train'; origSource: string; text: string }[] = [];
  for (const src of ['hc3', 'openalex', 'raid']) {
    const rows = shuffle(testAi.filter((s: { source: string }) => s.source === src), 31).slice(0, TEST_PER_SOURCE);
    for (const r of rows) jobs.push({ id: r.id.split('#')[0], split: 'test', origSource: src, text: r.text });
  }
  const pairs: { id: string; ai: string }[] = fs.readFileSync(PAIRS, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  for (const src of ['hc3', 'openalex', 'raid']) {
    const rows = shuffle(
      pairs.filter(p => sourceOf(p.id) === src && !testIds.has(p.id) && words(p.ai) >= 60 && words(p.ai) <= 600),
      47,
    ).slice(0, TRAIN_PER_SOURCE);
    for (const r of rows) jobs.push({ id: r.id, split: 'train', origSource: src, text: r.ai.trim() });
  }

  const cache = readGeminiCache();
  const done = new Set(cache.map(r => `${r.split}|${r.id}`));
  const todo = jobs.filter(j => !done.has(`${j.split}|${j.id}`));
  console.log(`${jobs.length} texts planned, ${jobs.length - todo.length} already cached, ${todo.length} to humanize via ${SERVER}`);

  let n = 0, failed = 0;
  for (const j of todo) {
    const style = STYLES[(jobs.indexOf(j)) % STYLES.length];
    try {
      const r = await humanize(j.text, style, apiKey);
      const row: GeminiRow = { id: j.id, split: j.split, origSource: j.origSource, style, model: r.model, text: r.text };
      fs.appendFileSync(CACHE, JSON.stringify(row) + '\n');
      n++;
      console.log(`  [${n}/${todo.length}] ${j.split} ${j.origSource} ${style} ok (${words(r.text)} words)`);
    } catch (e) {
      failed++;
      console.log(`  [skip] ${j.split} ${j.id}: ${(e as Error).message}`);
      if (failed >= 5 && n === 0) throw new Error('Every call is failing; stopping. Is the dev server running and the Gemini key valid?');
    }
    await sleep(DELAY_MS);
  }

  // Refresh the "gemini" rows of the test set from the cache.
  const testRows = readGeminiCache().filter(r => r.split === 'test');
  const kept = test.filter((s: { source: string }) => s.source !== 'gemini');
  const added = testRows.map(r => ({
    id: `${r.id}#gemini`, source: 'gemini', label: 'ai', origSource: r.origSource, style: r.style, model: r.model, text: r.text,
  }));
  fs.writeFileSync(TESTSET, [...kept, ...added].map(r => JSON.stringify(r)).join('\n') + '\n');
  console.log(`\nDone: ${n} new, ${failed} failed. Test set now has ${added.length} "gemini" rows.`);
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
