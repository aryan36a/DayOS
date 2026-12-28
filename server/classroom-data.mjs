import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { FILES_ROOT, queryGet, runSql, withTransaction } from './db.mjs';
import { isS3Configured, s3PutObject, s3DeleteObject } from './s3.mjs';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export function safeUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export function normalizeMaterials(materials = []) {
  return materials.flatMap((material) => {
    const drive = material.driveFile?.driveFile;
    const value = drive || material.youtubeVideo || material.link || material.form || material.gem || material.notebook;
    if (!value) return [];
    const url = safeUrl(value.alternateLink || value.url || value.formUrl ||
      (drive?.id ? `https://drive.google.com/file/d/${encodeURIComponent(drive.id)}/view` : ''));
    if (!url) return [];
    // Identify the attachment itself so edits/reordering cannot import a different file.
    const identity = drive?.id ? `drive:${drive.id}` : url;
    const key = crypto.createHash('sha256').update(identity).digest('hex');
    return [{ key, title: value.title || 'Classroom attachment', url,
      type: drive ? 'drive' : material.youtubeVideo ? 'video' : material.form ? 'form' : 'link',
      driveId: drive?.id || null }];
  });
}

export function classroomDue(item, timeZone = 'Asia/Kolkata') {
  if (!item.dueDate?.year || !item.dueDate?.month || !item.dueDate?.day) return { date: '', time: '' };
  const { year, month, day } = item.dueDate;
  // Classroom represents dueDate/dueTime in UTC. Preserve date-only items without shifting them.
  if (!item.dueTime) return { date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, time: '' };
  const instant = new Date(Date.UTC(year, month - 1, day, item.dueTime.hours || 0,
    item.dueTime.minutes || 0, item.dueTime.seconds || 0));
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function normalizeItem(item, kind, timeZone) {
  const due = classroomDue(item, timeZone);
  return {
    id: String(item.id), kind, title: item.title || (item.text || '').split('\n')[0].slice(0, 160) || 'Announcement',
    description: item.description || item.text || '', url: safeUrl(item.alternateLink),
    updatedAt: item.updateTime || item.creationTime || '', dueDate: due.date, dueTime: due.time,
    maxPoints: item.maxPoints ?? null, materials: normalizeMaterials(item.materials),
    workType: item.workType || '',
  };
}

function cleanSegment(value) {
  return String(value).replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120) || 'Resource';
}

export function cleanFolder(value) {
  return String(value || 'Imp Resources').split(/[/\\]+/).filter((s) => s && s !== '.' && s !== '..')
    .map(cleanSegment).join('/').slice(0, 500) || 'Imp Resources';
}

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function linkDocument(title, url, description = '') {
  return Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body style="background:#0b0b0e;color:#fafafa;font:15px system-ui;padding:24px;line-height:1.6"><p style="color:#a1a1aa">Imported from Google Classroom</p><h1 style="font-size:20px">${escapeHtml(title)}</h1><p style="white-space:pre-wrap">${escapeHtml(description)}</p><p>${escapeHtml(url)}</p><p style="color:#a1a1aa">Use “Open original” above this preview to open the resource.</p></body></html>`);
}

export async function readLimitedBody(response, maxBytes = MAX_FILE_BYTES) {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error('This file exceeds the 25 MB import limit. Save it as a link instead.');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('This file exceeds the 25 MB import limit. Save it as a link instead.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}

export async function persistImportedFile({ userId, subject, folder, key, title, mime, bytes, sourceUrl, assignmentId }) {
  const existing = await queryGet(`SELECT id FROM subject_files WHERE user_id = ? AND subject_id = ? AND folder_path = ? AND classroom_key = ?`,
    [userId, subject.id, folder, key]);
  if (existing) return { id: existing.id, skipped: true };
  const name = cleanSegment(title);
  const storedPath = `user-${userId}/classroom/${crypto.randomUUID()}/${name}`;
  const useS3 = isS3Configured();
  if (useS3) await s3PutObject(storedPath, bytes, mime);
  let fileId;
  try {
    fileId = await withTransaction(async (tx) => {
      let accumulated = '';
      for (const part of folder.split('/')) {
        accumulated = accumulated ? `${accumulated}/${part}` : part;
        await runSql(`INSERT OR IGNORE INTO subject_folders (user_id, semester_id, subject_id, folder_path, created_at) VALUES (?, ?, ?, ?, ?)`,
          [userId, subject.semester_id, subject.id, accumulated, new Date().toISOString()], tx);
      }
      const result = await runSql(`INSERT INTO subject_files
        (user_id, semester_id, subject_id, assignment_id, folder_path, original_name, stored_path, mime_type, size_bytes, kind, notes, created_at, classroom_key, source_url)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, subject.semester_id, subject.id, assignmentId || null, folder, name, storedPath, mime, bytes.length,
        folder === 'Notes' || folder.startsWith('Notes/') ? 'notes' : 'resource', 'Imported from Google Classroom', new Date().toISOString(), key, sourceUrl], tx);
      if (!useS3) {
        for (let offset = 0, index = 0; offset < Math.max(bytes.length, 1); offset += 512 * 1024, index++) {
          await runSql('INSERT INTO subject_file_chunks (file_id, chunk_index, data) VALUES (?, ?, ?)',
            [result.lastInsertRowid, index, new Uint8Array(bytes.subarray(offset, offset + 512 * 1024))], tx);
        }
      }
      return result.lastInsertRowid;
    });
  } catch (error) {
    if (useS3) await s3DeleteObject(storedPath).catch(() => {});
    throw error;
  }
  // Disk is a cache; database/S3 persistence above is authoritative.
  try {
    const fullPath = path.join(FILES_ROOT, storedPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, bytes);
  } catch {}
  return { id: fileId, skipped: false };
}
