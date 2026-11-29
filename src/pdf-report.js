// Professional Academic PDF 1.4 Report Generator for ResearchLens.
// Produces a clean white, multi-page academic research report with dark navy headings,
// subtle purple/cyan accents, Table of Contents, two-column/stacked passage & summary cards,
// a high-resolution vector Research Knowledge Graph diagram, aligned tables, and full evidence traceability.

const PAGE_W = 595.28; // A4 width (pt)
const PAGE_H = 841.89; // A4 height (pt)
const MARGIN_X = 46;
const MARGIN_TOP = 60;
const MARGIN_BOTTOM = 52;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 503.28 pt

// Palette (Clean White Academic Report + Dark Navy Headings + Subtle Cyan & Purple Accents)
const COL = {
  navy: [0.06, 0.11, 0.24],
  navyMid: [0.12, 0.19, 0.37],
  body: [0.15, 0.19, 0.27],
  muted: [0.40, 0.46, 0.55],
  purple: [0.38, 0.33, 0.84],
  purpleSoft: [0.965, 0.965, 0.996],
  purpleBorder: [0.79, 0.78, 0.95],
  cyan: [0.03, 0.52, 0.68],
  cyanSoft: [0.94, 0.982, 0.996],
  cyanBorder: [0.68, 0.87, 0.94],
  slateBg: [0.972, 0.978, 0.988],
  rowAlt: [0.980, 0.985, 0.994],
  border: [0.82, 0.85, 0.91],
  borderLight: [0.88, 0.90, 0.94],
  white: [1, 1, 1],
};

const CAT_META = {
  domain: { label: 'Research Domain', fill: [0.955, 0.94, 0.995], border: [0.52, 0.32, 0.90], text: [0.24, 0.11, 0.50] },
  topic: { label: 'Research Problem / Topic', fill: [0.94, 0.95, 0.998], border: [0.35, 0.38, 0.90], text: [0.14, 0.17, 0.52] },
  methodology: { label: 'Methodology / Models', fill: [0.925, 0.978, 0.992], border: [0.03, 0.58, 0.72], text: [0.03, 0.30, 0.40] },
  dataset: { label: 'Dataset', fill: [0.996, 0.968, 0.915], border: [0.86, 0.53, 0.05], text: [0.46, 0.25, 0.03] },
  setup: { label: 'Experimental Setup', fill: [0.935, 0.96, 0.998], border: [0.20, 0.46, 0.88], text: [0.10, 0.24, 0.52] },
  metrics: { label: 'Evaluation Metrics', fill: [0.93, 0.972, 0.998], border: [0.12, 0.58, 0.86], text: [0.06, 0.29, 0.48] },
  finding: { label: 'Key Findings', fill: [0.925, 0.985, 0.958], border: [0.06, 0.62, 0.43], text: [0.04, 0.34, 0.22] },
};

// Standard Type-1 Helvetica glyph widths (in 1/1000 em) for accurate table & column wrapping
const HELV_WIDTHS = {
  ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, "'": 191,
  '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
  '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556,
  ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833,
  N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  '[': 278, '\\': 278, ']': 278, '^': 469, _: 556, '`': 333,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833,
  n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
  '{': 334, '|': 260, '}': 334, '~': 584,
};

