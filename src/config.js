// Central configuration for ResearchLens (A13):
// Single-paper passage extraction (10+ meaningful passages), individual summarization,
// and simplified evidence-grounded research knowledge graph.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envMtimes = new Map();

export function reloadEnv() {
  for (const name of ['.env', '.env.txt']) {
    const p = path.join(ROOT, name);
    try {
      const stat = fs.statSync(p);
      if (envMtimes.get(p) !== stat.mtimeMs) {
        envMtimes.set(p, stat.mtimeMs);
        process.loadEnvFile(p);
      }
    } catch {
      /* file absent or unreadable */
    }
  }
}

reloadEnv();

const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

export const config = {
  root: ROOT,
  port: int(process.env.PORT, 3000),
  host: (process.env.HOST || '').trim(),
  isProduction: process.env.NODE_ENV === 'production',
  get geminiApiKey() {
    reloadEnv();
    return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim().replace(/^['"]|['"]$/g, '');
  },
  get geminiModel() {
    reloadEnv();
    return (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim().replace(/^['"]|['"]$/g, '');
  },
  get databaseUrl() {
    reloadEnv();
    return (process.env.DATABASE_URL || '').trim().replace(/^['"]|['"]$/g, '');
  },
  get databaseSsl() {
    reloadEnv();
    return (process.env.DATABASE_SSL || '').trim().toLowerCase();
  },
  maxPapers: 1,
  maxFileMB: int(process.env.MAX_FILE_MB, 25),
  minPassages: int(process.env.MIN_PASSAGES, 10),
  maxPassages: int(process.env.MAX_PASSAGES, 12),
  // 6 passages per batch x 2 concurrent workers stays within Free-tier burst limits while parallelizing summaries
  get passageBatchSize() {
    return int(process.env.PASSAGE_BATCH_SIZE, 6);
  },
  get batchConcurrency() {
    return int(process.env.BATCH_CONCURRENCY, 2);
  },
  get pdfPageConcurrency() {
    return int(process.env.PDF_PAGE_CONCURRENCY, 6);
  },
  get requestTimeoutMs() {
    return int(process.env.GEMINI_TIMEOUT_MS, 28000);
  },
  useAiCache: process.env.USE_AI_CACHE === 'true',
  cacheDir: process.env.DATA_DIR
    ? path.resolve(ROOT, process.env.DATA_DIR.trim())
    : path.join(ROOT, '.cache'),
  localPgDir: path.join(ROOT, '.pgdata'),
};

export const hasGeminiKey = () => Boolean(config.geminiApiKey);
