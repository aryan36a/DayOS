import crypto from 'node:crypto';
import { Router } from 'express';
import { queryGet, runSql } from './db.mjs';
import {
  digest,
  same,
  encryptTokens as sharedEncryptTokens,
  decryptTokens as sharedDecryptTokens,
  validateOAuthAppAndRedirect,
  createPkceChallenge,
} from './google-oauth.mjs';

const COOKIE = 'dayos_spotify_oauth';
const COOKIE_PATH = '/api/integrations/spotify';
const SPOTIFY_AUTH_URL = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';
const TOKEN_REFRESH_SKEW_MS = 120_000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export const SPOTIFY_SCOPES = [
  'user-read-private',
  'user-read-email',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  'user-library-read',
  'user-library-modify',
];

export class SpotifyError extends Error {
  constructor(message, status = 400, code = 'spotify_error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function spotifyConfig() {
  const clientId = process.env.SPOTIFY_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET?.trim() || '';
  const classroomRedirect = process.env.GOOGLE_CLASSROOM_REDIRECT_URI?.trim() || '';
  const derivedRedirect = classroomRedirect.endsWith('/api/integrations/classroom/callback')
    ? classroomRedirect.replace('/api/integrations/classroom/callback', `${COOKIE_PATH}/callback`)
    : '';
  const redirectUri = process.env.SPOTIFY_REDIRECT_URI?.trim() || derivedRedirect;
  const appUrl =
    process.env.SPOTIFY_APP_URL?.trim() ||
    process.env.GOOGLE_CLASSROOM_APP_URL?.trim() ||
    '';
  const rawKey =
    process.env.SPOTIFY_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim() ||
    '';
  const key = Buffer.from(rawKey, 'base64');

  if (!clientId || !redirectUri || !appUrl || key.length !== 32) return null;
  if (
    !validateOAuthAppAndRedirect({
      redirectUri,
      appUrl,
      expectedCallbackPath: `${COOKIE_PATH}/callback`,
    })
  ) {
    return null;
  }
  return { clientId, clientSecret, redirectUri, appUrl, key };
}

function getMissingConfigFields() {
  const missing = [];
  if (!process.env.SPOTIFY_CLIENT_ID?.trim()) missing.push('SPOTIFY_CLIENT_ID');
  const classroomRedirect = process.env.GOOGLE_CLASSROOM_REDIRECT_URI?.trim() || '';
  const hasDerivedRedirect = classroomRedirect.endsWith('/api/integrations/classroom/callback');
  if (!process.env.SPOTIFY_REDIRECT_URI?.trim() && !hasDerivedRedirect) {
    missing.push('SPOTIFY_REDIRECT_URI');
  }
  if (!process.env.SPOTIFY_APP_URL?.trim() && !process.env.GOOGLE_CLASSROOM_APP_URL?.trim()) {
    missing.push('SPOTIFY_APP_URL');
  }
  const rawKey =
    process.env.SPOTIFY_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim() ||
    '';
  if (Buffer.from(rawKey, 'base64').length !== 32) {
    missing.push('SPOTIFY_TOKEN_ENCRYPTION_KEY (or GOOGLE_TOKEN_ENCRYPTION_KEY, 32-byte base64)');
  }
  return missing;
}

export function encryptSpotifyTokens(tokens, userId, key) {
  return sharedEncryptTokens(tokens, userId, key, 'dayos-spotify');
}

export function decryptSpotifyTokens(value, userId, key) {
  try {
    return sharedDecryptTokens(value, userId, key, 'dayos-spotify');
  } catch {
    throw new SpotifyError('Reconnect Spotify to renew this session.', 409, 'reconnect_required');
  }
}

function configRequired() {
  const config = spotifyConfig();
  if (!config) {
    throw new SpotifyError(
      'Spotify integration needs server environment variables configured first.',
      503,
      'not_configured'
    );
  }
  return config;
}

function checkSpotifyId(value, label = 'identifier') {
  const id = String(value || '').trim();
  if (!/^[a-zA-Z0-9]{1,64}$/.test(id)) {
    throw new SpotifyError(`Invalid Spotify ${label}.`, 400);
  }
  return id;
}

function isSpotifyUri(value) {
  return /^spotify:(track|album|artist|playlist|episode|show):[a-zA-Z0-9]{1,64}$/.test(
    String(value || '')
  );
}

function checkDeviceId(value) {
  const id = String(value || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    throw new SpotifyError('Invalid device ID.', 400);
  }
  return id;
}

function pickImage(images, preferredSize = 'small') {
  if (!Array.isArray(images) || images.length === 0) return '';
  const valid = images.filter((img) => img && typeof img.url === 'string' && img.url);
  if (valid.length === 0) return '';
  if (preferredSize === 'large') {
    return (valid.find((i) => (i.width || 0) >= 280 && (i.width || 0) <= 640) || valid[0]).url;
  }
  // Prefer ~64-300px thumbnails so a 2GB RAM tablet doesn't decode huge covers for lists
  const sorted = [...valid].sort((a, b) => (a.width || 9999) - (b.width || 9999));
  return (sorted.find((i) => (i.width || 0) >= 64) || sorted[0]).url;
}

function normalizeArtistRef(a) {
  return {
    id: a?.id || '',
    name: a?.name || 'Unknown Artist',
    uri: a?.uri || '',
  };
}

function normalizeTrack(t) {
  if (!t || typeof t !== 'object') return null;
  const album = t.album || null;
  const uri = t.uri || (t.id ? `spotify:track:${t.id}` : '');
  return {
    id: t.id || '',
    uri,
    name: t.name || 'Untitled',
    type: t.type || 'track',
    durationMs: Number(t.duration_ms || 0),
    explicit: Boolean(t.explicit),
    trackNumber: Number(t.track_number || 0),
    artists: Array.isArray(t.artists) ? t.artists.map(normalizeArtistRef) : [],
    album: album
      ? {
          id: album.id || '',
          name: album.name || '',
          uri: album.uri || '',
          releaseDate: album.release_date || '',
          imageSmall: pickImage(album.images, 'small'),
          imageLarge: pickImage(album.images, 'large'),
        }
      : {
          id: '',
          name: '',
          uri: '',
          releaseDate: '',
          imageSmall: '',
          imageLarge: '',
        },
    externalUrl: t.external_urls?.spotify || '',
    isPlayable: t.is_playable !== false && Boolean(uri),
  };
}

function normalizePlaylist(p) {
  if (!p || typeof p !== 'object') return null;
  // Feb 2026 Spotify API renamed playlist.tracks -> playlist.items
  const countObj = p.items ?? p.tracks;
  return {
    id: p.id || '',
    uri: p.uri || (p.id ? `spotify:playlist:${p.id}` : ''),
    name: p.name || 'Untitled Playlist',
    description: typeof p.description === 'string' ? p.description : '',
    imageSmall: pickImage(p.images, 'small'),
    imageLarge: pickImage(p.images, 'large'),
    ownerId: p.owner?.id || '',
    ownerName: p.owner?.display_name || p.owner?.id || '',
    totalTracks: Number(countObj?.total ?? 0),
    isPublic: Boolean(p.public),
    collaborative: Boolean(p.collaborative),
    snapshotId: p.snapshot_id || '',
    externalUrl: p.external_urls?.spotify || '',
  };
}

function normalizeAlbum(a) {
  if (!a || typeof a !== 'object') return null;
  return {
    id: a.id || '',
    uri: a.uri || (a.id ? `spotify:album:${a.id}` : ''),
    name: a.name || 'Untitled Album',
    albumType: a.album_type || 'album',
    releaseDate: a.release_date || '',
    totalTracks: Number(a.total_tracks || 0),
    artists: Array.isArray(a.artists) ? a.artists.map(normalizeArtistRef) : [],
    imageSmall: pickImage(a.images, 'small'),
    imageLarge: pickImage(a.images, 'large'),
    externalUrl: a.external_urls?.spotify || '',
  };
}

function normalizeArtist(a) {
  if (!a || typeof a !== 'object') return null;
  return {
    id: a.id || '',
    uri: a.uri || (a.id ? `spotify:artist:${a.id}` : ''),
    name: a.name || 'Unknown Artist',
    genres: Array.isArray(a.genres) ? a.genres.slice(0, 4) : [],
    imageSmall: pickImage(a.images, 'small'),
    imageLarge: pickImage(a.images, 'large'),
    externalUrl: a.external_urls?.spotify || '',
  };
}

function normalizeDevice(d) {
  if (!d || typeof d !== 'object') return null;
  return {
    id: d.id || '',
    name: d.name || 'Unknown Device',
    type: String(d.type || 'Unknown'),
    isActive: Boolean(d.is_active),
    isPrivateSession: Boolean(d.is_private_session),
    isRestricted: Boolean(d.is_restricted),
    volumePercent:
      typeof d.volume_percent === 'number' ? Math.max(0, Math.min(100, d.volume_percent)) : null,
    supportsVolume: d.supports_volume !== false,
  };
}

function normalizePlaybackState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw.item && raw.item.type === 'track' ? normalizeTrack(raw.item) : null;
  return {
    isPlaying: Boolean(raw.is_playing),
    progressMs: Number(raw.progress_ms || 0),
    timestamp: Number(raw.timestamp || Date.now()),
    shuffleState: Boolean(raw.shuffle_state),
    repeatState: ['off', 'track', 'context'].includes(raw.repeat_state) ? raw.repeat_state : 'off',
    device: normalizeDevice(raw.device),
    context: raw.context
      ? {
          type: raw.context.type || '',
          uri: raw.context.uri || '',
        }
      : null,
    item,
    episodeTitle: raw.item && raw.item.type === 'episode' ? raw.item.name || 'Episode' : null,
    episodeShow:
      raw.item && raw.item.type === 'episode' ? raw.item.show?.name || 'Podcast' : null,
    episodeDurationMs:
      raw.item && raw.item.type === 'episode' ? Number(raw.item.duration_ms || 0) : 0,
    episodeImage:
      raw.item && raw.item.type === 'episode' ? pickImage(raw.item.images, 'large') : '',
  };
}

