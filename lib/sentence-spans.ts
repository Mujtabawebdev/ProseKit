// Split text into sentences while keeping each sentence's exact position in
// the original string, so a single sentence can be replaced in place.

export interface SentenceSpan {
  start: number;
  end: number;
  text: string;
}

// Words that end with a period but don't end a sentence.
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'al', 'fig', 'figs', 'no', 'nos',
  'vol', 'pp', 'p', 'ed', 'eds', 'eq', 'approx', 'dept', 'univ', 'inc', 'ltd', 'co', 'corp', 'jan',
  'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'ref', 'refs', 'ch',
]);

function isAbbreviation(text: string, dotIndex: number): boolean {
  // The token right before the period.
  const before = text.slice(0, dotIndex).match(/([A-Za-z][A-Za-z.]*)$/);
  if (!before) return false;
  const token = before[1];
  if (/^[A-Z]$/.test(token)) return true; // initial: "Lewis, P."
  if (/^([a-z]\.)+[a-z]$/i.test(token)) return true; // "e.g", "i.e", "U.S"
  return ABBREVIATIONS.has(token.toLowerCase());
}

/**
 * Sentence spans of `text`. A sentence ends at . ! or ? (plus closing quotes
 * or brackets) followed by whitespace or the end of the text. Periods inside
 * tokens ("SMARTCALL.AI", "3.5") and common abbreviations do not split.
 * Leading/trailing whitespace is excluded from each span.
 */
export function splitSentenceSpans(text: string): SentenceSpan[] {
  const spans: SentenceSpan[] = [];
  const pushSpan = (from: number, to: number) => {
    let s = from;
    let e = to;
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (e > s) spans.push({ start: s, end: e, text: text.slice(s, e) });
  };

  const boundary = /[.!?]+["'”’)\]]*(?=\s|$)/g;
  let from = 0;
  let m: RegExpExecArray | null;
  while ((m = boundary.exec(text))) {
    const end = m.index + m[0].length;
    if (m[0][0] === '.' && m[0].length === 1 && isAbbreviation(text, m.index)) continue;
    // Next sentence should start with a capital, digit, quote or bracket;
    // otherwise (e.g. "approx. ten") keep going.
    const next = text.slice(end).match(/^\s+(\S)/);
    if (next && /[a-z]/.test(next[1])) continue;
    pushSpan(from, end);
    from = end;
  }
  pushSpan(from, text.length);
  return spans;
}

export function normalizeSentence(s: string): string {
  return s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^a-z0-9']+/g, ' ').trim();
}

/** Share of `a`'s words that also appear in `b` (0-1). */
export function wordOverlap(a: string, b: string): number {
  const wa = normalizeSentence(a).split(' ').filter(Boolean);
  if (!wa.length) return 0;
  const wb = new Set(normalizeSentence(b).split(' ').filter(Boolean));
  return wa.filter((w) => wb.has(w)).length / wa.length;
}
