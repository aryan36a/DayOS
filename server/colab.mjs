import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import WebSocket from 'ws';
import { FILES_ROOT, queryAll, queryGet, runSql } from './db.mjs';
import { renderNotebookToPdf, sanitizePdfFilename } from './notebook-pdf.mjs';
import { isS3Configured, s3GetObject } from './s3.mjs';
import { safeUrl } from './classroom-data.mjs';
import {
  digest,
  same,
  encryptTokens as sharedEncryptTokens,
  decryptTokens as sharedDecryptTokens,
  validateOAuthAppAndRedirect,
  createPkceChallenge,
  buildGoogleAuthUrl,
} from './google-oauth.mjs';

const COLAB_SCOPE = 'https://www.googleapis.com/auth/colaboratory';
const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const BASE_SCOPES = ['openid', 'email', COLAB_SCOPE];

const COOKIE = 'dayos_colab_oauth';
const COOKIE_PATH = '/api/integrations/colab';
const COLAB_API_BASE = 'https://colaboratory.googleapis.com/';
const COLAB_AGENT = 'dayos';

const VALID_VARIANTS = new Set(['VARIANT_CPU', 'VARIANT_GPU', 'VARIANT_TPU']);
const VALID_SHAPES = new Set(['SHAPE_STANDARD', 'SHAPE_HIGHMEM']);
const MAX_CODE_CHARS = 1_000_000;
const MAX_RUNTIME_UPLOAD_BYTES = 10 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 100 * 1024;
const MAX_COLAB_FILE_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_COLAB_TOTAL_UPLOAD_BYTES = 100 * 1024 * 1024;
const TOKEN_REFRESH_SKEW_MS = 120_000;

const UPLOAD_START_RE =
  /^\s*google\.colab\._files\._uploadFiles\(\s*(["'])([^"']+)\1\s*,\s*(["'])([^"']+)\3\s*\)\s*;?\s*$/;
const UPLOAD_CONTINUE_RE =
  /^\s*google\.colab\._files\._uploadFilesContinue\(\s*(["'])([^"']+)\1\s*\)\s*;?\s*$/;

const colabUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_COLAB_FILE_UPLOAD_BYTES,
    files: 20,
  },
});

function sanitizeColabUploadFilename(rawName) {
  let name = String(rawName || 'uploaded_file');
  if (!/[^\x00-\xff]/.test(name)) {
    try {
      const decoded = Buffer.from(name, 'latin1').toString('utf8');
      if (decoded && !decoded.includes('\ufffd')) name = decoded;
    } catch {}
  }
  const base = path.posix
    .basename(name.replace(/\\/g, '/'))
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim();
  if (!base || base === '.' || base === '..') return 'uploaded_file';
  return base.slice(0, 240);
}

function sendColabReplyMessage(ws, clientSessionId, colabMsgId, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(
    JSON.stringify({
      header: {
        msg_id: crypto.randomUUID(),
        msg_type: 'input_reply',
        session: clientSessionId,
        date: new Date().toISOString(),
        username: 'username',
        version: '5.0',
      },
      parent_header: {},
      metadata: {},
      channel: 'stdin',
      content: {
        value: {
          type: 'colab_reply',
          colab_msg_id: colabMsgId,
          ...payload,
        },
      },
      buffers: [],
    })
  );
  return true;
}

function handleColabRequest({ ws, clientSessionId, active, msg }) {
  const reqType = String(msg?.metadata?.colab_request_type || '');
  const colabMsgId = msg?.metadata?.colab_msg_id;
  const hasMsgId = colabMsgId !== undefined && colabMsgId !== null && colabMsgId !== '';
  const reqBody = msg?.content?.request;

  if (reqType === 'request_auth') {
    if (hasMsgId) {
      sendColabReplyMessage(ws, clientSessionId, colabMsgId, {
        error:
          'Interactive Drive mount is not supported in DayOS remote runner. Use Drive sync or Runtime Files.',
      });
    }
    if (active) {
      active.onEvent({
        type: 'stream',
        name: 'stderr',
        text: 'Note: drive.mount() interactive popup is not available inside DayOS remote runner. Use the Drive / Runtime Files controls instead.\n',
      });
    }
    return;
  }

  if (reqType === 'cell_javascript_eval') {
    const script = typeof reqBody?.script === 'string' ? reqBody.script : '';
    const startMatch = script.match(UPLOAD_START_RE);
    if (startMatch && active && hasMsgId) {
      const inputId = startMatch[2];
      const outputId = startMatch[4];
      const multiple = active.uploadMultipleByInputId?.get(inputId) ?? true;
      active.pendingUpload = { colabMsgId, inputId, outputId, multiple };
      active.onEvent({
        type: 'colab_upload_request',
        colabMsgId,
        inputId,
        outputId,
        multiple,
      });
      return;
    }

    const continueMatch = script.match(UPLOAD_CONTINUE_RE);
    if (continueMatch && active && hasMsgId) {
      const outputId = continueMatch[2];
      const uploadState = active.activeUploads?.get(outputId);
      if (!uploadState || uploadState.fileIndex >= uploadState.files.length) {
        const doneFiles = uploadState
          ? uploadState.files.map((f) => ({ name: f.name, size: f.buffer.length }))
          : [];
        active.activeUploads?.delete(outputId);
        sendColabReplyMessage(ws, clientSessionId, colabMsgId, {
          data: { action: 'complete' },
        });
        active.onEvent({
          type: 'colab_upload_done',
          outputId,
          cancelled: false,
          files: doneFiles,
        });
        return;
      }

      const current = uploadState.files[uploadState.fileIndex];
      const chunk = current.buffer.subarray(
        uploadState.offset,
        uploadState.offset + UPLOAD_CHUNK_BYTES
      );
      uploadState.offset += chunk.length;
      uploadState.sentBytes += chunk.length;
      uploadState.chunkCount += 1;
      const fileFinished = uploadState.offset >= current.buffer.length;
      if (fileFinished) {
        uploadState.fileIndex += 1;
        uploadState.offset = 0;
      }
      sendColabReplyMessage(ws, clientSessionId, colabMsgId, {
        data: {
          action: 'append',
          file: current.name,
          data: chunk.toString('base64'),
        },
      });
      if (
        fileFinished ||
        uploadState.chunkCount % 4 === 0 ||
        uploadState.sentBytes === uploadState.totalBytes
      ) {
        active.onEvent({
          type: 'colab_upload_progress',
          outputId,
          file: current.name,
          sentBytes: uploadState.sentBytes,
          totalBytes: uploadState.totalBytes,
        });
      }
      return;
    }

    if (hasMsgId) {
      sendColabReplyMessage(ws, clientSessionId, colabMsgId, {
        error: 'Arbitrary JavaScript eval_js() is not supported in DayOS remote runner.',
      });
    }
    if (active) {
      active.onEvent({
        type: 'stream',
        name: 'stderr',
        text: 'Note: arbitrary google.colab.output.eval_js() is not supported in DayOS remote runner.\n',
      });
    }
    return;
  }

  if (hasMsgId) {
    sendColabReplyMessage(ws, clientSessionId, colabMsgId, {
      error: `Colab request "${reqType || 'unknown'}" is not supported in DayOS remote runner.`,
    });
  }
}

export class ColabError extends Error {
  constructor(message, status = 400, code = '') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function colabConfig() {
  const classroomRedirect = process.env.GOOGLE_CLASSROOM_REDIRECT_URI?.trim() || '';
  const derivedRedirect = classroomRedirect.endsWith('/api/integrations/classroom/callback')
    ? classroomRedirect.replace('/api/integrations/classroom/callback', `${COOKIE_PATH}/callback`)
    : '';
  const config = {
    clientId: process.env.GOOGLE_CLIENT_ID?.trim(),
    clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim(),
    appUrl: process.env.GOOGLE_COLAB_APP_URL?.trim() || process.env.GOOGLE_CLASSROOM_APP_URL?.trim(),
    redirectUri: process.env.GOOGLE_COLAB_REDIRECT_URI?.trim() || derivedRedirect,
    key: Buffer.from(process.env.GOOGLE_TOKEN_ENCRYPTION_KEY || '', 'base64'),
    quotaProject: process.env.GOOGLE_COLAB_QUOTA_PROJECT?.trim() || '',
  };
  if (
    !config.clientId ||
    !config.clientSecret ||
    !config.redirectUri ||
    !config.appUrl ||
    config.key.length !== 32
  ) {
    return null;
  }
  if (
    !validateOAuthAppAndRedirect({
      redirectUri: config.redirectUri,
      appUrl: config.appUrl,
      expectedCallbackPath: `${COOKIE_PATH}/callback`,
    })
  ) {
    return null;
  }
  return config;
}

export function encryptColabTokens(tokens, userId, key) {
  return sharedEncryptTokens(tokens, userId, key, 'dayos-colab');
}

export function decryptColabTokens(value, userId, key) {
  try {
    return sharedDecryptTokens(value, userId, key, 'dayos-colab');
  } catch {
    throw new ColabError('Reconnect Google Colab to renew this connection.', 409);
  }
}

function configRequired() {
  const config = colabConfig();
  if (!config) {
    throw new ColabError('Google Colab OAuth is not configured on the DayOS server.', 503);
  }
  return config;
}

function checkedRuntimeId(value) {
  const raw = String(value || '').replace(/^runtimes\//, '');
  if (!/^[a-zA-Z0-9._-]{1,200}$/.test(raw)) {
    throw new ColabError('Invalid Colab runtime identifier.', 400);
  }
  return raw;
}

function checkedDriveId(value) {
  const raw = String(value || '');
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(raw)) {
    throw new ColabError('Invalid Google Drive file identifier.', 400);
  }
  return raw;
}

function checkedOperationPath(name) {
  const clean = String(name || '').replace(/^\/+/, '');
  if (!/^operations\/[a-zA-Z0-9._-]+$/.test(clean)) {
    throw new ColabError('Invalid Colab operation identifier.', 502);
  }
  return clean;
}

function hasColabScope(scopeValue) {
  const granted = new Set(String(scopeValue || '').split(/\s+/).filter(Boolean));
  return granted.has(COLAB_SCOPE);
}

function hasDriveFileScope(scopeValue) {
  const granted = new Set(String(scopeValue || '').split(/\s+/).filter(Boolean));
  return (
    granted.has(DRIVE_FILE_SCOPE) ||
    granted.has('https://www.googleapis.com/auth/drive')
  );
}

function validateProxyUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || ''));
  } catch {
    throw new ColabError('Colab returned an invalid runtime URL.', 502);
  }
  if (url.username || url.password) {
    throw new ColabError('Invalid Colab runtime URL credentials.', 502);
  }
  const allowLocalHttp =
    process.env.NODE_ENV === 'test' &&
    url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !allowLocalHttp) {
    throw new ColabError('Unsafe Colab runtime URL protocol.', 502);
  }
  return url.href.endsWith('/') ? url.href : `${url.href}/`;
}

