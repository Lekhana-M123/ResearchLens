// Single-Paper A13 Pipeline with High-Speed Parallel Execution, Exact Stage Telemetry & Durable PostgreSQL History:
// 1. PDF Extraction -> 2. Passage Selection -> 3. Concurrent Individual Passage Summarization
// -> 4. Summary-Grounded Concept & Relationship Extraction -> 5. Knowledge Graph Validation & PDF Report Generation.
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { config } from './config.js';
import { extractPdf, looksLikePdf, sha256, ExtractionError } from './extract.js';
import { selectPaperPassages } from './passages.js';
import { summarizePassageBatch, extractPaperGraphWithGemini } from './gemini.js';
import { buildValidatedPaperGraph, runFinalValidation } from './graph.js';
import { buildA13ReportPdfBuffer } from './pdf-report.js';
import {
  createPersistedAnalysis,
  syncAnalysisToDatabase,
  loadUserJobFromDatabase,
} from './history.js';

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

function bumpRev(job) {
  job.rev = (job.rev || 1) + 1;
}

/**
 * Serializes PostgreSQL progress checkpoints per job so mid-pipeline checkpoints never block Gemini API calls,
 * while terminal states (`complete`, `ai_incomplete`, `failed`) await the queue for guaranteed durability.
 */
function enqueueDbSync(job, opts = {}) {
  const next = (job._dbChain || Promise.resolve())
    .catch(() => {})
    .then(() => syncAnalysisToDatabase(job, opts));
  job._dbChain = next.catch((err) => {
    console.error('[job] DB checkpoint error:', err.message);
  });
  return next;
}

function logJobTimings(job, finalState) {
  const t = job.timings;
  const kgMs = (t.conceptExtractionMs || 0) + (t.graphValidationMs || 0);
  console.log(
    `[perf] job=${job.id} file="${job.paper.filename}" state=${finalState} ` +
      `pdfExtractionMs=${t.pdfExtractionMs || 0} ` +
      `passageExtractionMs=${t.passageSelectionMs || 0} ` +
      `summarizationMs=${t.summarizationMs || 0} ` +
      `knowledgeGraphMs=${kgMs} ` +
      `reportGenerationMs=${t.reportGenerationMs || 0} ` +
      `totalMs=${t.totalMs || 0}`,
  );
}

export function createJob(file, user = null) {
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
    hasPaperPdf: false,
  };

  if (!/\.pdf$/i.test(file.originalname) && file.mimetype !== 'application/pdf') {
    Object.assign(paper, { status: 'invalid', error: 'Not a PDF file (.pdf required).' });
  } else if (!looksLikePdf(file.buffer)) {
    Object.assign(paper, { status: 'invalid', error: 'Invalid or corrupted PDF file header.' });
  } else {
    paper.hash = sha256(file.buffer);
    paper.buffer = file.buffer;
    paper.hasPaperPdf = true;
  }

  const job = {
    id: crypto.randomUUID(),
    paperId: crypto.randomUUID(),
    userId: user?.id || '',
    ownerEmail: user?.email || '',
    rev: 1,
    createdAt: Date.now(),
    completedAt: null,
    state: 'running', // running | ai_incomplete | complete | failed
    permanentError: false,
    error: '',
    stages: makeStages(),
    timings: {
      pdfExtractionMs: 0,
      passageSelectionMs: 0,
      summarizationMs: 0,
      conceptExtractionMs: 0,
      graphValidationMs: 0,
      knowledgeGraphMs: 0,
      reportGenerationMs: 0,
      graphGenerationMs: 0,
      totalMs: 0,
    },
    paper,
    passages: [],
    totalCandidatePassages: 0,
    fewerThanTenNote: '',
    rawGraph: null,
    graph: null,
    hasReportPdf: false,
    reportPdfBuffer: null,
    _dbChain: Promise.resolve(),
  };

  jobs.set(job.id, job);
  return job;
}

