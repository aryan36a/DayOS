import crypto from 'node:crypto';
import { getSetting, setSetting } from './db.mjs';

const COOKIE_NAME = 'dayos_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function isAuthDisabled() {
  return process.env.AUTH_DISABLED === 'true';
}

export async function isPasscodeConfigured() {
  if (process.env.APP_PASSCODE && process.env.APP_PASSCODE.trim().length >= 4) {
    return true;
  }
  return Boolean(await getSetting('passcode_hash'));
}

export function hashPasscode(passcode, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export async function verifyPasscode(passcode) {
  if (process.env.APP_PASSCODE && process.env.APP_PASSCODE.trim().length >= 4) {
    const expected = Buffer.from(process.env.APP_PASSCODE.trim());
    const actual = Buffer.from(String(passcode));
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }
  const storedHash = await getSetting('passcode_hash');
  const storedSalt = await getSetting('passcode_salt');
  if (!storedHash || !storedSalt) return false;
  const { hash } = hashPasscode(String(passcode), storedSalt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(storedHash, 'hex'));
}

export async function savePasscode(passcode) {
  const { hash, salt } = hashPasscode(String(passcode));
  await setSetting('passcode_hash', hash);
  await setSetting('passcode_salt', salt);
}

async function getSecret() {
  return process.env.SESSION_SECRET || (await getSetting('session_secret')) || 'fallback-dev-secret';
}

export async function createSessionToken(remember = true) {
  const exp = Date.now() + (remember ? SESSION_TTL_MS : 24 * 60 * 60 * 1000);
  const payload = Buffer.from(
    JSON.stringify({ exp, nonce: crypto.randomBytes(8).toString('hex') })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', await getSecret())
    .update(payload)
    .digest('base64url');
  return { token: `${payload}.${sig}`, maxAgeMs: remember ? SESSION_TTL_MS : undefined };
}

export async function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  const expectedSig = crypto
    .createHmac('sha256', await getSecret())
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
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

export async function requireAuth(req, res, next) {
  try {
    if (isAuthDisabled()) return next();
    if (!(await isPasscodeConfigured())) {
      return res.status(401).json({ error: 'Setup required', setupRequired: true });
    }
    const token = req.cookies?.[COOKIE_NAME];
    if (!(await verifySessionToken(token))) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    next();
  } catch (err) {
    next(err);
  }
}
