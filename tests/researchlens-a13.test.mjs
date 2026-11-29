// Portable Automated Verification Suite for ResearchLens (`npm test`).
// Self-contained: generates valid multi-page research paper PDFs in memory with zero machine-specific paths.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { getDocumentProxy, extractText } from 'unpdf';

import { extractPdf, sha256, ExtractionError } from '../src/extract.js';
import { selectPaperPassages } from '../src/passages.js';
import { classifyGeminiError, hasUntracedMetrics } from '../src/gemini.js';
import { buildValidatedPaperGraph, runFinalValidation } from '../src/graph.js';

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * Builds a valid multi-page academic PDF 1.4 buffer in memory with structured headings and 12+ prose paragraphs
 * so tests run identically on any developer machine, Docker container, or CI runner without external PDF fixtures.
 */
function buildSyntheticResearchPdf(title, topicPrefix) {
  const sections = [
    {
      heading: 'Abstract',
      paragraphs: [
        `We propose ${topicPrefix}Net, a neural sequence transduction architecture designed to model long-range structural dependencies across scientific corpora. Traditional recurrent encoders process tokens sequentially and suffer from severe latency bottlenecks on long sequences. Experiments on standard benchmarks demonstrate that ${topicPrefix}Net achieves 92.4% accuracy while reducing training time by half. Furthermore, the learned representations transfer effectively across downstream classification and structured prediction tasks without task-specific architectural modifications.`,
      ],
    },
    {
      heading: '1 Introduction',
      paragraphs: [
        `Deep representation learning has transformed natural language processing and automated scientific reasoning across large document collections. However, recurrent and convolutional architectures struggle to balance computational parallelism with global context modeling when sequence lengths exceed several hundred tokens across complex technical passages. Overcoming this sequential computation barrier is essential for scaling neural encoders to full-length scientific manuscripts and multi-document corpora.`,
      ],
    },
    {
      heading: '1.1 Problem Statement',
      paragraphs: [
        `In this paper, we investigate multi-scale attention mechanisms that connect arbitrary token positions in a constant number of operations. Our formulation preserves positional order through sinusoidal embeddings while eliminating recurrent state bottlenecks during mini-batch optimization on modern accelerator hardware. By bounding the maximum interaction path length to unit complexity, the model captures long-distance dependencies reliably.`,
      ],
    },
    {
      heading: '2 Related Work',
      paragraphs: [
        `Prior sequence transduction systems rely predominantly on gated recurrent networks and convolutional encoders paired with attention layers. While factorization tricks and conditional computation improve throughput, sequential hidden-state propagation remains a fundamental scalability constraint on long context windows. Stacked dilated convolutions reduce path length logarithmically but still require multiple layers to connect distant tokens.`,
      ],
    },
    {
      heading: '2.1 Self-Attention Background',
      paragraphs: [
        `Self-attention mechanisms relate distinct positions within a single sequence to compute contextualized representations directly without recurrent gates. Unlike prior hybrid models, ${topicPrefix}Net relies exclusively on stacked self-attention layers and point-wise feed-forward projections for end-to-end representation learning. Empirical studies show that direct pairwise token interactions yield sharper syntactic and semantic alignments.`,
      ],
    },
    {
      heading: '3 Methodology',
      paragraphs: [
        `The proposed ${topicPrefix}Net architecture consists of six identical encoder layers and six identical decoder layers residual-connected around layer normalization. Each layer contains a multi-head scaled dot-product attention module followed by a two-layer position-wise feed-forward network with rectified linear activations. Every sub-layer produces hidden representations of uniform dimensionality to support identity residual connections.`,
      ],
    },
    {
      heading: '3.1 Multi-Head Attention',
      paragraphs: [
        `Multi-head attention projects queries, keys, and values into eight parallel subspaces so the model jointly attends to syntactic and semantic features at different positions. Scaling the dot products by the inverse square root of the key dimension prevents softmax saturation in high-dimensional representation spaces. The independent head outputs are concatenated and linearly projected back into the model dimension.`,
      ],
    },
    {
      heading: '3.2 Positional Formulation',
      paragraphs: [
        `To encode token order without recurrence, we add deterministic sinusoidal positional encodings to the input token embeddings at the bottom of the encoder and decoder stacks. This parameterization enables smooth extrapolation to sequence lengths longer than any examples encountered during training. Each dimension of the encoding corresponds to a geometric progression of wavelengths across token positions.`,
      ],
    },
    {
      heading: '4 Experimental Setup',
      paragraphs: [
        `We train and evaluate ${topicPrefix}Net on the WMT benchmark dataset containing 4.5 million sentence pairs tokenized with shared byte-pair encoding vocabularies. Models are optimized using the Adam algorithm with warmup learning-rate scheduling and residual dropout of 0.1 across eight GPUs. Sentence pairs of comparable token length are batched together so each training step processes roughly twenty-five thousand target tokens.`,
      ],
    },
    {
      heading: '4.1 Training Protocol',
      paragraphs: [
        `During training we apply label smoothing of 0.1 to regularize output token distributions and prevent overconfident token predictions across rare vocabulary items. Checkpoints written at regular intervals are averaged prior to beam-search decoding on the validation and test benchmark splits. Although label smoothing slightly increases token perplexity, it consistently improves accuracy and BLEU scores.`,
      ],
    },
    {
      heading: '5 Results',
      paragraphs: [
        `On the held-out WMT test benchmark, ${topicPrefix}Net achieves a BLEU score of 28.4 and 92.4% task accuracy, outperforming recurrent ensemble baselines by more than 2.0 BLEU points. Base configurations match prior state-of-the-art accuracy at a fraction of the floating-point training budget. Training converges within twelve hours on a single eight-GPU node while maintaining high throughput.`,
      ],
    },
    {
      heading: '5.1 Ablation Studies',
      paragraphs: [
        `Ablation experiments varying attention head count confirm that single-head attention degrades quality by 0.9 BLEU relative to eight heads on development sets. Conversely, excessive head fragmentation reduces per-head key dimensionality and slightly lowers sequence transduction fidelity. Replacing sinusoidal positional signals with learned positional embeddings produces nearly identical validation performance.`,
      ],
    },
    {
      heading: '6 Discussion',
      paragraphs: [
        `Qualitative analysis of learned attention weights reveals that individual attention heads specialize in distinct syntactic dependencies, including long-distance coreference resolution and predicate-argument structure. Constant path length between distant tokens directly mitigates gradient vanishing on long scientific documents. Furthermore, visualizing head activations provides interpretable evidence for model predictions across complex clauses.`,
      ],
    },
    {
      heading: '7 Conclusion',
      paragraphs: [
        `We presented ${topicPrefix}Net, demonstrating that purely attention-based architectures outperform recurrent and convolutional models in both empirical accuracy and training efficiency. Future work will extend sparse local-global attention mechanisms to multimodal document understanding tasks. We plan to evaluate block-sparse attention variants on long-form scientific literature benchmarks and structured knowledge extraction.`,
      ],
    },
  ];

  // Partition sections evenly across 4 PDF pages
  const pagesContent = [[], [], [], []];
  sections.forEach((sec, idx) => {
    const pIdx = Math.min(3, Math.floor((idx * 4) / sections.length));
    if (idx === 0) pagesContent[0].push({ text: title, size: 14, bold: true });
    pagesContent[pIdx].push({ text: sec.heading, size: 12, bold: true });
    for (const para of sec.paragraphs) {
      pagesContent[pIdx].push({ text: para.trim(), size: 10, bold: false });
    }
  });

  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';

  const pageIds = [];
  let nextId = 5;

  for (const items of pagesContent) {
    const ops = ['BT', '50 790 Td', '13 TL'];
    for (const item of items) {
      const words = item.text.split(/\s+/);
      let line = '';
      const lines = [];
      for (const w of words) {
        if ((line + ' ' + w).trim().length > 84) {
          lines.push(line.trim());
          line = w;
        } else {
          line = `${line} ${w}`.trim();
        }
      }
      if (line) lines.push(line);

      ops.push(`/${item.bold ? 'F2' : 'F1'} ${item.size} Tf`);
      lines.forEach((ln, idx) => {
        const esc = ln.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
        const suffix = idx < lines.length - 1 ? ' ' : '';
        ops.push(`(${esc}${suffix}) Tj T*`);
      });
      ops.push('() Tj T*');
    }
    ops.push('ET');

    const stream = ops.join('\n');
    const contentId = nextId++;
    const pageId = nextId++;
    pageIds.push(pageId);
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
  }

  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const chunks = ['%PDF-1.4\n'];
  const offsets = [0];
  let pos = Buffer.byteLength(chunks[0], 'latin1');
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = pos;
    const block = `${id} 0 obj\n${objects[id]}\nendobj\n`;
    chunks.push(block);
    pos += Buffer.byteLength(block, 'latin1');
  }
  const xrefStart = pos;
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(xref);
  return Buffer.from(chunks.join(''), 'latin1');
}

