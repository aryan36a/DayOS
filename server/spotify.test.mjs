import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dayos-spotify-test-'));
Object.assign(process.env, {
  DATA_DIR: scratch,
  FILES_DIR: path.join(scratch, 'files'),
  TURSO_DATABASE_URL: '',
  TURSO_AUTH_TOKEN: '',
  S3_BUCKET: '',
  NODE_ENV: 'test',
  SPOTIFY_CLIENT_ID: 'spotify-test-client',
  SPOTIFY_CLIENT_SECRET: 'spotify-test-secret',
  SPOTIFY_APP_URL: 'http://127.0.0.1:5173',
  SPOTIFY_REDIRECT_URI: 'http://127.0.0.1:3001/api/integrations/spotify/callback',
  SPOTIFY_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
});

const db = await import('./db.mjs');
const { createSpotifyRouter, encryptSpotifyTokens, decryptSpotifyTokens, spotifyConfig } =
  await import('./spotify.mjs');

let server;
let base;
let userId = 1;
const calls = [];
let tokenCalls = 0;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const sampleTrack = {
  id: 'track123',
  uri: 'spotify:track:track123',
  name: 'Starlight',
  type: 'track',
  duration_ms: 240000,
  explicit: false,
  track_number: 1,
  artists: [{ id: 'artist1', name: 'Muse', uri: 'spotify:artist:artist1' }],
  album: {
    id: 'album1',
    name: 'Black Holes',
    uri: 'spotify:album:album1',
    release_date: '2006-07-03',
    images: [
      { url: 'https://i.scdn.co/large.jpg', width: 640 },
      { url: 'https://i.scdn.co/med.jpg', width: 300 },
      { url: 'https://i.scdn.co/small.jpg', width: 64 },
    ],
  },
  external_urls: { spotify: 'https://open.spotify.com/track/track123' },
};

