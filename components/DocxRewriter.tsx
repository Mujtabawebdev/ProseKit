'use client';

// "Word Fix": rewrite only chosen sentences of a Word file and download it in
// its original format. Every sentence of the body paragraphs is scored by the
// local detector; likely-AI ones are pre-selected, the user adjusts the
// selection (by clicking, or by pasting sentences from any report), and only
// the selected sentences are rewritten. All other text and formatting stays
// exactly as it was in the uploaded file.

import { useMemo, useRef, useState } from 'react';
import { FileDown, Upload, Wand2, RotateCcw, ClipboardPaste, CheckSquare, Square } from 'lucide-react';
import { detectAI } from '@/lib/detector';
import { BASE_PATH } from '@/lib/base-path';
import { getApiKeys, getPreferredModel } from '@/lib/storage';
import { splitSentenceSpans, normalizeSentence, wordOverlap } from '@/lib/sentence-spans';
import type { DocxTemplate, SentenceEdit } from '@/lib/docx-template';

interface DocxRewriterProps {
  showToast: (type: 'success' | 'error' | 'info' | 'warning', message: string) => void;
  onGoToSettings?: () => void;
}

type Cls = 'ai' | 'maybe' | 'human';

interface Sentence {
  id: string;
  paragraph: number;
  start: number;
  end: number;
  text: string;
  cls: Cls;
  score: number;
}

const BATCH = 25;
const FREE_MODELS = new Set(['rudra-free', 'pro-academic', 'privacy']);

/** Provider + key to use, following the user's saved preference. */
function getCredentials(): { model: string; apiKey: string } | null {
  const keys = getApiKeys();
  const has = (id: string) => !!keys[id]?.trim();
  const preferred = getPreferredModel() || '';
  if (FREE_MODELS.has(preferred)) return { model: preferred, apiKey: 'pre-configured' };
  if (preferred && has(preferred)) return { model: preferred, apiKey: keys[preferred]!.trim() };
  const first = Object.keys(keys).find(has);
  return first ? { model: first, apiKey: keys[first]!.trim() } : null;
}

function classify(paragraphText: string, spans: ReturnType<typeof splitSentenceSpans>): Array<{ cls: Cls; score: number }> {
  // Score in paragraph context, then match the detector's sentences to ours.
  const detected = detectAI(paragraphText).sentences.map((s) => ({ norm: normalizeSentence(s.text), s }));
  return spans.map((span) => {
    const norm = normalizeSentence(span.text);
    const hit = detected.find((d) => d.norm === norm) || detected.find((d) => d.norm.includes(norm) || norm.includes(d.norm));
    const res = hit?.s ?? detectAI(span.text).sentences[0];
    return { cls: (res?.classification ?? 'human') as Cls, score: res?.score ?? 100 };
  });
}

