// Server-side summarization & knowledge-graph concept extraction for ResearchLens (A13).
// - Summarizes 10+ extracted passages individually in controlled concurrent batches without resending the full PDF.
// - Extracts the simplified research knowledge graph directly from the extracted passages + their generated summaries.
// - Deduplicates identical in-flight API requests and handles 429/timeout/5xx transient errors with exponential backoff.
import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { config } from './config.js';
import { cacheGet, cacheSet } from './cache.js';
import { squash, truncate } from './text-utils.js';

const SUMMARY_SCHEMA_VERSION = 'v8-a13-summary';
const GRAPH_SCHEMA_VERSION = 'v8-a13-graph';

export const NODE_CATEGORIES = [
  'domain',
  'topic',
  'methodology',
  'dataset',
  'setup',
  'metrics',
  'finding',
];

export const RELATION_TYPES = [
  'encompasses',
  'addressed_by',
  'uses',
  'compared_with',
  'trained_on',
  'evaluated_on',
  'evaluated_using',
  'produces',
  'improves',
  'reduces',
];

let cachedClient = null;
let cachedSig = '';

// Coalesces identical concurrent or retried Gemini requests so duplicate payloads never hit the API twice
const inFlightRequests = new Map();

function getClient() {
  const key = config.geminiApiKey;
  if (!key) {
    const err = new Error(
      'API key is not configured on the server. Add GEMINI_API_KEY to .env and click Retry Failed Step.',
    );
    err.code = 'NO_API_KEY';
    err.permanent = true;
    throw err;
  }
  const timeout = config.requestTimeoutMs;
  const baseUrl = (process.env.GEMINI_API_BASE_URL || '').trim();
  const sig = `${key}|${timeout}|${baseUrl}`;
  if (!cachedClient || cachedSig !== sig) {
    cachedSig = sig;
    cachedClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        timeout,
        // Disable SDK's hidden 5x internal p-retry so executeValidatedJson's Retry-After & hard-quota logic controls retries cleanly
        retryOptions: { attempts: 1 },
        ...(baseUrl ? { baseUrl } : {}),
      },
    });
  }
  return cachedClient;
}

export function classifyGeminiError(err) {
  if (err?.code === 'NO_API_KEY') {
    return { permanent: true, retryAfterMs: 0, userMessage: err.message };
  }

  const status = Number(err?.status ?? err?.code ?? err?.httpStatus ?? 0);
  const rawMsg = String(err?.message || err || '');

  if (status === 401 || status === 403 || /API_KEY_INVALID|invalid api key|PERMISSION_DENIED/i.test(rawMsg)) {
    return {
      permanent: true,
      retryAfterMs: 0,
      userMessage: 'API authentication failed (HTTP 401/403). Verify GEMINI_API_KEY in .env and click Retry Failed Step.',
    };
  }

  if (status === 404 || /NOT_FOUND|is not found for API version|not supported for generateContent/i.test(rawMsg)) {
    return {
      permanent: true,
      retryAfterMs: 0,
      userMessage: 'Configured model is unavailable (HTTP 404). Check .env model configuration.',
    };
  }

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(rawMsg)) {
    const isHardQuota = /GenerateRequestsPerDay|PerDay|billing|plan and billing|quota_metric.*day|limit:\s*0\b/i.test(
      rawMsg,
    );
    if (isHardQuota) {
      return {
        permanent: true,
        retryAfterMs: 0,
        userMessage:
          'API daily/billing quota is exhausted (HTTP 429). Completed summaries are preserved — retry once quota resets.',
      };
    }
    const retryAfterMs = parseRetryAfterMs(err, rawMsg);
    return {
      permanent: false,
      retryAfterMs,
      userMessage:
        'Temporary API rate limit (HTTP 429) reached. Completed summaries are saved — wait a moment and click Retry Failed Step.',
    };
  }

  if (status === 400) {
    return {
      permanent: true,
      retryAfterMs: 0,
      userMessage: `Request payload rejected (HTTP 400): ${truncate(rawMsg, 140)}`,
    };
  }

  if (status === 408 || status === 504 || /timeout|ETIMEDOUT|AbortError|deadline/i.test(rawMsg)) {
    return {
      permanent: false,
      retryAfterMs: 0,
      userMessage: `Request timed out after ${Math.round(config.requestTimeoutMs / 1000)}s. Completed work is saved — click Retry Failed Step.`,
    };
  }

  if (/fetch failed|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket|network/i.test(rawMsg)) {
    return {
      permanent: false,
      retryAfterMs: 0,
      userMessage: 'Network connection was interrupted. Completed work is saved — click Retry Failed Step.',
    };
  }

  if ([500, 502, 503].includes(status) || /UNAVAILABLE|overloaded|high demand|INTERNAL/i.test(rawMsg)) {
    return {
      permanent: false,
      retryAfterMs: parseRetryAfterMs(err, rawMsg),
      userMessage: `Service experienced temporary high load (HTTP ${status || 503}). Completed summaries are saved — click Retry Failed Step.`,
    };
  }

  if (err instanceof SyntaxError) {
    return {
      permanent: false,
      retryAfterMs: 0,
      userMessage: 'Received an incomplete JSON response. Completed work is saved — click Retry Failed Step.',
    };
  }

  return {
    permanent: Boolean(err?.permanent),
    retryAfterMs: 0,
    userMessage: `Processing error: ${truncate(rawMsg, 160)}`,
  };
}

