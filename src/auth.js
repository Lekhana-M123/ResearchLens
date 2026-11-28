// Secure backend session authentication using Node's built-in scrypt KDF, timingSafeEqual,
// persistent hashed session tokens, and HttpOnly cookies.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.js';

const scryptAsync = promisify(crypto.scrypt);

const USERS_FILE = path.join(config.cacheDir, 'auth-users.json');
const SESSIONS_FILE = path.join(config.cacheDir, 'auth-sessions.json');
const SESSION_COOKIE = 'rl_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let usersCache = null;
let sessionsMap = null; // tokenHash -> { email, name, expiresAt }

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

function loadSessionsSync() {
  if (sessionsMap) return sessionsMap;
  sessionsMap = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    const now = Date.now();
    for (const item of Array.isArray(raw) ? raw : []) {
      if (item?.tokenHash && item?.expiresAt > now) {
        sessionsMap.set(item.tokenHash, {
          email: item.email,
          name: item.name,
          expiresAt: item.expiresAt,
        });
      }
    }
  } catch {
    /* fresh session store */
  }
  return sessionsMap;
}

async function persistSessions() {
  const store = loadSessionsSync();
  const now = Date.now();
  const list = [];
  for (const [tokenHash, s] of store.entries()) {
    if (s.expiresAt > now) list.push({ tokenHash, ...s });
    else store.delete(tokenHash);
  }
  try {
    await fsPromises.mkdir(path.dirname(SESSIONS_FILE), { recursive: true });
    await fsPromises.writeFile(SESSIONS_FILE, JSON.stringify(list, null, 2));
  } catch {
    /* non-fatal */
  }
}

async function loadUsers() {
  if (usersCache) return usersCache;
  try {
    const raw = JSON.parse(await fsPromises.readFile(USERS_FILE, 'utf8'));
    usersCache = Array.isArray(raw) ? raw : [];
  } catch {
    usersCache = [];
  }
  return usersCache;
}

async function saveUsers(users) {
  usersCache = users;
  await fsPromises.mkdir(path.dirname(USERS_FILE), { recursive: true });
  await fsPromises.writeFile(USERS_FILE, JSON.stringify(users, null, 2));
}

async function hashPassword(password, saltHex) {
  const derived = await scryptAsync(password, Buffer.from(saltHex, 'hex'), 64);
  return derived.toString('hex');
}

function validateEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function parseCookies(cookieHeader) {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      out[k] = v;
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
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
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

export function getSessionUser(req) {
  const store = loadSessionsSync();
  const cookies = parseCookies(req.headers?.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const key = hashToken(token);
  const session = store.get(key);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    store.delete(key);
    return null;
  }
  return { email: session.email, name: session.name };
}

export async function destroySession(req) {
  const store = loadSessionsSync();
  const cookies = parseCookies(req.headers?.cookie);
  const token = cookies[SESSION_COOKIE];
  if (token) {
    store.delete(hashToken(token));
    await persistSessions();
  }
}

export function requireAuthApi(req, res, next) {
  const user = getSessionUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in to access ResearchLens Analyzer.' });
  }
  req.user = user;
  next();
}

async function createSessionForUser(user) {
  const store = loadSessionsSync();
  const token = crypto.randomBytes(32).toString('hex');
  store.set(hashToken(token), {
    email: user.email,
    name: user.name,
    expiresAt: Date.now() + SESSION_TTL_MS,
  });
  await persistSessions();
  return token;
}

export async function registerUser({ email, password, name }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(name || '').trim() || cleanEmail.split('@')[0];
  const rawPassword = String(password || '');

  if (!validateEmail(cleanEmail)) {
    throw Object.assign(new Error('Please enter a valid email address.'), { status: 400 });
  }
  if (rawPassword.length < 8) {
    throw Object.assign(new Error('Password must be at least 8 characters long.'), { status: 400 });
  }
  if (rawPassword.length > 128) {
    throw Object.assign(new Error('Password must be 128 characters or fewer.'), { status: 400 });
  }

  const users = await loadUsers();
  if (users.some((u) => u.email === cleanEmail)) {
    throw Object.assign(new Error('An account with this email already exists. Please sign in.'), { status: 409 });
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = await hashPassword(rawPassword, salt);
  const user = {
    id: crypto.randomUUID(),
    email: cleanEmail,
    name: cleanName.slice(0, 60),
    salt,
    passwordHash,
    createdAt: new Date().toISOString(),
  };

  users.push(user);
  await saveUsers(users);
  const token = await createSessionForUser(user);
  return { user: { email: user.email, name: user.name }, token };
}

export async function authenticateUser({ email, password }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rawPassword = String(password || '');

  if (!validateEmail(cleanEmail)) {
    throw Object.assign(new Error('Please enter a valid email address.'), { status: 400 });
  }
  if (!rawPassword) {
    throw Object.assign(new Error('Please enter your password.'), { status: 400 });
  }

  const users = await loadUsers();
  const user = users.find((u) => u.email === cleanEmail);
  if (!user) {
    throw Object.assign(new Error('Invalid email or password.'), { status: 401 });
  }

  const candidateHash = await hashPassword(rawPassword, user.salt);
  const expectedBuf = Buffer.from(user.passwordHash, 'hex');
  const actualBuf = Buffer.from(candidateHash, 'hex');

  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw Object.assign(new Error('Invalid email or password.'), { status: 401 });
  }

  const token = await createSessionForUser(user);
  return { user: { email: user.email, name: user.name }, token };
}
