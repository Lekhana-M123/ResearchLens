// Shared text helpers used by the analyzers and the graph builder.

/** Splits paper text into reasonably clean sentences. */
export function splitSentences(text) {
  const flat = text.replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ');
  return flat
    .split(/(?<=[a-z0-9)\]%][.!?])\s+(?=[A-Z])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 40 && s.length <= 450 && /[a-z]{3,}/.test(s) && digitRatio(s) < 0.25);
}

const digitRatio = (s) => (s.match(/[0-9]/g) || []).length / s.length;

const HEADING_RE =
  /^\s*(?:[0-9IVX]+(?:\.[0-9]+)*\.?\s+)?(abstract|introduction|related work|background|preliminaries|methods?|methodology|materials and methods|proposed (?:method|approach|model)|approach|model architecture|experiments?|experimental (?:setup|results|evaluation)|evaluation|results(?: and discussion)?|discussion|conclusions?(?: and future work)?|summary and conclusions?)\s*$/i;

const SECTION_OF = (h) => {
  h = h.toLowerCase();
  if (h.startsWith('abstract')) return 'abstract';
  if (h.startsWith('introduction')) return 'introduction';
  if (/related|background|prelim/.test(h)) return 'background';
  if (/method|approach|architecture|proposed/.test(h)) return 'methods';
  if (/experiment|evaluation|result|discussion/.test(h)) return 'results';
  if (/conclusion|summary/.test(h)) return 'conclusion';
  return 'other';
};

/** Splits text into coarse named sections using common heading names. */
export function findSections(text) {
  const out = { abstract: '', introduction: '', background: '', methods: '', results: '', conclusion: '' };
  const lines = text.split('\n');
  const heads = [];
  let offset = 0;
  for (const line of lines) {
    const m = line.match(HEADING_RE);
    if (m) heads.push({ key: SECTION_OF(m[1]), start: offset + line.length + 1, at: offset });
    offset += line.length + 1;
  }
  heads.forEach((h, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].at : text.length;
    if (out[h.key] !== undefined) out[h.key] += `${text.slice(h.start, end)}\n`;
  });

  // Inline abstracts ("Abstract—We ..." / "Abstract. We ...").
  if (!out.abstract) {
    const m = text.slice(0, 6000).match(/\babstract\b[\s.:—–-]*/i);
    if (m) {
      const start = m.index + m[0].length;
      const rest = text.slice(start, start + 2500);
      const stop = rest.search(/\n\s*(?:1\.?|I\.)?\s*introduction\b/i);
      out.abstract = stop > 200 ? rest.slice(0, stop) : rest.slice(0, 1600);
    }
  }
  return out;
}

const KEY_STOP = new Set('the a an of for and with via on in to by using based approach method technique framework algorithm architecture'.split(' '));

const singular = (w) => {
  if (w.length <= 3 || /(ss|us|is|ics)$/.test(w)) return w;
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.endsWith('s')) return w.slice(0, -1);
  return w;
};

/** Canonical comparison key for concept names. */
export function normKey(name) {
  const s = String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\(([^)]*)\)/g, ' ')
    .replace(/[^a-z0-9+#\s-]/g, ' ')
    .replace(/-/g, ' ');
  return s
    .split(/\s+/)
    .filter((t) => t && !KEY_STOP.has(t))
    .map(singular)
    .join(' ');
}

/** Acronyms referenced by a name: "(CNN)" parentheticals or an all-caps name itself. */
export function acronymsOf(name) {
  const out = new Set();
  const n = String(name || '').trim();
  for (const m of n.matchAll(/\(([A-Za-z][A-Za-z0-9-]{1,11})\)/g)) if (/[A-Z].*[A-Z]/.test(m[1])) out.add(m[1].toLowerCase().replace(/s$/, ''));
  const bare = n.replace(/\s*\([^)]*\)\s*/g, '').trim();
  if (/^[A-Z][A-Za-z0-9-]{1,9}$/.test(bare) && (bare.match(/[A-Z]/g) || []).length >= 2) out.add(bare.toLowerCase().replace(/s$/, ''));
  return [...out];
}

/** Initials of a multi-word key: "convolutional neural network" -> "cnn". */
export function initialsOf(key) {
  const words = key.split(' ').filter(Boolean);
  return words.length >= 2 ? words.map((w) => w[0]).join('') : '';
}

export function jaccard(a, b) {
  const A = new Set(a.split(' '));
  const B = new Set(b.split(' '));
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter || 1);
}

/** Loose "does this quote appear in the text" check, tolerant to whitespace/hyphenation. */
export function appearsIn(quote, normalizedHaystack) {
  const q = squash(quote);
  if (q.length < 12) return false;
  if (normalizedHaystack.includes(q)) return true;
  // Accept if a long central fragment appears (models sometimes trim punctuation).
  const mid = q.slice(Math.floor(q.length * 0.15), Math.floor(q.length * 0.85));
  return mid.length >= 20 && normalizedHaystack.includes(mid);
}

export const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

export const truncate = (s, n) => {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : s;
};
