// Downloadable AI-analysis report for the Detector tab (PDF and Word).
//
// Layout: a cover page with document details, a summary page with the share
// of text flagged as likely AI, then the full text with flagged sentences
// highlighted. The report is clearly branded as ProseKit's own local
// heuristic analysis: it must never imitate another detector's report.

import type { DetectionResult } from './types';
import { countWords } from './storage';

export type Flag = 'ai' | 'maybe' | 'none';

export interface ReportSegment {
  text: string;
  flag: Flag;
}

export interface ReportData {
  fileName: string;
  text: string;
  result: DetectionResult;
  /** Optional hosted-detector verdict (0-1 AI probability). */
  mlAiProbability?: number;
  mlModel?: string;
}

export interface ReportSummary {
  totalWords: number;
  totalChars: number;
  aiWords: number;
  maybeWords: number;
  aiPercent: number;
  maybePercent: number;
  aiSentences: number;
  maybeSentences: number;
  humanScore: number;
}

const BRAND = 'ProseKit';
const DISCLAIMER =
  'This report was produced by ProseKit’s built-in heuristic analysis (sentence-length variation, ' +
  'AI-typical phrases, vocabulary diversity and similar signals). It is an estimate, not proof: it can mark ' +
  'human writing as AI and AI writing as human. It is not a Turnitin, GPTZero or any other third-party report ' +
  'and must not be presented as one or used as the sole basis for decisions about anyone’s work.';

/**
 * Split the original text into runs, each flagged by the sentence it belongs
 * to. Sentences are located in order in the original text so paragraph breaks
 * and spacing survive; anything not matched is left unflagged.
 */
export function buildSegments(text: string, result: DetectionResult): ReportSegment[] {
  const segments: ReportSegment[] = [];
  let cursor = 0;
  for (const s of result.sentences) {
    const needle = s.text.trim();
    if (!needle) continue;
    const at = text.indexOf(needle, cursor);
    if (at < 0) continue;
    if (at > cursor) segments.push({ text: text.slice(cursor, at), flag: 'none' });
    const flag: Flag = s.classification === 'ai' ? 'ai' : s.classification === 'maybe' ? 'maybe' : 'none';
    segments.push({ text: needle, flag });
    cursor = at + needle.length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), flag: 'none' });
  return segments;
}

export function summarize(data: ReportData): ReportSummary {
  const totalWords = countWords(data.text);
  let aiWords = 0;
  let maybeWords = 0;
  let aiSentences = 0;
  let maybeSentences = 0;
  for (const s of data.result.sentences) {
    const w = countWords(s.text);
    if (s.classification === 'ai') { aiWords += w; aiSentences++; }
    else if (s.classification === 'maybe') { maybeWords += w; maybeSentences++; }
  }
  const pct = (n: number) => (totalWords ? Math.round((n / totalWords) * 100) : 0);
  return {
    totalWords,
    totalChars: data.text.length,
    aiWords,
    maybeWords,
    aiPercent: pct(aiWords),
    maybePercent: pct(maybeWords),
    aiSentences,
    maybeSentences,
    humanScore: data.result.score,
  };
}

function baseName(fileName: string): string {
  return (fileName.replace(/\.[^.]+$/, '') || 'document').replace(/[^\w\- .]+/g, '_').slice(0, 80);
}

