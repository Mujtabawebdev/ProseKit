import { describe, expect, it } from 'vitest';
import { alignParagraphs } from '../../lib/docx-template';

const orig = [
  'Small businesses receive many phone calls about timings and prices every day.',
  'The platform answers calls using only the documents each business uploads.',
  'Every call is logged with a transcript and summary for the owner.',
];

describe('alignParagraphs', () => {
  it('maps one to one when the paragraph count matches', () => {
    const out = 'A.\n\nB.\n\nC.';
    expect(alignParagraphs(orig, out).texts).toEqual(['A.', 'B.', 'C.']);
  });

  it('keeps an original paragraph when the model dropped it', () => {
    const out = [
      'Lots of small businesses get phone calls about prices and timings every day.',
      'Each call gets logged with a summary and transcript for the owner.',
    ].join('\n\n');
    const { texts, matched } = alignParagraphs(orig, out);
    expect(matched).toBe(2);
    expect(texts[0]).toMatch(/^Lots of small businesses/);
    expect(texts[1]).toBe(orig[1]);
    expect(texts[2]).toMatch(/^Each call gets logged/);
  });

  it('attaches an extra output paragraph to the previous one', () => {
    const out = [
      'Small businesses get many phone calls about timings and prices daily.',
      'That is a real problem.',
      'The platform answers calls using only the documents each business uploads, nothing else.',
      'Every call is logged with a transcript and a summary for the owner.',
    ].join('\n\n');
    const { texts } = alignParagraphs(orig, out);
    expect(texts).toHaveLength(3);
    expect(texts[0]).toMatch(/daily\. That is a real problem\.$/);
    expect(texts[1]).toMatch(/nothing else\.$/);
  });

  it('spreads a document returned as one block back over its paragraphs', () => {
    // The model (or a cleanup step) collapsed every paragraph break.
    const out = [
      'Lots of small businesses get phone calls about prices and timings every day.',
      'The platform answers each call using only the documents a business uploads.',
      'Each call gets logged with a summary and transcript for the owner.',
    ].join(' ');
    const { texts, matched } = alignParagraphs(orig, out);
    expect(matched).toBe(3);
    expect(texts[0]).toMatch(/^Lots of small businesses.*every day\.$/);
    expect(texts[1]).toMatch(/^The platform answers each call.*uploads\.$/);
    expect(texts[2]).toMatch(/^Each call gets logged.*owner\.$/);
  });

  it('never pours a merged document into a single paragraph', () => {
    const many = Array.from({ length: 12 }, (_, i) => `Section ${i} talks about topic${i} and detail${i} for the reader.`);
    const out = many.map((p) => p.replace('talks about', 'covers')).join(' ');
    const { texts } = alignParagraphs(many, out);
    for (const [i, t] of texts.entries()) expect(t).toContain(`topic${i} `);
  });

  it('strips markdown the model may add', () => {
    const { texts } = alignParagraphs(['One para here.'], '## **Bold** heading text');
    expect(texts[0]).toBe('Bold heading text');
  });
});