function toWebSocketUrl(baseHttpsUrl, pathSuffix, queryParams = {}) {
  const url = new URL(pathSuffix.replace(/^\/+/, ''), baseHttpsUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  for (const [k, v] of Object.entries(queryParams)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  }
  return url.href;
}

export function decodeJupyterWsMessage(raw, isBinary = false) {
  if (!isBinary && typeof raw === 'string') {
    return JSON.parse(raw);
  }
  const buf = Buffer.isBuffer(raw)
    ? raw
    : raw instanceof ArrayBuffer
    ? Buffer.from(raw)
    : ArrayBuffer.isView(raw)
    ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
    : Buffer.from(String(raw ?? ''), 'utf8');

  if (buf.length === 0) return null;

  // 1. Plain UTF-8 JSON (text frame or binary-wrapped JSON)
  const firstNonSpace = buf.find((b) => b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d);
  if (firstNonSpace === 0x7b /* '{' */) {
    return JSON.parse(buf.toString('utf8'));
  }

  // 2. Jupyter Default Binary Wire Format: [uint32be nbufs][uint32be off0..][json][buffers...]
  if (buf.length >= 8) {
    const nbufs = buf.readUInt32BE(0);
    if (nbufs >= 1 && nbufs <= 64 && buf.length >= 4 * (nbufs + 1)) {
      const off0 = buf.readUInt32BE(4);
      const off1 = nbufs > 1 ? buf.readUInt32BE(8) : buf.length;
      if (off0 === 4 * (nbufs + 1) && off1 >= off0 && off1 <= buf.length) {
        return JSON.parse(buf.subarray(off0, off1).toString('utf8'));
      }
    }
  }

  // 3. Jupyter v1.kernel.websocket.jupyter.org Binary Wire Format:
  // [uint64le nOffsets][uint64le off0..][channel][header][parent_header][metadata][content]
  if (buf.length >= 48) {
    const count = Number(buf.readBigUInt64LE(0));
    if (count >= 6 && count <= 64 && buf.length >= 8 * (count + 1)) {
      const offsets = [];
      for (let i = 0; i < count; i++) {
        offsets.push(Number(buf.readBigUInt64LE(8 * (i + 1))));
      }
      const expectedFirst = 8 * (count + 1);
      const valid =
        offsets[0] === expectedFirst &&
        offsets.every((o, idx) => o <= buf.length && (idx === 0 || o >= offsets[idx - 1]));
      if (valid) {
        const channel = buf.subarray(offsets[0], offsets[1]).toString('utf8');
        const header = JSON.parse(buf.subarray(offsets[1], offsets[2]).toString('utf8'));
        const parent_header = JSON.parse(buf.subarray(offsets[2], offsets[3]).toString('utf8'));
        const metadata = JSON.parse(buf.subarray(offsets[3], offsets[4]).toString('utf8'));
        const content = JSON.parse(buf.subarray(offsets[4], offsets[5]).toString('utf8'));
        return { channel, header, parent_header, metadata, content };
      }
    }
  }

  throw new Error('Unrecognized Jupyter WebSocket frame');
}

function formatOperationError(error, accelerator = '') {
  const code = Number(error?.code || 0);
  const details = Array.isArray(error?.details) ? error.details : [];
  const info = details.find((d) => d && typeof d.reason === 'string');
  const reason = info?.reason || '';

  if (reason === 'TOO_MANY_ACTIVE_RUNTIMES') {
    return new ColabError(
      'You already have the maximum number of active Colab runtimes. Stop an existing runtime and try again.',
      409,
      reason
    );
  }
  if (reason === 'DENYLISTED') {
    return new ColabError(
      'This Google account is currently restricted from Colab runtimes.',
      403,
      reason
    );
  }
  if (reason === 'QUOTA_EXCEEDED_USAGE_TIME') {
    return new ColabError(
      'Your Colab compute quota/usage limit has been reached for this runtime tier.',
      429,
      reason
    );
  }
  if (code === 9 && accelerator && accelerator !== 'NONE') {
    return new ColabError(
      `The ${accelerator} accelerator is currently unavailable on your Colab tier or region. Try CPU or another GPU.`,
      503,
      reason || 'ACCELERATOR_UNAVAILABLE'
    );
  }
  const msg = String(error?.message || 'Colab could not assign this runtime.');
  return new ColabError(msg, code === 7 ? 403 : code === 8 ? 429 : 502, reason);
}

function parseGoogleApiErrorMessage(status, payload, fallbackMessage) {
  const errObj = payload?.error;
  const msg = typeof errObj?.message === 'string' ? errObj.message : '';
  const details = Array.isArray(errObj?.details) ? errObj.details : [];
  const reason = details.find((d) => typeof d?.reason === 'string')?.reason || '';

  if (status === 401) {
    return new ColabError('Reconnect Google Colab to renew access.', 401);
  }
  if (status === 403) {
    if (/SERVICE_DISABLED|accessNotConfigured/i.test(reason + msg)) {
      return new ColabError(
        'Colab API is not enabled on your Google Cloud project. Enable colaboratory.googleapis.com first.',
        403,
        'API_DISABLED'
      );
    }
    return new ColabError(
      msg ||
        'Google denied Colab API access. Confirm you accepted the Colab Terms of Service on colab.research.google.com and added your account to Test Users.',
      403,
      reason
    );
  }
  if (status === 404) {
    return new ColabError(msg || 'This Colab runtime is no longer active.', 404);
  }
  if (status === 429) {
    return new ColabError(
      msg || 'Google Colab rate limit reached. Wait a moment and try again.',
      429
    );
  }
  return new ColabError(msg || fallbackMessage, status >= 400 && status < 600 ? status : 502);
}

function sanitizeRuntimeSummary(rt, cached = null) {
  const fullName = String(rt?.name || '');
  const id = fullName.replace(/^runtimes\//, '');
  return {
    id,
    name: fullName,
    variant: rt?.runtimeSpec?.variant || 'VARIANT_CPU',
    accelerator: rt?.runtimeSpec?.accelerator || 'NONE',
    shape: rt?.runtimeSpec?.shape || 'SHAPE_STANDARD',
    version: rt?.version || '',
    expireTime: rt?.connectionInfo?.expireTime || '',
    hasConnectionInfo: Boolean(rt?.connectionInfo?.url && rt?.connectionInfo?.token),
    activeKernelId: cached?.kernelId || '',
    sessionPath: cached?.sessionPath || '',
  };
}

function specLabel(specKey) {
  const variant = specKey?.variant || 'VARIANT_CPU';
  const accelerator = specKey?.accelerator || 'NONE';
  const shape = specKey?.shape || 'SHAPE_STANDARD';
  const mem = shape === 'SHAPE_HIGHMEM' ? ' (High-RAM)' : '';
  if (variant === 'VARIANT_CPU' || accelerator === 'NONE') {
    return `CPU${mem}`;
  }
  const kind = variant === 'VARIANT_TPU' ? 'TPU' : 'GPU';
  return `${accelerator} ${kind}${mem}`;
}

export function createColabRouter({
  fetchImpl = globalThis.fetch,
  wsFactory = null,
  pollIntervalMs = 1800,
  sweepIntervalMs = 30_000,
  now = () => Date.now(),
} = {}) {
  const router = Router();
  const oauthBusy = new Set();
  const refreshing = new Map();
  // Keyed by `${userId}:${runtimeId}`
  const runtimeCache = new Map();
  const activeExecutions = new Map();
  const lastPresenceWrite = new Map();
  const missingConnectionUsers = new Set();
  let activeSweepPromise = null;
  let sweepTimer = null;

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Mutations originate from the configured DayOS frontend (including Vite dev server).
  router.use((req, _res, next) => {
    if (['POST', 'DELETE', 'PATCH', 'PUT'].includes(req.method)) {
      const config = configRequired();
      if (req.get('origin') !== new URL(config.appUrl).origin) {
        throw new ColabError('Open this action from DayOS.', 403);
      }
    }
    next();
  });

  async function exclusiveOAuth(userId, action) {
    if (oauthBusy.has(userId)) {
      throw new ColabError('A Google Colab sign-in operation is already running.', 409);
    }
    oauthBusy.add(userId);
    try {
      return await action();
    } finally {
      oauthBusy.delete(userId);
    }
  }

  async function fetchRemote(url, options = {}, timeout = 25000) {
    try {
      return await fetchImpl(url, {
        ...options,
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new ColabError('Google Colab timed out. Please try again.', 504);
      }
      throw new ColabError('Google Colab could not be reached. Please try again.', 502);
    }
  }

  async function tokenExchange(params) {
    const config = configRequired();
    const response = await fetchRemote('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        ...params,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      throw new ColabError(
        'Google Colab authorization expired or was revoked. Reconnect Google Colab.',
        401
      );
    }
    return {
      ...data,
      expires_at: Date.now() + Number(data.expires_in || 3600) * 1000,
    };
  }

  async function getConnectionRow(userId) {
    const row = await queryGet('SELECT * FROM colab_connections WHERE user_id = ?', [userId]);
    if (!row) {
      throw new ColabError('Connect your Google Colab account first.', 409);
    }
    return row;
  }

  async function getAccessToken(userId, force = false) {
    const row = await getConnectionRow(userId);
    const config = configRequired();
    const tokens = decryptColabTokens(row.tokens_encrypted, userId, config.key);
    if (!force && tokens.expires_at > Date.now() + 60_000) {
      return tokens.access_token;
    }
    if (refreshing.has(userId)) {
      return refreshing.get(userId);
    }
    if (!tokens.refresh_token) {
      throw new ColabError('Reconnect Google Colab to keep accessing runtimes.', 401);
    }
    const promise = (async () => {
      const fresh = await tokenExchange({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
      });
      const merged = { ...tokens, ...fresh };
      const result = await runSql(
        `UPDATE colab_connections
         SET tokens_encrypted = ?
         WHERE user_id = ? AND account_id = ? AND tokens_encrypted = ?`,
        [
          encryptColabTokens(merged, userId, config.key),
          userId,
          row.account_id,
          row.tokens_encrypted,
        ]
      );
      if (!result.changes) {
        throw new ColabError('Your Google Colab connection changed. Reload and try again.', 409);
      }
      return merged.access_token;
    })();
    refreshing.set(userId, promise);
    try {
      return await promise;
    } finally {
      refreshing.delete(userId);
    }
  }

  async function colabApi(userId, apiPath, { method = 'GET', query = {}, body = undefined, timeout = 30000 } = {}) {
    const config = configRequired();
    const url = new URL(apiPath.replace(/^\/+/, ''), COLAB_API_BASE);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }

    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await getAccessToken(userId, attempt === 1);
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Colab-Client-Agent': COLAB_AGENT,
        ...(config.quotaProject ? { 'x-goog-user-project': config.quotaProject } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      };
      response = await fetchRemote(
        url.href,
        {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
        timeout
      );
      if (response.status !== 401) break;
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw parseGoogleApiErrorMessage(
        response.status,
        payload,
        'Colab could not complete this request.'
      );
    }
    return payload;
  }

  async function driveApi(userId, urlOrPath, { method = 'GET', query = {}, headers = {}, body = undefined, binary = false, timeout = 30000 } = {}) {
    const url = urlOrPath.startsWith('https://')
      ? new URL(urlOrPath)
      : new URL(urlOrPath.replace(/^\/+/, ''), 'https://www.googleapis.com/drive/v3/');
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }

    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await getAccessToken(userId, attempt === 1);
      response = await fetchRemote(
        url.href,
        {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...headers,
          },
          ...(body !== undefined ? { body } : {}),
        },
        timeout
      );
      if (response.status !== 401) break;
    }

    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw parseGoogleApiErrorMessage(
        response.status,
        payload,
        'Google Drive could not complete this request.'
      );
    }
    return binary ? response : response.json();
  }

  function closeCachedSocket(cacheKey) {
    const entry = runtimeCache.get(cacheKey);
    if (!entry) return;
    if (entry.ws) {
      try {
        entry.ws.removeAllListeners?.();
        entry.ws.close();
      } catch {}
      entry.ws = null;
      entry.wsReady = false;
    }
  }

  function terminateLocalRuntimeState(userId, runtimeId, reason) {
    const cacheKey = `${userId}:${runtimeId}`;
    const active = activeExecutions.get(cacheKey);
    if (active) {
      activeExecutions.delete(cacheKey);
      try {
        active.onError?.(new ColabError(reason, 409));
      } catch {}
    }
    closeCachedSocket(cacheKey);
    runtimeCache.delete(cacheKey);
  }

  async function touchPresence(userId, { force = false } = {}) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return;
    const ts = Math.trunc(Number(now()));
    if (!force && missingConnectionUsers.has(uid)) return;
    const prev = lastPresenceWrite.get(uid);
    if (!force && prev !== undefined && ts >= prev && ts - prev < 15_000) return;
    lastPresenceWrite.set(uid, ts);
    const result = await runSql(
      'UPDATE colab_connections SET last_online_at = ? WHERE user_id = ? AND last_online_at < ?',
      [ts, uid, ts]
    );
    if (result.changes > 0) {
      missingConnectionUsers.delete(uid);
      return;
    }
    const existing = await queryGet('SELECT 1 AS ok FROM colab_connections WHERE user_id = ?', [
      uid,
    ]);
    if (!existing) {
      missingConnectionUsers.add(uid);
    }
  }

  async function upsertTrackedRuntime(userId, rt) {
    const id = String(rt?.name || '').replace(/^runtimes\//, '');
    if (!id) return '';
    await runSql(
      `INSERT INTO colab_active_runtimes (user_id, runtime_id, variant, accelerator, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, runtime_id) DO UPDATE SET
         variant = excluded.variant,
         accelerator = excluded.accelerator`,
      [
        userId,
        id,
        String(rt?.runtimeSpec?.variant || 'VARIANT_CPU'),
        String(rt?.runtimeSpec?.accelerator || 'NONE'),
        new Date(Number(now())).toISOString(),
      ]
    );
    return id;
  }

  async function syncTrackedRuntimes(userId, rawRuntimes) {
    const activeIds = new Set();
    for (const rt of rawRuntimes) {
      const id = await upsertTrackedRuntime(userId, rt);
      if (id) activeIds.add(id);
    }
    const existing = await queryAll(
      'SELECT runtime_id FROM colab_active_runtimes WHERE user_id = ?',
      [userId]
    );
    for (const row of existing) {
      if (!activeIds.has(row.runtime_id)) {
        await runSql('DELETE FROM colab_active_runtimes WHERE user_id = ? AND runtime_id = ?', [
          userId,
          row.runtime_id,
        ]);
      }
    }
  }

  async function untrackRuntime(userId, runtimeId) {
    await runSql('DELETE FROM colab_active_runtimes WHERE user_id = ? AND runtime_id = ?', [
      userId,
      runtimeId,
    ]);
  }

  function closeUserConnections(userId) {
    const prefix = `${userId}:`;
    for (const key of runtimeCache.keys()) {
      if (key.startsWith(prefix)) {
        closeCachedSocket(key);
        runtimeCache.delete(key);
      }
    }
  }

  function cacheRuntimeInfo(userId, rt) {
    const id = String(rt?.name || '').replace(/^runtimes\//, '');
    if (!id) return null;
    const key = `${userId}:${id}`;
    const prev = runtimeCache.get(key) || {};
    let nextConn = prev.connectionInfo || null;
    if (rt?.connectionInfo?.url && rt?.connectionInfo?.token) {
      const validUrl = validateProxyUrl(rt.connectionInfo.url);
      const exp = rt.connectionInfo.expireTime
        ? new Date(rt.connectionInfo.expireTime).getTime()
        : Date.now() + 3600_000;
      nextConn = {
        url: validUrl,
        token: String(rt.connectionInfo.token),
        expireTime: rt.connectionInfo.expireTime || new Date(exp).toISOString(),
        expireTimeMs: Number.isFinite(exp) ? exp : Date.now() + 3600_000,
      };
    }
    const next = {
      ...prev,
      id,
      name: String(rt.name || `runtimes/${id}`),
      runtimeSpec: rt.runtimeSpec || prev.runtimeSpec,
      version: rt.version || prev.version || '',
      connectionInfo: nextConn,
    };
    runtimeCache.set(key, next);
    return next;
  }

  async function ensureRuntimeConnection(userId, runtimeId, { forceRefresh = false } = {}) {
    const id = checkedRuntimeId(runtimeId);
    const key = `${userId}:${id}`;
    const cached = runtimeCache.get(key);
    if (
      !forceRefresh &&
      cached?.connectionInfo?.url &&
      cached?.connectionInfo?.token &&
      Date.now() < cached.connectionInfo.expireTimeMs - TOKEN_REFRESH_SKEW_MS
    ) {
      return cached;
    }
    const rt = await colabApi(userId, `v1beta/runtimes/${encodeURIComponent(id)}`);
    const entry = cacheRuntimeInfo(userId, rt);
    if (!entry?.connectionInfo?.url || !entry?.connectionInfo?.token) {
      throw new ColabError('Colab runtime connection info is not ready yet.', 503);
    }
    return entry;
  }

  async function jupyterFetch(userId, runtimeId, subPath, { method = 'GET', body = undefined, timeout = 30000 } = {}) {
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const entry = await ensureRuntimeConnection(userId, runtimeId, {
        forceRefresh: attempt === 1,
      });
      const url = new URL(subPath.replace(/^\/+/, ''), entry.connectionInfo.url);
      response = await fetchRemote(
        url.href,
        {
          method,
          headers: {
            'X-Colab-Runtime-Proxy-Token': entry.connectionInfo.token,
            'X-Colab-Client-Agent': COLAB_AGENT,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
        timeout
      );
      if (response.status !== 401 && response.status !== 403) break;
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let msg = '';
      try {
        msg = JSON.parse(text)?.message || '';
      } catch {
        msg = text.slice(0, 200);
      }
      throw new ColabError(
        msg || `Runtime Jupyter proxy returned HTTP ${response.status}.`,
        response.status === 404 ? 404 : 502
      );
    }
    if (response.status === 204) return null;
    return response.json().catch(() => ({}));
  }

  async function ensureKernelSession(userId, runtimeId, sessionPath = 'dayos.ipynb') {
    const cleanPath = String(sessionPath || 'dayos.ipynb').slice(0, 240) || 'dayos.ipynb';
    const id = checkedRuntimeId(runtimeId);
    const cacheKey = `${userId}:${id}`;
    const cached = runtimeCache.get(cacheKey);
    if (cached?.kernelId && cached?.sessionPath === cleanPath) {
      try {
        await jupyterFetch(userId, id, `api/kernels/${encodeURIComponent(cached.kernelId)}`);
        return { sessionId: cached.sessionId, kernelId: cached.kernelId, sessionPath: cleanPath };
      } catch {
        closeCachedSocket(cacheKey);
        cached.kernelId = '';
        cached.sessionId = '';
      }
    }

    const sessions = await jupyterFetch(userId, id, 'api/sessions');
    const existing = Array.isArray(sessions)
      ? sessions.find((s) => s?.path === cleanPath && s?.kernel?.id) ||
        sessions.find((s) => s?.kernel?.id)
      : null;

    let session = existing;
    if (!session) {
      session = await jupyterFetch(userId, id, 'api/sessions', {
        method: 'POST',
        body: {
          name: path.posix.basename(cleanPath),
          path: cleanPath,
          type: 'notebook',
          kernel: { name: 'python3' },
        },
      });
    }
    const kernelId = String(session?.kernel?.id || '');
    const sessionId = String(session?.id || '');
    if (!kernelId) {
      throw new ColabError('Could not start a Python kernel on this Colab runtime.', 502);
    }
    const entry = runtimeCache.get(cacheKey) || { id };
    entry.kernelId = kernelId;
    entry.sessionId = sessionId;
    entry.sessionPath = cleanPath;
    runtimeCache.set(cacheKey, entry);
    return { sessionId, kernelId, sessionPath: cleanPath };
  }

  async function ensureKernelSocket(userId, runtimeId, sessionPath = 'dayos.ipynb') {
    const id = checkedRuntimeId(runtimeId);
    const cacheKey = `${userId}:${id}`;
    const { kernelId } = await ensureKernelSession(userId, id, sessionPath);
    const current = runtimeCache.get(cacheKey);

    if (current?.ws && current.ws.readyState === WebSocket.OPEN && current.wsKernelId === kernelId) {
      return { ws: current.ws, kernelId, clientSessionId: current.clientSessionId };
    }
    closeCachedSocket(cacheKey);

    for (let attempt = 0; attempt < 2; attempt++) {
      const entry = await ensureRuntimeConnection(userId, id, { forceRefresh: attempt === 1 });
      const clientSessionId = entry.clientSessionId || crypto.randomUUID();
      const wsUrl = toWebSocketUrl(
        entry.connectionInfo.url,
        `api/kernels/${encodeURIComponent(kernelId)}/channels`,
        { session_id: clientSessionId }
      );
      const wsOptions = {
        headers: {
          'X-Colab-Runtime-Proxy-Token': entry.connectionInfo.token,
          'X-Colab-Client-Agent': COLAB_AGENT,
        },
      };
      const ws = wsFactory ? wsFactory(wsUrl, wsOptions) : new WebSocket(wsUrl, wsOptions);

      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            cleanup();
            reject(new ColabError('Timed out opening Colab kernel channel.', 504));
          }, 15000);
          function cleanup() {
            clearTimeout(timer);
            ws.off?.('open', onOpen);
            ws.off?.('error', onErr);
            ws.off?.('unexpected-response', onUnexpected);
          }
          function onOpen() {
            cleanup();
            resolve();
          }
          function onErr(err) {
            cleanup();
            reject(err);
          }
          function onUnexpected(_req, res) {
            cleanup();
            const err = new ColabError(
              `Kernel channel rejected connection (HTTP ${res?.statusCode || 502}).`,
              res?.statusCode === 401 || res?.statusCode === 403 ? 401 : 502
            );
            reject(err);
          }
          ws.on('open', onOpen);
          ws.on('error', onErr);
          ws.on('unexpected-response', onUnexpected);
        });

        entry.ws = ws;
        entry.wsKernelId = kernelId;
        entry.clientSessionId = clientSessionId;
        runtimeCache.set(cacheKey, entry);

        ws.on('message', (raw, isBinary) => {
          let msg;
          try {
            msg = decodeJupyterWsMessage(raw, isBinary);
          } catch {
            return;
          }
          if (!msg || typeof msg !== 'object') return;

          if (
            (msg?.channel === 'iopub' || msg?.channel === 'stdin') &&
            msg?.header?.msg_type === 'colab_request'
          ) {
            const parentId = msg?.parent_header?.msg_id;
            const parentSession = msg?.parent_header?.session;
            const active = activeExecutions.get(cacheKey);
            if (active && parentId && parentId !== active.msgId) {
              return;
            }
            if (!parentId && parentSession && parentSession !== clientSessionId) {
              return;
            }
            handleColabRequest({ ws, clientSessionId, active, msg });
            return;
          }

          const parentId = msg?.parent_header?.msg_id;
          const active = activeExecutions.get(cacheKey);
          if (!active) return;
          if (
            (parentId && parentId === active.msgId) ||
            (!parentId &&
              msg?.channel === 'iopub' &&
              msg?.header?.msg_type === 'status')
          ) {
            active.onMessage(msg);
          }
        });

        ws.on('close', () => {
          const cur = runtimeCache.get(cacheKey);
          if (cur && cur.ws === ws) {
            cur.ws = null;
          }
          const active = activeExecutions.get(cacheKey);
          if (active) {
            active.onClose();
          }
        });

        ws.on('error', () => {
          const active = activeExecutions.get(cacheKey);
          if (active) {
            active.onError(new ColabError('Colab kernel WebSocket disconnected.', 502));
          }
        });

        return { ws, kernelId, clientSessionId };
      } catch (err) {
        try {
          ws.close();
        } catch {}
        if (attempt === 0 && err?.status === 401) {
          continue;
        }
        throw err instanceof ColabError
          ? err
          : new ColabError('Could not connect to Colab kernel channel.', 502);
      }
    }
    throw new ColabError('Could not authenticate with Colab kernel channel.', 401);
  }

  // ---------------- OAUTH ROUTES ----------------

  router.get('/status', async (req, res) => {
    const config = colabConfig();
    const row = await queryGet(
      `SELECT email, scopes, connected_at, last_online_at, auto_stop_offline_mins,
              last_auto_stop_at, last_auto_stop_reason
       FROM colab_connections WHERE user_id = ?`,
      [req.user.id]
    );
    res.json({
      configured: Boolean(config),
      connected: Boolean(row),
      email: row?.email || '',
      driveFileEnabled: hasDriveFileScope(row?.scopes),
      connectedAt: row?.connected_at || '',
      redirectUri: config?.redirectUri || '',
      quotaProjectConfigured: Boolean(config?.quotaProject),
      autoStopOfflineMins: row ? Number(row.auto_stop_offline_mins ?? 10) : 10,
      lastOnlineAt: Number(row?.last_online_at || 0),
      lastAutoStopAt: row?.last_auto_stop_at || '',
      lastAutoStopReason: row?.last_auto_stop_reason || '',
    });
  });

  router.post('/heartbeat', async (req, res) => {
    await touchPresence(req.user.id, { force: true });
    const row = await queryGet(
      `SELECT last_online_at, auto_stop_offline_mins, last_auto_stop_at, last_auto_stop_reason
       FROM colab_connections WHERE user_id = ?`,
      [req.user.id]
    );
    res.json({
      ok: true,
      connected: Boolean(row),
      lastOnlineAt: Number(row?.last_online_at || 0),
      autoStopOfflineMins: row ? Number(row.auto_stop_offline_mins ?? 10) : 10,
      lastAutoStopAt: row?.last_auto_stop_at || '',
      lastAutoStopReason: row?.last_auto_stop_reason || '',
    });
  });

  router.patch('/settings', async (req, res) => {
    await getConnectionRow(req.user.id);
    const hasMins = Object.prototype.hasOwnProperty.call(req.body || {}, 'autoStopOfflineMins');
    const clearNotice = Boolean(req.body?.clearAutoStopNotice);
    const updates = [];
    const params = [];

    let nextMins = null;
    if (hasMins) {
      const parsed = Number(req.body.autoStopOfflineMins);
      if (!Number.isInteger(parsed) || (parsed !== 0 && (parsed < 1 || parsed > 120))) {
        throw new ColabError(
          'Auto-stop timeout must be 0 (disabled) or between 1 and 120 minutes.',
          400
        );
      }
      nextMins = parsed;
      updates.push('auto_stop_offline_mins = ?');
      params.push(parsed);
      if (parsed > 0) {
        const ts = Math.trunc(Number(now()));
        updates.push('last_online_at = CASE WHEN last_online_at < ? THEN ? ELSE last_online_at END');
        params.push(ts, ts);
        lastPresenceWrite.set(req.user.id, ts);
      }
    }

    if (clearNotice) {
      updates.push("last_auto_stop_at = ''", "last_auto_stop_reason = ''");
    }

    if (updates.length > 0) {
      params.push(req.user.id);
      await runSql(`UPDATE colab_connections SET ${updates.join(', ')} WHERE user_id = ?`, params);
    }

    const row = await queryGet(
      `SELECT last_online_at, auto_stop_offline_mins, last_auto_stop_at, last_auto_stop_reason
       FROM colab_connections WHERE user_id = ?`,
      [req.user.id]
    );
    res.json({
      ok: true,
      autoStopOfflineMins: nextMins ?? Number(row?.auto_stop_offline_mins ?? 10),
      lastOnlineAt: Number(row?.last_online_at || 0),
      lastAutoStopAt: row?.last_auto_stop_at || '',
      lastAutoStopReason: row?.last_auto_stop_reason || '',
    });
  });

  router.post('/connect', async (req, res) => {
    const config = configRequired();
    const { state, browserToken, verifier, challenge } = createPkceChallenge();
    const includeDriveFile = req.body?.includeDriveFile !== false;
    const scopes = [
      ...BASE_SCOPES,
      ...(includeDriveFile ? [DRIVE_FILE_SCOPE] : []),
    ];

    await runSql('DELETE FROM colab_oauth_states WHERE expires_at < ? OR user_id = ?', [
      Date.now(),
      req.user.id,
    ]);
    await runSql(
      `INSERT INTO colab_oauth_states
       (state_hash, user_id, browser_hash, verifier, requested_scopes, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        digest(state),
        req.user.id,
        digest(browserToken),
        verifier,
        scopes.join(' '),
        Date.now() + 10 * 60 * 1000,
      ]
    );
    res.cookie(COOKIE, browserToken, {
      httpOnly: true,
      secure: new URL(config.redirectUri).protocol === 'https:',
      sameSite: 'lax',
      path: COOKIE_PATH,
      maxAge: 10 * 60 * 1000,
    });
    res.json({
      url: buildGoogleAuthUrl({
        clientId: config.clientId,
        redirectUri: config.redirectUri,
        scopes,
        state,
        challenge,
      }),
    });
  });

  router.get('/callback', async (req, res) => {
    const config = configRequired();
    const finish = (result) => {
      const url = new URL(config.appUrl);
      url.searchParams.set('colab', result);
      return res.redirect(303, url.href);
    };

    const state = await queryGet(
      'SELECT * FROM colab_oauth_states WHERE state_hash = ? AND user_id = ?',
      [digest(req.query.state || ''), req.user.id]
    );
    if (
      !state ||
      state.expires_at < Date.now() ||
      !same(state.browser_hash, digest(req.cookies?.[COOKIE] || ''))
    ) {
      return finish('invalid_state');
    }

    const consumed = await runSql('DELETE FROM colab_oauth_states WHERE state_hash = ?', [
      state.state_hash,
    ]);
    res.clearCookie(COOKIE, { path: COOKIE_PATH });
    if (!consumed.changes) return finish('invalid_state');
    if (req.query.error) return finish('denied');
    if (typeof req.query.code !== 'string') return finish('error');

    try {
      await exclusiveOAuth(req.user.id, async () => {
        const tokens = await tokenExchange({
          grant_type: 'authorization_code',
          code: req.query.code,
          redirect_uri: config.redirectUri,
          code_verifier: state.verifier,
        });
        const profileResponse = await fetchRemote(
          'https://openidconnect.googleapis.com/v1/userinfo',
          { headers: { Authorization: `Bearer ${tokens.access_token}` } }
        );
        if (!profileResponse.ok) throw new ColabError('Google account could not be verified.');
        const profile = await profileResponse.json();
        if (!profile.sub || !profile.email || !profile.email_verified) {
          throw new ColabError('A verified Google email is required.');
        }
        if (!hasColabScope(tokens.scope)) {
          console.error('Colab OAuth missing colaboratory scope:', tokens.scope || '');
          return finish('permissions');
        }
        const previous = await queryGet('SELECT * FROM colab_connections WHERE user_id = ?', [
          req.user.id,
        ]);
        if (!tokens.refresh_token && previous?.account_id === profile.sub) {
          tokens.refresh_token = decryptColabTokens(
            previous.tokens_encrypted,
            req.user.id,
            config.key
          ).refresh_token;
        }
        if (!tokens.refresh_token) {
          throw new ColabError('Offline access was not granted.');
        }
        const ts = Math.trunc(Number(now()));
        await runSql(
          `INSERT INTO colab_connections
           (user_id, account_id, email, tokens_encrypted, scopes, connected_at, last_online_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             account_id = excluded.account_id,
             email = excluded.email,
             tokens_encrypted = excluded.tokens_encrypted,
             scopes = excluded.scopes,
             connected_at = excluded.connected_at,
             last_online_at = CASE
               WHEN excluded.last_online_at > colab_connections.last_online_at
               THEN excluded.last_online_at
               ELSE colab_connections.last_online_at
             END`,
          [
            req.user.id,
            profile.sub,
            profile.email,
            encryptColabTokens(tokens, req.user.id, config.key),
            tokens.scope,
            new Date(ts).toISOString(),
            ts,
          ]
        );
        missingConnectionUsers.delete(req.user.id);
        lastPresenceWrite.set(req.user.id, ts);
      });
      if (!res.headersSent) return finish('connected');
    } catch (error) {
      console.error('Colab OAuth callback error:', error instanceof Error ? error.message : error);
      if (!res.headersSent) return finish('error');
    }
  });

  router.post('/disconnect', async (req, res) =>
    exclusiveOAuth(req.user.id, async () => {
      const row = await getConnectionRow(req.user.id);
      let revoked = false;
      try {
        const tokens = decryptColabTokens(row.tokens_encrypted, req.user.id, configRequired().key);
        const response = await fetchRemote('https://oauth2.googleapis.com/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: tokens.refresh_token || tokens.access_token }),
        });
        revoked = response.ok;
      } catch {}
      closeUserConnections(req.user.id);
      await runSql('DELETE FROM colab_active_runtimes WHERE user_id = ?', [req.user.id]);
      await runSql('DELETE FROM colab_connections WHERE user_id = ?', [req.user.id]);
      await runSql('DELETE FROM colab_oauth_states WHERE user_id = ?', [req.user.id]);
      missingConnectionUsers.add(req.user.id);
      lastPresenceWrite.delete(req.user.id);
      res.json({ ok: true, revoked });
    })
  );

  // ---------------- RUNTIME LIFECYCLE ----------------

  router.get('/specs', async (req, res) => {
    const [specsRes, subRes] = await Promise.all([
      colabApi(req.user.id, 'v1beta/runtimespecs'),
      colabApi(req.user.id, 'v1beta/subscription').catch(() => ({ tier: '' })),
    ]);
    const rawSpecs = Array.isArray(specsRes?.runtimeSpecs) ? specsRes.runtimeSpecs : [];
    const specs = rawSpecs.map((entry) => ({
      eligible: Boolean(entry?.eligible),
      variant: entry?.key?.variant || 'VARIANT_CPU',
      accelerator: entry?.key?.accelerator || 'NONE',
      shape: entry?.key?.shape || 'SHAPE_STANDARD',
      label: specLabel(entry?.key),
    }));
    res.json({ specs, tier: subRes?.tier || '' });
  });

  router.get('/runtimes', async (req, res) => {
    const data = await colabApi(req.user.id, 'v1beta/runtimes');
    const raw = Array.isArray(data?.runtimes) ? data.runtimes : [];
    const runtimes = raw.map((rt) => {
      const cached = cacheRuntimeInfo(req.user.id, rt);
      return sanitizeRuntimeSummary(rt, cached);
    });
    await syncTrackedRuntimes(req.user.id, raw);
    await touchPresence(req.user.id, { force: true });
    res.json({ runtimes });
  });

  router.post('/runtimes', async (req, res) => {
    const variant = String(req.body?.variant || 'VARIANT_CPU');
    const accelerator = String(req.body?.accelerator || 'NONE').toUpperCase();
    const shape = String(req.body?.shape || 'SHAPE_STANDARD');
    if (!VALID_VARIANTS.has(variant)) {
      throw new ColabError('Unsupported Colab runtime variant.');
    }
    if (!VALID_SHAPES.has(shape)) {
      throw new ColabError('Unsupported Colab machine shape.');
    }
    if (!/^[A-Z0-9_-]{1,32}$/.test(accelerator)) {
      throw new ColabError('Unsupported Colab accelerator.');
    }

    const requestId = crypto.randomUUID();
    let op = await colabApi(req.user.id, 'v1beta/runtimes', {
      method: 'POST',
      query: { requestId },
      body: {
        runtimeSpec: { variant, accelerator, shape },
      },
      timeout: 35000,
    });

    const maxPolls = 45;
    for (let i = 0; !op?.done && i < maxPolls; i++) {
      const opPath = checkedOperationPath(op?.name);
      await new Promise((r) => setTimeout(r, pollIntervalMs));
      op = await colabApi(req.user.id, `v1/${opPath}`, { timeout: 25000 });
    }

    if (!op?.done) {
      throw new ColabError(
        'Colab runtime creation is still running. Refresh runtimes in a moment.',
        504
      );
    }
    if (op.error) {
      throw formatOperationError(op.error, accelerator);
    }

    let runtime = op.response || {};
    if (runtime?.name && !runtime?.connectionInfo?.url) {
      const id = checkedRuntimeId(runtime.name);
      runtime = await colabApi(req.user.id, `v1beta/runtimes/${encodeURIComponent(id)}`);
    }
    const cached = cacheRuntimeInfo(req.user.id, runtime);
    await upsertTrackedRuntime(req.user.id, runtime);
    const ts = Math.trunc(Number(now()));
    await runSql(
      `UPDATE colab_connections
       SET last_online_at = CASE WHEN last_online_at < ? THEN ? ELSE last_online_at END,
           last_auto_stop_at = '',
           last_auto_stop_reason = ''
       WHERE user_id = ?`,
      [ts, ts, req.user.id]
    );
    lastPresenceWrite.set(req.user.id, ts);
    res.status(201).json({ runtime: sanitizeRuntimeSummary(runtime, cached) });
  });

  router.delete('/runtimes/:runtimeId', async (req, res) => {
    const id = checkedRuntimeId(req.params.runtimeId);
    terminateLocalRuntimeState(req.user.id, id, 'Runtime stopped.');
    try {
      await colabApi(req.user.id, `v1beta/runtimes/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    } catch (err) {
      if (err instanceof ColabError && err.status === 404) {
        await untrackRuntime(req.user.id, id);
        return res.json({ ok: true, alreadyStopped: true });
      }
      throw err;
    }
    await untrackRuntime(req.user.id, id);
    res.json({ ok: true });
  });

  // ---------------- EXECUTION & KERNEL CONTROL ----------------

  router.post('/runtimes/:runtimeId/execute', async (req, res) => {
    const id = checkedRuntimeId(req.params.runtimeId);
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const sessionPath = String(req.body?.sessionPath || 'dayos.ipynb');
    if (code.length > MAX_CODE_CHARS) {
      throw new ColabError('Cell code exceeds maximum length.');
    }

    const cacheKey = `${req.user.id}:${id}`;
    if (activeExecutions.has(cacheKey)) {
      throw new ColabError(
        'A cell is already running on this runtime. Wait for it to finish or click Interrupt.',
        409
      );
    }

    const { ws, kernelId, clientSessionId } = await ensureKernelSocket(
      req.user.id,
      id,
      sessionPath
    );

    const msgId = crypto.randomUUID();
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (payload) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {}
    };

    let finished = false;
    let gotReply = false;
    let gotIdle = false;
    let replyStatus = 'ok';
    let executionCount = null;
    let keepaliveTimer = null;
    let postReplyIdleTimer = null;
    const activeUploads = new Map();
    const uploadMultipleByInputId = new Map();

    const executionRecord = {
      msgId,
      ws,
      clientSessionId,
      pendingUpload: null,
      activeUploads,
      uploadMultipleByInputId,
      onEvent: sendEvent,
      onClose: () => finishError(new ColabError('Kernel connection closed.', 502)),
      onError: (err) => finishError(err),
      onMessage: null,
    };

    const cleanup = ({ aborted = false } = {}) => {
      if (finished) return;
      finished = true;
      if (keepaliveTimer) clearInterval(keepaliveTimer);
      if (postReplyIdleTimer) clearTimeout(postReplyIdleTimer);
      if (aborted && executionRecord.pendingUpload && ws.readyState === WebSocket.OPEN) {
        try {
          sendColabReplyMessage(ws, clientSessionId, executionRecord.pendingUpload.colabMsgId, {
            error: 'File upload cancelled because execution stream closed.',
          });
        } catch {}
      }
      executionRecord.pendingUpload = null;
      activeUploads.clear();
      uploadMultipleByInputId.clear();
      if (activeExecutions.get(cacheKey)?.msgId === msgId) {
        activeExecutions.delete(cacheKey);
      }
      const entry = runtimeCache.get(cacheKey);
      if (entry) entry.pendingStdin = null;
    };

    const finishSuccess = () => {
      if (finished) return;
      cleanup();
      sendEvent({ type: 'done', status: replyStatus, executionCount });
      try {
        if (!res.writableEnded && !res.destroyed) res.end();
      } catch {}
    };

    const finishError = (err) => {
      if (finished) return;
      cleanup();
      sendEvent({
        type: 'error',
        ename: 'ColabConnectionError',
        evalue: err instanceof Error ? err.message : 'Execution interrupted.',
        traceback: [],
      });
      sendEvent({ type: 'done', status: 'error', executionCount });
      try {
        if (!res.writableEnded && !res.destroyed) res.end();
      } catch {}
    };

    executionRecord.onMessage = (msg) => {
      const channel = msg?.channel;
      const msgType = msg?.header?.msg_type;
      const content = msg?.content || {};

      if (channel === 'iopub') {
        if (msgType === 'stream') {
          sendEvent({
            type: 'stream',
            name: content.name === 'stderr' ? 'stderr' : 'stdout',
            text: String(content.text || ''),
          });
        } else if (msgType === 'execute_result') {
          executionCount = content.execution_count ?? executionCount;
          sendEvent({
            type: 'execute_result',
            executionCount: content.execution_count ?? null,
            data: content.data || {},
            metadata: content.metadata || {},
          });
        } else if (msgType === 'display_data' || msgType === 'update_display_data') {
          const htmlData = content?.data?.['text/html'];
          const htmlText = Array.isArray(htmlData)
            ? htmlData.join('')
            : typeof htmlData === 'string'
            ? htmlData
            : '';
          if (htmlText) {
            const inputMatch = htmlText.match(
              /<input\b([^>]*\bid=["'](files-[^"']+)["'][^>]*)>/i
            );
            if (inputMatch) {
              uploadMultipleByInputId.set(inputMatch[2], /\bmultiple\b/i.test(inputMatch[1]));
            }
          }
          sendEvent({
            type: msgType,
            data: content.data || {},
            metadata: content.metadata || {},
            transient: content.transient || {},
          });
        } else if (msgType === 'clear_output') {
          sendEvent({ type: 'clear_output', wait: Boolean(content.wait) });
        } else if (msgType === 'error') {
          sendEvent({
            type: 'error',
            ename: String(content.ename || 'Error'),
            evalue: String(content.evalue || ''),
            traceback: Array.isArray(content.traceback) ? content.traceback : [],
          });
        } else if (msgType === 'status') {
          const state = String(content.execution_state || '');
          sendEvent({ type: 'status', state });
          if (state === 'idle' && (msg?.parent_header?.msg_id === msgId || gotReply)) {
            gotIdle = true;
            if (gotReply) finishSuccess();
          }
        }
      } else if (channel === 'shell' && msgType === 'execute_reply') {
        gotReply = true;
        replyStatus = String(content.status || 'ok');
        executionCount = content.execution_count ?? executionCount;
        if (gotIdle) {
          finishSuccess();
        } else if (!postReplyIdleTimer) {
          // Fallback in case IOPub idle broadcast is dropped by proxy/ZMQ.
          postReplyIdleTimer = setTimeout(() => finishSuccess(), 1500);
        }
      } else if (channel === 'stdin' && msgType === 'input_request') {
        const entry = runtimeCache.get(cacheKey);
        if (entry) {
          entry.pendingStdin = { parentHeader: msg.header, clientSessionId };
        }
        sendEvent({
          type: 'stdin_request',
          prompt: String(content.prompt || ''),
          password: Boolean(content.password),
        });
      }
    };

    activeExecutions.set(cacheKey, executionRecord);

    req.on('aborted', () => cleanup({ aborted: true }));
    res.on('close', () => {
      if (!res.writableEnded) cleanup({ aborted: true });
    });

    keepaliveTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
        void touchPresence(req.user.id).catch(() => {});
      }
    }, 20_000);

    sendEvent({ type: 'started', msgId, kernelId });

    const executeRequest = {
      header: {
        msg_id: msgId,
        username: 'dayos',
        session: clientSessionId,
        date: new Date().toISOString(),
        msg_type: 'execute_request',
        version: '5.3',
      },
      parent_header: {},
      metadata: {},
      content: {
        code,
        silent: false,
        store_history: true,
        user_expressions: {},
        allow_stdin: true,
        stop_on_error: true,
      },
      channel: 'shell',
      buffers: [],
    };

    try {
      ws.send(JSON.stringify(executeRequest));
    } catch (err) {
      finishError(err);
    }
  });

  router.post('/runtimes/:runtimeId/stdin', async (req, res) => {
    const id = checkedRuntimeId(req.params.runtimeId);
    const cacheKey = `${req.user.id}:${id}`;
    const entry = runtimeCache.get(cacheKey);
    if (!entry?.ws || entry.ws.readyState !== WebSocket.OPEN || !entry.pendingStdin) {
      throw new ColabError('No input prompt is currently waiting on this runtime.', 409);
    }
    const { parentHeader, clientSessionId } = entry.pendingStdin;
    entry.pendingStdin = null;
    entry.ws.send(
      JSON.stringify({
        header: {
          msg_id: crypto.randomUUID(),
          username: 'dayos',
          session: clientSessionId,
          date: new Date().toISOString(),
          msg_type: 'input_reply',
          version: '5.3',
        },
        parent_header: parentHeader,
        metadata: {},
        channel: 'stdin',
        content: { value: String(req.body?.value ?? '') },
        buffers: [],
      })
    );
    res.json({ ok: true });
  });

  router.post(
    '/runtimes/:runtimeId/upload',
    colabUploadMiddleware.array('files', 20),
    async (req, res) => {
      const id = checkedRuntimeId(req.params.runtimeId);
      const cacheKey = `${req.user.id}:${id}`;
      const active = activeExecutions.get(cacheKey);
      const pending = active?.pendingUpload;
      if (!active || !pending) {
        throw new ColabError('No file upload prompt is currently waiting on this runtime.', 409);
      }

      const reqMsgId = req.body?.colabMsgId;
      const reqOutputId = String(req.body?.outputId || '');
      if (
        String(pending.colabMsgId) !== String(reqMsgId ?? '') ||
        (reqOutputId && reqOutputId !== pending.outputId)
      ) {
        throw new ColabError('This file upload prompt is no longer active.', 409);
      }

      const rawFiles = Array.isArray(req.files) ? req.files : [];
      if (rawFiles.length === 0) {
        throw new ColabError('Choose at least one file to upload.');
      }
      if (!pending.multiple && rawFiles.length > 1) {
        throw new ColabError('Only a single file can be uploaded for this prompt.');
      }

      let totalBytes = 0;
      const preparedFiles = rawFiles.map((file) => {
        const buf = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer || '');
        totalBytes += buf.length;
        return {
          name: sanitizeColabUploadFilename(file.originalname),
          buffer: buf,
        };
      });
      if (totalBytes > MAX_COLAB_TOTAL_UPLOAD_BYTES) {
        throw new ColabError('Total upload size exceeds the 100 MB limit.', 413);
      }

      if (!active.ws || active.ws.readyState !== WebSocket.OPEN) {
        throw new ColabError('Colab kernel WebSocket is not connected.', 502);
      }

      active.activeUploads.set(pending.outputId, {
        files: preparedFiles,
        fileIndex: 0,
        offset: 0,
        totalBytes,
        sentBytes: 0,
        chunkCount: 0,
      });
      active.pendingUpload = null;

      const sent = sendColabReplyMessage(active.ws, active.clientSessionId, pending.colabMsgId, {
        data: { action: 'starting' },
      });
      if (!sent) {
        active.activeUploads.delete(pending.outputId);
        throw new ColabError('Colab kernel WebSocket disconnected before upload could start.', 502);
      }

      res.json({
        ok: true,
        outputId: pending.outputId,
        files: preparedFiles.map((f) => ({ name: f.name, size: f.buffer.length })),
      });
    }
  );

  router.post('/runtimes/:runtimeId/upload-cancel', async (req, res) => {
    const id = checkedRuntimeId(req.params.runtimeId);
    const cacheKey = `${req.user.id}:${id}`;
    const active = activeExecutions.get(cacheKey);
    if (!active) {
      throw new ColabError('No file upload prompt is currently waiting on this runtime.', 409);
    }
    const reqOutputId = String(req.body?.outputId || '');
    const pending = active.pendingUpload;
    if (
      pending &&
      (!reqOutputId || reqOutputId === pending.outputId) &&
      (req.body?.colabMsgId === undefined ||
        String(req.body.colabMsgId) === String(pending.colabMsgId))
    ) {
      active.pendingUpload = null;
      sendColabReplyMessage(active.ws, active.clientSessionId, pending.colabMsgId, {
        data: { action: 'complete' },
      });
      active.onEvent({
        type: 'colab_upload_done',
        outputId: pending.outputId,
        cancelled: true,
        files: [],
      });
      return res.json({ ok: true, cancelled: true });
    }

    if (reqOutputId && active.activeUploads?.has(reqOutputId)) {
      active.activeUploads.delete(reqOutputId);
      active.onEvent({
        type: 'colab_upload_done',
        outputId: reqOutputId,
        cancelled: true,
        files: [],
      });
      return res.json({ ok: true, cancelled: true });
    }

    throw new ColabError('No file upload prompt is currently waiting on this runtime.', 409);
  });

  router.post('/runtimes/:runtimeId/interrupt', async (req, res) => {
    const id = checkedRuntimeId(req.params.runtimeId);
    const cacheKey = `${req.user.id}:${id}`;
    const active = activeExecutions.get(cacheKey);
    if (active?.pendingUpload) {
      const pending = active.pendingUpload;
      active.pendingUpload = null;
      sendColabReplyMessage(active.ws, active.clientSessionId, pending.colabMsgId, {
        error: 'Upload interrupted by user.',
      });
    }
    active?.activeUploads?.clear?.();
    const { kernelId } = await ensureKernelSession(
      req.user.id,
      id,
      String(req.body?.sessionPath || 'dayos.ipynb')
    );
    await jupyterFetch(
      req.user.id,
      id,
      `api/kernels/${encodeURIComponent(kernelId)}/interrupt`,
      { method: 'POST' }
    );
    res.json({ ok: true, kernelId });
  });

  router.post('/runtimes/:runtimeId/restart', async (req, res) => {
    const id = checkedRuntimeId(req.params.runtimeId);
    const cacheKey = `${req.user.id}:${id}`;
    const active = activeExecutions.get(cacheKey);
    activeExecutions.delete(cacheKey);
    if (active) {
      active.onError(new ColabError('Kernel was restarted.', 409));
    }
    closeCachedSocket(cacheKey);
    const { kernelId } = await ensureKernelSession(
      req.user.id,
      id,
      String(req.body?.sessionPath || 'dayos.ipynb')
    );
    await jupyterFetch(
      req.user.id,
      id,
      `api/kernels/${encodeURIComponent(kernelId)}/restart`,
      { method: 'POST' }
    );
    res.json({ ok: true, kernelId });
  });

  function safeAttachmentHeaders(res, filename, contentType = 'application/octet-stream') {
    const clean =
      String(filename || 'download')
        .replace(/[\r\n"]/g, '_')
        .trim() || 'download';
    const ascii = clean.replace(/[^\x20-\x7e]/g, '_');
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`
    );
    res.setHeader('Cache-Control', 'no-store');
  }

  function normalizeRuntimeFilePath(rawPath) {
    const raw = String(rawPath || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    const parts = raw.split('/').filter(Boolean);
    if (parts.length === 0) return '';
    if (parts.some((p) => p === '..' || p === '.')) {
      throw new ColabError('Invalid runtime file path.', 400);
    }
    return parts.join('/');
  }

  // ---------------- NOTEBOOK PDF EXPORT ----------------

  router.post('/export-pdf', async (req, res) => {
    const {
      title = 'Colab Notebook',
      notebook = null,
      mode = 'both',
      includeMarkdown = true,
      filename = '',
    } = req.body || {};

    if (!notebook || typeof notebook !== 'object' || !Array.isArray(notebook.cells)) {
      throw new ColabError('Provide a valid notebook document to export as PDF.', 400);
    }
    const validMode = mode === 'code' || mode === 'output' ? mode : 'both';
    const pdfBuffer = await renderNotebookToPdf({
      title: String(title || 'Colab Notebook'),
      notebook,
      mode: validMode,
      includeMarkdown: includeMarkdown !== false,
    });

    const outName = filename
      ? sanitizePdfFilename(String(filename).replace(/\.pdf$/i, ''), 'both')
      : sanitizePdfFilename(String(title || 'notebook'), validMode);
    safeAttachmentHeaders(res, outName, 'application/pdf');
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.send(pdfBuffer);
  });

  // ---------------- RUNTIME FILES ----------------

  router.get('/runtimes/:runtimeId/files', async (req, res) => {
    const id = checkedRuntimeId(req.params.runtimeId);
    const dir = String(req.query.path || '')
      .replace(/^\/+/, '')
      .replace(/\.\./g, '');
    const data = await jupyterFetch(
      req.user.id,
      id,
      `api/contents/${dir.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`
    );
    const items = Array.isArray(data?.content)
      ? data.content.map((entry) => ({
          name: entry.name,
          path: entry.path,
          type: entry.type,
          size: entry.size ?? null,
          lastModified: entry.last_modified || '',
        }))
      : [];
    res.json({ path: data?.path || '', items });
  });

  router.get('/runtimes/:runtimeId/files/download', async (req, res) => {
    const id = checkedRuntimeId(req.params.runtimeId);
    const filePath = normalizeRuntimeFilePath(req.query.path);
    if (!filePath) {
      throw new ColabError('Specify a runtime file path to download.', 400);
    }
    const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
    const baseName = path.posix.basename(filePath);

    // 1. Prefer raw streaming via Jupyter's files/<path>?download=1 endpoint
    let rawResp = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const entry = await ensureRuntimeConnection(req.user.id, id, {
        forceRefresh: attempt === 1,
      });
      const url = new URL(`files/${encodedPath}?download=1`, entry.connectionInfo.url);
      rawResp = await fetchRemote(
        url.href,
        {
          method: 'GET',
          headers: {
            'X-Colab-Runtime-Proxy-Token': entry.connectionInfo.token,
            'X-Colab-Client-Agent': COLAB_AGENT,
            Accept: '*/*',
          },
        },
        120000
      );
      if (rawResp.status !== 401 && rawResp.status !== 403) break;
    }

    if (rawResp && rawResp.ok) {
      const contentType = rawResp.headers.get('content-type') || 'application/octet-stream';
      const contentLen = rawResp.headers.get('content-length');
      safeAttachmentHeaders(res, baseName, contentType);
      if (contentLen && /^\d+$/.test(contentLen)) {
        res.setHeader('Content-Length', contentLen);
      }
      const ab = await rawResp.arrayBuffer();
      const buf = Buffer.from(ab);
      if (!contentLen) res.setHeader('Content-Length', String(buf.length));
      res.send(buf);
      return;
    }

    // 2. Fallback to Jupyter contents API (supports text, base64, and notebook JSON)
    const data = await jupyterFetch(
      req.user.id,
      id,
      `api/contents/${encodedPath}?content=1`,
      { timeout: 120000 }
    );
    if (!data || data.type === 'directory') {
      throw new ColabError('Directories cannot be downloaded directly.', 400);
    }

    let buf;
    let contentType = data.mimetype || 'application/octet-stream';
    if (data.format === 'base64') {
      buf = Buffer.from(String(data.content || ''), 'base64');
    } else if (data.format === 'json') {
      buf = Buffer.from(JSON.stringify(data.content ?? {}, null, 2), 'utf8');
      contentType = data.mimetype || 'application/json; charset=utf-8';
    } else {
      buf = Buffer.from(String(data.content ?? ''), 'utf8');
      contentType = data.mimetype || 'text/plain; charset=utf-8';
    }

    safeAttachmentHeaders(res, data.name || baseName, contentType);
    res.setHeader('Content-Length', String(buf.length));
    res.send(buf);
  });

  router.post('/runtimes/:runtimeId/files/push-resource', async (req, res) => {
    const id = checkedRuntimeId(req.params.runtimeId);
    const fileId = Number(req.body?.fileId);
    if (!Number.isFinite(fileId) || fileId <= 0) {
      throw new ColabError('Choose a valid DayOS resource file.');
    }
    const file = await queryGet(
      'SELECT * FROM subject_files WHERE id = ? AND user_id = ?',
      [fileId, req.user.id]
    );
    if (!file) throw new ColabError('DayOS file not found.', 404);
    if (Number(file.size_bytes) > MAX_RUNTIME_UPLOAD_BYTES) {
      throw new ColabError('Files larger than 10 MB cannot be pushed directly to Colab runtime.');
    }

    let bytes = null;
    const absPath = path.resolve(FILES_ROOT, String(file.stored_path || ''));
    try {
      bytes = await fs.readFile(absPath);
    } catch {}
    if (!bytes && isS3Configured()) {
      try {
        bytes = await s3GetObject(file.stored_path);
      } catch {}
    }
    if (!bytes) {
      const chunks = await queryAll(
        'SELECT data FROM subject_file_chunks WHERE file_id = ? ORDER BY chunk_index ASC',
        [file.id]
      );
      if (chunks?.length) {
        bytes = Buffer.concat(chunks.map((c) => Buffer.from(c.data)));
      }
    }
    if (!bytes) throw new ColabError('File bytes are unavailable.', 404);
    if (bytes.length > MAX_RUNTIME_UPLOAD_BYTES) {
      throw new ColabError('Files larger than 10 MB cannot be pushed directly to Colab runtime.');
    }

    const safeName = path.posix
      .basename(String(file.original_name || 'resource'))
      .replace(/[^a-zA-Z0-9._-]/g, '_');
    const targetPath = String(req.body?.targetName || safeName)
      .replace(/^\/+/, '')
      .replace(/\.\./g, '')
      .replace(/[^a-zA-Z0-9._/-]/g, '_') || safeName;

    await jupyterFetch(
      req.user.id,
      id,
      `api/contents/${targetPath.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`,
      {
        method: 'PUT',
        body: {
          name: path.posix.basename(targetPath),
          path: targetPath,
          type: 'file',
          format: 'base64',
          content: bytes.toString('base64'),
        },
        timeout: 45000,
      }
    );

    res.json({ ok: true, path: targetPath, sizeBytes: bytes.length });
  });

  // ---------------- GOOGLE DRIVE .IPYNB (drive.file) ----------------

  router.get('/drive/notebooks', async (req, res) => {
    const row = await getConnectionRow(req.user.id);
    if (!hasDriveFileScope(row.scopes)) {
      throw new ColabError(
        'Enable Google Drive permission when connecting Colab to list or save Drive notebooks.',
        403
      );
    }
    const q =
      "(mimeType='application/vnd.google.colaboratory' or mimeType='application/x-ipynb+json' or name contains '.ipynb') and trashed=false";
    const data = await driveApi(req.user.id, 'files', {
      query: {
        q,
        pageSize: 30,
        orderBy: 'modifiedTime desc',
        fields: 'files(id,name,mimeType,modifiedTime,size,webViewLink)',
      },
    });
    const files = (data?.files || []).map((f) => ({
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      modifiedTime: f.modifiedTime || '',
      size: Number(f.size || 0),
      colabUrl: safeUrl(`https://colab.research.google.com/drive/${encodeURIComponent(f.id)}`),
    }));
    res.json({ files });
  });

  router.get('/drive/notebooks/:fileId', async (req, res) => {
    const id = checkedDriveId(req.params.fileId);
    const [meta, mediaRes] = await Promise.all([
      driveApi(req.user.id, `files/${encodeURIComponent(id)}`, {
        query: { fields: 'id,name,mimeType,modifiedTime' },
      }),
      driveApi(req.user.id, `files/${encodeURIComponent(id)}`, {
        query: { alt: 'media' },
        binary: true,
      }),
    ]);
    const text = await mediaRes.text();
    let notebook;
    try {
      notebook = JSON.parse(text);
    } catch {
      throw new ColabError('This Drive file is not valid JSON notebook (.ipynb) data.', 422);
    }
    res.json({
      id: meta.id,
      name: meta.name || 'notebook.ipynb',
      modifiedTime: meta.modifiedTime || '',
      colabUrl: safeUrl(`https://colab.research.google.com/drive/${encodeURIComponent(meta.id)}`),
      notebook,
    });
  });

  router.post('/drive/notebooks', async (req, res) => {
    const row = await getConnectionRow(req.user.id);
    if (!hasDriveFileScope(row.scopes)) {
      throw new ColabError(
        'Reconnect Colab with Google Drive permission enabled to save notebooks to Drive.',
        403
      );
    }
    const rawName = String(req.body?.name || 'DayOS Notebook.ipynb').trim() || 'DayOS Notebook.ipynb';
    const name = rawName.toLowerCase().endsWith('.ipynb') ? rawName : `${rawName}.ipynb`;
    const notebook = req.body?.notebook;
    if (!notebook || typeof notebook !== 'object' || !Array.isArray(notebook.cells)) {
      throw new ColabError('Provide a valid .ipynb notebook object.');
    }
    const contentJson = JSON.stringify(notebook, null, 2);
    const driveFileId = req.body?.driveFileId ? checkedDriveId(req.body.driveFileId) : '';

    let saved;
    if (driveFileId) {
      saved = await driveApi(
        req.user.id,
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(driveFileId)}?uploadType=media&fields=id,name,modifiedTime`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/vnd.google.colaboratory' },
          body: contentJson,
        }
      );
    } else {
      const boundary = `dayos-colab-${crypto.randomUUID()}`;
      const metadataPart = JSON.stringify({
        name,
        mimeType: 'application/vnd.google.colaboratory',
      });
      const multipartBody = [
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        metadataPart,
        `--${boundary}`,
        'Content-Type: application/vnd.google.colaboratory',
        '',
        contentJson,
        `--${boundary}--`,
        '',
      ].join('\r\n');
      saved = await driveApi(
        req.user.id,
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime',
        {
          method: 'POST',
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
          body: multipartBody,
        }
      );
    }

    res.status(driveFileId ? 200 : 201).json({
      id: saved.id,
      name: saved.name || name,
      modifiedTime: saved.modifiedTime || '',
      colabUrl: safeUrl(`https://colab.research.google.com/drive/${encodeURIComponent(saved.id)}`),
    });
  });

  async function sweepOfflineRuntimes() {
    if (activeSweepPromise) return activeSweepPromise;
    activeSweepPromise = (async () => {
      if (!colabConfig()) {
        return { checked: 0, stopped: [], errors: [] };
      }
      const ts = Math.trunc(Number(now()));
      const candidates = await queryAll(
        `SELECT r.user_id, r.runtime_id, c.last_online_at, c.auto_stop_offline_mins
         FROM colab_active_runtimes r
         JOIN colab_connections c ON c.user_id = r.user_id
         WHERE c.auto_stop_offline_mins > 0
           AND c.last_online_at > 0`
      );
      const stopped = [];
      const errors = [];
      for (const row of candidates) {
        const timeoutMs = Number(row.auto_stop_offline_mins) * 60_000;
        if (ts - Number(row.last_online_at) < timeoutMs) continue;

        // Re-check latest presence before issuing remote DELETE to avoid racing a fresh heartbeat.
        const fresh = await queryGet(
          'SELECT last_online_at, auto_stop_offline_mins FROM colab_connections WHERE user_id = ?',
          [row.user_id]
        );
        const freshMins = Number(fresh?.auto_stop_offline_mins || 0);
        const freshLastOnline = Number(fresh?.last_online_at || 0);
        if (!fresh || freshMins <= 0 || freshLastOnline <= 0) continue;
        if (Number(now()) - freshLastOnline < freshMins * 60_000) continue;

        const id = checkedRuntimeId(row.runtime_id);
        const reason = `Stopped automatically after ${freshMins} min offline.`;
        terminateLocalRuntimeState(row.user_id, id, reason);
        try {
          await colabApi(row.user_id, `v1beta/runtimes/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          });
          await untrackRuntime(row.user_id, id);
          const stoppedAt = new Date(Number(now())).toISOString();
          await runSql(
            'UPDATE colab_connections SET last_auto_stop_at = ?, last_auto_stop_reason = ? WHERE user_id = ?',
            [stoppedAt, reason, row.user_id]
          );
          stopped.push({ userId: row.user_id, runtimeId: id, stoppedAt });
        } catch (err) {
          if (
            err instanceof ColabError &&
            (err.status === 404 || err.status === 401 || err.status === 409)
          ) {
            await untrackRuntime(row.user_id, id);
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`Colab offline auto-stop failed for user ${row.user_id} runtime ${id}:`, msg);
            errors.push({ userId: row.user_id, runtimeId: id, error: msg });
          }
        }
      }
      return { checked: candidates.length, stopped, errors };
    })();
    try {
      return await activeSweepPromise;
    } finally {
      activeSweepPromise = null;
    }
  }

  if (sweepIntervalMs > 0) {
    sweepTimer = setInterval(() => {
      void sweepOfflineRuntimes().catch((err) => {
        console.warn('Colab offline sweep error:', err instanceof Error ? err.message : err);
      });
    }, sweepIntervalMs);
    sweepTimer.unref?.();
  }

  router.touchPresence = (userId) => {
    void touchPresence(userId).catch(() => {});
  };
  router.sweepOfflineRuntimes = sweepOfflineRuntimes;
  router.stopSweeper = () => {
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
  };

  router.use((error, _req, res, _next) => {
    if (res.headersSent) {
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
    }
    if (error?.name === 'MulterError') {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      const message =
        error.code === 'LIMIT_FILE_SIZE'
          ? 'Uploaded file exceeds the 50 MB size limit.'
          : error.code === 'LIMIT_FILE_COUNT'
          ? 'Too many files selected (maximum 20).'
          : error.message || 'Invalid file upload.';
      return res.status(status).json({ error: message, code: error.code || '' });
    }
    const status = error instanceof ColabError ? error.status : 500;
    const message =
      error instanceof ColabError
        ? error.message
        : 'Colab could not complete this action. Please try again.';
    res.status(status).json({ error: message, code: error?.code || '' });
  });

  return router;
}
