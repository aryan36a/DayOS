import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dayos-colab-test-'));
Object.assign(process.env, {
  DATA_DIR: scratch,
  FILES_DIR: path.join(scratch, 'files'),
  TURSO_DATABASE_URL: '',
  TURSO_AUTH_TOKEN: '',
  S3_BUCKET: '',
  NODE_ENV: 'test',
  GOOGLE_CLIENT_ID: 'test-client',
  GOOGLE_CLIENT_SECRET: 'test-secret',
  GOOGLE_CLASSROOM_APP_URL: 'http://localhost:5173',
  GOOGLE_CLASSROOM_REDIRECT_URI: 'http://localhost:3001/api/integrations/classroom/callback',
  GOOGLE_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
});

const db = await import('./db.mjs');
const { decryptTokens } = await import('./classroom.mjs');
const { createColabRouter, colabConfig, encryptColabTokens, decryptColabTokens, decodeJupyterWsMessage } = await import(
  './colab.mjs'
);

let server;
let base;
let grantedScopes = '';
let userEmail = 'personal.colab@gmail.com';
let pollCount = 0;
let createFailureMode = '';
let createdDriveFiles = 0;
let kernelInterrupted = false;
let kernelRestarted = false;
let lastWsHeaders = null;
let lastPushedContent = null;
let wsMode = 'normal';
let colabUploadMultiple = true;
let colabUploadReceived = {};
let lastUnsupportedReply = null;
let virtualNow = Date.now();
let colabRouter = null;
const deletedRuntimeIds = [];
const expiredRuntimeIds = new Set();