function parseRetryAfterMs(err, rawMsg) {
  const hdr = err?.headers?.get?.('retry-after') ?? err?.headers?.['retry-after'];
  if (hdr) {
    const secs = Number(hdr);
    if (Number.isFinite(secs) && secs > 0) return Math.min(15000, Math.ceil(secs * 1000));
    const dateMs = Date.parse(hdr) - Date.now();
    if (Number.isFinite(dateMs) && dateMs > 0) return Math.min(15000, dateMs);
  }
  const delayMatch = rawMsg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"|retry in (\d+(?:\.\d+)?)s/i);
  if (delayMatch) {
    const secs = Number(delayMatch[1] || delayMatch[2]);
    if (Number.isFinite(secs) && secs > 0) return Math.min(15000, Math.ceil(secs * 1000));
  }
  return 0;
}

async function executeValidatedJson(prompt, schema, systemInstruction) {
  const ai = getClient();
  const model = config.geminiModel;

  const params = {
    model,
    contents: prompt,
    config: {
      systemInstruction,
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
      ...(model.startsWith('gemini-3') ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } } : {}),
    },
  };

  const maxRetries = 2;
  let lastInfo = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await ai.models.generateContent(params);
      const rawText = res?.text;
      if (!rawText || typeof rawText !== 'string') {
        throw Object.assign(new Error('Empty response body from API.'), { status: 502 });
      }
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object') {
        throw new SyntaxError('Response was not a JSON object.');
      }
      return parsed;
    } catch (err) {
      const info = classifyGeminiError(err);
      lastInfo = info;
      if (info.permanent || attempt >= maxRetries) {
        const finalErr = new Error(info.userMessage);
        finalErr.permanent = info.permanent;
        throw finalErr;
      }
      const expDelay = 900 * Math.pow(2, attempt) + Math.floor(Math.random() * 350);
      const waitMs = Math.max(info.retryAfterMs, expDelay);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  throw new Error(lastInfo?.userMessage || 'API request failed.');
}

async function generateValidatedJson(prompt, schema, systemInstruction) {
  const reqHash = crypto
    .createHash('sha256')
    .update(`${config.geminiModel}|${systemInstruction}|${prompt}`)
    .digest('hex');

  if (inFlightRequests.has(reqHash)) {
    return inFlightRequests.get(reqHash);
  }

  const pending = executeValidatedJson(prompt, schema, systemInstruction).finally(() => {
    inFlightRequests.delete(reqHash);
  });
  inFlightRequests.set(reqHash, pending);
  return pending;
}

const clean = (s, max) =>
  truncate(String(s ?? '').replace(/[\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim(), max);

/**
 * Verifies that `candidate` does not introduce decimal or percentage metrics absent from `sourceText`,
 * while recognizing equivalent canonical numeric notations (e.g. "2" vs "2.0", ".1" vs "0.1").
 */
export function hasUntracedMetrics(candidate, sourceText) {
  const cleanTok = (n) => n.replace(/,/g, '').replace(/%$/, '');
  const src = String(sourceText || '');
  const sourceNums = new Set();

  const rawMatches = src.match(/(?<!\d)(?:\d[\d,]*(?:\.\d+)?|\.\d+)(?!\d)/g) || [];
  for (const raw of rawMatches) {
    const cleaned = cleanTok(raw);
    sourceNums.add(cleaned);
    const numVal = Number(cleaned);
    if (Number.isFinite(numVal)) {
      sourceNums.add(String(numVal));
    }
  }

  const metricTokens = String(candidate || '').match(/(?<!\d)\d+(?:\.\d+)?%|(?<!\d)\d+\.\d+(?!\d)/g) || [];
  for (const tok of metricTokens) {
    const cleaned = cleanTok(tok);
    const numVal = Number(cleaned);
    if (!sourceNums.has(cleaned) && !(Number.isFinite(numVal) && sourceNums.has(String(numVal)))) {
      return true;
    }
  }
  return false;
}

export const hasUntracedNumbers = hasUntracedMetrics;

// ---- 1. Individual Passage Summarization ----------------------------------------------------

const PASSAGE_SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          passage_id: { type: 'string' },
          focus_aspect: {
            type: 'string',
            description: 'Specific 2-4 word label for this passage’s focus (e.g., "Scaled Dot-Product Attention", "WMT BLEU Results").',
          },
          summary: {
            type: 'string',
            description: 'Concise 1-2 sentence factual summary (22-50 words) grounded strictly in this passage.',
          },
        },
        required: ['passage_id', 'focus_aspect', 'summary'],
      },
    },
  },
  required: ['items'],
};

