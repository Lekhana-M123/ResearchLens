// ResearchLens – A13 Server:
// "Summarize 10 or more texts extracted from paper and present them in a knowledge graph.
//  Simplify the knowledge graph to contain only the most relevant information."
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { config, hasGeminiKey } from './src/config.js';
import { initDatabase, checkDatabaseHealth, closeDatabase, getDatabaseBackendKind } from './src/db.js';
import {
  createJob,
  startJob,
  getJob,
  resolveJobForUser,
  retryFailedStep,
  serializeJob,
  dropJob,
} from './src/jobs.js';
import {
  listUserAnalyses,
  getUserOriginalPaperPdf,
  deleteUserAnalysis,
  reportFilenameFor,
} from './src/history.js';
import {
  registerUser,
  authenticateUser,
  getSessionUser,
  destroySession,
  setSessionCookie,
  clearSessionCookie,
  requireAuthApi,
} from './src/auth.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxFileMB * 1024 * 1024, files: 1 },
  defParamCharset: 'utf8',
});

const indexFile = path.join(config.root, 'public', 'index.html');

// Backend-protected Analyzer page route: redirects unauthenticated visitors to /signin
app.get('/analyzer', async (req, res) => {
  const user = await getSessionUser(req, res);
  if (!user) {
    return res.redirect(302, '/signin?next=/analyzer');
  }
  res.sendFile(indexFile);
});

// Sign-in page route: redirects already-authenticated users straight to /analyzer
app.get('/signin', async (req, res) => {
  const user = await getSessionUser(req, res);
  if (user) {
    return res.redirect(302, '/analyzer');
  }
  res.sendFile(indexFile);
});

app.use(express.static(path.join(config.root, 'public'), { extensions: ['html'] }));
app.get('/vendor/cytoscape.min.js', (_req, res) =>
  res.sendFile(path.join(config.root, 'node_modules/cytoscape/dist/cytoscape.min.js')),
);

// Lightweight health endpoint for cloud load balancers & container readiness probes
app.get('/api/health', async (_req, res) => {
  const dbOk = await checkDatabaseHealth();
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'ok' : 'degraded',
    aiConfigured: hasGeminiKey(),
    database: dbOk ? 'connected' : 'disconnected',
  });
});

// Neutral configuration endpoint (does not display underlying model name in UI)
app.get('/api/config', async (req, res) => {
  res.json({
    aiConfigured: hasGeminiKey(),
    maxPapers: 1,
    maxFileMB: config.maxFileMB,
    minPassages: config.minPassages,
    user: await getSessionUser(req, res),
  });
});

// ---- Authentication Endpoints ---------------------------------------------------------------

app.get('/api/auth/me', async (req, res) => {
  res.json({ user: await getSessionUser(req, res) });
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const { user, token } = await registerUser(req.body || {});
    setSessionCookie(res, token, req);
    res.status(201).json({ user });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Registration failed.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { user, token } = await authenticateUser(req.body || {});
    setSessionCookie(res, token, req);
    res.json({ user });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Sign-in failed.' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    await destroySession(req);
  } catch (err) {
    console.error('[auth] Logout session cleanup error:', err.message);
  }
  clearSessionCookie(res, req);
  res.json({ ok: true });
});

// ---- Protected Single-Paper Analysis & Report Endpoints -------------------------------------

app.post('/api/jobs', requireAuthApi, (req, res) => {
  upload.single('paper')(req, res, (err) => {
    if (err) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? `The PDF must be ${config.maxFileMB} MB or smaller.`
          : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
            ? 'Please upload one research paper PDF per analysis.'
            : `Upload error: ${err.message}`;
      return res.status(400).json({ error: msg });
    }

    if (!req.file) return res.status(400).json({ error: 'Please select a research paper PDF to analyze.' });

    const job = createJob(req.file, req.user);
    if (job.paper.status === 'invalid') {
      const error = job.paper.error;
      dropJob(job.id);
      return res.status(400).json({ error });
    }

    startJob(job);
    res.status(202).json(serializeJob(job));
  });
});

app.get('/api/jobs/:id', requireAuthApi, async (req, res) => {
  try {
    const job = await resolveJobForUser(req.params.id, req.user);
    if (!job) {
      return res.status(404).json({ error: 'Analysis session not found.' });
    }
    const sinceRev = req.query.sinceRev !== undefined ? Number(req.query.sinceRev) : NaN;
    if (Number.isFinite(sinceRev) && job.state === 'running' && job.rev === sinceRev) {
      return res.json({ id: job.id, state: 'running', rev: job.rev, unchanged: true });
    }
    res.json(serializeJob(job));
  } catch (err) {
    console.error('[jobs] Failed to load job:', err.message);
    res.status(500).json({ error: 'Unable to load analysis details.' });
  }
});