class MockWebSocket extends EventEmitter {
  static OPEN = 1;
  constructor(url, options) {
    super();
    this.url = url;
    this.options = options;
    lastWsHeaders = options?.headers || null;
    this.readyState = 1;
    this.sent = [];
    queueMicrotask(() => this.emit('open'));
  }
  send(raw) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);

    if (msg.header?.msg_type === 'execute_request') {
      const parentHeader = msg.header;
      const emitMsg = (payload) =>
        this.emit('message', JSON.stringify(payload), false);

      queueMicrotask(() => {
        if (wsMode === 'hang') return;
        emitMsg({
          channel: 'iopub',
          parent_header: parentHeader,
          header: { msg_type: 'status', msg_id: crypto.randomUUID() },
          content: { execution_state: 'busy' },
        });

        if (wsMode === 'colab_auth') {
          emitMsg({
            channel: 'stdin',
            parent_header: parentHeader,
            header: { msg_type: 'colab_request', msg_id: crypto.randomUUID() },
            metadata: { colab_request_type: 'request_auth', colab_msg_id: 99 },
            content: { request: { authType: 'dfs_ephemeral' } },
          });
          // Also verify real-world iopub colab_request without parent msg_id is handled.
          emitMsg({
            channel: 'iopub',
            parent_header: { session: parentHeader.session },
            header: { msg_type: 'colab_request', msg_id: crypto.randomUUID() },
            metadata: { colab_request_type: 'request_auth', colab_msg_id: 100 },
            content: { request: { authType: 'auth_user_ephemeral' } },
          });
          setTimeout(() => {
            emitMsg({
              channel: 'shell',
              parent_header: parentHeader,
              header: { msg_type: 'execute_reply', msg_id: crypto.randomUUID() },
              content: { status: 'ok', execution_count: 2 },
            });
            emitMsg({
              channel: 'iopub',
              parent_header: parentHeader,
              header: { msg_type: 'status', msg_id: crypto.randomUUID() },
              content: { execution_state: 'idle' },
            });
          }, 25);
          return;
        }

        if (wsMode === 'colab_eval_unsupported') {
          emitMsg({
            channel: 'iopub',
            parent_header: parentHeader,
            header: { msg_type: 'colab_request', msg_id: crypto.randomUUID() },
            metadata: { colab_request_type: 'cell_javascript_eval', colab_msg_id: 55 },
            content: { request: { script: '1 + 1' } },
          });
          setTimeout(() => {
            emitMsg({
              channel: 'shell',
              parent_header: parentHeader,
              header: { msg_type: 'execute_reply', msg_id: crypto.randomUUID() },
              content: { status: 'ok', execution_count: 4 },
            });
            emitMsg({
              channel: 'iopub',
              parent_header: parentHeader,
              header: { msg_type: 'status', msg_id: crypto.randomUUID() },
              content: { execution_state: 'idle' },
            });
          }, 25);
          return;
        }

        if (wsMode === 'files_upload') {
          colabUploadReceived = {};
          const uploadUuid = 'test-upload-uuid-1';
          const inputId = `files-${uploadUuid}`;
          const outputId = `result-${uploadUuid}`;
          emitMsg({
            channel: 'iopub',
            parent_header: parentHeader,
            header: { msg_type: 'display_data', msg_id: crypto.randomUUID() },
            content: {
              data: {
                'text/html': `<input type="file" id="${inputId}" name="files[]" ${
                  colabUploadMultiple ? 'multiple' : ''
                } disabled /><output id="${outputId}">Upload widget is only available when the cell has been executed in the current browser session. Please rerun this cell to enable.</output>`,
              },
              metadata: {},
            },
          });
          emitMsg({
            channel: 'iopub',
            parent_header: parentHeader,
            header: { msg_type: 'colab_request', msg_id: crypto.randomUUID() },
            metadata: { colab_request_type: 'cell_javascript_eval', colab_msg_id: 1 },
            content: {
              request: {
                script: `google.colab._files._uploadFiles("${inputId}", "${outputId}")`,
              },
            },
          });
          return;
        }

        if (wsMode === 'stdin') {
          emitMsg({
            channel: 'stdin',
            parent_header: parentHeader,
            header: { msg_type: 'input_request', msg_id: crypto.randomUUID() },
            content: { prompt: 'Your name: ', password: false },
          });
          return;
        }

        emitMsg({
          channel: 'iopub',
          parent_header: parentHeader,
          header: { msg_type: 'stream', msg_id: crypto.randomUUID() },
          content: { name: 'stdout', text: 'Hello from Colab!\n' },
        });
        // Also verify binary Jupyter frames are decoded on real Colab kernels.
        this.emit(
          'message',
          encodeJupyterDefaultBinary({
            channel: 'iopub',
            parent_header: parentHeader,
            header: { msg_type: 'display_data', msg_id: crypto.randomUUID() },
            content: { data: { 'image/png': 'iVBORw0KGgo=' }, metadata: {} },
          }),
          true
        );
        emitMsg({
          channel: 'shell',
          parent_header: parentHeader,
          header: { msg_type: 'execute_reply', msg_id: crypto.randomUUID() },
          content: { status: 'ok', execution_count: 1 },
        });
        emitMsg({
          channel: 'iopub',
          parent_header: parentHeader,
          header: { msg_type: 'status', msg_id: crypto.randomUUID() },
          content: { execution_state: 'idle' },
        });
      });
    } else if (msg.header?.msg_type === 'input_reply' && wsMode === 'stdin') {
      const val = msg.content?.value || '';
      const lastExec = [...this.sent]
        .reverse()
        .find((m) => m.header?.msg_type === 'execute_request');
      const parentHeader = lastExec?.header || {};
      queueMicrotask(() => {
        this.emit(
          'message',
          JSON.stringify({
            channel: 'iopub',
            parent_header: parentHeader,
            header: { msg_type: 'stream', msg_id: crypto.randomUUID() },
            content: { name: 'stdout', text: `Hi ${val}\n` },
          }),
          false
        );
        this.emit(
          'message',
          JSON.stringify({
            channel: 'shell',
            parent_header: parentHeader,
            header: { msg_type: 'execute_reply', msg_id: crypto.randomUUID() },
            content: { status: 'ok', execution_count: 3 },
          }),
          false
        );
        this.emit(
          'message',
          JSON.stringify({
            channel: 'iopub',
            parent_header: parentHeader,
            header: { msg_type: 'status', msg_id: crypto.randomUUID() },
            content: { execution_state: 'idle' },
          }),
          false
        );
      });
    } else if (
      msg.header?.msg_type === 'input_reply' &&
      msg.content?.value?.type === 'colab_reply'
    ) {
      const val = msg.content.value;
      if (wsMode === 'colab_eval_unsupported') {
        lastUnsupportedReply = val;
        return;
      }
      if (wsMode === 'files_upload') {
        const lastExec = [...this.sent]
          .reverse()
          .find((m) => m.header?.msg_type === 'execute_request');
        const parentHeader = lastExec?.header || {};
        const outputId = 'result-test-upload-uuid-1';
        const data = val.data || {};
        if (data.action === 'append' && data.file) {
          const prev = colabUploadReceived[data.file] || Buffer.alloc(0);
          colabUploadReceived[data.file] = Buffer.concat([
            prev,
            Buffer.from(String(data.data || ''), 'base64'),
          ]);
        }
        queueMicrotask(() => {
          if (data.action === 'starting' || data.action === 'append') {
            const nextMsgId = Number(val.colab_msg_id || 0) + 1;
            this.emit(
              'message',
              JSON.stringify({
                channel: 'iopub',
                parent_header: parentHeader,
                header: { msg_type: 'colab_request', msg_id: crypto.randomUUID() },
                metadata: {
                  colab_request_type: 'cell_javascript_eval',
                  colab_msg_id: nextMsgId,
                },
                content: {
                  request: {
                    script: `google.colab._files._uploadFilesContinue("${outputId}")`,
                  },
                },
              }),
              false
            );
            return;
          }
          if (data.action === 'complete') {
            const names = Object.keys(colabUploadReceived);
            if (names.length > 0) {
              this.emit(
                'message',
                JSON.stringify({
                  channel: 'iopub',
                  parent_header: parentHeader,
                  header: { msg_type: 'stream', msg_id: crypto.randomUUID() },
                  content: {
                    name: 'stdout',
                    text: names.map((n) => `Saving ${n} to ${n}\n`).join(''),
                  },
                }),
                false
              );
            }
            this.emit(
              'message',
              JSON.stringify({
                channel: 'shell',
                parent_header: parentHeader,
                header: { msg_type: 'execute_reply', msg_id: crypto.randomUUID() },
                content: { status: 'ok', execution_count: 5 },
              }),
              false
            );
            this.emit(
              'message',
              JSON.stringify({
                channel: 'iopub',
                parent_header: parentHeader,
                header: { msg_type: 'status', msg_id: crypto.randomUUID() },
                content: { execution_state: 'idle' },
              }),
              false
            );
          }
        });
      }
    }
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

