// Validates, deduplicates, direction-normalizes, and simplifies the single-paper research knowledge graph (A13).
import { normKey, acronymsOf, initialsOf, jaccard, appearsIn, squash, truncate } from './text-utils.js';
import { sentenceSplit } from './passages.js';
import { NODE_CATEGORIES, RELATION_TYPES, hasUntracedMetrics } from './gemini.js';

const MAX_GRAPH_NODES = 14;

const GENERIC_KEYS = new Set(
  [
    'model', 'method', 'methodology', 'approach', 'baseline', 'baseline model', 'experiment', 'experimental setup',
    'result', 'experimental result', 'finding', 'key finding', 'data', 'dataset', 'training', 'evaluation', 'analysis',
    'performance', 'proposed', 'proposed model', 'proposed method', 'our model', 'framework', 'system',
    'algorithm', 'technique', 'accuracy', 'error', 'score', 'task', 'network', 'neural network', 'benchmark', 'study',
    'research', 'research topic', 'research domain', 'paper', 'author', 'state art', 'problem', 'conclusion',
    'future work', 'parameter', 'feature', 'metric', 'evaluation metric',
  ].map(normKey),
);

export const RELATION_LABELS = {
  encompasses: 'encompasses',
  addressed_by: 'addressed by',
  uses: 'uses',
  compared_with: 'compared with',
  trained_on: 'trained on',
  evaluated_on: 'evaluated on',
  evaluated_using: 'evaluated using',
  produces: 'produces',
  improves: 'improves',
  reduces: 'reduces',
};

export const CATEGORY_LABELS = {
  domain: 'Research Domain',
  topic: 'Research Problem / Topic',
  methodology: 'Methodology / Models',
  dataset: 'Dataset',
  setup: 'Experimental Setup',
  metrics: 'Evaluation Metrics',
  finding: 'Key Findings',
};

function detectSplitTag(name) {
  const s = String(name || '').toLowerCase();
  const tags = [];
  if (/\btrain(?:ing)?\b/.test(s)) tags.push('train');
  if (/\b(?:val(?:idation)?|dev(?:elopment)?)\b/.test(s)) tags.push('val');
  if (/\btest(?:ing)?\b/.test(s)) tags.push('test');
  return tags.join('+');
}

function numericSignature(name) {
  return (String(name || '').match(/\b\d+(?:\.\d+)?%?/g) || []).join('|');
}

function canMergeConcepts(a, b) {
  if (a.category !== b.category) return false;

  const splitA = detectSplitTag(a.name);
  const splitB = detectSplitTag(b.name);
  if (splitA && splitB && splitA !== splitB) return false;
  if (a.category === 'dataset' && splitA !== splitB) return false;

  const numA = numericSignature(a.name);
  const numB = numericSignature(b.name);
  if (
    (a.category === 'finding' || a.category === 'setup' || a.category === 'metrics' || a.category === 'dataset') &&
    numA !== numB
  ) {
    return false;
  }

  return true;
}

/**
 * Ensures directional arrows strictly follow the logical top-to-bottom research flow:
 * Domain -> Topic -> Methodology -> Dataset / Setup -> Metrics -> Finding.
 */
function normalizeEdgeDirection(srcCat, tgtCat, relation) {
  if (relation === 'encompasses' && srcCat === 'topic' && tgtCat === 'domain') {
    return { swapped: true, relation: 'encompasses' };
  }
  if (relation === 'addressed_by' && srcCat === 'methodology' && (tgtCat === 'topic' || tgtCat === 'domain')) {
    return { swapped: true, relation: 'addressed_by' };
  }
  if ((relation === 'trained_on' || relation === 'evaluated_on') && srcCat === 'dataset' && tgtCat === 'methodology') {
    return { swapped: true, relation };
  }
  if (
    relation === 'evaluated_using' &&
    srcCat === 'metrics' &&
    (tgtCat === 'methodology' || tgtCat === 'dataset' || tgtCat === 'setup')
  ) {
    return { swapped: true, relation: 'evaluated_using' };
  }
  if (
    (relation === 'produces' || relation === 'improves' || relation === 'reduces') &&
    srcCat === 'finding' &&
    tgtCat !== 'finding'
  ) {
    return { swapped: true, relation };
  }
  return { swapped: false, relation };
}

