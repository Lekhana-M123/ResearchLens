// PostgreSQL connection, transaction helper & versioned idempotent migrations for ResearchLens.
// Connects via `DATABASE_URL` (`pg.Pool`) in production and whenever a PostgreSQL URL is configured.
// In local development (`NODE_ENV !== 'production'`) when `DATABASE_URL` is omitted (or in isolated test runs
// using `pglite://...`), uses an embedded PostgreSQL engine (`@electric-sql/pglite`) executing identical SQL.
import fs from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.js';

const { Pool } = pg;

let pgPool = null;
let pgliteClient = null;
let backendKind = null; // 'pg' | 'pglite'
let initPromise = null;

function resolveSslConfig(connectionString, sslEnv) {
  if (sslEnv === 'true' || sslEnv === '1' || sslEnv === 'require') {
    return { rejectUnauthorized: false };
  }
  if (sslEnv === 'false' || sslEnv === '0' || sslEnv === 'disable') {
    return false;
  }

  try {
    const parsed = new URL(connectionString);
    const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    if (sslMode === 'disable') return false;
    if (sslMode === 'require' || sslMode === 'verify-ca' || sslMode === 'verify-full' || sslMode === 'prefer') {
      return { rejectUnauthorized: false };
    }

    const host = (parsed.hostname || '').toLowerCase();
    if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return false;
    }
    // Single-label internal private network hosts (e.g. Render internal `dpg-xxxx-a`) do not require TLS by default,
    // whereas external cloud Postgres domains (`*.render.com`, `*.neon.tech`, `*.supabase.co`) require TLS.
    if (!host.includes('.')) {
      return false;
    }
    return { rejectUnauthorized: false };
  } catch {
    return false;
  }
}

async function ensureClient() {
  if (pgPool || pgliteClient) return;

  const rawUrl = config.databaseUrl;
  const isPostgresUrl = /^postgres(?:ql)?:\/\//i.test(rawUrl);
  const isPgliteUrl = /^pglite:\/\//i.test(rawUrl);
  const allowTestPglite = process.env.ALLOW_PGLITE_TEST === 'true';

  if (isPostgresUrl) {
    const ssl = resolveSslConfig(rawUrl, config.databaseSsl);
    pgPool = new Pool({
      connectionString: rawUrl,
      ssl,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });
    pgPool.on('error', (err) => {
      console.error('[db] Unexpected idle PostgreSQL client error:', err.message);
    });
    backendKind = 'pg';
    return;
  }

  if (config.isProduction && !(isPgliteUrl && allowTestPglite)) {
    throw new Error(
      'DATABASE_URL environment variable is required in production (expected postgresql://...). Configure a PostgreSQL database before starting ResearchLens.',
    );
  }

  let dataDir = config.localPgDir;
  if (isPgliteUrl) {
    const target = rawUrl.slice('pglite://'.length);
    dataDir = target === 'memory' || target === ':memory:' ? undefined : target;
  }

  if (dataDir) {
    await fs.mkdir(dataDir, { recursive: true });
  }

  const { PGlite } = await import('@electric-sql/pglite');
  pgliteClient = dataDir ? new PGlite(dataDir) : new PGlite();
  await pgliteClient.waitReady;
  backendKind = 'pglite';
}

export async function dbQuery(sql, params = []) {
  await ensureClient();
  if (pgPool) {
    return pgPool.query(sql, params);
  }
  return pgliteClient.query(sql, params);
}

export async function withTransaction(fn) {
  await ensureClient();
  if (pgPool) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn((sql, params = []) => client.query(sql, params));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  return pgliteClient.transaction(async (tx) => fn((sql, params = []) => tx.query(sql, params)));
}

