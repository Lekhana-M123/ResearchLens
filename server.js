// ResearchLens – A13 Server:
// "Summarize 10 or more texts extracted from paper and present them in a knowledge graph.
//  Simplify the knowledge graph to contain only the most relevant information."
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { config, hasGeminiKey } from './src/config.js';
import { createJob, startJob, getJob, retryFailedStep, serializeJob, dropJob } from './src/jobs.js';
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
app.get('/analyzer', (req, res) => {
  if (!getSessionUser(req)) {
    return res.redirect(302, '/signin?next=/analyzer');
  }
  res.sendFile(indexFile);
});

// Sign-in page route: redirects already-authenticated users straight to /analyzer
app.get('/signin', (req, res) => {
  if (getSessionUser(req)) {
    return res.redirect(302, '/analyzer');
  }
  res.sendFile(indexFile);
});

app.use(express.static(path.join(config.root, 'public'), { extensions: ['html'] }));
app.get('/vendor/cytoscape.min.js', (_req, res) =>
  res.sendFile(path.join(config.root, 'node_modules/cytoscape/dist/cytoscape.min.js')),
);

// Lightweight health endpoint for cloud load balancers & container readiness probes
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    aiConfigured: hasGeminiKey(),
  });
});

// Neutral configuration endpoint (does not display underlying model name in UI)
app.get('/api/config', (req, res) => {
  res.json({
    aiConfigured: hasGeminiKey(),
    maxPapers: 1,
    maxFileMB: config.maxFileMB,
    minPassages: config.minPassages,
    user: getSessionUser(req),
  });
});

// ---- Authentication Endpoints ---------------------------------------------------------------

app.get('/api/auth/me', (req, res) => {
  res.json({ user: getSessionUser(req) });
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
  await destroySession(req);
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

    const job = createJob(req.file, req.user.email);
    if (job.paper.status === 'invalid') {
      const error = job.paper.error;
      dropJob(job.id);
      return res.status(400).json({ error });
    }

    startJob(job);
    res.status(202).json(serializeJob(job));
  });
});

app.get('/api/jobs/:id', requireAuthApi, (req, res) => {
  const job = getJob(req.params.id);
  if (!job || (job.ownerEmail && job.ownerEmail !== req.user.email)) {
    return res.status(404).json({ error: 'Analysis session expired or not found. Please re-upload your PDF.' });
  }
  res.json(serializeJob(job));
});

app.post('/api/jobs/:id/retry', requireAuthApi, (req, res) => {
  const job = getJob(req.params.id);
  if (!job || (job.ownerEmail && job.ownerEmail !== req.user.email)) {
    return res.status(404).json({ error: 'Analysis session expired or not found. Please re-upload your PDF.' });
  }
  if (!retryFailedStep(job)) return res.status(409).json({ error: 'Nothing is eligible for retry right now.' });
  res.status(202).json(serializeJob(job));
});

app.get('/api/jobs/:id/report.pdf', requireAuthApi, (req, res) => {
  const job = getJob(req.params.id);
  if (!job || (job.ownerEmail && job.ownerEmail !== req.user.email)) {
    return res.status(404).json({ error: 'Analysis session expired or not found.' });
  }
  if (job.state !== 'complete' || !job.reportPdfBuffer) {
    return res.status(409).json({ error: 'PDF report is available once passage summarization and graph generation complete.' });
  }

  const baseSlug = String(job.paper.filename || 'paper')
    .replace(/\.pdf$/i, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'research-paper';

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${baseSlug}-researchlens-report.pdf"`);
  res.setHeader('Content-Length', String(job.reportPdfBuffer.length));
  res.send(job.reportPdfBuffer);
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));

const onReady = () => {
  const loc = config.isProduction ? `port ${config.port}` : `http://localhost:${config.port}`;
  console.log(`ResearchLens server listening on ${loc}`);
  console.log(
    hasGeminiKey()
      ? 'Summarization & graph service configured via environment'
      : 'GEMINI_API_KEY not set — configure environment variables to enable passage summarization and graph extraction.',
  );
};

if (config.host) {
  app.listen(config.port, config.host, onReady);
} else {
  app.listen(config.port, onReady);
}
