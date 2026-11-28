// Page-by-page local PDF text extraction (pdf.js via unpdf) preserving exact 1-based page numbers
// and explicitly identifying any unreadable, blank, or figure-only pages.
import crypto from 'node:crypto';
import { getDocumentProxy, extractText, getMeta } from 'unpdf';

export class ExtractionError extends Error {}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** True when the buffer carries a valid PDF signature in the first KB. */
export function looksLikePdf(buf) {
  return Boolean(buf && buf.length > 64 && buf.subarray(0, 1024).toString('latin1').includes('%PDF-'));
}

function countAlphaWords(text) {
  return (String(text || '').match(/[A-Za-z]{2,}/g) || []).length;
}

/**
 * Extracts and cleans per-page text of a research paper PDF, recording exact page word counts
 * and any pages where readable text could not be extracted.
 */
export async function extractPdf(buffer, _hash, filename = '') {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer));
  } catch (err) {
    if (/password/i.test(err?.name || err?.message || '')) {
      throw new ExtractionError('PDF is password-protected and cannot be read.');
    }
    throw new ExtractionError('File could not be parsed as a valid PDF (corrupted or unsupported format).');
  }

  try {
    const { totalPages, text: rawPages } = await extractText(pdf, { mergePages: false });
    let metaTitle = '';
    try {
      metaTitle = (await getMeta(pdf))?.info?.Title || '';
    } catch {
      /* metadata is optional */
    }

    const pageTexts = rawPages.map((raw, idx) => {
      const cleaned = cleanPageText(raw || '');
      const pageWords = countAlphaWords(cleaned);
      return {
        page: idx + 1,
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

    return {
      pages: totalPages,
      readablePages,
      unreadablePages,
      words: totalWords,
      title: pickTitle(metaTitle, pageTexts[0]?.text || '', filename),
      pageTexts,
    };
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
