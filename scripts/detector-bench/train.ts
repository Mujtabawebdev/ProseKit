// Trains the calibrated detector (logistic regression on lib/detector-features)
// from training/pairs.jsonl, leaving out every pair used in the benchmark test
// set, and writes the weights to lib/detector-calibration.json.
//
// Usage: npm run bench:detector:train [-- --per-source 900]

import fs from 'node:fs';
import path from 'node:path';
import { detectAIHeuristic } from '../../lib/detector';
import { extractFeatures, FEATURE_NAMES } from '../../lib/detector-features';
import { humanizeOffline, pickVariant } from './humanize-offline';
import { readGeminiCache } from './humanize-gemini';

const ROOT = path.resolve(__dirname, '../..');
const PAIRS = path.join(ROOT, 'training/pairs.jsonl');
const TESTSET = path.join(ROOT, 'tests/detector-bench/testset.jsonl');
const OUT = path.join(ROOT, 'lib/detector-calibration.json');

const argIdx = process.argv.indexOf('--per-source');
const PER_SOURCE = argIdx > -1 ? Number(process.argv[argIdx + 1]) : 900;
const hIdx = process.argv.indexOf('--humanized-per-source');
// Humanized-AI training texts per source (0 = off, the shipped model). 150 was
// tried and rejected: no catch-rate gain, more false positives on human text.
const HUMANIZED_PER_SOURCE = hIdx > -1 ? Number(process.argv[hIdx + 1]) : 0;
// Gemini-humanized training texts from humanize-gemini.ts are used by default
// (the shipped model); --no-gemini leaves them out.
// They are few next to ~4,400 plain texts, so each counts GEMINI_WEIGHT times.
const USE_GEMINI = !process.argv.includes('--no-gemini');
const gwIdx = process.argv.indexOf('--gemini-weight');
const GEMINI_WEIGHT = gwIdx > -1 ? Number(process.argv[gwIdx + 1]) : 3;

type Row = { id: string; ai: string; human: string };
const words = (s: string) => s.trim().split(/\s+/).length;
const okLength = (s: string) => typeof s === 'string' && words(s) >= 40 && words(s) <= 800;
const sourceOf = (id: string) => (id.startsWith('https://openalex') ? 'openalex' : id.split('-')[0]);

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function featurize(text: string): number[] {
  return extractFeatures(text, detectAIHeuristic(text));
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

function fit(X: number[][], y: number[], lambda: number, epochs = 400, lr = 0.1, wt?: number[]) {
  const n = X.length, k = X[0].length;
  const norm = wt ? wt.reduce((a, b) => a + b, 0) : n;
  const w = new Array(k).fill(0);
  let b = 0;
  for (let e = 0; e < epochs; e++) {
    const gw = new Array(k).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      for (let j = 0; j < k; j++) z += w[j] * X[i][j];
      const err = (sigmoid(z) - y[i]) * (wt ? wt[i] : 1);
      for (let j = 0; j < k; j++) gw[j] += err * X[i][j];
      gb += err;
    }
    for (let j = 0; j < k; j++) w[j] -= lr * (gw[j] / norm + lambda * w[j]);
    b -= lr * (gb / norm);
  }
  return { w, b };
}

const predict = (m: { w: number[]; b: number }, x: number[]) =>
  sigmoid(m.b + x.reduce((s, v, j) => s + v * m.w[j], 0));