function resolveVerifiedEvidence(quote, passageIds, passageById, searchTerms = '') {
  const cleanQuote = truncate(String(quote || '').replace(/\s+/g, ' ').trim(), 260);
  for (const pid of passageIds) {
    const p = passageById.get(pid);
    if (!p) continue;
    if (cleanQuote && appearsIn(cleanQuote, squash(p.text))) {
      return { passageId: pid, page: p.page, text: cleanQuote };
    }
  }

  const tokens = normKey(searchTerms)
    .split(' ')
    .filter((w) => w.length >= 3);

  let bestMatch = null;
  let bestScore = -1;

  for (const pid of passageIds) {
    const p = passageById.get(pid);
    if (!p) continue;
    const sentences = sentenceSplit(p.text).filter((s) => s.length >= 25);
    for (const s of sentences) {
      const lower = s.toLowerCase();
      const score = tokens.reduce((acc, t) => acc + (lower.includes(t) ? 1 : 0), 0);
      if (score > bestScore) {
        bestScore = score;
        bestMatch = { passageId: pid, page: p.page, text: truncate(s, 280) };
      }
    }
    if (!bestMatch && p.text) {
      bestMatch = { passageId: pid, page: p.page, text: truncate(p.text, 250) };
    }
  }
  return bestMatch;
}

