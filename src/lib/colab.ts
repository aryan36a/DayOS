import { ApiError } from './api';
import { getActiveUsageSessionKey } from './usageTracker';

export const COLAB_API = '/api/integrations/colab';

export interface ColabStatus {
  configured: boolean;
  connected: boolean;
  email: string;
  driveFileEnabled: boolean;
  connectedAt: string;
  redirectUri: string;
  quotaProjectConfigured: boolean;
  autoStopOfflineMins?: number;
  lastOnlineAt?: number;
  lastAutoStopAt?: string;
  lastAutoStopReason?: string;
}

export interface ColabHeartbeatResponse {
  ok: boolean;
  connected: boolean;
  lastOnlineAt: number;
  autoStopOfflineMins: number;
  lastAutoStopAt: string;
  lastAutoStopReason: string;
}

export function notifyColabStatusChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('dayos:colab-changed'));
  }
}

export interface ColabRuntimeSpec {
  eligible: boolean;
  variant: 'VARIANT_CPU' | 'VARIANT_GPU' | 'VARIANT_TPU' | string;
  accelerator: string;
  shape: 'SHAPE_STANDARD' | 'SHAPE_HIGHMEM' | string;
  label: string;
}

export interface ColabRuntime {
  id: string;
  name: string;
  variant: string;
  accelerator: string;
  shape: string;
  version: string;
  expireTime: string;
  hasConnectionInfo: boolean;
  activeKernelId: string;
  sessionPath: string;
}

export interface ColabDriveNotebook {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  size: number;
  colabUrl: string;
}

export interface ColabRuntimeFile {
  name: string;
  path: string;
  type: string;
  size: number | null;
  lastModified: string;
}

