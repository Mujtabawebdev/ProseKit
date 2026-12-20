// Calibrated AI probability: applies the logistic-regression model trained by
// scripts/detector-bench/train.ts (weights in detector-calibration.json) to
// the features from detector-features.ts.

import model from './detector-calibration.json';
import { extractFeatures, FEATURE_NAMES } from './detector-features';
import type { DetectionResult } from './types';

const usable =
  Array.isArray(model.features) &&
  model.features.length === FEATURE_NAMES.length &&
  model.features.every((n: string, i: number) => n === FEATURE_NAMES[i]);

/** AI probability 0-1, or null when the weights don't match the features. */
export function calibratedAiProbability(
  text: string,
  detection: Pick<DetectionResult, 'analysis' | 'sentences'>,
): number | null {
  if (!usable) return null;
  const x = extractFeatures(text, detection);
  let z = model.bias;
  for (let j = 0; j < x.length; j++) {
    const s = Math.max(-6, Math.min(6, (x[j] - model.mean[j]) / (model.std[j] || 1)));
    z += s * model.weights[j];
  }
  return 1 / (1 + Math.exp(-z));
}
