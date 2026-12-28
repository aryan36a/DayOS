import crypto from 'node:crypto';
import { getSetting, queryGet, runSql, seedUserDefaults } from './db.mjs';

const COOKIE_NAME = 'dayos_session';
const ADMIN_VIEW_COOKIE = 'dayos_admin_view';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const ADMIN_VIEW_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const USER_CACHE_TTL_MS = 5000;

let cachedUsersExist = null;
let cachedSessionSecret = null;
const userAuthCache = new Map();

export function invalidateUsersExistCache() {
  cachedUsersExist = null;
}

export function invalidateUserAuthCache(userId) {
  if (userId !== undefined && userId !== null) {
    userAuthCache.delete(Number(userId));
  } else {
    userAuthCache.clear();
  }
}

// Sliding-window brute-force protection for login/register
const authAttempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS_PER_KEY = 10;
const MAX_ATTEMPTS_PER_IP = 30;

export function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function pruneWindow(arr, now) {
  return arr.filter((t) => now - t < WINDOW_MS);
}

export function checkRateLimit(key, ip) {
  const now = Date.now();
  const keyHits = pruneWindow(authAttempts.get(key) || [], now);
  const ipHits = pruneWindow(authAttempts.get(`ip:${ip}`) || [], now);
  authAttempts.set(key, keyHits);
  authAttempts.set(`ip:${ip}`, ipHits);

  if (keyHits.length >= MAX_ATTEMPTS_PER_KEY || ipHits.length >= MAX_ATTEMPTS_PER_IP) {
    const oldest = Math.min(
      keyHits[0] ?? now,
      ipHits[0] ?? now
    );
    const retryAfterSec = Math.max(1, Math.ceil((WINDOW_MS - (now - oldest)) / 1000));
    return { limited: true, retryAfterSec };
  }
  return { limited: false, retryAfterSec: 0 };
}

export function recordRateLimitHit(key, ip) {
  const now = Date.now();
  const keyHits = pruneWindow(authAttempts.get(key) || [], now);
  const ipHits = pruneWindow(authAttempts.get(`ip:${ip}`) || [], now);
  keyHits.push(now);
  ipHits.push(now);
  authAttempts.set(key, keyHits);
  authAttempts.set(`ip:${ip}`, ipHits);
}

export function clearRateLimitKey(key) {
  authAttempts.delete(key);
}

export function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

export function isValidUsername(username) {
  return /^[a-z0-9._-]{3,32}$/.test(username);
}

export function isAuthDisabled() {
  return process.env.AUTH_DISABLED === 'true' && process.env.NODE_ENV !== 'production';
}

export async function hasAnyUsers() {
  if (cachedUsersExist === true) return true;
  const row = await queryGet('SELECT COUNT(*) as c FROM users');
  const exists = (row?.c || 0) > 0;
  if (exists) cachedUsersExist = true;
  return exists;
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPasswordHash(password, storedHash, storedSalt) {
  if (!storedHash || !storedSalt) return false;
  try {
    const { hash } = hashPassword(String(password), storedSalt);
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(storedHash, 'hex'));
  } catch {
    return false;
  }
}

async function getSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (cachedSessionSecret) return cachedSessionSecret;
  const fromDb = await getSetting('session_secret');
  if (fromDb) {
    cachedSessionSecret = fromDb;
    return fromDb;
  }
  return 'fallback-dev-secret';
}

