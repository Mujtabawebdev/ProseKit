import { scrubAIText } from '../../lib/postprocess';
import { COLLOCATIONS } from '../../lib/collocations';

describe('scrubAIText', () => {
  it('keeps first-person "We" and "our"', () => {
    expect(scrubAIText('We declare that this is our own work.')).toBe(
      'We declare that this is our own work.',
    );
    const out = scrubAIText('We have not copied it, and we will gather requirements from us and our users.');
    expect(out).toBe('We have not copied it, and we will gather requirements from us and our users.');
  });

  it('never touches roman numerals or hyphenated tokens', () => {
    expect(scrubAIText('Chapters 1 to 4 cover Deliverable-I.')).toBe(
      'Chapters 1 to 4 cover Deliverable-I.',
    );
    expect(scrubAIText('Phase-II and Type I errors are covered in Deliverable-II.')).toBe(
      'Phase-II and Type I errors are covered in Deliverable-II.',
    );
  });

  it('keeps "I", "my", and "you"', () => {
    expect(scrubAIText('I think the results support my hypothesis, as you can see.')).toBe(
      'I think the results support my hypothesis, as you can see.',
    );
  });

  it('preserves tense and number in verb swaps', () => {
    expect(scrubAIText('The team facilitated the meeting.')).toBe('The team helped the meeting.');
    expect(scrubAIText('The tool facilitates reviews.')).toBe('The tool helps reviews.');
    expect(scrubAIText('They utilized a cache.')).toBe('They used a cache.');
    expect(scrubAIText('She leveraged the data.')).toBe('She used the data.');
    expect(scrubAIText('It fostered growth.')).toBe('It supported growth.');
    expect(scrubAIText('The data underscored the risk.')).toBe('The data showed the risk.');
    expect(scrubAIText('We navigated the issues.')).toBe('We handled the issues.');
  });

  it('still scrubs clichés, matching case', () => {
    expect(scrubAIText('We leverage existing tools.')).toBe('We use existing tools.');
    expect(scrubAIText('Leverage existing tools.')).toBe('Use existing tools.');
    expect(scrubAIText('It is important to note that the model is robust.')).toBe(
      'The model is strong.',
    );
    expect(scrubAIText('This is good. Furthermore, it is fast.')).toBe('This is good. Also, it is fast.');
  });

  it('keeps paragraph breaks', () => {
    expect(scrubAIText('First paragraph.\n\nSecond paragraph.')).toBe(
      'First paragraph.\n\nSecond paragraph.',
    );
    expect(scrubAIText('Para one.\n\nPara two.')).toBe('Para one.\n\nPara two.');
    expect(scrubAIText('Para one.  \n\n\n\n  para two  is here.')).toBe('Para one.\n\nPara two is here.');
  });

  it('does not capitalise after abbreviations', () => {
    expect(scrubAIText('Use tools, e.g. linters, daily.')).toBe('Use tools, e.g. linters, daily.');
  });
});

describe('COLLOCATIONS', () => {
  it('never injects first/second-person pronouns', () => {
    const pron = /\b(we|you|your|I|our|us)\b|we're|we've|you're|I'd/;
    for (const c of COLLOCATIONS) {
      expect(c.to.length).toBeGreaterThan(0);
      for (const alt of c.to) expect(`${alt}:${pron.test(alt)}`).toBe(`${alt}:false`);
    }
  });
});
