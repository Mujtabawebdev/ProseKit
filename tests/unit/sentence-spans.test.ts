import { describe, expect, it } from 'vitest';
import { splitSentenceSpans, wordOverlap } from '../../lib/sentence-spans';

describe('splitSentenceSpans', () => {
  it('splits sentences and keeps exact offsets', () => {
    const text = 'First one here.  Second one? Third!';
    const spans = splitSentenceSpans(text);
    expect(spans.map((s) => s.text)).toEqual(['First one here.', 'Second one?', 'Third!']);
    for (const s of spans) expect(text.slice(s.start, s.end)).toBe(s.text);
  });

  it('does not split inside tokens, decimals, initials or abbreviations', () => {
    const text = 'SMARTCALL.AI uses GPT-3.5 today. Lewis, P., Perez, E. et al. wrote it in 2020. See e.g. Fig. 2 for details.';
    expect(splitSentenceSpans(text).map((s) => s.text)).toEqual([
      'SMARTCALL.AI uses GPT-3.5 today.',
      'Lewis, P., Perez, E. et al. wrote it in 2020.',
      'See e.g. Fig. 2 for details.',
    ]);
  });

  it('handles closing quotes and text without a final period', () => {
    const text = 'He said "stop." Then he left without a word';
    expect(splitSentenceSpans(text).map((s) => s.text)).toEqual(['He said "stop."', 'Then he left without a word']);
  });
});

describe('wordOverlap', () => {
  it('scores shared words', () => {
    expect(wordOverlap('The quick brown fox', 'the QUICK brown fox jumps')).toBe(1);
    expect(wordOverlap('alpha beta', 'gamma delta')).toBe(0);
  });
});
