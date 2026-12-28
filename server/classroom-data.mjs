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

const STOP_WORDS = new Set(['and', 'of', 'the', 'for', 'in', 'to', 'on', 'with', 'at', 'by']);
const COURSE_NOISE_RE = /^(?:ay|te|se|be|fe|ce|comp|cs|it|div|division|batch|pattern|google|classroom|course|sem|semester|20\d{2}|19\d{2}|\d{2})$/;
const HONORIFIC_RE = /^(?:prof|dr|mr|ms|mrs|sir|madam|miss)$/i;

function normalizeSeparators(value) {
  return String(value || '').toLowerCase().replace(/_/g, ' ');
}

function tokenize(value) {
  return normalizeSeparators(value)
    .replace(/\bsem(?:ester)?[-\s]*(?:i{1,3}|iv|vi{0,3}|[1-8])\b/gi, ' ')
    .replace(/\b(?:20\d{2}|\d{2})\s*[-/\s]\s*(?:20\d{2}|\d{2})\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function cleanPersonName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token && !HONORIFIC_RE.test(token))
    .join(' ');
}

export function personNamesMatch(a, b) {
  const cleanA = cleanPersonName(a);
  const cleanB = cleanPersonName(b);
  if (!cleanA || !cleanB) return false;
  if (cleanA === cleanB) return true;
  const tokensA = cleanA.split(' ').filter((t) => t.length >= 2);
  const tokensB = cleanB.split(' ').filter((t) => t.length >= 2);
  if (!tokensA.length || !tokensB.length) return false;
  const [shorter, longer] = tokensA.length <= tokensB.length ? [tokensA, new Set(tokensB)] : [tokensB, new Set(tokensA)];
  return shorter.length >= 2 && shorter.every((token) => longer.has(token));
}

function splitInstructors(value) {
  return String(value || '')
    .split(/[\/,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function subjectInitialism(name) {
  const tokens = tokenize(name).filter((t) => !STOP_WORDS.has(t) && t !== 'lab' && t !== 'practical' && t !== 'iii' && t !== 'ii' && t !== 'i');
  return tokens.map((t) => t[0]).join('');
}

function subjectInitialisms(name) {
  const list = [subjectInitialism(name)];
  if (String(name || '').includes(':')) {
    const suffix = String(name).split(':').slice(1).join(':');
    list.push(subjectInitialism(suffix));
  }
  return list.filter((entry) => entry.length >= 2);
}

/**
 * Matches a Google Classroom course and optional host name against the user's
 * timetable subjects and slots to suggest a proper course name, subject link, and faculty.
 */
export function matchCourseToTimetable({ course, hostName = '', subjects = [], slots = [] }) {
  if (!course || !subjects.length) return null;
  const rawTitle = `${course.name || ''} ${course.section || ''}`.trim();
  const titleTokens = tokenize(course.name || '').filter((t) => !COURSE_NOISE_RE.test(t));
  const meaningfulCourseTokens = titleTokens.filter((t) => !STOP_WORDS.has(t) && t !== 'lab' && t !== 'practical');
  const courseIsLab = /\b(?:lab|practical)\b/i.test(normalizeSeparators(course.name || ''));

  const slotMap = new Map();
  for (const slot of slots) {
    const list = slotMap.get(slot.subject_id) || [];
    list.push(slot);
    slotMap.set(slot.subject_id, list);
  }

  const allInstructors = [];
  for (const sub of subjects) allInstructors.push(...splitInstructors(sub.instructor));
  for (const slot of slots) allInstructors.push(...splitInstructors(slot.instructor));

  let best = null;
  for (const sub of subjects) {
    const subSlots = slotMap.get(sub.id) || [];
    const subCode = String(sub.code || '').trim().toLowerCase();
    const subTokens = tokenize(sub.name).filter((t) => !STOP_WORDS.has(t) && t !== 'lab' && t !== 'practical');
    const subIsLab = /\b(?:lab|practical)\b/i.test(sub.name) || (subSlots.length > 0 && subSlots.every((s) => String(s.slot_type).toLowerCase() === 'lab'));
    const initials = subjectInitialisms(sub.name);

    let titleScore = 0;
    const cleanedCourse = meaningfulCourseTokens.join(' ');
    const cleanedSub = subTokens.join(' ');
    if (cleanedCourse && cleanedSub && cleanedCourse === cleanedSub) {
      titleScore = 70;
    } else if (subCode && meaningfulCourseTokens.includes(subCode)) {
      titleScore = 55;
    } else if (initials.some((abbr) => meaningfulCourseTokens.includes(abbr))) {
      titleScore = 52;
    } else if (subTokens.length && meaningfulCourseTokens.length) {
      const courseSet = new Set(meaningfulCourseTokens);
      const overlap = subTokens.filter((t) => courseSet.has(t)).length;
      if (overlap > 0) {
        titleScore = Math.round((overlap / subTokens.length) * 55);
      }
    }
    if (titleScore === 0) continue;

    let score = titleScore + (courseIsLab === subIsLab ? 35 : -30);
    const candidates = [
      ...subSlots.flatMap((s) => splitInstructors(s.instructor)),
      ...splitInstructors(sub.instructor),
    ];
    const matchedFaculty = hostName ? candidates.find((inst) => personNamesMatch(inst, hostName)) || '' : '';
    if (matchedFaculty) score += 35;

    if (!best || score > best.score) {
      const fallbackInst = candidates.find(Boolean) || '';
      const hostFormatted = hostName ? allInstructors.find((inst) => personNamesMatch(inst, hostName)) || hostName : '';
      best = {
        score,
        subjectId: sub.id,
        subjectCode: sub.code || '',
        subjectName: sub.name,
        properName: sub.name,
        faculty: matchedFaculty || hostFormatted || fallbackInst || '',
        rawTitle,
      };
    }
  }

  return best && best.score >= 55 ? best : null;
}
