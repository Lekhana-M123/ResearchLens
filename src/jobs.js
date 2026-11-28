// Single-Paper A13 Pipeline with Accurate 6-Part Timing & Partial Failure Recovery:
// 1. PDF Extraction -> 2. Passage Selection -> 3. Passage Summarization
// -> 4. Concept & Relationship Extraction (grounded in passages + summaries)
// -> 5. Knowledge Graph Validation & PDF Report Generation.
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { config } from './config.js';
import { extractPdf, looksLikePdf, sha256, ExtractionError } from './extract.js';
import { selectPaperPassages } from './passages.js';
import { summarizePassageBatch, extractPaperGraphWithGemini } from './gemini.js';
import { buildValidatedPaperGraph, runFinalValidation } from './graph.js';
import { buildA13ReportPdfBuffer } from './pdf-report.js';

const JOB_TTL_MS = 3 * 60 * 60 * 1000;
const jobs = new Map();

function makeStages() {
  return {
    extraction: { status: 'pending', detail: 'Pending PDF upload' },
    passages: { status: 'pending', detail: 'Pending text extraction' },
    summarization: { status: 'pending', detail: '0/0 summaries' },
    concepts: { status: 'pending', detail: 'Pending passage summaries' },
    graph: { status: 'pending', detail: 'Pending validation & report' },
  };
}

export function createJob(file, ownerEmail = '') {
  const paper = {
    filename: file.originalname,
    size: file.size,
    status: 'queued',
    error: '',
    title: '',
    pages: 0,
    readablePages: 0,
    unreadablePages: [],
    words: 0,
  };

  if (!/\.pdf$/i.test(file.originalname) && file.mimetype !== 'application/pdf') {
    Object.assign(paper, { status: 'invalid', error: 'Not a PDF file (.pdf required).' });
  } else if (!looksLikePdf(file.buffer)) {
    Object.assign(paper, { status: 'invalid', error: 'Invalid or corrupted PDF file header.' });
  } else {
    paper.hash = sha256(file.buffer);
    paper.buffer = file.buffer;
  }

  const job = {
    id: crypto.randomUUID(),
    ownerEmail,
    createdAt: Date.now(),
    state: 'running', // running | ai_incomplete | complete | failed
    permanentError: false,
    error: '',
    stages: makeStages(),
    timings: {
      pdfExtractionMs: 0,
      passageSelectionMs: 0,
      summarizationMs: 0,
      conceptExtractionMs: 0,
      graphGenerationMs: 0,
      totalMs: 0,
    },
    paper,
    passages: [],
    totalCandidatePassages: 0,
    fewerThanTenNote: '',
    rawGraph: null,
    graph: null,
    reportPdfBuffer: null,
  };

  jobs.set(job.id, job);
  return job;
}

export const getJob = (id) => jobs.get(id);
export const dropJob = (id) => jobs.delete(id);

export function startJob(job) {
  job.state = 'running';
  job.permanentError = false;
  job.error = '';
  runPipeline(job, { resumeFromAi: false }).catch((err) => {
    console.error('[job] unexpected failure:', err);
    job.state = 'failed';
    job.error = `Unexpected processing error: ${err.message}`;
  });
}

/**
 * Retries ONLY failed or incomplete AI operations (remaining unsummarized passages and/or
 * concept/graph construction) without re-extracting PDF text or repeating completed summaries.
 */
export function retryFailedStep(job) {
  if (job.state === 'running' || !job.passages.length) return false;
  job.state = 'running';
  job.permanentError = false;
  job.error = '';
  runPipeline(job, { resumeFromAi: true }).catch((err) => {
    console.error('[job] retry failure:', err);
    job.state = 'failed';
    job.error = `Unexpected error during retry: ${err.message}`;
  });
  return true;
}

const tick = () => new Promise((r) => setImmediate(r));