// 1. UI Hygiene, Security & Portability Check
{
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const combined = indexHtml + '\n' + appJs;

  assert.ok(!/AIza[0-9A-Za-z_-]{20,}/.test(combined), 'No API key may appear in frontend code');
  assert.ok(!/Gemini Ready|gemini-\d/i.test(combined), 'Header/dashboard must not display model badge or model version');
  assert.ok(!/localhost:\d+/i.test(combined), 'Frontend must use relative URLs without hardcoded localhost ports');

  const visibleHtml = indexHtml.replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/\bA13\b|"brand-tag"/i.test(visibleHtml), 'Visible A13 badge/labels must be removed from user-facing UI');
  assert.ok(indexHtml.includes('id="cy"'), 'Knowledge graph Cytoscape canvas must be present');
  assert.ok(indexHtml.includes('id="passages-grid"'), 'Side-by-side passage & summary grid must be present');
  assert.ok(indexHtml.includes('id="inspector-panel"'), 'Graph evidence inspector must be present');
  assert.ok(indexHtml.includes('id="section-history"'), 'Previous Analyses / Research History section must be present');
  assert.ok(indexHtml.includes('id="history-list"'), 'Research History list container must be present');
  console.log('1. Security, relative API URLs, neutral header & UI hygiene check OK');
}

