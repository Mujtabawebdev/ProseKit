'use client';

import { useRef, useState } from 'react';
import { Search, CheckCircle, HelpCircle, BarChart3, Zap, BookOpen, Shield, Upload } from 'lucide-react';
import { detectAI, getClassificationColor, getScoreColor, getScoreBarColor } from '@/lib/detector';
import { getReadabilityLabel, getGradeLevelDescription } from '@/lib/readability';
import { SAMPLE_AI_TEXT } from '@/lib/prompts';
import { countWords } from '@/lib/storage';
import { BASE_PATH } from '@/lib/base-path';
import { FileDown } from 'lucide-react';
import { detectDocument, DETECT_API_MAX_CHARS, type DocumentDetection, type ChunkVerdict } from '@/lib/chunked-detection';

interface DetectorProps {
  showToast: (type: 'success' | 'error' | 'info' | 'warning', message: string) => void;
}

interface RudraResult {
  label: 'human' | 'ai';
  aiProbability: number;
  humanProbability: number;
  model: string;
  elapsedMs: number;
  source: string;
  verdict?: string;
}

export default function Detector({ showToast }: DetectorProps) {
  const [text, setText] = useState('');
  // Heuristic analysis (local, supplementary)
  const [heuristic, setHeuristic] = useState<ReturnType<typeof detectAI> | null>(null);
  // Real ML detector result (Rudra API → hosted RoBERTa)
  const [ml, setMl] = useState<RudraResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fileUploading, setFileUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Name of the uploaded file (for the report), and the exact text the
  // current results were computed from, so later edits can't mismatch them.
  const [fileName, setFileName] = useState('');
  const [analyzedText, setAnalyzedText] = useState('');
  const [exporting, setExporting] = useState<'pdf' | 'doc' | null>(null);
  // Document-level result: the text scored section by section.
  const [docResult, setDocResult] = useState<DocumentDetection | null>(null);
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  // Informational note (not an error), e.g. why the hosted check was skipped.
  const [notice, setNotice] = useState<string | null>(null);

  const handleExport = async (kind: 'pdf' | 'doc') => {
    if (!heuristic || !analyzedText) return;
    setExporting(kind);
    try {
      const { downloadReportPdf, downloadReportDoc } = await import('@/lib/detection-report');
      const data = {
        fileName: fileName || 'Pasted text',
        text: analyzedText,
        result: heuristic,
        mlAiProbability: ml && ml.source !== 'fallback' ? ml.aiProbability : undefined,
        mlModel: ml?.model,
      };
      if (kind === 'pdf') await downloadReportPdf(data);
      else downloadReportDoc(data);
      showToast('success', `Report downloaded (${kind === 'pdf' ? 'PDF' : 'Word'}).`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Could not create the report');
    } finally {
      setExporting(null);
    }
  };

  // Load a .docx / .pdf / .txt file's text into the box (same server-side
  // extraction the Humanizer tab uses).
  const handleFileUpload = async (file: File) => {
    if (file.size > 10 * 1024 * 1024) {
      showToast('error', 'File too large. Maximum size is 10MB.');
      return;
    }
    setFileUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const resp = await fetch(`${BASE_PATH}/api/upload`, { method: 'POST', body: formData });
      const raw = await resp.json().catch(() => ({}));
      if (!resp.ok || raw?.success === false) throw new Error(raw?.error || 'Upload failed');
      const data = raw.data ?? raw;
      setText(data.text);
      setFileName(data.name || file.name);
      setHeuristic(null);
      setMl(null);
      setDocResult(null);
      setError(null);
      setNotice(null);
      showToast('success', `Loaded ${data.name || file.name} (${countWords(data.text)} words). Click Analyze.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Failed to upload file');
    } finally {
      setFileUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDetect = async () => {
    const input = text;
    if (!input.trim()) { showToast('warning', 'Enter text to analyze.'); return; }
    setLoading(true);
    setError(null);
    setNotice(null);
    setMl(null);
    setHeuristic(null);
    setDocResult(null);

    // The hosted check accepts at most DETECT_API_MAX_CHARS characters (GPTZero
    // and similar APIs cap each request too). Longer documents are scored
    // locally, section by section, instead of failing with HTTP 400.
    if (input.length > DETECT_API_MAX_CHARS) {
      setNotice(`Long document (${input.length.toLocaleString()} characters): the hosted check takes up to ${DETECT_API_MAX_CHARS.toLocaleString()} characters, so this result comes from the built-in detector, scored section by section.`);
    } else {
      try {
        const r = await fetch(`${BASE_PATH}/api/detect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: input }),
        });
        const json = await r.json().catch(() => null);
        if (!r.ok || !json?.success) throw new Error(json?.error?.message || (typeof json?.error === 'string' ? json.error : '') || `HTTP ${r.status}`);
        const d = json.data;
        // Rudra (hosted) — source flag is authoritative; probability fields may
        // be missing, so fall back to `score`.
        if (d?.source === 'rudra') {
          const aiP = typeof d.aiProbability === 'number' ? d.aiProbability : d.score;
          const humanP = typeof d.humanProbability === 'number' ? d.humanProbability : (1 - aiP);
          setMl({
            label: d.verdict === 'generated' || d.label === 'ai' || aiP >= 0.5 ? 'ai' : 'human',
            aiProbability: aiP,
            humanProbability: humanP,
            model: d.model || 'fakespot-ai/roberta-base-ai-text-detection-v1',
            elapsedMs: d.elapsedMs || 0,
            source: 'rudra',
            verdict: d.verdict,
          });
        } else if (d?.source === 'gptzero') {
          setMl({
            label: (d.score ?? 0) >= 0.5 ? 'ai' : 'human',
            aiProbability: d.score ?? 0,
            humanProbability: 1 - (d.score ?? 0),
            model: 'GPTZero',
            elapsedMs: 0,
            source: 'gptzero',
            verdict: d.verdict,
          });
        } else if (typeof d?.score === 'number') {
          // No external detector configured: the server ran the same local
          // detector, so it is not shown as a separate verdict card.
          setMl({
            label: d.score >= 0.5 ? 'ai' : 'human',
            aiProbability: d.score,
            humanProbability: 1 - d.score,
            model: 'local detector (server-side fallback)',
            elapsedMs: 0,
            source: 'fallback',
            verdict: d.verdict,
          });
          setNotice('No external detector is set up on this server, so the result below comes from the built-in local detector.');
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Detection request failed');
      }
    }

    // Local analysis: section-by-section document score (headline) plus the
    // whole-text heuristic (metrics, readability, per-sentence view).
    setTimeout(() => {
      try {
        const doc = detectDocument(input);
        setDocResult(doc);
        setHeuristic(detectAI(input));
        setAnalyzedText(input);
        showToast('info', `Analysis complete: ${Math.round(doc.aiShare * 100)}% of the document is likely AI.`);
      } catch {
        showToast('error', 'Local analysis failed');
      }
      setLoading(false);
    }, 50);
  };

  // ML verdict drives the headline score; heuristic drives the secondary metrics.
  // External detector verdict only (the server fallback is the same local detector).
  const extMl = ml && ml.source !== 'fallback' ? ml : null;
  const _headlineScore = extMl ? Math.round(extMl.humanProbability * 100) : (heuristic ? heuristic.score : 0);
  const scoreColor = extMl
    ? (extMl.label === 'human' ? 'text-green-400' : 'text-red-400')
    : (heuristic ? getScoreColor(heuristic.score) : 'text-dark-400');
  const verdictLabel = extMl
    ? (extMl.label === 'human' ? 'Likely Human (ML verdict)' : 'Likely AI (ML verdict)')
    : (heuristic ? (heuristic.overallVerdict === 'human' ? 'Likely Human Patterns' : heuristic.overallVerdict === 'ai' ? 'Likely AI Patterns' : 'Mixed — Uncertain') : '');
  const verdictIcon = extMl
    ? (extMl.label === 'human' ? CheckCircle : HelpCircle)
    : (heuristic?.overallVerdict === 'human' ? CheckCircle : heuristic?.overallVerdict === 'ai' ? HelpCircle : CheckCircle);
  const readLabel = heuristic ? getReadabilityLabel(heuristic.readability.fleschReadingEase) : null;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white flex items-center gap-2">
            <Search className="w-6 h-6 text-accent-400" /> AI Detector
          </h2>
          <p className="text-dark-400 mt-1">
            Real ML detection via hosted RoBERTa + supplementary heuristic metrics (perplexity, burstiness, readability)
          </p>
        </div>
        <button onClick={() => { setText(SAMPLE_AI_TEXT); setFileName(''); showToast('info', 'Sample loaded!'); }}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-dark-800 hover:bg-dark-700 text-dark-300 text-sm self-start">
          <Zap className="w-4 h-4" /> Load Sample AI Text
        </button>
      </div>

      <div>
        <div className="flex items-center justify-between mb-2">
          <label className="text-sm font-medium text-dark-300">Text to Analyze</label>
          <div className="flex items-center gap-3">
            {text && <button onClick={() => { setText(''); setFileName(''); setHeuristic(null); setMl(null); setDocResult(null); setError(null); setNotice(null); }} className="text-xs text-dark-500 hover:text-dark-300">Clear</button>}
            <button onClick={() => fileInputRef.current?.click()} disabled={fileUploading}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-dark-800 hover:bg-dark-700 text-dark-400 hover:text-white transition-colors disabled:opacity-50">
              <Upload className="w-3 h-3" /> {fileUploading ? 'Loading...' : 'Upload Word / PDF'}
            </button>
            <input ref={fileInputRef} type="file" accept=".txt,.docx,.pdf" className="hidden"
              onChange={e => e.target.files?.[0] && handleFileUpload(e.target.files[0])} />
          </div>
        </div>
        <textarea value={text} onChange={e => setText(e.target.value)}
          onDragOver={e => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => {
            const file = e.dataTransfer.files[0];
            if (!file) return; // plain dragged text: let the textarea handle it
            e.preventDefault();
            setDragOver(false);
            handleFileUpload(file);
          }}
          placeholder="Paste text here, or drop / upload a .docx, .pdf or .txt file, to check if it's AI-generated..."
          className={`w-full h-48 p-4 bg-dark-800/50 border rounded-xl text-white placeholder-dark-500 resize-none focus:outline-none focus:ring-2 focus:ring-accent-500/50 text-sm ${dragOver ? 'border-accent-500' : 'border-dark-700/50'}`} />
        <div className="flex items-center justify-between mt-3">
          <span className="text-xs text-dark-500">{countWords(text)} words</span>
          <button onClick={handleDetect} disabled={loading || !text.trim()}
            className="flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-accent-500 to-accent-600 text-white font-medium shadow-lg shadow-accent-500/25 disabled:opacity-50">
            {loading ? <><Zap className="w-5 h-5 animate-pulse" /> Running ML detector...</> : <><Search className="w-5 h-5" /> Analyze</>}
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-xl p-4">
          <p className="text-sm text-yellow-300/90">{error}</p>
        </div>
      )}

      {notice && (
        <div className="bg-dark-800/50 border border-dark-700/50 rounded-xl p-4">
          <p className="text-sm text-dark-300">{notice}</p>
        </div>
      )}

      {docResult && <DocumentPanel doc={docResult} onlyFlagged={onlyFlagged} setOnlyFlagged={setOnlyFlagged} />}

      {ml && ml.source !== 'fallback' && (
        <div className="bg-gradient-to-br from-dark-800/80 to-dark-900/80 border border-accent-500/30 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-medium text-white flex items-center gap-2">
              <Shield className="w-5 h-5 text-accent-400" /> ML Detector Verdict
            </h3>
            {ml.source === 'rudra' && (
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-green-500/10 text-green-400 border border-green-500/20">
                hosted RoBERTa · free
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
            <div className="text-center">
              <div className={`text-6xl font-bold ${scoreColor} mb-2`}>
                {(ml.humanProbability * 100).toFixed(1)}%
              </div>
              <div className="text-sm text-dark-400">Human probability</div>
            </div>
            <div className="text-center">
              <div className={`text-6xl font-bold ${ml.label === 'ai' ? 'text-red-400' : 'text-dark-300'} mb-2`}>
                {(ml.aiProbability * 100).toFixed(1)}%
              </div>
              <div className="text-sm text-dark-400">AI probability</div>
            </div>
          </div>

          <div className="mt-4 pt-4 border-t border-dark-700/50 flex items-center justify-between text-sm">
            <span className="text-dark-300">
              Verdict: <span className={ml.label === 'human' ? 'text-green-400 font-medium' : 'text-red-400 font-medium'}>
                {ml.label === 'human' ? 'Likely Human' : 'Likely AI'}
              </span>
            </span>
            <span className="text-xs text-dark-500">
              {ml.model}{ml.elapsedMs > 0 && ` · ${ml.elapsedMs}ms`}
            </span>
          </div>
        </div>
      )}

      {heuristic && (
        <>
          {/* Download the analysis as a report */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-dark-800/50 border border-dark-700/50 rounded-xl p-4">
            <div>
              <p className="text-sm font-medium text-white">Download report</p>
              <p className="text-xs text-dark-500">Cover page, AI percentage and the full text with flagged sentences highlighted.</p>
            </div>
            <div className="flex gap-2">
              <button onClick={() => handleExport('pdf')} disabled={exporting !== null}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-dark-700 hover:bg-dark-600 text-white text-sm disabled:opacity-50">
                <FileDown className="w-4 h-4" /> {exporting === 'pdf' ? 'Creating...' : 'PDF'}
              </button>
              <button onClick={() => handleExport('doc')} disabled={exporting !== null}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-dark-700 hover:bg-dark-600 text-white text-sm disabled:opacity-50">
                <FileDown className="w-4 h-4" /> {exporting === 'doc' ? 'Creating...' : 'Word'}
              </button>
            </div>
          </div>

          {/* Heuristic score (secondary — gives the percentage shown historically) */}
          <div className="bg-dark-800/50 border border-dark-700/50 rounded-xl p-6">
            <div className="text-center mb-4">
              <div className="flex items-center justify-center gap-2 mb-2">
                {(() => { const Icon = verdictIcon; return <Icon className={`w-5 h-5 ${scoreColor}`} />; })()}
                <span className={`text-lg font-medium ${scoreColor}`}>{verdictLabel}</span>
              </div>
              <div className={`text-3xl font-bold ${getScoreColor(heuristic.score)} mb-1`}>{heuristic.score}%</div>
              <div className="text-xs text-dark-500">heuristic pattern score (supplementary)</div>
            </div>
            <div className="h-3 bg-dark-700 rounded-full overflow-hidden">
              <div className={`h-full rounded-full progress-bar ${getScoreBarColor(heuristic.score)}`} style={{ width: `${heuristic.score}%` }} />
            </div>
            <div className="flex justify-between mt-1 text-xs text-dark-500"><span>AI Generated</span><span>Human Written</span></div>
          </div>

          {/* Detection Metrics */}
          <div className="bg-dark-800/50 border border-dark-700/50 rounded-xl p-6">
            <h3 className="text-lg font-medium text-white flex items-center gap-2 mb-4">
              <BarChart3 className="w-5 h-5 text-accent-400" /> Heuristic Analysis
            </h3>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {[
                { label: 'Burstiness', value: heuristic.analysis.burstiness, desc: 'Sentence variation', good: true },
                { label: 'Vocab Diversity', value: heuristic.analysis.vocabularyDiversity, desc: 'Unique words', good: true },
                { label: 'Perplexity', value: heuristic.analysis.perplexity, desc: 'Predictability', good: true },
                { label: 'Sentence Variation', value: heuristic.analysis.sentenceLengthVariation, desc: 'Length diffs', good: true },
                { label: 'Start Diversity', value: heuristic.analysis.sentenceStartDiversity, desc: 'Unique openers', good: true },
                { label: 'Pronoun Usage', value: heuristic.analysis.pronounUsage, desc: 'I/we/you usage', good: true },
                { label: 'Transition Freq.', value: heuristic.analysis.transitionFrequency, desc: 'AI transitions', good: false },
                { label: 'Passive Voice', value: heuristic.analysis.passiveVoiceRatio, desc: 'Passive usage', good: false },
                { label: 'AI Phrases', value: heuristic.analysis.aiPhraseDensity, desc: 'AI patterns', good: false },
                { label: 'Hedging', value: heuristic.analysis.hedgingFrequency, desc: 'Hedging words', good: false },
                { label: 'Quantifiers', value: heuristic.analysis.quantifierOveruse, desc: 'Overuse', good: false },
              ].map(metric => (
                <div key={metric.label} className="bg-dark-700/30 rounded-lg p-3">
                  <div className="flex justify-between items-center">
                    <span className="text-xs text-dark-400">{metric.label}</span>
                    <span className={`text-sm font-medium ${metric.good ? 'text-green-400' : 'text-red-400'}`}>{metric.value}%</span>
                  </div>
                  <div className="h-1.5 bg-dark-700 rounded-full mt-2 overflow-hidden">
                    <div className={`h-full rounded-full ${metric.good ? 'bg-green-500/60' : 'bg-red-500/60'}`}
                      style={{ width: `${Math.min(100, metric.value)}%` }} />
                  </div>
                  <p className="text-xs text-dark-500 mt-1">{metric.desc}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Readability */}
          <div className="bg-dark-800/50 border border-dark-700/50 rounded-xl p-6">
            <h3 className="text-lg font-medium text-white flex items-center gap-2 mb-4">
              <BookOpen className="w-5 h-5 text-accent-400" /> Readability Metrics
            </h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-dark-700/30 rounded-lg p-4 text-center">
                <p className={`text-2xl font-bold ${readLabel?.color}`}>{heuristic.readability.fleschReadingEase}</p>
                <p className="text-xs text-dark-400 mt-1">Flesch Reading Ease</p>
                <p className={`text-xs mt-1 ${readLabel?.color}`}>{readLabel?.label}</p>
              </div>
              <div className="bg-dark-700/30 rounded-lg p-4 text-center">
                <p className="text-2xl font-bold text-dark-200">{heuristic.readability.fleschKincaidGrade}</p>
                <p className="text-xs text-dark-400 mt-1">Grade Level</p>
                <p className="text-xs text-dark-500 mt-1">{getGradeLevelDescription(heuristic.readability.fleschKincaidGrade)}</p>
              </div>
              <div className="bg-dark-700/30 rounded-lg p-4 text-center">
                <p className="text-2xl font-bold text-dark-200">{heuristic.readability.colemanLiauIndex}</p>
                <p className="text-xs text-dark-400 mt-1">Coleman-Liau</p>
              </div>
              <div className="bg-dark-700/30 rounded-lg p-4 text-center">
                <p className="text-2xl font-bold text-dark-200">{heuristic.readability.readingTimeMinutes}m</p>
                <p className="text-xs text-dark-400 mt-1">Reading Time</p>
                <p className="text-xs text-dark-500 mt-1">{heuristic.readability.totalWords} words</p>
              </div>
            </div>
          </div>

          {/* Sentences */}
          <div className="bg-dark-800/50 border border-dark-700/50 rounded-xl p-6">
            <h3 className="text-lg font-medium text-white mb-4">Sentence-by-Sentence Heuristic ({heuristic.sentences.length} sentences)</h3>
            <div className="space-y-2">
              {heuristic.sentences.map((sentence, i) => (
                <div key={i} className={`sentence-highlight p-3 rounded-lg border ${getClassificationColor(sentence.classification)}`}>
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm text-dark-200 flex-1">{sentence.text}</p>
                    <span className={`text-xs font-medium px-2 py-0.5 rounded-full flex-shrink-0 ${
                      sentence.classification === 'human' ? 'bg-green-500/20 text-green-400' : sentence.classification === 'maybe' ? 'bg-yellow-500/20 text-yellow-400' : 'bg-red-500/20 text-red-400'
                    }`}>{sentence.score}%</span>
                  </div>
                  {sentence.issues.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {sentence.issues.map((issue, j) => (
                        <span key={j} className="text-xs text-dark-500 bg-dark-700/50 px-2 py-0.5 rounded">{issue}</span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const CHUNK_STYLE: Record<ChunkVerdict, string> = {
  ai: 'bg-red-500/20 border-red-500/50',
  mixed: 'bg-yellow-500/20 border-yellow-500/50',
  human: 'bg-green-500/10 border-green-500/30',
  skipped: 'bg-dark-800/40 border-dark-700/50 opacity-60',
};
const CHUNK_LABEL: Record<ChunkVerdict, string> = {
  ai: 'Likely AI', mixed: 'Mixed', human: 'Likely human', skipped: 'Not scored',
};

function DocumentPanel({ doc, onlyFlagged, setOnlyFlagged }: {
  doc: DocumentDetection;
  onlyFlagged: boolean;
  setOnlyFlagged: (v: boolean) => void;
}) {
  const ai = Math.round(doc.aiShare * 100);
  const mixed = Math.round(doc.mixedShare * 100);
  const human = Math.max(0, 100 - ai - mixed);
  const scored = doc.chunks.filter(c => c.verdict !== 'skipped');
  const flagged = doc.chunks.filter(c => c.verdict === 'ai' || c.verdict === 'mixed');
  const shown = onlyFlagged ? flagged : doc.chunks;
  return (
    <div className="bg-gradient-to-br from-dark-800/80 to-dark-900/80 border border-accent-500/30 rounded-xl p-6 space-y-4">
      <div className="text-center">
        <div className={`text-6xl font-bold mb-2 ${ai >= 50 ? 'text-red-400' : ai >= 20 ? 'text-yellow-400' : 'text-green-400'}`}>{ai}%</div>
        <div className="text-sm text-dark-300">of the document is likely AI</div>
        <div className="text-xs text-dark-500 mt-1">
          {mixed}% mixed / uncertain · average AI probability {Math.round(doc.aiProbability * 100)}% · {scored.length} section{scored.length === 1 ? '' : 's'} scored ({doc.scoredWords.toLocaleString()} words)
        </div>
      </div>
      <div className="h-3 bg-dark-700 rounded-full overflow-hidden flex">
        <div className="h-full bg-red-500" style={{ width: `${ai}%` }} />
        <div className="h-full bg-yellow-500" style={{ width: `${mixed}%` }} />
        <div className="h-full bg-green-500/70" style={{ width: `${human}%` }} />
      </div>
      {doc.chunks.length > 1 && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-medium text-white">Sections ({flagged.length} flagged of {doc.chunks.length})</h3>
            <label className="flex items-center gap-2 text-xs text-dark-400 cursor-pointer">
              <input type="checkbox" checked={onlyFlagged} onChange={e => setOnlyFlagged(e.target.checked)} /> Show flagged only
            </label>
          </div>
          <div className="space-y-2 max-h-[32rem] overflow-y-auto pr-1">
            {shown.length === 0 && <p className="text-xs text-dark-500">No sections were flagged.</p>}
            {shown.map(c => (
              <div key={c.index} className={`p-3 rounded-lg border ${CHUNK_STYLE[c.verdict]}`}>
                <div className="flex items-center justify-between gap-2 mb-1 text-xs">
                  <span className="text-dark-400">Section {c.index + 1} · {c.wordCount} words</span>
                  <span className="font-medium text-dark-200">
                    {CHUNK_LABEL[c.verdict]}{c.verdict !== 'skipped' && ` · ${Math.round(c.aiProbability * 100)}% AI`}
                  </span>
                </div>
                <p className="text-sm text-dark-200 whitespace-pre-wrap line-clamp-6">{c.text}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
