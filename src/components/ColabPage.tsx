import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FileCode,
  FolderUp,
  HardDrive,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Send,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import { api, formatBytes } from '../lib/api';
import {
  COLAB_API,
  createEmptyNotebook,
  isNotebookFileName,
  parseIpynb,
  serializeIpynb,
  type ColabDriveNotebook,
  type ColabRuntime,
  type ColabRuntimeFile,
  type ColabStatus,
  type NotebookDocument,
} from '../lib/colab';
import { Modal } from './Modal';
import { NotebookWorkspace } from './NotebookWorkspace';
import type { Subject, SubjectFile, SubjectFilesResponse } from '../types';

const SCRATCH_STORAGE_KEY = 'dayos_colab_scratch_v1';
const CALLBACK_MESSAGES: Record<string, { tone: 'ok' | 'err'; text: string }> = {
  connected: { tone: 'ok', text: 'Google Colab connected. Select a runtime or run any cell.' },
  denied: { tone: 'err', text: 'Google Colab sign-in was cancelled.' },
  permissions: {
    tone: 'err',
    text: 'Colab permission (colaboratory scope) was not granted. Please allow it to run code.',
  },
  invalid_state: {
    tone: 'err',
    text: 'Colab sign-in expired or belonged to another browser session. Try connecting again.',
  },
  error: {
    tone: 'err',
    text: 'Google Colab connection could not be completed. Check Cloud Console settings and try again.',
  },
};

interface ColabPageProps {
  semesterId: number;
  semesterName: string;
  onDataChanged: () => void;
}