async function signTokenPayload(data) {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', await getSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

async function verifyTokenPayload(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', await getSecret())
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof decoded?.exp !== 'number' || decoded.exp <= Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

export async function createSessionToken(user, remember = true) {
  const exp = Date.now() + (remember ? SESSION_TTL_MS : 24 * 60 * 60 * 1000);
  const token = await signTokenPayload({
    uid: user.id,
    tv: user.token_version ?? 1,
    exp,
    nonce: crypto.randomBytes(8).toString('hex'),
  });
  return { token, maxAgeMs: remember ? SESSION_TTL_MS : undefined };
}

export async function verifySessionAndLoadUser(token) {
  const decoded = await verifyTokenPayload(token);
  if (!decoded || typeof decoded.uid !== 'number') return null;

  const now = Date.now();
  const cached = userAuthCache.get(decoded.uid);
  let user;
  if (cached && cached.expiresAt > now) {
    user = cached.user;
  } else {
    user = await queryGet(
      'SELECT id, username, display_name, role, status, token_version FROM users WHERE id = ?',
      [decoded.uid]
    );
    if (user) {
      userAuthCache.set(decoded.uid, { user, expiresAt: now + USER_CACHE_TTL_MS });
    } else {
      userAuthCache.delete(decoded.uid);
    }
  }
  if (!user || user.status !== 'approved' || user.token_version !== decoded.tv) {
    return null;
  }

  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    status: user.status,
  };
}

export async function createAdminViewToken(adminUserId, targetUserId, readOnly = true) {
  const iat = Date.now();
  const exp = iat + ADMIN_VIEW_TTL_MS;
  return signTokenPayload({
    aid: Number(adminUserId),
    tid: Number(targetUserId),
    ro: readOnly !== false,
    iat,
    exp,
    nonce: crypto.randomBytes(8).toString('hex'),
  });
}

export async function verifyAdminViewToken(token, adminUserId) {
  const decoded = await verifyTokenPayload(token);
  if (
    !decoded ||
    typeof decoded.aid !== 'number' ||
    typeof decoded.tid !== 'number' ||
    Number(decoded.aid) !== Number(adminUserId) ||
    Number(decoded.tid) === Number(adminUserId)
  ) {
    return null;
  }

  const target = await queryGet(
    'SELECT id, username, display_name, role, status FROM users WHERE id = ?',
    [decoded.tid]
  );
  if (!target) return null;

  return {
    active: true,
    readOnly: decoded.ro !== false,
    startedAt: new Date(typeof decoded.iat === 'number' ? decoded.iat : Date.now()).toISOString(),
    targetUser: {
      id: target.id,
      username: target.username,
      displayName: target.display_name,
      role: target.role,
      status: target.status,
    },
  };
}

export function setSessionCookie(res, token, maxAgeMs) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE === 'true',
    path: '/',
    ...(maxAgeMs ? { maxAge: maxAgeMs } : {}),
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

export function setAdminViewCookie(res, token) {
  res.cookie(ADMIN_VIEW_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE === 'true',
    path: '/',
    maxAge: ADMIN_VIEW_TTL_MS,
  });
}

export function clearAdminViewCookie(res) {
  res.clearCookie(ADMIN_VIEW_COOKIE, { path: '/' });
}

export async function resolveRequestAuth(req, res = null) {
  let actor = null;
  let setupRequired = false;

  if (isAuthDisabled()) {
    let devUser = await queryGet(
      "SELECT id, username, display_name, role, status FROM users WHERE status = 'approved' ORDER BY id ASC LIMIT 1"
    );
    if (!devUser) {
      const now = new Date().toISOString();
      const { hash, salt } = hashPassword('dev-only-pass');
      await runSql(
        `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, password_salt, role, status, token_version, created_at, approved_at)
         VALUES (1, 'admin', 'Admin', ?, ?, 'admin', 'approved', 1, ?, ?)`,
        [hash, salt, now, now]
      );
      await seedUserDefaults(1, 'Admin');
      devUser = await queryGet(
        'SELECT id, username, display_name, role, status FROM users WHERE id = 1'
      );
    }
    actor = {
      id: devUser.id,
      username: devUser.username,
      displayName: devUser.display_name,
      role: devUser.role,
      status: devUser.status,
    };
  } else {
    const usersExist = await hasAnyUsers();
    setupRequired = !usersExist;
    if (usersExist) {
      const token = req.cookies?.[COOKIE_NAME];
      actor = await verifySessionAndLoadUser(token);
    }
  }

  if (!actor) {
    return { setupRequired, actor: null, user: null, impersonating: null };
  }

  let impersonating = null;
  const viewToken = req.cookies?.[ADMIN_VIEW_COOKIE];
  if (viewToken && actor.role === 'admin' && actor.status === 'approved') {
    impersonating = await verifyAdminViewToken(viewToken, actor.id);
    if (!impersonating && res) {
      clearAdminViewCookie(res);
    }
  } else if (viewToken && res) {
    clearAdminViewCookie(res);
  }

  return {
    setupRequired: false,
    actor,
    user: impersonating ? impersonating.targetUser : actor,
    impersonating,
  };
}

export async function requireAuth(req, res, next) {
  try {
    const auth = await resolveRequestAuth(req, res);
    if (auth.setupRequired) {
      return res.status(401).json({ error: 'Setup required', setupRequired: true });
    }
    if (!auth.actor || !auth.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    req.actorUser = auth.actor;
    req.user = auth.user;
    req.impersonating = auth.impersonating;
    req.isImpersonating = Boolean(auth.impersonating?.active);
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdmin(req, res, next) {
  const actor = req.actorUser || req.user;
  if (!actor || actor.role !== 'admin' || actor.status !== 'approved') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}
