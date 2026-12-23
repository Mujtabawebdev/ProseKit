// Meaning-safe splitting of an over-long sentence into two.
//
// Earlier splitters in postprocess / local-humanizer / rehumanize cut at
// ", and|but|which|because|..." and DROPPED the connective, or cut at a random
// comma. That produced subject-less fragments and lost meaning:
//   "It could book appointments, and do other simple tasks."
//     -> "It could book appointments. Do other simple tasks."
//   "A system that ..., all in one place, is missing."
//     -> "... All in one place. Is missing."
//   "X, because Y" -> "X. Y."   (causal link lost)
//
// The only split made here is at a coordinating ", and|but|so|yet" that is
// followed by a word that can open an independent clause (a pronoun,
// determiner or proper noun), and the conjunction is KEPT ("But it was ...").
// Everything else is left as one sentence.

const CLAUSE_OPENER =
  /^(?:it|its|they|their|this|that|these|those|he|she|we|you|i|there|the|a|an|each|every|many|most|some|such|no|one|all|both|our|his|her|[A-Z][a-zA-Z]+)\b/;

/**
 * Split `sentence` once at a safe coordinator if both halves are long enough.
 * Returns the sentence unchanged when no safe split point exists.
 */
export function splitAtSafeConjunction(
  sentence: string,
  opts: { minHeadChars?: number; minTailChars?: number } = {},
): string {
  const minHead = opts.minHeadChars ?? 40;
  const minTail = opts.minTailChars ?? 20;
  const text = sentence.trim();
  const re = /,\s+(and|but|so|yet)\s+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const head = text.slice(0, m.index).trim();
    const tail = text.slice(m.index + m[0].length).trim();
    if (head.length < minHead || tail.length < minTail) continue;
    if (!CLAUSE_OPENER.test(tail)) continue;
    const conj = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
    const headEnd = /[.!?]$/.test(head) ? head : `${head}.`;
    return `${headEnd} ${conj} ${tail}`;
  }
  return sentence;
}