export default function DocxRewriter({ showToast, onGoToSettings }: DocxRewriterProps) {
  const [template, setTemplate] = useState<DocxTemplate | null>(null);
  const [sentences, setSentences] = useState<Sentence[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rewrites, setRewrites] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [progress, setProgress] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const byParagraph = useMemo(() => {
    const map = new Map<number, Sentence[]>();
    for (const s of sentences) {
      if (!map.has(s.paragraph)) map.set(s.paragraph, []);
      map.get(s.paragraph)!.push(s);
    }
    return Array.from(map.entries());
  }, [sentences]);

  const counts = useMemo(() => ({
    ai: sentences.filter((s) => s.cls === 'ai').length,
    maybe: sentences.filter((s) => s.cls === 'maybe').length,
    rewritten: Object.keys(rewrites).length,
  }), [sentences, rewrites]);

  const handleFile = async (file: File) => {
    if (!/\.docx$/i.test(file.name)) { showToast('error', 'Please upload a Word .docx file.'); return; }
    if (file.size > 10 * 1024 * 1024) { showToast('error', 'File too large. Maximum size is 10MB.'); return; }
    setLoading(true);
    try {
      const { createDocxTemplate } = await import('@/lib/docx-template');
      const tpl = await createDocxTemplate(file);
      const all: Sentence[] = [];
      tpl.rawParagraphs.forEach((para, pi) => {
        const spans = splitSentenceSpans(para);
        const scores = classify(para, spans);
        spans.forEach((sp, si) => all.push({ id: `${pi}:${si}`, paragraph: pi, start: sp.start, end: sp.end, text: sp.text, ...scores[si] }));
      });
      setTemplate(tpl);
      setSentences(all);
      setRewrites({});
      setSelected(new Set(all.filter((s) => s.cls === 'ai').map((s) => s.id)));
      const ai = all.filter((s) => s.cls === 'ai').length;
      showToast('success', `${file.name}: ${all.length} sentences checked, ${ai} look like AI and are pre-selected.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Could not read the Word file');
    } finally {
      setLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const selectWhere = (pred: (s: Sentence) => boolean) => setSelected(new Set(sentences.filter(pred).map((s) => s.id)));

  // Select sentences pasted from any report (one or more per line).
  const applyPaste = () => {
    const pasted = pasteText.split(/\n+/).flatMap((line) => splitSentenceSpans(line).map((s) => s.text)).filter((s) => s.split(/\s+/).length >= 3);
    if (!pasted.length) { showToast('warning', 'Paste at least one sentence.'); return; }
    const next = new Set(selected);
    let found = 0;
    for (const p of pasted) {
      let best: Sentence | null = null;
      let bestScore = 0;
      for (const s of sentences) {
        const score = Math.min(wordOverlap(p, s.text), wordOverlap(s.text, p) + 0.25);
        if (score > bestScore) { bestScore = score; best = s; }
      }
      if (best && bestScore >= 0.7) { next.add(best.id); found++; }
    }
    setSelected(next);
    showToast(found ? 'success' : 'warning', `Matched ${found} of ${pasted.length} pasted sentences.`);
    if (found) { setPasteOpen(false); setPasteText(''); }
  };

  const handleRewrite = async () => {
    const creds = getCredentials();
    if (!creds) {
      showToast('warning', 'Add an API key in Settings first (for example a free Gemini key).');
      onGoToSettings?.();
      return;
    }
    const todo = sentences.filter((s) => selected.has(s.id) && !rewrites[s.id]);
    if (!todo.length) { showToast('info', 'Nothing new to rewrite: select some sentences first.'); return; }
    setRewriting(true);
    const next = { ...rewrites };
    let done = 0;
    let failed = 0;
    try {
      for (let i = 0; i < todo.length; i += BATCH) {
        const batch = todo.slice(i, i + BATCH);
        setProgress(`Rewriting ${Math.min(i + BATCH, todo.length)} of ${todo.length}…`);
        const resp = await fetch(`${BASE_PATH}/api/rehumanize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ flaggedSentences: batch.map((s) => s.text), style: 'humanize', model: creds.model, apiKey: creds.apiKey }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data?.success) throw new Error(data?.error || `Rewrite failed (HTTP ${resp.status})`);
        const reps: Array<{ original: string; replacement: string }> = data.replacements || [];
        for (const s of batch) {
          const r = reps.find((x) => x.original.trim() === s.text.trim());
          const replacement = r?.replacement?.replace(/\s+/g, ' ').trim();
          if (replacement && replacement !== s.text) { next[s.id] = replacement; done++; } else failed++;
        }
        setRewrites({ ...next });
      }
      showToast(failed ? 'warning' : 'success', `Rewrote ${done} sentences${failed ? `; ${failed} came back unchanged` : ''}.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Rewrite failed');
    } finally {
      setRewriting(false);
      setProgress('');
    }
  };

  const revert = (id: string) => setRewrites((prev) => { const n = { ...prev }; delete n[id]; return n; });

  const handleDownload = async () => {
    if (!template) return;
    const edits: SentenceEdit[] = sentences
      .filter((s) => rewrites[s.id])
      .map((s) => ({ paragraph: s.paragraph, start: s.start, end: s.end, replacement: rewrites[s.id] }));
    if (!edits.length) { showToast('info', 'No rewritten sentences yet.'); return; }
    try {
      const { buildDocxWithSentenceEdits, humanizedFileName } = await import('@/lib/docx-template');
      const blob = await buildDocxWithSentenceEdits(template, edits);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = humanizedFileName(template.fileName);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('success', `Downloaded with ${edits.length} sentences changed; everything else is unchanged.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Could not create the Word file');
    }
  };

  const chipClass = (s: Sentence) => {
    const sel = selected.has(s.id);
    const base = s.cls === 'ai' ? 'bg-cyan-400/15 border-cyan-400/40' : s.cls === 'maybe' ? 'bg-yellow-400/10 border-yellow-400/30' : 'bg-transparent border-transparent';
    return `${base} ${sel ? 'ring-2 ring-accent-500' : ''}`;
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h2 className="text-2xl font-bold text-white flex items-center gap-2">
          <Wand2 className="w-6 h-6 text-accent-400" /> Word Fix
        </h2>
        <p className="text-dark-400 mt-1">
          Upload a Word file, choose the sentences to rewrite, and download it in its original format. Only the chosen sentences change.
        </p>
      </div>

      {/* Upload */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files[0]; if (f) handleFile(f); }}
        className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors ${dragOver ? 'border-accent-500 bg-accent-500/5' : 'border-dark-700/60 bg-dark-800/30'}`}
      >
        <button onClick={() => fileInputRef.current?.click()} disabled={loading}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-gradient-to-r from-accent-500 to-accent-600 text-white text-sm font-medium disabled:opacity-50">
          <Upload className="w-4 h-4" /> {loading ? 'Reading…' : template ? 'Upload another .docx' : 'Upload .docx'}
        </button>
        <input ref={fileInputRef} type="file" accept=".docx" className="hidden" onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])} />
        <p className="text-xs text-dark-500 mt-2">
          {template ? template.fileName : 'or drop the file here.'} Headings, tables, images and references are never changed.
        </p>
      </div>

      {template && (
        <>
          {/* Controls */}
          <div className="flex flex-wrap items-center gap-2 bg-dark-800/50 border border-dark-700/50 rounded-xl p-4">
            <span className="text-sm text-dark-300 mr-2">
              <b className="text-white">{sentences.length}</b> sentences · <span className="text-cyan-300">{counts.ai} likely AI</span> · <span className="text-yellow-300">{counts.maybe} uncertain</span> · <b className="text-accent-300">{selected.size}</b> selected
            </span>
            <button onClick={() => selectWhere((s) => s.cls === 'ai')} className="px-3 py-1.5 rounded-lg bg-dark-700 hover:bg-dark-600 text-xs text-white">Select AI</button>
            <button onClick={() => selectWhere((s) => s.cls !== 'human')} className="px-3 py-1.5 rounded-lg bg-dark-700 hover:bg-dark-600 text-xs text-white">AI + uncertain</button>
            <button onClick={() => setSelected(new Set())} className="px-3 py-1.5 rounded-lg bg-dark-700 hover:bg-dark-600 text-xs text-white">Clear</button>
            <button onClick={() => setPasteOpen((v) => !v)} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-dark-700 hover:bg-dark-600 text-xs text-white">
              <ClipboardPaste className="w-3.5 h-3.5" /> Select by pasting
            </button>
            <div className="flex-1" />
            <button onClick={handleRewrite} disabled={rewriting || selected.size === 0}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-accent-500 to-accent-600 text-white text-sm font-medium disabled:opacity-50">
              <Wand2 className="w-4 h-4" /> {rewriting ? progress || 'Rewriting…' : `Rewrite selected (${selected.size})`}
            </button>
            <button onClick={handleDownload} disabled={counts.rewritten === 0}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-dark-700 hover:bg-dark-600 text-white text-sm disabled:opacity-50">
              <FileDown className="w-4 h-4" /> Download Word ({counts.rewritten})
            </button>
          </div>

          {pasteOpen && (
            <div className="bg-dark-800/50 border border-dark-700/50 rounded-xl p-4 space-y-2">
              <p className="text-xs text-dark-400">Paste sentences (for example the highlighted ones from any detector report). Each one is matched to the closest sentence in your file and selected.</p>
              <textarea value={pasteText} onChange={(e) => setPasteText(e.target.value)} rows={5}
                className="w-full p-3 bg-dark-900/60 border border-dark-700/50 rounded-lg text-sm text-white resize-y focus:outline-none focus:ring-2 focus:ring-accent-500/50" />
              <button onClick={applyPaste} className="px-4 py-2 rounded-lg bg-accent-500/20 hover:bg-accent-500/30 text-accent-300 text-sm">Select matching sentences</button>
            </div>
          )}

          <p className="text-xs text-dark-500">
            Click a sentence to select or unselect it. <span className="text-cyan-300">Blue</span> = likely AI, <span className="text-yellow-300">yellow</span> = uncertain (local estimate). Rewritten sentences show in green; use ↺ to undo one.
          </p>

          {/* Paragraphs */}
          <div className="space-y-3">
            {byParagraph.map(([pi, list]) => (
              <div key={pi} className="bg-dark-800/40 border border-dark-700/40 rounded-xl p-4 text-sm leading-7 text-dark-200">
                {list.map((s) => (
                  <span key={s.id} className="inline">
                    {rewrites[s.id] ? (
                      <span className="rounded px-1 bg-green-500/15 border border-green-500/30 text-green-100">
                        {rewrites[s.id]}
                        <button onClick={() => revert(s.id)} title={`Undo. Original: ${s.text}`} className="ml-1 text-green-300 hover:text-white align-middle">
                          <RotateCcw className="inline w-3 h-3" />
                        </button>
                      </span>
                    ) : (
                      <span onClick={() => toggle(s.id)} title={`Score ${s.score}% human · click to ${selected.has(s.id) ? 'unselect' : 'select'}`}
                        className={`cursor-pointer rounded px-1 border ${chipClass(s)}`}>
                        {selected.has(s.id) ? <CheckSquare className="inline w-3 h-3 mr-1 text-accent-400" /> : <Square className="inline w-3 h-3 mr-1 text-dark-600" />}
                        {s.text}
                      </span>
                    )}{' '}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
