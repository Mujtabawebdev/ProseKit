#!/usr/bin/env node
// Builds the detector benchmark test set from training/pairs.jsonl.
//
// Each pair holds a real human text and an AI text on the same topic. We pick
// a fixed number of pairs per source, so the set covers three kinds of text:
//   hc3      human answers vs ChatGPT answers to the same question
//   openalex original paper abstracts vs an LLM-polished rewrite (hardest)
//   raid     human writing vs Llama-chat generations
// Sampling uses a fixed seed, so running this again gives the same file.
//
// Usage: node scripts/detector-bench/build-testset.mjs [--per-source 60]

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
const SRC = path.join(ROOT, 'training/pairs.jsonl');
const OUT = path.join(ROOT, 'tests/detector-bench/testset.jsonl');

const argIdx = process.argv.indexOf('--per-source');
const PER_SOURCE = argIdx > -1 ? Number(process.argv[argIdx + 1]) : 60;
const MIN_WORDS = 60;
const MAX_WORDS = 600;

// Small deterministic PRNG (mulberry32) so the sample is reproducible.
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sourceOf(row) {
  if (row.id.startsWith('https://openalex')) return 'openalex';
  return row.id.split('-')[0]; // hc3-12 -> hc3, raid-... -> raid
}

const words = s => s.trim().split(/\s+/).length;
const okLength = s => typeof s === 'string' && words(s) >= MIN_WORDS && words(s) <= MAX_WORDS;

const rows = fs.readFileSync(SRC, 'utf8').trim().split('\n').map(l => JSON.parse(l));
const bySource = {};
for (const row of rows) {
  if (!okLength(row.human) || !okLength(row.ai)) continue;
  (bySource[sourceOf(row)] ??= []).push(row);
}

const rand = rng(20261221);
const out = [];
for (const [source, list] of Object.entries(bySource).sort()) {
  const shuffled = [...list];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const picked = shuffled.slice(0, PER_SOURCE);
  for (const row of picked) {
    out.push({ id: `${row.id}#human`, source, label: 'human', text: row.human.trim() });
    out.push({ id: `${row.id}#ai`, source, label: 'ai', model: row.gen_model ?? null, text: row.ai.trim() });
  }
  console.log(`${source.padEnd(9)} ${picked.length} pairs (of ${list.length} usable)`);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out.map(r => JSON.stringify(r)).join('\n') + '\n');
console.log(`\nWrote ${out.length} samples to ${path.relative(ROOT, OUT)}`);