function formatDate(d: Date): string {
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function triggerDownload(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const COLORS = {
  ai: [178, 235, 242] as [number, number, number], // light cyan
  maybe: [255, 241, 179] as [number, number, number], // light yellow
  accent: [79, 70, 229] as [number, number, number],
  text: [33, 33, 33] as [number, number, number],
  muted: [110, 110, 110] as [number, number, number],
};

// ---------------------------------------------------------------- PDF

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

// jsPDF's built-in fonts only cover Latin-1, so map common typographic
// characters to plain equivalents and replace anything else unprintable.
function pdfSafe(str: string): string {
  return str
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[\u00A0\u2000-\u200B\u202F\u205F]/g, ' ')
    .replace(/[\u2022\u25CF\u25AA]/g, '\u00B7')
    .replace(/[^\n\t\x20-\x7E\u00A0-\u00FF]/g, '?');
}

export async function downloadReportPdf(data: ReportData): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 56; // margin
  const now = new Date();
  const s = summarize(data);
  const title = pdfSafe(baseName(data.fileName));

  const header = (label: string) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...COLORS.accent);
    doc.text(BRAND, M, 34);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.muted);
    doc.text(label, W - M, 34, { align: 'right' });
    doc.setDrawColor(220);
    doc.line(M, 44, W - M, 44);
  };

  // Cover page
  header('AI Writing Analysis Report');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(26);
  doc.setTextColor(...COLORS.text);
  doc.text(doc.splitTextToSize(title, W - 2 * M), M, H * 0.38);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...COLORS.muted);
  doc.text('AI Writing Analysis Report', M, H * 0.38 + 34);
  doc.setDrawColor(220);
  doc.line(M, H * 0.38 + 56, W - M, H * 0.38 + 56);

  const details: Array<[string, string]> = [
    ['File name', pdfSafe(data.fileName || 'Pasted text')],
    ['Analysis date', formatDate(now)],
    ['Words', s.totalWords.toLocaleString()],
    ['Characters', s.totalChars.toLocaleString()],
    ['Analysis engine', 'ProseKit local heuristic (12 metrics)'],
  ];
  let y = H * 0.38 + 86;
  doc.setFontSize(10);
  for (const [k, v] of details) {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...COLORS.muted);
    doc.text(k, M, y);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...COLORS.text);
    doc.text(v, M, y + 14);
    y += 36;
  }

  // Summary page
  doc.addPage();
  header('Summary');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(30);
  doc.setTextColor(...COLORS.text);
  doc.text(`${s.aiPercent}% flagged as likely AI`, M, 100);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(...COLORS.muted);
  doc.text(doc.splitTextToSize('Share of the document’s words that sit in sentences this analysis marks as likely AI-written.', W - 2 * M), M, 120);

  y = 160;
  const rows: Array<[[number, number, number] | null, string, string]> = [
    [COLORS.ai, `Likely AI — ${s.aiPercent}%`, `${plural(s.aiSentences, 'sentence')}, ${plural(s.aiWords, 'word')}`],
    [COLORS.maybe, `Uncertain — ${s.maybePercent}%`, `${plural(s.maybeSentences, 'sentence')}, ${plural(s.maybeWords, 'word')}`],
    [null, `Overall human-pattern score — ${s.humanScore}%`, 'Higher means more human-like writing patterns'],
  ];
  if (typeof data.mlAiProbability === 'number') {
    rows.push([null, `Hosted detector — ${Math.round(data.mlAiProbability * 100)}% AI probability`, data.mlModel || '']);
  }
  for (const [color, label, sub] of rows) {
    if (color) { doc.setFillColor(...color); doc.rect(M, y - 10, 14, 14, 'F'); }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(...COLORS.text);
    doc.text(label, M + (color ? 24 : 0), y + 1);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...COLORS.muted);
    doc.text(sub, M + (color ? 24 : 0), y + 15);
    y += 42;
  }

  y += 10;
  doc.setFillColor(238, 242, 255);
  const disc = doc.splitTextToSize(DISCLAIMER, W - 2 * M - 24);
  const discH = disc.length * 11 + 30;
  doc.roundedRect(M, y, W - 2 * M, discH, 6, 6, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...COLORS.text);
  doc.text('Read before relying on this report', M + 12, y + 16);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text(disc, M + 12, y + 30);

  // Highlighted full text
  doc.addPage();
  header('Highlighted text');
  const fontSize = 10.5;
  const lineH = 15;
  doc.setFont('times', 'normal');
  doc.setFontSize(fontSize);
  doc.setTextColor(...COLORS.text);
  let x = M;
  y = 72;
  const maxX = W - M;
  const space = doc.getTextWidth(' ');
  const newPage = () => {
    doc.addPage();
    header('Highlighted text');
    doc.setFont('times', 'normal');
    doc.setFontSize(fontSize);
    doc.setTextColor(...COLORS.text);
    y = 72;
  };
  const newLine = () => {
    x = M;
    y += lineH;
    if (y > H - 60) newPage();
  };

  for (const seg of buildSegments(data.text, data.result)) {
    // Split into words and paragraph breaks, keeping track of newlines.
    const parts = pdfSafe(seg.text).replace(/\r/g, '').split(/(\n+)/);
    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith('\n')) {
        newLine();
        if (part.length > 1) newLine();
        continue;
      }
      for (const word of part.split(/[ \t]+/)) {
        if (!word) continue;
        const w = doc.getTextWidth(word);
        if (x > M && x + w > maxX) newLine();
        if (seg.flag !== 'none') {
          doc.setFillColor(...(seg.flag === 'ai' ? COLORS.ai : COLORS.maybe));
          doc.rect(x - 1, y - fontSize + 1, w + space + 1, lineH - 1, 'F');
        }
        doc.text(word, x, y);
        x += w + space;
      }
    }
  }

  // Page footers
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.muted);
    doc.text(`Page ${p} of ${pages}`, M, H - 28);
    doc.text(`${BRAND} · local heuristic estimate · ${formatDate(now)}`, W - M, H - 28, { align: 'right' });
  }

  doc.save(`${title} - AI analysis report.pdf`);
}

