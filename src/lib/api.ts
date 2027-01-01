import { getActiveUsageSessionKey } from './usageTracker';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const sid = getActiveUsageSessionKey();
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(sid ? { 'X-DayOS-Session': sid } : {}),
      ...(options?.headers || {}),
    },
    ...options,
  });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const msg = (data as { error?: string })?.error || `Request failed (${res.status})`;
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

export interface UploadProgress {
  loaded: number;
  total: number;
  percent: number;
}

export const api = {
  get: <T>(url: string) => request<T>(url),
  post: <T>(url: string, body?: unknown) =>
    request<T>(url, { method: 'POST', body: JSON.stringify(body ?? {}) }),
  put: <T>(url: string, body?: unknown) =>
    request<T>(url, { method: 'PUT', body: JSON.stringify(body ?? {}) }),
  patch: <T>(url: string, body?: unknown) =>
    request<T>(url, { method: 'PATCH', body: JSON.stringify(body ?? {}) }),
  del: <T>(url: string, body?: unknown) =>
    request<T>(
      url,
      body !== undefined
        ? { method: 'DELETE', body: JSON.stringify(body) }
        : { method: 'DELETE' }
    ),
  upload: <T>(
    url: string,
    formData: FormData,
    onProgress?: (progress: UploadProgress) => void
  ): Promise<T> => {
    return new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.withCredentials = true;
      const sid = getActiveUsageSessionKey();
      if (sid) {
        xhr.setRequestHeader('X-DayOS-Session', sid);
      }

      if (onProgress) {
        onProgress({ loaded: 0, total: 0, percent: 0 });
        xhr.upload.addEventListener('progress', (event) => {
          if (event.lengthComputable && event.total > 0) {
            const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
            onProgress({ loaded: event.loaded, total: event.total, percent });
          }
        });
      }

      xhr.onload = () => {
        const text = xhr.responseText || '';
        let data: unknown = {};
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          data = { error: text };
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          const msg = (data as { error?: string })?.error || `Upload failed (${xhr.status})`;
          reject(new ApiError(msg, xhr.status));
          return;
        }
        if (onProgress) {
          onProgress({ loaded: 1, total: 1, percent: 100 });
        }
        resolve(data as T);
      };

      xhr.onerror = () => {
        reject(new ApiError('Network error during upload', 0));
      };

      xhr.onabort = () => {
        reject(new ApiError('Upload aborted', 0));
      };

      xhr.send(formData);
    });
  },
};