const PASSAGE_SUMMARY_SYSTEM = `Write a distinct, concise 1-2 sentence academic summary for each individual passage.
Rules:
- Use ONLY facts, methods, datasets, metrics, and numbers explicitly present in that passage.
- Keep exact model/dataset names and exact numerical values in their original form (never convert words like "half" or "double" into new percentages or decimals absent from the passage).
- Make each summary specific to its passage; avoid meta-openers ("This passage...", "The authors...") and plain-text any math.`;

function summaryCacheKey(passage) {
  return crypto
    .createHash('sha256')
    .update(`${SUMMARY_SCHEMA_VERSION}|${config.geminiModel}|${passage.paperTitle}|p${passage.page}|${passage.text}`)
    .digest('hex');
}

export async function summarizePassageBatch(passages, onItemDone, { allowCache = false } = {}) {
  const results = new Map();
  const uncached = [];

  for (const p of passages) {
    // Skip passages that already have a completed summary (e.g. during job retry)
    if (p.ai?.summary && !hasUntracedMetrics(p.ai.summary, p.text)) {
      results.set(p.id, p.ai);
      onItemDone?.(p.id, p.ai);
      continue;
    }
    if (allowCache) {
      const hit = await cacheGet('passage_summary', summaryCacheKey(p));
      if (hit && hit.summary && !hasUntracedMetrics(hit.summary, p.text)) {
        results.set(p.id, hit);
        onItemDone?.(p.id, hit);
        continue;
      }
    }
    uncached.push(p);
  }

  if (!uncached.length) return results;

  const blocks = uncached
    .map((p) => `[${p.id} | Page ${p.page} | ${p.section}]\n${p.text}`)
    .join('\n\n');

  const prompt = `Paper: "${uncached[0].paperTitle}"\nGenerate a distinct, non-repetitive summary for each passage (${uncached.map((p) => p.id).join(', ')}):\n\n${blocks}`;

  const parsed = await generateValidatedJson(prompt, PASSAGE_SUMMARY_SCHEMA, PASSAGE_SUMMARY_SYSTEM);
  const byId = new Map(
    (Array.isArray(parsed.items) ? parsed.items : []).map((it) => [String(it?.passage_id || '').trim(), it]),
  );

  const seenBatchSummaries = new Set();
  const missingOrInvalid = [];

  for (const p of uncached) {
    const raw = byId.get(p.id);
    const summary = clean(raw?.summary, 450);
    const sq = squash(summary);
    if (!summary || summary.length < 18 || hasUntracedMetrics(summary, p.text) || seenBatchSummaries.has(sq)) {
      missingOrInvalid.push(p);
      continue;
    }
    seenBatchSummaries.add(sq);
    const validated = {
      summary,
      focusAspect: clean(raw?.focus_aspect, 44) || p.section,
    };
    if (allowCache) {
      await cacheSet('passage_summary', summaryCacheKey(p), validated);
    }
    results.set(p.id, validated);
    onItemDone?.(p.id, validated);
  }

  if (missingOrInvalid.length > 0) {
    const retryBlocks = missingOrInvalid
      .map((p) => `[${p.id} | Page ${p.page} | ${p.section}]\n${p.text}`)
      .join('\n\n');
    const retryPrompt = `Paper: "${missingOrInvalid[0].paperTitle}"\nStrictly use ONLY verbatim facts and exact numbers from each passage (do not invent percentages or decimals) and make every summary distinct. Summarize (${missingOrInvalid.map((p) => p.id).join(', ')}):\n\n${retryBlocks}`;
    const retryParsed = await generateValidatedJson(
      retryPrompt,
      PASSAGE_SUMMARY_SCHEMA,
      PASSAGE_SUMMARY_SYSTEM,
    );
    const retryMap = new Map(
      (Array.isArray(retryParsed.items) ? retryParsed.items : []).map((it) => [String(it?.passage_id || '').trim(), it]),
    );

    for (const p of missingOrInvalid) {
      const raw = retryMap.get(p.id);
      const summary = clean(raw?.summary, 450);
      if (!summary || summary.length < 18 || hasUntracedMetrics(summary, p.text)) {
        throw new Error(
          `Could not verify source-grounded summary for passage ${p.id}. Completed summaries are saved — click Retry Failed Step.`,
        );
      }
      const validated = {
        summary,
        focusAspect: clean(raw?.focus_aspect, 44) || p.section,
      };
      if (allowCache) {
        await cacheSet('passage_summary', summaryCacheKey(p), validated);
      }
      results.set(p.id, validated);
      onItemDone?.(p.id, validated);
    }
  }

  return results;
}

