// PostgreSQL connection & idempotent schema initialization for ResearchLens authentication and sessions.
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
    // Single-label internal container/Render private network hosts (e.g. `dpg-xxxx-a`) do not require TLS by default,
    // whereas external cloud Postgres domains (e.g. `*.render.com`, `*.neon.tech`, `*.supabase.co`) require TLS.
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

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id)`,
];

export async function initDatabase() {
  if (!initPromise) {
    initPromise = (async () => {
      await ensureClient();
      for (const stmt of SCHEMA_STATEMENTS) {
        await dbQuery(stmt);
      }
      await dbQuery('DELETE FROM user_sessions WHERE expires_at <= NOW()');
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
