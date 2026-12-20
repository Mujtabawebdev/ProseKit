import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_BODY_SIZE = 15_000_000; // file + multipart overhead
const MAX_DOCX_UNZIPPED = 50 * 1024 * 1024; // 50MB total once unpacked
const MAX_DOCX_ENTRIES = 2000;

/** Read the request body, giving up (null) once it exceeds `limit` bytes. */
async function readBodyWithLimit(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Check a ZIP's central directory before unpacking it. Returns an error
 * message if it is malformed, uses ZIP64, has too many entries, or declares
 * more than MAX_DOCX_UNZIPPED bytes of content; null if it looks fine.
 */
function checkZipLimits(zip: Uint8Array): string | null {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // End Of Central Directory record: last 22 bytes + up to 64KB comment.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return 'File does not appear to be a valid DOCX file.';
  const entries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (entries === 0xffff || cdOffset === 0xffffffff) return 'DOCX files in ZIP64 format are not supported.';
  if (entries > MAX_DOCX_ENTRIES) return 'Document has too many parts.';

  let pos = cdOffset;
  let totalUnzipped = 0;
  for (let n = 0; n < entries; n++) {
    if (pos + 46 > zip.length || view.getUint32(pos, true) !== 0x02014b50) {
      return 'File does not appear to be a valid DOCX file.';
    }
    const unzipped = view.getUint32(pos + 24, true);
    if (unzipped === 0xffffffff) return 'DOCX files in ZIP64 format are not supported.';
    totalUnzipped += unzipped;
    if (totalUnzipped > MAX_DOCX_UNZIPPED) return 'Document is too large once unpacked.';
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

// Magic byte signatures
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2D]; // %PDF-
const ZIP_MAGIC = [0x50, 0x4B, 0x03, 0x04]; // PK (DOCX is a ZIP)

function validateMagicBytes(uint8: Uint8Array, ext: string): boolean {
  if (uint8.length < 5) return false;

  if (ext === 'pdf') {
    return PDF_MAGIC.every((byte, i) => uint8[i] === byte);
  }

  if (ext === 'docx') {
    return ZIP_MAGIC.every((byte, i) => uint8[i] === byte);
  }

  return true; // txt files don't need magic byte validation
}

async function extractPdfText(uint8: Uint8Array): Promise<string> {
  const candidates = [
    'pdfjs-dist/legacy/build/pdf.mjs',
    'pdfjs-dist/build/pdf.mjs',
  ];

  let lastErr: unknown;
  for (const mod of candidates) {
    try {
      const pdfjs = await import(mod);
      if (pdfjs.GlobalWorkerOptions) pdfjs.GlobalWorkerOptions.workerSrc = '';

      const doc = await pdfjs.getDocument({ data: uint8, useSystemFonts: true, disableWorker: true }).promise;
      const pageTexts: string[] = [];

      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        const lines = (content.items || [])
          .map((item: any) => item?.str)
          .filter((v: unknown) => typeof v === 'string' && v.trim().length > 0)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (lines) pageTexts.push(lines);
      }

      return pageTexts.join('\n\n').trim();
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Failed to parse PDF');
}

export async function POST(request: NextRequest) {
  try {
    // Rate limiting
    const ip = getClientIp(request.headers);
    const rateLimit = checkRateLimit(ip);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { success: false, error: 'Rate limit exceeded. Please try again later.' },
        { status: 429 },
      );
    }

    // Body size guard (15MB for file uploads). The content-length header is
    // only a hint (it can be missing or wrong), so the body itself is read
    // with a hard cap and the upload is rejected as soon as it goes over.
    const contentLength = parseInt(request.headers.get('content-length') || '0', 10);
    if (contentLength > MAX_BODY_SIZE) {
      return NextResponse.json({ success: false, error: 'Request body too large.' }, { status: 413 });
    }
    const body = await readBodyWithLimit(request, MAX_BODY_SIZE);
    if (!body) {
      return NextResponse.json({ success: false, error: 'Request body too large.' }, { status: 413 });
    }

    const formData = await new Request(request.url, {
      method: 'POST',
      headers: { 'content-type': request.headers.get('content-type') || '' },
      body,
    }).formData();
    const file = formData.get('file') as File | null;
    
    if (!file) return NextResponse.json({ success: false, error: 'No file provided' }, { status: 400 });

    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ success: false, error: 'File too large. Maximum size is 10MB.' }, { status: 400 });
    }

    if (file.size === 0) {
      return NextResponse.json({ success: false, error: 'File is empty.' }, { status: 400 });
    }

    const ext = file.name.split('.').pop()?.toLowerCase();
    
    if (ext === 'txt') {
      const text = await file.text();
      if (!text.trim()) return NextResponse.json({ success: false, error: 'File contains no text content.' }, { status: 400 });
      return NextResponse.json({ success: true, data: { text, name: file.name } });
    }

    if (ext === 'docx') {
      const arrayBuffer = await file.arrayBuffer();
      const uint8 = new Uint8Array(arrayBuffer);

      // Validate magic bytes (DOCX is a ZIP archive)
      if (!validateMagicBytes(uint8, 'docx')) {
        return NextResponse.json({ success: false, error: 'File does not appear to be a valid DOCX file.' }, { status: 400 });
      }

      // Refuse "zip bombs": a small file that unpacks to gigabytes.
      const zipProblem = checkZipLimits(uint8);
      if (zipProblem) {
        return NextResponse.json({ success: false, error: zipProblem }, { status: 400 });
      }

      const mammoth = await import('mammoth');
      const buffer = Buffer.from(arrayBuffer);
      const result = await mammoth.extractRawText({ buffer });
      if (!result.value.trim()) return NextResponse.json({ success: false, error: 'Document contains no text content.' }, { status: 400 });
      return NextResponse.json({ success: true, data: { text: result.value, name: file.name } });
    }

    if (ext === 'pdf') {
      const arrayBuffer = await file.arrayBuffer();
      const uint8 = new Uint8Array(arrayBuffer);

      // Validate magic bytes (PDF starts with %PDF-)
      if (!validateMagicBytes(uint8, 'pdf')) {
        return NextResponse.json({ success: false, error: 'File does not appear to be a valid PDF file.' }, { status: 400 });
      }

      const fullText = await extractPdfText(uint8);

      if (!fullText.trim()) {
        return NextResponse.json(
          { success: false, error: 'PDF contains no extractable text. It may be a scanned/image-based PDF.' },
          { status: 400 }
        );
      }

      return NextResponse.json({ success: true, data: { text: fullText.trim(), name: file.name } });
    }

    return NextResponse.json(
      { success: false, error: `Unsupported file type: .${ext}. Supported: .txt, .docx, .pdf` },
      { status: 400 }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to parse file';
    return NextResponse.json({ success: false, error: process.env.NODE_ENV === 'development' ? msg : 'Internal error' }, { status: 500 });
  }
}
