import { ApiKeys, HistoryEntry } from './types';
// Note: HistoryEntry fields are optional at storage level for backwards compatibility

const KEYS = {
  API_KEYS: 'stealthhumanizer_api_keys',
  HISTORY: 'stealthhumanizer_history',
  THEME: 'stealthhumanizer_theme',
  VISITED: 'stealthhumanizer_visited',
  PREFERRED_MODEL: 'stealthhumanizer_preferred_model',
};

function encode(data: string): string {
  return btoa(unescape(encodeURIComponent(data)));
}

function decode(data: string): string {
  return decodeURIComponent(escape(atob(data)));
}

// Local development only: each NEXT_PUBLIC_DEV_<PROVIDER>_API_KEY (in
// .env.local) is copied into Settings once, as if the user had typed it, and
// Gemini becomes the selected provider if none was picked. The user can change
// or delete a key in Settings afterwards; the seeded list stops it from coming
// back. Production builds never read the variables, so the keys are not
// bundled into the site. Each variable must be written out in full so Next.js
// can inline it.
const IS_DEV = process.env.NODE_ENV === 'development';
const DEV_KEYS: Record<string, string | undefined> = IS_DEV
  ? {
      gemini: process.env.NEXT_PUBLIC_DEV_GEMINI_API_KEY,
      groq: process.env.NEXT_PUBLIC_DEV_GROQ_API_KEY,
      mistral: process.env.NEXT_PUBLIC_DEV_MISTRAL_API_KEY,
      openrouter: process.env.NEXT_PUBLIC_DEV_OPENROUTER_API_KEY,
    }
  : {};
// Old flag: set once Gemini had been seeded under the single-key version.
const LEGACY_DEV_SEEDED_FLAG = 'stealthhumanizer_dev_key_seeded';
const DEV_SEEDED_LIST = 'stealthhumanizer_dev_keys_seeded';

function seedDevApiKey(): void {
  const pending = Object.entries(DEV_KEYS).filter(([, v]) => v?.trim());
  if (pending.length === 0) return;
  try {
    let seeded: string[] = [];
    try { seeded = JSON.parse(localStorage.getItem(DEV_SEEDED_LIST) || '[]'); } catch { seeded = []; }
    if (localStorage.getItem(LEGACY_DEV_SEEDED_FLAG) && !seeded.includes('gemini')) seeded.push('gemini');

    const todo = pending.filter(([id]) => !seeded.includes(id));
    if (todo.length === 0) return;

    const raw = localStorage.getItem(KEYS.API_KEYS);
    let keys: ApiKeys = {};
    if (raw) {
      try { keys = JSON.parse(decode(raw)); } catch { keys = JSON.parse(raw); }
    }
    for (const [id, value] of todo) {
      if (!keys[id]?.trim()) keys[id] = value!.trim();
      seeded.push(id);
    }
    localStorage.setItem(KEYS.API_KEYS, encode(JSON.stringify(keys)));
    localStorage.setItem(DEV_SEEDED_LIST, JSON.stringify(seeded));
    if (keys.gemini?.trim() && !localStorage.getItem(KEYS.PREFERRED_MODEL)) {
      localStorage.setItem(KEYS.PREFERRED_MODEL, 'gemini');
    }
  } catch {
    // Storage unavailable: just skip seeding.
  }
}

// API Keys
export function getApiKeys(): ApiKeys {
  if (typeof window === 'undefined') return {};
  seedDevApiKey();
  try {
    const stored = localStorage.getItem(KEYS.API_KEYS);
    if (!stored) return {};
    // Support both legacy plain JSON and new encoded format
    try {
      return JSON.parse(decode(stored));
    } catch {
      return JSON.parse(stored);
    }
  } catch {
    return {};
  }
}

export function setApiKeys(keys: ApiKeys): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(KEYS.API_KEYS, encode(JSON.stringify(keys)));
}

export function clearApiKeys(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(KEYS.API_KEYS);
}

// Preferred model selection — persisted so a user who picks their own provider
// (e.g. Gemini) keeps it across reloads instead of silently falling back to the
// default free model while their key sits unused.
export function getPreferredModel(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(KEYS.PREFERRED_MODEL);
  } catch {
    return null;
  }
}

export function setPreferredModel(model: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(KEYS.PREFERRED_MODEL, model);
  } catch {}
}

// History
const MAX_HISTORY_ITEMS = 50;

export function getHistory(): HistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const stored = localStorage.getItem(KEYS.HISTORY);
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
}