export function buildValidatedPaperGraph(passages, rawGraph) {
  const passageById = new Map(passages.map((p) => [p.id, p]));
  const validPassageIds = new Set(passages.map((p) => p.id));

  const validConcepts = [];
  const rawIndexByCid = new Map();

  for (const c of rawGraph?.concepts || []) {
    const cid = String(c?.id || '').trim();
    const rawName = String(c?.name || '').replace(/[\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim();
    const name = truncate(rawName, 76);
    const category = c?.category;
    const explanation = truncate(
      String(c?.explanation || '').replace(/[\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim(),
      260,
    );
    const key = normKey(rawName);

    if (!cid || !name || !key || !NODE_CATEGORIES.includes(category)) continue;
    if (GENERIC_KEYS.has(key)) continue;

    let pids = [...new Set((Array.isArray(c.passage_ids) ? c.passage_ids : []).map((x) => String(x).trim()))].filter(
      (pid) => validPassageIds.has(pid) && Number.isInteger(passageById.get(pid)?.page) && passageById.get(pid).page >= 1,
    );
    if (!pids.length) continue;

    const citedText = pids.map((pid) => passageById.get(pid).text).join('\n');
    if (hasUntracedMetrics(name, citedText)) {
      const matchingPid = passages.find((p) => !hasUntracedMetrics(name, p.text))?.id;
      const alphaKey = squash(name.replace(/\d+(?:\.\d+)?%?/g, '')).slice(0, 8);
      if (matchingPid && alphaKey.length >= 3 && squash(passageById.get(matchingPid).text).includes(alphaKey)) {
        pids = [...new Set([matchingPid, ...pids])];
      } else {
        continue;
      }
    }

    const combinedText = pids.map((pid) => passageById.get(pid).text).join('\n');
    const safeExplanation = hasUntracedMetrics(explanation, combinedText) ? '' : explanation;
    const evidence = resolveVerifiedEvidence(c.evidence_quote, pids, passageById, name);
    if (!evidence) continue;

    const idx = validConcepts.length;
    validConcepts.push({
      idx,
      cid,
      name,
      key,
      category,
      explanation: safeExplanation,
      passageIds: pids,
      evidence,
    });
    rawIndexByCid.set(cid, idx);
  }

  if (!validConcepts.length) {
    return {
      nodes: [],
      edges: [],
      stats: {
        rawConcepts: 0,
        uniqueConcepts: 0,
        duplicatesMerged: 0,
        removedConcepts: 0,
        nodes: 0,
        edges: 0,
        multiPassageNodes: 0,
      },
    };
  }

  // Consolidate duplicate & acronym-equivalent concepts within the same category
  const parent = validConcepts.map((c) => c.idx);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (!canMergeConcepts(validConcepts[ra], validConcepts[rb])) return;
    parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };

  for (let i = 0; i < validConcepts.length; i++) {
    for (let j = i + 1; j < validConcepts.length; j++) {
      const a = validConcepts[i];
      const b = validConcepts[j];
      if (!canMergeConcepts(a, b)) continue;

      if (a.key === b.key) {
        union(i, j);
        continue;
      }

      const strippedA = a.key.replace(/ (model|network|architecture|system|dataset|benchmark|metric|rate|score)$/, '');
      const strippedB = b.key.replace(/ (model|network|architecture|system|dataset|benchmark|metric|rate|score)$/, '');
      if (strippedA && strippedA === strippedB) {
        union(i, j);
        continue;
      }

      if (a.category !== 'finding') {
        const acrsA = acronymsOf(a.name);
        const acrsB = acronymsOf(b.name);
        if (acrsA.length && acrsA.some((x) => acrsB.includes(x) || x === initialsOf(b.key))) {
          union(i, j);
          continue;
        }
        if (acrsB.length && acrsB.some((x) => x === initialsOf(a.key))) {
          union(i, j);
          continue;
        }
        if (a.key.includes(' ') && b.key.includes(' ') && jaccard(a.key, b.key) >= 0.8) {
          union(i, j);
        }
      }
    }
  }

  const groups = new Map();
  for (const c of validConcepts) {
    const root = find(c.idx);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(c);
  }

  const uniqueCount = groups.size;
  const clusterByRoot = new Map();
  for (const [root, members] of groups) {
    const primary = [...members].sort(
      (a, b) => b.passageIds.length - a.passageIds.length || a.name.length - b.name.length,
    )[0];
    const passageIds = [...new Set(members.flatMap((m) => m.passageIds))];
    const explanation = members.map((m) => m.explanation).find(Boolean) || '';
    clusterByRoot.set(root, {
      root,
      category: primary.category,
      label: primary.name,
      explanation,
      passageIds,
      members,
    });
  }

  const edgeMap = new Map();
  for (const r of rawGraph?.relationships || []) {
    const rawRel = r?.relation === 'part_of_domain' ? 'encompasses' : r?.relation;
    if (!RELATION_TYPES.includes(rawRel)) continue;

    const srcIdx = rawIndexByCid.get(String(r?.source_id || '').trim());
    const tgtIdx = rawIndexByCid.get(String(r?.target_id || '').trim());
    if (srcIdx === undefined || tgtIdx === undefined) continue;

    let srcRoot = find(srcIdx);
    let tgtRoot = find(tgtIdx);
    if (srcRoot === tgtRoot || !clusterByRoot.has(srcRoot) || !clusterByRoot.has(tgtRoot)) continue;

    // Handle legacy part_of_domain or inverted edge directions so arrows flow cleanly top-to-bottom
    if (r?.relation === 'part_of_domain') {
      [srcRoot, tgtRoot] = [tgtRoot, srcRoot];
    }
    const dir = normalizeEdgeDirection(
      clusterByRoot.get(srcRoot).category,
      clusterByRoot.get(tgtRoot).category,
      rawRel,
    );
    if (dir.swapped) {
      [srcRoot, tgtRoot] = [tgtRoot, srcRoot];
    }
    const relation = dir.relation;

    const pids = [...new Set((Array.isArray(r.passage_ids) ? r.passage_ids : []).map((x) => String(x).trim()))].filter(
      (pid) => validPassageIds.has(pid),
    );
    if (!pids.length) continue;

    const citedText = pids.map((pid) => passageById.get(pid).text).join('\n');
    const rawExp = truncate(
      String(r?.explanation || '').replace(/[\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim(),
      250,
    );
    if (rawExp && hasUntracedMetrics(rawExp, citedText)) continue;

    const evidence = resolveVerifiedEvidence(
      r.evidence_quote,
      pids,
      passageById,
      `${clusterByRoot.get(srcRoot).label} ${clusterByRoot.get(tgtRoot).label}`,
    );
    if (!evidence) continue;

    const edgeKey = `${srcRoot}|${relation}|${tgtRoot}`;
    if (!edgeMap.has(edgeKey)) {
      edgeMap.set(edgeKey, {
        srcRoot,
        tgtRoot,
        relation,
        label: RELATION_LABELS[relation] || relation,
        explanation: rawExp,
        passageIds: new Set(),
        evidences: [],
      });
    }
    const e = edgeMap.get(edgeKey);
    pids.forEach((pid) => e.passageIds.add(pid));
    if (!e.explanation && rawExp) e.explanation = rawExp;
    if (!e.evidences.some((ev) => ev.passageId === evidence.passageId)) {
      e.evidences.push(evidence);
    }
  }

  const degreeByRoot = new Map();
  for (const e of edgeMap.values()) {
    degreeByRoot.set(e.srcRoot, (degreeByRoot.get(e.srcRoot) || 0) + 1);
    degreeByRoot.set(e.tgtRoot, (degreeByRoot.get(e.tgtRoot) || 0) + 1);
  }

  const CATEGORY_WEIGHT = {
    topic: 5,
    methodology: 5.2,
    dataset: 4.6,
    finding: 4.6,
    metrics: 4.3,
    setup: 4,
    domain: 4.2,
  };

  let candidates = [...clusterByRoot.values()]
    .filter((c) => (degreeByRoot.get(c.root) || 0) > 0)
    .map((c) => ({
      ...c,
      degree: degreeByRoot.get(c.root) || 0,
      score: c.passageIds.length * 6 + (degreeByRoot.get(c.root) || 0) * 5 + (CATEGORY_WEIGHT[c.category] || 3),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_GRAPH_NODES);

  const keptRoots = new Set(candidates.map((c) => c.root));
  const keptEdgesRaw = [...edgeMap.values()].filter((e) => keptRoots.has(e.srcRoot) && keptRoots.has(e.tgtRoot));

  const finalDeg = new Map();
  for (const e of keptEdgesRaw) {
    finalDeg.set(e.srcRoot, (finalDeg.get(e.srcRoot) || 0) + 1);
    finalDeg.set(e.tgtRoot, (finalDeg.get(e.tgtRoot) || 0) + 1);
  }
  candidates = candidates.filter((c) => (finalDeg.get(c.root) || 0) > 0);

  const CATEGORY_PREFIX = {
    domain: 'dom',
    topic: 'top',
    methodology: 'met',
    dataset: 'dat',
    setup: 'set',
    metrics: 'mtr',
    finding: 'fin',
  };

  const nodeIdByRoot = new Map();
  const catCounters = {};
  const nodes = candidates.map((c) => {
    catCounters[c.category] = (catCounters[c.category] || 0) + 1;
    const prefix = CATEGORY_PREFIX[c.category] || 'n';
    const id = `${prefix}${catCounters[c.category]}`;
    nodeIdByRoot.set(c.root, id);

    const sources = c.passageIds
      .map((pid) => {
        const p = passageById.get(pid);
        const ev = resolveVerifiedEvidence('', [pid], passageById, c.label);
        return p
          ? {
              passageId: p.id,
              page: p.page,
              section: p.section,
              formattingWarning: p.formattingWarning || '',
              evidence: ev?.text || truncate(p.text, 240),
            }
          : null;
      })
      .filter(Boolean);

    const pages = [...new Set(sources.map((s) => s.page))].sort((a, b) => a - b);

    return {
      id,
      category: c.category,
      categoryLabel: CATEGORY_LABELS[c.category] || c.category,
      label: c.label,
      explanation: c.explanation,
      passageIds: c.passageIds,
      pages,
      passageCount: c.passageIds.length,
      recurrent: c.passageIds.length > 1,
      degree: finalDeg.get(c.root) || 0,
      sources,
    };
  });

  const edges = keptEdgesRaw
    .filter((e) => nodeIdByRoot.has(e.srcRoot) && nodeIdByRoot.has(e.tgtRoot))
    .map((e, idx) => {
      const passageIds = [...e.passageIds];
      const srcLabel = clusterByRoot.get(e.srcRoot)?.label || '';
      const tgtLabel = clusterByRoot.get(e.tgtRoot)?.label || '';
      const sources = passageIds
        .map((pid) => {
          const p = passageById.get(pid);
          const ev =
            e.evidences.find((x) => x.passageId === pid) ||
            resolveVerifiedEvidence('', [pid], passageById, `${srcLabel} ${tgtLabel}`);
          return p
            ? {
                passageId: p.id,
                page: p.page,
                section: p.section,
                formattingWarning: p.formattingWarning || '',
                evidence: ev?.text || truncate(p.text, 240),
              }
            : null;
        })
        .filter(Boolean);

      const pages = [...new Set(sources.map((s) => s.page))].sort((a, b) => a - b);

      return {
        id: `e${idx + 1}`,
        source: nodeIdByRoot.get(e.srcRoot),
        target: nodeIdByRoot.get(e.tgtRoot),
        sourceLabel: srcLabel,
        targetLabel: tgtLabel,
        relation: e.relation,
        label: e.label,
        explanation: e.explanation,
        passageIds,
        pages,
        weight: passageIds.length,
        sources,
      };
    });

  return {
    nodes,
    edges,
    stats: {
      rawConcepts: validConcepts.length,
      uniqueConcepts: uniqueCount,
      duplicatesMerged: Math.max(0, validConcepts.length - uniqueCount),
      removedConcepts: Math.max(0, uniqueCount - nodes.length),
      nodes: nodes.length,
      edges: edges.length,
      multiPassageNodes: nodes.filter((n) => n.recurrent).length,
    },
  };
}

export function runFinalValidation(passages, graph) {
  if (!Array.isArray(passages) || !passages.length) {
    throw new Error('Validation failed: no passages extracted.');
  }
  for (const p of passages) {
    if (!Number.isInteger(p.page) || p.page < 1) {
      throw new Error(`Validation failed: passage ${p.id} lacks an exact PDF page reference.`);
    }
    if (!p.ai?.summary || p.ai.summary.length < 15) {
      throw new Error(`Validation failed: passage ${p.id} is missing a completed individual summary.`);
    }
  }
  if (!graph || !Array.isArray(graph.nodes) || !graph.nodes.length || !Array.isArray(graph.edges) || !graph.edges.length) {
    throw new Error('Validation failed: knowledge graph lacks verified concepts or relationships.');
  }
  const nodeIds = new Set();
  for (const n of graph.nodes) {
    if (nodeIds.has(n.id)) throw new Error(`Validation failed: duplicate graph node ID ${n.id}.`);
    nodeIds.add(n.id);
    if (!n.passageIds?.length || !n.pages?.length || !n.sources?.length) {
      throw new Error(`Validation failed: concept "${n.label}" lacks supporting passage evidence.`);
    }
  }
  for (const e of graph.edges) {
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) {
      throw new Error(`Validation failed: relationship ${e.id} references an unknown concept.`);
    }
    if (!e.passageIds?.length || !e.pages?.length || !e.sources?.length) {
      throw new Error(`Validation failed: relationship ${e.id} lacks supporting passage evidence.`);
    }
  }
  return true;
}