async function spotifyMock(input, options = {}) {
  const url = new URL(input);
  calls.push({ url: url.href, method: options.method || 'GET', body: options.body || null });

  if (url.href === 'https://accounts.spotify.com/api/token') {
    tokenCalls++;
    return json({
      access_token: `access-${tokenCalls}`,
      refresh_token: `refresh-${tokenCalls}`,
      expires_in: 3600,
      scope: 'user-read-private playlist-read-private user-modify-playback-state',
    });
  }
  if (url.pathname === '/v1/me') {
    return json({
      id: 'aryan123',
      display_name: 'Aryan',
      email: 'aryan@example.com',
      product: 'premium',
      images: [{ url: 'https://i.scdn.co/avatar.jpg', width: 64 }],
    });
  }
  if (url.pathname === '/v1/me/player' && (options.method || 'GET') === 'GET') {
    return json({
      is_playing: true,
      progress_ms: 42000,
      timestamp: Date.now(),
      shuffle_state: false,
      repeat_state: 'context',
      device: {
        id: 'echo-dot-1',
        name: "Aryan's Echo Dot",
        type: 'Speaker',
        is_active: true,
        is_private_session: false,
        is_restricted: false,
        volume_percent: 65,
        supports_volume: true,
      },
      item: sampleTrack,
    });
  }
  if (url.pathname === '/v1/me/player/devices') {
    return json({
      devices: [
        {
          id: 'echo-dot-1',
          name: "Aryan's Echo Dot",
          type: 'Speaker',
          is_active: true,
          volume_percent: 65,
          supports_volume: true,
        },
        {
          id: 'laptop-1',
          name: 'Study Laptop',
          type: 'Computer',
          is_active: false,
          volume_percent: 80,
          supports_volume: true,
        },
        {
          id: 'phone-1',
          name: 'Pixel Phone',
          type: 'Smartphone',
          is_active: false,
          volume_percent: 50,
          supports_volume: true,
        },
      ],
    });
  }
  if (url.pathname === '/v1/me/player' && options.method === 'PUT') {
    return new Response(null, { status: 204 });
  }
  if (
    url.pathname === '/v1/me/player/play' ||
    url.pathname === '/v1/me/player/pause' ||
    url.pathname === '/v1/me/player/next' ||
    url.pathname === '/v1/me/player/previous' ||
    url.pathname === '/v1/me/player/seek' ||
    url.pathname === '/v1/me/player/volume' ||
    url.pathname === '/v1/me/player/shuffle' ||
    url.pathname === '/v1/me/player/repeat' ||
    url.pathname === '/v1/me/player/queue'
  ) {
    if (options.method === 'GET' && url.pathname === '/v1/me/player/queue') {
      return json({ currently_playing: sampleTrack, queue: [sampleTrack] });
    }
    return new Response(null, { status: 204 });
  }
  if (url.pathname === '/v1/me/playlists' && (options.method || 'GET') === 'GET') {
    return json({
      items: [
        {
          id: 'pl123',
          uri: 'spotify:playlist:pl123',
          name: 'Focus Beats',
          description: 'Study music',
          images: [{ url: 'https://i.scdn.co/pl64.jpg', width: 64 }],
          owner: { id: 'aryan123', display_name: 'Aryan' },
          // Feb 2026 schema: items instead of tracks
          items: { total: 12 },
          public: false,
          collaborative: false,
          snapshot_id: 'snap1',
        },
      ],
      total: 1,
      next: null,
    });
  }
  if (url.pathname === '/v1/me/playlists' && options.method === 'POST') {
    const parsed = JSON.parse(options.body);
    return json({
      id: 'plnew1',
      uri: 'spotify:playlist:plnew1',
      name: parsed.name,
      description: parsed.description,
      owner: { id: 'aryan123', display_name: 'Aryan' },
      items: { total: 0 },
      public: Boolean(parsed.public),
    });
  }
  if (url.pathname === '/v1/playlists/pl123/items' && (options.method || 'GET') === 'GET') {
    return json({
      items: [{ added_at: '2026-01-01T00:00:00Z', item: sampleTrack }],
      total: 1,
      next: null,
    });
  }
  if (url.pathname === '/v1/playlists/pl123/items' && options.method === 'POST') {
    return json({ snapshot_id: 'snap2' });
  }
  if (url.pathname === '/v1/playlists/pl123/items' && options.method === 'DELETE') {
    return json({ snapshot_id: 'snap3' });
  }
  if (url.pathname === '/v1/me/library/contains') {
    return json([true]);
  }
  if (url.pathname === '/v1/me/library' && (options.method === 'PUT' || options.method === 'DELETE')) {
    return new Response(null, { status: 200 });
  }
  if (url.pathname === '/v1/search') {
    return json({
      tracks: { items: [sampleTrack], next: 'https://api.spotify.com/v1/search?offset=10' },
      albums: { items: [], next: null },
      artists: { items: [], next: null },
      playlists: { items: [], next: null },
    });
  }
  return json({ error: { status: 404, message: `Unhandled mock ${url.pathname}` } }, 404);
}