export const getJob = (id) => jobs.get(id);
export const dropJob = (id) => jobs.delete(id);

/**
 * Resolves an analysis job strictly owned by `user` from active memory or durable PostgreSQL storage.
 */
export async function resolveJobForUser(id, user, { includeReportBuffer = false } = {}) {
  if (!id || !user?.id) return null;

  const memJob = jobs.get(id);
  if (memJob) {
    if (memJob.userId && memJob.userId !== user.id) return null;
    if (!memJob.userId && memJob.ownerEmail && memJob.ownerEmail !== user.email) return null;

    if (includeReportBuffer && memJob.state === 'complete' && !memJob.reportPdfBuffer) {
      const dbJob = await loadUserJobFromDatabase(id, user.id, { includeReportBuffer: true });
      if (dbJob?.reportPdfBuffer) {
        memJob.reportPdfBuffer = dbJob.reportPdfBuffer;
      }
    }
    return memJob;
  }

  return loadUserJobFromDatabase(id, user.id, { includeReportBuffer });
}

export function startJob(job) {
  job.state = 'running';
  job.permanentError = false;
  job.error = '';
  bumpRev(job);
  runPipeline(job, { resumeFromAi: false }).catch(async (err) => {
    console.error('[job] unexpected failure:', err);
    job.error = `Unexpected processing error: ${err.message}`;
    await enqueueDbSync(job, { stateOverride: 'failed' }).catch(() => {});
    job.state = 'failed';
    bumpRev(job);
    logJobTimings(job, 'failed');
  });
}

/**
 * Retries ONLY failed or incomplete AI operations (remaining unsummarized passages and/or
 * concept/graph construction) without re-extracting PDF text or repeating completed summaries.
 */
export function retryFailedStep(job) {
  if (job.state === 'running' || !job.passages.length) return false;
  jobs.set(job.id, job);
  job.state = 'running';
  job.permanentError = false;
  job.error = '';
  bumpRev(job);
  runPipeline(job, { resumeFromAi: true }).catch(async (err) => {
    console.error('[job] retry failure:', err);
    job.error = `Unexpected error during retry: ${err.message}`;
    await enqueueDbSync(job, { stateOverride: 'failed' }).catch(() => {});
    job.state = 'failed';
    bumpRev(job);
    logJobTimings(job, 'failed');
  });
  return true;
}

const tick = () => new Promise((r) => setImmediate(r));

