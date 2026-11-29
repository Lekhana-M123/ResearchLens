// Meaningful research passage extraction & selection for ResearchLens (A13).
// Extracts complete, noise-free research passages across Abstract, Introduction, Related Work,
// Methodology, Experimental Setup, Results, Discussion, and Conclusion, selecting at least 10
// high-value passages (12 when available) with exact 1-based PDF page references.

const KEYWORD_HEADING_RE =
  /^\s*(?:[0-9IVX]+(?:\.[0-9]+)*\.?\s+)?(abstract|introduction|motivation|overview|background(?:\s+and\s+related\s+work)?|related\s+works?|literature\s+review|preliminaries|prior\s+work|problem\s+(?:statement|formulation|definition)|methods?|methodology|materials\s+and\s+methods|proposed\s+(?:method|approach|model|framework|system|algorithm)|model(?:\s+architecture)?|network\s+architecture|architecture|approach|algorithm|formulation|theoretical\s+analysis|convergence\s+analysis|datasets?(?:\s+and\s+(?:setup|metrics))?|experimental\s+(?:setup|design|settings?|protocol|details)|implementation(?:\s+details)?|training(?:\s+(?:regime|details|setup|procedure))?|evaluation(?:\s+(?:metrics|protocol|setup))?|experiments?(?:\s+and\s+results)?|experimental\s+(?:results|evaluation)|results(?:\s+and\s+(?:discussion|analysis))?|empirical\s+(?:results|evaluation)|ablation\s+stud(?:y|ies)|main\s+results|findings|discussion(?:\s+and\s+limitations)?|analysis|limitations(?:\s+and\s+future\s+work)?|conclusions?(?:\s+and\s+future\s+work)?|concluding\s+remarks|summary(?:\s+and\s+conclusions?)?|acknowledg(?:e)?ments?|references|bibliography|works\s+cited|literature\s+cited|appendix(?:\s+[a-z0-9]+)?)\s*$/i;

