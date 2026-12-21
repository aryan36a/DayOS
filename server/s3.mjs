import crypto from 'node:crypto';

function getS3Config() {
  const bucket = process.env.S3_BUCKET?.trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !accessKeyId || !secretAccessKey) return null;

  const region = process.env.S3_REGION?.trim() || 'auto';
  const endpointRaw =
    process.env.S3_ENDPOINT?.trim() || `https://s3.${region}.amazonaws.com`;
  const endpoint = endpointRaw.replace(/\/+$/, '');

  return {
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    prefix: (process.env.S3_PREFIX || 'dayos-files').replace(/^\/+|\/+$/g, ''),
  };
}

export function isS3Configured() {
  return Boolean(getS3Config());
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function encodeS3Path(key) {
  return key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function signedS3Fetch(method, objectKey, body = null, extraHeaders = {}) {
  const cfg = getS3Config();
  if (!cfg) throw new Error('S3 is not configured');

  const fullKey = cfg.prefix ? `${cfg.prefix}/${objectKey.replace(/^\/+/, '')}` : objectKey.replace(/^\/+/, '');
  const baseUrl = new URL(cfg.endpoint);
  const basePath = baseUrl.pathname.replace(/\/+$/, '');
  const pathUri = `${basePath}/${encodeURIComponent(cfg.bucket)}/${encodeS3Path(fullKey)}`;
  const targetUrl = `${baseUrl.origin}${pathUri}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadBytes = body ? (Buffer.isBuffer(body) ? body : Buffer.from(body)) : Buffer.alloc(0);
  const payloadHash = sha256Hex(payloadBytes);

  const headers = {
    host: baseUrl.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...extraHeaders,
  };

  const sortedHeaderKeys = Object.keys(headers)
    .map((k) => k.toLowerCase())
    .sort();
  const headerMap = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])
  );

  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headerMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    method.toUpperCase(),
    pathUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, cfg.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const fetchHeaders = {};
  for (const k of sortedHeaderKeys) {
    if (k === 'host') continue;
    fetchHeaders[k] = headerMap[k];
  }
  fetchHeaders.authorization = authorization;

  const res = await fetch(targetUrl, {
    method: method.toUpperCase(),
    headers: fetchHeaders,
    ...(body ? { body: payloadBytes } : {}),
  });

  return res;
}

export async function s3PutObject(objectKey, buffer, contentType = 'application/octet-stream') {
  const res = await signedS3Fetch('PUT', objectKey, buffer, {
    'content-type': contentType,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`S3 upload failed (${res.status}): ${errText.slice(0, 200)}`);
  }
}

export async function s3GetObject(objectKey) {
  const res = await signedS3Fetch('GET', objectKey);
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`S3 download failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const arr = await res.arrayBuffer();
  return Buffer.from(arr);
}

export async function s3DeleteObject(objectKey) {
  const res = await signedS3Fetch('DELETE', objectKey);
  if (!res.ok && res.status !== 404) {
    const errText = await res.text().catch(() => '');
    throw new Error(`S3 delete failed (${res.status}): ${errText.slice(0, 200)}`);
  }
}