// 2. Error Classification & Metric Grounding Check
{
  const rateLimit = classifyGeminiError({
    status: 429,
    message: 'Rate limit exceeded',
    headers: { 'retry-after': '4' },
  });
  assert.equal(rateLimit.permanent, false);
  assert.equal(rateLimit.retryAfterMs, 4000);

  const hardQuota = classifyGeminiError({
    status: 429,
    message: 'RESOURCE_EXHAUSTED: Quota exceeded for metric GenerateRequestsPerDay',
  });
  assert.equal(hardQuota.permanent, true);

  assert.equal(hasUntracedMetrics('Achieves 28.4 BLEU.', 'The big model achieves 28.4 BLEU on En-De.'), false);
  assert.equal(hasUntracedMetrics('Improves by 2.0 BLEU.', 'Improves over baselines by 2 BLEU.'), false);
  assert.equal(hasUntracedMetrics('Dropout of 0.1 applied.', 'We apply dropout of .1 to each sub-layer.'), false);
  assert.equal(hasUntracedMetrics('Achieves 94.6% accuracy.', 'The big model achieves 28.4 BLEU on En-De.'), true);
  console.log('2. Error classification & numerical metric verification OK');
}

// 3. Portable Passage Extraction (>=10 passages across two distinct papers) + Graph Simplification & Arrow Direction Check
const paper1Buf = buildSyntheticResearchPdf(
  'Attention Mechanisms for Parallel Sequence Transduction',
  'Transducer',
);
const paper2Buf = buildSyntheticResearchPdf(
  'Hierarchical Vision Encoders for Large Scale Recognition',
  'ViTScale',
);