function toWinAnsiSafe(str) {
  return String(str ?? '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/[\u2013\u2212]/g, '-')
    .replace(/\u2014/g, ' -- ')
    .replace(/\u2026/g, '...')
    .replace(/\u2022|\u00B7/g, '-')
    .replace(/\u2192|\u27F6|\u21D2/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2194/g, '<->')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u2260/g, '!=')
    .replace(/\u2248/g, '~=')
    .replace(/\u00B1/g, '+/-')
    .replace(/\u00D7/g, 'x')
    .replace(/\u03B1/g, 'alpha')
    .replace(/\u03B2/g, 'beta')
    .replace(/\u03B3/g, 'gamma')
    .replace(/\u03B4/g, 'delta')
    .replace(/\u03B5|\u03F5/g, 'epsilon')
    .replace(/\u03BB/g, 'lambda')
    .replace(/\u03BC/g, 'mu')
    .replace(/\u03C3/g, 'sigma')
    .replace(/\u03B8/g, 'theta')
    .replace(/[^\x20-\x7E\xA1-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfString(str) {
  return str.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function measureSafeText(safeStr, fontSize, isBold = false) {
  const boldFactor = isBold ? 1.055 : 1.0;
  let units = 0;
  for (let i = 0; i < safeStr.length; i++) {
    units += HELV_WIDTHS[safeStr[i]] ?? 556;
  }
  return (units / 1000) * fontSize * boldFactor;
}

function measureText(text, fontSize, isBold = false) {
  return measureSafeText(toWinAnsiSafe(text), fontSize, isBold);
}

function wrapLines(rawText, maxWidth, fontSize, isBold = false) {
  const safe = toWinAnsiSafe(rawText);
  if (!safe) return [''];
  const safeMax = Math.max(24, maxWidth - 2);
  const words = safe.split(' ');
  const lines = [];
  let current = '';

  for (const word of words) {
    if (measureSafeText(word, fontSize, isBold) > safeMax) {
      if (current) {
        lines.push(current);
        current = '';
      }
      let chunk = '';
      for (const ch of word) {
        if (measureSafeText(chunk + ch, fontSize, isBold) > safeMax && chunk) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      current = chunk;
      continue;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (measureSafeText(candidate, fontSize, isBold) <= safeMax) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

function formatDateReadable(date = new Date()) {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function formatBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

const fmtSec = (ms) => {
  const v = Math.max(0, Number(ms) || 0);
  return v < 1000 ? `${(v / 1000).toFixed(2)}s` : `${(v / 1000).toFixed(1)}s`;
};

/**
 * Synthesizes a concise, factual paper overview paragraph strictly from the paper's actual
 * generated passage summaries (prioritizing Abstract, Introduction, Methodology, Results, Conclusion).
 */
function buildFactualOverviewParagraphs(passages) {
  const completed = passages.filter((p) => p.ai?.summary);
  if (!completed.length) return ['Summary overview derived from extracted research paper passages.'];

  const pickBySec = (re) => completed.find((p) => re.test(p.section));
  const lead = pickBySec(/^abstract$/i) || pickBySec(/^introduction$/i) || completed[0];
  const meth =
    completed.find((p) => p !== lead && /methodology|setup/i.test(p.section)) ||
    completed.find((p) => p !== lead);
  const res =
    completed.find((p) => p !== lead && p !== meth && /results|conclusion|discussion/i.test(p.section)) ||
    completed[completed.length - 1];

  const p1 = lead ? lead.ai.summary : '';
  const p2Parts = [];
  if (meth && meth !== lead) p2Parts.push(meth.ai.summary);
  if (res && res !== lead && res !== meth) p2Parts.push(res.ai.summary);

  const out = [];
  if (p1) out.push(p1);
  if (p2Parts.length) out.push(p2Parts.join(' '));
  return out;
}

/**
 * Computes the exact 2D multi-tier structured layout and obstacle-avoiding Bezier curves
 * for embedding the ACTUAL generated Knowledge Graph as a high-resolution vector diagram in the PDF.
 */
function computeVectorGraphLayout(graph) {
  const nodes = graph.nodes || [];
  const edges = graph.edges || [];
  if (!nodes.length) return null;

  const neighbors = new Map(nodes.map((n) => [n.id, []]));
  const outDeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) {
    neighbors.get(e.source)?.push(e.target);
    neighbors.get(e.target)?.push(e.source);
    outDeg.set(e.source, (outDeg.get(e.source) || 0) + 1);
  }

  const byCat = { domain: [], topic: [], methodology: [], dataset: [], setup: [], metrics: [], finding: [] };
  for (const n of nodes) (byCat[n.category] || byCat.topic).push(n);

  const chunkBalanced = (items, maxPerRow = 4) => {
    if (!items.length) return [];
    if (items.length <= maxPerRow) return [items];
    const numRows = Math.ceil(items.length / maxPerRow);
    const size = Math.ceil(items.length / numRows);
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
  };

  const rows = [];
  if (byCat.domain.length) rows.push(...chunkBalanced(byCat.domain, 4));
  if (byCat.topic.length) rows.push(...chunkBalanced(byCat.topic, 4));

  if (byCat.methodology.length >= 3) {
    const sortedMeth = [...byCat.methodology].sort(
      (a, b) => (outDeg.get(b.id) || 0) + (b.degree || 0) - ((outDeg.get(a.id) || 0) + (a.degree || 0)),
    );
    const hub = sortedMeth[0];
    const others = sortedMeth.slice(1);
    const hasPeer = edges.some(
      (e) =>
        (e.source === hub.id && others.some((o) => o.id === e.target)) ||
        (e.target === hub.id && others.some((o) => o.id === e.source)),
    );
    if (hasPeer) {
      rows.push(...chunkBalanced(others, 4));
      rows.push([hub]);
    } else {
      rows.push(...chunkBalanced(sortedMeth, 4));
    }
  } else if (byCat.methodology.length) {
    rows.push(byCat.methodology);
  }

  const dataAndSetup = [...byCat.dataset, ...byCat.setup];
  if (dataAndSetup.length) rows.push(...chunkBalanced(dataAndSetup, 4));
  if (byCat.metrics.length) rows.push(...chunkBalanced(byCat.metrics, 4));
  if (byCat.finding.length) rows.push(...chunkBalanced(byCat.finding, 4));

  const xRank = new Map();
  const updateRanks = () => {
    rows.forEach((row) => {
      const mid = (row.length - 1) / 2;
      row.forEach((n, idx) => xRank.set(n.id, idx - mid));
    });
  };
  updateRanks();

  const avgRank = (id) => {
    const nb = neighbors.get(id) || [];
    return nb.length ? nb.reduce((s, o) => s + (xRank.get(o) ?? 0), 0) / nb.length : xRank.get(id) || 0;
  };

  for (let pass = 0; pass < 4; pass++) {
    for (let r = 1; r < rows.length; r++) {
      rows[r].sort((a, b) => avgRank(a.id) - avgRank(b.id));
      updateRanks();
    }
    for (let r = rows.length - 2; r >= 0; r--) {
      rows[r].sort((a, b) => avgRank(a.id) - avgRank(b.id));
      updateRanks();
    }
  }

  const NODE_W = 178;
  const NODE_H = 44;
  const STEP_X = 250;
  const STEP_Y = 114;

  const positions = new Map();
  rows.forEach((row, rIdx) => {
    const mid = (row.length - 1) / 2;
    row.forEach((n, cIdx) => {
      positions.set(n.id, { x: (cIdx - mid) * STEP_X, y: rIdx * STEP_Y });
    });
  });

  const rectIntersect = (c, tgt) => {
    const vx = tgt.x - c.x;
    const vy = tgt.y - c.y;
    if (!vx && !vy) return c;
    const scale = Math.min((NODE_W / 2) / (Math.abs(vx) || 1e-6), (NODE_H / 2) / (Math.abs(vy) || 1e-6), 1);
    return { x: c.x + vx * scale, y: c.y + vy * scale };
  };

  const placedMidpoints = [];
  const routedEdges = [];
  const sampleTs = [0.12, 0.24, 0.36, 0.5, 0.64, 0.76, 0.88];

  for (const e of edges) {
    const p1 = positions.get(e.source);
    const p2 = positions.get(e.target);
    if (!p1 || !p2) continue;

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    const candidates = [0, -84, 84, -142, 142, -205, 205, -270, 270];
    let bestDist = 0;
    let bestPenalty = Infinity;

    for (const dist of candidates) {
      const ctrl = { x: (p1.x + p2.x) / 2 + nx * dist, y: (p1.y + p2.y) / 2 + ny * dist };
      const sPt = rectIntersect(p1, ctrl);
      const ePt = rectIntersect(p2, ctrl);
      const mx = 0.25 * sPt.x + 0.5 * ctrl.x + 0.25 * ePt.x;
      const my = 0.25 * sPt.y + 0.5 * ctrl.y + 0.25 * ePt.y;

      let penalty = Math.abs(dist) * 0.05;
      for (const other of nodes) {
        if (other.id === e.source || other.id === e.target) continue;
        const op = positions.get(other.id);
        if (Math.abs(mx - op.x) < 114 && Math.abs(my - op.y) < 31) penalty += 1600;
        for (const t of sampleTs) {
          const omt = 1 - t;
          const bx = omt * omt * sPt.x + 2 * omt * t * ctrl.x + t * t * ePt.x;
          const by = omt * omt * sPt.y + 2 * omt * t * ctrl.y + t * t * ePt.y;
          if (Math.abs(bx - op.x) < 96 && Math.abs(by - op.y) < 28) penalty += 1200;
        }
      }
      for (const pm of placedMidpoints) {
        if (Math.abs(mx - pm.x) < 96 && Math.abs(my - pm.y) < 24) penalty += 900;
      }
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestDist = dist;
        if (penalty < 10) break;
      }
    }

    const ctrl = { x: (p1.x + p2.x) / 2 + nx * bestDist, y: (p1.y + p2.y) / 2 + ny * bestDist };
    const sPt = rectIntersect(p1, ctrl);
    // Pull target endpoint back by 1pt so arrowhead tip touches node border cleanly
    const ePt = rectIntersect(p2, ctrl);
    const mid = {
      x: 0.25 * sPt.x + 0.5 * ctrl.x + 0.25 * ePt.x,
      y: 0.25 * sPt.y + 0.5 * ctrl.y + 0.25 * ePt.y,
    };
    placedMidpoints.push(mid);
    routedEdges.push({ edge: e, sPt, ctrl, ePt, mid, isCurved: bestDist !== 0 });
  }

  // Compute model-space bounding box across all nodes, curve midpoints, and control points
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    const p = positions.get(n.id);
    minX = Math.min(minX, p.x - NODE_W / 2 - 12);
    maxX = Math.max(maxX, p.x + NODE_W / 2 + 12);
    minY = Math.min(minY, p.y - NODE_H / 2 - 10);
    maxY = Math.max(maxY, p.y + NODE_H / 2 + 10);
  }
  for (const re of routedEdges) {
    minX = Math.min(minX, re.mid.x - 45);
    maxX = Math.max(maxX, re.mid.x + 45);
    minY = Math.min(minY, re.mid.y - 16);
    maxY = Math.max(maxY, re.mid.y + 16);
  }

  return {
    nodes,
    positions,
    routedEdges,
    NODE_W,
    NODE_H,
    bounds: { minX, maxX, minY, maxY, width: Math.max(100, maxX - minX), height: Math.max(80, maxY - minY) },
  };
}

/**
 * Generates the complete, publication-grade multi-page PDF Buffer for ResearchLens.
 */
export function buildA13ReportPdfBuffer({ paper, timings, passages, graph }) {
  // We lay out Pages 2..N first, recording exact starting page numbers for every section,
  // then render Page 1 (Cover Page + accurate Table of Contents) at index 0!
  const bodyPages = [];
  let ops = [];
  let cursorY = PAGE_H - MARGIN_TOP;

  // Page 1 is reserved for Cover Page, so the first body page is Page 2
  const currentBodyPageNum = () => bodyPages.length + 2;

  const startNewBodyPage = () => {
    if (ops.length) bodyPages.push(ops);
    ops = [];
    cursorY = PAGE_H - MARGIN_TOP;
  };

  const ensureSpace = (neededPt) => {
    if (cursorY - neededPt < MARGIN_BOTTOM) {
      startNewBodyPage();
      return true;
    }
    return false;
  };

  // ---- Low-level PDF Vector & Typography Primitives ----

  const pushText = (opsArr, text, x, y, { font = 'F1', size = 9.5, color = COL.body } = {}) => {
    const safe = escapePdfString(toWinAnsiSafe(text));
    opsArr.push(
      `BT /${font} ${size.toFixed(2)} Tf ${color[0].toFixed(3)} ${color[1].toFixed(3)} ${color[2].toFixed(3)} rg ${x.toFixed(2)} ${y.toFixed(2)} Td (${safe}) Tj ET`,
    );
  };

  const drawText = (text, x, y, opts) => pushText(ops, text, x, y, opts);

  const pushRect = (opsArr, x, y, w, h, fillRgb = null, strokeRgb = null, lineWidth = 0.65) => {
    if (fillRgb && strokeRgb) {
      opsArr.push(
        `q ${fillRgb[0].toFixed(3)} ${fillRgb[1].toFixed(3)} ${fillRgb[2].toFixed(3)} rg ${strokeRgb[0].toFixed(3)} ${strokeRgb[1].toFixed(3)} ${strokeRgb[2].toFixed(3)} RG ${lineWidth.toFixed(2)} w ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re B Q`,
      );
    } else if (fillRgb) {
      opsArr.push(
        `q ${fillRgb[0].toFixed(3)} ${fillRgb[1].toFixed(3)} ${fillRgb[2].toFixed(3)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q`,
      );
    } else if (strokeRgb) {
      opsArr.push(
        `q ${strokeRgb[0].toFixed(3)} ${strokeRgb[1].toFixed(3)} ${strokeRgb[2].toFixed(3)} RG ${lineWidth.toFixed(2)} w ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S Q`,
      );
    }
  };

  const drawRect = (x, y, w, h, fill, stroke, lw) => pushRect(ops, x, y, w, h, fill, stroke, lw);

  const drawRoundedRect = (x, y, w, h, r, fillRgb, strokeRgb, lineWidth = 1.2) => {
    const rad = Math.min(r, w / 2, h / 2);
    const k = 0.55228475 * rad;
    const x0 = x;
    const y0 = y;
    const x1 = x + w;
    const y1 = y + h;
    const path = [
      `${(x0 + rad).toFixed(2)} ${y0.toFixed(2)} m`,
      `${(x1 - rad).toFixed(2)} ${y0.toFixed(2)} l`,
      `${(x1 - rad + k).toFixed(2)} ${y0.toFixed(2)} ${x1.toFixed(2)} ${(y0 + rad - k).toFixed(2)} ${x1.toFixed(2)} ${(y0 + rad).toFixed(2)} c`,
      `${x1.toFixed(2)} ${(y1 - rad).toFixed(2)} l`,
      `${x1.toFixed(2)} ${(y1 - rad + k).toFixed(2)} ${(x1 - rad + k).toFixed(2)} ${y1.toFixed(2)} ${(x1 - rad).toFixed(2)} ${y1.toFixed(2)} c`,
      `${(x0 + rad).toFixed(2)} ${y1.toFixed(2)} l`,
      `${(x0 + rad - k).toFixed(2)} ${y1.toFixed(2)} ${x0.toFixed(2)} ${(y1 - rad + k).toFixed(2)} ${x0.toFixed(2)} ${(y1 - rad).toFixed(2)} c`,
      `${x0.toFixed(2)} ${(y0 + rad).toFixed(2)} l`,
      `${x0.toFixed(2)} ${(y0 + rad - k).toFixed(2)} ${(x0 + rad - k).toFixed(2)} ${y0.toFixed(2)} ${(x0 + rad).toFixed(2)} ${y0.toFixed(2)} c`,
      'h',
    ].join(' ');

    const paintOp = fillRgb && strokeRgb ? 'B' : fillRgb ? 'f' : 'S';
    const colors = [
      fillRgb ? `${fillRgb[0].toFixed(3)} ${fillRgb[1].toFixed(3)} ${fillRgb[2].toFixed(3)} rg` : '',
      strokeRgb ? `${strokeRgb[0].toFixed(3)} ${strokeRgb[1].toFixed(3)} ${strokeRgb[2].toFixed(3)} RG ${lineWidth.toFixed(2)} w` : '',
    ]
      .filter(Boolean)
      .join(' ');

    ops.push(`q ${colors} ${path} ${paintOp} Q`);
  };

  const pushLine = (opsArr, x1, y1, x2, y2, color = COL.border, width = 0.6) => {
    opsArr.push(
      `q ${color[0].toFixed(3)} ${color[1].toFixed(3)} ${color[2].toFixed(3)} RG ${width.toFixed(2)} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S Q`,
    );
  };

  const drawLine = (x1, y1, x2, y2, color, width) => pushLine(ops, x1, y1, x2, y2, color, width);

  const writeParagraph = (
    text,
    { x = MARGIN_X, width = CONTENT_W, font = 'F1', size = 9.5, leading = 13.8, color = COL.body, gapAfter = 6 } = {},
  ) => {
    const isBold = font === 'F2';
    const lines = wrapLines(text, width, size, isBold);
    for (const line of lines) {
      ensureSpace(leading + 2);
      drawText(line, x, cursorY, { font, size, color });
      cursorY -= leading;
    }
    cursorY -= gapAfter;
  };

  const writeSectionHeading = (num, title, subtitle = '') => {
    ensureSpace(subtitle ? 56 : 42);
    cursorY -= 4;
    // Accent bar + heading title
    drawRect(MARGIN_X, cursorY - 3, 3.5, 16, COL.purple);
    drawText(`${num}. ${title}`, MARGIN_X + 10, cursorY, { font: 'F2', size: 13.2, color: COL.navy });
    cursorY -= 8;
    drawLine(MARGIN_X, cursorY, MARGIN_X + CONTENT_W, cursorY, COL.border, 0.8);
    cursorY -= 13;
    if (subtitle) {
      writeParagraph(subtitle, { size: 8.9, leading: 12.6, color: COL.muted, gapAfter: 8 });
    } else {
      cursorY -= 3;
    }
  };

  /**
   * Renders a properly aligned multi-column table with navy header, cell padding, wrapped text,
   * full borders, and automatic header repetition across page breaks.
   */
  const renderTable = (columns, rows) => {
    const padX = 6.5;
    const padTop = 6;
    const padBot = 6;
    const headerH = 21;

    const drawHeaderRow = () => {
      const yTop = cursorY;
      drawRect(MARGIN_X, yTop - headerH, CONTENT_W, headerH, COL.navy, COL.navy, 0.6);
      let colX = MARGIN_X;
      for (const col of columns) {
        drawText(col.header, colX + padX, yTop - 14, { font: 'F2', size: 8.4, color: COL.white });
        colX += col.width;
      }
      cursorY -= headerH;
    };

    ensureSpace(headerH + 34);
    drawHeaderRow();

    rows.forEach((rowCells, rIdx) => {
      const prepared = columns.map((col, cIdx) => {
        const cell = rowCells[cIdx] || { text: '' };
        const text = typeof cell === 'string' ? cell : cell.text;
        const font = cell.bold ? 'F2' : cell.italic ? 'F3' : 'F1';
        const size = cell.size || 8.6;
        const leading = cell.leading || 11.8;
        const color = cell.color || COL.body;
        const lines = wrapLines(text, col.width - padX * 2, size, font === 'F2');
        return { lines, font, size, leading, color };
      });

      const maxH = Math.max(
        ...prepared.map((p) => p.lines.length * p.leading + padTop + padBot),
        20,
      );

      if (cursorY - maxH < MARGIN_BOTTOM) {
        startNewBodyPage();
        drawHeaderRow();
      }

      const rowTop = cursorY;
      const rowBot = rowTop - maxH;
      const bg = rIdx % 2 === 1 ? COL.rowAlt : COL.white;
      drawRect(MARGIN_X, rowBot, CONTENT_W, maxH, bg, COL.border, 0.55);

      let colX = MARGIN_X;
      prepared.forEach((cell, cIdx) => {
        if (cIdx > 0) {
          drawLine(colX, rowBot, colX, rowTop, COL.borderLight, 0.5);
        }
        let lineY = rowTop - padTop - cell.size + 1.2;
        for (const ln of cell.lines) {
          drawText(ln, colX + padX, lineY, { font: cell.font, size: cell.size, color: cell.color });
          lineY -= cell.leading;
        }
        colX += columns[cIdx].width;
      });

      cursorY = rowBot;
    });

    cursorY -= 10;
  };

  const tocEntries = [];
  const completedSummaries = passages.filter((p) => Boolean(p.ai?.summary)).length;

  // =========================================================================
  // PAGE 2 — SECTION 1: RESEARCH PAPER OVERVIEW
  // =========================================================================
  tocEntries.push({
    num: '1',
    title: 'Research Paper Overview',
    desc: 'Executive synthesis, document metrics, and structural coverage',
    page: currentBodyPageNum(),
  });

  writeSectionHeading(
    1,
    'Research Paper Overview',
    'Summary of the uploaded research document, extracted passage coverage, and knowledge graph scope.',
  );

  // Paper Title Callout Box
  {
    const titleLines = wrapLines(paper.title || paper.filename, CONTENT_W - 24, 11.0, true);
    const subLine = `Original PDF File: ${paper.filename} (${formatBytes(paper.size)})`;
    const boxH = titleLines.length * 15 + 28;
    ensureSpace(boxH + 8);
    drawRect(MARGIN_X, cursorY - boxH, CONTENT_W, boxH, COL.slateBg, COL.border, 0.7);
    drawRect(MARGIN_X, cursorY - boxH, 3.5, boxH, COL.cyan);

    let ty = cursorY - 15;
    for (const ln of titleLines) {
      drawText(ln, MARGIN_X + 13, ty, { font: 'F2', size: 11.0, color: COL.navy });
      ty -= 15;
    }
    drawText(subLine, MARGIN_X + 13, ty - 2, { font: 'F1', size: 8.6, color: COL.muted });
    cursorY -= boxH + 12;
  }

  // Brief Factual Overview of the Paper
  drawText('Brief Overview of the Paper', MARGIN_X, cursorY, { font: 'F2', size: 10.2, color: COL.navy });
  cursorY -= 14;
  for (const para of buildFactualOverviewParagraphs(passages)) {
    writeParagraph(para, { size: 9.3, leading: 13.6, color: COL.body, gapAfter: 6 });
  }
  cursorY -= 4;

  // Key Quantitative Analysis Metrics Table
  drawText('Analysis Summary Metrics', MARGIN_X, cursorY, { font: 'F2', size: 10.2, color: COL.navy });
  cursorY -= 8;

  renderTable(
    [
      { header: 'Metric', width: 235 },
      { header: 'Result', width: 115 },
      { header: 'Details', width: CONTENT_W - 350 },
    ],
    [
      [
        { text: 'Pages Extracted', bold: true },
        { text: `${paper.pages}`, bold: true, color: COL.navy },
        { text: `${(paper.words || 0).toLocaleString()} readable words extracted` },
      ],
      [
        { text: 'Meaningful Passages Extracted', bold: true },
        { text: `${passages.length}`, bold: true, color: COL.navy },
        { text: 'Multi-sentence research passages with exact page references' },
      ],
      [
        { text: 'Completed Individual Summaries', bold: true },
        { text: `${completedSummaries}`, bold: true, color: COL.navy },
        { text: `${completedSummaries} of ${passages.length} passages summarized independently` },
      ],
      [
        { text: 'Unique Research Concepts', bold: true },
        { text: `${graph.nodes.length}`, bold: true, color: COL.navy },
        { text: 'Deduplicated, evidence-grounded concepts in simplified graph' },
      ],
      [
        { text: 'Supported Relationships', bold: true },
        { text: `${graph.edges.length}`, bold: true, color: COL.navy },
        { text: 'Explicit directional links verified against source passages' },
      ],
      [
        { text: 'Processing Duration', bold: true },
        { text: fmtSec(timings?.totalMs), bold: true, color: COL.navy },
        {
          text: `Extract ${fmtSec(timings?.pdfExtractionMs)} · Summarize ${fmtSec(timings?.summarizationMs)} · Graph ${fmtSec((timings?.conceptExtractionMs || 0) + (timings?.graphGenerationMs || 0))}`,
        },
      ],
    ],
  );

  // Section Coverage Table on Page 2
  const secGroups = new Map();
  for (const p of passages) {
    if (!secGroups.has(p.section)) secGroups.set(p.section, { ids: [], pages: new Set(), words: 0 });
    const g = secGroups.get(p.section);
    g.ids.push(p.id);
    g.pages.add(p.page);
    g.words += p.words || 0;
  }

  drawText('Passage Coverage by Paper Section', MARGIN_X, cursorY, { font: 'F2', size: 10.2, color: COL.navy });
  cursorY -= 8;
  renderTable(
    [
      { header: 'Paper Section', width: 165 },
      { header: 'Passage IDs', width: 155 },
      { header: 'PDF Pages', width: 95 },
      { header: 'Extracted Words', width: CONTENT_W - 415 },
    ],
    [...secGroups.entries()].map(([secName, info]) => [
      { text: secName, bold: true },
      { text: info.ids.join(', ') },
      { text: `Page${info.pages.size > 1 ? 's' : ''} ${[...info.pages].sort((a, b) => a - b).join(', ')}` },
      { text: `${info.words.toLocaleString()} words` },
    ]),
  );

  // =========================================================================
  // PAGE 3 ONWARDS — SECTION 2: EXTRACTED PASSAGES AND SUMMARIES
  // =========================================================================
  startNewBodyPage(); // Guarantee Extracted Passages & Summaries begins cleanly on Page 3
  tocEntries.push({
    num: '2',
    title: 'Extracted Passages and Summaries',
    desc: `All ${passages.length} source passages paired with exact PDF pages and individual summaries`,
    page: currentBodyPageNum(),
  });

  writeSectionHeading(
    2,
    'Extracted Passages and Individual Summaries',
    'Each extracted research passage is presented alongside its corresponding source-grounded summary, section heading, and exact PDF page reference.',
  );

  const COL_GAP = 10;
  const LEFT_COL_W = 282; // Original passage column
  const RIGHT_COL_W = CONTENT_W - LEFT_COL_W - COL_GAP; // Individual summary column (211.28 pt)

  for (const p of passages) {
    const origLines = wrapLines(p.text, LEFT_COL_W - 16, 8.7, false);
    const sumLines = wrapLines(p.ai?.summary || '', RIGHT_COL_W - 16, 8.9, false);
    const lineLead = 12.0;
    const sumLead = 12.5;

    const headH = 20;
    const twoColBodyH = Math.max(origLines.length * lineLead, sumLines.length * sumLead + 14) + 24;
    const useTwoColumn = twoColBodyH <= 330;

    if (useTwoColumn) {
      const cardH = headH + twoColBodyH;
      ensureSpace(cardH + 8);

      const topY = cursorY;
      const botY = topY - cardH;

      // Outer card & header bar
      drawRect(MARGIN_X, botY, CONTENT_W, cardH, COL.white, COL.border, 0.65);
      drawRect(MARGIN_X, topY - headH, CONTENT_W, headH, COL.slateBg, COL.border, 0.65);
      drawRect(MARGIN_X, topY - headH, 3.2, headH, COL.navy);

      const focusTag = p.ai?.focusAspect && p.ai.focusAspect !== p.section ? `  ·  ${p.ai.focusAspect}` : '';
      drawText(`${p.id}  |  Section: ${p.section}${focusTag}`, MARGIN_X + 10, topY - 13.5, {
        font: 'F2',
        size: 8.8,
        color: COL.navy,
      });

      const pageBadge = `PDF Page ${p.page}  (${p.words} words)`;
      const pgW = measureText(pageBadge, 8.3, true);
      drawText(pageBadge, MARGIN_X + CONTENT_W - pgW - 9, topY - 13.5, {
        font: 'F2',
        size: 8.3,
        color: COL.cyan,
      });

      // Right column distinct lavender tint + vertical divider
      const rightX = MARGIN_X + LEFT_COL_W + COL_GAP;
      drawRect(rightX - COL_GAP / 2, botY, RIGHT_COL_W + COL_GAP / 2, twoColBodyH, COL.purpleSoft, null);
      drawLine(rightX - COL_GAP / 2, botY, rightX - COL_GAP / 2, topY - headH, COL.purpleBorder, 0.7);

      // Column sub-labels
      const labelY = topY - headH - 12;
      drawText('ORIGINAL EXTRACTED PASSAGE', MARGIN_X + 9, labelY, {
        font: 'F2',
        size: 7.2,
        color: COL.muted,
      });
      drawText('INDIVIDUAL SUMMARY', rightX + 5, labelY, {
        font: 'F2',
        size: 7.2,
        color: COL.purple,
      });

      let oy = labelY - 12;
      for (const ln of origLines) {
        drawText(ln, MARGIN_X + 9, oy, { font: 'F1', size: 8.7, color: COL.body });
        oy -= lineLead;
      }

      let sy = labelY - 12;
      for (const ln of sumLines) {
        drawText(ln, rightX + 5, sy, { font: 'F1', size: 8.9, color: COL.navy });
        sy -= sumLead;
      }

      cursorY = botY - 10;
    } else {
      // Clean stacked layout for extra-long passages so font size stays crisp and page breaks never clip
      ensureSpace(68);
      drawRect(MARGIN_X, cursorY - 20, CONTENT_W, 20, COL.slateBg, COL.border, 0.65);
      drawText(`${p.id}  |  Section: ${p.section}  |  PDF Page ${p.page}`, MARGIN_X + 9, cursorY - 13.5, {
        font: 'F2',
        size: 8.8,
        color: COL.navy,
      });
      cursorY -= 30;

      drawText('ORIGINAL EXTRACTED PASSAGE', MARGIN_X + 4, cursorY, { font: 'F2', size: 7.4, color: COL.muted });
      cursorY -= 12;
      writeParagraph(p.text, { x: MARGIN_X + 4, width: CONTENT_W - 8, size: 8.8, leading: 12.4, gapAfter: 6 });

      const sLines = wrapLines(p.ai?.summary || '', CONTENT_W - 22, 9.0, false);
      const sBoxH = sLines.length * 12.8 + 22;
      ensureSpace(sBoxH + 6);
      drawRect(MARGIN_X, cursorY - sBoxH + 6, CONTENT_W, sBoxH, COL.purpleSoft, COL.purpleBorder, 0.65);
      drawRect(MARGIN_X, cursorY - sBoxH + 6, 3.2, sBoxH, COL.purple);
      drawText('INDIVIDUAL SUMMARY', MARGIN_X + 10, cursorY - 7, { font: 'F2', size: 7.4, color: COL.purple });
      let sy = cursorY - 19;
      for (const ln of sLines) {
        drawText(ln, MARGIN_X + 10, sy, { font: 'F1', size: 9.0, color: COL.navy });
        sy -= 12.8;
      }
      cursorY -= sBoxH + 8;
    }
  }

  // =========================================================================
  // SECTION 3: RESEARCH KNOWLEDGE GRAPH (ACTUAL GENERATED VECTOR DIAGRAM)
  // =========================================================================
  const graphLayout = computeVectorGraphLayout(graph);
  if (cursorY - 470 < MARGIN_BOTTOM) {
    startNewBodyPage();
  }

  tocEntries.push({
    num: '3',
    title: 'Research Knowledge Graph',
    desc: `Visual diagram of the ${graph.nodes.length} core concepts and ${graph.edges.length} supported relationships`,
    page: currentBodyPageNum(),
  });

  writeSectionHeading(
    3,
    'Research Knowledge Graph',
    `Simplified research flow diagram containing the ${graph.nodes.length} most relevant concepts and ${graph.edges.length} evidence-supported directional relationships extracted from "${paper.title || paper.filename}".`,
  );

  if (graphLayout) {
    const presentCats = ['domain', 'topic', 'methodology', 'dataset', 'setup', 'metrics', 'finding'].filter((c) =>
      graph.nodes.some((n) => n.category === c),
    );

    const needTwoLegendRows = presentCats.length > 5;
    const legendBarH = needTwoLegendRows ? 38 : 25;
    const availFrameH = Math.min(465, Math.max(305, cursorY - MARGIN_BOTTOM - 16));
    const canvasH = availFrameH - legendBarH;
    const frameTop = cursorY;
    const frameBot = frameTop - availFrameH;

    // Outer diagram card + multi-row-capable legend strip (never drops categories)
    drawRect(MARGIN_X, frameBot, CONTENT_W, availFrameH, [0.988, 0.991, 0.997], COL.border, 0.8);
    drawRect(MARGIN_X, frameTop - legendBarH, CONTENT_W, legendBarH, COL.slateBg, COL.border, 0.7);

    let legX = MARGIN_X + 10;
    let legY = frameTop - (needTwoLegendRows ? 13.5 : 15.5);
    for (const cat of presentCats) {
      const meta = CAT_META[cat];
      const itemW = measureText(meta.label, 7.4, true) + 16;
      if (legX + itemW > MARGIN_X + CONTENT_W - 8) {
        legX = MARGIN_X + 10;
        legY -= 14;
      }
      drawRect(legX, legY - 1, 8.5, 8.5, meta.fill, meta.border, 1.1);
      drawText(meta.label, legX + 12, legY + 0.5, { font: 'F2', size: 7.4, color: COL.navy });
      legX += itemW + 9;
    }

    // Scale model coordinates (x right, y down) into PDF canvas coordinates (x right, y up)
    const padCanvasX = 22;
    const padCanvasY = 20;
    const innerW = CONTENT_W - padCanvasX * 2;
    const innerH = canvasH - padCanvasY * 2;

    const { bounds, NODE_W, NODE_H, positions, routedEdges } = graphLayout;
    const scale = Math.min(innerW / bounds.width, innerH / bounds.height, 0.96);

    const modelCenterX = (bounds.minX + bounds.maxX) / 2;
    const modelCenterY = (bounds.minY + bounds.maxY) / 2;
    const pdfCenterX = MARGIN_X + CONTENT_W / 2;
    const pdfCenterY = frameBot + canvasH / 2;

    const toPdfX = (mx) => pdfCenterX + (mx - modelCenterX) * scale;
    const toPdfY = (my) => pdfCenterY - (my - modelCenterY) * scale;

    // 1. Draw directional edges (true vector cubic Bezier curves + arrowheads)
    for (const re of routedEdges) {
      const x0 = toPdfX(re.sPt.x);
      const y0 = toPdfY(re.sPt.y);
      const xc = toPdfX(re.ctrl.x);
      const yc = toPdfY(re.ctrl.y);
      const x2 = toPdfX(re.ePt.x);
      const y2 = toPdfY(re.ePt.y);

      // Exact quadratic-to-cubic Bezier control points
      const cp1x = x0 + (2 / 3) * (xc - x0);
      const cp1y = y0 + (2 / 3) * (yc - y0);
      const cp2x = x2 + (2 / 3) * (xc - x2);
      const cp2y = y2 + (2 / 3) * (yc - y2);

      ops.push(
        `q 0.34 0.44 0.64 RG 1.15 w ${x0.toFixed(2)} ${y0.toFixed(2)} m ${cp1x.toFixed(2)} ${cp1y.toFixed(2)} ${cp2x.toFixed(2)} ${cp2y.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)} c S Q`,
      );

      // Arrowhead aligned with arrival tangent (from ctrl -> ePt)
      let tx = x2 - xc;
      let ty = y2 - yc;
      const tLen = Math.hypot(tx, ty) || 1;
      tx /= tLen;
      ty /= tLen;
      const arrowLen = Math.max(5.2, 6.8 * scale);
      const arrowHalfW = Math.max(2.6, 3.4 * scale);
      const bx = x2 - tx * arrowLen;
      const by = y2 - ty * arrowLen;
      const wx1 = bx - ty * arrowHalfW;
      const wy1 = by + tx * arrowHalfW;
      const wx2 = bx + ty * arrowHalfW;
      const wy2 = by - tx * arrowHalfW;

      ops.push(
        `q 0.14 0.44 0.66 rg ${x2.toFixed(2)} ${y2.toFixed(2)} m ${wx1.toFixed(2)} ${wy1.toFixed(2)} l ${wx2.toFixed(2)} ${wy2.toFixed(2)} l h f Q`,
      );
    }

    // 2. Draw relationship label pills on curve midpoints
    const edgeFont = Math.max(6.4, Math.min(8.2, 8.2 * scale));
    for (const re of routedEdges) {
      const mx = toPdfX(re.mid.x);
      const my = toPdfY(re.mid.y);
      const lbl = re.edge.label;
      const tw = measureText(lbl, edgeFont, true);
      const pw = tw + 8;
      const ph = edgeFont + 5.2;
      drawRoundedRect(mx - pw / 2, my - ph / 2, pw, ph, 3, COL.white, COL.border, 0.6);
      drawText(lbl, mx - tw / 2, my - edgeFont * 0.34, { font: 'F2', size: edgeFont, color: COL.navyMid });
    }

    // 3. Draw rounded-rectangle concept blocks with wrapped centered labels
    const boxW = NODE_W * scale;
    const boxH = NODE_H * scale;
    const nodeFont = Math.max(7.2, Math.min(9.6, 9.6 * scale));

    for (const n of graph.nodes) {
      const pos = positions.get(n.id);
      const cx = toPdfX(pos.x);
      const cy = toPdfY(pos.y);
      const meta = CAT_META[n.category] || CAT_META.topic;

      drawRoundedRect(cx - boxW / 2, cy - boxH / 2, boxW, boxH, Math.max(4, 6 * scale), meta.fill, meta.border, 1.35);

      const nLines = wrapLines(n.label, boxW - 10, nodeFont, true).slice(0, 2);
      const lineGap = nodeFont * 1.18;
      const blockH = (nLines.length - 1) * lineGap;
      let ly = cy + blockH / 2 - nodeFont * 0.34;

      for (const ln of nLines) {
        const lw = measureText(ln, nodeFont, true);
        drawText(ln, cx - lw / 2, ly, { font: 'F2', size: nodeFont, color: meta.text });
        ly -= lineGap;
      }
    }

    cursorY = frameBot - 14;
  }

  // =========================================================================
  // SECTION 4: KEY RESEARCH CONCEPTS (STRUCTURED TABLE)
  // =========================================================================
  ensureSpace(95);
  tocEntries.push({
    num: '4',
    title: 'Key Research Concepts',
    desc: 'Structured table of extracted concepts, explanations, and PDF page references',
    page: currentBodyPageNum(),
  });

  writeSectionHeading(
    4,
    'Key Research Concepts',
    'Core concepts retained in the simplified knowledge graph after synonym consolidation and relevance filtering.',
  );

  renderTable(
    [
      { header: 'Concept', width: 118 },
      { header: 'Category', width: 96 },
      { header: 'Short Explanation', width: 204 },
      { header: 'Passages & Pages', width: CONTENT_W - 418 },
    ],
    graph.nodes.map((n) => [
      { text: n.label, bold: true, color: COL.navy },
      { text: CAT_META[n.category]?.label || n.category },
      { text: n.explanation || 'Grounded in cited research passages.' },
      {
        text: `${n.passageIds.join(', ')} (p. ${n.pages.join(', ')})`,
        bold: true,
        size: 8.2,
        color: COL.cyan,
      },
    ]),
  );

  // =========================================================================
  // SECTION 5: RELATIONSHIP ANALYSIS (STRUCTURED TABLE)
  // =========================================================================
  ensureSpace(95);
  tocEntries.push({
    num: '5',
    title: 'Relationship Analysis',
    desc: 'Supported directional relationships connecting research concepts across passages',
    page: currentBodyPageNum(),
  });

  writeSectionHeading(
    5,
    'Relationship Analysis',
    'Explicit directional relationships linking concepts in the knowledge graph, with supporting explanations and PDF page numbers.',
  );

  const nodeNameById = new Map(graph.nodes.map((n) => [n.id, n.label]));
  renderTable(
    [
      { header: 'Source -> Relationship -> Target', width: 172 },
      { header: 'Supporting Explanation & Evidence', width: 246 },
      { header: 'Passages & Pages', width: CONTENT_W - 418 },
    ],
    graph.edges.map((e) => {
      const src = nodeNameById.get(e.source) || e.source;
      const tgt = nodeNameById.get(e.target) || e.target;
      const quote = e.sources?.[0]?.evidence ? ` Evidence: "${e.sources[0].evidence}"` : '';
      return [
        { text: `${src}  ->  [${e.label}]  ->  ${tgt}`, bold: true, color: COL.navy },
        { text: `${e.explanation || ''}${quote}`.trim() },
        {
          text: `${e.passageIds.join(', ')} (p. ${e.pages.join(', ')})`,
          bold: true,
          size: 8.2,
          color: COL.cyan,
        },
      ];
    }),
  );

  // =========================================================================
  // SECTION 6: EVIDENCE AND REFERENCES (TRACEABILITY INDEX)
  // =========================================================================
  ensureSpace(95);
  tocEntries.push({
    num: '6',
    title: 'Evidence and References',
    desc: 'End-to-end traceability between source PDF excerpts, summaries, and graph elements',
    page: currentBodyPageNum(),
  });

  writeSectionHeading(
    6,
    'Evidence and References',
    'Complete traceability mapping each extracted passage and exact PDF page reference to its supporting original excerpt and connected knowledge graph elements.',
  );

  const cleanCompleteExcerpt = (rawText, maxChars = 270) => {
    const text = toWinAnsiSafe(rawText);
    if (text.length <= maxChars) return text;
    // Prefer complete sentence boundary within maxChars
    const sentences = text.split(/(?<=[.!?])\s+/);
    let acc = '';
    for (const s of sentences) {
      const next = acc ? `${acc} ${s}` : s;
      if (next.length <= maxChars) acc = next;
      else break;
    }
    if (acc.length >= 45) return acc;
    // Otherwise cut cleanly on a word boundary with ellipsis (never mid-word)
    return `${text.slice(0, maxChars - 3).replace(/\s+\S*$/, '')}...`;
  };

  renderTable(
    [
      { header: 'Passage & Page', width: 88 },
      { header: 'Connected Graph Concepts', width: 138 },
      { header: 'Relevant Original Evidence Excerpt', width: CONTENT_W - 226 },
    ],
    passages.map((p) => {
      const linkedConcepts = graph.nodes.filter((n) => n.passageIds.includes(p.id)).map((n) => n.label);
      const graphEv =
        graph.nodes.flatMap((n) => n.sources || []).find((s) => s.passageId === p.id)?.evidence ||
        cleanCompleteExcerpt(p.text, 270);
      return [
        { text: `${p.id} - Page ${p.page} (${p.section})`, bold: true, color: COL.navy, size: 8.3 },
        {
          text: linkedConcepts.length ? linkedConcepts.join(', ') : 'Context & Summary Support',
          color: linkedConcepts.length ? COL.purple : COL.muted,
          size: 8.3,
        },
        { text: `"${cleanCompleteExcerpt(graphEv, 285)}"`, italic: true, size: 8.4 },
      ];
    }),
  );

  if (ops.length) bodyPages.push(ops);

  // =========================================================================
  // PAGE 1 — PROFESSIONAL ACADEMIC COVER PAGE + TABLE OF CONTENTS
  // =========================================================================
  const coverOps = [];

  // Top refined academic accent bars (dark navy + thin cyan & purple rules)
  pushRect(coverOps, 0, PAGE_H - 12, PAGE_W, 12, COL.navy);
  pushRect(coverOps, 0, PAGE_H - 15, PAGE_W * 0.55, 3, COL.purple);
  pushRect(coverOps, PAGE_W * 0.55, PAGE_H - 15, PAGE_W * 0.45, 3, COL.cyan);

  let cy = PAGE_H - 76;
  pushText(coverOps, 'ACADEMIC RESEARCH ANALYSIS REPORT', MARGIN_X, cy, {
    font: 'F2',
    size: 8.8,
    color: COL.cyan,
  });

  cy -= 28;
  pushText(coverOps, 'ResearchLens', MARGIN_X, cy, {
    font: 'F2',
    size: 27,
    color: COL.navy,
  });

  cy -= 19;
  pushText(coverOps, 'Research Paper Passage Summarization and Knowledge Graph', MARGIN_X, cy, {
    font: 'F1',
    size: 12.2,
    color: COL.muted,
  });

  cy -= 18;
  pushLine(coverOps, MARGIN_X, cy, MARGIN_X + CONTENT_W, cy, COL.border, 0.9);

  // Uploaded Research Paper Metadata Card
  cy -= 26;
  const coverTitleLines = wrapLines(paper.title || paper.filename, CONTENT_W - 32, 14.2, true);
  const metaCardH = Math.max(138, coverTitleLines.length * 19.5 + 88);
  const metaBotY = cy - metaCardH;

  pushRect(coverOps, MARGIN_X, metaBotY, CONTENT_W, metaCardH, COL.slateBg, COL.border, 0.8);
  pushRect(coverOps, MARGIN_X, metaBotY, 4.2, metaCardH, COL.navy);

  let mty = cy - 20;
  pushText(coverOps, 'UPLOADED RESEARCH PAPER', MARGIN_X + 16, mty, {
    font: 'F2',
    size: 7.8,
    color: COL.purple,
  });

  mty -= 19;
  for (const ln of coverTitleLines) {
    pushText(coverOps, ln, MARGIN_X + 16, mty, { font: 'F2', size: 14.2, color: COL.navy });
    mty -= 19.5;
  }

  mty -= 4;
  pushLine(coverOps, MARGIN_X + 16, mty, MARGIN_X + CONTENT_W - 16, mty, COL.borderLight, 0.6);

  // Two-column metadata pairs inside Cover Card
  const metaRow1Y = mty - 16;
  const metaRow2Y = metaRow1Y - 22;
  const col2X = MARGIN_X + 275;

  pushText(coverOps, 'Original PDF Filename:', MARGIN_X + 16, metaRow1Y, { font: 'F2', size: 8.6, color: COL.muted });
  pushText(coverOps, wrapLines(paper.filename, 165, 8.8, false)[0], MARGIN_X + 116, metaRow1Y, {
    font: 'F1',
    size: 8.8,
    color: COL.body,
  });

  pushText(coverOps, 'Date of Analysis:', col2X, metaRow1Y, { font: 'F2', size: 8.6, color: COL.muted });
  pushText(coverOps, formatDateReadable(), col2X + 78, metaRow1Y, { font: 'F1', size: 8.8, color: COL.body });

  pushText(coverOps, 'Document Scope:', MARGIN_X + 16, metaRow2Y, { font: 'F2', size: 8.6, color: COL.muted });
  pushText(coverOps, `${paper.pages} PDF Pages · ${passages.length} Passages`, MARGIN_X + 116, metaRow2Y, {
    font: 'F1',
    size: 8.8,
    color: COL.body,
  });

  pushText(coverOps, 'Knowledge Graph:', col2X, metaRow2Y, { font: 'F2', size: 8.6, color: COL.muted });
  pushText(coverOps, `${graph.nodes.length} Concepts · ${graph.edges.length} Relationships`, col2X + 78, metaRow2Y, {
    font: 'F1',
    size: 8.8,
    color: COL.body,
  });

  // Table of Contents on Cover Page
  let tocY = metaBotY - 36;
  pushText(coverOps, 'Report Contents', MARGIN_X, tocY, { font: 'F2', size: 11.5, color: COL.navy });
  tocY -= 8;
  pushLine(coverOps, MARGIN_X, tocY, MARGIN_X + CONTENT_W, tocY, COL.border, 0.8);
  tocY -= 20;

  for (const item of tocEntries) {
    const leftTitle = `${item.num}.  ${item.title}`;
    const rightPg = `Page ${item.page}`;
    const pgW = measureText(rightPg, 9.2, true);

    pushText(coverOps, leftTitle, MARGIN_X + 4, tocY, { font: 'F2', size: 9.6, color: COL.navy });
    pushText(coverOps, rightPg, MARGIN_X + CONTENT_W - pgW - 4, tocY, {
      font: 'F2',
      size: 9.2,
      color: COL.cyan,
    });
    pushText(coverOps, item.desc, MARGIN_X + 20, tocY - 12.5, {
      font: 'F1',
      size: 8.3,
      color: COL.muted,
    });
    pushLine(coverOps, MARGIN_X + 4, tocY - 19, MARGIN_X + CONTENT_W - 4, tocY - 19, COL.borderLight, 0.45);
    tocY -= 32;
  }

  // Combine Page 1 + Body Pages and attach professional running headers & footers
  const allPagesOps = [coverOps, ...bodyPages];
  const totalPages = allPagesOps.length;
  const shortPaperTitle = wrapLines(paper.title || paper.filename, 310, 7.8, false)[0];

  allPagesOps.forEach((pageOps, idx) => {
    const pageNum = idx + 1;
    if (pageNum > 1) {
      const hdrLeft = 'ResearchLens';
      const hdrRightW = measureText(shortPaperTitle, 7.8, false);
      const hdrOps = [];
      pushText(hdrOps, hdrLeft, MARGIN_X, PAGE_H - 34, { font: 'F2', size: 8.2, color: COL.navy });
      pushText(hdrOps, shortPaperTitle, MARGIN_X + CONTENT_W - hdrRightW, PAGE_H - 34, {
        font: 'F1',
        size: 7.8,
        color: COL.muted,
      });
      pushLine(hdrOps, MARGIN_X, PAGE_H - 40, MARGIN_X + CONTENT_W, PAGE_H - 40, COL.border, 0.6);
      pageOps.unshift(...hdrOps);
    }

    const footerLeft = 'ResearchLens — Research Paper Passage Summarization and Knowledge Graph';
    const footerRight = `Page ${pageNum} of ${totalPages}`;
    const frW = measureText(footerRight, 8.0, true);
    pushLine(pageOps, MARGIN_X, 37, MARGIN_X + CONTENT_W, 37, COL.border, 0.6);
    pushText(pageOps, footerLeft, MARGIN_X, 24, { font: 'F1', size: 7.8, color: COL.muted });
    pushText(pageOps, footerRight, MARGIN_X + CONTENT_W - frW, 24, {
      font: 'F2',
      size: 8.0,
      color: COL.navy,
    });
  });

  // Assemble PDF 1.4 object table
  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objects[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>';

  const pageObjNums = [];
  let nextId = 6;

  for (const pageOps of allPagesOps) {
    const contentId = nextId++;
    const pageId = nextId++;
    pageObjNums.push(pageId);

    const streamStr = pageOps.join('\n');
    const streamByteLen = Buffer.byteLength(streamStr, 'latin1');
    objects[contentId] = `<< /Length ${streamByteLen} >>\nstream\n${streamStr}\nendstream`;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${contentId} 0 R >>`;
  }

  objects[2] = `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>`;

  const chunks = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'];
  const offsets = [0];
  let byteOffset = Buffer.byteLength(chunks[0], 'latin1');

  for (let id = 1; id < objects.length; id++) {
    offsets[id] = byteOffset;
    const entry = `${id} 0 obj\n${objects[id]}\nendobj\n`;
    chunks.push(entry);
    byteOffset += Buffer.byteLength(entry, 'latin1');
  }

  const xrefStart = byteOffset;
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(xref);

  return Buffer.from(chunks.join(''), 'latin1');
}