async function runPipeline(job, { resumeFromAi = false } = {}) {
  const p = job.paper;
  const runStart = performance.now();
  const allowCache = Boolean(config.useAiCache);

  // ---- STAGE 1: CONCURRENT DB RECORD CREATION & PDF EXTRACTION -------------------------------
  if (!resumeFromAi) {
    const rawPdfBuffer = p.buffer;
    delete p.buffer; // Release duplicate reference immediately once passed to extraction & DB persist

    job.stages.extraction = { status: 'active', detail: `Extracting "${p.filename}"…` };
    p.status = 'extracting';
    bumpRev(job);

    // Kick off initial PostgreSQL paper+analysis insert concurrently with PDF text extraction
    const initPersistPromise = createPersistedAnalysis(job, rawPdfBuffer).catch((persistErr) => {
      console.error('[job] initial DB persistence error:', persistErr.message);
    });
    job._dbChain = initPersistPromise;

    const tExtStart = performance.now();
    try {
      const res = await extractPdf(rawPdfBuffer, p.hash, p.filename);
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
      job.timings.pdfExtractionMs += Math.max(1, Math.round(performance.now() - tExtStart));
      job.timings.totalMs += Math.max(1, Math.round(performance.now() - runStart));
      job.stages.extraction = { status: 'failed', detail: msg };
      job.permanentError = true;
      job.error = msg;
      await enqueueDbSync(job, { stateOverride: 'failed' }).catch(() => {});
      job.state = 'failed';
      bumpRev(job);
      logJobTimings(job, 'failed');
      return;
    }

    job.timings.pdfExtractionMs += Math.max(1, Math.round(performance.now() - tExtStart));
    job.stages.extraction = {
      status: 'completed',
      detail: `${p.pages}/${p.pages} pages (${p.words.toLocaleString()} words)`,
    };
    bumpRev(job);

    // ---- STAGE 2: PASSAGE SELECTION ---------------------------------------------------------
    const tSelStart = performance.now();
    job.stages.passages = { status: 'active', detail: 'Selecting meaningful research passages…' };
    bumpRev(job);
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
      job.timings.totalMs += Math.max(1, Math.round(performance.now() - runStart));
      job.stages.passages = { status: 'failed', detail: msg };
      job.permanentError = true;
      job.error = msg;
      await enqueueDbSync(job, { stateOverride: 'failed' }).catch(() => {});
      job.state = 'failed';
      bumpRev(job);
      logJobTimings(job, 'failed');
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
    bumpRev(job);

    // Non-blocking checkpoint: starts Stage 3 Gemini requests immediately without waiting on DB I/O
    enqueueDbSync(job);
  } else {
    enqueueDbSync(job, { stateOverride: 'running' });
  }

  // ---- STAGE 3: CONCURRENT INDIVIDUAL PASSAGE SUMMARIZATION ----------------------------------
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
    bumpRev(job);
  };

  if (unsummarized.length > 0) {
    const tSumStart = performance.now();
    refreshSummaryCounts('active');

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
      job.timings.totalMs += Math.max(1, Math.round(performance.now() - runStart));
      job.permanentError = Boolean(summaryError?.permanent);
      job.error = summaryError?.message || 'Some passage summaries did not complete.';
      await enqueueDbSync(job, { stateOverride: 'ai_incomplete' }).catch(() => {});
      job.state = 'ai_incomplete';
      bumpRev(job);
      logJobTimings(job, 'ai_incomplete');
      return;
    }
  }
  refreshSummaryCounts('completed');
  // Non-blocking checkpoint so Stage 4 Gemini graph call starts immediately
  enqueueDbSync(job);

  // ---- STAGE 4: SUMMARY-GROUNDED CONCEPT & RELATIONSHIP EXTRACTION ---------------------------
  if (!job.rawGraph) {
    const tConStart = performance.now();
    job.stages.concepts = {
      status: 'active',
      detail: 'Extracting concepts & relationships from summaries…',
    };
    bumpRev(job);

    try {
      job.rawGraph = await extractPaperGraphWithGemini(job.passages, p.title || p.filename, { allowCache });
      job.timings.conceptExtractionMs += Math.max(1, Math.round(performance.now() - tConStart));
      job.stages.concepts = {
        status: 'completed',
        detail: `${job.rawGraph.concepts.length} candidate concepts & ${job.rawGraph.relationships.length} links`,
      };
      bumpRev(job);
    } catch (err) {
      job.timings.conceptExtractionMs += Math.round(performance.now() - tConStart);
      job.timings.knowledgeGraphMs = job.timings.conceptExtractionMs;
      job.timings.totalMs += Math.max(1, Math.round(performance.now() - runStart));
      job.stages.concepts = { status: 'failed', detail: 'Concept extraction incomplete' };
      job.stages.graph = { status: 'pending', detail: 'Waiting for concept extraction' };
      job.permanentError = Boolean(err.permanent);
      job.error = err.message;
      await enqueueDbSync(job, { stateOverride: 'ai_incomplete' }).catch(() => {});
      job.state = 'ai_incomplete';
      bumpRev(job);
      logJobTimings(job, 'ai_incomplete');
      return;
    }
  } else {
    job.stages.concepts = {
      status: 'completed',
      detail: `${job.rawGraph.concepts.length} candidate concepts & ${job.rawGraph.relationships.length} links`,
    };
    bumpRev(job);
  }

  // ---- STAGE 5: KNOWLEDGE GRAPH SIMPLIFICATION, PDF REPORT & POSTGRESQL COMMIT ---------------
  job.stages.graph = { status: 'active', detail: 'Simplifying graph, verifying evidence & building PDF…' };
  bumpRev(job);
  await tick();

  const tGraphValStart = performance.now();
  try {
    const validatedGraph = buildValidatedPaperGraph(job.passages, job.rawGraph);
    runFinalValidation(job.passages, validatedGraph);
    job.graph = validatedGraph;
    const graphValMs = Math.max(1, Math.round(performance.now() - tGraphValStart));
    job.timings.graphValidationMs += graphValMs;
    job.timings.knowledgeGraphMs = job.timings.conceptExtractionMs + job.timings.graphValidationMs;

    const tReportStart = performance.now();
    const prelimTotalMs =
      job.timings.pdfExtractionMs +
      job.timings.passageSelectionMs +
      job.timings.summarizationMs +
      job.timings.conceptExtractionMs +
      job.timings.graphValidationMs;

    const reportTimings = {
      pdfExtractionMs: job.timings.pdfExtractionMs,
      passageSelectionMs: job.timings.passageSelectionMs,
      summarizationMs: job.timings.summarizationMs,
      conceptExtractionMs: job.timings.conceptExtractionMs,
      graphValidationMs: job.timings.graphValidationMs,
      knowledgeGraphMs: job.timings.knowledgeGraphMs,
      graphGenerationMs: job.timings.graphValidationMs,
      totalMs: prelimTotalMs,
    };

    job.reportPdfBuffer = buildA13ReportPdfBuffer({
      paper: p,
      timings: reportTimings,
      passages: job.passages,
      graph: validatedGraph,
    });
    job.hasReportPdf = true;

    const reportMs = Math.max(1, Math.round(performance.now() - tReportStart));
    job.timings.reportGenerationMs += reportMs;
    job.timings.graphGenerationMs = job.timings.graphValidationMs + job.timings.reportGenerationMs;
    job.timings.totalMs += Math.max(1, Math.round(performance.now() - runStart));

    job.stages.graph = {
      status: 'completed',
      detail: `${validatedGraph.stats.nodes} concepts · ${validatedGraph.stats.edges} relationships`,
    };
    job.error = '';
    job.completedAt = new Date().toISOString();

    // Commit completed passages, summaries, graph, evidence, and PDF report to PostgreSQL BEFORE marking job complete
    await enqueueDbSync(job, { stateOverride: 'complete' });
    job.state = 'complete';
    bumpRev(job);
    logJobTimings(job, 'complete');
  } catch (err) {
    job.rawGraph = null;
    job.graph = null;
    job.reportPdfBuffer = null;
    job.hasReportPdf = false;
    job.timings.graphGenerationMs = Math.max(1, Math.round(performance.now() - tGraphValStart));
    job.timings.totalMs += Math.max(1, Math.round(performance.now() - runStart));
    job.stages.graph = { status: 'failed', detail: err.message };
    job.permanentError = false;
    job.error = err.message;
    await enqueueDbSync(job, { stateOverride: 'ai_incomplete' }).catch(() => {});
    job.state = 'ai_incomplete';
    bumpRev(job);
    logJobTimings(job, 'ai_incomplete');
  }
}

export function serializeJob(job) {
  const p = job.paper;
  const hasReport = Boolean(job.reportPdfBuffer || job.hasReportPdf);
  const isComplete = job.state === 'complete' && Boolean(job.graph) && hasReport;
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
    rev: job.rev || 1,
    createdAt: job.createdAt,
    completedAt: job.completedAt || null,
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
      hasPaperPdf: Boolean(p.hasPaperPdf),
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
    paperDownloadUrl: p.hasPaperPdf ? `/api/history/${encodeURIComponent(job.id)}/paper.pdf` : null,
  };
}

setInterval(() => {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS && job.state !== 'running') jobs.delete(id);
  }
}, 10 * 60 * 1000).unref();