async function googleMock(input, options = {}) {
  const url = new URL(input);
  if (url.href === 'https://oauth2.googleapis.com/token') {
    return json({
      access_token: 'colab-access-token',
      refresh_token: 'colab-refresh-token',
      expires_in: 3600,
      scope: grantedScopes,
    });
  }
  if (url.href === 'https://openidconnect.googleapis.com/v1/userinfo') {
    return json({ sub: 'colab-user-1', email: userEmail, email_verified: true });
  }
  if (url.href === 'https://oauth2.googleapis.com/revoke') {
    return json({});
  }

  if (url.hostname === 'colaboratory.googleapis.com') {
    assert.equal(options.headers.Authorization, 'Bearer colab-access-token');
    if (url.pathname === '/v1beta/runtimespecs') {
      return json({
        runtimeSpecs: [
          { eligible: true, key: { variant: 'VARIANT_CPU', accelerator: 'NONE', shape: 'SHAPE_STANDARD' } },
          { eligible: true, key: { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' } },
          { eligible: false, key: { variant: 'VARIANT_GPU', accelerator: 'A100', shape: 'SHAPE_HIGHMEM' } },
        ],
      });
    }
    if (url.pathname === '/v1beta/subscription') {
      return json({ name: 'subscription', tier: 'SUBSCRIPTION_TIER_NONE' });
    }
    if (url.pathname === '/v1beta/runtimes' && options.method === 'GET') {
      return json({
        runtimes: [
          {
            name: 'runtimes/rt-cpu-1',
            runtimeSpec: { variant: 'VARIANT_CPU', accelerator: 'NONE', shape: 'SHAPE_STANDARD' },
            connectionInfo: {
              url: 'http://127.0.0.1:9999/proxy/rt-cpu-1',
              token: 'secret-proxy-token-123',
              expireTime: new Date(Date.now() + 3600_000).toISOString(),
            },
          },
        ],
      });
    }
    if (url.pathname === '/v1beta/runtimes' && options.method === 'POST') {
      pollCount = 0;
      return json({ name: 'operations/op-1', done: false });
    }
    if (url.pathname === '/v1/operations/op-1') {
      pollCount++;
      if (pollCount < 2) return json({ name: 'operations/op-1', done: false });
      if (createFailureMode === 'too_many') {
        return json({
          name: 'operations/op-1',
          done: true,
          error: {
            code: 9,
            message: 'Too many active runtimes',
            details: [{ reason: 'TOO_MANY_ACTIVE_RUNTIMES' }],
          },
        });
      }
      return json({
        name: 'operations/op-1',
        done: true,
        response: {
          name: 'runtimes/rt-gpu-2',
          runtimeSpec: { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' },
          connectionInfo: {
            url: 'http://127.0.0.1:9999/proxy/rt-gpu-2',
            token: 'secret-proxy-token-gpu',
            expireTime: new Date(Date.now() + 3600_000).toISOString(),
          },
        },
      });
    }
    if (url.pathname.startsWith('/v1beta/runtimes/') && options.method === 'DELETE') {
      const targetId = decodeURIComponent(url.pathname.slice('/v1beta/runtimes/'.length));
      if (expiredRuntimeIds.has(targetId)) {
        return json({ error: { message: 'Not found' } }, 404);
      }
      deletedRuntimeIds.push(targetId);
      return json({});
    }
    if (url.pathname === '/v1beta/runtimes/rt-cpu-1') {
      return json({
        name: 'runtimes/rt-cpu-1',
        runtimeSpec: { variant: 'VARIANT_CPU', accelerator: 'NONE', shape: 'SHAPE_STANDARD' },
        connectionInfo: {
          url: 'http://127.0.0.1:9999/proxy/rt-cpu-1',
          token: 'secret-proxy-token-123',
          expireTime: new Date(Date.now() + 3600_000).toISOString(),
        },
      });
    }
  }

  // Jupyter Server Proxy mock
  if (url.hostname === '127.0.0.1' && url.port === '9999') {
    assert.ok(options.headers['X-Colab-Runtime-Proxy-Token']);
    if (url.pathname.endsWith('/api/sessions') && options.method === 'GET') {
      return json([{ id: 'sess-1', path: 'dayos.ipynb', kernel: { id: 'kern-1', name: 'python3' } }]);
    }
    if (url.pathname.endsWith('/api/kernels/kern-1') && options.method === 'GET') {
      return json({ id: 'kern-1', name: 'python3', execution_state: 'idle' });
    }
    if (url.pathname.endsWith('/api/kernels/kern-1/interrupt')) {
      kernelInterrupted = true;
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/api/kernels/kern-1/restart')) {
      kernelRestarted = true;
      return json({ id: 'kern-1' });
    }
    if (url.pathname.includes('/files/')) {
      if (url.pathname.endsWith('/content/model.bin')) {
        return new Response(Buffer.from([0x01, 0x02, 0x03, 0x04]), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        });
      }
      return new Response('Not found', { status: 404 });
    }
    if (url.pathname.includes('/api/contents/')) {
      if (options.method === 'PUT') {
        lastPushedContent = JSON.parse(options.body);
        return json({ name: 'iris.csv', path: 'iris.csv', type: 'file' }, 201);
      }
      if (url.pathname.endsWith('/fallback.csv')) {
        return json({
          name: 'fallback.csv',
          path: 'content/fallback.csv',
          type: 'file',
          format: 'text',
          mimetype: 'text/csv',
          content: 'a,b\n1,2\n',
        });
      }
      if (url.pathname.endsWith('/mydir')) {
        return json({
          name: 'mydir',
          path: 'content/mydir',
          type: 'directory',
          content: [],
        });
      }
      return json({
        path: '',
        content: [{ name: 'iris.csv', path: 'iris.csv', type: 'file', size: 12 }],
      });
    }
  }

  // Drive API mock
  if (url.hostname === 'www.googleapis.com' && url.pathname.startsWith('/drive/v3/files')) {
    if (url.pathname === '/drive/v3/files') {
      return json({
        files: [
          {
            id: 'drv-nb-1',
            name: 'Lab1.ipynb',
            mimeType: 'application/vnd.google.colaboratory',
            size: 1024,
          },
        ],
      });
    }
    if (url.pathname === '/drive/v3/files/drv-nb-1' && url.searchParams.get('alt') === 'media') {
      return json({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] });
    }
    if (url.pathname === '/drive/v3/files/drv-nb-1') {
      return json({
        id: 'drv-nb-1',
        name: 'Lab1.ipynb',
        mimeType: 'application/vnd.google.colaboratory',
      });
    }
  }
  if (url.hostname === 'www.googleapis.com' && url.pathname === '/upload/drive/v3/files') {
    createdDriveFiles++;
    return json({ id: 'drv-new-1', name: 'NewLab.ipynb' });
  }

  throw new Error(`Unexpected fetch URL: ${url.href}`);
}

async function req(route, method = 'GET', body = undefined, userId = 1, headers = {}) {
  return fetch(`${base}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:5173',
      'x-test-user': String(userId),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
  });
}

async function connectColab(userId = 1, includeDriveFile = true) {
  const res = await req('/connect', 'POST', { includeDriveFile }, userId);
  assert.equal(res.status, 200);
  const { url } = await res.json();
  const authUrl = new URL(url);
  grantedScopes = authUrl.searchParams.get('scope');
  const state = authUrl.searchParams.get('state');
  const cookie = res.headers.get('set-cookie').split(';')[0];
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(
    authUrl.searchParams.get('redirect_uri'),
    'http://localhost:3001/api/integrations/colab/callback'
  );
  const cb = await req(`/callback?state=${state}&code=mock-code`, 'GET', undefined, userId, {
    Cookie: cookie,
  });
  return cb;
}

before(async () => {
  await db.initSchema();
  for (const id of [1, 2]) {
    await db.runSql(
      `INSERT INTO users (id, username, display_name, password_hash, password_salt, role, status, created_at)
       VALUES (?, ?, 'Student', 'x', 'y', 'user', 'approved', ?)`,
      [id, `user-${id}`, new Date().toISOString()]
    );
    await db.seedUserDefaults(id, 'Student');
  }
  const sem1 = await db.queryGet('SELECT id FROM semesters WHERE user_id = 1 AND sem_number = 1');
  const sub1 = await db.runSql(
    `INSERT INTO subjects (user_id, semester_id, name, created_at) VALUES (1, ?, 'ML Lab', ?)`,
    [sem1.id, new Date().toISOString()]
  );
  await db.runSql(
    `INSERT INTO subject_files (user_id, semester_id, subject_id, folder_path, original_name, stored_path, mime_type, size_bytes, kind, notes, created_at)
     VALUES (1, ?, ?, 'Notes', 'iris.csv', 'user-1/iris.csv', 'text/csv', 12, 'resource', '', ?)`,
    [sem1.id, sub1.lastInsertRowid, new Date().toISOString()]
  );
  await fs.mkdir(path.join(process.env.FILES_DIR, 'user-1'), { recursive: true });
  await fs.writeFile(path.join(process.env.FILES_DIR, 'user-1', 'iris.csv'), 'a,b\n1,2\n');

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use((reqObj, resObj, next) => {
    const uid = reqObj.get('x-test-user');
    if (!uid) return resObj.sendStatus(401);
    reqObj.user = { id: Number(uid) };
    next();
  });
  colabRouter = createColabRouter({
    fetchImpl: googleMock,
    wsFactory: (u, opts) => new MockWebSocket(u, opts),
    pollIntervalMs: 10,
    sweepIntervalMs: 0,
    now: () => virtualNow,
  });
  app.use('/api/integrations/colab', colabRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/integrations/colab`;
});

after(async () => {
  colabRouter?.stopSweeper?.();
  await new Promise((r) => server?.close(r));
  await db.closeDb();
  await fs.rm(scratch, { recursive: true, force: true });
});

function encodeJupyterDefaultBinary(msg) {
  const jsonBuf = Buffer.from(JSON.stringify(msg), 'utf8');
  const out = Buffer.alloc(8 + jsonBuf.length);
  out.writeUInt32BE(1, 0);
  out.writeUInt32BE(8, 4);
  jsonBuf.copy(out, 8);
  return out;
}

function encodeJupyterV1Binary(msg) {
  const parts = [
    Buffer.from(msg.channel, 'utf8'),
    Buffer.from(JSON.stringify(msg.header), 'utf8'),
    Buffer.from(JSON.stringify(msg.parent_header || {}), 'utf8'),
    Buffer.from(JSON.stringify(msg.metadata || {}), 'utf8'),
    Buffer.from(JSON.stringify(msg.content || {}), 'utf8'),
  ];
  const count = parts.length + 1;
  const headerLen = 8 * (count + 1);
  let cur = headerLen;
  const offsets = [cur];
  for (const p of parts) {
    cur += p.length;
    offsets.push(cur);
  }
  const out = Buffer.alloc(cur);
  out.writeBigUInt64LE(BigInt(count), 0);
  offsets.forEach((off, idx) => out.writeBigUInt64LE(BigInt(off), 8 * (idx + 1)));
  parts.forEach((p, idx) => p.copy(out, offsets[idx]));
  return out;
}

test('decodes text JSON, default binary, and v1 binary Jupyter WebSocket frames', () => {
  const sample = {
    channel: 'iopub',
    header: { msg_id: 'm1', msg_type: 'stream' },
    parent_header: { msg_id: 'p1' },
    metadata: {},
    content: { name: 'stdout', text: 'ok\n' },
  };
  assert.deepEqual(decodeJupyterWsMessage(Buffer.from(JSON.stringify(sample)), true), sample);
  assert.deepEqual(decodeJupyterWsMessage(encodeJupyterDefaultBinary(sample), true), sample);
  assert.deepEqual(decodeJupyterWsMessage(encodeJupyterV1Binary(sample), true), sample);
});

test('migrates existing schema v8 and v9 databases cleanly to v11 when initSchema runs', async () => {
  await db.runSql('DROP TABLE IF EXISTS colab_active_runtimes');
  await db.runSql('DROP TABLE IF EXISTS colab_oauth_states');
  await db.runSql('DROP TABLE IF EXISTS colab_connections');
  await db.setSetting('schema_version', '8');
  await db.initSchema();
  assert.equal(await db.getSetting('schema_version'), '11');
  const tbl = await db.queryGet(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'colab_active_runtimes'"
  );
  assert.equal(tbl?.name, 'colab_active_runtimes');

  // Also simulate an existing schema v9 colab_connections table lacking presence columns
  await db.runSql('DROP TABLE IF EXISTS colab_active_runtimes');
  await db.runSql('DROP TABLE IF EXISTS colab_connections');
  await db.execSql(`
    CREATE TABLE colab_connections (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL,
      email TEXT NOT NULL,
      tokens_encrypted TEXT NOT NULL,
      scopes TEXT NOT NULL,
      connected_at TEXT NOT NULL
    );
  `);
  await db.setSetting('schema_version', '9');
  await db.initSchema();
  assert.equal(await db.getSetting('schema_version'), '11');
  const cols = await db.queryAll('PRAGMA table_info(colab_connections)');
  for (const expectedCol of [
    'last_online_at',
    'auto_stop_offline_mins',
    'last_auto_stop_at',
    'last_auto_stop_reason',
  ]) {
    assert.ok(cols.some((c) => c.name === expectedCol), `Missing migrated column ${expectedCol}`);
  }
});

test('derives Colab redirect URI and isolates token encryption AAD from Classroom', () => {
  const cfg = colabConfig();
  assert.equal(cfg.redirectUri, 'http://localhost:3001/api/integrations/colab/callback');
  const encrypted = encryptColabTokens({ access_token: 'abc' }, 1, cfg.key);
  assert.deepEqual(decryptColabTokens(encrypted, 1, cfg.key), { access_token: 'abc' });
  assert.throws(() => decryptTokens(encrypted, 1, cfg.key));
});

test('refuses foreign-origin mutations and missing colaboratory scope', async () => {
  const badOrigin = await fetch(`${base}/connect`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'x-test-user': '1' },
  });
  assert.equal(badOrigin.status, 403);

  const startRes = await req('/connect', 'POST', { includeDriveFile: false }, 1);
  const { url } = await startRes.json();
  const state = new URL(url).searchParams.get('state');
  const cookie = startRes.headers.get('set-cookie').split(';')[0];
  grantedScopes = 'openid email';
  const cb = await req(`/callback?state=${state}&code=mock`, 'GET', undefined, 1, { Cookie: cookie });
  assert.equal(cb.status, 303);
  assert.equal(new URL(cb.headers.get('location')).searchParams.get('colab'), 'permissions');
});