// ---- 2. Summary- & Evidence-Grounded Simplified Knowledge Graph Extraction ------------------

const PAPER_GRAPH_SCHEMA = {
  type: 'object',
  properties: {
    concepts: {
      type: 'array',
      description: '8 to 12 most relevant, non-duplicate, evidence-supported research concepts from this paper.',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Short ID: c1, c2, ...' },
          name: {
            type: 'string',
            description: 'Concise specific concept name (2-4 words, <= 30 chars, e.g. "Sequence Transduction", "Transformer", "WMT 2014 En-De", "BLEU Score", "28.4 BLEU").',
          },
          category: { type: 'string', enum: NODE_CATEGORIES },
          explanation: {
            type: 'string',
            description: 'Concise 1-sentence explanation grounded strictly in the cited passages.',
          },
          passage_ids: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['id', 'name', 'category', 'explanation', 'passage_ids'],
      },
    },
    relationships: {
      type: 'array',
      description: '8 to 13 explicit, evidence-supported directional relationships.',
      items: {
        type: 'object',
        properties: {
          source_id: { type: 'string' },
          relation: { type: 'string', enum: RELATION_TYPES },
          target_id: { type: 'string' },
          explanation: {
            type: 'string',
            description: 'Concise 1-sentence explanation of how the cited passage(s) support this link.',
          },
          passage_ids: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['source_id', 'relation', 'target_id', 'explanation', 'passage_ids'],
      },
    },
  },
  required: ['concepts', 'relationships'],
};

const PAPER_GRAPH_SYSTEM = `Construct a simplified research knowledge graph (8-12 core concepts, 8-13 relationships) from the summarized passages.
Categories (include ONLY those genuinely supported):
- domain: Broad field (e.g. "Natural Language Processing")
- topic: Specific problem/task (e.g. "Sequence Transduction")
- methodology: Proposed model/mechanism or key baseline (e.g. "Transformer", "Multi-Head Attention")
- dataset: Named dataset/benchmark (e.g. "WMT 2014 En-De")
- setup: Central training/hardware detail if emphasized
- metrics: Specific evaluation metric (e.g. "BLEU Score", "F1 Score")
- finding: Key quantitative/empirical result (<= 5 words, e.g. "28.4 BLEU")

Directional flow (source -> relation -> target):
domain -> encompasses -> topic -> addressed_by -> methodology; methodology -> uses/compared_with -> methodology/setup; methodology -> trained_on/evaluated_on -> dataset; methodology/dataset -> evaluated_using -> metrics; methodology/metrics -> produces/improves/reduces -> finding.
Omit generic filler ("Model", "Dataset", "Accuracy") and duplicates. Every item MUST cite exact supporting passage_ids without inventing numbers.`;

export async function extractPaperGraphWithGemini(passages, paperTitle, { allowCache = false } = {}) {
  const digest = crypto
    .createHash('sha256')
    .update(
      `${GRAPH_SCHEMA_VERSION}|${config.geminiModel}|${paperTitle}|${passages
        .map((p) => `${p.id}:p${p.page}:${p.ai?.summary || ''}`)
        .join('||')}`,
    )
    .digest('hex');

  if (allowCache) {
    const cached = await cacheGet('paper_graph', digest);
    if (cached && Array.isArray(cached.concepts) && Array.isArray(cached.relationships)) {
      return cached;
    }
  }

  // Reuses generated summaries + focus labels with a compact source anchor (avoids re-sending full passage text)
  const digestBlocks = passages
    .map((p) => {
      const aspect = p.ai?.focusAspect ? ` (${p.ai.focusAspect})` : '';
      const sumLine = p.ai?.summary ? `Summary: ${p.ai.summary}\n` : '';
      return `[${p.id} | p.${p.page} | ${p.section}${aspect}]\n${sumLine}Anchor: ${truncate(p.text, 175)}`;
    })
    .join('\n\n');

  const prompt = `Paper: "${paperTitle}"\nBuild the simplified knowledge graph from these ${passages.length} summarized passages:\n\n${digestBlocks}`;

  const parsed = await generateValidatedJson(prompt, PAPER_GRAPH_SCHEMA, PAPER_GRAPH_SYSTEM);
  const out = {
    concepts: Array.isArray(parsed.concepts) ? parsed.concepts : [],
    relationships: Array.isArray(parsed.relationships) ? parsed.relationships : [],
  };

  if (allowCache) {
    await cacheSet('paper_graph', digest, out);
  }
  return out;
}
