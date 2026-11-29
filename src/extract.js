// Optimized page-by-page local PDF text extraction (pdf.js via unpdf) preserving exact 1-based page numbers,
// shared embedded font caching across pages, early post-References bibliography fast-path, and SHA-256 memoization.
import crypto from 'node:crypto';
import { getDocumentProxy, extractText, getMeta } from 'unpdf';

export class ExtractionError extends Error {}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** True when the buffer carries a valid PDF signature in the first KB. */
export function looksLikePdf(buf) {
  return Boolean(buf && buf.length > 64 && buf.subarray(0, 1024).toString('latin1').includes('%PDF-'));
}

const ALPHA_WORD_RE = /[A-Za-z]{2,}/g;
function countAlphaWords(text) {
  if (!text) return 0;
  let count = 0;
  ALPHA_WORD_RE.lastIndex = 0;
  while (ALPHA_WORD_RE.exec(text) !== null) count++;
  return count;
}

const MAX_EXTRACTION_CACHE = 12;
const extractionMemo = new Map();

function getMemoizedExtraction(hash) {
  if (!hash || !extractionMemo.has(hash)) return null;
  const cached = extractionMemo.get(hash);
  extractionMemo.delete(hash);
  extractionMemo.set(hash, cached);
  return {
    pages: cached.pages,
    readablePages: cached.readablePages,
    unreadablePages: [...cached.unreadablePages],
    words: cached.words,
    title: cached.title,
    pageTexts: cached.pageTexts.map((p) => ({ ...p })),
  };
}

function setMemoizedExtraction(hash, result) {
  if (!hash) return;
  if (extractionMemo.size >= MAX_EXTRACTION_CACHE) {
    const oldestKey = extractionMemo.keys().next().value;
    extractionMemo.delete(oldestKey);
  }
  extractionMemo.set(hash, {
    pages: result.pages,
    readablePages: result.readablePages,
    unreadablePages: [...result.unreadablePages],
    words: result.words,
    title: result.title,
    pageTexts: result.pageTexts.map((p) => ({ ...p })),
  });
}

const STANDALONE_REFS_HEADING_RE =
  /^\s*(?:[0-9IVX]+(?:\.[0-9]+)*\.?\s+)?(?:references|bibliography|works\s+cited|literature\s+cited)\s*$/im;

/**
 * Extracts and cleans per-page text of a research paper PDF, recording exact page word counts
 * and any pages where readable text could not be extracted.
 */
export async function extractPdf(buffer, hash = '', filename = '') {
  const effectiveHash = hash || (buffer ? sha256(buffer) : '');
  const memoHit = getMemoizedExtraction(effectiveHash);
  if (memoHit) {
    if (!memoHit.title || memoHit.title === 'Untitled Paper') {
      memoHit.title = pickTitle('', memoHit.pageTexts[0]?.text || '', filename);
    }
    return memoHit;
  }

  let pdf;
  try {
    // Allocate one isolated Uint8Array for pdf.js worker transfer while keeping caller/DB buffers intact
    pdf = await getDocumentProxy(Uint8Array.from(buffer));
  } catch (err) {
    if (/password/i.test(err?.name || err?.message || '')) {
      throw new ExtractionError('PDF is password-protected and cannot be read.');
    }
    throw new ExtractionError('File could not be parsed as a valid PDF (corrupted or unsupported format).');
  }

  try {
    const [{ totalPages, text: rawPages }, metaTitle] = await Promise.all([
      extractText(pdf, { mergePages: false }),
      getMeta(pdf)
        .then((m) => m?.info?.Title || '')
        .catch(() => ''),
    ]);

    const minRefCutoffPage = Math.max(2, Math.floor(totalPages * 0.45));
    let pastReferencesPage = false;

    const pageTexts = rawPages.map((raw, idx) => {
      const pageNum = idx + 1;
      if (pastReferencesPage) {
        // Post-References bibliography pages only need lightweight word counting; passage extraction stops at References
        return {
          page: pageNum,
          words: countAlphaWords(raw || ''),
          text: '',
        };
      }

      const cleaned = cleanPageText(raw || '');
      const pageWords = countAlphaWords(cleaned);
      if (pageNum >= minRefCutoffPage && STANDALONE_REFS_HEADING_RE.test(cleaned)) {
        pastReferencesPage = true;
      }

      return {
        page: pageNum,
        words: pageWords,
        text: cleaned,
      };
    });

    const unreadablePages = pageTexts.filter((p) => p.words < 12).map((p) => p.page);
    const readablePages = totalPages - unreadablePages.length;
    const totalWords = pageTexts.reduce((sum, p) => sum + p.words, 0);

    if (totalPages === 0 || readablePages === 0 || totalWords < 50 || totalWords / Math.max(totalPages, 1) < 15) {
      const affected =
        totalPages > 0 ? ` (pages 1–${totalPages} contain insufficient readable text)` : '';
      throw new ExtractionError(
        `No readable text layer found${affected} — the uploaded PDF appears to be scanned or image-only.`,
      );
    }

    const extracted = {
      pages: totalPages,
      readablePages,
      unreadablePages,
      words: totalWords,
      title: pickTitle(metaTitle, pageTexts[0]?.text || '', filename),
      pageTexts,
    };

    setMemoizedExtraction(effectiveHash, extracted);
    return extracted;
  } catch (err) {
    if (err instanceof ExtractionError) throw err;
    throw new ExtractionError(`Text extraction failed: ${err.message}`);
  } finally {
    try {
      await pdf.destroy();
    } catch {
      /* ignore cleanup error */
    }
  }
}