// ---------------------------------------------------------------- Word

function esc(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Word-compatible HTML document (.doc). Word opens it with highlights intact. */
export function downloadReportDoc(data: ReportData): void {
  const s = summarize(data);
  const now = new Date();
  const title = baseName(data.fileName);
  const rgb = (c: [number, number, number]) => `rgb(${c.join(',')})`;

  const body = buildSegments(data.text, data.result)
    .map((seg) => {
      const t = esc(seg.text).replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>');
      if (seg.flag === 'none') return t;
      return `<span style="background:${rgb(seg.flag === 'ai' ? COLORS.ai : COLORS.maybe)}">${t}</span>`;
    })
    .join('');

  const ml = typeof data.mlAiProbability === 'number'
    ? `<tr><td>Hosted detector</td><td><b>${Math.round(data.mlAiProbability * 100)}% AI probability</b> (${esc(data.mlModel || '')})</td></tr>`
    : '';

  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>${esc(title)} - AI analysis report</title>
<style>
body{font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#212121}
h1{font-size:24pt;margin:0 0 4pt} h2{font-size:16pt;color:${rgb(COLORS.accent)};margin-top:18pt}
.brand{color:${rgb(COLORS.accent)};font-weight:bold} .muted{color:#6e6e6e}
table{border-collapse:collapse} td{padding:4pt 12pt 4pt 0;vertical-align:top}
.key{display:inline-block;width:12pt;height:12pt}
.note{background:#eef2ff;padding:8pt;font-size:9pt}
.text p{font-family:'Times New Roman',serif;font-size:12pt;line-height:1.5}
</style></head>
<body>
<p class="brand">${BRAND} &middot; AI Writing Analysis Report</p>
<h1>${esc(title)}</h1>
<table>
<tr><td class="muted">File name</td><td><b>${esc(data.fileName || 'Pasted text')}</b></td></tr>
<tr><td class="muted">Analysis date</td><td><b>${esc(formatDate(now))}</b></td></tr>
<tr><td class="muted">Words</td><td><b>${s.totalWords.toLocaleString()}</b></td></tr>
<tr><td class="muted">Characters</td><td><b>${s.totalChars.toLocaleString()}</b></td></tr>
<tr><td class="muted">Analysis engine</td><td><b>ProseKit local heuristic (12 metrics)</b></td></tr>
</table>

<h2>${s.aiPercent}% flagged as likely AI</h2>
<p class="muted">Share of the document&rsquo;s words that sit in sentences this analysis marks as likely AI-written.</p>
<table>
<tr><td><span class="key" style="background:${rgb(COLORS.ai)}">&nbsp;&nbsp;&nbsp;</span> Likely AI</td><td><b>${s.aiPercent}%</b> &mdash; ${plural(s.aiSentences, 'sentence')}, ${plural(s.aiWords, 'word')}</td></tr>
<tr><td><span class="key" style="background:${rgb(COLORS.maybe)}">&nbsp;&nbsp;&nbsp;</span> Uncertain</td><td><b>${s.maybePercent}%</b> &mdash; ${plural(s.maybeSentences, 'sentence')}, ${plural(s.maybeWords, 'word')}</td></tr>
<tr><td>Overall human-pattern score</td><td><b>${s.humanScore}%</b> (higher = more human-like)</td></tr>
${ml}
</table>
<p class="note"><b>Read before relying on this report.</b> ${esc(DISCLAIMER)}</p>

<br style="page-break-before:always" clear="all">
<h2>Highlighted text</h2>
<div class="text"><p>${body}</p></div>
</body></html>`;

  triggerDownload(new Blob(['﻿', html], { type: 'application/msword' }), `${title} - AI analysis report.doc`);
}