test('connects separate Colab account, manages runtimes without leaking proxy tokens', async () => {
  const cb = await connectColab(1, true);
  assert.equal(cb.status, 303);
  assert.equal(new URL(cb.headers.get('location')).searchParams.get('colab'), 'connected');

  const statusRes = await req('/status', 'GET', undefined, 1);
  const status = await statusRes.json();
  assert.equal(status.connected, true);
  assert.equal(status.email, 'personal.colab@gmail.com');
  assert.equal(status.driveFileEnabled, true);

  const specsRes = await req('/specs', 'GET', undefined, 1);
  const specsData = await specsRes.json();
  assert.equal(specsData.specs.length, 3);
  assert.equal(specsData.specs[1].accelerator, 'T4');

  const listRes = await req('/runtimes', 'GET', undefined, 1);
  const listData = await listRes.json();
  assert.equal(listData.runtimes.length, 1);
  assert.equal(listData.runtimes[0].id, 'rt-cpu-1');
  assert.equal(JSON.stringify(listData).includes('secret-proxy-token'), false);

  const createRes = await req(
    '/runtimes',
    'POST',
    { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' },
    1
  );
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.runtime.id, 'rt-gpu-2');

  createFailureMode = 'too_many';
  const conflictRes = await req('/runtimes', 'POST', { variant: 'VARIANT_CPU' }, 1);
  assert.equal(conflictRes.status, 409);
  createFailureMode = '';
});

