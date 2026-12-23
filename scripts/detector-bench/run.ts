// Measures how accurate each AI detector is on the benchmark test set.
//
// Every detector returns an AI probability from 0 (human) to 1 (AI). For each
// one we report, overall and per source:
//   acc@0.5   share of texts classified correctly with a 0.5 cut-off
//   caught    share of AI texts flagged as AI (true positive rate)
//   false+    share of human texts wrongly flagged as AI (false positive rate)
//   AUC       how well the scores separate AI from human at ANY cut-off
//             (0.5 = coin flip, 1.0 = perfect). The fairest single number.
//   best      best accuracy at any cut-off, and that cut-off
//
// To benchmark a new detector, add an entry to DETECTORS below.
//
// Usage:
//   npm run bench:detector
//   npm run bench:detector -- --only built-in --save

import fs from 'node:fs';
import path from 'node:path';
import { detectAI, detectAIHeuristic } from '../../lib/detector';
import { runEnsembleDetection } from '../../lib/detection-ensemble';

type Sample = { id: string; source: string; label: 'human' | 'ai'; model?: string | null; text: string };
type Detector = { id: string; name: string; detect: (text: string) => Promise<number> | number };

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

const DETECTORS: Detector[] = [
  {
    id: 'heuristic',
    name: 'Old 12-metric heuristic, uncalibrated (detectAIHeuristic)',
    detect: text => clamp01((100 - detectAIHeuristic(text).score) / 100),
  },
  {
    id: 'app',
    name: 'App detector, calibrated (detectAI)',
    detect: text => clamp01((100 - detectAI(text).score) / 100),
  },
  {
    id: 'ensemble',
    name: 'Local ensemble (lib/detection-ensemble)',
    detect: text => clamp01((100 - runEnsembleDetection(text).overallScore) / 100),
  },
];

const ROOT = path.resolve(__dirname, '../..');
const TESTSET = path.join(ROOT, 'tests/detector-bench/testset.jsonl');
const RESULTS_DIR = path.join(ROOT, 'tests/detector-bench/results');

function auc(scored: { p: number; ai: boolean }[]): number {
  // Probability that a random AI text scores higher than a random human text.
  const pos = scored.filter(s => s.ai).map(s => s.p);
  const neg = scored.filter(s => !s.ai).map(s => s.p);
  if (!pos.length || !neg.length) return NaN;
  let wins = 0;
  for (const a of pos) for (const h of neg) wins += a > h ? 1 : a === h ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

function metrics(scored: { p: number; ai: boolean }[]) {
  const ai = scored.filter(s => s.ai);
  const human = scored.filter(s => !s.ai);
  const accAt = (t: number) => scored.filter(s => (s.p >= t) === s.ai).length / scored.length;
  let best = { acc: 0, threshold: 0.5 };
  for (let t = 0.05; t <= 0.951; t += 0.01) {
    const a = accAt(t);
    if (a > best.acc) best = { acc: a, threshold: Math.round(t * 100) / 100 };
  }
  return {
    n: scored.length,
    acc: accAt(0.5),
    caught: ai.filter(s => s.p >= 0.5).length / (ai.length || 1),
    falsePos: human.filter(s => s.p >= 0.5).length / (human.length || 1),
    auc: auc(scored),
    best,
  };
}

const pct = (n: number) => (Number.isNaN(n) ? '  -  ' : `${(n * 100).toFixed(1).padStart(5)}%`);

async function main() {
  if (!fs.existsSync(TESTSET)) {
    console.error('Test set not found. Run: node scripts/detector-bench/build-testset.mjs');
    process.exit(1);
  }
  const samples: Sample[] = fs.readFileSync(TESTSET, 'utf8').trim().split('\n').map(l => JSON.parse(l));

  const onlyIdx = process.argv.indexOf('--only');
  const only = onlyIdx > -1 ? process.argv[onlyIdx + 1].split(',') : null;
  const detectors = only ? DETECTORS.filter(d => only.includes(d.id)) : DETECTORS;
  const sources = [...new Set(samples.map(s => s.source))].sort();

  console.log(`Test set: ${samples.length} texts (${samples.filter(s => s.label === 'ai').length} AI, ${samples.filter(s => s.label === 'human').length} human), sources: ${sources.join(', ')}\n`);

  const report: Record<string, unknown> = { date: new Date().toISOString(), samples: samples.length, detectors: {} };

  for (const d of detectors) {
    const started = Date.now();
    const scored: { p: number; ai: boolean; source: string }[] = [];
    let failed = 0;
    for (const s of samples) {
      try {
        scored.push({ p: await d.detect(s.text), ai: s.label === 'ai', source: s.source });
      } catch {
        failed++;
      }
    }
    const overall = metrics(scored);
    // A source with only AI texts (e.g. "humanized") is scored against every
    // human text in the set, so its AUC / false+ are meaningful.
    const allHuman = scored.filter(s => !s.ai);
    const perSource = Object.fromEntries(sources.map(src => {
      const rows = scored.filter(s => s.source === src);
      return [src, metrics(rows.some(s => !s.ai) ? rows : [...rows, ...allHuman])];
    }));

    console.log(`== ${d.name}  [${((Date.now() - started) / 1000).toFixed(1)}s${failed ? `, ${failed} failed` : ''}]`);
    console.log('   (humanized = humanized AI vs all human texts)');
    console.log('   source      n    acc@0.5  caught  false+   AUC    best (cut-off)');
    for (const [name, m] of [['ALL', overall], ...Object.entries(perSource)] as [string, ReturnType<typeof metrics>][]) {
      console.log(`   ${name.padEnd(9)} ${String(m.n).padStart(4)}   ${pct(m.acc)}  ${pct(m.caught)}  ${pct(m.falsePos)}  ${Number.isNaN(m.auc) ? ' -  ' : m.auc.toFixed(3)}  ${pct(m.best.acc)} (${m.best.threshold})`);
    }
    console.log('');
    (report.detectors as Record<string, unknown>)[d.id] = { name: d.name, failed, overall, perSource };
  }

  if (process.argv.includes('--save')) {
    fs.mkdirSync(RESULTS_DIR, { recursive: true });
    const file = path.join(RESULTS_DIR, `${new Date().toISOString().slice(0, 10)}.json`);
    fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
    console.log(`Saved ${path.relative(ROOT, file)}`);
  }
}

main();