{
  await assert.rejects(
    () => extractPdf(Buffer.from('%PDF-1.4\nbroken-xref-and-corrupted-stream'), 'bad', 'corrupted.pdf'),
    ExtractionError,
  );

  for (const [name, buf] of [
    ['paper1.pdf', paper1Buf],
    ['paper2.pdf', paper2Buf],
  ]) {
    const ext = await extractPdf(buf, sha256(buf), name);
    assert.equal(ext.pages, 4);
    const { selected } = selectPaperPassages({ ...ext, filename: name });
    assert.ok(selected.length >= 10, `Expected >=10 meaningful passages for ${name}, got ${selected.length}`);
    for (const p of selected) {
      assert.ok(Number.isInteger(p.page) && p.page >= 1 && p.page <= ext.pages, `Valid page required on ${p.id}`);
      assert.match(p.text, /[.!?]["'”)\]]*$/, `Passage ${p.id} must end on a complete sentence`);
    }
  }

  const mockPassages = [
    {
      id: 'P1',
      page: 1,
      section: 'Abstract',
      words: 60,
      text: 'Natural language processing includes question answering. We propose Bidirectional Encoder Representations from Transformers (BERT) and evaluate BERT on SQuAD v1.1 using F1 Score, achieving 93.2% F1.',
      ai: { summary: 'Introduces BERT for question answering on SQuAD v1.1, achieving 93.2% F1.', focusAspect: 'Overview' },
    },
    {
      id: 'P2',
      page: 4,
      section: 'Results',
      words: 55,
      text: 'On the SQuAD v1.1 benchmark, BERT improves F1 Score to 93.2% F1 compared with previous baselines.',
      ai: { summary: 'Reports 93.2% F1 on SQuAD v1.1 with BERT.', focusAspect: 'Results' },
    },
  ];

  const g = buildValidatedPaperGraph(mockPassages, {
    concepts: [
      { id: 'c1', name: 'Natural Language Processing', category: 'domain', explanation: 'Field of study.', passage_ids: ['P1'] },
      { id: 'c2', name: 'Question Answering', category: 'topic', explanation: 'Core NLP task.', passage_ids: ['P1'] },
      { id: 'c3', name: 'Bidirectional Encoder Representations from Transformers (BERT)', category: 'methodology', explanation: 'Proposed encoder.', passage_ids: ['P1'] },
      { id: 'c4', name: 'BERT', category: 'methodology', explanation: 'Duplicate acronym node that must merge.', passage_ids: ['P2'] },
      { id: 'c5', name: 'Model', category: 'methodology', explanation: 'Generic filler node that must be removed.', passage_ids: ['P1'] },
      { id: 'c6', name: 'SQuAD v1.1', category: 'dataset', explanation: 'QA dataset.', passage_ids: ['P1', 'P2'] },
      { id: 'c7', name: 'F1 Score', category: 'metrics', explanation: 'Evaluation metric.', passage_ids: ['P1', 'P2'] },
      { id: 'c8', name: '93.2% F1', category: 'finding', explanation: 'Top benchmark result.', passage_ids: ['P1', 'P2'] },
    ],
    relationships: [
      { source_id: 'c2', relation: 'encompasses', target_id: 'c1', explanation: 'Domain encompasses QA.', passage_ids: ['P1'] },
      { source_id: 'c3', relation: 'addressed_by', target_id: 'c2', explanation: 'QA addressed by BERT.', passage_ids: ['P1'] },
      { source_id: 'c6', relation: 'evaluated_on', target_id: 'c4', explanation: 'BERT evaluated on SQuAD v1.1.', passage_ids: ['P1', 'P2'] },
      { source_id: 'c7', relation: 'evaluated_using', target_id: 'c3', explanation: 'BERT evaluated using F1.', passage_ids: ['P1'] },
      { source_id: 'c8', relation: 'produces', target_id: 'c7', explanation: 'Produces 93.2% F1.', passage_ids: ['P1', 'P2'] },
    ],
  });

  assert.equal(runFinalValidation(mockPassages, g), true);
  assert.equal(g.nodes.length, 6, 'Duplicate BERT must merge and generic "Model" must be removed');
  assert.equal(g.stats.duplicatesMerged, 1);

  const byCat = Object.fromEntries(g.nodes.map((n) => [n.category, n.id]));
  assert.ok(g.edges.some((e) => e.source === byCat.domain && e.target === byCat.topic), 'Arrow must flow Domain -> Topic');
  assert.ok(g.edges.some((e) => e.source === byCat.topic && e.target === byCat.methodology), 'Arrow must flow Topic -> Methodology');
  assert.ok(g.edges.some((e) => e.source === byCat.methodology && e.target === byCat.dataset), 'Arrow must flow Methodology -> Dataset');
  assert.ok(g.edges.some((e) => e.source === byCat.methodology && e.target === byCat.metrics), 'Arrow must flow Methodology -> Metrics');
  assert.ok(g.edges.some((e) => e.source === byCat.metrics && e.target === byCat.finding), 'Arrow must flow Metrics -> Finding');

  console.log('3. Portable >=10 passage extraction, duplicate merging & top-down arrow normalization OK');
}

// 4. End-to-End Production Server Test: Health, HTTPS Proxy Cookie, Auth, Partial Retry, 6 Timings & PDF Report
let failSecondBatchOnce = true;
let summaryBatchCalls = 0;

const mockApi = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString('utf8');

  if (body.includes('non-repetitive summary for each passage')) {
    summaryBatchCalls++;
    if (failSecondBatchOnce && summaryBatchCalls === 2) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 503, message: 'UNAVAILABLE: Temporary high demand' } }));
      return;
    }

    const ids = [...body.matchAll(/\[(P\d+) \| Page (\d+)/g)].map((m) => m[1]);
    const items = ids.map((pid, idx) => ({
      passage_id: pid,
      focus_aspect: `Aspect ${pid}`,
      summary: `Distinct source-grounded summary #${summaryBatchCalls}-${idx + 1} for passage ${pid} preserving technical details.`,
    }));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({ items }) }] } }] }));
    return;
  }

  assert.ok(body.includes('Summary: Distinct source-grounded summary'), 'Graph prompt must use generated summaries');

  const graphPayload = {
    concepts: [
      { id: 'c1', name: 'Natural Language Processing', category: 'domain', explanation: 'Research domain.', passage_ids: ['P1'] },
      { id: 'c2', name: 'Sequence Transduction', category: 'topic', explanation: 'Core research problem.', passage_ids: ['P1', 'P2'] },
      { id: 'c3', name: 'TransducerNet', category: 'methodology', explanation: 'Proposed architecture.', passage_ids: ['P1', 'P6'] },
      { id: 'c4', name: 'WMT Benchmark', category: 'dataset', explanation: 'Evaluation benchmark.', passage_ids: ['P9', 'P11'] },
      { id: 'c5', name: 'BLEU Score', category: 'metrics', explanation: 'Task evaluation metric.', passage_ids: ['P11'] },
      { id: 'c6', name: '28.4 BLEU', category: 'finding', explanation: 'Key empirical gain.', passage_ids: ['P11'] },
    ],
    relationships: [
      { source_id: 'c1', relation: 'encompasses', target_id: 'c2', explanation: 'NLP encompasses sequence transduction.', passage_ids: ['P2'] },
      { source_id: 'c2', relation: 'addressed_by', target_id: 'c3', explanation: 'Addressed via TransducerNet.', passage_ids: ['P1'] },
      { source_id: 'c3', relation: 'evaluated_on', target_id: 'c4', explanation: 'Evaluated on WMT.', passage_ids: ['P9'] },
      { source_id: 'c3', relation: 'evaluated_using', target_id: 'c5', explanation: 'Measured using BLEU.', passage_ids: ['P11'] },
      { source_id: 'c5', relation: 'produces', target_id: 'c6', explanation: 'Achieves 28.4 BLEU.', passage_ids: ['P11'] },
    ],
  };

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(graphPayload) }] } }] }));
});

await new Promise((resolve) => mockApi.listen(0, '127.0.0.1', resolve));
const mockPort = mockApi.address().port;

const APP_PORT = 3139;
const BASE = `http://127.0.0.1:${APP_PORT}`;
const tmpPgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-pg-test-'));