export function addToHistory(entry: Partial<HistoryEntry> & { originalText: string; humanizedText: string }): HistoryEntry {
  const history = getHistory();
  const defaults: HistoryEntry = {
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    originalText: entry.originalText,
    humanizedText: entry.humanizedText,
    options: {
      style: 'academic',
      model: 'gemini',
      targetScore: 90,
      language: 'en',
    },
  };
  const newEntry = { ...defaults, ...entry, id: defaults.id, timestamp: defaults.timestamp };

  // Add to beginning, keep max items
  const updated = [newEntry, ...history].slice(0, MAX_HISTORY_ITEMS);

  if (typeof window !== 'undefined') {
    localStorage.setItem(KEYS.HISTORY, JSON.stringify(updated));
  }

  return newEntry;
}

export function deleteHistoryEntry(id: string): void {
  if (typeof window === 'undefined') return;
  const history = getHistory();
  const updated = history.filter(entry => entry.id !== id);
  localStorage.setItem(KEYS.HISTORY, JSON.stringify(updated));
}

export function clearHistory(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(KEYS.HISTORY);
}

// Theme
export function getSystemThemePreference(): 'dark' | 'light' {
  if (typeof window === 'undefined') return 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function getTheme(): 'dark' | 'light' {
  if (typeof window === 'undefined') return 'dark';
  const stored = localStorage.getItem(KEYS.THEME);
  if (stored === 'system') return getSystemThemePreference();
  return (stored === 'light' || stored === 'dark') ? stored : getSystemThemePreference();
}

export function setTheme(theme: 'dark' | 'light' | 'system'): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(KEYS.THEME, theme);
}

export function onSystemThemeChange(callback: (theme: 'dark' | 'light') => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = (e: MediaQueryListEvent) => callback(e.matches ? 'dark' : 'light');
  mql.addEventListener('change', handler);
  return () => mql.removeEventListener('change', handler);
}

// Visited flag
export function hasVisited(): boolean {
  if (typeof window === 'undefined') return false;
  return localStorage.getItem(KEYS.VISITED) === 'true';
}

export function markVisited(): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(KEYS.VISITED, 'true');
}

// Word count utility
export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(word => word.length > 0).length;
}

// Group `pieces` (each keeping its own trailing whitespace) into chunks of at
// most `maxWords` words. A piece that is too big on its own is handed to
// `splitBig`. Chunks are exact slices of the original text, so line and
// paragraph breaks inside a chunk are preserved.
function packPieces(pieces: string[], maxWords: number, splitBig: (piece: string) => string[]): string[] {
  const chunks: string[] = [];
  let current = '';
  let currentWords = 0;
  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
    currentWords = 0;
  };
  for (const piece of pieces) {
    const words = countWords(piece);
    if (words > maxWords) {
      flush();
      chunks.push(...splitBig(piece));
      continue;
    }
    if (currentWords + words > maxWords) flush();
    current += piece;
    currentWords += words;
  }
  flush();
  return chunks;
}

// Text chunking for long texts. Splits on paragraph breaks first, then on
// sentence ends, and only cuts between words as a last resort. Callers join
// chunks back with a blank line, which matches the paragraph-break cuts.
export function chunkText(text: string, maxWords: number = 2500): string[] {
  if (countWords(text) <= maxWords) return [text];

  const byWords = (piece: string) => packPieces(piece.match(/\S+\s*/g) || [], maxWords, (w) => [w.trim()]);
  const bySentences = (piece: string) =>
    packPieces(piece.match(/[^.!?]+(?:[.!?]+["'”’)\]]*\s*|$)/g) || [piece], maxWords, byWords);

  // Paragraphs, each keeping the blank-line separator that follows it.
  const parts = text.split(/(\n[ \t]*\n\s*)/);
  const paragraphs: string[] = [];
  for (let i = 0; i < parts.length; i += 2) paragraphs.push(parts[i] + (parts[i + 1] || ''));

  return packPieces(paragraphs, maxWords, bySentences);
}

// Format date
export function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// Download utilities
export function downloadAsTxt(text: string, filename: string): void {
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function downloadAsDocx(text: string, filename: string): void {
  // HTML-escape user content to prevent XSS
  function escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  const safeFilename = escapeHtml(filename);
  const safeText = escapeHtml(text);

  // Simple DOCX format (just wrapped text)
  const docContent = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office"
          xmlns:w="urn:schemas-microsoft-com:office:word"
          xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="utf-8">
        <title>${safeFilename}</title>
      </head>
      <body>
        ${safeText.split('\n').map(p => `<p>${p}</p>`).join('\n')}
      </body>
    </html>
  `;

  const blob = new Blob([docContent], { type: 'application/msword' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.doc`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function downloadAsMarkdown(text: string, filename: string): void {
  const blob = new Blob([text], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
