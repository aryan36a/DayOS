import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Code2,
  Cpu,
  Download,
  Eraser,
  ExternalLink,
  FileText,
  HardDriveUpload,
  Loader2,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, formatBytes } from '../lib/api';
import {
  COLAB_API,
  executeColabCell,
  isColabUploadWidgetHtml,
  makeCellId,
  normalizeLines,
  notifyColabStatusChanged,
  serializeIpynb,
  stripAnsi,
  type ColabHeartbeatResponse,
  type ColabRuntime,
  type ColabRuntimeSpec,
  type ColabStatus,
  type ColabStreamEvent,
  type NotebookCell,
  type NotebookDocument,
  type NotebookOutput,
} from '../lib/colab';
import type { SubjectFile } from '../types';

interface NotebookWorkspaceProps {
  notebook: NotebookDocument;
  onChangeNotebook: (next: NotebookDocument) => void;
  docId?: string;
  onPatchNotebook?: (docId: string, updater: (prev: NotebookDocument) => NotebookDocument) => void;
  title?: string;
  sessionPath?: string;
  dayosFile?: SubjectFile | null;
  initialDriveFile?: { id: string; colabUrl: string } | null;
  onDayosSaved?: () => void;
  onDriveSaved?: (saved: { id: string; name: string; colabUrl: string }) => void;
  compact?: boolean;
  onRuntimeChange?: (runtime: ColabRuntime | null, status: ColabStatus | null) => void;
  onCellExecuted?: () => void;
  onExportPdf?: () => void;
  extraToolbarActions?: React.ReactNode;
}