app.post('/api/jobs/:id/retry', requireAuthApi, async (req, res) => {
  try {
    const job = await resolveJobForUser(req.params.id, req.user);
    if (!job) {
      return res.status(404).json({ error: 'Analysis session not found.' });
    }
    if (!retryFailedStep(job)) {
      return res.status(409).json({ error: 'Nothing is eligible for retry right now.' });
    }
    res.status(202).json(serializeJob(job));
  } catch (err) {
    console.error('[jobs] Failed to retry job:', err.message);
    res.status(500).json({ error: 'Unable to retry analysis right now.' });
  }
});

async function serveReportPdf(req, res) {
  try {
    const job = await resolveJobForUser(req.params.id, req.user, { includeReportBuffer: true });
    if (!job) {
      return res.status(404).json({ error: 'Analysis session not found.' });
    }
    if (job.state !== 'complete' || !job.reportPdfBuffer) {
      return res.status(409).json({
        error: 'PDF report is available once passage summarization and graph generation complete.',
      });
    }

    const outName = reportFilenameFor(job.paper.filename);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
    res.setHeader('Content-Length', String(job.reportPdfBuffer.length));
    res.send(job.reportPdfBuffer);
  } catch (err) {
    console.error('[report] Failed to serve report PDF:', err.message);
    res.status(500).json({ error: 'Unable to download PDF report.' });
  }
}

app.get('/api/jobs/:id/report.pdf', requireAuthApi, serveReportPdf);

// ---- Protected Per-User Research History Endpoints ------------------------------------------

app.get('/api/history', requireAuthApi, async (req, res) => {
  try {
    const items = await listUserAnalyses(req.user.id);
    res.json({ items });
  } catch (err) {
    console.error('[history] Failed to list user history:', err.message);
    res.status(500).json({ error: 'Unable to load your research history.' });
  }
});

app.get('/api/history/:id', requireAuthApi, async (req, res) => {
  try {
    const job = await resolveJobForUser(req.params.id, req.user);
    if (!job) {
      return res.status(404).json({ error: 'Saved analysis not found.' });
    }
    res.json(serializeJob(job));
  } catch (err) {
    console.error('[history] Failed to open saved analysis:', err.message);
    res.status(500).json({ error: 'Unable to open saved analysis.' });
  }
});

app.get('/api/history/:id/report.pdf', requireAuthApi, serveReportPdf);

app.get('/api/history/:id/paper.pdf', requireAuthApi, async (req, res) => {
  try {
    const paperFile = await getUserOriginalPaperPdf(req.params.id, req.user.id);
    if (!paperFile) {
      return res.status(404).json({ error: 'Uploaded research paper PDF not found.' });
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${paperFile.filename}"`);
    res.setHeader('Content-Length', String(paperFile.buffer.length));
    res.send(paperFile.buffer);
  } catch (err) {
    console.error('[history] Failed to serve original PDF:', err.message);
    res.status(500).json({ error: 'Unable to download original paper PDF.' });
  }
});

app.delete('/api/history/:id', requireAuthApi, async (req, res) => {
  try {
    const active = getJob(req.params.id);
    if (active && active.userId === req.user.id && active.state === 'running') {
      return res.status(409).json({ error: 'Cannot remove an analysis while it is actively running.' });
    }
    const deleted = await deleteUserAnalysis(req.params.id, req.user.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Saved analysis not found.' });
    }
    dropJob(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('[history] Failed to delete analysis:', err.message);
    res.status(500).json({ error: 'Unable to delete saved analysis.' });
  }
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));

async function startServer() {
  try {
    await initDatabase();
  } catch (err) {
    console.error(`Database initialization failed: ${err.message}`);
    process.exit(1);
  }

  const onReady = () => {
    const loc = config.isProduction ? `port ${config.port}` : `http://localhost:${config.port}`;
    const dbMode = getDatabaseBackendKind() === 'pg' ? 'PostgreSQL (DATABASE_URL)' : 'Local embedded PostgreSQL (.pgdata)';
    console.log(`ResearchLens server listening on ${loc}`);
    console.log(`Authentication & research history store ready via ${dbMode}`);
    console.log(
      hasGeminiKey()
        ? 'Summarization & graph service configured via environment'
        : 'GEMINI_API_KEY not set — configure environment variables to enable passage summarization and graph extraction.',
    );
  };

  const server = config.host
    ? app.listen(config.port, config.host, onReady)
    : app.listen(config.port, onReady);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(async () => {
      await closeDatabase().catch(() => {});
      process.exit(0);
    });
    server.closeAllConnections?.();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  if (process.env.SHUTDOWN_ON_STDIN_EOF === 'true') {
    process.stdin.resume();
    process.stdin.once('end', shutdown);
  }
}

startServer();