test('executes code over Jupyter WebSocket proxy, handles drive.mount auth and stdin', async () => {
  wsMode = 'normal';
  const execRes = await req('/runtimes/rt-cpu-1/execute', 'POST', { code: 'print("hi")' }, 1);
  assert.equal(execRes.status, 200);
  const sseText = await execRes.text();
  assert.match(sseText, /Hello from Colab!/);
  assert.match(sseText, /iVBORw0KGgo=/);
  assert.match(sseText, /"type":"done","status":"ok"/);
  assert.equal(lastWsHeaders['X-Colab-Runtime-Proxy-Token'], 'secret-proxy-token-123');

  wsMode = 'colab_auth';
  const authExec = await req('/runtimes/rt-cpu-1/execute', 'POST', { code: 'drive.mount()' }, 1);
  const authText = await authExec.text();
  assert.match(authText, /drive\.mount\(\) interactive popup is not available/i);
  assert.match(authText, /"type":"done","status":"ok"/);

  wsMode = 'stdin';
  const stdinExecPromise = req('/runtimes/rt-cpu-1/execute', 'POST', { code: 'input("Your name: ")' }, 1);
  await new Promise((r) => setTimeout(r, 30));
  const stdinPost = await req('/runtimes/rt-cpu-1/stdin', 'POST', { value: 'Aryan' }, 1);
  assert.equal(stdinPost.status, 200);
  const stdinExec = await stdinExecPromise;
  const stdinText = await stdinExec.text();
  assert.match(stdinText, /"type":"stdin_request"/);
  assert.match(stdinText, /Hi Aryan/);
  wsMode = 'normal';

  const intRes = await req('/runtimes/rt-cpu-1/interrupt', 'POST', {}, 1);
  assert.equal(intRes.status, 200);
  assert.equal(kernelInterrupted, true);

  const rstRes = await req('/runtimes/rt-cpu-1/restart', 'POST', {}, 1);
  assert.equal(rstRes.status, 200);
  assert.equal(kernelRestarted, true);

  // Verify stalled execution cleared by /restart does not leave 409 lock behind.
  wsMode = 'hang';
  const stalledAbort = new AbortController();
  const stalledPromise = fetch(`${base}/runtimes/rt-cpu-1/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173', 'x-test-user': '1' },
    body: JSON.stringify({ code: 'while True: pass' }),
    signal: stalledAbort.signal,
  }).catch(() => null);
  await new Promise((r) => setTimeout(r, 25));
  const restartUnlocks = await req('/runtimes/rt-cpu-1/restart', 'POST', {}, 1);
  assert.equal(restartUnlocks.status, 200);
  stalledAbort.abort();
  await stalledPromise;
  wsMode = 'normal';
  const afterRestartExec = await req('/runtimes/rt-cpu-1/execute', 'POST', { code: 'print("recovered")' }, 1);
  assert.equal(afterRestartExec.status, 200);
  assert.match(await afterRestartExec.text(), /"type":"done","status":"ok"/);
});

test('supports google.colab.files.upload() multi-chunk streaming, single-file validation, cancel, and unsupported eval_js replies', async () => {
  // 1. Unsupported eval_js replies with colab_reply error immediately instead of deadlocking
  wsMode = 'colab_eval_unsupported';
  lastUnsupportedReply = null;
  const evalExec = await req('/runtimes/rt-cpu-1/execute', 'POST', { code: 'output.eval_js("1+1")' }, 1);
  assert.equal(evalExec.status, 200);
  const evalText = await evalExec.text();
  assert.match(evalText, /arbitrary google\.colab\.output\.eval_js\(\) is not supported/i);
  assert.equal(lastUnsupportedReply?.colab_msg_id, 55);
  assert.match(String(lastUnsupportedReply?.error || ''), /not supported/i);

  // 2. Multi-file upload including >100 KB chunked file, empty 0-byte file, and path-traversal filename sanitization
  wsMode = 'files_upload';
  colabUploadMultiple = true;
  const execPromise = req('/runtimes/rt-cpu-1/execute', 'POST', { code: 'files.upload()' }, 1);
  await new Promise((r) => setTimeout(r, 30));

  const bigBytes = Buffer.alloc(230 * 1024, 0x41); // >2x 100 KB chunk size
  const fd = new FormData();
  fd.append('colabMsgId', '1');
  fd.append('outputId', 'result-test-upload-uuid-1');
  fd.append('files', new Blob([bigBytes], { type: 'text/csv' }), '../../subdir/big_data.csv');
  fd.append('files', new Blob([], { type: 'text/plain' }), 'empty.txt');

  const uploadRes = await fetch(`${base}/runtimes/rt-cpu-1/upload`, {
    method: 'POST',
    headers: { Origin: 'http://localhost:5173', 'x-test-user': '1' },
    body: fd,
  });
  assert.equal(uploadRes.status, 200);
  const uploadJson = await uploadRes.json();
  assert.equal(uploadJson.ok, true);
  assert.deepEqual(uploadJson.files, [
    { name: 'big_data.csv', size: bigBytes.length },
    { name: 'empty.txt', size: 0 },
  ]);

  const sseRes = await execPromise;
  const sseText = await sseRes.text();
  assert.match(sseText, /"type":"colab_upload_request"/);
  assert.match(sseText, /"type":"colab_upload_progress"/);
  assert.match(sseText, /"type":"colab_upload_done","outputId":"result-test-upload-uuid-1","cancelled":false/);
  assert.match(sseText, /Saving big_data\.csv to big_data\.csv/);
  assert.match(sseText, /"type":"done","status":"ok"/);
  assert.equal(colabUploadReceived['big_data.csv'].equals(bigBytes), true);
  assert.equal(colabUploadReceived['empty.txt'].length, 0);

  // 3. Single-file upload_file() rejects >1 file without losing pendingUpload, then supports Cancel
  colabUploadMultiple = false;
  const singleExecPromise = req('/runtimes/rt-cpu-1/execute', 'POST', { code: 'files.upload_file("x.csv")' }, 1);
  await new Promise((r) => setTimeout(r, 30));

  const twoFilesFd = new FormData();
  twoFilesFd.append('colabMsgId', '1');
  twoFilesFd.append('outputId', 'result-test-upload-uuid-1');
  twoFilesFd.append('files', new Blob(['a'], { type: 'text/plain' }), 'a.txt');
  twoFilesFd.append('files', new Blob(['b'], { type: 'text/plain' }), 'b.txt');
  const multiReject = await fetch(`${base}/runtimes/rt-cpu-1/upload`, {
    method: 'POST',
    headers: { Origin: 'http://localhost:5173', 'x-test-user': '1' },
    body: twoFilesFd,
  });
  assert.equal(multiReject.status, 400);

  const cancelRes = await req(
    '/runtimes/rt-cpu-1/upload-cancel',
    'POST',
    { colabMsgId: 1, outputId: 'result-test-upload-uuid-1' },
    1
  );
  assert.equal(cancelRes.status, 200);
  const singleSse = await (await singleExecPromise).text();
  assert.match(singleSse, /"multiple":false/);
  assert.match(singleSse, /"type":"colab_upload_done","outputId":"result-test-upload-uuid-1","cancelled":true/);
  assert.match(singleSse, /"type":"done","status":"ok"/);
  wsMode = 'normal';
});

test('supports runtime file push (user-scoped) and Google Drive .ipynb read/write', async () => {
  const fileRow = await db.queryGet('SELECT id FROM subject_files WHERE user_id = 1 LIMIT 1');
  const pushRes = await req(
    '/runtimes/rt-cpu-1/files/push-resource',
    'POST',
    { fileId: fileRow.id },
    1
  );
  assert.equal(pushRes.status, 200);
  assert.equal(lastPushedContent.name, 'iris.csv');

  // Another user cannot push user 1's file
  await connectColab(2, false);
  const otherPush = await req(
    '/runtimes/rt-cpu-1/files/push-resource',
    'POST',
    { fileId: fileRow.id },
    2
  );
  assert.equal(otherPush.status, 404);

  const driveList = await req('/drive/notebooks', 'GET', undefined, 1);
  assert.equal(driveList.status, 200);
  const dlData = await driveList.json();
  assert.equal(dlData.files[0].colabUrl, 'https://colab.research.google.com/drive/drv-nb-1');

  const driveSave = await req(
    '/drive/notebooks',
    'POST',
    { name: 'NewLab.ipynb', notebook: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] } },
    1
  );
  assert.equal(driveSave.status, 201);
  assert.equal(createdDriveFiles, 1);

  // User 2 connected without drive.file cannot save to Drive
  const deniedSave = await req(
    '/drive/notebooks',
    'POST',
    { name: 'Nope.ipynb', notebook: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] } },
    2
  );
  assert.equal(deniedSave.status, 403);
});

test('disconnect revokes tokens and deletes stored Colab connection', async () => {
  const delRt = await req('/runtimes/rt-cpu-1', 'DELETE', undefined, 1);
  assert.equal(delRt.status, 200);

  const disc = await req('/disconnect', 'POST', {}, 1);
  assert.equal(disc.status, 200);

  const statusRes = await req('/status', 'GET', undefined, 1);
  const st = await statusRes.json();
  assert.equal(st.connected, false);
});

test('auto-stops active Colab VMs after 10+ minutes offline while preserving online or disabled sessions', async () => {
  deletedRuntimeIds.length = 0;
  virtualNow = Date.now();
  await connectColab(1, true);

  const invalidSetting = await req('/settings', 'PATCH', { autoStopOfflineMins: 200 }, 1);
  assert.equal(invalidSetting.status, 400);

  const createRes = await req(
    '/runtimes',
    'POST',
    { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' },
    1
  );
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.runtime.id, 'rt-gpu-2');

  const hbRes = await req('/heartbeat', 'POST', {}, 1);
  assert.equal(hbRes.status, 200);
  const hbData = await hbRes.json();
  assert.equal(hbData.autoStopOfflineMins, 10);
  assert.equal(hbData.lastOnlineAt, Math.trunc(virtualNow));

  // Still under 10 minutes (9m59s): VM must remain untouched
  virtualNow += 9 * 60_000 + 59_000;
  let sweep = await colabRouter.sweepOfflineRuntimes();
  assert.equal(sweep.stopped.length, 0);
  assert.deepEqual(deletedRuntimeIds, []);

  // Over 10 minutes, but auto-stop disabled (0): must remain untouched
  const disableRes = await req('/settings', 'PATCH', { autoStopOfflineMins: 0 }, 1);
  assert.equal(disableRes.status, 200);
  virtualNow += 120_000;
  sweep = await colabRouter.sweepOfflineRuntimes();
  assert.equal(sweep.stopped.length, 0);
  assert.deepEqual(deletedRuntimeIds, []);

  // Re-enabling refreshes last_online_at so an immediate sweep does not kill an online VM
  const enableRes = await req('/settings', 'PATCH', { autoStopOfflineMins: 10 }, 1);
  assert.equal(enableRes.status, 200);
  sweep = await colabRouter.sweepOfflineRuntimes();
  assert.equal(sweep.stopped.length, 0);

  // Now stay offline for exactly 10 minutes -> VM is stopped automatically
  virtualNow += 10 * 60_000;
  sweep = await colabRouter.sweepOfflineRuntimes();
  assert.equal(sweep.stopped.length, 1);
  assert.equal(sweep.stopped[0].runtimeId, 'rt-gpu-2');
  assert.deepEqual(deletedRuntimeIds, ['rt-gpu-2']);

  const trackedAfter = await db.queryAll(
    'SELECT runtime_id FROM colab_active_runtimes WHERE user_id = 1'
  );
  assert.equal(trackedAfter.length, 0);

  const statusAfter = await (await req('/status', 'GET', undefined, 1)).json();
  assert.ok(statusAfter.lastAutoStopAt);
  assert.match(statusAfter.lastAutoStopReason, /10 min offline/i);

  const clearRes = await req('/settings', 'PATCH', { clearAutoStopNotice: true }, 1);
  assert.equal(clearRes.status, 200);
  const clearedData = await clearRes.json();
  assert.equal(clearedData.lastAutoStopAt, '');

  // If Google already expired a runtime (404), sweeper cleans tracking without error
  expiredRuntimeIds.add('rt-expired-404');
  await db.runSql(
    `INSERT INTO colab_active_runtimes (user_id, runtime_id, variant, accelerator, created_at)
     VALUES (1, 'rt-expired-404', 'VARIANT_CPU', 'NONE', ?)`,
    [new Date(virtualNow).toISOString()]
  );
  virtualNow += 11 * 60_000;
  sweep = await colabRouter.sweepOfflineRuntimes();
  assert.equal(sweep.stopped.length, 0);
  assert.equal(sweep.errors.length, 0);
  const remainingExpired = await db.queryGet(
    "SELECT runtime_id FROM colab_active_runtimes WHERE user_id = 1 AND runtime_id = 'rt-expired-404'"
  );
  assert.equal(remainingExpired ?? null, null);
});

test('exports notebook code/output as PDF and downloads runtime VM files safely', async () => {
  // Re-start a runtime for user 1 to exercise runtime file download endpoints
  await connectColab(1, false);
  const pdfRes = await req(
    '/export-pdf',
    'POST',
    {
      title: 'ML Lab 1.ipynb',
      mode: 'both',
      includeMarkdown: true,
      filename: 'ML Lab 1.pdf',
      notebook: {
        nbformat: 4,
        nbformat_minor: 5,
        metadata: {},
        cells: [
          { id: 'm1', cell_type: 'markdown', source: '# Heading\n- bullet', outputs: [], metadata: {} },
          {
            id: 'c1',
            cell_type: 'code',
            source: 'print("hello")',
            execution_count: 1,
            outputs: [{ output_type: 'stream', name: 'stdout', text: ['hello\n'] }],
            metadata: {},
          },
        ],
      },
    },
    1
  );
  assert.equal(pdfRes.status, 200);
  assert.match(pdfRes.headers.get('content-type') || '', /application\/pdf/);
  assert.match(pdfRes.headers.get('content-disposition') || '', /ML Lab 1\.pdf/);
  const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
  const pageCount = (pdfBytes.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
  assert.equal(pageCount, 1, `Expected 1 page with no blank footer overflow pages, got ${pageCount}`);

  const badPdfRes = await req('/export-pdf', 'POST', { title: 'Bad' }, 1);
  assert.equal(badPdfRes.status, 400);

  // Raw binary download via Jupyter /files/ endpoint
  const rawDl = await req('/runtimes/rt-cpu-1/files/download?path=content/model.bin', 'GET', undefined, 1);
  assert.equal(rawDl.status, 200);
  assert.match(rawDl.headers.get('content-disposition') || '', /model\.bin/);
  const rawBuf = Buffer.from(await rawDl.arrayBuffer());
  assert.deepEqual([...rawBuf], [1, 2, 3, 4]);

  // Fallback to Jupyter /api/contents/ endpoint when /files/ returns 404
  const fbDl = await req('/runtimes/rt-cpu-1/files/download?path=content/fallback.csv', 'GET', undefined, 1);
  assert.equal(fbDl.status, 200);
  assert.equal(await fbDl.text(), 'a,b\n1,2\n');

  // Reject path traversal and directories
  const travDl = await req('/runtimes/rt-cpu-1/files/download?path=../etc/passwd', 'GET', undefined, 1);
  assert.equal(travDl.status, 400);
  const dirDl = await req('/runtimes/rt-cpu-1/files/download?path=content/mydir', 'GET', undefined, 1);
  assert.equal(dirDl.status, 400);
});
