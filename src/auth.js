// Secure PostgreSQL-backed authentication & persistent session management using Node's built-in
// scrypt KDF, timingSafeEqual, consistent Unicode/email normalization, SHA-256 hashed session tokens,
// sliding session renewal, and HttpOnly cookies.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { dbQuery } from './db.js';

const scryptAsync = promisify(crypto.scrypt);

const SESSION_COOKIE = 'rl_session';
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 5 * 60 * 1000;

let lastPruneAt = 0;

function getSessionTtlMs() {
  const override = Number(process.env.SESSION_TTL_MS);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_SESSION_TTL_MS;
}

export function normalizeEmail(email) {
  return String(email || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase();
}

function normalizePassword(password) {
  return String(password ?? '').normalize('NFC');
}

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

async function hashPassword(password, saltHex) {
  const derived = await scryptAsync(password, Buffer.from(saltHex, 'hex'), 64);
  return derived.toString('hex');
}

function validateEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function parseCookies(cookieHeader) {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      try {
        out[k] = decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        out[k] = part.slice(idx + 1).trim();
      }
    }
  }
  return out;
}

function isSecureRequest(req) {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  if (req?.secure) return true;
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function setSessionCookie(res, token, req = null) {
  const maxAgeSec = Math.max(1, Math.floor(getSessionTtlMs() / 1000));
  const secureFlag = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secureFlag}`,
  );
}

export function clearSessionCookie(res, req = null) {
  const secureFlag = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`);
}

function pruneExpiredSessionsInBackground() {
  const now = Date.now();
  if (now - lastPruneAt < PRUNE_INTERVAL_MS) return;
  lastPruneAt = now;
  dbQuery('DELETE FROM user_sessions WHERE expires_at <= NOW()').catch(() => {
    /* non-fatal background cleanup */
  });
}

export async function getSessionUser(req, res = null) {
  const cookies = parseCookies(req?.headers?.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;

  const tokenHash = hashToken(token);
  const result = await dbQuery(
    `SELECT u.id, u.email, u.name, s.expires_at
     FROM user_sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()
     LIMIT 1`,
    [tokenHash],
  );

  const row = result.rows?.[0];
  if (!row) {
    await dbQuery('DELETE FROM user_sessions WHERE token_hash = $1 AND expires_at <= NOW()', [tokenHash]).catch(() => {});
    return null;
  }

  // Sliding session renewal when less than half of the TTL remains
  const ttlMs = getSessionTtlMs();
  const expiresMs = new Date(row.expires_at).getTime();
  if (Number.isFinite(expiresMs) && expiresMs - Date.now() < ttlMs / 2) {
    const renewedExpiresAt = new Date(Date.now() + ttlMs).toISOString();
    await dbQuery('UPDATE user_sessions SET expires_at = $2 WHERE token_hash = $1', [tokenHash, renewedExpiresAt]).catch(
      () => {},
    );
    if (res && !res.headersSent) {
      setSessionCookie(res, token, req);
    }
  }

  pruneExpiredSessionsInBackground();
  return { id: row.id, email: row.email, name: row.name };
}

export async function destroySession(req) {
  const cookies = parseCookies(req?.headers?.cookie);
  const token = cookies[SESSION_COOKIE];
  if (token) {
    await dbQuery('DELETE FROM user_sessions WHERE token_hash = $1', [hashToken(token)]);
  }
}

export async function requireAuthApi(req, res, next) {
  try {
    const user = await getSessionUser(req, res);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required. Please sign in to access ResearchLens Analyzer.' });
    }
    req.user = user;
    next();
  } catch (err) {
    console.error('[auth] Session lookup failed:', err.message);
    return res.status(500).json({ error: 'Authentication service temporarily unavailable.' });
  }
}

async function createSessionForUser(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + getSessionTtlMs()).toISOString();
  await dbQuery(
    `INSERT INTO user_sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, $3)`,
    [hashToken(token), userId, expiresAt],
  );
  pruneExpiredSessionsInBackground();
  return token;
}

export async function registerUser({ email, password, name }) {
  const cleanEmail = normalizeEmail(email);
  const cleanName = (String(name || '').normalize('NFKC').trim() || cleanEmail.split('@')[0]).slice(0, 60);
  const rawPassword = normalizePassword(password);

  if (!cleanEmail) {
    throw Object.assign(new Error('Please enter your email address.'), { status: 400 });
  }
  if (!validateEmail(cleanEmail)) {
    throw Object.assign(new Error('Please enter a valid email address.'), { status: 400 });
  }
  if (!rawPassword) {
    throw Object.assign(new Error('Please enter a password to create your account.'), { status: 400 });
  }
  if (rawPassword.length < 8) {
    throw Object.assign(new Error('Password must be at least 8 characters long.'), { status: 400 });
  }
  if (rawPassword.length > 128) {
    throw Object.assign(new Error('Password must be 128 characters or fewer.'), { status: 400 });
  }

  // Never overwrite or recreate an existing user account
  const existing = await dbQuery('SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1', [cleanEmail]);
  if (existing.rows?.length > 0) {
    throw Object.assign(new Error('An account with this email already exists. Please sign in.'), { status: 409 });
  }

  const id = crypto.randomUUID();
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = await hashPassword(rawPassword, salt);

  try {
    await dbQuery(
      `INSERT INTO users (id, email, name, salt, password_hash)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, cleanEmail, cleanName, salt, passwordHash],
    );
  } catch (err) {
    if (err?.code === '23505') {
      throw Object.assign(new Error('An account with this email already exists. Please sign in.'), { status: 409 });
    }
    throw err;
  }

  const token = await createSessionForUser(id);
  return { user: { id, email: cleanEmail, name: cleanName }, token };
}

export async function authenticateUser({ email, password }) {
  const cleanEmail = normalizeEmail(email);
  const rawPassword = normalizePassword(password);

  if (!cleanEmail || !validateEmail(cleanEmail)) {
    throw Object.assign(new Error('Please enter a valid email address.'), { status: 400 });
  }
  if (!rawPassword) {
    throw Object.assign(new Error('Please enter your password.'), { status: 400 });
  }

  const result = await dbQuery(
    `SELECT id, email, name, salt, password_hash
     FROM users
     WHERE LOWER(email) = $1
     LIMIT 1`,
    [cleanEmail],
  );

  const user = result.rows?.[0];
  if (!user) {
    throw Object.assign(new Error('Invalid email or password.'), { status: 401 });
  }

  const candidateHash = await hashPassword(rawPassword, user.salt);
  const expectedBuf = Buffer.from(user.password_hash, 'hex');
  const actualBuf = Buffer.from(candidateHash, 'hex');

  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw Object.assign(new Error('Invalid email or password.'), { status: 401 });
  }

  const token = await createSessionForUser(user.id);
  return { user: { id: user.id, email: user.email, name: user.name }, token };
}