async function runPipeline(job, { resumeFromAi = false } = {}) {
  const p = job.paper;
  const runStart = performance.now();
  const allowCache = Boolean(config.useAiCache);

  // ---- STAGE 1: PDF EXTRACTION (measured accurately) ----------------------------------------
  if (!resumeFromAi) {
    const tExtStart = performance.now();
    job.stages.extraction = { status: 'active', detail: `Extracting "${p.filename}"…` };
    p.status = 'extracting';
    await tick();

    try {
      const res = await extractPdf(p.buffer, p.hash, p.filename);
      Object.assign(p, {
        status: 'extracted',
        pages: res.pages,
        readablePages: res.readablePages,
        unreadablePages: res.unreadablePages,
        words: res.words,
        title: res.title,
        pageTexts: res.pageTexts,
      });
    } catch (err) {
      const msg = err instanceof ExtractionError ? err.message : `Extraction failed: ${err.message}`;
      Object.assign(p, { status: 'extract_failed', error: msg });
      job.timings.pdfExtractionMs += Math.round(performance.now() - tExtStart);
      job.timings.totalMs += Math.round(performance.now() - runStart);
      job.stages.extraction = { status: 'failed', detail: msg };
      job.state = 'failed';
      job.permanentError = true;
      job.error = msg;
      return;
    } finally {
      delete p.buffer;
    }

    job.timings.pdfExtractionMs += Math.max(1, Math.round(performance.now() - tExtStart));
    job.stages.extraction = {
      status: 'completed',
      detail: `${p.pages}/${p.pages} pages (${p.words.toLocaleString()} words)`,
    };

    // ---- STAGE 2: PASSAGE SELECTION (measured accurately) -----------------------------------
    const tSelStart = performance.now();
    job.stages.passages = { status: 'active', detail: 'Selecting meaningful research passages…' };
    await tick();

    const { selected, totalAvailable } = selectPaperPassages(p, {
      minPassages: config.minPassages,
      maxPassages: config.maxPassages,
    });
    delete p.pageTexts;

    job.totalCandidatePassages = totalAvailable;
    job.passages = selected.map((item) => ({ ...item, ai: null }));
    job.timings.passageSelectionMs += Math.max(1, Math.round(performance.now() - tSelStart));

    if (!job.passages.length) {
      const msg = 'No multi-sentence research passages could be reliably extracted from this PDF.';
      job.timings.totalMs += Math.round(performance.now() - runStart);
      job.stages.passages = { status: 'failed', detail: msg };
      job.state = 'failed';
      job.permanentError = true;
      job.error = msg;
      return;
    }

    if (job.passages.length < config.minPassages) {
      job.fewerThanTenNote =
        `Extracted ${job.passages.length} genuine meaningful passage${job.passages.length === 1 ? '' : 's'} ` +
        `(source PDF contained fewer than 10 research paragraphs; no passages were fabricated).`;
      job.stages.passages = {
        status: 'warning',
        detail: `${job.passages.length} passages identified (fewer than 10 in PDF)`,
      };
    } else {
      job.fewerThanTenNote = '';
      job.stages.passages = {
        status: 'completed',
        detail: `${job.passages.length} passages selected from ${totalAvailable} paragraphs`,
      };
    }
  }

  // ---- STAGE 3: INDIVIDUAL PASSAGE SUMMARIZATION --------------------------------------------
  const totalPassages = job.passages.length;
  const unsummarized = job.passages.filter((item) => !item.ai?.summary);
  const batchSize = Math.max(1, config.passageBatchSize);
  const concurrency = Math.max(1, config.batchConcurrency);

  const refreshSummaryCounts = (status = 'active') => {
    const completed = job.passages.filter((item) => Boolean(item.ai?.summary)).length;
    const pending = totalPassages - completed;
    job.stages.summarization = {
      status,
      completed,
      total: totalPassages,
      pending,
      detail: `${completed}/${totalPassages} summaries${pending ? ` · ${pending} pending` : ''}`,
    };
  };

  if (unsummarized.length > 0) {
    const tSumStart = performance.now();
    refreshSummaryCounts('active');
    await tick();

    const batches = [];
    for (let i = 0; i < unsummarized.length; i += batchSize) {
      batches.push(unsummarized.slice(i, i + batchSize));
    }

    const byId = new Map(job.passages.map((item) => [item.id, item]));
    let nextIdx = 0;
    let summaryError = null;

    const worker = async () => {
      while (nextIdx < batches.length && !summaryError) {
        const batch = batches[nextIdx++];
        try {
          await summarizePassageBatch(
            batch,
            (pid, res) => {
              const target = byId.get(pid);
              if (target) {
                target.ai = res;
                refreshSummaryCounts('active');
              }
            },
            { allowCache },
          );
        } catch (err) {
          if (!summaryError) summaryError = err;
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
    job.timings.summarizationMs += Math.max(1, Math.round(performance.now() - tSumStart));

    const completedAfter = job.passages.filter((item) => Boolean(item.ai?.summary)).length;
    if (summaryError || completedAfter < totalPassages) {
      const pending = totalPassages - completedAfter;
      job.stages.summarization = {
        status: 'failed',
        completed: completedAfter,
        total: totalPassages,
        pending,
        detail: `${completedAfter}/${totalPassages} summaries · ${pending} pending`,
      };
      job.stages.concepts = { status: 'pending', detail: 'Waiting for all passage summaries' };
      job.stages.graph = { status: 'pending', detail: 'Waiting for concepts & relationships' };
      job.timings.totalMs += Math.round(performance.now() - runStart);
      job.state = 'ai_incomplete';
      job.permanentError = Boolean(summaryError?.permanent);
      job.error = summaryError?.message || 'Some passage summaries did not complete.';
      return;
    }
  }
  refreshSummaryCounts('completed');

  // ---- STAGE 4: CONCEPT & RELATIONSHIP EXTRACTION (uses completed summaries + evidence) -----
  if (!job.rawGraph) {
    const tConStart = performance.now();
    job.stages.concepts = {
      status: 'active',
      detail: 'Extracting concepts & relationships from summaries…',
    };
    await tick();

    try {
      job.rawGraph = await extractPaperGraphWithGemini(job.passages, p.title || p.filename, { allowCache });
      job.timings.conceptExtractionMs += Math.max(1, Math.round(performance.now() - tConStart));
      job.stages.concepts = {
        status: 'completed',
        detail: `${job.rawGraph.concepts.length} candidate concepts & ${job.rawGraph.relationships.length} links`,
      };
    } catch (err) {
      job.timings.conceptExtractionMs += Math.round(performance.now() - tConStart);
      job.timings.totalMs += Math.round(performance.now() - runStart);
      job.stages.concepts = { status: 'failed', detail: 'Concept extraction incomplete' };
      job.stages.graph = { status: 'pending', detail: 'Waiting for concept extraction' };
      job.state = 'ai_incomplete';
      job.permanentError = Boolean(err.permanent);
      job.error = err.message;
      return;
    }
  } else {
    job.stages.concepts = {
      status: 'completed',
      detail: `${job.rawGraph.concepts.length} candidate concepts & ${job.rawGraph.relationships.length} links`,
    };
  }

  // ---- STAGE 5: KNOWLEDGE GRAPH GENERATION, VALIDATION & PDF REPORT -------------------------
  const tGraphStart = performance.now();
  job.stages.graph = { status: 'active', detail: 'Simplifying graph, verifying evidence & building PDF…' };
  await tick();

  try {
    const validatedGraph = buildValidatedPaperGraph(job.passages, job.rawGraph);
    runFinalValidation(job.passages, validatedGraph);
    job.graph = validatedGraph;

    const prelimGraphMs = Math.max(1, Math.round(performance.now() - tGraphStart));
    const reportTimings = {
      pdfExtractionMs: job.timings.pdfExtractionMs,
      passageSelectionMs: job.timings.passageSelectionMs,
      summarizationMs: job.timings.summarizationMs,
      conceptExtractionMs: job.timings.conceptExtractionMs,
      graphGenerationMs: prelimGraphMs,
      totalMs:
        job.timings.pdfExtractionMs +
        job.timings.passageSelectionMs +
        job.timings.summarizationMs +
        job.timings.conceptExtractionMs +
        prelimGraphMs,
    };

    job.reportPdfBuffer = buildA13ReportPdfBuffer({
      paper: p,
      timings: reportTimings,
      passages: job.passages,
      graph: validatedGraph,
    });

    job.timings.graphGenerationMs += Math.max(1, Math.round(performance.now() - tGraphStart));
    job.timings.totalMs += Math.round(performance.now() - runStart);

    job.stages.graph = {
      status: 'completed',
      detail: `${validatedGraph.stats.nodes} concepts · ${validatedGraph.stats.edges} relationships`,
    };
    job.state = 'complete';
    job.error = '';
  } catch (err) {
    job.rawGraph = null;
    job.graph = null;
    job.reportPdfBuffer = null;
    job.timings.graphGenerationMs += Math.round(performance.now() - tGraphStart);
    job.timings.totalMs += Math.round(performance.now() - runStart);
    job.stages.graph = { status: 'failed', detail: err.message };
    job.state = 'ai_incomplete';
    job.permanentError = false;
    job.error = err.message;
  }
}

export function serializeJob(job) {
  const p = job.paper;
  const isComplete = job.state === 'complete' && Boolean(job.graph) && Boolean(job.reportPdfBuffer);
  const summarizedCount = job.passages.filter((item) => Boolean(item.ai?.summary)).length;
  const expectedPassages = job.passages.length || config.minPassages;
  const totalUnits = 1 + 1 + expectedPassages + 2 + 1;

  let doneUnits = ['extracted', 'extract_failed'].includes(p.status) ? 1 : 0;
  if (['completed', 'warning'].includes(job.stages.passages.status)) doneUnits += 1;
  doneUnits += summarizedCount;
  if (job.stages.concepts.status === 'completed') doneUnits += 2;
  if (isComplete) doneUnits = totalUnits;

  const percent = isComplete ? 100 : Math.min(98, Math.round((doneUnits / totalUnits) * 100));

  return {
    id: job.id,
    state: job.state,
    permanentError: job.permanentError,
    error: job.error,
    timings: job.timings,
    fewerThanTenNote: job.fewerThanTenNote,
    stages: job.stages,
    progress: {
      done: doneUnits,
      total: totalUnits,
      summarized: summarizedCount,
      pendingSummaries: Math.max(0, job.passages.length - summarizedCount),
      percent,
    },
    metrics: {
      uploadedPaper: p.status === 'extracted' ? p.filename : null,
      pagesExtracted: p.status === 'extracted' ? p.pages : 0,
      extractedPassages: job.passages.length,
      totalCandidatePassages: job.totalCandidatePassages,
      generatedSummaries: summarizedCount,
      uniqueConcepts: isComplete ? job.graph.stats.nodes : 0,
      meaningfulRelationships: isComplete ? job.graph.stats.edges : 0,
    },
    paper: {
      filename: p.filename,
      size: p.size,
      status: p.status,
      error: p.error,
      title: p.title,
      pages: p.pages,
      words: p.words,
    },
    passages: job.passages.map((item) => ({
      id: item.id,
      page: item.page,
      section: item.section,
      words: item.words,
      text: item.text,
      formattingWarning: item.formattingWarning || '',
      focusAspect: item.ai?.focusAspect || '',
      summary: item.ai?.summary || null,
    })),
    graph: isComplete ? job.graph : null,
    reportDownloadUrl: isComplete ? `/api/jobs/${encodeURIComponent(job.id)}/report.pdf` : null,
  };
}

setInterval(() => {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS && job.state !== 'running') jobs.delete(id);
  }
}, 10 * 60 * 1000).unref();