before(async () => {
  await db.initSchema();
  const now = new Date().toISOString();
  await db.runSql(
    `INSERT INTO users (id, username, display_name, password_hash, password_salt, role, status, token_version, created_at, approved_at)
     VALUES (1, 'aryan', 'Aryan', 'hash', 'salt', 'admin', 'approved', 1, ?, ?)`,
    [now, now]
  );

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use((req, _res, next) => {
    req.user = { id: userId, username: 'aryan', role: 'admin' };
    next();
  });
  app.use('/api/integrations/spotify', createSpotifyRouter({ fetchImpl: spotifyMock }));
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));

  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api/integrations/spotify`;
});

after(async () => {
  if (server) server.close();
  await db.closeDb();
  await fs.rm(scratch, { recursive: true, force: true });
});

test('encryptSpotifyTokens round-trips and enforces user AAD', () => {
  const cfg = spotifyConfig();
  assert.ok(cfg);
  const enc = encryptSpotifyTokens({ accessToken: 'abc', refreshToken: 'def' }, 1, cfg.key);
  assert.deepEqual(decryptSpotifyTokens(enc, 1, cfg.key), {
    accessToken: 'abc',
    refreshToken: 'def',
  });
  assert.throws(() => decryptSpotifyTokens(enc, 2, cfg.key));
});

test('OAuth PKCE flow connects Spotify account and serves playlists/search/player/devices', async () => {
  // Status before connect
  let res = await fetch(`${base}/status`);
  let data = await res.json();
  assert.equal(data.configured, true);
  assert.equal(data.connected, false);

  // Start PKCE connect
  res = await fetch(`${base}/connect`, { method: 'POST' });
  const cookieHeader = res.headers.get('set-cookie').split(';')[0];
  data = await res.json();
  const authUrl = new URL(data.url);
  assert.equal(authUrl.origin, 'https://accounts.spotify.com');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  const state = authUrl.searchParams.get('state');
  assert.ok(state);

  // Callback exchanges code and redirects back to DayOS Spotify tab
  res = await fetch(`${base}/callback?code=authcode123&state=${encodeURIComponent(state)}`, {
    headers: { Cookie: cookieHeader },
    redirect: 'manual',
  });
  assert.equal(res.status, 302);
  const location = res.headers.get('location');
  assert.ok(location.includes('page=spotify'));
  assert.ok(location.includes('spotify=connected'));

  // Status after connect
  res = await fetch(`${base}/status`);
  data = await res.json();
  assert.equal(data.connected, true);
  assert.equal(data.account.displayName, 'Aryan');
  assert.equal(data.account.product, 'premium');

  // Playlists (2026 schema: items.total)
  res = await fetch(`${base}/playlists`);
  data = await res.json();
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].totalTracks, 12);

  // Playlist items (2026 schema: entry.item)
  res = await fetch(`${base}/playlists/pl123/items`);
  data = await res.json();
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].track.name, 'Starlight');

  // Create playlist & add/remove item
  res = await fetch(`${base}/playlists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Night Drive', description: 'Chill' }),
  });
  assert.equal(res.status, 201);
  data = await res.json();
  assert.equal(data.playlist.name, 'Night Drive');

  res = await fetch(`${base}/playlists/pl123/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uris: ['spotify:track:track123'] }),
  });
  assert.equal(res.status, 200);

  res = await fetch(`${base}/playlists/pl123/items`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uri: 'spotify:track:track123' }),
  });
  assert.equal(res.status, 200);

  // Search caps limit at 10 for Feb 2026 API
  calls.length = 0;
  res = await fetch(`${base}/search?q=muse&type=track&limit=50`);
  data = await res.json();
  assert.equal(data.tracks[0].name, 'Starlight');
  assert.equal(data.hasMore.track, true);
  const searchCall = calls.find((c) => c.url.includes('/v1/search'));
  assert.ok(searchCall.url.includes('limit=10'));

  // Devices + transfer playback to Echo Dot / Laptop
  res = await fetch(`${base}/devices`);
  data = await res.json();
  assert.equal(data.devices.length, 3);
  assert.equal(data.devices[0].name, "Aryan's Echo Dot");

  res = await fetch(`${base}/player/transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: 'laptop-1', play: true }),
  });
  assert.equal(res.status, 200);

  // Player state + controls
  res = await fetch(`${base}/player`);
  data = await res.json();
  assert.equal(data.playback.isPlaying, true);
  assert.equal(data.playback.item.name, 'Starlight');
  assert.equal(data.isLiked, true);

  for (const [endpoint, body] of [
    ['/player/play', { contextUri: 'spotify:playlist:pl123' }],
    ['/player/pause', {}],
    ['/player/next', {}],
    ['/player/previous', {}],
    ['/player/seek', { positionMs: 30000 }],
    ['/player/volume', { volumePercent: 45 }],
    ['/player/shuffle', { state: true }],
    ['/player/repeat', { state: 'track' }],
    ['/player/queue', { uri: 'spotify:track:track123' }],
  ]) {
    res = await fetch(`${base}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, `${endpoint} should return 200`);
  }

  // Library save / unsave
  res = await fetch(`${base}/library/save`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uri: 'spotify:track:track123' }),
  });
  assert.equal(res.status, 200);

  res = await fetch(`${base}/library/save?uri=${encodeURIComponent('spotify:track:track123')}`, {
    method: 'DELETE',
  });
  assert.equal(res.status, 200);

  // Disconnect
  res = await fetch(`${base}/disconnect`, { method: 'POST' });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/status`);
  data = await res.json();
  assert.equal(data.connected, false);
});