const NUMBERED_HEADING_RE =
  /^\s*([1-9](?:\.[0-9]+)*|I{1,3}V?|VI{0,3})(?:\.|\s)\s*([A-Z][A-Za-z0-9 ,:'()/-]{3,68})\s*$/;

const INLINE_ABSTRACT_RE = /^\s*abstract[\s.:—–-]+(.{70,})$/i;

const CAPTION_OR_BANNER_RE =
  /^(?:fig(?:ure)?\.?\s*\d+[:.]?|table\s*\d+[:.]?|algorithm\s*\d+[:.]?|equation\s*\(?\d+|arxiv:\d|preprint\.|published\s+as\s+a\s+conference\s+paper|proceedings\s+of\s+the\s+\d|under\s+review\s+as|copyright\s*©?|all\s+rights\s+reserved|https?:\/\/\S+$|doi:\s*10\.|\*+\s*equal\s+contribution)/i;

const SUBFIGURE_LINE_RE = /(?:^\s*\([a-f]\)\s+\S+|\([a-d]\)\s+[^.]{0,35}\([b-e]\))/i;

const FOOTNOTE_OR_CONTRIB_RE =
  /\b(equal contribution|listing order is|work performed while|corresponding author|author contributions?|our initial codebase|funded by grant)\b/i;

const AFFILIATION_LINE_RE =
  /(@|\buniversity\b|\binstitute\b|\bdepartment\s+of\b|\blaboratory\b|\bschool\s+of\b)/i;

const RESEARCH_SIGNAL_RE =
  /\b(we\s+(?:propose|introduce|present|investigate|evaluate|demonstrate|show|find|observe|develop|analyze|study|train|compare)|this\s+(?:paper|study|work)|research\s+(?:problem|question)|method\w*|architecture|algorithm|model\w*|dataset\w*|corpus|benchmark\w*|experiment\w*|evaluat\w*|outperform\w*|improv\w*|accuracy|precision|recall|f1|bleu|perplexity|error\s+rate|state[- ]of[- ]the[- ]art|result\w*|finding\w*|conclud\w*)\b/gi;

function classifyHeading(rawHeading, currentSection = 'Introduction', isSubHeading = false, seenResultsYet = false) {
  const h = rawHeading.toLowerCase().replace(/^[0-9ivx]+(?:\.[0-9]+)*\.?\s+/i, '').trim();
  if (/^(references|bibliography|works cited|literature cited)$/.test(h)) return 'STOP_REFERENCES';
  if (/^acknowledg/.test(h)) return 'SKIP_SECTION';
  if (/^appendix/.test(h)) return 'Appendix';
  if (h.startsWith('abstract')) return 'Abstract';
  if (/^(introduction|motivation|overview)/.test(h)) return 'Introduction';
  if (/^(related|background|literature|preliminaries|prior work)/.test(h)) return 'Related Work';
  if (/^(problem|method|materials|proposed|model|network|architecture|approach|algorithm|formulation|theoretical|convergence)/.test(h)) {
    return 'Methodology';
  }
  if (/^(dataset|experimental setup|experimental design|experimental setting|experimental protocol|experimental detail|implementation|training|evaluation metric|evaluation protocol|evaluation setup)/.test(h)) {
    return 'Experimental Setup';
  }
  if (/^(experiment|result|empirical|ablation|main result|finding|evaluation$)/.test(h)) {
    return 'Results';
  }
  if (/^(discussion|analysis|limitation)/.test(h)) return 'Discussion';
  if (/^(conclusion|concluding|summary)/.test(h)) return 'Conclusion';

  if (isSubHeading && currentSection) return currentSection;
  return seenResultsYet ? 'Discussion' : 'Methodology';
}

const SECTION_PRIORITY = {
  Abstract: 10,
  Introduction: 9.2,
  Methodology: 9.6,
  'Experimental Setup': 9.1,
  Results: 9.8,
  Discussion: 8.6,
  Conclusion: 9.2,
  'Related Work': 6.8,
  Appendix: 2.5,
};

const WORD_TOKEN_RE = /[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g;
export function wordCount(s) {
  if (!s) return 0;
  const str = String(s);
  let count = 0;
  WORD_TOKEN_RE.lastIndex = 0;
  while (WORD_TOKEN_RE.exec(str) !== null) count++;
  return count;
}

export function sentenceSplit(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat) return [];

  const protectedText = flat.replace(
    /\b(et al|e\.g|i\.e|cf|vs|fig|figs|eq|eqs|sec|secs|tab|ref|refs|al|no|vol|pp|dr|prof)\./gi,
    '$1\uE000',
  );

  return protectedText
    .split(/(?<=[.!?]["'”)\]]*)\s+(?=[A-Z0-9“"(])/)
    .map((s) => s.replace(/\uE000/g, '.').trim())
    .filter(Boolean);
}

export function detectFormattingIssue(text) {
  const multiNumColumns = /\b\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\b/.test(text);
  const brokenPipesOrSymbols = (text.match(/[|¦‖±×÷∑∏√≈≠≤≥]/g) || []).length >= 5;
  const denseShortNumerics = (text.match(/\b\d+\.\d+\b/g) || []).length >= 6;

  if (multiNumColumns || denseShortNumerics) {
    return 'Contains flattened table values from PDF extraction — verify column alignments on the source page.';
  }
  if (brokenPipesOrSymbols) {
    return 'Contains inline mathematical or tabular symbols — verify exact notation on the source page.';
  }
  return '';
}

function isHeadingLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 78 || /[.?!,;]$/.test(trimmed)) return null;
  if (/^(fig(?:ure)?|table|algorithm\s+\d|eq(?:uation)?)\b/i.test(trimmed)) return null;

  const kw = trimmed.match(KEYWORD_HEADING_RE);
  if (kw) return { raw: trimmed, matched: kw[1], isSubHeading: /^\s*\d+\.\d+/.test(trimmed) };

  const num = trimmed.match(NUMBERED_HEADING_RE);
  if (num) {
    const titlePart = num[2].trim();
    const words = titlePart.split(/\s+/);
    if (words.length >= 1 && words.length <= 8 && !/^(we|this|the\s+following|in\s+this|our\s+results\s+show)\b/i.test(titlePart)) {
      return { raw: trimmed, matched: titlePart, isSubHeading: num[1].includes('.') };
    }
  }
  return null;
}

function isProseLine(line, isFirstPageTop, hasOpenSentence = false) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length < 2) return false;
  if (CAPTION_OR_BANNER_RE.test(trimmed)) return false;
  if (SUBFIGURE_LINE_RE.test(trimmed)) return false;
  if (isFirstPageTop && AFFILIATION_LINE_RE.test(trimmed) && trimmed.length < 150) return false;

  const letters = (trimmed.match(/[A-Za-z]/g) || []).length;
  const digits = (trimmed.match(/[0-9]/g) || []).length;

  if (hasOpenSentence) {
    if (/^\[?\d{1,3}(?:[,\s–-]+\d{1,3})*\]?[.!?]$/.test(trimmed)) return true;
    if (letters >= 3 && digits / trimmed.length <= 0.5 && trimmed.length <= 120) return true;
  }

  if (letters < 9 && trimmed.length < 30 && !/[.!?]["'”)\]]*$/.test(trimmed)) return false;
  if (letters / trimmed.length < 0.5) return false;
  if (digits / trimmed.length > 0.3) return false;
  return true;
}

function chunkCompleteSentences(blockText) {
  const validSentences = [];
  let totalWords = 0;

  for (const s of sentenceSplit(blockText)) {
    const t = s.trim();
    if (!/[.!?]["'”)\]]*$/.test(t)) continue;
    if (/\b(?:a|an|the|and|or|of|to|for|with|by|as|into|from)\s*[.!?]["'”)\]]*$/i.test(t)) continue;
    const w = wordCount(t);
    if (w >= 6) {
      validSentences.push({ text: t, words: w });
      totalWords += w;
    }
  }

  if (validSentences.length < 2) return [];
  if (totalWords <= 185) {
    return [
      {
        text: validSentences.map((s) => s.text).join(' '),
        words: totalWords,
        sentenceCount: validSentences.length,
      },
    ];
  }

  const chunks = [];
  let buf = [];
  let count = 0;
  let remainingWords = totalWords;

  for (let i = 0; i < validSentences.length; i++) {
    const item = validSentences[i];
    buf.push(item.text);
    count += item.words;
    remainingWords -= item.words;

    if (count >= 95 && buf.length >= 2 && remainingWords >= 50) {
      chunks.push({ text: buf.join(' '), words: count, sentenceCount: buf.length });
      buf = [];
      count = 0;
    }
  }

  if (buf.length) {
    if (chunks.length && count < 45) {
      const prev = chunks[chunks.length - 1];
      prev.text = `${prev.text} ${buf.join(' ')}`;
      prev.words += count;
      prev.sentenceCount += buf.length;
    } else {
      chunks.push({ text: buf.join(' '), words: count, sentenceCount: buf.length });
    }
  }
  return chunks;
}

function isMeaningfulPassage(text, precomputedWords = null, precomputedSentences = null) {
  const words = precomputedWords ?? wordCount(text);
  if (words < 42 || words > 265 || text.length < 225) return false;

  const sentenceCount = precomputedSentences ?? sentenceSplit(text).length;
  if (sentenceCount < 2) return false;

  const letters = (text.match(/[A-Za-z]/g) || []).length;
  const digits = (text.match(/[0-9]/g) || []).length;
  if (letters / text.length < 0.65) return false;
  if (digits / text.length > 0.18) return false;

  if (FOOTNOTE_OR_CONTRIB_RE.test(text)) return false;
  if (SUBFIGURE_LINE_RE.test(text)) return false;
  const refMarkers = (text.match(/\[\d{1,3}\]|\b(?:proc\.|proceedings|vol\.|pp\.\s*\d|arxiv preprint)\b/gi) || []).length;
  if (refMarkers >= 5) return false;

  return true;
}

function scorePassage(p) {
  const base = SECTION_PRIORITY[p.section] ?? 6.5;
  const signals = Math.min(9, (p.text.match(RESEARCH_SIGNAL_RE) || []).length);
  const idealLenBonus = p.words >= 65 && p.words <= 175 ? 2.2 : 0.6;
  const cleanFormattingBonus = p.formattingWarning ? -1.8 : 0;
  return base + signals * 0.75 + idealLenBonus + cleanFormattingBonus;
}

export function extractPaperPassages(paper) {
  let currentSection = 'Introduction';
  let seenResultsYet = false;
  let reachedReferences = false;
  const candidates = [];

  for (const { page, text: pageText } of paper.pageTexts || []) {
    if (reachedReferences || !Number.isInteger(page) || page < 1 || !pageText) continue;
    const rawBlocks = pageText.split(/\n{2,}/);
    const pendingLines = [];

    const flushPending = () => {
      if (!pendingLines.length) return;
      const joined = pendingLines.join(' ').replace(/\s+/g, ' ').trim();
      pendingLines.length = 0;
      if (currentSection === 'SKIP_SECTION') return;

      for (const chunkObj of chunkCompleteSentences(joined)) {
        const { text: chunk, words, sentenceCount } = chunkObj;
        if (!isMeaningfulPassage(chunk, words, sentenceCount)) continue;
        const formattingWarning = detectFormattingIssue(chunk);
        const item = {
          paperTitle: paper.title,
          filename: paper.filename,
          page,
          section: currentSection,
          words,
          text: chunk,
          formattingWarning,
        };
        item.score = scorePassage(item);
        candidates.push(item);
      }
    };

    for (let bIdx = 0; bIdx < rawBlocks.length; bIdx++) {
      if (reachedReferences) break;
      const lines = rawBlocks[bIdx].split('\n').map((l) => l.trim()).filter(Boolean);

      for (let lIdx = 0; lIdx < lines.length; lIdx++) {
        const line = lines[lIdx];

        const inlineAbs = page <= 2 ? line.match(INLINE_ABSTRACT_RE) : null;
        if (inlineAbs) {
          flushPending();
          currentSection = 'Abstract';
          pendingLines.push(inlineAbs[1].trim());
          continue;
        }

        const headingInfo = isHeadingLine(line);
        if (headingInfo) {
          flushPending();
          const nextSec = classifyHeading(
            headingInfo.matched,
            currentSection,
            headingInfo.isSubHeading,
            seenResultsYet,
          );
          if (nextSec === 'STOP_REFERENCES' && page >= Math.max(2, Math.floor((paper.pages || 2) * 0.45))) {
            reachedReferences = true;
            break;
          }
          if (nextSec !== 'STOP_REFERENCES') {
            currentSection = nextSec;
            if (nextSec === 'Results' || nextSec === 'Experimental Setup') seenResultsYet = true;
          }
          continue;
        }

        const isFirstPageTop = page === 1 && bIdx < 3 && lIdx < 8 && currentSection === 'Introduction';
        const lastLine = pendingLines.length ? pendingLines[pendingLines.length - 1] : '';
        const hasOpenSentence = Boolean(lastLine && !/[.!?]["'”)\]]*$/.test(lastLine));

        if (isProseLine(line, isFirstPageTop, hasOpenSentence)) {
          pendingLines.push(line);
        } else {
          // Break cleanly across display equations, tables, and figure subcaptions
          flushPending();
        }
      }

      if (wordCount(pendingLines.join(' ')) >= 55) {
        flushPending();
      }
    }
    flushPending();
  }

  return candidates;
}

export function selectPaperPassages(paper, { minPassages = 10, maxPassages = 12 } = {}) {
  const all = extractPaperPassages(paper);
  const totalAvailable = all.length;
  if (totalAvailable === 0) return { selected: [], totalAvailable: 0 };

  const target = Math.min(totalAvailable, Math.max(minPassages, maxPassages));

  // Guarantee broad structural coverage across Abstract, Introduction, Methodology, Experiments/Setup, Results, and Conclusion
  const seenSections = new Set();
  const prioritized = [...all].sort((a, b) => b.score - a.score);
  const diverseFirst = [];
  const rest = [];
  const overflowAbstract = [];

  for (const item of prioritized) {
    if (!seenSections.has(item.section)) {
      seenSections.add(item.section);
      diverseFirst.push(item);
    } else if (item.section === 'Abstract') {
      overflowAbstract.push(item);
    } else {
      rest.push(item);
    }
  }

  const picked = [...diverseFirst, ...rest, ...overflowAbstract].slice(0, target);
  const originalIndex = new Map(all.map((p, idx) => [p, idx]));
  picked.sort((a, b) => a.page - b.page || (originalIndex.get(a) ?? 0) - (originalIndex.get(b) ?? 0));

  const selected = picked.map((p, idx) => ({
    id: `P${idx + 1}`,
    paperTitle: p.paperTitle,
    filename: p.filename,
    page: p.page,
    section: p.section,
    words: p.words,
    text: p.text,
    formattingWarning: p.formattingWarning || '',
  }));

  return { selected, totalAvailable };
}
