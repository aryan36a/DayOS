import crypto from 'node:crypto';

export const digest = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export const same = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function encryptTokens(tokens, userId, key, aadPrefix = 'dayos-classroom') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${aadPrefix}:${userId}`));
  const body = Buffer.concat([cipher.update(JSON.stringify(tokens), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString('base64url')).join('.');
}

export function decryptTokens(value, userId, key, aadPrefix = 'dayos-classroom') {
  const [iv, tag, body] = String(value || '').split('.').map((part) => Buffer.from(part, 'base64url'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(`${aadPrefix}:${userId}`));
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
}

export function validateOAuthAppAndRedirect({ redirectUri, appUrl, expectedCallbackPath }) {
  if (!redirectUri || !appUrl) return false;
  try {
    for (const value of [redirectUri, appUrl]) {
      const url = new URL(value);
      if (url.username || url.password || url.hash || url.search) return false;
      const isLocalHttp =
        process.env.NODE_ENV !== 'production' &&
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (url.protocol !== 'https:' && !isLocalHttp) return false;
    }
    if (expectedCallbackPath && new URL(redirectUri).pathname !== expectedCallbackPath) return false;
    return true;
  } catch {
    return false;
  }
}

export function createPkceChallenge() {
  const state = crypto.randomBytes(32).toString('base64url');
  const browserToken = crypto.randomBytes(32).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { state, browserToken, verifier, challenge };
}

export function buildGoogleAuthUrl({ clientId, redirectUri, scopes, state, challenge }) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  const params = {
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    scope: scopes.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}
