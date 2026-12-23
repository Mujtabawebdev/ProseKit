// Regression tests for text corruption seen in a humanized FYP proposal
// (Gemini + the local post-processing pipeline). Inputs are the real
// sentences from that document.
import { describe, it, expect } from 'vitest';
import { postprocess, intensityPostprocess, safeClean, scrubAIText } from '../../lib/postprocess';
import { applyHumanizeTransforms } from '../../lib/humanize-transforms';
import { localRehumanizeSentence } from '../../lib/rehumanize';
import { splitAtSafeConjunction } from '../../lib/safe-split';
import { getRandomSafeSynonym } from '../../lib/synonyms';
import { COLLOCATIONS } from '../../lib/collocations';

const INTENSITIES = ['light', 'medium', 'aggressive', 'ninja'] as const;
const RUNS = 25; // the pipeline is randomized; repeat to cover the branches

/** The full deterministic chain the /api/humanize route runs on LLM output. */
function pipeline(text: string, intensity: (typeof INTENSITIES)[number], style: 'humanize' | 'academic' = 'humanize'): string {
  let t = postprocess(text, { light: true, style, synonymIntensity: 15 });
  t = postprocess(t, { light: true, synonymIntensity: 15 });
  t = intensityPostprocess(t, intensity, { style });
  return scrubAIText(t);
}

describe('synonym swap keeps punctuation and possessives', () => {
  it('does not drop the sentence period when the swapped word ends a sentence', () => {
    // "people use. This" used to become "people employ This".
    const out = postprocess('The fix for this problem is simple. This shows that it works.', {
      light: true, synonymIntensity: 100, aggressiveSynonyms: false,
    });
    expect(out).toContain('straightforward. This shows');
    expect(out).toContain('issue');
  });

  it('keeps "real products that people use." intact', () => {
    for (let i = 0; i < RUNS; i++) {
      const out = postprocess('They have moved from being ideas in research labs to real products that people use. This shows that these systems are useful.', {
        light: true, synonymIntensity: 100,
      });
      expect(out).toMatch(/people use\. This shows/);
    }
  });

  it('never touches possessives ("another business\'s data")', () => {
    const s = "Test tenant isolation to confirm that one business can never retrieve another business's data.";
    for (let i = 0; i < RUNS; i++) {
      for (const intensity of INTENSITIES) {
        const out = pipeline(s, intensity);
        expect(out).toContain("another business's data");
        expect(out).not.toContain('businesss');
      }
    }
  });

  it('the safe list has no noun/verb-ambiguous keys and no multi-word swaps', () => {
    for (const w of ['use', 'help', 'first', 'very', 'end', 'look', 'work', 'still', 'want', 'small', 'important']) {
      expect(getRandomSafeSynonym(w)).toBeNull();
    }
    for (const w of ['simple', 'problem', 'often', 'difficult', 'huge']) {
      for (let i = 0; i < 10; i++) expect(getRandomSafeSynonym(w)).toMatch(/^[a-z]+$/);
    }
  });
});

describe('doubled periods and ellipses', () => {
  it('collapses "human.." to one period', () => {
    expect(intensityPostprocess('The voice sounded very human.. It was not open to everyone.', 'light'))
      .toBe('The voice sounded very human. It was not open to everyone.');
    expect(safeClean('They are powerful and flexible.. They are built for developers.'))
      .toBe('They are powerful and flexible. They are built for developers.');
  });

  it('never turns an ellipsis "..." into ".."', () => {
    const s = 'The voice sounded very human... It was not open to everyone.';
    for (let i = 0; i < RUNS; i++) {
      for (const intensity of INTENSITIES) {
        expect(pipeline(s, intensity)).not.toMatch(/(^|[^.])\.\.(?!\.)/);
      }
    }
    expect(safeClean(s)).toContain('human...');
    expect(postprocess(s, { light: true, synonymIntensity: 0 })).toContain('human...');
  });
});

describe('no capital after abbreviations', () => {
  const s = 'Another important idea is Retrieval-Augmented Generation, introduced by Lewis et al. in 2020.';

  it('keeps "et al. in" lowercase through the whole chain', () => {
    for (let i = 0; i < RUNS; i++) {
      for (const intensity of INTENSITIES) {
        expect(pipeline(s, intensity)).toContain('Lewis et al. in 2020');
      }
    }
    expect(applyHumanizeTransforms(s, { style: 'humanize' })).toContain('et al. in 2020');
  });

  it('keeps "vs. message" and "e.g. a" lowercase', () => {
    const t = 'Add business-hours routing (live transfer in hours vs. message and alert after hours). Use a queue, e.g. a Redis job queue.';
    for (const intensity of INTENSITIES) {
      const out = pipeline(t, intensity);
      expect(out).toContain('vs. message');
      expect(out).toContain('e.g. a');
    }
  });

  it('does not capitalize a URL after a sentence', () => {
    const out = intensityPostprocess('Voice agent platform for phone call automation. https://www.retellai.com/', 'aggressive');
    expect(out).toContain(' https://www.retellai.com/');
  });
});