function auc(p: number[], y: number[]) {
  const pos = p.filter((_, i) => y[i] === 1), neg = p.filter((_, i) => y[i] === 0);
  let wins = 0;
  for (const a of pos) for (const h of neg) wins += a > h ? 1 : a === h ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

function main() {
  const testIds = new Set(
    fs.readFileSync(TESTSET, 'utf8').trim().split('\n').map(l => JSON.parse(l).id.split('#')[0]),
  );
  const rows: Row[] = fs.readFileSync(PAIRS, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const bySource: Record<string, Row[]> = {};
  for (const r of rows) {
    if (testIds.has(r.id) || !okLength(r.human) || !okLength(r.ai)) continue;
    (bySource[sourceOf(r.id)] ??= []).push(r);
  }

  const rand = rng(7);
  const picked: { text: string; y: number; pair: string; w: number }[] = [];
  let hIndex = 0;
  for (const [src, list] of Object.entries(bySource).sort()) {
    const s = [...list];
    for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [s[i], s[j]] = [s[j], s[i]]; }
    const take = s.slice(0, PER_SOURCE);
    for (const r of take) {
      picked.push({ text: r.human, y: 0, pair: r.id, w: 1 });
      picked.push({ text: r.ai, y: 1, pair: r.id, w: 1 });
    }
    // Humanized AI (ProseKit's own offline humanizer layers on training AI
    // texts). Balanced with human texts: from spare pairs when the source has
    // them (the pair's human text is added too), otherwise from pairs already
    // picked, whose human text then gets double weight.
    const spare = s.slice(PER_SOURCE);
    const hRows = (spare.length >= HUMANIZED_PER_SOURCE ? spare : take).slice(0, HUMANIZED_PER_SOURCE);
    for (const r of hRows) {
      const { pipeline, style } = pickVariant(hIndex);
      picked.push({ text: humanizeOffline(r.ai, pipeline, 50_000 + hIndex, style), y: 1, pair: r.id, w: 1 });
      hIndex++;
      if (spare.length >= HUMANIZED_PER_SOURCE) picked.push({ text: r.human, y: 0, pair: r.id, w: 1 });
      else picked.find(p => p.pair === r.id && p.y === 0)!.w += 1;
    }
    console.log(`${src.padEnd(9)} ${take.length} pairs + ${hRows.length} humanized (${spare.length >= HUMANIZED_PER_SOURCE ? 'spare pairs' : 'reweighted humans'})`);
  }

  // Gemini-humanized AI texts (humanize-gemini.ts, training split only),
  // balanced with the same pair's human text: added if the pair is not in the
  // sample yet, otherwise that human text gets one more unit of weight.
  if (USE_GEMINI) {
    const byId = new Map(rows.map(r => [r.id, r]));
    let added = 0;
    for (const g of readGeminiCache().filter(r => r.split === 'train')) {
      const pair = byId.get(g.id);
      if (!pair || testIds.has(g.id)) continue;
      picked.push({ text: g.text, y: 1, pair: g.id, w: GEMINI_WEIGHT });
      const human = picked.find(p => p.pair === g.id && p.y === 0);
      if (human) human.w += GEMINI_WEIGHT;
      else picked.push({ text: pair.human, y: 0, pair: g.id, w: GEMINI_WEIGHT });
      added++;
    }
    console.log(`gemini    ${added} Gemini-humanized AI texts (weight ${GEMINI_WEIGHT})`);
  }

  console.log(`Extracting features from ${picked.length} texts...`);
  const Xraw = picked.map(p => featurize(p.text));
  const y = picked.map(p => p.y);
  const wts = picked.map(p => p.w);

  const k = FEATURE_NAMES.length;
  const mean = new Array(k).fill(0), std = new Array(k).fill(0);
  for (const x of Xraw) x.forEach((v, j) => (mean[j] += v / Xraw.length));
  for (const x of Xraw) x.forEach((v, j) => (std[j] += (v - mean[j]) ** 2 / Xraw.length));
  for (let j = 0; j < k; j++) std[j] = Math.sqrt(std[j]) || 1;
  const X = Xraw.map(x => x.map((v, j) => Math.max(-6, Math.min(6, (v - mean[j]) / std[j]))));

  // 5-fold cross-validation by pair (both texts of a pair stay in one fold)
  // to choose the regularisation strength.
  const pairs = [...new Set(picked.map(p => p.pair))];
  const fold = new Map(pairs.map((id, i) => [id, i % 5]));
  let best = { lambda: 0, auc: 0 };
  for (const lambda of [0, 0.001, 0.003, 0.01, 0.03, 0.1]) {
    const preds: number[] = [], ys: number[] = [];
    for (let f = 0; f < 5; f++) {
      const tr = picked.map((p, i) => (fold.get(p.pair) !== f ? i : -1)).filter(i => i >= 0);
      const te = picked.map((p, i) => (fold.get(p.pair) === f ? i : -1)).filter(i => i >= 0);
      const m = fit(tr.map(i => X[i]), tr.map(i => y[i]), lambda, 250, 0.1, tr.map(i => wts[i]));
      for (const i of te) { preds.push(predict(m, X[i])); ys.push(y[i]); }
    }
    const a = auc(preds, ys);
    console.log(`  lambda ${lambda}: CV AUC ${a.toFixed(3)}`);
    if (a > best.auc) best = { lambda, auc: a };
  }

  const model = fit(X, y, best.lambda, 600, 0.1, wts);
  const trainAcc = X.filter((x, i) => (predict(model, x) >= 0.5 ? 1 : 0) === y[i]).length / X.length;
  console.log(`\nChosen lambda ${best.lambda} (CV AUC ${best.auc.toFixed(3)}), train accuracy ${(trainAcc * 100).toFixed(1)}%`);

  const ranked = FEATURE_NAMES.map((n, j) => [n, model.w[j]] as const).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  console.log('Strongest signals (+ = more AI-like):');
  for (const [n, w] of ranked.slice(0, 10)) console.log(`  ${n.padEnd(22)} ${w >= 0 ? '+' : ''}${w.toFixed(3)}`);

  const out = {
    note: 'Generated by scripts/detector-bench/train.ts. Do not edit by hand.',
    trainedAt: new Date().toISOString(),
    samples: picked.length,
    humanizedPerSource: HUMANIZED_PER_SOURCE,
    cvAuc: Math.round(best.auc * 1000) / 1000,
    lambda: best.lambda,
    features: FEATURE_NAMES,
    mean: mean.map(v => +v.toPrecision(6)),
    std: std.map(v => +v.toPrecision(6)),
    weights: model.w.map(v => +v.toPrecision(6)),
    bias: +model.b.toPrecision(6),
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
  console.log(`\nWrote ${path.relative(ROOT, OUT)}`);
}

main();
