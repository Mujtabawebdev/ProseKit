// Feature extraction for the calibrated AI detector.
//
// The 12 hand-tuned metrics in detector.ts are combined with extra style
// statistics (punctuation habits, word length, contractions, sentence-length
// spread, ...) into one numeric vector. A logistic-regression model trained on
// real human vs AI pairs (scripts/detector-bench/train.ts) turns that vector
// into an AI probability; see detector-calibration.ts.
//
// Keep FEATURE_NAMES and the order of values in extractFeatures in sync: the
// trained weights are matched by position.

import { splitIntoSentences } from './text-utils';
import type { DetectionResult } from './types';

export const FEATURE_NAMES = [
  // 12-metric analysis from detector.ts (0-100 each)
  'perplexity', 'burstiness', 'vocabularyDiversity', 'sentenceLengthVariation',
  'transitionFrequency', 'passiveVoiceRatio', 'aiPhraseDensity', 'sentenceStartDiversity',
  'pronounUsage', 'hedgingFrequency', 'quantifierOveruse', 'sentenceAvg',
  // Extra style statistics
  'logWords', 'avgSentenceWords', 'sentenceWordsCV', 'maxSentenceWords', 'shortSentenceShare',
  'avgWordLength', 'longWordShare', 'typeTokenRatio',
  'commaRate', 'semicolonRate', 'colonRate', 'dashRate', 'parenRate', 'questionRate',
  'exclaimRate', 'quoteRate', 'digitRate', 'contractionRate', 'firstPersonRate',
  'secondPersonRate', 'capsWordRate', 'lowercaseStartShare', 'typoLikeRate',
] as const;

const per100 = (count: number, words: number) => (words ? (count * 100) / words : 0);
const count = (text: string, re: RegExp) => (text.match(re) || []).length;

export function extractFeatures(text: string, d: Pick<DetectionResult, 'analysis' | 'sentences'>): number[] {
  const a = d.analysis;
  const sentenceAvg = d.sentences.length
    ? d.sentences.reduce((s, x) => s + x.score, 0) / d.sentences.length
    : 50;

  const tokens = text.match(/[A-Za-z][A-Za-z'’-]*/g) || [];
  const words = Math.max(1, tokens.length);
  const lower = tokens.map(t => t.toLowerCase());

  const sentences = splitIntoSentences(text);
  const lens = sentences.map(s => (s.match(/\S+/g) || []).length).filter(n => n > 0);
  const mean = lens.length ? lens.reduce((x, y) => x + y, 0) / lens.length : 0;
  const sd = lens.length > 1 ? Math.sqrt(lens.reduce((s, n) => s + (n - mean) ** 2, 0) / lens.length) : 0;

  const avgWordLength = lower.reduce((s, w) => s + w.length, 0) / words;
  const longWords = lower.filter(w => w.length >= 9).length;
  const firstWindow = lower.slice(0, 200);
  const ttr = firstWindow.length ? new Set(firstWindow).size / firstWindow.length : 0;

  const contractions = count(text, /\b[A-Za-z]+['’](t|s|re|ve|ll|d|m)\b/g);
  const firstPerson = lower.filter(w => /^(i|me|my|mine|we|us|our|ours)$/.test(w)).length;
  const secondPerson = lower.filter(w => /^(you|your|yours)$/.test(w)).length;
  const capsWords = tokens.filter(t => t.length >= 2 && t === t.toUpperCase()).length;
  const lowercaseStarts = sentences.filter(s => /^[a-z]/.test(s.trim())).length;
  // Cheap signs of casual human typing: "i " as a word, missing space after
  // punctuation, repeated punctuation.
  const typoLike = count(text, /\bi\b/g) + count(text, /[,.;:][A-Za-z]/g) + count(text, /([!?.])\1{1,}/g);

  return [
    a.perplexity, a.burstiness, a.vocabularyDiversity, a.sentenceLengthVariation,
    a.transitionFrequency, a.passiveVoiceRatio, a.aiPhraseDensity, a.sentenceStartDiversity,
    a.pronounUsage, a.hedgingFrequency, a.quantifierOveruse, sentenceAvg,
    Math.log(words), mean, mean ? sd / mean : 0, lens.length ? Math.max(...lens) : 0,
    lens.length ? lens.filter(n => n <= 8).length / lens.length : 0,
    avgWordLength, longWords / words, ttr,
    per100(count(text, /,/g), words), per100(count(text, /;/g), words), per100(count(text, /:/g), words),
    per100(count(text, /—|–| - |--/g), words), per100(count(text, /\(/g), words),
    per100(count(text, /\?/g), words), per100(count(text, /!/g), words),
    per100(count(text, /["“”]/g), words), per100(count(text, /\d/g), words),
    per100(contractions, words), per100(firstPerson, words), per100(secondPerson, words),
    per100(capsWords, words),
    sentences.length ? lowercaseStarts / sentences.length : 0,
    per100(typoLike, words),
  ];
}