const MIGRATIONS = [
  {
    version: 1,
    name: '001_users_and_sessions',
    statements: [
      `CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email))`,
      `CREATE TABLE IF NOT EXISTS user_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id)`,
    ],
  },
  {
    version: 2,
    name: '002_research_papers_analyses_and_reports',
    statements: [
      `CREATE TABLE IF NOT EXISTS research_papers (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        original_filename TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        sha256_hash TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        page_count INTEGER NOT NULL DEFAULT 0,
        readable_pages INTEGER NOT NULL DEFAULT 0,
        unreadable_pages JSONB NOT NULL DEFAULT '[]'::jsonb,
        word_count INTEGER NOT NULL DEFAULT 0,
        pdf_bytes BYTEA,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_research_papers_user_created ON research_papers(user_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS paper_analyses (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        paper_id UUID NOT NULL REFERENCES research_papers(id) ON DELETE CASCADE,
        state TEXT NOT NULL,
        paper_status TEXT NOT NULL DEFAULT 'queued',
        permanent_error BOOLEAN NOT NULL DEFAULT FALSE,
        error_message TEXT NOT NULL DEFAULT '',
        total_candidate_passages INTEGER NOT NULL DEFAULT 0,
        fewer_than_ten_note TEXT NOT NULL DEFAULT '',
        stages JSONB NOT NULL DEFAULT '{}'::jsonb,
        timings JSONB NOT NULL DEFAULT '{}'::jsonb,
        raw_graph JSONB,
        graph_stats JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_paper_analyses_user_created ON paper_analyses(user_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_paper_analyses_paper_id ON paper_analyses(paper_id)`,
      `CREATE TABLE IF NOT EXISTS analysis_passages (
        analysis_id UUID NOT NULL REFERENCES paper_analyses(id) ON DELETE CASCADE,
        passage_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        page_number INTEGER NOT NULL,
        section TEXT NOT NULL,
        word_count INTEGER NOT NULL,
        passage_text TEXT NOT NULL,
        formatting_warning TEXT NOT NULL DEFAULT '',
        focus_aspect TEXT NOT NULL DEFAULT '',
        summary_text TEXT,
        PRIMARY KEY (analysis_id, passage_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_analysis_passages_ordinal ON analysis_passages(analysis_id, ordinal)`,
      `CREATE TABLE IF NOT EXISTS analysis_concepts (
        analysis_id UUID NOT NULL REFERENCES paper_analyses(id) ON DELETE CASCADE,
        concept_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        label TEXT NOT NULL,
        category TEXT NOT NULL,
        category_label TEXT NOT NULL,
        explanation TEXT NOT NULL,
        weight INTEGER NOT NULL DEFAULT 1,
        recurrent BOOLEAN NOT NULL DEFAULT FALSE,
        passage_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        pages JSONB NOT NULL DEFAULT '[]'::jsonb,
        sources JSONB NOT NULL DEFAULT '[]'::jsonb,
        PRIMARY KEY (analysis_id, concept_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_analysis_concepts_ordinal ON analysis_concepts(analysis_id, ordinal)`,
      `CREATE TABLE IF NOT EXISTS analysis_relationships (
        analysis_id UUID NOT NULL REFERENCES paper_analyses(id) ON DELETE CASCADE,
        edge_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        source_concept_id TEXT NOT NULL,
        target_concept_id TEXT NOT NULL,
        source_label TEXT NOT NULL,
        target_label TEXT NOT NULL,
        relation TEXT NOT NULL,
        relation_label TEXT NOT NULL,
        explanation TEXT NOT NULL,
        weight INTEGER NOT NULL DEFAULT 1,
        passage_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        pages JSONB NOT NULL DEFAULT '[]'::jsonb,
        evidence_sources JSONB NOT NULL DEFAULT '[]'::jsonb,
        PRIMARY KEY (analysis_id, edge_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_analysis_relationships_ordinal ON analysis_relationships(analysis_id, ordinal)`,
      `CREATE TABLE IF NOT EXISTS analysis_reports (
        analysis_id UUID PRIMARY KEY REFERENCES paper_analyses(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        report_bytes BYTEA NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
    ],
  },
];

async function recoverInterruptedAnalyses() {
  // Any analysis left in 'running' state from an interrupted prior server process is transitioned safely
  await dbQuery(
    `UPDATE paper_analyses a
     SET state = 'ai_incomplete',
         permanent_error = FALSE,
         error_message = 'Server restarted before analysis completed — click Retry Failed Step to resume.',
         updated_at = NOW()
     WHERE a.state = 'running'
       AND EXISTS (SELECT 1 FROM analysis_passages p WHERE p.analysis_id = a.id)`,
  );

  await dbQuery(
    `UPDATE paper_analyses a
     SET state = 'failed',
         permanent_error = TRUE,
         error_message = 'Server restarted during initial PDF extraction. Please upload the PDF again.',
         updated_at = NOW()
     WHERE a.state = 'running'
       AND NOT EXISTS (SELECT 1 FROM analysis_passages p WHERE p.analysis_id = a.id)`,
  );
}

export async function initDatabase() {
  if (!initPromise) {
    initPromise = (async () => {
      await ensureClient();
      await dbQuery(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
      );

      const appliedRes = await dbQuery('SELECT version FROM schema_migrations');
      const applied = new Set((appliedRes.rows || []).map((r) => Number(r.version)));

      for (const m of MIGRATIONS) {
        if (applied.has(m.version)) continue;
        await withTransaction(async (q) => {
          for (const stmt of m.statements) {
            await q(stmt);
          }
          await q('INSERT INTO schema_migrations (version, name) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING', [
            m.version,
            m.name,
          ]);
        });
      }

      // Ensure idempotent table presence even if migrations were recorded earlier
      for (const m of MIGRATIONS) {
        for (const stmt of m.statements) {
          await dbQuery(stmt);
        }
      }

      await dbQuery('DELETE FROM user_sessions WHERE expires_at <= NOW()');
      await recoverInterruptedAnalyses();
      return { backend: backendKind };
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function checkDatabaseHealth() {
  try {
    await dbQuery('SELECT 1 AS ok');
    return true;
  } catch {
    return false;
  }
}

export function getDatabaseBackendKind() {
  return backendKind;
}

export async function closeDatabase() {
  initPromise = null;
  if (pgPool) {
    const p = pgPool;
    pgPool = null;
    backendKind = null;
    await p.end();
  }
  if (pgliteClient) {
    const c = pgliteClient;
    pgliteClient = null;
    backendKind = null;
    await c.close();
  }
}