describe('no dropped words and no fragments', () => {
  const PARAGRAPH = [
    'Google Duplex, introduced by Leviathan and Matias in 2018, was a step forward, and it showed that an AI could have conversations over the phone, book appointments, and do other simple tasks for its users.',
    'A system that is simple to use, keeps each business\'s data separate, allows white-label branding, gives businesses a way to capture leads, and lets humans step in when needed, all in one place, is missing.',
    'These let developers build AI phone agents for both inbound and outgoing calls. This shows that these systems are not only possible but also useful in everyday life.',
    'Instead of relying on its own general knowledge, it pulls information from the right source.',
  ].join('\n\n');

  it('keeps every meaning-carrying word and never makes "Is missing." / "Do other" fragments', () => {
    for (let i = 0; i < RUNS; i++) {
      for (const intensity of INTENSITIES) {
        const out = pipeline(PARAGRAPH, intensity);
        expect(out).not.toMatch(/\. Is missing\./);
        expect(out).not.toMatch(/\. (?:And )?Do other/);
        expect(out).toMatch(/all in one place, is missing\./);
        expect(out).toContain('inbound and outgoing');
        expect(out).toMatch(/(?:not|n't) (?:only|just) possible but also/);
        expect(out).not.toMatch(/both possible/);
        expect(out).toMatch(/Instead of relying/);
      }
    }
  });

  it('keeps text after the last period of a paragraph (aggressive splitter)', () => {
    // "Mr. Munawar Hussain, Assistant Professor" used to come back as "Mr."
    for (let i = 0; i < RUNS; i++) {
      expect(intensityPostprocess('Supervisor Mr. Munawar Hussain, Assistant Professor', 'aggressive'))
        .toContain('Munawar Hussain, Assistant Professor');
      expect(intensityPostprocess('1. Introduction', 'aggressive')).toBe('1. Introduction');
      expect(intensityPostprocess('6. Retell AI. (n.d.). Voice agent platform.', 'aggressive'))
        .toContain('(n.d.)');
    }
  });

  it('splitAtSafeConjunction keeps the conjunction and only splits before a new clause', () => {
    const noSubject = 'It could book appointments for the clinic during the day, and do other simple tasks for the front desk.';
    expect(splitAtSafeConjunction(noSubject)).toBe(noSubject);
    const listy = 'A system that is simple to use, keeps each business\'s data separate, all in one place, is missing.';
    expect(splitAtSafeConjunction(listy)).toBe(listy);
    expect(splitAtSafeConjunction('The voice sounded very human and natural on every call, but it was not open to everyone at all.'))
      .toBe('The voice sounded very human and natural on every call. But it was not open to everyone at all.');
  });

  it('offline re-humanizer keeps "because" / "which" when splitting a long sentence', () => {
    const s = 'Small clinics and salons often miss incoming calls during busy hours at the front desk, because the staff are attending to walk-in patients and clients who arrive without any appointment at all.';
    const out = localRehumanizeSentence(s, 0, { style: 'academic' });
    expect(out).toContain('because the staff');
  });
});

describe('paragraph breaks survive', () => {
  const TWO = 'The project will use an approach inspired by Agile. It will be organized around the two FYP deliverables.\n\nSMARTCALL.AI will be built as a web application. The backend will run on Node.js.';

  it('postprocess, intensity passes and scrubAIText keep "\\n\\n"', () => {
    for (let i = 0; i < RUNS; i++) {
      for (const intensity of INTENSITIES) {
        expect(pipeline(TWO, intensity).split('\n\n')).toHaveLength(2);
      }
    }
  });

  it('applyHumanizeTransforms keeps "\\n\\n" and trailing text', () => {
    expect(applyHumanizeTransforms(TWO, { style: 'humanize' }).split('\n\n')).toHaveLength(2);
    expect(applyHumanizeTransforms('It is done. Trailing words without a period', { style: 'academic' }))
      .toContain('Trailing words without a period');
  });
});

describe('collocation table', () => {
  const targets = (from: string) => COLLOCATIONS.find((c) => c.from === from)?.to ?? [];
  it('"not only" never becomes "both", "implement" never becomes "start using"', () => {
    expect(targets('not only')).not.toContain('both');
    expect(targets('implement')).not.toContain('start using');
  });

  it('"Implement login" is never turned into "Start using login"', () => {
    for (let i = 0; i < RUNS; i++) {
      expect(pipeline('Implement login, role-based access and the Super Admin panel.', 'medium'))
        .not.toMatch(/start using login/i);
    }
  });
});