export function formatBytes(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function currentMonthISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatINR(amount: number, symbol = '₹'): string {
  const num = Number(amount) || 0;
  return `${symbol}${num.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export function formatTime12(hhmm: string): string {
  if (!hhmm || !hhmm.includes(':')) return hhmm;
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface ParsedTimetableRow {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  code: string;
  name: string;
  slotType: string;
  room: string;
  instructor: string;
  targetPct: number;
}

const DAY_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

function normalizeTime(raw: string): string {
  const s = raw.trim().toUpperCase();
  const ampm = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
  if (ampm) {
    let h = Number(ampm[1]);
    const m = Number(ampm[2]);
    if (ampm[3] === 'PM' && h < 12) h += 12;
    if (ampm[3] === 'AM' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  const plain = s.match(/^(\d{1,2})[:.](\d{2})$/);
  if (plain) {
    return `${String(Number(plain[1])).padStart(2, '0')}:${plain[2]}`;
  }
  return raw.trim();
}

function parseCSVLine(line: string, delimiter = ','): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

export function parseTimetableText(text: string): ParsedTimetableRow[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  // JSON format support
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed) ? parsed : parsed.items || parsed.slots || [];
      return arr
        .map((r: Record<string, unknown>) => {
          const dayRaw = String(r.dayOfWeek ?? r.day ?? 'Mon').toLowerCase().trim();
          const dayOfWeek = DAY_MAP[dayRaw] ?? (Number.isFinite(Number(dayRaw)) ? Number(dayRaw) : 1);
          return {
            dayOfWeek,
            startTime: normalizeTime(String(r.startTime ?? r.start ?? '09:00')),
            endTime: normalizeTime(String(r.endTime ?? r.end ?? '10:00')),
            code: String(r.code ?? r.subjectCode ?? '').trim(),
            name: String(r.name ?? r.subject ?? r.subjectName ?? '').trim(),
            slotType: String(r.slotType ?? r.type ?? 'Lecture').trim(),
            room: String(r.room ?? '').trim(),
            instructor: String(r.instructor ?? r.faculty ?? '').trim(),
            targetPct: Number(r.targetPct ?? 75) || 75,
          };
        })
        .filter((r: ParsedTimetableRow) => r.name);
    } catch {
      return [];
    }
  }

  // CSV or TSV support
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return [];

  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const firstCols = parseCSVLine(lines[0], delimiter).map((c) => c.toLowerCase());
  const hasHeader =
    firstCols.some((c) => ['day', 'subject', 'name', 'start', 'time', 'code'].some((k) => c.includes(k)));

  const startIdx = hasHeader ? 1 : 0;
  const colIndex = (candidates: string[], fallbackIdx: number) => {
    if (!hasHeader) return fallbackIdx;
    const found = firstCols.findIndex((c) => candidates.some((k) => c.includes(k)));
    return found >= 0 ? found : -1;
  };

  const dayIdx = colIndex(['day'], 0);
  const startTimeIdx = colIndex(['start'], 1);
  const endTimeIdx = colIndex(['end'], 2);
  const codeIdx = colIndex(['code'], 3);
  const nameIdx = colIndex(['subject', 'name', 'course'], 4);
  const typeIdx = colIndex(['type', 'slot'], 5);
  const roomIdx = colIndex(['room', 'venue', 'hall'], 6);
  const instIdx = colIndex(['instructor', 'faculty', 'prof', 'teacher'], 7);

  const rows: ParsedTimetableRow[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = parseCSVLine(lines[i], delimiter);
    if (cols.length < 3) continue;

    const rawDay = (cols[dayIdx] ?? 'Mon').toLowerCase().trim();
    const dayOfWeek = DAY_MAP[rawDay] ?? (Number.isFinite(Number(rawDay)) ? Number(rawDay) : 1);

    let sTime = startTimeIdx >= 0 ? cols[startTimeIdx] || '' : '';
    let eTime = endTimeIdx >= 0 ? cols[endTimeIdx] || '' : '';
    // Support combined "09:00-10:00" in start column
    if (sTime.includes('-') && !eTime) {
      const [a, b] = sTime.split('-');
      sTime = a;
      eTime = b;
    }

    const name = (nameIdx >= 0 ? cols[nameIdx] : '') || (codeIdx >= 0 ? cols[codeIdx] : '');
    if (!name.trim()) continue;

    rows.push({
      dayOfWeek,
      startTime: normalizeTime(sTime || '09:00'),
      endTime: normalizeTime(eTime || '10:00'),
      code: codeIdx >= 0 ? (cols[codeIdx] || '').trim() : '',
      name: name.trim(),
      slotType: typeIdx >= 0 && cols[typeIdx] ? cols[typeIdx].trim() : 'Lecture',
      room: roomIdx >= 0 ? (cols[roomIdx] || '').trim() : '',
      instructor: instIdx >= 0 ? (cols[instIdx] || '').trim() : '',
      targetPct: 75,
    });
  }
  return rows;
}

export const SAMPLE_TIMETABLE_CSV = `Day,Start,End,Code,Subject,Type,Room,Instructor
Monday,09:00,10:00,CS601,Compiler Design,Lecture,LH-201,Dr. Rao
Monday,10:00,11:00,CS602,Computer Networks,Lecture,LH-201,Prof. Mehta
Monday,14:00,16:00,CS602L,Networks Lab,Lab,Lab-3,Prof. Mehta
Tuesday,09:00,10:00,CS603,Machine Learning,Lecture,LH-104,Dr. Sharma
Tuesday,11:00,12:00,CS604,Software Engineering,Lecture,LH-202,Prof. Iyer
Wednesday,10:00,11:00,CS601,Compiler Design,Lecture,LH-201,Dr. Rao
Thursday,09:00,10:00,CS603,Machine Learning,Lecture,LH-104,Dr. Sharma
Friday,10:00,11:00,CS604,Software Engineering,Tutorial,TR-05,Prof. Iyer`;
