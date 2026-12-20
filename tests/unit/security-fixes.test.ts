import { afterEach, describe, expect, it } from 'vitest';
import { getClientIp } from '../../lib/rate-limit';
import { chunkText } from '../../lib/storage';
import { replaceSentencesInText } from '../../lib/rehumanize';
import { webProviderBlockReason, firstBlockedProvider } from '../../lib/server/web-provider-guard';

const ENV_KEYS = ['VERCEL', 'TRUSTED_PROXY_HOPS', 'ALLOW_SERVER_LOCAL_PROVIDERS', 'NODE_ENV'] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const env = process.env as Record<string, string | undefined>;

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete env[k];
    else env[k] = saved[k];
  }
});

describe('getClientIp', () => {
  it('ignores client-forged left-most X-Forwarded-For entries', () => {
    delete env.VERCEL;
    const h = new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' });
    expect(getClientIp(h)).toBe('203.0.113.9');
  });
  it('respects TRUSTED_PROXY_HOPS', () => {
    delete env.VERCEL;
    env.TRUSTED_PROXY_HOPS = '2';
    const h = new Headers({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9, 10.0.0.2' });
    expect(getClientIp(h)).toBe('203.0.113.9');
  });
  it('uses the Vercel platform header on Vercel', () => {
    env.VERCEL = '1';
    const h = new Headers({ 'x-forwarded-for': '6.6.6.6', 'x-vercel-forwarded-for': '198.51.100.7' });
    expect(getClientIp(h)).toBe('198.51.100.7');
  });
});

describe('chunkText', () => {
  it('returns short text unchanged', () => {
    expect(chunkText('One.\n\nTwo.', 10)).toEqual(['One.\n\nTwo.']);
  });
  it('keeps paragraph and line breaks inside chunks', () => {
    const text = 'a b c.\nd e.\n\nf g h.\n\ni j k l.';
    const chunks = chunkText(text, 6);
    expect(chunks).toEqual(['a b c.\nd e.', 'f g h.', 'i j k l.']);
    expect(chunks.join('\n\n')).toBe(text);
  });
  it('splits an oversized paragraph on sentences, then words', () => {
    const para = 'one two three. four five six. ' + Array.from({ length: 12 }, (_, i) => `w${i}`).join(' ');
    const chunks = chunkText(para, 5);
    for (const c of chunks) expect(c.split(/\s+/).length).toBeLessThanOrEqual(5);
    expect(chunks.join(' ').split(/\s+/)).toEqual(para.split(/\s+/));
  });
});

describe('replaceSentencesInText', () => {
  it('inserts replacements literally, even with $ patterns', () => {
    const out = replaceSentencesInText('Price is high. End.', [
      { original: 'Price is high.', replacement: 'It costs $$5 and $& more.' },
    ]);
    expect(out).toBe('It costs $$5 and $& more. End.');
  });
});

describe('webProviderBlockReason', () => {
  it('always blocks CLI runners', () => {
    expect(webProviderBlockReason('claude-code')).toMatch(/CLI runner/);
  });
  it('blocks server-local providers in production unless enabled', () => {
    env.NODE_ENV = 'production';
    delete env.ALLOW_SERVER_LOCAL_PROVIDERS;
    expect(webProviderBlockReason('ollama')).toMatch(/ALLOW_SERVER_LOCAL_PROVIDERS/);
    expect(firstBlockedProvider(['gemini', 'lm-studio'])).toMatch(/lm-studio/);
    env.ALLOW_SERVER_LOCAL_PROVIDERS = 'true';
    expect(webProviderBlockReason('ollama')).toBeNull();
  });
  it('allows normal HTTP providers', () => {
    expect(webProviderBlockReason('gemini')).toBeNull();
  });
});
