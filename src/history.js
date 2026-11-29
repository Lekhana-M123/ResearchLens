// Durable PostgreSQL persistence for each authenticated user's uploaded research papers,
// extracted passages, individual summaries, simplified knowledge graph, supporting evidence,
// and generated A4 PDF reports — strictly isolated by `user_id` (UUID).
import crypto from 'node:crypto';
import { config } from './config.js';
import { dbQuery, withTransaction } from './db.js';
import { buildA13ReportPdfBuffer } from './pdf-report.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(val) {
  return UUID_RE.test(String(val || ''));
}

function parseJsonCol(val, fallback) {
  if (val == null) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return val;
}

export function reportFilenameFor(originalFilename) {
  const baseSlug =
    String(originalFilename || 'paper')
      .replace(/\.pdf$/i, '')
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'research-paper';
  return `${baseSlug}-researchlens-report.pdf`;
}

export function cleanPdfDownloadFilename(originalFilename) {
  const cleaned = String(originalFilename || 'research-paper.pdf')
    .replace(/["\r\n\\]/g, '_')
    .trim();
  return /\.pdf$/i.test(cleaned) ? cleaned : `${cleaned}.pdf`;
}

function asZeroCopyBytes(buf) {
  if (!buf) return null;
  if (Buffer.isBuffer(buf)) {
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return buf instanceof Uint8Array ? buf : Uint8Array.from(buf);
}

/**
 * Persists the uploaded research paper PDF bytes + initial analysis record at job creation time.
 */
export async function createPersistedAnalysis(job, pdfBuffer) {
  if (!job?.userId || !isUuid(job.userId)) return;
  const paperId = job.paperId || crypto.randomUUID();
  job.paperId = paperId;

  await withTransaction(async (q) => {
    await q(
      `INSERT INTO research_papers (
         id, user_id, original_filename, file_size, sha256_hash,
         title, page_count, readable_pages, unreadable_pages, word_count, pdf_bytes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
       ON CONFLICT (id) DO NOTHING`,
      [
        paperId,
        job.userId,
        job.paper.filename,
        job.paper.size || 0,
        job.paper.hash || '',
        job.paper.title || '',
        job.paper.pages || 0,
        job.paper.readablePages || 0,
        JSON.stringify(job.paper.unreadablePages || []),
        job.paper.words || 0,
        asZeroCopyBytes(pdfBuffer),
      ],
    );

    await q(
      `INSERT INTO paper_analyses (
         id, user_id, paper_id, state, paper_status, permanent_error, error_message,
         total_candidate_passages, fewer_than_ten_note, stages, timings
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         state = EXCLUDED.state,
         paper_status = EXCLUDED.paper_status,
         updated_at = NOW()`,
      [
        job.id,
        job.userId,
        paperId,
        job.state,
        job.paper.status || 'queued',
        Boolean(job.permanentError),
        job.error || '',
        job.totalCandidatePassages || 0,
        job.fewerThanTenNote || '',
        JSON.stringify(job.stages || {}),
        JSON.stringify(job.timings || {}),
      ],
    );
  });
}

/**
 * Updates paper metadata, analysis progress, passages, summaries, simplified graph concepts,
 * relationships (with supporting evidence), and generated PDF report idempotently in PostgreSQL.
 */
export async function syncAnalysisToDatabase(job, { stateOverride = null } = {}) {
  if (!job?.userId || !isUuid(job.userId) || !job.paperId) return;
  const effectiveState = stateOverride || job.state;

  await withTransaction(async (q) => {
    await q(
      `UPDATE research_papers
       SET title = $2,
           page_count = $3,
           readable_pages = $4,
           unreadable_pages = $5::jsonb,
           word_count = $6
       WHERE id = $1 AND user_id = $7`,
      [
        job.paperId,
        job.paper.title || '',
        job.paper.pages || 0,
        job.paper.readablePages || 0,
        JSON.stringify(job.paper.unreadablePages || []),
        job.paper.words || 0,
        job.userId,
      ],
    );

    const isComplete = effectiveState === 'complete' && Boolean(job.graph);
    await q(
      `UPDATE paper_analyses
       SET state = $3,
           paper_status = $4,
           permanent_error = $5,
           error_message = $6,
           total_candidate_passages = $7,
           fewer_than_ten_note = $8,
           stages = $9::jsonb,
           timings = $10::jsonb,
           raw_graph = $11::jsonb,
           graph_stats = $12::jsonb,
           completed_at = CASE WHEN $3 = 'complete' THEN COALESCE(completed_at, NOW()) ELSE completed_at END,
           updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [
        job.id,
        job.userId,
        effectiveState,
        job.paper.status || 'extracted',
        Boolean(job.permanentError),
        job.error || '',
        job.totalCandidatePassages || 0,
        job.fewerThanTenNote || '',
        JSON.stringify(job.stages || {}),
        JSON.stringify(job.timings || {}),
        job.rawGraph ? JSON.stringify(job.rawGraph) : null,
        isComplete ? JSON.stringify(job.graph.stats || {}) : null,
      ],
    );

    // Batch-upsert extracted passages & their individual AI summaries in a single SQL statement
    if (Array.isArray(job.passages) && job.passages.length > 0) {
      const pVals = [];
      const pParams = [];
      for (let idx = 0; idx < job.passages.length; idx++) {
        const p = job.passages[idx];
        const b = idx * 10;
        pVals.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10})`,
        );
        pParams.push(
          job.id,
          p.id,
          idx + 1,
          p.page,
          p.section || 'Introduction',
          p.words || 0,
          p.text || '',
          p.formattingWarning || '',
          p.ai?.focusAspect || '',
          p.ai?.summary || null,
        );
      }

      await q(
        `INSERT INTO analysis_passages (
           analysis_id, passage_id, ordinal, page_number, section,
           word_count, passage_text, formatting_warning, focus_aspect, summary_text
         )
         VALUES ${pVals.join(', ')}
         ON CONFLICT (analysis_id, passage_id) DO UPDATE SET
           ordinal = EXCLUDED.ordinal,
           page_number = EXCLUDED.page_number,
           section = EXCLUDED.section,
           word_count = EXCLUDED.word_count,
           passage_text = EXCLUDED.passage_text,
           formatting_warning = EXCLUDED.formatting_warning,
           focus_aspect = EXCLUDED.focus_aspect,
           summary_text = EXCLUDED.summary_text`,
        pParams,
      );
    }

    // Batch-insert simplified knowledge graph concepts & evidence-backed relationships when complete
    if (isComplete) {
      await q('DELETE FROM analysis_concepts WHERE analysis_id = $1', [job.id]);
      await q('DELETE FROM analysis_relationships WHERE analysis_id = $1', [job.id]);

      const nodes = job.graph.nodes || [];
      if (nodes.length > 0) {
        const cVals = [];
        const cParams = [];
        for (let idx = 0; idx < nodes.length; idx++) {
          const n = nodes[idx];
          const b = idx * 12;
          cVals.push(
            `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}::jsonb, $${b + 11}::jsonb, $${b + 12}::jsonb)`,
          );
          cParams.push(
            job.id,
            n.id,
            idx + 1,
            n.label,
            n.category,
            n.categoryLabel || n.category,
            n.explanation || '',
            n.weight || 1,
            Boolean(n.recurrent),
            JSON.stringify(n.passageIds || []),
            JSON.stringify(n.pages || []),
            JSON.stringify(n.sources || []),
          );
        }
        await q(
          `INSERT INTO analysis_concepts (
             analysis_id, concept_id, ordinal, label, category, category_label,
             explanation, weight, recurrent, passage_ids, pages, sources
           )
           VALUES ${cVals.join(', ')}`,
          cParams,
        );
      }

      const edges = job.graph.edges || [];
      if (edges.length > 0) {
        const eVals = [];
        const eParams = [];
        for (let idx = 0; idx < edges.length; idx++) {
          const e = edges[idx];
          const b = idx * 14;
          eVals.push(
            `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, $${b + 12}::jsonb, $${b + 13}::jsonb, $${b + 14}::jsonb)`,
          );
          eParams.push(
            job.id,
            e.id,
            idx + 1,
            e.source,
            e.target,
            e.sourceLabel || '',
            e.targetLabel || '',
            e.relation,
            e.label || e.relation,
            e.explanation || '',
            e.weight || 1,
            JSON.stringify(e.passageIds || []),
            JSON.stringify(e.pages || []),
            JSON.stringify(e.sources || []),
          );
        }
        await q(
          `INSERT INTO analysis_relationships (
             analysis_id, edge_id, ordinal, source_concept_id, target_concept_id,
             source_label, target_label, relation, relation_label, explanation,
             weight, passage_ids, pages, evidence_sources
           )
           VALUES ${eVals.join(', ')}`,
          eParams,
        );
      }

      if (job.reportPdfBuffer) {
        await q(
          `INSERT INTO analysis_reports (analysis_id, filename, report_bytes)
           VALUES ($1, $2, $3)
           ON CONFLICT (analysis_id) DO UPDATE SET
             filename = EXCLUDED.filename,
             report_bytes = EXCLUDED.report_bytes`,
          [job.id, reportFilenameFor(job.paper.filename), asZeroCopyBytes(job.reportPdfBuffer)],
        );
      }
    }
  });
}

/**
 * Lists all saved research paper analyses belonging strictly to `userId` (newest first).
 */
export async function listUserAnalyses(userId) {
  if (!isUuid(userId)) return [];

  const res = await dbQuery(
    `SELECT
       a.id,
       a.paper_id,
       a.state,
       a.paper_status,
       a.permanent_error,
       a.error_message,
       a.graph_stats,
       a.timings,
       a.created_at,
       a.updated_at,
       a.completed_at,
       p.original_filename,
       p.file_size,
       p.title,
       p.page_count,
       p.word_count,
       (p.pdf_bytes IS NOT NULL) AS has_paper_pdf,
       EXISTS (SELECT 1 FROM analysis_reports r WHERE r.analysis_id = a.id) AS has_report_pdf,
       (SELECT COUNT(*)::int FROM analysis_passages ap WHERE ap.analysis_id = a.id) AS passage_count,
       (SELECT COUNT(*)::int FROM analysis_passages ap WHERE ap.analysis_id = a.id AND ap.summary_text IS NOT NULL) AS summary_count
     FROM paper_analyses a
     INNER JOIN research_papers p ON p.id = a.paper_id
     WHERE a.user_id = $1
     ORDER BY a.created_at DESC
     LIMIT 100`,
    [userId],
  );

  return (res.rows || []).map((row) => {
    const graphStats = parseJsonCol(row.graph_stats, null);
    const timings = parseJsonCol(row.timings, {});
    const isComplete = row.state === 'complete';
    return {
      id: row.id,
      paperId: row.paper_id,
      state: row.state,
      error: row.error_message || '',
      permanentError: Boolean(row.permanent_error),
      filename: row.original_filename,
      title: row.title || row.original_filename,
      fileSize: Number(row.file_size) || 0,
      pages: Number(row.page_count) || 0,
      words: Number(row.word_count) || 0,
      extractedPassages: Number(row.passage_count) || 0,
      generatedSummaries: Number(row.summary_count) || 0,
      uniqueConcepts: graphStats?.nodes ?? 0,
      meaningfulRelationships: graphStats?.edges ?? 0,
      totalMs: timings?.totalMs ?? 0,
      createdAt: row.created_at,
      completedAt: row.completed_at,
      hasPaperPdf: Boolean(row.has_paper_pdf),
      hasReportPdf: Boolean(row.has_report_pdf) || isComplete,
      reportDownloadUrl: isComplete ? `/api/jobs/${encodeURIComponent(row.id)}/report.pdf` : null,
      paperDownloadUrl: row.has_paper_pdf ? `/api/history/${encodeURIComponent(row.id)}/paper.pdf` : null,
    };
  });
}

/**
 * Reconstructs a full job object from PostgreSQL strictly for `userId` (returns null if not found or owned by another user).
 */
export async function loadUserJobFromDatabase(analysisId, userId, { includeReportBuffer = false } = {}) {
  if (!isUuid(analysisId) || !isUuid(userId)) return null;

  const headRes = await dbQuery(
    `SELECT
       a.id, a.user_id, a.paper_id, a.state, a.paper_status, a.permanent_error,
       a.error_message, a.total_candidate_passages, a.fewer_than_ten_note,
       a.stages, a.timings, a.raw_graph, a.graph_stats, a.created_at, a.completed_at,
       p.original_filename, p.file_size, p.sha256_hash, p.title,
       p.page_count, p.readable_pages, p.unreadable_pages, p.word_count,
       (p.pdf_bytes IS NOT NULL) AS has_paper_pdf,
       EXISTS (SELECT 1 FROM analysis_reports r WHERE r.analysis_id = a.id) AS has_report_pdf
     FROM paper_analyses a
     INNER JOIN research_papers p ON p.id = a.paper_id
     WHERE a.id = $1 AND a.user_id = $2
     LIMIT 1`,
    [analysisId, userId],
  );

  const row = headRes.rows?.[0];
  if (!row) return null;

  const passagesRes = await dbQuery(
    `SELECT passage_id, page_number, section, word_count, passage_text,
            formatting_warning, focus_aspect, summary_text
     FROM analysis_passages
     WHERE analysis_id = $1
     ORDER BY ordinal ASC`,
    [analysisId],
  );

  const passages = (passagesRes.rows || []).map((pr) => ({
    id: pr.passage_id,
    paperTitle: row.title || row.original_filename,
    filename: row.original_filename,
    page: Number(pr.page_number),
    section: pr.section,
    words: Number(pr.word_count),
    text: pr.passage_text,
    formattingWarning: pr.formatting_warning || '',
    ai: pr.summary_text
      ? {
          summary: pr.summary_text,
          focusAspect: pr.focus_aspect || '',
        }
      : null,
  }));

  let graph = null;
  if (row.state === 'complete') {
    const [conceptsRes, relsRes] = await Promise.all([
      dbQuery(
        `SELECT concept_id, label, category, category_label, explanation,
                weight, recurrent, passage_ids, pages, sources
         FROM analysis_concepts
         WHERE analysis_id = $1
         ORDER BY ordinal ASC`,
        [analysisId],
      ),
      dbQuery(
        `SELECT edge_id, source_concept_id, target_concept_id, source_label, target_label,
                relation, relation_label, explanation, weight, passage_ids, pages, evidence_sources
         FROM analysis_relationships
         WHERE analysis_id = $1
         ORDER BY ordinal ASC`,
        [analysisId],
      ),
    ]);

    const nodes = (conceptsRes.rows || []).map((c) => ({
      id: c.concept_id,
      label: c.label,
      category: c.category,
      categoryLabel: c.category_label,
      explanation: c.explanation,
      weight: Number(c.weight) || 1,
      recurrent: Boolean(c.recurrent),
      passageIds: parseJsonCol(c.passage_ids, []),
      pages: parseJsonCol(c.pages, []),
      sources: parseJsonCol(c.sources, []),
    }));

    const edges = (relsRes.rows || []).map((e) => ({
      id: e.edge_id,
      source: e.source_concept_id,
      target: e.target_concept_id,
      sourceLabel: e.source_label,
      targetLabel: e.target_label,
      relation: e.relation,
      label: e.relation_label,
      explanation: e.explanation,
      weight: Number(e.weight) || 1,
      passageIds: parseJsonCol(e.passage_ids, []),
      pages: parseJsonCol(e.pages, []),
      sources: parseJsonCol(e.evidence_sources, []),
    }));

    const defaultStats = {
      rawConcepts: nodes.length,
      uniqueConcepts: nodes.length,
      duplicatesMerged: 0,
      removedConcepts: 0,
      nodes: nodes.length,
      edges: edges.length,
      multiPassageNodes: nodes.filter((n) => n.recurrent).length,
    };

    graph = {
      nodes,
      edges,
      stats: { ...defaultStats, ...(parseJsonCol(row.graph_stats, null) || {}) },
    };
  }

  let reportPdfBuffer = null;
  if (includeReportBuffer && row.state === 'complete') {
    const repRes = await dbQuery('SELECT report_bytes FROM analysis_reports WHERE analysis_id = $1 LIMIT 1', [analysisId]);
    const rawBytes = repRes.rows?.[0]?.report_bytes;
    if (rawBytes) {
      reportPdfBuffer = Buffer.from(rawBytes);
    } else if (graph && passages.length > 0) {
      // Regenerate deterministically from stored passages, summaries, and graph if report blob was absent
      reportPdfBuffer = buildA13ReportPdfBuffer({
        paper: {
          filename: row.original_filename,
          size: Number(row.file_size) || 0,
          title: row.title || row.original_filename,
          pages: Number(row.page_count) || 0,
          words: Number(row.word_count) || 0,
        },
        timings: parseJsonCol(row.timings, {}),
        passages,
        graph,
      });
      await dbQuery(
        `INSERT INTO analysis_reports (analysis_id, filename, report_bytes)
         VALUES ($1, $2, $3)
         ON CONFLICT (analysis_id) DO UPDATE SET report_bytes = EXCLUDED.report_bytes`,
        [analysisId, reportFilenameFor(row.original_filename), Uint8Array.from(reportPdfBuffer)],
      ).catch(() => {});
    }
  }

  return {
    id: row.id,
    paperId: row.paper_id,
    userId: row.user_id,
    createdAt: new Date(row.created_at).getTime(),
    completedAt: row.completed_at,
    state: row.state,
    permanentError: Boolean(row.permanent_error),
    error: row.error_message || '',
    stages: parseJsonCol(row.stages, {
      extraction: { status: 'completed', detail: 'Restored from history' },
      passages: { status: 'completed', detail: `${passages.length} passages` },
      summarization: { status: 'completed', detail: `${passages.length}/${passages.length} summaries` },
      concepts: { status: 'completed', detail: 'Restored from history' },
      graph: { status: 'completed', detail: 'Restored from history' },
    }),
    timings: parseJsonCol(row.timings, {
      pdfExtractionMs: 0,
      passageSelectionMs: 0,
      summarizationMs: 0,
      conceptExtractionMs: 0,
      graphGenerationMs: 0,
      totalMs: 0,
    }),
    paper: {
      filename: row.original_filename,
      size: Number(row.file_size) || 0,
      hash: row.sha256_hash || '',
      status: row.paper_status || 'extracted',
      error: row.paper_status === 'extract_failed' ? row.error_message || '' : '',
      title: row.title || '',
      pages: Number(row.page_count) || 0,
      readablePages: Number(row.readable_pages) || 0,
      unreadablePages: parseJsonCol(row.unreadable_pages, []),
      words: Number(row.word_count) || 0,
      hasPaperPdf: Boolean(row.has_paper_pdf),
    },
    passages,
    totalCandidatePassages: Number(row.total_candidate_passages) || passages.length,
    fewerThanTenNote: row.fewer_than_ten_note || '',
    rawGraph: parseJsonCol(row.raw_graph, null),
    graph,
    hasReportPdf: Boolean(row.has_report_pdf) || row.state === 'complete',
    reportPdfBuffer,
  };
}

/**
 * Fetches the authenticated user's original uploaded PDF bytes for a given analysis ID.
 */
export async function getUserOriginalPaperPdf(analysisId, userId) {
  if (!isUuid(analysisId) || !isUuid(userId)) return null;

  const res = await dbQuery(
    `SELECT p.original_filename, p.pdf_bytes
     FROM paper_analyses a
     INNER JOIN research_papers p ON p.id = a.paper_id
     WHERE a.id = $1 AND a.user_id = $2
     LIMIT 1`,
    [analysisId, userId],
  );

  const row = res.rows?.[0];
  if (!row || !row.pdf_bytes) return null;
  return {
    filename: cleanPdfDownloadFilename(row.original_filename),
    buffer: Buffer.from(row.pdf_bytes),
  };
}

/**
 * Deletes a single analysis (and its unreferenced paper row) strictly owned by `userId`.
 */
export async function deleteUserAnalysis(analysisId, userId) {
  if (!isUuid(analysisId) || !isUuid(userId)) return false;

  return withTransaction(async (q) => {
    const del = await q('DELETE FROM paper_analyses WHERE id = $1 AND user_id = $2 RETURNING paper_id', [
      analysisId,
      userId,
    ]);
    const paperId = del.rows?.[0]?.paper_id;
    if (!paperId) return false;

    await q(
      `DELETE FROM research_papers p
       WHERE p.id = $1 AND p.user_id = $2
         AND NOT EXISTS (SELECT 1 FROM paper_analyses a WHERE a.paper_id = p.id)`,
      [paperId, userId],
    );
    return true;
  });
}

export function serializeMaxPassagesHint() {
  return config.maxPassages;
}