function cleanPageText(raw) {
  if (!raw) return '';
  return raw
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, ' ')
    .replace(/(\w)-\n(?=[a-z])/g, '$1') // rejoin hyphenated line wraps
    .replace(/[ \t]+/g, ' ')
    .replace(/^\s*\d{1,4}\s*$/gm, '') // strip standalone page numbers
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const TITLE_BLACKLIST =
  /(arxiv|preprint|proceedings|conference|workshop|journal|copyright|licen[cs]e|permission|published|accepted|submitted|volume|vol\.|doi|issn|http|www\.|@|university|institute|department|abstract)/i;
const SMALL_WORDS = new Set(
  'a an and as at by for from in into of on or the to via with using towards toward over under vs through beyond across without between within'.split(' '),
);

function pickTitle(metaTitle, firstPage, filename) {
  const meta = (metaTitle || '').trim();
  if (
    meta.length >= 8 &&
    meta.length <= 240 &&
    meta.split(/\s+/).length >= 2 &&
    !/^(microsoft word|untitled)|\.(docx?|pdf|tex|dvi)$/i.test(meta)
  ) {
    return meta.replace(/\s+/g, ' ');
  }

  const lines = firstPage
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 15);

  const ok = (l) => {
    const words = l.split(/\s+/);
    return (
      words.length >= 2 &&
      words.length <= 25 &&
      l.length <= 200 &&
      !TITLE_BLACKLIST.test(l) &&
      /^[A-Z0-9]/.test(l)
    );
  };
  const capRatio = (l) => {
    const words = l.split(/\s+/).filter((w) => !SMALL_WORDS.has(w.toLowerCase()));
    return words.length ? words.filter((w) => /^[A-Z0-9]/.test(w)).length / words.length : 0;
  };

  let idx = lines.findIndex((l) => ok(l) && capRatio(l) >= 0.6);
  if (idx < 0) idx = lines.findIndex(ok);
  if (idx >= 0) {
    let title = lines[idx];
    const next = lines[idx + 1];
    if (
      next &&
      /(\b(for|of|and|the|in|on|with|to|by|a|an|via|using|from|towards|through|beyond|across|without|between|within)|[:\-–])$/i.test(title) &&
      next.split(/\s+/).length <= 12 &&
      !AFFILIATION_TITLE_GUARD.test(next)
    ) {
      title = `${title} ${next}`;
    }
    return title.replace(/\s+/g, ' ');
  }
  return filename.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim() || 'Untitled Paper';
}

const AFFILIATION_TITLE_GUARD = /(@|\buniversity\b|\binstitute\b|\bgoogle\b|\bmicrosoft\b|\bdepartment\b)/i;