export function createSpotifyRouter({ fetchImpl = globalThis.fetch } = {}) {
  const router = Router();
  const refreshing = new Map();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Same-origin guard on mutating requests
  router.use((req, _res, next) => {
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
      const origin = req.headers.origin;
      const cfg = spotifyConfig();
      const allowedOrigins = new Set();
      if (cfg) {
        try {
          allowedOrigins.add(new URL(cfg.appUrl).origin);
        } catch {}
        try {
          allowedOrigins.add(new URL(cfg.redirectUri).origin);
        } catch {}
      }
      const host = req.get('host');
      if (host) {
        allowedOrigins.add(`${req.protocol}://${host}`);
      }
      if (origin && allowedOrigins.size > 0 && !allowedOrigins.has(origin)) {
        return next(new SpotifyError('Forbidden cross-origin request.', 403, 'csrf'));
      }
    }
    next();
  });

  async function exchangeToken(config, params) {
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    const body = new URLSearchParams(params);
    if (config.clientSecret) {
      const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
      headers.Authorization = `Basic ${basic}`;
    } else {
      body.set('client_id', config.clientId);
    }

    const res = await fetchImpl(SPOTIFY_TOKEN_URL, {
      method: 'POST',
      headers,
      body: body.toString(),
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {}
    if (!res.ok) {
      const msg = data.error_description || data.error || `Spotify token error (${res.status})`;
      throw new SpotifyError(msg, res.status >= 500 ? 502 : 400, 'oauth_error');
    }
    return data;
  }

  async function loadConnection(userId) {
    return queryGet('SELECT * FROM spotify_connections WHERE user_id = ?', [userId]);
  }

  async function getAccessToken(userId, forceRefresh = false) {
    const config = configRequired();
    const row = await loadConnection(userId);
    if (!row) {
      throw new SpotifyError('Spotify is not connected yet.', 404, 'not_connected');
    }
    const tokens = decryptSpotifyTokens(row.tokens_encrypted, userId, config.key);
    const expiresAt = Number(tokens.expiresAt || 0);
    if (!forceRefresh && tokens.accessToken && expiresAt - Date.now() > TOKEN_REFRESH_SKEW_MS) {
      return { accessToken: tokens.accessToken, row };
    }
    if (!tokens.refreshToken) {
      throw new SpotifyError(
        'Spotify session expired. Please reconnect your account.',
        401,
        'reconnect_required'
      );
    }

    const pending = refreshing.get(userId);
    if (pending) return pending;

    const promise = (async () => {
      try {
        const refreshed = await exchangeToken(config, {
          grant_type: 'refresh_token',
          refresh_token: tokens.refreshToken,
        });
        const nextTokens = {
          accessToken: refreshed.access_token,
          refreshToken: refreshed.refresh_token || tokens.refreshToken,
          expiresAt: Date.now() + Number(refreshed.expires_in || 3600) * 1000,
          scope: refreshed.scope || tokens.scope || row.scopes,
        };
        const encrypted = encryptSpotifyTokens(nextTokens, userId, config.key);
        await runSql(
          'UPDATE spotify_connections SET tokens_encrypted = ?, scopes = ? WHERE user_id = ?',
          [encrypted, nextTokens.scope || row.scopes, userId]
        );
        return { accessToken: nextTokens.accessToken, row };
      } catch (err) {
        if (err instanceof SpotifyError && err.status === 400) {
          throw new SpotifyError(
            'Spotify session was revoked or expired. Please reconnect.',
            401,
            'reconnect_required'
          );
        }
        throw err;
      } finally {
        refreshing.delete(userId);
      }
    })();

    refreshing.set(userId, promise);
    return promise;
  }

  async function spotifyRequest(
    userId,
    endpoint,
    { method = 'GET', body = undefined, retryOn401 = true, allowEmpty = false } = {}
  ) {
    const { accessToken } = await getAccessToken(userId, false);
    const url = endpoint.startsWith('https://') ? endpoint : `${SPOTIFY_API_BASE}${endpoint}`;
    const headers = {
      Authorization: `Bearer ${accessToken}`,
    };
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const res = await fetchImpl(url, init);
    if (res.status === 401 && retryOn401) {
      await getAccessToken(userId, true);
      return spotifyRequest(userId, endpoint, { method, body, retryOn401: false, allowEmpty });
    }
    if (res.status === 204 || res.status === 202) {
      return allowEmpty ? null : { ok: true };
    }

    const text = await res.text();
    if (!text) {
      if (res.ok) return allowEmpty ? null : { ok: true };
      throw new SpotifyError(`Spotify returned HTTP ${res.status}.`, res.status);
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      if (res.ok) return { ok: true };
      throw new SpotifyError(`Spotify error (${res.status}).`, res.status);
    }

    if (!res.ok) {
      const apiError = data?.error || {};
      const reason = String(apiError.reason || '');
      const rawMessage = apiError.message || `Spotify request failed (${res.status}).`;
      if (res.status === 404 && reason === 'NO_ACTIVE_DEVICE') {
        throw new SpotifyError(
          'No active Spotify device found. Open Spotify on your phone, laptop, or say "Alexa, Spotify Connect" first.',
          404,
          'no_active_device'
        );
      }
      if (res.status === 403 && reason === 'PREMIUM_REQUIRED') {
        throw new SpotifyError('Spotify Premium is required for playback control.', 403, 'premium_required');
      }
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('Retry-After') || 2);
        throw new SpotifyError(
          `Spotify rate limit hit. Try again in ${retryAfter}s.`,
          429,
          'rate_limited'
        );
      }
      throw new SpotifyError(rawMessage, res.status, reason || 'spotify_api_error');
    }

    return data;
  }

  function wrap(fn) {
    return (req, res, next) => {
      Promise.resolve(fn(req, res)).catch((err) => {
        if (err instanceof SpotifyError) {
          return res.status(err.status).json({ error: err.message, code: err.code });
        }
        next(err);
      });
    };
  }

  // ---------------- STATUS & OAUTH ----------------
  router.get(
    '/status',
    wrap(async (req, res) => {
      const cfg = spotifyConfig();
      const missingConfig = cfg ? [] : getMissingConfigFields();
      const row = await loadConnection(req.user.id);
      const suggestedRedirect = `${req.protocol}://${req.get('host')}${COOKIE_PATH}/callback`;
      res.json({
        configured: Boolean(cfg),
        connected: Boolean(row),
        redirectUri: cfg?.redirectUri || process.env.SPOTIFY_REDIRECT_URI?.trim() || suggestedRedirect,
        missingConfig,
        account: row
          ? {
              id: row.account_id,
              displayName: row.display_name || row.account_id,
              email: row.email || '',
              product: row.product || '',
              avatarUrl: row.avatar_url || '',
              connectedAt: row.connected_at,
            }
          : null,
      });
    })
  );

  router.post(
    '/connect',
    wrap(async (req, res) => {
      const config = configRequired();
      const { state, browserToken, verifier, challenge } = createPkceChallenge();
      const expiresAt = Date.now() + OAUTH_STATE_TTL_MS;

      await runSql('DELETE FROM spotify_oauth_states WHERE expires_at < ?', [Date.now()]);
      await runSql(
        `INSERT INTO spotify_oauth_states (state_hash, user_id, browser_hash, verifier, requested_scopes, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          digest(state),
          req.user.id,
          digest(browserToken),
          verifier,
          SPOTIFY_SCOPES.join(' '),
          expiresAt,
        ]
      );

      res.cookie(COOKIE, browserToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.COOKIE_SECURE === 'true',
        path: COOKIE_PATH,
        maxAge: OAUTH_STATE_TTL_MS,
      });

      const url = new URL(SPOTIFY_AUTH_URL);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('scope', SPOTIFY_SCOPES.join(' '));
      url.searchParams.set('redirect_uri', config.redirectUri);
      url.searchParams.set('state', state);
      url.searchParams.set('code_challenge_method', 'S256');
      url.searchParams.set('code_challenge', challenge);
      url.searchParams.set('show_dialog', 'false');

      res.json({ url: url.href });
    })
  );

  router.get('/callback', async (req, res) => {
    const cfg = spotifyConfig();
    const fallbackOrigin = cfg?.appUrl || `${req.protocol}://${req.get('host')}`;
    const redirectResult = (status, message = '') => {
      res.clearCookie(COOKIE, { path: COOKIE_PATH });
      const target = new URL(fallbackOrigin);
      target.searchParams.set('page', 'spotify');
      target.searchParams.set('spotify', status);
      if (message) target.searchParams.set('spotify_msg', message.slice(0, 180));
      return res.redirect(302, target.href);
    };

    try {
      const config = configRequired();
      if (req.query.error) {
        return redirectResult('error', String(req.query.error));
      }
      const code = String(req.query.code || '');
      const state = String(req.query.state || '');
      const browserToken = req.cookies?.[COOKIE] || '';
      if (!code || !state || !browserToken) {
        return redirectResult('error', 'Missing OAuth state or code.');
      }

      const stateRow = await queryGet('SELECT * FROM spotify_oauth_states WHERE state_hash = ?', [
        digest(state),
      ]);
      await runSql('DELETE FROM spotify_oauth_states WHERE state_hash = ?', [digest(state)]);

      if (
        !stateRow ||
        Number(stateRow.user_id) !== Number(req.user.id) ||
        Number(stateRow.expires_at) < Date.now() ||
        !same(stateRow.browser_hash, digest(browserToken))
      ) {
        return redirectResult('error', 'Spotify sign-in expired or failed verification.');
      }

      const tokenRes = await exchangeToken(config, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: config.redirectUri,
        code_verifier: stateRow.verifier,
      });

      const meRes = await fetchImpl(`${SPOTIFY_API_BASE}/me`, {
        headers: { Authorization: `Bearer ${tokenRes.access_token}` },
      });
      if (!meRes.ok) {
        return redirectResult('error', `Could not read Spotify profile (${meRes.status}).`);
      }
      const me = await meRes.json();

      const tokens = {
        accessToken: tokenRes.access_token,
        refreshToken: tokenRes.refresh_token || '',
        expiresAt: Date.now() + Number(tokenRes.expires_in || 3600) * 1000,
        scope: tokenRes.scope || stateRow.requested_scopes,
      };
      const encrypted = encryptSpotifyTokens(tokens, req.user.id, config.key);
      const now = new Date().toISOString();
      const avatarUrl = pickImage(me.images, 'small');

      await runSql(
        `INSERT INTO spotify_connections (user_id, account_id, display_name, email, product, avatar_url, tokens_encrypted, scopes, connected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           account_id = excluded.account_id,
           display_name = excluded.display_name,
           email = excluded.email,
           product = excluded.product,
           avatar_url = excluded.avatar_url,
           tokens_encrypted = excluded.tokens_encrypted,
           scopes = excluded.scopes,
           connected_at = excluded.connected_at`,
        [
          req.user.id,
          String(me.id || ''),
          String(me.display_name || me.id || ''),
          String(me.email || ''),
          String(me.product || ''),
          avatarUrl,
          encrypted,
          String(tokens.scope || ''),
          now,
        ]
      );

      return redirectResult('connected');
    } catch (err) {
      return redirectResult('error', err instanceof Error ? err.message : 'Spotify connection failed.');
    }
  });

  router.post(
    '/disconnect',
    wrap(async (req, res) => {
      await runSql('DELETE FROM spotify_connections WHERE user_id = ?', [req.user.id]);
      await runSql('DELETE FROM spotify_oauth_states WHERE user_id = ?', [req.user.id]);
      res.clearCookie(COOKIE, { path: COOKIE_PATH });
      res.json({ ok: true });
    })
  );

  // ---------------- PLAYER & DEVICES ----------------
  router.get(
    '/player',
    wrap(async (req, res) => {
      const raw = await spotifyRequest(req.user.id, '/me/player', { allowEmpty: true });
      const playback = normalizePlaybackState(raw);
      let isLiked = false;
      if (playback?.item?.uri) {
        try {
          const check = await checkSavedUris(req.user.id, [playback.item.uri]);
          isLiked = Boolean(check[playback.item.uri]);
        } catch {
          isLiked = false;
        }
      }
      res.json({ playback, isLiked });
    })
  );

  router.get(
    '/devices',
    wrap(async (req, res) => {
      const data = await spotifyRequest(req.user.id, '/me/player/devices');
      const devices = Array.isArray(data?.devices)
        ? data.devices.map(normalizeDevice).filter(Boolean)
        : [];
      res.json({ devices });
    })
  );

  router.post(
    '/player/transfer',
    wrap(async (req, res) => {
      const deviceId = checkDeviceId(req.body?.deviceId);
      const play = Boolean(req.body?.play);
      await spotifyRequest(req.user.id, '/me/player', {
        method: 'PUT',
        body: { device_ids: [deviceId], play },
        allowEmpty: true,
      });
      res.json({ ok: true });
    })
  );

  router.post(
    '/player/play',
    wrap(async (req, res) => {
      const { deviceId, contextUri, uris, offset, positionMs } = req.body || {};
      const qs = deviceId ? `?device_id=${encodeURIComponent(checkDeviceId(deviceId))}` : '';
      const body = {};
      if (contextUri) {
        if (!isSpotifyUri(contextUri)) throw new SpotifyError('Invalid context URI.', 400);
        body.context_uri = contextUri;
      }
      if (Array.isArray(uris) && uris.length > 0) {
        const cleanUris = uris.slice(0, 100).filter(isSpotifyUri);
        if (cleanUris.length === 0) throw new SpotifyError('No valid track URIs provided.', 400);
        body.uris = cleanUris;
      }
      if (offset && typeof offset === 'object') {
        if (typeof offset.uri === 'string' && isSpotifyUri(offset.uri)) {
          body.offset = { uri: offset.uri };
        } else if (Number.isInteger(offset.position) && offset.position >= 0) {
          body.offset = { position: offset.position };
        }
      }
      if (Number.isFinite(positionMs) && positionMs >= 0) {
        body.position_ms = Math.floor(positionMs);
      }

      await spotifyRequest(req.user.id, `/me/player/play${qs}`, {
        method: 'PUT',
        body: Object.keys(body).length > 0 ? body : undefined,
        allowEmpty: true,
      });
      res.json({ ok: true });
    })
  );

  router.post(
    '/player/pause',
    wrap(async (req, res) => {
      const qs = req.body?.deviceId
        ? `?device_id=${encodeURIComponent(checkDeviceId(req.body.deviceId))}`
        : '';
      await spotifyRequest(req.user.id, `/me/player/pause${qs}`, {
        method: 'PUT',
        allowEmpty: true,
      });
      res.json({ ok: true });
    })
  );

  router.post(
    '/player/next',
    wrap(async (req, res) => {
      const qs = req.body?.deviceId
        ? `?device_id=${encodeURIComponent(checkDeviceId(req.body.deviceId))}`
        : '';
      await spotifyRequest(req.user.id, `/me/player/next${qs}`, {
        method: 'POST',
        allowEmpty: true,
      });
      res.json({ ok: true });
    })
  );

  router.post(
    '/player/previous',
    wrap(async (req, res) => {
      const qs = req.body?.deviceId
        ? `?device_id=${encodeURIComponent(checkDeviceId(req.body.deviceId))}`
        : '';
      await spotifyRequest(req.user.id, `/me/player/previous${qs}`, {
        method: 'POST',
        allowEmpty: true,
      });
      res.json({ ok: true });
    })
  );

  router.post(
    '/player/seek',
    wrap(async (req, res) => {
      const positionMs = Math.max(0, Math.floor(Number(req.body?.positionMs || 0)));
      const devicePart = req.body?.deviceId
        ? `&device_id=${encodeURIComponent(checkDeviceId(req.body.deviceId))}`
        : '';
      await spotifyRequest(req.user.id, `/me/player/seek?position_ms=${positionMs}${devicePart}`, {
        method: 'PUT',
        allowEmpty: true,
      });
      res.json({ ok: true });
    })
  );

  router.post(
    '/player/volume',
    wrap(async (req, res) => {
      const volumePercent = Math.max(0, Math.min(100, Math.round(Number(req.body?.volumePercent ?? 50))));
      const devicePart = req.body?.deviceId
        ? `&device_id=${encodeURIComponent(checkDeviceId(req.body.deviceId))}`
        : '';
      await spotifyRequest(
        req.user.id,
        `/me/player/volume?volume_percent=${volumePercent}${devicePart}`,
        { method: 'PUT', allowEmpty: true }
      );
      res.json({ ok: true, volumePercent });
    })
  );

  router.post(
    '/player/shuffle',
    wrap(async (req, res) => {
      const state = Boolean(req.body?.state);
      const devicePart = req.body?.deviceId
        ? `&device_id=${encodeURIComponent(checkDeviceId(req.body.deviceId))}`
        : '';
      await spotifyRequest(req.user.id, `/me/player/shuffle?state=${state}${devicePart}`, {
        method: 'PUT',
        allowEmpty: true,
      });
      res.json({ ok: true, state });
    })
  );

  router.post(
    '/player/repeat',
    wrap(async (req, res) => {
      const state = String(req.body?.state || 'off');
      if (!['off', 'track', 'context'].includes(state)) {
        throw new SpotifyError('Invalid repeat state.', 400);
      }
      const devicePart = req.body?.deviceId
        ? `&device_id=${encodeURIComponent(checkDeviceId(req.body.deviceId))}`
        : '';
      await spotifyRequest(req.user.id, `/me/player/repeat?state=${state}${devicePart}`, {
        method: 'PUT',
        allowEmpty: true,
      });
      res.json({ ok: true, state });
    })
  );

  router.get(
    '/player/queue',
    wrap(async (req, res) => {
      const data = await spotifyRequest(req.user.id, '/me/player/queue', { allowEmpty: true });
      const currentlyPlaying =
        data?.currently_playing?.type === 'track' ? normalizeTrack(data.currently_playing) : null;
      const queue = Array.isArray(data?.queue)
        ? data.queue.filter((x) => x && x.type === 'track').map(normalizeTrack).filter(Boolean)
        : [];
      res.json({ currentlyPlaying, queue });
    })
  );

  router.post(
    '/player/queue',
    wrap(async (req, res) => {
      const uri = String(req.body?.uri || '');
      if (!isSpotifyUri(uri)) throw new SpotifyError('Invalid Spotify track URI.', 400);
      const devicePart = req.body?.deviceId
        ? `&device_id=${encodeURIComponent(checkDeviceId(req.body.deviceId))}`
        : '';
      await spotifyRequest(
        req.user.id,
        `/me/player/queue?uri=${encodeURIComponent(uri)}${devicePart}`,
        { method: 'POST', allowEmpty: true }
      );
      res.json({ ok: true });
    })
  );

  router.get(
    '/player/recently-played',
    wrap(async (req, res) => {
      const limit = Math.max(1, Math.min(30, Number(req.query.limit || 20)));
      const data = await spotifyRequest(req.user.id, `/me/player/recently-played?limit=${limit}`);
      const items = Array.isArray(data?.items)
        ? data.items
            .map((entry) => {
              const track = normalizeTrack(entry?.track);
              return track ? { track, playedAt: entry.played_at || '' } : null;
            })
            .filter(Boolean)
        : [];
      res.json({ items });
    })
  );

  // ---------------- LIBRARY (LIKED SONGS) ----------------
  async function checkSavedUris(userId, uris) {
    const clean = [...new Set(uris.filter(isSpotifyUri))].slice(0, 40);
    if (clean.length === 0) return {};
    const out = {};
    try {
      const data = await spotifyRequest(
        userId,
        `/me/library/contains?uris=${encodeURIComponent(clean.join(','))}`
      );
      if (Array.isArray(data)) {
        clean.forEach((uri, idx) => {
          out[uri] = Boolean(data[idx]);
        });
        return out;
      }
    } catch (err) {
      if (!(err instanceof SpotifyError) || (err.status !== 404 && err.status !== 400)) throw err;
    }

    // Legacy fallback (/me/tracks/contains)
    const ids = clean
      .filter((u) => u.startsWith('spotify:track:'))
      .map((u) => u.split(':')[2]);
    if (ids.length > 0) {
      const data = await spotifyRequest(
        userId,
        `/me/tracks/contains?ids=${encodeURIComponent(ids.join(','))}`
      );
      if (Array.isArray(data)) {
        ids.forEach((id, idx) => {
          out[`spotify:track:${id}`] = Boolean(data[idx]);
        });
      }
    }
    return out;
  }

  router.get(
    '/library/tracks',
    wrap(async (req, res) => {
      const limit = Math.max(1, Math.min(50, Number(req.query.limit || 25)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const data = await spotifyRequest(
        req.user.id,
        `/me/tracks?limit=${limit}&offset=${offset}`
      );
      const items = Array.isArray(data?.items)
        ? data.items
            .map((entry) => {
              const track = normalizeTrack(entry?.track ?? entry?.item);
              return track ? { track, addedAt: entry.added_at || '' } : null;
            })
            .filter(Boolean)
        : [];
      res.json({
        items,
        total: Number(data?.total || 0),
        limit,
        offset,
        hasMore: Boolean(data?.next),
      });
    })
  );

  router.post(
    '/library/contains',
    wrap(async (req, res) => {
      const uris = Array.isArray(req.body?.uris) ? req.body.uris : [];
      const saved = await checkSavedUris(req.user.id, uris);
      res.json({ saved });
    })
  );

  router.put(
    '/library/save',
    wrap(async (req, res) => {
      const uri = String(req.body?.uri || '');
      if (!isSpotifyUri(uri)) throw new SpotifyError('Invalid Spotify URI.', 400);
      try {
        await spotifyRequest(userIdOf(req), `/me/library?uris=${encodeURIComponent(uri)}`, {
          method: 'PUT',
          allowEmpty: true,
        });
      } catch (err) {
        if (err instanceof SpotifyError && (err.status === 404 || err.status === 400) && uri.startsWith('spotify:track:')) {
          const id = uri.split(':')[2];
          await spotifyRequest(userIdOf(req), `/me/tracks?ids=${encodeURIComponent(id)}`, {
            method: 'PUT',
            allowEmpty: true,
          });
        } else {
          throw err;
        }
      }
      res.json({ ok: true, saved: true });
    })
  );

  router.delete(
    '/library/save',
    wrap(async (req, res) => {
      const uri = String(req.body?.uri || req.query?.uri || '');
      if (!isSpotifyUri(uri)) throw new SpotifyError('Invalid Spotify URI.', 400);
      try {
        await spotifyRequest(userIdOf(req), `/me/library?uris=${encodeURIComponent(uri)}`, {
          method: 'DELETE',
          allowEmpty: true,
        });
      } catch (err) {
        if (err instanceof SpotifyError && (err.status === 404 || err.status === 400) && uri.startsWith('spotify:track:')) {
          const id = uri.split(':')[2];
          await spotifyRequest(userIdOf(req), `/me/tracks?ids=${encodeURIComponent(id)}`, {
            method: 'DELETE',
            allowEmpty: true,
          });
        } else {
          throw err;
        }
      }
      res.json({ ok: true, saved: false });
    })
  );

  // ---------------- PLAYLISTS ----------------
  router.get(
    '/playlists',
    wrap(async (req, res) => {
      const limit = Math.max(1, Math.min(50, Number(req.query.limit || 30)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const data = await spotifyRequest(
        req.user.id,
        `/me/playlists?limit=${limit}&offset=${offset}`
      );
      const items = Array.isArray(data?.items)
        ? data.items.map(normalizePlaylist).filter(Boolean)
        : [];
      res.json({
        items,
        total: Number(data?.total || 0),
        limit,
        offset,
        hasMore: Boolean(data?.next),
      });
    })
  );

  router.post(
    '/playlists',
    wrap(async (req, res) => {
      const name = String(req.body?.name || '').trim().slice(0, 100);
      const description = String(req.body?.description || '').trim().slice(0, 300);
      const isPublic = Boolean(req.body?.isPublic);
      if (!name) throw new SpotifyError('Playlist name is required.', 400);

      let data;
      try {
        data = await spotifyRequest(req.user.id, '/me/playlists', {
          method: 'POST',
          body: { name, description, public: isPublic },
        });
      } catch (err) {
        if (err instanceof SpotifyError && (err.status === 404 || err.status === 405)) {
          const conn = await loadConnection(req.user.id);
          data = await spotifyRequest(
            req.user.id,
            `/users/${encodeURIComponent(conn.account_id)}/playlists`,
            {
              method: 'POST',
              body: { name, description, public: isPublic },
            }
          );
        } else {
          throw err;
        }
      }
      res.status(201).json({ playlist: normalizePlaylist(data) });
    })
  );

  router.get(
    '/playlists/:id',
    wrap(async (req, res) => {
      const id = checkSpotifyId(req.params.id, 'playlist ID');
      const data = await spotifyRequest(req.user.id, `/playlists/${id}`);
      res.json({ playlist: normalizePlaylist(data) });
    })
  );

  router.get(
    '/playlists/:id/items',
    wrap(async (req, res) => {
      const id = checkSpotifyId(req.params.id, 'playlist ID');
      const limit = Math.max(1, Math.min(50, Number(req.query.limit || 25)));
      const offset = Math.max(0, Number(req.query.offset || 0));

      let data;
      try {
        data = await spotifyRequest(
          req.user.id,
          `/playlists/${id}/items?limit=${limit}&offset=${offset}`
        );
      } catch (err) {
        if (err instanceof SpotifyError && err.status === 404) {
          data = await spotifyRequest(
            req.user.id,
            `/playlists/${id}/tracks?limit=${limit}&offset=${offset}`
          );
        } else if (err instanceof SpotifyError && err.status === 403) {
          return res.json({
            items: [],
            total: 0,
            limit,
            offset,
            hasMore: false,
            restricted: true,
            message:
              'Spotify only allows listing tracks for playlists you own or collaborate on. You can still play this playlist directly on your device!',
          });
        } else {
          throw err;
        }
      }

      const rawItems = Array.isArray(data?.items) ? data.items : [];
      const items = rawItems
        .map((entry, idx) => {
          // Feb 2026 schema: entry.item; legacy: entry.track
          const trackObj = entry?.item ?? entry?.track;
          const track = normalizeTrack(trackObj);
          if (!track) return null;
          return {
            track,
            addedAt: entry?.added_at || '',
            position: offset + idx,
          };
        })
        .filter(Boolean);

      res.json({
        items,
        total: Number(data?.total || 0),
        limit,
        offset,
        hasMore: Boolean(data?.next),
        restricted: false,
      });
    })
  );

  router.post(
    '/playlists/:id/items',
    wrap(async (req, res) => {
      const id = checkSpotifyId(req.params.id, 'playlist ID');
      const uris = (Array.isArray(req.body?.uris) ? req.body.uris : [])
        .filter(isSpotifyUri)
        .slice(0, 50);
      if (uris.length === 0) throw new SpotifyError('Provide at least one valid Spotify track URI.', 400);

      let data;
      try {
        data = await spotifyRequest(req.user.id, `/playlists/${id}/items`, {
          method: 'POST',
          body: { uris },
        });
      } catch (err) {
        if (err instanceof SpotifyError && err.status === 404) {
          data = await spotifyRequest(req.user.id, `/playlists/${id}/tracks`, {
            method: 'POST',
            body: { uris },
          });
        } else {
          throw err;
        }
      }
      res.json({ ok: true, snapshotId: data?.snapshot_id || '' });
    })
  );

  router.delete(
    '/playlists/:id/items',
    wrap(async (req, res) => {
      const id = checkSpotifyId(req.params.id, 'playlist ID');
      const uri = String(req.body?.uri || '');
      if (!isSpotifyUri(uri)) throw new SpotifyError('Invalid Spotify track URI.', 400);

      let data;
      try {
        data = await spotifyRequest(req.user.id, `/playlists/${id}/items`, {
          method: 'DELETE',
          body: { items: [{ uri }] },
        });
      } catch (err) {
        if (err instanceof SpotifyError && (err.status === 404 || err.status === 400)) {
          data = await spotifyRequest(req.user.id, `/playlists/${id}/tracks`, {
            method: 'DELETE',
            body: { tracks: [{ uri }] },
          });
        } else {
          throw err;
        }
      }
      res.json({ ok: true, snapshotId: data?.snapshot_id || '' });
    })
  );

  // ---------------- ALBUMS, ARTISTS & SEARCH ----------------
  router.get(
    '/albums/:id',
    wrap(async (req, res) => {
      const id = checkSpotifyId(req.params.id, 'album ID');
      const data = await spotifyRequest(req.user.id, `/albums/${id}`);
      const album = normalizeAlbum(data);
      const rawTracks = Array.isArray(data?.tracks?.items) ? data.tracks.items : [];
      const tracks = rawTracks
        .map((t) =>
          normalizeTrack({
            ...t,
            album: {
              id: data.id,
              name: data.name,
              uri: data.uri,
              release_date: data.release_date,
              images: data.images,
            },
          })
        )
        .filter(Boolean);
      res.json({ album, tracks });
    })
  );

  router.get(
    '/artists/:id',
    wrap(async (req, res) => {
      const id = checkSpotifyId(req.params.id, 'artist ID');
      const [artistData, albumsData] = await Promise.all([
        spotifyRequest(req.user.id, `/artists/${id}`),
        spotifyRequest(req.user.id, `/artists/${id}/albums?include_groups=album,single&limit=10`),
      ]);
      let topTracks = [];
      try {
        const topData = await spotifyRequest(req.user.id, `/artists/${id}/top-tracks`);
        topTracks = Array.isArray(topData?.tracks)
          ? topData.tracks.map(normalizeTrack).filter(Boolean)
          : [];
      } catch {
        topTracks = [];
      }
      res.json({
        artist: normalizeArtist(artistData),
        topTracks,
        albums: Array.isArray(albumsData?.items)
          ? albumsData.items.map(normalizeAlbum).filter(Boolean)
          : [],
      });
    })
  );

  router.get(
    '/search',
    wrap(async (req, res) => {
      const q = String(req.query.q || '').trim().slice(0, 120);
      if (!q) {
        return res.json({ tracks: [], albums: [], artists: [], playlists: [], hasMore: {} });
      }
      const allowedTypes = new Set(['track', 'album', 'artist', 'playlist']);
      const requestedTypes = String(req.query.type || 'track,album,artist,playlist')
        .split(',')
        .map((t) => t.trim())
        .filter((t) => allowedTypes.has(t));
      const types = requestedTypes.length > 0 ? requestedTypes : ['track'];
      // Feb 2026 Spotify Development Mode / Personal tier caps search limit at 10
      const limit = Math.max(1, Math.min(10, Number(req.query.limit || 10)));
      const offset = Math.max(0, Math.min(200, Number(req.query.offset || 0)));

      const data = await spotifyRequest(
        req.user.id,
        `/search?q=${encodeURIComponent(q)}&type=${encodeURIComponent(types.join(','))}&limit=${limit}&offset=${offset}`
      );

      res.json({
        tracks: Array.isArray(data?.tracks?.items)
          ? data.tracks.items.map(normalizeTrack).filter(Boolean)
          : [],
        albums: Array.isArray(data?.albums?.items)
          ? data.albums.items.map(normalizeAlbum).filter(Boolean)
          : [],
        artists: Array.isArray(data?.artists?.items)
          ? data.artists.items.map(normalizeArtist).filter(Boolean)
          : [],
        playlists: Array.isArray(data?.playlists?.items)
          ? data.playlists.items.filter(Boolean).map(normalizePlaylist).filter(Boolean)
          : [],
        hasMore: {
          track: Boolean(data?.tracks?.next),
          album: Boolean(data?.albums?.next),
          artist: Boolean(data?.artists?.next),
          playlist: Boolean(data?.playlists?.next),
        },
        offset,
        limit,
      });
    })
  );

  return router;
}

function userIdOf(req) {
  return req.user.id;
}