function deriveColabUrlFromSource(sourceUrl?: string): string {
  if (!sourceUrl) return '';
  try {
    const url = new URL(sourceUrl);
    if (url.hostname === 'colab.research.google.com' && url.pathname.startsWith('/drive/')) {
      return url.href;
    }
    if (url.hostname === 'drive.google.com') {
      const m = url.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
      const id = m?.[1] || url.searchParams.get('id');
      if (id) return `https://colab.research.google.com/drive/${encodeURIComponent(id)}`;
    }
  } catch {}
  return '';
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g);
  return parts.map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code key={i} className="rounded bg-white/[0.08] px-1 py-0.5 font-mono text-[11px] text-sky-200">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={i} className="font-semibold text-zinc-100">
          {part.slice(2, -2)}
        </strong>
      );
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const href = /^https?:\/\//i.test(linkMatch[2]) ? linkMatch[2] : '#';
      return (
        <a
          key={i}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sky-300 underline hover:text-sky-200"
        >
          {linkMatch[1]}
        </a>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function SafeMarkdownBlock({ source }: { source: string }) {
  const lines = source.split('\n');
  const nodes: React.ReactNode[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      if (inCode) {
        nodes.push(
          <pre
            key={`code-${i}`}
            className="my-2 overflow-x-auto rounded-lg border border-white/[0.08] bg-[#060608] p-3 font-mono text-[11px] text-zinc-200"
          >
            {codeLines.join('\n')}
          </pre>
        );
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (!line.trim()) {
      nodes.push(<div key={`sp-${i}`} className="h-1.5" />);
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const lvl = heading[1].length;
      const cls =
        lvl === 1
          ? 'text-base font-semibold text-zinc-100 mt-1'
          : lvl === 2
          ? 'text-sm font-semibold text-zinc-100 mt-1'
          : 'text-xs font-semibold text-zinc-200 mt-1';
      nodes.push(
        <p key={`h-${i}`} className={cls}>
          {renderInlineMarkdown(heading[2])}
        </p>
      );
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.+)$/);
    if (bullet) {
      nodes.push(
        <div key={`li-${i}`} className="flex items-start gap-2 pl-2 text-xs text-zinc-300">
          <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-zinc-500" />
          <span>{renderInlineMarkdown(bullet[1])}</span>
        </div>
      );
      continue;
    }
    nodes.push(
      <p key={`p-${i}`} className="text-xs leading-relaxed text-zinc-300">
        {renderInlineMarkdown(line)}
      </p>
    );
  }
  if (inCode && codeLines.length > 0) {
    nodes.push(
      <pre
        key="code-tail"
        className="my-2 overflow-x-auto rounded-lg border border-white/[0.08] bg-[#060608] p-3 font-mono text-[11px] text-zinc-200"
      >
        {codeLines.join('\n')}
      </pre>
    );
  }
  if (nodes.length === 0) {
    return <p className="text-xs italic text-zinc-500">Empty markdown cell (double-click to edit)</p>;
  }
  return <div className="space-y-1">{nodes}</div>;
}

function OutputItem({ output }: { output: NotebookOutput }) {
  if (output.output_type === 'stream') {
    const text = normalizeLines(output.text);
    const isErr = output.name === 'stderr';
    return (
      <pre
        data-no-swipe="true"
        className={`overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed ${
          isErr ? 'text-amber-300/90' : 'text-zinc-200'
        }`}
      >
        {stripAnsi(text)}
      </pre>
    );
  }

  if (output.output_type === 'error') {
    const trace = (output.traceback || []).map((t) => stripAnsi(t)).join('\n');
    return (
      <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 font-mono text-[11px] text-rose-200">
        <div className="font-semibold">
          {output.ename || 'Error'}
          {output.evalue ? `: ${stripAnsi(output.evalue)}` : ''}
        </div>
        {trace && (
          <pre
            data-no-swipe="true"
            className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words text-[10px] leading-relaxed text-rose-300/90"
          >
            {trace}
          </pre>
        )}
      </div>
    );
  }

  const data = output.data || {};
  const png = normalizeLines(data['image/png']).trim();
  const jpeg = normalizeLines(data['image/jpeg']).trim();
  const svg = normalizeLines(data['image/svg+xml']).trim();
  const html = normalizeLines(data['text/html']).trim();
  const plain = normalizeLines(data['text/plain']);

  return (
    <div className="space-y-2">
      {png && (
        <div className="inline-block max-w-full overflow-auto rounded-lg border border-white/10 bg-white p-2">
          <img
            src={`data:image/png;base64,${png.replace(/\s+/g, '')}`}
            alt="Notebook output plot"
            className="max-h-[420px] max-w-full object-contain"
          />
        </div>
      )}
      {jpeg && (
        <div className="inline-block max-w-full overflow-auto rounded-lg border border-white/10 bg-white p-2">
          <img
            src={`data:image/jpeg;base64,${jpeg.replace(/\s+/g, '')}`}
            alt="Notebook output image"
            className="max-h-[420px] max-w-full object-contain"
          />
        </div>
      )}
      {svg && (
        <div className="inline-block max-w-full overflow-auto rounded-lg border border-white/10 bg-white p-2">
          <img
            src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`}
            alt="Notebook SVG output"
            className="max-h-[420px] max-w-full object-contain"
          />
        </div>
      )}
      {html &&
        (isColabUploadWidgetHtml(html) ? (
          <div className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-[#111115] px-3 py-2 text-xs text-zinc-400">
            <Upload className="h-3.5 w-3.5 shrink-0 text-sky-300" />
            <span>
              Colab file upload widget — run this cell to choose and upload files from your computer.
            </span>
          </div>
        ) : (
          <iframe
            sandbox=""
            title="Notebook HTML output"
            srcDoc={`<!doctype html><html><head><style>body{margin:0;padding:8px;background:#0b0b0e;color:#e4e4e7;font:12px/1.45 system-ui,sans-serif;}table{border-collapse:collapse;font-size:11px;}th,td{border:1px solid rgba(255,255,255,0.14);padding:4px 8px;text-align:left;}th{background:#18181b;}</style></head><body>${html}</body></html>`}
            className="h-56 w-full rounded-lg border border-white/[0.08] bg-[#0b0b0e]"
          />
        ))}
      {plain && !html && !png && !jpeg && !svg && (
        <pre
          data-no-swipe="true"
          className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-sky-200"
        >
          {stripAnsi(plain)}
        </pre>
      )}
    </div>
  );
}

export function NotebookWorkspace({
  notebook,
  onChangeNotebook,
  docId = 'default',
  onPatchNotebook,
  title = 'notebook.ipynb',
  sessionPath = 'dayos.ipynb',
  dayosFile = null,
  initialDriveFile = null,
  onDayosSaved,
  onDriveSaved,
  compact = false,
  onRuntimeChange,
  onCellExecuted,
  onExportPdf,
  extraToolbarActions,
}: NotebookWorkspaceProps) {
  const [status, setStatus] = useState<ColabStatus | null>(null);
  const [specs, setSpecs] = useState<ColabRuntimeSpec[]>([]);
  const [tier, setTier] = useState('');
  const [runtimes, setRuntimes] = useState<ColabRuntime[]>([]);
  const [selectedRuntimeId, setSelectedRuntimeId] = useState('');
  const [selectedSpecKey, setSelectedSpecKey] = useState('VARIANT_CPU|NONE|SHAPE_STANDARD');
  const [includeDriveFile, setIncludeDriveFile] = useState(true);
  const [loadingColab, setLoadingColab] = useState(true);
  const [connectingOAuth, setConnectingOAuth] = useState(false);
  const [startingRuntime, setStartingRuntime] = useState(false);
  const [kernelBusyCellId, setKernelBusyCellId] = useState<string | null>(null);
  const [runningAll, setRunningAll] = useState(false);
  const [stdinPrompt, setStdinPrompt] = useState<{
    cellId: string;
    prompt: string;
    password: boolean;
  } | null>(null);
  const [stdinInput, setStdinInput] = useState('');
  const [uploadPrompt, setUploadPrompt] = useState<{
    docId: string;
    cellId: string;
    colabMsgId: number | string;
    inputId: string;
    outputId: string;
    multiple: boolean;
    phase: 'picking' | 'uploading' | 'streaming';
    progressPct: number;
    statusText: string;
    selectedNames: string[];
    error: string;
  } | null>(null);
  const [cancellingUpload, setCancellingUpload] = useState(false);
  const [editingMarkdown, setEditingMarkdown] = useState<Record<string, boolean>>({});
  const [savingDayos, setSavingDayos] = useState(false);
  const [savingDrive, setSavingDrive] = useState(false);
  const [savingAutoStop, setSavingAutoStop] = useState(false);
  const [driveFileId, setDriveFileId] = useState(initialDriveFile?.id || '');
  const [driveUrl, setDriveUrl] = useState(initialDriveFile?.colabUrl || '');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const notebookRef = useRef(notebook);
  notebookRef.current = notebook;
  const docIdRef = useRef(docId);
  docIdRef.current = docId;
  const abortRef = useRef<AbortController | null>(null);
  const stopAllRef = useRef(false);
  const statusRef = useRef(status);
  statusRef.current = status;

  const activeRuntime = runtimes.find((r) => r.id === selectedRuntimeId) || null;
  const resolvedDriveId = driveFileId || initialDriveFile?.id || '';
  const resolvedColabUrl =
    driveUrl || initialDriveFile?.colabUrl || deriveColabUrlFromSource(dayosFile?.source_url);

  useEffect(() => {
    setDriveFileId(initialDriveFile?.id || '');
    setDriveUrl(initialDriveFile?.colabUrl || '');
  }, [docId, initialDriveFile?.id, initialDriveFile?.colabUrl]);

  useEffect(() => {
    onRuntimeChange?.(activeRuntime, status);
  }, [activeRuntime, status, onRuntimeChange]);

  const loadColabState = useCallback(async () => {
    setLoadingColab(true);
    try {
      const st = await api.get<ColabStatus>(`${COLAB_API}/status`);
      setStatus(st);
      notifyColabStatusChanged();
      if (st.configured && st.connected) {
        const [rtRes, spRes] = await Promise.all([
          api.get<{ runtimes: ColabRuntime[] }>(`${COLAB_API}/runtimes`).catch(() => ({
            runtimes: [] as ColabRuntime[],
          })),
          api
            .get<{ specs: ColabRuntimeSpec[]; tier: string }>(`${COLAB_API}/specs`)
            .catch(() => ({ specs: [] as ColabRuntimeSpec[], tier: '' })),
        ]);
        setRuntimes(rtRes.runtimes);
        setSpecs(spRes.specs);
        setTier(spRes.tier || '');
        setSelectedRuntimeId((prev) =>
          rtRes.runtimes.some((r) => r.id === prev) ? prev : rtRes.runtimes[0]?.id || ''
        );
        const firstEligible = spRes.specs.find((s) => s.eligible);
        if (firstEligible) {
          setSelectedSpecKey(
            `${firstEligible.variant}|${firstEligible.accelerator}|${firstEligible.shape}`
          );
        }
      } else {
        setRuntimes([]);
        setSpecs([]);
        setSelectedRuntimeId('');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check Google Colab status.');
    } finally {
      setLoadingColab(false);
    }
  }, []);

  useEffect(() => {
    loadColabState();
  }, [loadColabState]);

  useEffect(() => {
    const onSync = (ev: Event) => {
      const detail = (ev as CustomEvent<ColabHeartbeatResponse>).detail;
      if (!detail) return;
      const prevAutoStop = statusRef.current?.lastAutoStopAt || '';
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              lastOnlineAt: detail.lastOnlineAt,
              autoStopOfflineMins: detail.autoStopOfflineMins,
              lastAutoStopAt: detail.lastAutoStopAt,
              lastAutoStopReason: detail.lastAutoStopReason,
            }
          : prev
      );
      if (detail.lastAutoStopAt && detail.lastAutoStopAt !== prevAutoStop) {
        void api
          .get<{ runtimes: ColabRuntime[] }>(`${COLAB_API}/runtimes`)
          .then((rtRes) => {
            setRuntimes(rtRes.runtimes);
            setSelectedRuntimeId((prev) =>
              rtRes.runtimes.some((r) => r.id === prev) ? prev : rtRes.runtimes[0]?.id || ''
            );
          })
          .catch(() => {});
      }
    };
    window.addEventListener('dayos:colab-status-sync', onSync);
    return () => window.removeEventListener('dayos:colab-status-sync', onSync);
  }, []);

  async function startOAuth() {
    setConnectingOAuth(true);
    setError('');
    try {
      const { url } = await api.post<{ url: string }>(`${COLAB_API}/connect`, {
        includeDriveFile,
      });
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start Google Colab sign-in.');
      setConnectingOAuth(false);
    }
  }

  async function disconnectColab() {
    setError('');
    try {
      await api.post(`${COLAB_API}/disconnect`);
      setStatus((prev) =>
        prev ? { ...prev, connected: false, email: '', lastAutoStopAt: '', lastAutoStopReason: '' } : prev
      );
      notifyColabStatusChanged();
      setRuntimes([]);
      setSpecs([]);
      setSelectedRuntimeId('');
      setNotice('Google Colab disconnected.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not disconnect Google Colab.');
    }
  }

  async function startRuntime() {
    const [variant, accelerator, shape] = selectedSpecKey.split('|');
    setStartingRuntime(true);
    setError('');
    setNotice('');
    try {
      const { runtime } = await api.post<{ runtime: ColabRuntime }>(`${COLAB_API}/runtimes`, {
        variant: variant || 'VARIANT_CPU',
        accelerator: accelerator || 'NONE',
        shape: shape || 'SHAPE_STANDARD',
      });
      setRuntimes((prev) => [runtime, ...prev.filter((r) => r.id !== runtime.id)]);
      setSelectedRuntimeId(runtime.id);
      setStatus((prev) => (prev ? { ...prev, lastAutoStopAt: '', lastAutoStopReason: '' } : prev));
      setNotice(
        `Colab runtime ready (${runtime.accelerator === 'NONE' ? 'CPU' : runtime.accelerator}).`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to start Colab runtime.');
    } finally {
      setStartingRuntime(false);
    }
  }

  async function toggleAutoStop() {
    if (!status?.connected || savingAutoStop) return;
    const isOn = (status.autoStopOfflineMins ?? 10) > 0;
    const nextMins = isOn ? 0 : 10;
    setSavingAutoStop(true);
    setError('');
    try {
      const updated = await api.patch<{
        autoStopOfflineMins: number;
        lastOnlineAt: number;
      }>(`${COLAB_API}/settings`, { autoStopOfflineMins: nextMins });
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              autoStopOfflineMins: updated.autoStopOfflineMins,
              lastOnlineAt: updated.lastOnlineAt,
            }
          : prev
      );
      setNotice(
        updated.autoStopOfflineMins > 0
          ? `Auto-stop enabled: active VMs stop after ${updated.autoStopOfflineMins} min offline.`
          : 'Offline VM auto-stop turned off.'
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update auto-stop setting.');
    } finally {
      setSavingAutoStop(false);
    }
  }

  async function dismissAutoStopNotice() {
    setStatus((prev) => (prev ? { ...prev, lastAutoStopAt: '', lastAutoStopReason: '' } : prev));
    try {
      await api.patch(`${COLAB_API}/settings`, { clearAutoStopNotice: true });
    } catch {
      // Ignore dismiss sync error
    }
  }

  async function stopRuntime() {
    if (!selectedRuntimeId) return;
    setError('');
    try {
      await api.del(`${COLAB_API}/runtimes/${encodeURIComponent(selectedRuntimeId)}`);
      const next = runtimes.filter((r) => r.id !== selectedRuntimeId);
      setRuntimes(next);
      setSelectedRuntimeId(next[0]?.id || '');
      setNotice('Colab runtime terminated.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to stop runtime.');
    }
  }

  async function interruptKernel() {
    if (!selectedRuntimeId) return;
    stopAllRef.current = true;
    setError('');
    try {
      await api.post(`${COLAB_API}/runtimes/${encodeURIComponent(selectedRuntimeId)}/interrupt`, {
        sessionPath,
      });
      setNotice('Interrupt signal sent to kernel.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not interrupt kernel.');
    }
  }

  async function restartKernel() {
    if (!selectedRuntimeId) return;
    stopAllRef.current = true;
    abortRef.current?.abort();
    setError('');
    try {
      await api.post(`${COLAB_API}/runtimes/${encodeURIComponent(selectedRuntimeId)}/restart`, {
        sessionPath,
      });
      setKernelBusyCellId(null);
      setStdinPrompt(null);
      setUploadPrompt(null);
      setNotice('Kernel restarted.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not restart kernel.');
    }
  }

  async function submitStdin(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedRuntimeId || !stdinPrompt) return;
    const val = stdinInput;
    setStdinInput('');
    setStdinPrompt(null);
    try {
      await api.post(`${COLAB_API}/runtimes/${encodeURIComponent(selectedRuntimeId)}/stdin`, {
        value: val,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send input.');
    }
  }

  async function handleUploadFilesSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    const activeUpload = uploadPrompt;
    if (!picked.length || !selectedRuntimeId || !activeUpload) return;

    if (!activeUpload.multiple && picked.length > 1) {
      setUploadPrompt((prev) =>
        prev && prev.outputId === activeUpload.outputId
          ? { ...prev, error: 'Only a single file can be uploaded for this prompt.' }
          : prev
      );
      return;
    }

    const label =
      picked.length === 1 ? picked[0].name : `${picked.length} files`;
    setUploadPrompt((prev) =>
      prev && prev.outputId === activeUpload.outputId
        ? {
            ...prev,
            phase: 'uploading',
            progressPct: 0,
            selectedNames: picked.map((f) => f.name),
            statusText: `Uploading ${label}...`,
            error: '',
          }
        : prev
    );

    const fd = new FormData();
    fd.append('colabMsgId', String(activeUpload.colabMsgId));
    fd.append('outputId', activeUpload.outputId);
    for (const file of picked) {
      fd.append('files', file, file.name);
    }

    try {
      await api.upload<{ ok: boolean }>(
        `${COLAB_API}/runtimes/${encodeURIComponent(selectedRuntimeId)}/upload`,
        fd,
        ({ percent }) => {
          setUploadPrompt((prev) =>
            prev && prev.outputId === activeUpload.outputId && prev.phase === 'uploading'
              ? {
                  ...prev,
                  progressPct: percent,
                  statusText: `Uploading ${label} (${percent}%)...`,
                }
              : prev
          );
        }
      );
      setUploadPrompt((prev) =>
        prev && prev.outputId === activeUpload.outputId && prev.phase === 'uploading'
          ? {
              ...prev,
              phase: 'streaming',
              progressPct: 0,
              statusText: `Sending ${label} to Colab kernel...`,
            }
          : prev
      );
    } catch (err) {
      setUploadPrompt((prev) =>
        prev && prev.outputId === activeUpload.outputId
          ? {
              ...prev,
              phase: 'picking',
              progressPct: 0,
              statusText: prev.multiple
                ? 'Choose one or more files from your computer to upload to the Colab runtime.'
                : 'Choose a file from your computer to upload to the Colab runtime.',
              error: err instanceof Error ? err.message : 'File upload failed.',
            }
          : prev
      );
    }
  }

  async function cancelColabUpload() {
    const activeUpload = uploadPrompt;
    if (!selectedRuntimeId || !activeUpload || cancellingUpload) return;
    setCancellingUpload(true);
    try {
      await api.post(
        `${COLAB_API}/runtimes/${encodeURIComponent(selectedRuntimeId)}/upload-cancel`,
        {
          colabMsgId: activeUpload.colabMsgId,
          outputId: activeUpload.outputId,
        }
      );
    } catch (err) {
      setUploadPrompt((prev) =>
        prev && prev.outputId === activeUpload.outputId
          ? {
              ...prev,
              error: err instanceof Error ? err.message : 'Could not cancel upload.',
            }
          : prev
      );
    } finally {
      setCancellingUpload(false);
    }
  }

  function updateCells(
    updater: (cells: NotebookCell[]) => NotebookCell[],
    targetDocId = docIdRef.current
  ) {
    if (onPatchNotebook) {
      if (targetDocId === docIdRef.current) {
        const nextLocal = {
          ...notebookRef.current,
          cells: updater(notebookRef.current.cells),
        };
        notebookRef.current = nextLocal;
      }
      onPatchNotebook(targetDocId, (cur) => ({ ...cur, cells: updater(cur.cells) }));
      return;
    }
    const cur = notebookRef.current;
    const next = { ...cur, cells: updater(cur.cells) };
    notebookRef.current = next;
    onChangeNotebook(next);
  }

  function appendCellOutput(
    cellId: string,
    updater: (outputs: NotebookOutput[]) => NotebookOutput[],
    targetDocId = docIdRef.current
  ) {
    updateCells(
      (cells) => cells.map((c) => (c.id === cellId ? { ...c, outputs: updater(c.outputs) } : c)),
      targetDocId
    );
  }

  async function runSingleCell(cellId: string): Promise<boolean> {
    if (!selectedRuntimeId) {
      setError('Start or select a Colab runtime first.');
      return false;
    }
    if (kernelBusyCellId) {
      setError('Another cell is currently running.');
      return false;
    }
    const targetDocId = docIdRef.current;
    const targetSessionPath = sessionPath;
    const target = notebookRef.current.cells.find((c) => c.id === cellId);
    if (!target || target.cell_type !== 'code') return true;

    setError('');
    setNotice('');
    setKernelBusyCellId(cellId);
    setStdinPrompt(null);
    setUploadPrompt(null);
    updateCells(
      (cells) =>
        cells.map((c) => (c.id === cellId ? { ...c, outputs: [], execution_count: null } : c)),
      targetDocId
    );

    const controller = new AbortController();
    abortRef.current = controller;
    let hadError = false;

    const handleEvent = (evt: ColabStreamEvent) => {
      if (evt.type === 'stream') {
        appendCellOutput(
          cellId,
          (outs) => {
            const last = outs[outs.length - 1];
            if (last && last.output_type === 'stream' && last.name === evt.name) {
              return [
                ...outs.slice(0, -1),
                { ...last, text: `${normalizeLines(last.text)}${evt.text}` },
              ];
            }
            return [...outs, { output_type: 'stream', name: evt.name, text: evt.text }];
          },
          targetDocId
        );
      } else if (evt.type === 'execute_result') {
        appendCellOutput(
          cellId,
          (outs) => [
            ...outs,
            {
              output_type: 'execute_result',
              execution_count: evt.executionCount,
              data: evt.data as Record<string, string | string[]>,
              metadata: evt.metadata,
            },
          ],
          targetDocId
        );
      } else if (evt.type === 'display_data' || evt.type === 'update_display_data') {
        appendCellOutput(
          cellId,
          (outs) => [
            ...outs,
            {
              output_type: 'display_data',
              data: evt.data as Record<string, string | string[]>,
              metadata: evt.metadata,
            },
          ],
          targetDocId
        );
      } else if (evt.type === 'clear_output') {
        appendCellOutput(cellId, () => [], targetDocId);
      } else if (evt.type === 'error') {
        hadError = true;
        appendCellOutput(
          cellId,
          (outs) => [
            ...outs,
            {
              output_type: 'error',
              ename: evt.ename,
              evalue: evt.evalue,
              traceback: evt.traceback,
            },
          ],
          targetDocId
        );
      } else if (evt.type === 'stdin_request') {
        setStdinPrompt({ cellId, prompt: evt.prompt, password: evt.password });
      } else if (evt.type === 'colab_upload_request') {
        appendCellOutput(
          cellId,
          (outs) =>
            outs.filter(
              (o) =>
                !(
                  o.output_type === 'display_data' &&
                  isColabUploadWidgetHtml(normalizeLines(o.data?.['text/html']))
                )
            ),
          targetDocId
        );
        setUploadPrompt({
          docId: targetDocId,
          cellId,
          colabMsgId: evt.colabMsgId,
          inputId: evt.inputId,
          outputId: evt.outputId,
          multiple: evt.multiple,
          phase: 'picking',
          progressPct: 0,
          statusText: evt.multiple
            ? 'Choose one or more files from your computer to upload to the Colab runtime.'
            : 'Choose a file from your computer to upload to the Colab runtime.',
          selectedNames: [],
          error: '',
        });
      } else if (evt.type === 'colab_upload_progress') {
        const pct =
          evt.totalBytes > 0
            ? Math.min(100, Math.round((evt.sentBytes / evt.totalBytes) * 100))
            : 100;
        setUploadPrompt((prev) =>
          prev && prev.outputId === evt.outputId
            ? {
                ...prev,
                phase: 'streaming',
                progressPct: pct,
                statusText: `Sending ${evt.file} to Colab kernel (${formatBytes(evt.sentBytes)} / ${formatBytes(evt.totalBytes)})`,
              }
            : prev
        );
      } else if (evt.type === 'colab_upload_done') {
        setUploadPrompt((prev) => (prev?.outputId === evt.outputId ? null : prev));
        if (evt.cancelled) {
          appendCellOutput(
            cellId,
            (outs) => [
              ...outs,
              { output_type: 'stream', name: 'stderr', text: 'File upload cancelled.\n' },
            ],
            targetDocId
          );
        } else {
          onCellExecuted?.();
        }
      } else if (evt.type === 'done') {
        if (evt.status === 'error') hadError = true;
        if (evt.executionCount !== null && evt.executionCount !== undefined) {
          updateCells(
            (cells) =>
              cells.map((c) =>
                c.id === cellId ? { ...c, execution_count: evt.executionCount } : c
              ),
            targetDocId
          );
        }
      }
    };

    try {
      await executeColabCell(
        selectedRuntimeId,
        { code: target.source, sessionPath: targetSessionPath },
        handleEvent,
        controller.signal
      );
      onCellExecuted?.();
      return !hadError;
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') {
        setError(e instanceof Error ? e.message : 'Cell execution failed.');
      }
      return false;
    } finally {
      abortRef.current = null;
      setKernelBusyCellId(null);
      setStdinPrompt(null);
      setUploadPrompt(null);
    }
  }

  async function runAllCells() {
    if (!selectedRuntimeId) {
      setError('Start or select a Colab runtime first.');
      return;
    }
    stopAllRef.current = false;
    setRunningAll(true);
    const codeCellIds = notebookRef.current.cells
      .filter((c) => c.cell_type === 'code')
      .map((c) => c.id);
    for (const cid of codeCellIds) {
      if (stopAllRef.current) break;
      const ok = await runSingleCell(cid);
      if (!ok) break;
    }
    setRunningAll(false);
  }

  function addCell(cellType: 'code' | 'markdown', afterIndex?: number) {
    const newCell: NotebookCell = {
      id: makeCellId(),
      cell_type: cellType,
      source: cellType === 'markdown' ? '### Notes' : '',
      execution_count: null,
      outputs: [],
      metadata: {},
    };
    updateCells((cells) => {
      if (afterIndex === undefined || afterIndex < 0 || afterIndex >= cells.length) {
        return [...cells, newCell];
      }
      return [...cells.slice(0, afterIndex + 1), newCell, ...cells.slice(afterIndex + 1)];
    });
    if (cellType === 'markdown') {
      setEditingMarkdown((prev) => ({ ...prev, [newCell.id]: true }));
    }
  }

  function moveCell(index: number, delta: -1 | 1) {
    updateCells((cells) => {
      const target = index + delta;
      if (target < 0 || target >= cells.length) return cells;
      const copy = [...cells];
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return copy;
    });
  }

  function clearAllOutputs() {
    updateCells((cells) =>
      cells.map((c) => ({ ...c, execution_count: null, outputs: [] }))
    );
  }

  async function saveToDayosFile() {
    if (!dayosFile) return;
    setSavingDayos(true);
    setError('');
    setNotice('');
    try {
      await api.put(`/api/files/${dayosFile.id}/content`, {
        content: serializeIpynb(notebookRef.current),
      });
      setNotice(`Saved ${dayosFile.original_name} to DayOS.`);
      onDayosSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save notebook to DayOS.');
    } finally {
      setSavingDayos(false);
    }
  }

  async function saveToGoogleDrive({ openTab = false }: { openTab?: boolean } = {}) {
    const popup = openTab ? window.open('about:blank', '_blank') : null;
    setSavingDrive(true);
    setError('');
    setNotice('');
    try {
      const saved = await api.post<{ id: string; name: string; colabUrl: string }>(
        `${COLAB_API}/drive/notebooks`,
        {
          name: title.endsWith('.ipynb') ? title : `${title}.ipynb`,
          notebook: JSON.parse(serializeIpynb(notebookRef.current)),
          ...(resolvedDriveId ? { driveFileId: resolvedDriveId } : {}),
        }
      );
      setDriveFileId(saved.id);
      setDriveUrl(saved.colabUrl);
      onDriveSaved?.(saved);
      setNotice(`Saved "${saved.name}" to your Google Drive.`);
      if (popup && saved.colabUrl) {
        popup.opener = null;
        popup.location.href = saved.colabUrl;
      }
    } catch (e) {
      if (popup) popup.close();
      setError(e instanceof Error ? e.message : 'Could not save notebook to Google Drive.');
    } finally {
      setSavingDrive(false);
    }
  }

  function downloadIpynb() {
    const blob = new Blob([serializeIpynb(notebookRef.current)], {
      type: 'application/x-ipynb+json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = title.toLowerCase().endsWith('.ipynb') ? title : `${title}.ipynb`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-3">
      {/* Runtime Control Strip */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3">
        {loadingColab ? (
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Checking Google Colab connection...
          </div>
        ) : !status ? (
          <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
            <span>Unable to load Google Colab status.</span>
            <button
              type="button"
              onClick={loadColabState}
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#111115] px-2.5 py-1 text-[11px] text-zinc-200 hover:border-white/25"
            >
              <RefreshCw className="h-3 w-3" />
              Retry
            </button>
          </div>
        ) : !status.configured ? (
          <div className="flex items-start gap-2.5 text-xs text-amber-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <div>
              <p className="font-semibold">Google Colab OAuth is not configured on this server.</p>
              <p className="mt-0.5 text-[11px] text-zinc-400">
                Set <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code>,{' '}
                <code>GOOGLE_TOKEN_ENCRYPTION_KEY</code>, and <code>GOOGLE_COLAB_REDIRECT_URI</code>{' '}
                in your environment.
              </p>
            </div>
          </div>
        ) : !status.connected ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Terminal className="h-4 w-4 text-sky-300" />
                Connect Google Colab to run cells on cloud CPU/GPU
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-400">
                <input
                  type="checkbox"
                  checked={includeDriveFile}
                  onChange={(e) => setIncludeDriveFile(e.target.checked)}
                />
                Allow saving &amp; opening DayOS notebooks in Google Drive (<code>drive.file</code>)
              </label>
              {status.redirectUri && (
                <p className="font-mono text-[10px] text-zinc-500">
                  Authorized callback: {status.redirectUri}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={startOAuth}
              disabled={connectingOAuth}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-50"
            >
              {connectingOAuth && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Connect Google Colab
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Colab Linked
                </span>
                <span className="min-w-0 truncate font-mono text-[11px] text-zinc-300">
                  {status.email}
                </span>
                {tier && (
                  <span className="rounded border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                    {tier.replace('SUBSCRIPTION_TIER_', '')}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleAutoStop}
                  disabled={savingAutoStop}
                  title="Automatically stop running Colab VMs if you stay offline from DayOS for 10 minutes or more"
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] transition-colors disabled:opacity-50 lg:min-h-0 lg:px-2 ${
                    (status.autoStopOfflineMins ?? 10) > 0
                      ? 'border-sky-500/30 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20'
                      : 'border-white/[0.08] bg-[#111115] text-zinc-400 hover:border-white/20'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      (status.autoStopOfflineMins ?? 10) > 0 ? 'bg-sky-400' : 'bg-zinc-500'
                    }`}
                  />
                  Auto-stop 10m offline:{' '}
                  <span className="font-semibold">
                    {(status.autoStopOfflineMins ?? 10) > 0 ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={loadColabState}
                  title="Refresh runtimes"
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-white/[0.08] bg-[#111115] px-2.5 py-1 text-[11px] text-zinc-300 hover:border-white/20 lg:min-h-0 lg:px-2"
                >
                  <RefreshCw className="h-3 w-3" />
                  Refresh
                </button>
                {!compact && (
                  <button
                    type="button"
                    onClick={disconnectColab}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-white/[0.08] bg-[#111115] px-2.5 py-1 text-[11px] text-zinc-400 hover:border-rose-500/40 hover:text-rose-300 lg:min-h-0 lg:px-2"
                  >
                    <LogOut className="h-3 w-3" />
                    Disconnect
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {runtimes.length > 0 && (
                <select
                  aria-label="Active Colab runtime"
                  value={selectedRuntimeId}
                  onChange={(e) => setSelectedRuntimeId(e.target.value)}
                  className="min-h-[36px] min-w-0 max-w-full flex-1 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 outline-none focus:border-white/25 sm:flex-none lg:min-h-0"
                >
                  {runtimes.map((rt) => (
                    <option key={rt.id} value={rt.id}>
                      Active: {rt.accelerator === 'NONE' ? 'CPU' : rt.accelerator} ·{' '}
                      {rt.shape === 'SHAPE_HIGHMEM' ? 'High-RAM' : 'Standard'} ({rt.id.slice(0, 8)})
                    </option>
                  ))}
                </select>
              )}

              <select
                aria-label="Hardware spec"
                value={selectedSpecKey}
                onChange={(e) => setSelectedSpecKey(e.target.value)}
                disabled={startingRuntime}
                className="min-h-[36px] min-w-0 max-w-full rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-[11px] text-zinc-200 outline-none focus:border-white/25 lg:min-h-0"
              >
                {specs.length > 0 ? (
                  specs.map((sp) => {
                    const key = `${sp.variant}|${sp.accelerator}|${sp.shape}`;
                    return (
                      <option key={key} value={key} disabled={!sp.eligible}>
                        {sp.label}
                        {!sp.eligible ? ' (Upgrade required)' : ''}
                      </option>
                    );
                  })
                ) : (
                  <option value="VARIANT_CPU|NONE|SHAPE_STANDARD">CPU</option>
                )}
              </select>

              <button
                type="button"
                onClick={startRuntime}
                disabled={startingRuntime}
                className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 py-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 lg:min-h-0"
              >
                {startingRuntime ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Cpu className="h-3.5 w-3.5" />
                )}
                {startingRuntime ? 'Assigning VM...' : runtimes.length > 0 ? 'New Runtime' : 'Start Runtime'}
              </button>

              {activeRuntime && (
                <>
                  <button
                    type="button"
                    onClick={interruptKernel}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200 hover:bg-amber-500/20 lg:min-h-0"
                  >
                    <Square className="h-3 w-3" />
                    Interrupt
                  </button>
                  <button
                    type="button"
                    onClick={restartKernel}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-white/25 lg:min-h-0"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Restart
                  </button>
                  <button
                    type="button"
                    onClick={stopRuntime}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200 hover:bg-rose-500/20 lg:min-h-0"
                  >
                    <Trash2 className="h-3 w-3" />
                    Stop VM
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {status?.connected && status.lastAutoStopAt && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span>
              {status.lastAutoStopReason || 'Your Colab VM was stopped automatically while offline.'}
            </span>
          </span>
          <button
            type="button"
            onClick={dismissAutoStopNotice}
            title="Dismiss notice"
            className="rounded p-0.5 text-amber-300/80 hover:bg-amber-500/20 hover:text-amber-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            {notice}
          </span>
          {driveUrl && (
            <a
              href={driveUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 font-medium text-sky-300 hover:underline"
            >
              <ExternalLink className="h-3 w-3" />
              Open in Colab
            </a>
          )}
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {/* Notebook Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#0b0b0e] px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={runAllCells}
            disabled={!activeRuntime || Boolean(kernelBusyCellId) || runningAll}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-white disabled:opacity-40 lg:min-h-0"
          >
            {runningAll ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
            Run All
          </button>
          <button
            type="button"
            onClick={() => addCell('code')}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-[11px] text-zinc-200 hover:border-white/25 lg:min-h-0"
          >
            <Plus className="h-3 w-3" />
            Code
          </button>
          <button
            type="button"
            onClick={() => addCell('markdown')}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-[11px] text-zinc-200 hover:border-white/25 lg:min-h-0"
          >
            <FileText className="h-3 w-3" />
            Markdown
          </button>
          <button
            type="button"
            onClick={clearAllOutputs}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-[11px] text-zinc-400 hover:text-zinc-200 lg:min-h-0"
          >
            <Eraser className="h-3 w-3" />
            Clear Outputs
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {dayosFile && (
            <button
              type="button"
              onClick={saveToDayosFile}
              disabled={savingDayos}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50 lg:min-h-0"
            >
              {savingDayos ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              Save to DayOS
            </button>
          )}
          {status?.connected && status.driveFileEnabled && (
            <button
              type="button"
              onClick={() => saveToGoogleDrive()}
              disabled={savingDrive}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-50 lg:min-h-0"
            >
              {savingDrive ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <HardDriveUpload className="h-3 w-3" />
              )}
              {resolvedDriveId ? 'Update Drive' : 'Save to Drive'}
            </button>
          )}
          {resolvedColabUrl ? (
            <a
              href={resolvedColabUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20 lg:min-h-0"
            >
              <ExternalLink className="h-3 w-3" />
              Open in Colab
            </a>
          ) : status?.connected && status.driveFileEnabled ? (
            <button
              type="button"
              onClick={() => saveToGoogleDrive({ openTab: true })}
              disabled={savingDrive}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50 lg:min-h-0"
            >
              <ExternalLink className="h-3 w-3" />
              Open in Colab
            </button>
          ) : (
            <a
              href="https://colab.research.google.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-white/25 lg:min-h-0"
            >
              <ExternalLink className="h-3 w-3" />
              Colab Web
            </a>
          )}
          <button
            type="button"
            onClick={downloadIpynb}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-white/25 lg:min-h-0"
          >
            <Download className="h-3 w-3" />
            .ipynb
          </button>
          {onExportPdf && (
            <button
              type="button"
              onClick={onExportPdf}
              title="Save code/output as PDF to any subject folder or download"
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20 lg:min-h-0"
            >
              <FileText className="h-3 w-3" />
              Save PDF
            </button>
          )}
          {extraToolbarActions}
        </div>
      </div>

      {/* Notebook Cells */}
      <div className="space-y-3">
        {notebook.cells.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#0b0b0e] py-10 text-center text-xs text-zinc-500">
            This notebook has no cells yet. Click <strong>+ Code</strong> or <strong>+ Markdown</strong> above.
          </div>
        ) : (
          notebook.cells.map((cell, idx) => {
            const isRunning = kernelBusyCellId === cell.id;
            const isMdEdit = Boolean(editingMarkdown[cell.id]);
            const lineCount = Math.max(2, Math.min(22, cell.source.split('\n').length));

            return (
              <div
                key={cell.id}
                className={`rounded-xl border transition ${
                  isRunning
                    ? 'border-sky-400/50 bg-[#0d1016]'
                    : 'border-white/[0.08] bg-[#0b0b0e]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    {cell.cell_type === 'code' ? (
                      <button
                        type="button"
                        onClick={() => runSingleCell(cell.id)}
                        disabled={!activeRuntime || (Boolean(kernelBusyCellId) && !isRunning)}
                        title="Run cell (Shift+Enter)"
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#141419] px-2.5 py-1 font-mono text-[11px] text-zinc-200 hover:border-sky-400/50 hover:text-sky-200 disabled:opacity-40 lg:min-h-0 lg:px-2"
                      >
                        {isRunning ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300 lg:h-3 lg:w-3" />
                        ) : (
                          <Play className="h-3.5 w-3.5 text-emerald-300 lg:h-3 lg:w-3" />
                        )}
                        <span>
                          [{isRunning ? '*' : cell.execution_count ?? ' '}]
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setEditingMarkdown((prev) => ({
                            ...prev,
                            [cell.id]: !prev[cell.id],
                          }))
                        }
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-white/[0.08] bg-[#141419] px-2.5 py-1 font-mono text-[10px] text-zinc-400 hover:text-zinc-200 lg:min-h-0 lg:px-2"
                      >
                        <FileText className="h-3 w-3" />
                        {isMdEdit ? 'Preview MD' : 'Edit MD'}
                      </button>
                    )}
                    <span className="font-mono text-[10px] uppercase text-zinc-600">
                      {cell.cell_type}
                    </span>
                  </div>

                  <div className="flex items-center gap-0.5 sm:gap-1">
                    <button
                      type="button"
                      onClick={() => addCell('code', idx)}
                      title="Insert code cell below"
                      className="inline-flex h-8 w-8 items-center justify-center rounded text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200 lg:h-6 lg:w-6"
                    >
                      <Code2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveCell(idx, -1)}
                      disabled={idx === 0}
                      title="Move up"
                      className="inline-flex h-8 w-8 items-center justify-center rounded text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200 disabled:opacity-30 lg:h-6 lg:w-6"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveCell(idx, 1)}
                      disabled={idx === notebook.cells.length - 1}
                      title="Move down"
                      className="inline-flex h-8 w-8 items-center justify-center rounded text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200 disabled:opacity-30 lg:h-6 lg:w-6"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateCells((cells) => cells.filter((c) => c.id !== cell.id))
                      }
                      title="Delete cell"
                      className="inline-flex h-8 w-8 items-center justify-center rounded text-zinc-500 hover:bg-white/[0.06] hover:text-rose-400 lg:h-6 lg:w-6"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {cell.cell_type === 'code' ? (
                  <div className="p-2.5">
                    <textarea
                      aria-label={`Code cell ${idx + 1}`}
                      value={cell.source}
                      rows={lineCount}
                      spellCheck={false}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateCells((cells) =>
                          cells.map((c) => (c.id === cell.id ? { ...c, source: val } : c))
                        );
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && e.shiftKey) {
                          e.preventDefault();
                          runSingleCell(cell.id);
                        } else if (e.key === 'Tab') {
                          e.preventDefault();
                          const el = e.currentTarget;
                          const start = el.selectionStart;
                          const end = el.selectionEnd;
                          const nextVal =
                            cell.source.slice(0, start) + '  ' + cell.source.slice(end);
                          updateCells((cells) =>
                            cells.map((c) => (c.id === cell.id ? { ...c, source: nextVal } : c))
                          );
                          requestAnimationFrame(() => {
                            el.selectionStart = el.selectionEnd = start + 2;
                          });
                        }
                      }}
                      placeholder="# Write Python code (Shift+Enter to run on Colab)..."
                      data-no-swipe="true"
                      className="w-full resize-y rounded-lg border border-white/[0.07] bg-[#060608] p-3 font-mono text-[13px] leading-relaxed text-zinc-100 outline-none focus:border-sky-400/40 sm:text-xs"
                    />
                  </div>
                ) : isMdEdit ? (
                  <div className="p-2.5">
                    <textarea
                      aria-label={`Markdown cell ${idx + 1}`}
                      value={cell.source}
                      rows={Math.max(3, lineCount)}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateCells((cells) =>
                          cells.map((c) => (c.id === cell.id ? { ...c, source: val } : c))
                        );
                      }}
                      data-no-swipe="true"
                      className="w-full resize-y rounded-lg border border-white/[0.07] bg-[#060608] p-3 font-mono text-[13px] leading-relaxed text-zinc-200 outline-none focus:border-white/25 sm:text-xs"
                    />
                  </div>
                ) : (
                  <div
                    onDoubleClick={() =>
                      setEditingMarkdown((prev) => ({ ...prev, [cell.id]: true }))
                    }
                    className="cursor-text px-4 py-3"
                  >
                    <SafeMarkdownBlock source={cell.source} />
                  </div>
                )}

                {stdinPrompt && stdinPrompt.cellId === cell.id && (
                  <form
                    onSubmit={submitStdin}
                    className="mx-3 mb-3 flex flex-col gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5 sm:flex-row sm:items-center"
                  >
                    <span className="font-mono text-[11px] text-sky-200">
                      {stdinPrompt.prompt || 'Input:'}
                    </span>
                    <div className="flex flex-1 items-center gap-2">
                      <input
                        autoFocus
                        type={stdinPrompt.password ? 'password' : 'text'}
                        value={stdinInput}
                        onChange={(e) => setStdinInput(e.target.value)}
                        placeholder="Type input and press Enter..."
                        className="min-h-[36px] min-w-0 flex-1 rounded border border-white/[0.12] bg-[#060608] px-2.5 py-1 font-mono text-xs text-zinc-100 outline-none sm:min-h-0"
                      />
                      <button
                        type="submit"
                        className="min-h-[36px] shrink-0 rounded bg-zinc-100 px-3 py-1 text-[11px] font-semibold text-zinc-950 sm:min-h-0"
                      >
                        Send
                      </button>
                    </div>
                  </form>
                )}

                {uploadPrompt && uploadPrompt.cellId === cell.id && uploadPrompt.docId === docId && (
                  <div className="mx-3 mb-3 space-y-2.5 rounded-lg border border-sky-500/35 bg-sky-500/10 p-3">
                    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-start gap-2 sm:items-center">
                        {uploadPrompt.phase === 'picking' ? (
                          <Upload className="mt-0.5 h-4 w-4 shrink-0 text-sky-300 sm:mt-0" />
                        ) : (
                          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-sky-300 sm:mt-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-zinc-100">
                            {uploadPrompt.multiple
                              ? 'Upload files to Colab runtime'
                              : 'Upload a file to Colab runtime'}
                          </p>
                          <p className="text-[11px] text-zinc-300">{uploadPrompt.statusText}</p>
                        </div>
                      </div>

                      <div className="flex w-full items-center gap-2 sm:w-auto">
                        <label
                          className={`inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:min-h-0 sm:flex-none sm:text-[11px] ${
                            uploadPrompt.phase === 'picking'
                              ? 'cursor-pointer bg-zinc-100 text-zinc-950 hover:bg-white'
                              : 'cursor-not-allowed bg-zinc-100/40 text-zinc-950/70'
                          }`}
                        >
                          <Upload className="h-3.5 w-3.5" />
                          {uploadPrompt.multiple ? 'Choose Files' : 'Choose File'}
                          <input
                            type="file"
                            multiple={uploadPrompt.multiple}
                            disabled={uploadPrompt.phase !== 'picking'}
                            onChange={handleUploadFilesSelected}
                            className="sr-only"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={cancelColabUpload}
                          disabled={cancellingUpload || uploadPrompt.phase === 'uploading'}
                          className="min-h-[40px] shrink-0 rounded-lg border border-white/[0.15] bg-[#111115] px-3 py-1.5 text-xs text-zinc-300 hover:border-white/30 hover:text-zinc-100 disabled:opacity-40 sm:min-h-0 sm:px-2.5 sm:text-[11px]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>

                    {uploadPrompt.phase !== 'picking' && (
                      <div className="space-y-1">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                          <div
                            className="h-full rounded-full bg-sky-400 transition-all duration-150"
                            style={{ width: `${Math.max(4, uploadPrompt.progressPct)}%` }}
                          />
                        </div>
                        {uploadPrompt.selectedNames.length > 0 && (
                          <p className="truncate font-mono text-[10px] text-zinc-400">
                            {uploadPrompt.selectedNames.join(', ')}
                          </p>
                        )}
                      </div>
                    )}

                    {uploadPrompt.error && (
                      <p className="flex items-center gap-1.5 text-[11px] text-rose-300">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>{uploadPrompt.error}</span>
                      </p>
                    )}
                  </div>
                )}

                {cell.cell_type === 'code' && cell.outputs.length > 0 && (
                  <div className="space-y-2 border-t border-white/[0.06] bg-[#060608]/80 px-3.5 py-3">
                    {cell.outputs.map((out, oi) => (
                      <OutputItem key={`${cell.id}-out-${oi}`} output={out} />
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