export interface NotebookOutput {
  output_type: 'stream' | 'execute_result' | 'display_data' | 'error';
  name?: 'stdout' | 'stderr';
  text?: string | string[];
  execution_count?: number | null;
  data?: Record<string, string | string[]>;
  metadata?: Record<string, unknown>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export interface NotebookCell {
  id: string;
  cell_type: 'code' | 'markdown' | 'raw';
  source: string;
  execution_count: number | null;
  outputs: NotebookOutput[];
  metadata: Record<string, unknown>;
}

export type NotebookPdfMode = 'both' | 'code' | 'output';

export interface NotebookDocument {
  nbformat: number;
  nbformat_minor: number;
  metadata: Record<string, unknown>;
  cells: NotebookCell[];
}

export type ColabStreamEvent =
  | { type: 'started'; msgId: string; kernelId: string }
  | { type: 'stream'; name: 'stdout' | 'stderr'; text: string }
  | {
      type: 'execute_result';
      executionCount: number | null;
      data: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    }
  | {
      type: 'display_data' | 'update_display_data';
      data: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    }
  | { type: 'clear_output'; wait?: boolean }
  | { type: 'error'; ename: string; evalue: string; traceback: string[] }
  | { type: 'stdin_request'; prompt: string; password: boolean }
  | {
      type: 'colab_upload_request';
      colabMsgId: number | string;
      inputId: string;
      outputId: string;
      multiple: boolean;
    }
  | {
      type: 'colab_upload_progress';
      outputId: string;
      file: string;
      sentBytes: number;
      totalBytes: number;
    }
  | {
      type: 'colab_upload_done';
      outputId: string;
      cancelled: boolean;
      files: Array<{ name: string; size: number }>;
    }
  | { type: 'status'; state: string }
  | { type: 'done'; status: string; executionCount: number | null };

export function makeCellId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 12);
  }
  return `cell-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeLines(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => String(v ?? '')).join('');
  if (typeof value === 'string') return value;
  return '';
}

export function stripAnsi(text: string): string {
  return String(text || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

export function parseIpynb(input: string | Record<string, unknown>): NotebookDocument {
  let raw: Record<string, unknown>;
  if (typeof input === 'string') {
    raw = JSON.parse(input) as Record<string, unknown>;
  } else {
    raw = input;
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.cells)) {
    throw new Error('Invalid Jupyter notebook (.ipynb): missing cells array.');
  }

  const cells: NotebookCell[] = raw.cells.map((entry) => {
    const cell = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const rawType = String(cell.cell_type || 'code');
    const cell_type: NotebookCell['cell_type'] =
      rawType === 'markdown' ? 'markdown' : rawType === 'raw' ? 'raw' : 'code';
    const rawOutputs = Array.isArray(cell.outputs) ? cell.outputs : [];
    const outputs: NotebookOutput[] = rawOutputs.map((out) => {
      const o = (out && typeof out === 'object' ? out : {}) as Record<string, unknown>;
      const ot = String(o.output_type || 'stream');
      if (ot === 'stream') {
        return {
          output_type: 'stream',
          name: o.name === 'stderr' ? 'stderr' : 'stdout',
          text: normalizeLines(o.text),
        };
      }
      if (ot === 'error') {
        return {
          output_type: 'error',
          ename: String(o.ename || 'Error'),
          evalue: String(o.evalue || ''),
          traceback: Array.isArray(o.traceback) ? o.traceback.map((t) => String(t ?? '')) : [],
        };
      }
      return {
        output_type: ot === 'execute_result' ? 'execute_result' : 'display_data',
        execution_count:
          typeof o.execution_count === 'number' ? o.execution_count : null,
        data: (o.data && typeof o.data === 'object' ? o.data : {}) as Record<
          string,
          string | string[]
        >,
        metadata: (o.metadata && typeof o.metadata === 'object'
          ? o.metadata
          : {}) as Record<string, unknown>,
      };
    });

    return {
      id: typeof cell.id === 'string' && cell.id ? cell.id : makeCellId(),
      cell_type,
      source: normalizeLines(cell.source),
      execution_count:
        typeof cell.execution_count === 'number' ? cell.execution_count : null,
      outputs,
      metadata: (cell.metadata && typeof cell.metadata === 'object'
        ? cell.metadata
        : {}) as Record<string, unknown>,
    };
  });

  return {
    nbformat: typeof raw.nbformat === 'number' ? raw.nbformat : 4,
    nbformat_minor: typeof raw.nbformat_minor === 'number' ? raw.nbformat_minor : 5,
    metadata:
      raw.metadata && typeof raw.metadata === 'object'
        ? (raw.metadata as Record<string, unknown>)
        : {
            kernelspec: { display_name: 'Python 3', name: 'python3' },
            language_info: { name: 'python' },
          },
    cells,
  };
}

export function serializeIpynb(doc: NotebookDocument): string {
  const clean = {
    nbformat: doc.nbformat || 4,
    nbformat_minor: doc.nbformat_minor || 5,
    metadata: doc.metadata || {
      kernelspec: { display_name: 'Python 3', name: 'python3' },
      language_info: { name: 'python' },
    },
    cells: doc.cells.map((cell) => {
      const lines = cell.source.split('\n').map((line, idx, arr) =>
        idx < arr.length - 1 ? `${line}\n` : line
      );
      if (cell.cell_type !== 'code') {
        return {
          id: cell.id,
          cell_type: cell.cell_type,
          metadata: cell.metadata || {},
          source: cell.source === '' ? [] : lines,
        };
      }
      return {
        id: cell.id,
        cell_type: 'code',
        execution_count: cell.execution_count,
        metadata: cell.metadata || {},
        outputs: cell.outputs,
        source: cell.source === '' ? [] : lines,
      };
    }),
  };
  return JSON.stringify(clean, null, 2);
}

export function createEmptyNotebook(title = 'DayOS Colab Notebook'): NotebookDocument {
  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      colab: { name: title },
      kernelspec: { display_name: 'Python 3', name: 'python3' },
      language_info: { name: 'python' },
    },
    cells: [
      {
        id: makeCellId(),
        cell_type: 'markdown',
        source: `# ${title}\nRun code remotely on Google Colab from DayOS.`,
        execution_count: null,
        outputs: [],
        metadata: {},
      },
      {
        id: makeCellId(),
        cell_type: 'code',
        source: "import sys, platform\nprint('Python:', sys.version.split()[0], '| Platform:', platform.platform())",
        execution_count: null,
        outputs: [],
        metadata: {},
      },
    ],
  };
}

export function isColabUploadWidgetHtml(html: string): boolean {
  const text = String(html || '');
  return (
    /id=["']files-[a-zA-Z0-9-]+["']/i.test(text) &&
    (/Upload widget is only available when the cell has been executed/i.test(text) ||
      /google\.colab\._files/i.test(text))
  );
}

export function isNotebookFileName(name: string, mimeType = ''): boolean {
  return (
    /\.ipynb$/i.test(name) ||
    mimeType === 'application/x-ipynb+json' ||
    mimeType === 'application/vnd.google.colaboratory'
  );
}

export async function executeColabCell(
  runtimeId: string,
  payload: { code: string; sessionPath?: string },
  onEvent: (event: ColabStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const sid = getActiveUsageSessionKey();
  const res = await fetch(
    `${COLAB_API}/runtimes/${encodeURIComponent(runtimeId)}/execute`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(sid ? { 'X-DayOS-Session': sid } : {}),
      },
      body: JSON.stringify(payload),
      signal,
    }
  );

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = `Execution failed (${res.status})`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      if (text) msg = text;
    }
    throw new ApiError(msg, res.status);
  }

  if (!res.body) {
    throw new ApiError('No output stream returned from runtime.', 502);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        const lines = block.split('\n');
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const evt = JSON.parse(jsonStr) as ColabStreamEvent;
            onEvent(evt);
          } catch {
            // Ignore malformed chunk
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