async function startTestServer(extraEnv = {}) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(APP_PORT),
      NODE_ENV: 'production',
      DATABASE_URL: `pglite://${tmpPgDir}`,
      ALLOW_PGLITE_TEST: 'true',
      SHUTDOWN_ON_STDIN_EOF: 'true',
      GEMINI_API_KEY: 'test-mock-key',
      GEMINI_API_BASE_URL: `http://127.0.0.1:${mockPort}`,
      BATCH_CONCURRENCY: '1',
      USE_AI_CACHE: 'false',
      ...extraEnv,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let logs = '';
  child.stdout.on('data', (d) => {
    logs += d.toString('utf8');
  });
  child.stderr.on('data', (d) => {
    logs += d.toString('utf8');
  });

  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) {
      throw new Error(`Test server exited prematurely (code ${child.exitCode}):\n${logs}`);
    }
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return child;
    } catch {
      /* wait for server & DB schema init */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Test server failed to become healthy in time:\n${logs}`);
}

async function stopTestServer(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.stdin.end();
    await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 4000))]);
  } catch {
    /* fallback kill */
  }
  if (child.exitCode === null) child.kill();
}

// 4a. Verify production mode fails fast when DATABASE_URL is missing
{
  const badSrv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(APP_PORT + 1),
      NODE_ENV: 'production',
      DATABASE_URL: '',
      ALLOW_PGLITE_TEST: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  badSrv.stderr.on('data', (d) => {
    stderr += d.toString('utf8');
  });
  const [code] = await once(badSrv, 'exit');
  assert.notEqual(code, 0, 'Production startup without DATABASE_URL must fail fast');
  assert.match(stderr, /DATABASE_URL/i);
}

let srv = null;

try {
  srv = await startTestServer();

  // Health endpoint check (verifies PostgreSQL connectivity)
  const health = await (await fetch(`${BASE}/api/health`)).json();
  assert.equal(health.status, 'ok');
  assert.equal(health.aiConfigured, true);
  assert.equal(health.database, 'connected');

  // Ensure no public password-reset endpoints exist
  for (const resetPath of ['/api/auth/reset', '/api/auth/reset-password', '/api/auth/forgot-password']) {
    const r = await fetch(`${BASE}${resetPath}`, { method: 'POST' });
    assert.equal(r.status, 404, `Public reset endpoint ${resetPath} must not exist`);
  }

  // Auth protection checks
  const unauthAnalyzer = await fetch(`${BASE}/analyzer`, { redirect: 'manual' });
  assert.equal(unauthAnalyzer.status, 302);
  const unauthJobs = await fetch(`${BASE}/api/jobs`, { method: 'POST' });
  assert.equal(unauthJobs.status, 401);

  // Verify reverse-proxy HTTPS sets Secure flag on session cookie
  const httpsRegRes = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
    body: JSON.stringify({ email: `https_${Date.now()}@research.edu`, password: 'SecurePassword123!', name: 'HTTPS User' }),
  });
  assert.equal(httpsRegRes.status, 201);
  assert.match(httpsRegRes.headers.get('set-cookie') || '', /;\s*Secure/i, 'HTTPS proxy requests must set Secure cookie');

  // 1) Registration test
  const testEmail = `ada_${Date.now()}@research.edu`;
  const testPassword = 'CorrectHorseBattery9!';
  const regRes = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testEmail, password: testPassword, name: 'Dr. Ada Lovelace' }),
  });
  assert.equal(regRes.status, 201, 'New user registration must return 201');
  const regBody = await regRes.json();
  assert.equal(regBody.user.email, testEmail);
  assert.equal(regBody.user.name, 'Dr. Ada Lovelace');
  const regCookie = (regRes.headers.get('set-cookie') || '').split(';')[0];
  assert.match(regCookie, /^rl_session=/);

  const meAfterReg = await (await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: regCookie } })).json();
  assert.equal(meAfterReg.user?.email, testEmail);

  // 2) Duplicate email registration test (including uppercase normalization)
  const dupRes = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testEmail.toUpperCase(), password: 'AnotherPassword123!', name: 'Duplicate' }),
  });
  assert.equal(dupRes.status, 409, 'Duplicate email registration must return 409');

  // 3) Incorrect password & unknown email login tests
  const wrongPwRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testEmail, password: 'WrongPassword999!' }),
  });
  assert.equal(wrongPwRes.status, 401, 'Incorrect password must return 401');

  const unknownUserRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'nonexistent_user@research.edu', password: testPassword }),
  });
  assert.equal(unknownUserRes.status, 401, 'Unknown email must return 401');

  // 4) Logout test — invalidates persistent session row in PostgreSQL
  const logoutRes = await fetch(`${BASE}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: regCookie },
  });
  assert.equal(logoutRes.status, 200);

  const meAfterLogout = await (await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: regCookie } })).json();
  assert.equal(meAfterLogout.user, null, 'Logged-out session token must no longer authenticate');
  const jobsAfterLogout = await fetch(`${BASE}/api/jobs`, { method: 'POST', headers: { Cookie: regCookie } });
  assert.equal(jobsAfterLogout.status, 401, 'Protected API must reject logged-out session cookie');

  // 5) Correct login test
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `  ${testEmail.toUpperCase()}  `, password: testPassword }),
  });
  assert.equal(loginRes.status, 200, 'Correct credentials must sign in with 200');
  const loginBody = await loginRes.json();
  assert.equal(loginBody.user.email, testEmail);
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  assert.notEqual(cookie, regCookie, 'Login must issue a fresh session token');

  // Invalid upload rejected with 400
  const badFd = new FormData();
  badFd.append('paper', new Blob([Buffer.from('invalid-header')], { type: 'application/pdf' }), 'invalid.pdf');
  const badRes = await fetch(`${BASE}/api/jobs`, { method: 'POST', headers: { Cookie: cookie }, body: badFd });
  assert.equal(badRes.status, 400);

  // Run full pipeline with partial failure & retry recovery
  const fd = new FormData();
  fd.append('paper', new Blob([paper1Buf], { type: 'application/pdf' }), 'paper1.pdf');
  const startRes = await fetch(`${BASE}/api/jobs`, { method: 'POST', headers: { Cookie: cookie }, body: fd });
  assert.equal(startRes.status, 202);
  let job = await startRes.json();

  for (let i = 0; i < 80 && job.state === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 120));
    job = await (await fetch(`${BASE}/api/jobs/${job.id}`, { headers: { Cookie: cookie } })).json();
  }

  if (job.state === 'ai_incomplete') {
    assert.equal(job.metrics.generatedSummaries, 6, 'First batch of 6 summaries must be preserved');
    const midHist = await (await fetch(`${BASE}/api/history`, { headers: { Cookie: cookie } })).json();
    assert.equal(midHist.items.length, 1, 'Interrupted analysis must be saved in user history');
    assert.equal(midHist.items[0].state, 'ai_incomplete');
    assert.equal(midHist.items[0].generatedSummaries, 6);

    failSecondBatchOnce = false;
    const retryRes = await fetch(`${BASE}/api/jobs/${job.id}/retry`, { method: 'POST', headers: { Cookie: cookie } });
    assert.equal(retryRes.status, 202);
    job = await retryRes.json();
    for (let i = 0; i < 50 && job.state === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      job = await (await fetch(`${BASE}/api/jobs/${job.id}`, { headers: { Cookie: cookie } })).json();
    }
  }

  assert.equal(job.state, 'complete');
  assert.ok(job.metrics.extractedPassages >= 10);
  assert.equal(job.metrics.generatedSummaries, job.metrics.extractedPassages);
  assert.ok(job.graph.nodes.length >= 5);
  assert.ok(job.graph.edges.length >= 4);

  for (const key of [
    'pdfExtractionMs',
    'passageSelectionMs',
    'summarizationMs',
    'conceptExtractionMs',
    'knowledgeGraphMs',
    'reportGenerationMs',
    'graphGenerationMs',
    'totalMs',
  ]) {
    assert.ok(Number.isFinite(job.timings[key]) && job.timings[key] > 0, `Timing ${key} must be > 0`);
  }

  const pdfRes = await fetch(`${BASE}/api/jobs/${job.id}/report.pdf`, { headers: { Cookie: cookie } });
  assert.equal(pdfRes.status, 200);
  const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
  const parsedPdf = await getDocumentProxy(pdfBytes);
  const { totalPages, text: reportText } = await extractText(parsedPdf, { mergePages: true });
  await parsedPdf.destroy?.();

  assert.ok(totalPages >= 4, `Expected >=4 report pages, got ${totalPages}`);
  assert.ok(!/\(A13\)/.test(reportText), 'PDF report must not display internal A13 code label');
  assert.match(reportText, /Research Paper Passage Summarization and Knowledge Graph/);
  assert.match(reportText, /Report Contents/);
  assert.match(reportText, /1\. Research Paper Overview/);
  assert.match(reportText, /2\. Extracted Passages and Individual Summaries/);
  assert.match(reportText, /3\. Research Knowledge Graph/);
  assert.match(reportText, /4\. Key Research Concepts/);
  assert.match(reportText, /5\. Relationship Analysis/);
  assert.match(reportText, /6\. Evidence and References/);

  console.log(`4. Auth lifecycle, retry & ${totalPages}-page PDF report OK`);

  // 5b) Log out, log back in, verify Research History, reopen without duplicates, and test multi-user isolation
  await fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: { Cookie: cookie } });
  const reloginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testEmail, password: testPassword }),
  });
  assert.equal(reloginRes.status, 200, 'Re-login after analysis must succeed');
  const reloginCookie = (reloginRes.headers.get('set-cookie') || '').split(';')[0];

  const histAfterRelogin = await (await fetch(`${BASE}/api/history`, { headers: { Cookie: reloginCookie } })).json();
  assert.equal(histAfterRelogin.items.length, 1, 'Completed analysis must appear once in history without duplicates');
  assert.equal(histAfterRelogin.items[0].id, job.id);
  assert.equal(histAfterRelogin.items[0].filename, 'paper1.pdf');
  assert.equal(histAfterRelogin.items[0].state, 'complete');
  assert.equal(histAfterRelogin.items[0].extractedPassages, job.metrics.extractedPassages);
  assert.equal(histAfterRelogin.items[0].generatedSummaries, job.metrics.generatedSummaries);
  assert.equal(histAfterRelogin.items[0].uniqueConcepts, job.graph.nodes.length);
  assert.equal(histAfterRelogin.items[0].meaningfulRelationships, job.graph.edges.length);

  // Reopen twice (simulating refresh & reopen) and confirm zero duplicate records
  const reopened1 = await (await fetch(`${BASE}/api/history/${job.id}`, { headers: { Cookie: reloginCookie } })).json();
  const reopened2 = await (await fetch(`${BASE}/api/history/${job.id}`, { headers: { Cookie: reloginCookie } })).json();
  assert.equal(reopened1.id, job.id);
  assert.equal(reopened2.passages.length, job.passages.length);
  const histAfterReopen = await (await fetch(`${BASE}/api/history`, { headers: { Cookie: reloginCookie } })).json();
  assert.equal(histAfterReopen.items.length, 1, 'Reopening/refreshing must never create duplicate history entries');

  // Verify original uploaded PDF bytes are durably stored and downloadable
  const origPaperRes = await fetch(`${BASE}/api/history/${job.id}/paper.pdf`, { headers: { Cookie: reloginCookie } });
  assert.equal(origPaperRes.status, 200);
  const downloadedPaperBuf = Buffer.from(await origPaperRes.arrayBuffer());
  assert.equal(Buffer.compare(downloadedPaperBuf, paper1Buf), 0, 'Stored uploaded PDF must match original bytes exactly');

  // Multi-user isolation check: User B must NEVER see or access User A's papers, analyses, or reports
  const userBEmail = `grace_${Date.now()}@research.edu`;
  const userBReg = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: userBEmail, password: 'GraceSecurePassword9!', name: 'Dr. Grace Hopper' }),
  });
  assert.equal(userBReg.status, 201);
  const userBCookie = (userBReg.headers.get('set-cookie') || '').split(';')[0];

  const userBHistory = await (await fetch(`${BASE}/api/history`, { headers: { Cookie: userBCookie } })).json();
  assert.equal(userBHistory.items.length, 0, 'Second user must start with empty research history');

  for (const [method, forbiddenUrl] of [
    ['GET', `/api/history/${job.id}`],
    ['GET', `/api/jobs/${job.id}`],
    ['GET', `/api/jobs/${job.id}/report.pdf`],
    ['GET', `/api/history/${job.id}/report.pdf`],
    ['GET', `/api/history/${job.id}/paper.pdf`],
    ['POST', `/api/jobs/${job.id}/retry`],
    ['DELETE', `/api/history/${job.id}`],
  ]) {
    const crossRes = await fetch(`${BASE}${forbiddenUrl}`, { method, headers: { Cookie: userBCookie } });
    assert.equal(crossRes.status, 404, `Cross-user ${method} ${forbiddenUrl} must be blocked with 404`);
  }

  // User B uploads a >64-byte corrupted PDF (safe failed-state handling) + their own valid paper
  const corruptFd = new FormData();
  corruptFd.append(
    'paper',
    new Blob([Buffer.from('%PDF-1.4\nbroken-xref-and-corrupted-pdf-stream-padding-over-sixty-four-bytes-long\n%%EOF')], {
      type: 'application/pdf',
    }),
    'broken.pdf',
  );
  const corruptStart = await fetch(`${BASE}/api/jobs`, { method: 'POST', headers: { Cookie: userBCookie }, body: corruptFd });
  assert.equal(corruptStart.status, 202);
  let corruptJob = await corruptStart.json();
  for (let i = 0; i < 20 && corruptJob.state === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 80));
    corruptJob = await (await fetch(`${BASE}/api/jobs/${corruptJob.id}`, { headers: { Cookie: userBCookie } })).json();
  }
  assert.equal(corruptJob.state, 'failed', 'Corrupted PDF extraction failure must be recorded safely');

  const userBPaperBuf = buildSyntheticResearchPdf('Parallel Sequence Encoders for Scientific Text', 'Transducer');
  const userBFd = new FormData();
  userBFd.append('paper', new Blob([userBPaperBuf], { type: 'application/pdf' }), 'userB_paper.pdf');
  const userBStart = await fetch(`${BASE}/api/jobs`, { method: 'POST', headers: { Cookie: userBCookie }, body: userBFd });
  assert.equal(userBStart.status, 202);
  let userBJob = await userBStart.json();
  for (let i = 0; i < 60 && userBJob.state === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 100));
    userBJob = await (await fetch(`${BASE}/api/jobs/${userBJob.id}`, { headers: { Cookie: userBCookie } })).json();
  }
  assert.equal(userBJob.state, 'complete');

  const userBHist2 = await (await fetch(`${BASE}/api/history`, { headers: { Cookie: userBCookie } })).json();
  assert.equal(userBHist2.items.length, 2, 'User B must see their completed and failed analyses');
  const delCorrupt = await fetch(`${BASE}/api/history/${corruptJob.id}`, { method: 'DELETE', headers: { Cookie: userBCookie } });
  assert.equal(delCorrupt.status, 200, 'User B can remove their own failed history item');

  const userBHistAfterDel = await (await fetch(`${BASE}/api/history`, { headers: { Cookie: userBCookie } })).json();
  assert.equal(userBHistAfterDel.items.length, 1);
  assert.equal(userBHistAfterDel.items[0].filename, 'userB_paper.pdf');

  // User A still sees ONLY their own paper1.pdf
  const userAHistStillIsolated = await (await fetch(`${BASE}/api/history`, { headers: { Cookie: reloginCookie } })).json();
  assert.equal(userAHistStillIsolated.items.length, 1);
  assert.equal(userAHistStillIsolated.items[0].filename, 'paper1.pdf');
  const userACrossToB = await fetch(`${BASE}/api/history/${userBJob.id}`, { headers: { Cookie: reloginCookie } });
  assert.equal(userACrossToB.status, 404, 'User A must never access User B paper');

  console.log('5. Logout/re-login research history, PDF durability & strict two-user isolation OK');

  // 6) True Persistence Across Server Restarts (Empty In-Memory Jobs Map!) + Sliding Renewal + Session Expiration
  await stopTestServer(srv);
  srv = await startTestServer({ SESSION_TTL_MS: '420' });

  // Existing session cookie from before server restart must still be valid!
  const persistedSessionMe = await (await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: reloginCookie } })).json();
  assert.equal(persistedSessionMe.user?.email, testEmail, 'Session must persist in PostgreSQL across server restarts');

  const persistedAnalyzer = await fetch(`${BASE}/analyzer`, { headers: { Cookie: reloginCookie }, redirect: 'manual' });
  assert.equal(persistedAnalyzer.status, 200, 'Authenticated /analyzer route must remain accessible after server restart');

  // Reopen saved analysis AFTER server restart (proves zero reliance on in-memory jobs Map!)
  const histAfterRestart = await (await fetch(`${BASE}/api/history`, { headers: { Cookie: reloginCookie } })).json();
  assert.equal(histAfterRestart.items.length, 1, 'Research history must survive server restart');

  const reopenedAfterRestart = await (
    await fetch(`${BASE}/api/history/${job.id}`, { headers: { Cookie: reloginCookie } })
  ).json();
  assert.equal(reopenedAfterRestart.state, 'complete');
  assert.equal(reopenedAfterRestart.paper.filename, 'paper1.pdf');
  assert.equal(reopenedAfterRestart.passages.length, job.passages.length);
  for (const p of reopenedAfterRestart.passages) {
    assert.ok(p.page >= 1, 'Reopened passage must preserve exact PDF page number');
    assert.ok(p.summary && p.summary.length >= 15, 'Reopened passage must preserve individual summary');
  }
  assert.equal(reopenedAfterRestart.graph.nodes.length, job.graph.nodes.length);
  assert.equal(reopenedAfterRestart.graph.edges.length, job.graph.edges.length);
  for (const edge of reopenedAfterRestart.graph.edges) {
    assert.ok(Array.isArray(edge.sources) && edge.sources.length > 0, 'Reopened edge must preserve supporting evidence');
  }

  // Verify `/api/jobs/:id` and `/api/jobs/:id/report.pdf` and `/api/history/:id/paper.pdf` all work after restart!
  const jobEndpointAfterRestart = await fetch(`${BASE}/api/jobs/${job.id}`, { headers: { Cookie: reloginCookie } });
  assert.equal(jobEndpointAfterRestart.status, 200);

  const reportAfterRestart = await fetch(`${BASE}/api/jobs/${job.id}/report.pdf`, { headers: { Cookie: reloginCookie } });
  assert.equal(reportAfterRestart.status, 200);
  const reportBytesAfterRestart = new Uint8Array(await reportAfterRestart.arrayBuffer());
  assert.ok(reportBytesAfterRestart.length > 1500, 'Saved PDF report must be downloadable after server restart');

  const paperAfterRestart = await fetch(`${BASE}/api/history/${job.id}/paper.pdf`, { headers: { Cookie: reloginCookie } });
  assert.equal(paperAfterRestart.status, 200);
  assert.equal(Buffer.compare(Buffer.from(await paperAfterRestart.arrayBuffer()), paper1Buf), 0);

  // Cross-user isolation still enforced after restart
  const userBCrossAfterRestart = await fetch(`${BASE}/api/history/${job.id}`, { headers: { Cookie: userBCookie } });
  assert.equal(userBCrossAfterRestart.status, 404);

  // Duplicate email check still enforced after restart
  const dupAfterRestart = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testEmail, password: 'NewPassword123!' }),
  });
  assert.equal(dupAfterRestart.status, 409, 'User record must persist in PostgreSQL across server restarts');

  // Login after restart issues 420ms TTL session -> test sliding renewal AND expiration
  const shortLoginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testEmail, password: testPassword }),
  });
  assert.equal(shortLoginRes.status, 200, 'Login with persisted scrypt credentials must succeed after server restart');
  const shortCookie = (shortLoginRes.headers.get('set-cookie') || '').split(';')[0];

  // Wait 260ms (<50% of 420ms remaining) -> active request triggers sliding renewal
  await new Promise((r) => setTimeout(r, 260));
  const renewedRes = await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: shortCookie } });
  const renewedMe = await renewedRes.json();
  assert.equal(renewedMe.user?.email, testEmail);
  assert.match(renewedRes.headers.get('set-cookie') || '', /^rl_session=/, 'Sliding session renewal must refresh cookie');

  // Wait another 240ms (500ms total > original 420ms TTL) -> session still valid thanks to renewal!
  await new Promise((r) => setTimeout(r, 240));
  const stillAliveMe = await (await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: shortCookie } })).json();
  assert.equal(stillAliveMe.user?.email, testEmail, 'Renewed session must remain active past initial TTL');

  // Wait 500ms with zero activity -> session expires cleanly
  await new Promise((r) => setTimeout(r, 500));
  const expiredMe = await (await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: shortCookie } })).json();
  assert.equal(expiredMe.user, null, 'Expired PostgreSQL session must be rejected automatically');

  console.log('6. Server-restart history recovery, sliding session renewal & session expiration OK');
} finally {
  await stopTestServer(srv);
  mockApi.close();
  try {
    fs.rmSync(tmpPgDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  } catch {
    /* ignore transient Windows temp cleanup lock */
  }
}

console.log('\nALL RESEARCHLENS AUTOMATED TESTS PASSED');
