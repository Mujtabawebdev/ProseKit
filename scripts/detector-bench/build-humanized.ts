// Adds "humanized AI" samples to the detector benchmark test set.
//
// Takes AI texts from the held-out test pairs already in testset.jsonl (so
// nothing here is ever seen in training), runs them through ProseKit's own
// offline humanizer layers (scripts/detector-bench/humanize-offline.ts) and
// appends them with source "humanized" and label "ai". The original source is
// kept in `origSource`. The existing rows are left exactly as they are; old
// humanized rows are replaced.
//
// Run after build-testset.mjs (npm run bench:detector:build does both).
// Usage: tsx scripts/detector-bench/build-humanized.ts [--per-source 20]

import fs from 'node:fs';
import path from 'node:path';
import { humanizeOffline, pickVariant, rng } from './humanize-offline';

const ROOT = path.resolve(__dirname, '../..');
const TESTSET = path.join(ROOT, 'tests/detector-bench/testset.jsonl');

const argIdx = process.argv.indexOf('--per-source');
const PER_SOURCE = argIdx > -1 ? Number(process.argv[argIdx + 1]) : 20;

type Sample = { id: string; source: string; label: 'human' | 'ai'; model?: string | null; text: string; [k: string]: unknown };

const all: Sample[] = fs.readFileSync(TESTSET, 'utf8').trim().split('\n').map(l => JSON.parse(l));
const base = all.filter(s => s.source !== 'humanized');

const rand = rng(20261223);
const bySource: Record<string, Sample[]> = {};
for (const s of base) if (s.label === 'ai') (bySource[s.source] ??= []).push(s);

const added: Sample[] = [];
let i = 0;
for (const [source, list] of Object.entries(bySource).sort()) {
  const shuffled = [...list];
  for (let k = shuffled.length - 1; k > 0; k--) {
    const j = Math.floor(rand() * (k + 1));
    [shuffled[k], shuffled[j]] = [shuffled[j], shuffled[k]];
  }
  for (const s of shuffled.slice(0, PER_SOURCE)) {
    const { pipeline, style } = pickVariant(i);
    const text = humanizeOffline(s.text, pipeline, 1000 + i, style);
    added.push({
      id: s.id.replace(/#ai$/, '#humanized'),
      source: 'humanized',
      label: 'ai',
      model: s.model ?? null,
      origSource: source,
      pipeline,
      style,
      text,
    });
    i++;
  }
  console.log(`${source.padEnd(9)} ${Math.min(PER_SOURCE, list.length)} humanized`);
}

const unchanged = added.filter((a, k) => a.text === base.find(b => b.id === a.id.replace(/#humanized$/, '#ai'))?.text).length;
fs.writeFileSync(TESTSET, [...base, ...added].map(r => JSON.stringify(r)).join('\n') + '\n');
console.log(`\nKept ${base.length} rows, added ${added.length} humanized (${unchanged} unchanged by the humanizer).`);
