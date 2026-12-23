// Offline "humanized AI" generator for the detector benchmark.
//
// Runs AI text through ProseKit's own deterministic humanizer layers (no LLM,
// no network), the same ones app/api/humanize/route.ts chains after the LLM
// rewrite or uses as the offline engine's floor. The detector must still flag
// the result: humanized AI text is AI text.
//
// Math.random is replaced by a seeded PRNG while a text is processed, so the
// same input + seed always gives the same output (as long as the humanizer
// code itself does not change).

import { detectAI } from '../../lib/detector';
import { applyHumanizeTransforms } from '../../lib/humanize-transforms';
import { localHumanizeText } from '../../lib/local-humanizer';
import { intensityPostprocess, postprocess, scrubAIText } from '../../lib/postprocess';
import { localRehumanizeSentence, replaceSentencesInText } from '../../lib/rehumanize';
import type { StylePreset } from '../../lib/types';

export const PIPELINES = ['offline-floor', 'post-medium', 'post-aggressive', 'ninja', 'local', 'stacked'] as const;
export type Pipeline = (typeof PIPELINES)[number];

export function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function withSeed<T>(seed: number, fn: () => T): T {
  const original = Math.random;
  Math.random = rng(seed);
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

function run(text: string, pipeline: Pipeline, style: StylePreset): string {
  switch (pipeline) {
    // Offline engine floor: per-paragraph register-aware transforms
    // (runAcademicInversion pass 4, used when the network pivots fail).
    case 'offline-floor':
      return text.split(/\n\s*\n/).map(p => (p.trim() ? applyHumanizeTransforms(p, { style }) : p)).join('\n\n');
    // LLM-path post layers at medium / aggressive intensity.
    case 'post-medium':
    case 'post-aggressive': {
      let t = postprocess(text, { light: true, style });
      t = intensityPostprocess(t, pipeline === 'post-medium' ? 'medium' : 'aggressive', { style });
      return scrubAIText(t);
    }
    // Ninja: aggressive + surgical rewrite of the 3 lowest-scoring sentences.
    // Stacked: every layer in a row (local rewrite first, then ninja on up to
    // 6 sentences), the heaviest offline treatment.
    case 'ninja':
    case 'stacked': {
      let t = pipeline === 'stacked' ? localHumanizeText(text, { style }) : text;
      t = postprocess(t, { light: true, style });
      t = intensityPostprocess(t, 'aggressive', { style });
      const worst = [...detectAI(t).sentences]
        .sort((a, b) => a.score - b.score)
        .slice(0, pipeline === 'stacked' ? 6 : 3)
        .filter(s => s.score < 55 && s.text && s.text.trim().length > 20);
      const reps = worst
        .map(s => ({ original: s.text, replacement: localRehumanizeSentence(s.text, 0, { style }) }))
        .filter(r => r.replacement && r.replacement.trim() !== r.original.trim());
      if (reps.length) {
        t = replaceSentencesInText(t, reps);
        t = intensityPostprocess(t, 'aggressive', { style });
      }
      return scrubAIText(t);
    }
    // Sentence-level local humanizer + scrub.
    case 'local':
      return scrubAIText(localHumanizeText(text, { style }));
  }
}

/** Humanize `text` deterministically. Falls back to the input if a layer throws. */
export function humanizeOffline(text: string, pipeline: Pipeline, seed: number, style: StylePreset = 'humanize'): string {
  try {
    const out = withSeed(seed, () => run(text, pipeline, style));
    return out && out.trim() ? out.trim() : text;
  } catch {
    return text;
  }
}

/** Pipeline + style for the i-th humanized sample (cycles through all combos). */
export function pickVariant(i: number): { pipeline: Pipeline; style: StylePreset } {
  const styles: StylePreset[] = ['humanize', 'academic', 'casual'];
  return { pipeline: PIPELINES[i % PIPELINES.length], style: styles[Math.floor(i / PIPELINES.length) % styles.length] };
}