export function ColabPage({ semesterId, semesterName, onDataChanged }: ColabPageProps) {
  const [banner, setBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(() => {
    const code = new URLSearchParams(window.location.search).get('colab') || '';
    return CALLBACK_MESSAGES[code] || null;
  });

  const [notebookTitle, setNotebookTitle] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(SCRATCH_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { title?: string };
        if (parsed?.title) return parsed.title;
      }
    } catch {}
    return 'scratch_lab.ipynb';
  });

  const [notebook, setNotebook] = useState<NotebookDocument>(() => {
    try {
      const saved = localStorage.getItem(SCRATCH_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { doc?: Record<string, unknown> };
        if (parsed?.doc) return parseIpynb(parsed.doc);
      }
    } catch {}
    return createEmptyNotebook('DayOS Colab Lab');
  });

  const [activeDayosFile, setActiveDayosFile] = useState<SubjectFile | null>(null);
  const [activeDriveNotebook, setActiveDriveNotebook] = useState<{
    id: string;
    colabUrl: string;
  } | null>(null);

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [dayosFiles, setDayosFiles] = useState<SubjectFile[]>([]);
  const [driveNotebooks, setDriveNotebooks] = useState<ColabDriveNotebook[]>([]);
  const [loadingDrive, setLoadingDrive] = useState(false);

  const [activeRuntime, setActiveRuntime] = useState<ColabRuntime | null>(null);
  const [colabStatus, setColabStatus] = useState<ColabStatus | null>(null);
  const [runtimeFiles, setRuntimeFiles] = useState<ColabRuntimeFile[]>([]);
  const [loadingRuntimeFiles, setLoadingRuntimeFiles] = useState(false);
  const [pushResourceId, setPushResourceId] = useState('');
  const [pushingFile, setPushingFile] = useState(false);
  const [sideMsg, setSideMsg] = useState('');
  const [sideErr, setSideErr] = useState('');

  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveSubjectId, setSaveSubjectId] = useState('');
  const [saveFolder, setSaveFolder] = useState('Notes');
  const [savingToSubject, setSavingToSubject] = useState(false);

  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('colab')) {
      params.delete('colab');
      const next = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', next);
    }
  }, []);

  useEffect(() => {
    if (activeDayosFile || activeDriveNotebook) return;
    try {
      localStorage.setItem(
        SCRATCH_STORAGE_KEY,
        JSON.stringify({ title: notebookTitle, doc: JSON.parse(serializeIpynb(notebook)) })
      );
    } catch {}
  }, [notebook, notebookTitle, activeDayosFile, activeDriveNotebook]);

  const loadSemesterData = useCallback(async () => {
    try {
      const [subs, filesRes] = await Promise.all([
        api.get<Subject[]>(`/api/subjects?semesterId=${semesterId}`),
        api.get<SubjectFilesResponse>(`/api/files?semesterId=${semesterId}`),
      ]);
      setSubjects(subs);
      setDayosFiles(filesRes.files);
      setSaveSubjectId((prev) =>
        subs.some((s) => String(s.id) === prev) ? prev : subs[0] ? String(subs[0].id) : ''
      );
    } catch {}
  }, [semesterId]);

  useEffect(() => {
    loadSemesterData();
  }, [loadSemesterData]);

  const dayosNotebooks = useMemo(
    () => dayosFiles.filter((f) => isNotebookFileName(f.original_name, f.mime_type)),
    [dayosFiles]
  );

  const pushableResources = useMemo(
    () =>
      dayosFiles.filter(
        (f) => f.size_bytes > 0 && f.size_bytes <= 10 * 1024 * 1024 && !/\.html?$/i.test(f.original_name)
      ),
    [dayosFiles]
  );

  const loadDriveNotebooks = useCallback(async () => {
    if (!colabStatus?.connected || !colabStatus.driveFileEnabled) {
      setDriveNotebooks([]);
      return;
    }
    setLoadingDrive(true);
    try {
      const res = await api.get<{ files: ColabDriveNotebook[] }>(`${COLAB_API}/drive/notebooks`);
      setDriveNotebooks(res.files);
    } catch {
      setDriveNotebooks([]);
    } finally {
      setLoadingDrive(false);
    }
  }, [colabStatus?.connected, colabStatus?.driveFileEnabled]);

  useEffect(() => {
    loadDriveNotebooks();
  }, [loadDriveNotebooks]);

  const loadRuntimeFiles = useCallback(async () => {
    if (!activeRuntime?.id) {
      setRuntimeFiles([]);
      return;
    }
    setLoadingRuntimeFiles(true);
    try {
      const res = await api.get<{ items: ColabRuntimeFile[] }>(
        `${COLAB_API}/runtimes/${encodeURIComponent(activeRuntime.id)}/files`
      );
      setRuntimeFiles(res.items);
    } catch {
      setRuntimeFiles([]);
    } finally {
      setLoadingRuntimeFiles(false);
    }
  }, [activeRuntime?.id]);

  useEffect(() => {
    loadRuntimeFiles();
  }, [loadRuntimeFiles]);

  const handleRuntimeChange = useCallback((rt: ColabRuntime | null, st: ColabStatus | null) => {
    setActiveRuntime(rt);
    setColabStatus(st);
  }, []);

  async function openDayosNotebook(file: SubjectFile) {
    setSideErr('');
    setSideMsg('');
    try {
      const res = await fetch(`/api/files/${file.id}/content`, { credentials: 'include' });
      const text = await res.text();
      const parsed = parseIpynb(text);
      setNotebook(parsed);
      setNotebookTitle(file.original_name);
      setActiveDayosFile(file);
      setActiveDriveNotebook(null);
      setSideMsg(`Opened "${file.original_name}" from ${file.subject_code || file.subject_name || 'DayOS'}.`);
    } catch (e) {
      setSideErr(e instanceof Error ? e.message : 'Could not open DayOS notebook.');
    }
  }

  async function openDriveNotebook(item: ColabDriveNotebook) {
    setSideErr('');
    setSideMsg('');
    try {
      const res = await api.get<{
        id: string;
        name: string;
        colabUrl: string;
        notebook: Record<string, unknown>;
      }>(`${COLAB_API}/drive/notebooks/${encodeURIComponent(item.id)}`);
      setNotebook(parseIpynb(res.notebook));
      setNotebookTitle(res.name);
      setActiveDayosFile(null);
      setActiveDriveNotebook({ id: res.id, colabUrl: res.colabUrl });
      setSideMsg(`Opened "${res.name}" from Google Drive.`);
    } catch (e) {
      setSideErr(e instanceof Error ? e.message : 'Could not load Drive notebook.');
    }
  }

  function startBlankNotebook() {
    setActiveDayosFile(null);
    setActiveDriveNotebook(null);
    setNotebookTitle('scratch_lab.ipynb');
    setNotebook(createEmptyNotebook('DayOS Colab Lab'));
    setSideMsg('Created new scratch notebook.');
    setSideErr('');
  }

  function handleLocalUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseIpynb(String(reader.result || ''));
        setActiveDayosFile(null);
        setActiveDriveNotebook(null);
        setNotebookTitle(file.name);
        setNotebook(parsed);
        setSideMsg(`Loaded "${file.name}" from your device.`);
        setSideErr('');
      } catch (err) {
        setSideErr(err instanceof Error ? err.message : 'Invalid .ipynb file.');
      }
    };
    reader.readAsText(file);
  }

  async function saveNewToSubject(e: React.FormEvent) {
    e.preventDefault();
    if (!saveSubjectId) return;
    setSavingToSubject(true);
    setSideErr('');
    try {
      const fileName = notebookTitle.toLowerCase().endsWith('.ipynb')
        ? notebookTitle
        : `${notebookTitle}.ipynb`;
      const blob = new Blob([serializeIpynb(notebook)], {
        type: 'application/x-ipynb+json',
      });
      const fd = new FormData();
      fd.append('semesterId', String(semesterId));
      fd.append('subjectId', saveSubjectId);
      fd.append('folderPath', saveFolder.trim() || 'Notes');
      fd.append('kind', 'notes');
      fd.append('notes', 'Created/executed in DayOS Colab Runner');
      fd.append('files', blob, fileName);
      const res = await api.upload<{ ok: boolean; files: SubjectFile[] }>('/api/files/upload', fd);
      const created = res.files?.[0] || null;
      if (created) {
        setActiveDayosFile(created);
        setNotebookTitle(created.original_name);
      }
      setSaveModalOpen(false);
      setSideMsg(`Saved "${fileName}" into DayOS Resources.`);
      await loadSemesterData();
      onDataChanged();
    } catch (err) {
      setSideErr(err instanceof Error ? err.message : 'Could not save notebook to subject.');
    } finally {
      setSavingToSubject(false);
    }
  }

  async function pushFileToRuntime() {
    if (!activeRuntime?.id || !pushResourceId) return;
    setPushingFile(true);
    setSideErr('');
    try {
      const res = await api.post<{ path: string; sizeBytes: number }>(
        `${COLAB_API}/runtimes/${encodeURIComponent(activeRuntime.id)}/files/push-resource`,
        { fileId: Number(pushResourceId) }
      );
      setSideMsg(`Pushed "${res.path}" (${formatBytes(res.sizeBytes)}) into Colab runtime.`);
      await loadRuntimeFiles();
    } catch (e) {
      setSideErr(e instanceof Error ? e.message : 'Failed to push file to Colab runtime.');
    } finally {
      setPushingFile(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-zinc-100">
            <Terminal className="h-5 w-5 text-sky-300" />
            Google Colab Runner
          </h1>
          <p className="text-xs text-zinc-500">
            Execute Python notebooks &amp; labs remotely on Colab runtimes · {semesterName}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={uploadInputRef}
            type="file"
            accept=".ipynb,application/x-ipynb+json,application/json"
            onChange={handleLocalUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={startBlankNotebook}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
          >
            <Plus className="h-3.5 w-3.5" />
            New Scratchpad
          </button>
          <button
            type="button"
            onClick={() => uploadInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
          >
            <Upload className="h-3.5 w-3.5" />
            Load .ipynb
          </button>
          {!activeDayosFile && (
            <button
              type="button"
              onClick={() => setSaveModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20"
            >
              <FolderUp className="h-3.5 w-3.5" />
              Save to Subject
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div
          role="status"
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
            banner.tone === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <span className="flex items-center gap-2">
            {banner.tone === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Dismiss notice"
            className="rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {(sideMsg || sideErr) && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
            sideErr
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              : 'border-sky-500/30 bg-sky-500/10 text-sky-200'
          }`}
        >
          {sideErr ? <AlertCircle className="h-3.5 w-3.5 shrink-0" /> : <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
          <span>{sideErr || sideMsg}</span>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[290px_1fr]">
        {/* Left Sidebar: Notebooks & Runtime Files */}
        <aside className="space-y-3">
          {/* Active Notebook Title */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 space-y-2">
            <label htmlFor="colab-nb-title" className="block font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Active Notebook
            </label>
            <input
              id="colab-nb-title"
              type="text"
              value={notebookTitle}
              onChange={(e) => setNotebookTitle(e.target.value)}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-white/25"
            />
            {activeDayosFile && (
              <p className="text-[11px] text-emerald-300/90">
                Linked to DayOS: {activeDayosFile.subject_code || activeDayosFile.subject_name} /{' '}
                {activeDayosFile.folder_path}
              </p>
            )}
            {activeDriveNotebook && (
              <a
                href={activeDriveNotebook.colabUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:underline"
              >
                <ExternalLink className="h-3 w-3" />
                Open this file in Colab Web
              </a>
            )}
          </div>

          {/* DayOS Subject .ipynb Files */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                <BookOpen className="h-3.5 w-3.5 text-amber-300" />
                DayOS Notebooks ({dayosNotebooks.length})
              </h2>
              <button
                type="button"
                onClick={loadSemesterData}
                title="Refresh DayOS notebooks"
                className="text-zinc-500 hover:text-zinc-200"
              >
                <RefreshCw className="h-3 w-3" />
              </button>
            </div>
            {dayosNotebooks.length === 0 ? (
              <p className="text-[11px] leading-relaxed text-zinc-500">
                No <code>.ipynb</code> files saved in {semesterName} yet. Upload one in Resources or import from Classroom.
              </p>
            ) : (
              <div className="max-h-52 space-y-1 overflow-y-auto pr-1">
                {dayosNotebooks.map((f) => {
                  const selected = activeDayosFile?.id === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => openDayosNotebook(f)}
                      className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                        selected
                          ? 'border-sky-400/40 bg-sky-500/10 text-sky-100'
                          : 'border-white/[0.06] bg-[#111115] text-zinc-300 hover:border-white/20'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-medium">
                        <FileCode className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                        <span className="truncate">{f.original_name}</span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                        {f.subject_code || f.subject_name} · {formatBytes(f.size_bytes)}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Google Drive Notebooks */}
          {colabStatus?.connected && colabStatus.driveFileEnabled && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                  <HardDrive className="h-3.5 w-3.5 text-sky-300" />
                  Google Drive ({driveNotebooks.length})
                </h2>
                <button
                  type="button"
                  onClick={loadDriveNotebooks}
                  disabled={loadingDrive}
                  className="text-zinc-500 hover:text-zinc-200"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingDrive ? 'animate-spin' : ''}`} />
                </button>
              </div>
              {driveNotebooks.length === 0 ? (
                <p className="text-[11px] text-zinc-500">
                  Notebooks saved via DayOS (<code>drive.file</code>) appear here.
                </p>
              ) : (
                <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                  {driveNotebooks.map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-1.5 rounded-lg border border-white/[0.06] bg-[#111115] px-2.5 py-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => openDriveNotebook(d)}
                        className="min-w-0 flex-1 truncate text-left text-xs text-zinc-200 hover:underline"
                      >
                        {d.name}
                      </button>
                      {d.colabUrl && (
                        <a
                          href={d.colabUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open in Google Colab"
                          className="shrink-0 text-sky-300 hover:text-sky-200"
                        >
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Runtime Files & Push DayOS Dataset */}
          {activeRuntime && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-zinc-200">Runtime VM Files</h2>
                <button
                  type="button"
                  onClick={loadRuntimeFiles}
                  disabled={loadingRuntimeFiles}
                  className="text-zinc-500 hover:text-zinc-200"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingRuntimeFiles ? 'animate-spin' : ''}`} />
                </button>
              </div>
              {pushableResources.length > 0 && (
                <div className="flex gap-1.5">
                  <select
                    aria-label="Push DayOS resource to runtime"
                    value={pushResourceId}
                    onChange={(e) => setPushResourceId(e.target.value)}
                    className="min-w-0 flex-1 rounded-lg border border-white/[0.09] bg-[#111115] px-2 py-1 text-[11px] text-zinc-200"
                  >
                    <option value="">Push DayOS file...</option>
                    {pushableResources.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.original_name} ({formatBytes(f.size_bytes)})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!pushResourceId || pushingFile}
                    onClick={pushFileToRuntime}
                    title="Upload file into runtime working directory"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/[0.1] bg-[#141419] px-2 py-1 text-[11px] text-zinc-200 hover:border-white/25 disabled:opacity-40"
                  >
                    {pushingFile ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                  </button>
                </div>
              )}
              <div className="max-h-40 space-y-1 overflow-y-auto font-mono text-[10px] text-zinc-400">
                {runtimeFiles.length === 0 ? (
                  <p className="text-zinc-500">Empty workspace directory.</p>
                ) : (
                  runtimeFiles.map((rf) => (
                    <div key={rf.path} className="flex items-center justify-between gap-2 truncate">
                      <span className="truncate">
                        {rf.type === 'directory' ? `/${rf.name}` : rf.name}
                      </span>
                      {rf.size !== null && <span className="text-zinc-600">{formatBytes(rf.size)}</span>}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </aside>

        {/* Main Interactive Notebook Canvas */}
        <div className="min-w-0">
          <NotebookWorkspace
            notebook={notebook}
            onChangeNotebook={setNotebook}
            title={notebookTitle}
            sessionPath={notebookTitle || 'dayos.ipynb'}
            dayosFile={activeDayosFile}
            onDayosSaved={() => {
              loadSemesterData();
              onDataChanged();
            }}
            onRuntimeChange={handleRuntimeChange}
          />
        </div>
      </div>

      {/* Modal: Save Scratch Notebook into DayOS Subject */}
      <Modal
        open={saveModalOpen}
        onClose={() => !savingToSubject && setSaveModalOpen(false)}
        title="Save Notebook to DayOS"
        subtitle={semesterName}
        maxWidth="max-w-md"
      >
        <form onSubmit={saveNewToSubject} className="space-y-4">
          <div>
            <label htmlFor="colab-save-name" className="mb-1 block text-xs text-zinc-400">
              File Name
            </label>
            <input
              id="colab-save-name"
              type="text"
              value={notebookTitle}
              onChange={(e) => setNotebookTitle(e.target.value)}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>
          <div>
            <label htmlFor="colab-save-subject" className="mb-1 block text-xs text-zinc-400">
              Subject
            </label>
            <select
              id="colab-save-subject"
              value={saveSubjectId}
              onChange={(e) => setSaveSubjectId(e.target.value)}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            >
              <option value="">Choose a subject</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code ? `${s.code} · ` : ''}
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="colab-save-folder" className="mb-1 block text-xs text-zinc-400">
              Resource Folder
            </label>
            <input
              id="colab-save-folder"
              type="text"
              value={saveFolder}
              onChange={(e) => setSaveFolder(e.target.value)}
              placeholder="Notes"
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>
          <button
            type="submit"
            disabled={!saveSubjectId || savingToSubject}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
          >
            {savingToSubject ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save Notebook
          </button>
        </form>
      </Modal>
    </div>
  );
}
