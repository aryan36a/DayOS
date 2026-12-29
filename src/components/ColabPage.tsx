import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileCode,
  FileText,
  Folder,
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
  makeCellId,
  parseIpynb,
  serializeIpynb,
  type ColabDriveNotebook,
  type ColabRuntime,
  type ColabRuntimeFile,
  type ColabStatus,
  type NotebookDocument,
  type NotebookPdfMode,
} from '../lib/colab';
import { Modal } from './Modal';
import { NotebookWorkspace } from './NotebookWorkspace';
import { RESOURCE_CATEGORIES } from './ResourcesPage';
import type { Assignment, Semester, SemestersResponse, Subject, SubjectFile, SubjectFilesResponse } from '../types';

const SCRATCH_STORAGE_KEY = 'dayos_colab_scratch_v1';
const TABS_STORAGE_KEY = 'dayos_colab_tabs_v1';

interface OpenNotebookTab {
  tabId: string;
  title: string;
  notebook: NotebookDocument;
  sessionPath: string;
  dayosFile: SubjectFile | null;
  driveNotebook: { id: string; colabUrl: string } | null;
  dirty: boolean;
}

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

function makeScratchTab(title = 'scratch_lab.ipynb', notebook?: NotebookDocument): OpenNotebookTab {
  const tabId = `tab-${makeCellId()}`;
  return {
    tabId,
    title,
    notebook: notebook || createEmptyNotebook('DayOS Colab Lab'),
    sessionPath: `${tabId}-${title}`,
    dayosFile: null,
    driveNotebook: null,
    dirty: false,
  };
}

function loadInitialTabs(): { tabs: OpenNotebookTab[]; activeTabId: string } {
  try {
    const rawTabs = localStorage.getItem(TABS_STORAGE_KEY);
    if (rawTabs) {
      const parsed = JSON.parse(rawTabs) as {
        activeTabId?: string;
        tabs?: Array<{
          tabId: string;
          title: string;
          doc: Record<string, unknown>;
          sessionPath?: string;
          dayosFile?: SubjectFile | null;
          driveNotebook?: { id: string; colabUrl: string } | null;
          dirty?: boolean;
        }>;
      };
      if (Array.isArray(parsed?.tabs) && parsed.tabs.length > 0) {
        const restored: OpenNotebookTab[] = [];
        for (const t of parsed.tabs.slice(0, 12)) {
          try {
            restored.push({
              tabId: t.tabId || `tab-${makeCellId()}`,
              title: t.title || 'scratch_lab.ipynb',
              notebook: parseIpynb(t.doc),
              sessionPath: t.sessionPath || `${t.tabId}-${t.title || 'dayos.ipynb'}`,
              dayosFile: t.dayosFile || null,
              driveNotebook: t.driveNotebook || null,
              dirty: Boolean(t.dirty),
            });
          } catch {}
        }
        if (restored.length > 0) {
          const active = restored.some((t) => t.tabId === parsed.activeTabId)
            ? (parsed.activeTabId as string)
            : restored[0].tabId;
          return { tabs: restored, activeTabId: active };
        }
      }
    }
  } catch {}

  try {
    const legacy = localStorage.getItem(SCRATCH_STORAGE_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy) as { title?: string; doc?: Record<string, unknown> };
      if (parsed?.doc) {
        const tab = makeScratchTab(parsed.title || 'scratch_lab.ipynb', parseIpynb(parsed.doc));
        return { tabs: [tab], activeTabId: tab.tabId };
      }
    }
  } catch {}

  const first = makeScratchTab();
  return { tabs: [first], activeTabId: first.tabId };
}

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

  const initialTabState = useMemo(loadInitialTabs, []);
  const [tabs, setTabs] = useState<OpenNotebookTab[]>(initialTabState.tabs);
  const [activeTabId, setActiveTabId] = useState<string>(initialTabState.activeTabId);

  const activeTab = useMemo(
    () => tabs.find((t) => t.tabId === activeTabId) || tabs[0],
    [tabs, activeTabId]
  );

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [dayosFiles, setDayosFiles] = useState<SubjectFile[]>([]);
  const [driveNotebooks, setDriveNotebooks] = useState<ColabDriveNotebook[]>([]);
  const [loadingDrive, setLoadingDrive] = useState(false);

  const [activeRuntime, setActiveRuntime] = useState<ColabRuntime | null>(null);
  const [colabStatus, setColabStatus] = useState<ColabStatus | null>(null);
  const [runtimeFiles, setRuntimeFiles] = useState<ColabRuntimeFile[]>([]);
  const [runtimeFilesDir, setRuntimeFilesDir] = useState('content');
  const [loadingRuntimeFiles, setLoadingRuntimeFiles] = useState(false);
  const [pushResourceId, setPushResourceId] = useState('');
  const [pushingFile, setPushingFile] = useState(false);
  const [downloadingRuntimePath, setDownloadingRuntimePath] = useState('');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sideMsg, setSideMsg] = useState('');
  const [sideErr, setSideErr] = useState('');

  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveSubjectId, setSaveSubjectId] = useState('');
  const [saveFolder, setSaveFolder] = useState('Notes');
  const [savingToSubject, setSavingToSubject] = useState(false);

  const [pdfModalOpen, setPdfModalOpen] = useState(false);
  const [pdfMode, setPdfMode] = useState<NotebookPdfMode>('both');
  const [pdfIncludeMarkdown, setPdfIncludeMarkdown] = useState(true);
  const [pdfFilename, setPdfFilename] = useState('');
  const [pdfTargetKind, setPdfTargetKind] = useState<'resource' | 'assignment'>('resource');
  const [pdfSemesters, setPdfSemesters] = useState<Semester[]>([]);
  const [pdfSemesterId, setPdfSemesterId] = useState<string>(() => String(semesterId));
  const [pdfSubjects, setPdfSubjects] = useState<Subject[]>([]);
  const [pdfSubjectId, setPdfSubjectId] = useState('');
  const [pdfExistingFolders, setPdfExistingFolders] = useState<string[]>([]);
  const [pdfSelectedFolder, setPdfSelectedFolder] = useState('Imp Resources');
  const [pdfNewFolder, setPdfNewFolder] = useState('');
  const [pdfAssignments, setPdfAssignments] = useState<Assignment[]>([]);
  const [pdfAssignmentId, setPdfAssignmentId] = useState('');
  const [loadingPdfMeta, setLoadingPdfMeta] = useState(false);
  const [exportingPdf, setExportingPdf] = useState<'save' | 'download' | null>(null);
  const [pdfError, setPdfError] = useState('');
  const [toast, setToast] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((tone: 'ok' | 'err', text: string) => {
    setToast({ tone, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    if (tone === 'ok') {
      toastTimerRef.current = window.setTimeout(() => setToast(null), 6000);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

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
    try {
      const payload = {
        activeTabId: activeTab.tabId,
        tabs: tabs.slice(0, 12).map((t) => ({
          tabId: t.tabId,
          title: t.title,
          doc: JSON.parse(serializeIpynb(t.notebook)),
          sessionPath: t.sessionPath,
          dayosFile: t.dayosFile,
          driveNotebook: t.driveNotebook,
          dirty: t.dirty,
        })),
      };
      localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(payload));
    } catch {}
  }, [tabs, activeTab.tabId]);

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

  const loadRuntimeFiles = useCallback(
    async (dirOverride?: string) => {
      if (!activeRuntime?.id) {
        setRuntimeFiles([]);
        return;
      }
      const targetDir = (dirOverride !== undefined ? dirOverride : runtimeFilesDir).replace(
        /^\/+|\/+$/g,
        ''
      );
      setLoadingRuntimeFiles(true);
      try {
        const qs = targetDir ? `?path=${encodeURIComponent(targetDir)}` : '';
        const res = await api.get<{ path: string; items: ColabRuntimeFile[] }>(
          `${COLAB_API}/runtimes/${encodeURIComponent(activeRuntime.id)}/files${qs}`
        );
        setRuntimeFiles(res.items);
        if (dirOverride !== undefined) {
          setRuntimeFilesDir(res.path ?? targetDir);
        }
      } catch {
        // Fallback to container root if /content is unavailable on a custom runtime.
        if (targetDir === 'content') {
          try {
            const rootRes = await api.get<{ path: string; items: ColabRuntimeFile[] }>(
              `${COLAB_API}/runtimes/${encodeURIComponent(activeRuntime.id)}/files`
            );
            setRuntimeFiles(rootRes.items);
            setRuntimeFilesDir('');
          } catch {
            setRuntimeFiles([]);
          }
        } else {
          setRuntimeFiles([]);
        }
      } finally {
        setLoadingRuntimeFiles(false);
      }
    },
    [activeRuntime?.id, runtimeFilesDir]
  );

  useEffect(() => {
    setRuntimeFilesDir('content');
  }, [activeRuntime?.id]);

  useEffect(() => {
    loadRuntimeFiles();
  }, [loadRuntimeFiles]);

  const handleRuntimeChange = useCallback((rt: ColabRuntime | null, st: ColabStatus | null) => {
    setActiveRuntime(rt);
    setColabStatus(st);
  }, []);

  const patchTabNotebook = useCallback(
    (docId: string, updater: (prev: NotebookDocument) => NotebookDocument) => {
      setTabs((prev) =>
        prev.map((t) =>
          t.tabId === docId ? { ...t, notebook: updater(t.notebook), dirty: true } : t
        )
      );
    },
    []
  );

  const updateActiveTab = useCallback(
    (updater: (tab: OpenNotebookTab) => OpenNotebookTab) => {
      setTabs((prev) => prev.map((t) => (t.tabId === activeTab.tabId ? updater(t) : t)));
    },
    [activeTab.tabId]
  );

  function addScratchTab() {
    const count = tabs.filter((t) => !t.dayosFile && !t.driveNotebook).length + 1;
    const title = count === 1 ? 'scratch_lab.ipynb' : `scratch_${count}.ipynb`;
    const nextTab = makeScratchTab(title, createEmptyNotebook(`DayOS Colab Lab ${count}`));
    setTabs((prev) => [...prev, nextTab]);
    setActiveTabId(nextTab.tabId);
    setSideMsg(`Opened new tab "${title}".`);
    setSideErr('');
  }

  function closeTab(tabId: string) {
    setTabs((prev) => {
      if (prev.length <= 1) {
        const fresh = makeScratchTab();
        setActiveTabId(fresh.tabId);
        return [fresh];
      }
      const idx = prev.findIndex((t) => t.tabId === tabId);
      const next = prev.filter((t) => t.tabId !== tabId);
      if (tabId === activeTab.tabId) {
        const fallback = next[Math.min(idx, next.length - 1)] || next[0];
        setActiveTabId(fallback.tabId);
      }
      return next;
    });
  }

  async function openDayosNotebook(file: SubjectFile) {
    const existing = tabs.find((t) => t.dayosFile?.id === file.id);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    setSideErr('');
    setSideMsg('');
    try {
      const res = await fetch(`/api/files/${file.id}/content`, { credentials: 'include' });
      const text = await res.text();
      const parsed = parseIpynb(text);
      const tabId = `dayos-${file.id}`;
      const newTab: OpenNotebookTab = {
        tabId,
        title: file.original_name,
        notebook: parsed,
        sessionPath: file.original_name,
        dayosFile: file,
        driveNotebook: null,
        dirty: false,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(tabId);
      setSideMsg(`Opened "${file.original_name}" from ${file.subject_code || file.subject_name || 'DayOS'}.`);
    } catch (e) {
      setSideErr(e instanceof Error ? e.message : 'Could not open DayOS notebook.');
    }
  }

  async function openDriveNotebook(item: ColabDriveNotebook) {
    const existing = tabs.find((t) => t.driveNotebook?.id === item.id);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    setSideErr('');
    setSideMsg('');
    try {
      const res = await api.get<{
        id: string;
        name: string;
        colabUrl: string;
        notebook: Record<string, unknown>;
      }>(`${COLAB_API}/drive/notebooks/${encodeURIComponent(item.id)}`);
      const tabId = `drive-${res.id}`;
      const newTab: OpenNotebookTab = {
        tabId,
        title: res.name,
        notebook: parseIpynb(res.notebook),
        sessionPath: res.name,
        dayosFile: null,
        driveNotebook: { id: res.id, colabUrl: res.colabUrl },
        dirty: false,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(tabId);
      setSideMsg(`Opened "${res.name}" from Google Drive.`);
    } catch (e) {
      setSideErr(e instanceof Error ? e.message : 'Could not load Drive notebook.');
    }
  }

  function handleLocalUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseIpynb(String(reader.result || ''));
        const newTab = makeScratchTab(file.name, parsed);
        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(newTab.tabId);
        setSideMsg(`Loaded "${file.name}" in a new tab.`);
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
      const fileName = activeTab.title.toLowerCase().endsWith('.ipynb')
        ? activeTab.title
        : `${activeTab.title}.ipynb`;
      const blob = new Blob([serializeIpynb(activeTab.notebook)], {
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
        updateActiveTab((t) => ({
          ...t,
          title: created.original_name,
          dayosFile: created,
          dirty: false,
        }));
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

  async function downloadRuntimeFile(rf: ColabRuntimeFile) {
    if (!activeRuntime?.id || rf.type === 'directory') return;
    setDownloadingRuntimePath(rf.path);
    setSideErr('');
    setSideMsg('');
    try {
      const qs = `?path=${encodeURIComponent(rf.path)}`;
      const res = await fetch(
        `${COLAB_API}/runtimes/${encodeURIComponent(activeRuntime.id)}/files/download${qs}`,
        { credentials: 'include' }
      );
      if (!res.ok) {
        let errMsg = `Failed to download "${rf.name}".`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data?.error) errMsg = data.error;
        } catch {}
        throw new Error(errMsg);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = rf.name || 'download';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setSideMsg(`Downloaded "${rf.name}" (${formatBytes(blob.size)}) from Colab runtime.`);
      showToast('ok', `Downloaded "${rf.name}" (${formatBytes(blob.size)}).`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : `Failed to download "${rf.name}".`;
      setSideErr(msg);
      showToast('err', msg);
    } finally {
      setDownloadingRuntimePath('');
    }
  }

  function defaultPdfFilename(rawTitle: string, mode: NotebookPdfMode): string {
    const stem =
      rawTitle
        .trim()
        .replace(/\.ipynb$/i, '')
        .replace(/\.pdf$/i, '')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || 'notebook';
    if (mode === 'code') return `${stem} - code.pdf`;
    if (mode === 'output') return `${stem} - output.pdf`;
    return `${stem}.pdf`;
  }

  const RESOURCE_CAT_IDS = useMemo(() => RESOURCE_CATEGORIES.map((c) => c.id), []);

  const isVisibleResourceFolder = useCallback(
    (fp: string) =>
      RESOURCE_CAT_IDS.some((cat) => fp === cat || fp.startsWith(`${cat}/`)),
    [RESOURCE_CAT_IDS]
  );

  const loadPdfFoldersForSubject = useCallback(
    async (semIdVal: string, subIdVal: string, preferredFolder?: string) => {
      if (!semIdVal || !subIdVal) {
        setPdfExistingFolders([...RESOURCE_CAT_IDS]);
        setPdfSelectedFolder('Imp Resources');
        setPdfAssignments([]);
        setPdfAssignmentId('');
        return;
      }
      try {
        const [filesRes, assignRes] = await Promise.all([
          api.get<SubjectFilesResponse>(
            `/api/files?semesterId=${encodeURIComponent(semIdVal)}&subjectId=${encodeURIComponent(subIdVal)}`
          ),
          api
            .get<Assignment[]>(
              `/api/assignments?semesterId=${encodeURIComponent(semIdVal)}&subjectId=${encodeURIComponent(subIdVal)}`
            )
            .catch(() => [] as Assignment[]),
        ]);

        const folderSet = new Set<string>(RESOURCE_CAT_IDS);
        for (const fl of filesRes.folders || []) {
          if (fl.folder_path && isVisibleResourceFolder(fl.folder_path)) {
            folderSet.add(fl.folder_path);
          }
        }
        for (const f of filesRes.files || []) {
          if (f.folder_path && isVisibleResourceFolder(f.folder_path)) {
            folderSet.add(f.folder_path);
          }
        }
        const sorted = Array.from(folderSet).sort((a, b) => a.localeCompare(b));
        setPdfExistingFolders(sorted);
        setPdfSelectedFolder((prev) => {
          if (preferredFolder && folderSet.has(preferredFolder)) return preferredFolder;
          if (prev && folderSet.has(prev)) return prev;
          return 'Imp Resources';
        });

        setPdfAssignments(assignRes);
        setPdfAssignmentId((prev) =>
          prev && assignRes.some((a) => String(a.id) === prev)
            ? prev
            : assignRes[0]
            ? String(assignRes[0].id)
            : ''
        );
      } catch {
        setPdfExistingFolders([...RESOURCE_CAT_IDS]);
        setPdfSelectedFolder('Imp Resources');
        setPdfAssignments([]);
        setPdfAssignmentId('');
      }
    },
    [RESOURCE_CAT_IDS, isVisibleResourceFolder]
  );

  const loadPdfSubjectsForSemester = useCallback(
    async (semIdVal: string, preferredSubjectId?: string, preferredFolder?: string) => {
      if (!semIdVal) {
        setPdfSubjects([]);
        setPdfSubjectId('');
        setPdfExistingFolders([...RESOURCE_CAT_IDS]);
        setPdfAssignments([]);
        setPdfAssignmentId('');
        return;
      }
      setLoadingPdfMeta(true);
      try {
        const subs = await api.get<Subject[]>(
          `/api/subjects?semesterId=${encodeURIComponent(semIdVal)}`
        );
        setPdfSubjects(subs);
        const chosen =
          (preferredSubjectId && subs.some((s) => String(s.id) === preferredSubjectId)
            ? preferredSubjectId
            : '') ||
          (subs[0] ? String(subs[0].id) : '');
        setPdfSubjectId(chosen);
        await loadPdfFoldersForSubject(semIdVal, chosen, preferredFolder);
      } catch {
        setPdfSubjects([]);
        setPdfSubjectId('');
        setPdfExistingFolders([...RESOURCE_CAT_IDS]);
        setPdfAssignments([]);
        setPdfAssignmentId('');
      } finally {
        setLoadingPdfMeta(false);
      }
    },
    [loadPdfFoldersForSubject, RESOURCE_CAT_IDS]
  );

  async function openPdfModal() {
    setPdfError('');
    setPdfMode('both');
    setPdfIncludeMarkdown(true);
    setPdfFilename(defaultPdfFilename(activeTab.title, 'both'));
    setPdfTargetKind('resource');
    setPdfNewFolder('');
    const initialSem = String(semesterId);
    const preferredSub = activeTab.dayosFile?.subject_id
      ? String(activeTab.dayosFile.subject_id)
      : subjects[0]
      ? String(subjects[0].id)
      : '';
    const existingFp = activeTab.dayosFile?.folder_path || '';
    const preferredFolder = isVisibleResourceFolder(existingFp) ? existingFp : 'Imp Resources';
    setPdfSemesterId(initialSem);
    setPdfSelectedFolder(preferredFolder);
    setPdfModalOpen(true);

    try {
      const semRes = await api.get<SemestersResponse>('/api/semesters');
      setPdfSemesters(semRes.semesters || []);
    } catch {
      setPdfSemesters([]);
    }
    await loadPdfSubjectsForSemester(initialSem, preferredSub, preferredFolder);
  }

  function handlePdfModeChange(nextMode: NotebookPdfMode) {
    const prevDefault = defaultPdfFilename(activeTab.title, pdfMode);
    setPdfMode(nextMode);
    if (!pdfFilename.trim() || pdfFilename.trim() === prevDefault) {
      setPdfFilename(defaultPdfFilename(activeTab.title, nextMode));
    }
  }

  async function generatePdfBlob(): Promise<{ blob: Blob; filename: string }> {
    const rawName = pdfFilename.trim() || defaultPdfFilename(activeTab.title, pdfMode);
    const finalName = rawName.toLowerCase().endsWith('.pdf') ? rawName : `${rawName}.pdf`;
    const res = await fetch(`${COLAB_API}/export-pdf`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: activeTab.title,
        notebook: JSON.parse(serializeIpynb(activeTab.notebook)),
        mode: pdfMode,
        includeMarkdown: pdfIncludeMarkdown,
        filename: finalName,
      }),
    });
    if (!res.ok) {
      let msg = 'Failed to generate PDF.';
      try {
        const data = (await res.json()) as { error?: string };
        if (data?.error) msg = data.error;
      } catch {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    return { blob, filename: finalName };
  }

  async function handleDownloadPdf() {
    setExportingPdf('download');
    setPdfError('');
    try {
      const { blob, filename } = await generatePdfBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setSideMsg(`Downloaded "${filename}" (${formatBytes(blob.size)}).`);
      showToast('ok', `Downloaded "${filename}" (${formatBytes(blob.size)}).`);
      setPdfModalOpen(false);
    } catch (e) {
      setPdfError(e instanceof Error ? e.message : 'Failed to export PDF.');
    } finally {
      setExportingPdf(null);
    }
  }

  function resolvePdfTargetFolder(): string {
    const base = pdfSelectedFolder.trim() || 'Imp Resources';
    const sub = pdfNewFolder
      .trim()
      .replace(/^\/+|\/+$/g, '')
      .replace(/\\/g, '/');
    return sub ? `${base}/${sub}` : base;
  }

  async function handleSavePdfToFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!pdfSemesterId || !pdfSubjectId) {
      setPdfError('Select a semester and subject first.');
      return;
    }
    if (pdfTargetKind === 'assignment' && !pdfAssignmentId) {
      setPdfError('Select an assignment or switch to Resource Folder.');
      return;
    }
    setExportingPdf('save');
    setPdfError('');
    try {
      const { blob, filename } = await generatePdfBlob();
      const fd = new FormData();
      fd.append('semesterId', pdfSemesterId);
      fd.append('subjectId', pdfSubjectId);
      let destLabel = '';
      const subName = pdfSubjects.find((s) => String(s.id) === pdfSubjectId)?.name || 'subject';

      if (pdfTargetKind === 'assignment') {
        fd.append('assignmentId', pdfAssignmentId);
        fd.append('kind', 'submission');
        const assignTitle =
          pdfAssignments.find((a) => String(a.id) === pdfAssignmentId)?.title || 'Assignment';
        destLabel = `${subName} · ${assignTitle} (Assignments)`;
      } else {
        const targetFolder = resolvePdfTargetFolder();
        fd.append('folderPath', targetFolder);
        fd.append('kind', 'resource');
        destLabel = `${subName} / ${targetFolder} (Resources)`;
      }
      fd.append('files', blob, filename);

      await api.upload<{ ok: boolean; files: SubjectFile[] }>('/api/files/upload', fd);
      const okText = `Saved "${filename}" (${formatBytes(blob.size)}) to ${destLabel}.`;
      setSideMsg(okText);
      showToast('ok', okText);
      setPdfModalOpen(false);
      await loadSemesterData();
      onDataChanged();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to save PDF to subject folder.';
      setPdfError(msg);
      showToast('err', msg);
    } finally {
      setExportingPdf(null);
    }
  }

  async function pushFileToRuntime() {
    if (!activeRuntime?.id || !pushResourceId) return;
    const chosen = pushableResources.find((f) => String(f.id) === pushResourceId);
    const safeBase = chosen
      ? chosen.original_name.replace(/[^a-zA-Z0-9._-]/g, '_')
      : '';
    const targetName =
      safeBase && runtimeFilesDir ? `${runtimeFilesDir}/${safeBase}` : undefined;
    setPushingFile(true);
    setSideErr('');
    try {
      const res = await api.post<{ path: string; sizeBytes: number }>(
        `${COLAB_API}/runtimes/${encodeURIComponent(activeRuntime.id)}/files/push-resource`,
        {
          fileId: Number(pushResourceId),
          ...(targetName ? { targetName } : {}),
        }
      );
      setSideMsg(`Pushed "/${res.path}" (${formatBytes(res.sizeBytes)}) into Colab runtime.`);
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

        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
          <input
            ref={uploadInputRef}
            type="file"
            accept=".ipynb,application/x-ipynb+json,application/json"
            onChange={handleLocalUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={addScratchTab}
            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25 sm:min-h-0"
          >
            <Plus className="h-3.5 w-3.5" />
            New Tab
          </button>
          <button
            type="button"
            onClick={() => uploadInputRef.current?.click()}
            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25 sm:min-h-0"
          >
            <Upload className="h-3.5 w-3.5" />
            Load .ipynb
          </button>
          {!activeTab.dayosFile && (
            <button
              type="button"
              onClick={() => setSaveModalOpen(true)}
              className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 sm:min-h-0"
            >
              <FolderUp className="h-3.5 w-3.5" />
              Save to Subject
            </button>
          )}
          <a
            href={activeTab.driveNotebook?.colabUrl || 'https://colab.research.google.com/'}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/20 sm:min-h-0 ${
              activeTab.dayosFile ? 'col-span-2 sm:col-span-1' : ''
            }`}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open Colab Web
          </a>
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
        {/* Mobile/Tablet Collapsible Sidebar Toggle */}
        <button
          type="button"
          onClick={() => setMobileSidebarOpen((v) => !v)}
          className="order-2 flex min-h-[42px] w-full items-center justify-between gap-2 rounded-xl border border-white/[0.1] bg-[#0b0b0e] px-3.5 py-2.5 text-left text-xs font-medium text-zinc-200 transition hover:border-white/20 lg:hidden"
        >
          <span className="flex min-w-0 items-center gap-2">
            <BookOpen className="h-4 w-4 shrink-0 text-amber-300" />
            <span className="truncate">
              Notebooks, Drive &amp; VM Files
            </span>
            <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
              {dayosNotebooks.length + driveNotebooks.length} nb
              {activeRuntime ? ` · /${runtimeFilesDir || ''}` : ''}
            </span>
          </span>
          {mobileSidebarOpen ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-zinc-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-zinc-400" />
          )}
        </button>

        {/* Left Sidebar: Notebooks & Runtime Files */}
        <aside
          className={`${
            mobileSidebarOpen ? 'block' : 'hidden'
          } order-3 space-y-3 lg:order-1 lg:block`}
        >
          {/* Active Notebook Title */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 space-y-2">
            <label htmlFor="colab-nb-title" className="block font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Active Tab Name
            </label>
            <input
              id="colab-nb-title"
              type="text"
              value={activeTab.title}
              onChange={(e) => updateActiveTab((t) => ({ ...t, title: e.target.value }))}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-white/25"
            />
            {activeTab.dayosFile && (
              <p className="text-[11px] text-emerald-300/90">
                Linked to DayOS: {activeTab.dayosFile.subject_code || activeTab.dayosFile.subject_name} /{' '}
                {activeTab.dayosFile.folder_path}
              </p>
            )}
            {activeTab.driveNotebook && (
              <a
                href={activeTab.driveNotebook.colabUrl}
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
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 lg:h-6 lg:w-6"
              >
                <RefreshCw className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
              </button>
            </div>
            {dayosNotebooks.length === 0 ? (
              <p className="text-[11px] leading-relaxed text-zinc-500">
                No <code>.ipynb</code> files saved in {semesterName} yet. Upload one in Resources or import from Classroom.
              </p>
            ) : (
              <div className="max-h-52 space-y-1 overflow-y-auto pr-1">
                {dayosNotebooks.map((f) => {
                  const isOpen = tabs.some((t) => t.dayosFile?.id === f.id);
                  const selected = activeTab.dayosFile?.id === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => openDayosNotebook(f)}
                      className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                        selected
                          ? 'border-sky-400/40 bg-sky-500/10 text-sky-100'
                          : isOpen
                          ? 'border-white/[0.14] bg-[#14141b] text-zinc-200'
                          : 'border-white/[0.06] bg-[#111115] text-zinc-300 hover:border-white/20'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-medium">
                        <FileCode className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                        <span className="truncate">{f.original_name}</span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                        {f.subject_code || f.subject_name} · {formatBytes(f.size_bytes)}
                        {isOpen ? ' · Open' : ''}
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
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 lg:h-6 lg:w-6"
                >
                  <RefreshCw className={`h-3.5 w-3.5 lg:h-3 lg:w-3 ${loadingDrive ? 'animate-spin' : ''}`} />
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
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-xs font-semibold text-zinc-200">Runtime VM Files</h2>
                  <p className="truncate font-mono text-[10px] text-zinc-500">
                    /{runtimeFilesDir}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {runtimeFilesDir !== 'content' && (
                    <button
                      type="button"
                      onClick={() => void loadRuntimeFiles('content')}
                      title="Go to /content"
                      className="rounded-md border border-white/[0.08] bg-[#111115] px-1.5 py-1 font-mono text-[10px] text-zinc-400 hover:border-white/20 hover:text-zinc-200"
                    >
                      /content
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void loadRuntimeFiles()}
                    disabled={loadingRuntimeFiles}
                    title="Refresh runtime files"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 lg:h-6 lg:w-6"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 lg:h-3 lg:w-3 ${loadingRuntimeFiles ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>
              {pushableResources.length > 0 && (
                <div className="flex gap-1.5">
                  <select
                    aria-label="Push DayOS resource to runtime"
                    value={pushResourceId}
                    onChange={(e) => setPushResourceId(e.target.value)}
                    className="min-h-[36px] min-w-0 flex-1 rounded-lg border border-white/[0.09] bg-[#111115] px-2 py-1 text-[11px] text-zinc-200 lg:min-h-0"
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
                    title={`Upload file into /${runtimeFilesDir}`}
                    className="inline-flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center gap-1 rounded-lg border border-white/[0.1] bg-[#141419] px-2.5 py-1 text-[11px] text-zinc-200 hover:border-white/25 disabled:opacity-40 lg:min-h-0 lg:min-w-0 lg:px-2"
                  >
                    {pushingFile ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  </button>
                </div>
              )}
              <div
                data-no-swipe="true"
                className="max-h-52 space-y-0.5 overflow-y-auto font-mono text-[11px] text-zinc-300 lg:max-h-44 lg:text-[10px]"
              >
                {runtimeFilesDir && (
                  <button
                    type="button"
                    onClick={() => {
                      const parts = runtimeFilesDir.split('/').filter(Boolean);
                      parts.pop();
                      void loadRuntimeFiles(parts.join('/'));
                    }}
                    className="flex min-h-[34px] w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 lg:min-h-[26px]"
                  >
                    <Folder className="h-3 w-3 shrink-0 text-amber-300/80" />
                    <span>..</span>
                  </button>
                )}
                {runtimeFiles.length === 0 ? (
                  <p className="px-2 py-2 text-zinc-500">Empty directory.</p>
                ) : (
                  runtimeFiles.map((rf) =>
                    rf.type === 'directory' ? (
                      <button
                        key={rf.path}
                        type="button"
                        onClick={() => void loadRuntimeFiles(rf.path)}
                        className="flex min-h-[34px] w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-100 lg:min-h-[26px]"
                      >
                        <span className="flex min-w-0 items-center gap-1.5 truncate">
                          <Folder className="h-3 w-3 shrink-0 text-sky-300/80" />
                          <span className="truncate">{rf.name}/</span>
                        </span>
                      </button>
                    ) : (
                      <div
                        key={rf.path}
                        className="group flex min-h-[34px] items-center justify-between gap-2 rounded-md px-2 py-1 text-zinc-300 hover:bg-white/[0.04] lg:min-h-[26px]"
                      >
                        <span className="min-w-0 truncate" title={rf.path}>
                          {rf.name}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {rf.size !== null && (
                            <span className="text-zinc-500">{formatBytes(rf.size)}</span>
                          )}
                          <button
                            type="button"
                            onClick={() => void downloadRuntimeFile(rf)}
                            disabled={downloadingRuntimePath === rf.path}
                            title={`Download ${rf.name}`}
                            aria-label={`Download ${rf.name}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#141419] text-zinc-300 hover:border-sky-400/40 hover:bg-sky-500/15 hover:text-sky-200 disabled:opacity-50 lg:h-5 lg:w-5"
                          >
                            {downloadingRuntimePath === rf.path ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Download className="h-3 w-3" />
                            )}
                          </button>
                        </span>
                      </div>
                    )
                  )
                )}
              </div>
            </div>
          )}
        </aside>

        {/* Main Interactive Notebook Canvas */}
        <div className="order-1 min-w-0 space-y-3 lg:order-2">
          {/* Open Notebook Tabs Strip */}
          <div
            data-no-swipe="true"
            className="no-scrollbar flex items-center gap-1.5 overflow-x-auto rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-1.5"
          >
            {tabs.map((tab) => {
              const active = tab.tabId === activeTab.tabId;
              const badge = tab.dayosFile ? 'DayOS' : tab.driveNotebook ? 'Drive' : 'Scratch';
              return (
                <div
                  key={tab.tabId}
                  className={`group flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border pl-2.5 pr-1 py-1 text-xs transition lg:min-h-0 lg:gap-1.5 lg:pr-2 lg:py-1.5 ${
                    active
                      ? 'border-sky-400/40 bg-sky-500/15 text-zinc-100'
                      : 'border-white/[0.06] bg-[#111115] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActiveTabId(tab.tabId)}
                    className="flex max-w-[165px] items-center gap-1.5 truncate text-left sm:max-w-[180px]"
                  >
                    <FileCode className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                    <span className="truncate font-medium">{tab.title}</span>
                    {tab.dirty && (
                      <span title="Unsaved changes" className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                    )}
                    <span className="rounded bg-white/[0.06] px-1 py-0.2 font-mono text-[9px] text-zinc-400">
                      {badge}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => closeTab(tab.tabId)}
                    aria-label={`Close ${tab.title}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 lg:h-5 lg:w-5"
                  >
                    <X className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              onClick={addScratchTab}
              title="Open new notebook tab"
              className="inline-flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center gap-1 rounded-lg border border-dashed border-white/[0.12] px-2.5 py-1.5 text-[11px] text-zinc-400 hover:border-white/25 hover:text-zinc-200 lg:min-h-0 lg:min-w-0"
            >
              <Plus className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
            </button>
          </div>

          <NotebookWorkspace
            docId={activeTab.tabId}
            notebook={activeTab.notebook}
            onChangeNotebook={(next) =>
              updateActiveTab((t) => ({ ...t, notebook: next, dirty: true }))
            }
            onPatchNotebook={patchTabNotebook}
            title={activeTab.title}
            sessionPath={activeTab.sessionPath}
            dayosFile={activeTab.dayosFile}
            initialDriveFile={activeTab.driveNotebook}
            onDayosSaved={() => {
              updateActiveTab((t) => ({ ...t, dirty: false }));
              loadSemesterData();
              onDataChanged();
            }}
            onDriveSaved={(saved) => {
              updateActiveTab((t) => ({
                ...t,
                driveNotebook: { id: saved.id, colabUrl: saved.colabUrl },
              }));
              loadDriveNotebooks();
            }}
            onRuntimeChange={handleRuntimeChange}
            onCellExecuted={loadRuntimeFiles}
            onExportPdf={() => void openPdfModal()}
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
              value={activeTab.title}
              onChange={(e) => updateActiveTab((t) => ({ ...t, title: e.target.value }))}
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
      {/* Modal: Export / Save Notebook Code & Output as PDF */}
      <Modal
        open={pdfModalOpen}
        onClose={() => !exportingPdf && setPdfModalOpen(false)}
        title="Save Notebook as PDF"
        subtitle="Export code, output, or both into any subject folder or download locally."
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSavePdfToFolder} className="space-y-4">
          {pdfError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{pdfError}</span>
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs text-zinc-400">Include in PDF</label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'both', label: 'Code + Output' },
                  { id: 'output', label: 'Output Only' },
                  { id: 'code', label: 'Code Only' },
                ] as Array<{ id: NotebookPdfMode; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handlePdfModeChange(opt.id)}
                  className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                    pdfMode === opt.id
                      ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-100'
                      : 'border-white/[0.09] bg-[#111115] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={pdfIncludeMarkdown}
                onChange={(e) => setPdfIncludeMarkdown(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-white/20 bg-[#111115] accent-emerald-500"
              />
              Include Markdown headings &amp; notes
            </label>
          </div>

          <div>
            <label htmlFor="colab-pdf-name" className="mb-1 block text-xs text-zinc-400">
              PDF File Name
            </label>
            <input
              id="colab-pdf-name"
              type="text"
              value={pdfFilename}
              onChange={(e) => setPdfFilename(e.target.value)}
              placeholder="lab-output.pdf"
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="colab-pdf-sem" className="mb-1 block text-xs text-zinc-400">
                Semester
              </label>
              <select
                id="colab-pdf-sem"
                value={pdfSemesterId}
                onChange={(e) => {
                  const nextSem = e.target.value;
                  setPdfSemesterId(nextSem);
                  setPdfSelectedFolder('');
                  setPdfNewFolder('');
                  void loadPdfSubjectsForSemester(nextSem);
                }}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              >
                {pdfSemesters.length > 0 ? (
                  pdfSemesters.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.name}
                      {s.isCurrent ? ' (Current)' : ''}
                    </option>
                  ))
                ) : (
                  <option value={String(semesterId)}>{semesterName}</option>
                )}
              </select>
            </div>
            <div>
              <label htmlFor="colab-pdf-subject" className="mb-1 block text-xs text-zinc-400">
                Subject
              </label>
              <select
                id="colab-pdf-subject"
                value={pdfSubjectId}
                disabled={loadingPdfMeta}
                onChange={(e) => {
                  const nextSub = e.target.value;
                  setPdfSubjectId(nextSub);
                  setPdfSelectedFolder('');
                  setPdfNewFolder('');
                  void loadPdfFoldersForSubject(pdfSemesterId, nextSub);
                }}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100 disabled:opacity-50"
              >
                {pdfSubjects.length === 0 ? (
                  <option value="">No subjects in semester</option>
                ) : (
                  pdfSubjects.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.code ? `${s.code} · ` : ''}
                      {s.name}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs text-zinc-400">Save To</label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setPdfTargetKind('resource')}
                className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                  pdfTargetKind === 'resource'
                    ? 'border-sky-400/50 bg-sky-500/15 text-sky-100'
                    : 'border-white/[0.09] bg-[#111115] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                }`}
              >
                Resource Folder
              </button>
              <button
                type="button"
                onClick={() => setPdfTargetKind('assignment')}
                className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                  pdfTargetKind === 'assignment'
                    ? 'border-sky-400/50 bg-sky-500/15 text-sky-100'
                    : 'border-white/[0.09] bg-[#111115] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                }`}
              >
                Assignment
              </button>
            </div>
          </div>

          {pdfTargetKind === 'resource' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="colab-pdf-folder" className="mb-1 block text-xs text-zinc-400">
                  Resource Folder
                </label>
                <select
                  id="colab-pdf-folder"
                  value={pdfSelectedFolder}
                  onChange={(e) => setPdfSelectedFolder(e.target.value)}
                  className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
                >
                  {pdfExistingFolders.map((fp) => (
                    <option key={fp} value={fp}>
                      {fp}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="colab-pdf-new-folder" className="mb-1 block text-xs text-zinc-400">
                  New Subfolder (optional)
                </label>
                <input
                  id="colab-pdf-new-folder"
                  type="text"
                  value={pdfNewFolder}
                  onChange={(e) => setPdfNewFolder(e.target.value)}
                  placeholder="e.g. Lab Outputs"
                  className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
                />
              </div>
            </div>
          ) : (
            <div>
              <label htmlFor="colab-pdf-assignment" className="mb-1 block text-xs text-zinc-400">
                Assignment
              </label>
              <select
                id="colab-pdf-assignment"
                value={pdfAssignmentId}
                disabled={loadingPdfMeta}
                onChange={(e) => setPdfAssignmentId(e.target.value)}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100 disabled:opacity-50"
              >
                {pdfAssignments.length === 0 ? (
                  <option value="">No assignments for this subject</option>
                ) : (
                  pdfAssignments.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.title}
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          {pdfSubjectId && (
            <div className="rounded-lg border border-white/[0.07] bg-[#111115] px-3 py-2 font-mono text-[10px] text-zinc-400">
              Saving to:{' '}
              <span className="text-zinc-200">
                {pdfSubjects.find((s) => String(s.id) === pdfSubjectId)?.code ||
                  pdfSubjects.find((s) => String(s.id) === pdfSubjectId)?.name}
                {' / '}
                {pdfTargetKind === 'assignment'
                  ? `Assignments / ${
                      pdfAssignments.find((a) => String(a.id) === pdfAssignmentId)?.title ||
                      '(choose assignment)'
                    }`
                  : resolvePdfTargetFolder()}
              </span>
            </div>
          )}

          <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
            <button
              type="button"
              disabled={Boolean(exportingPdf)}
              onClick={() => void handleDownloadPdf()}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#141419] px-4 py-2 text-xs font-medium text-zinc-200 hover:border-white/25 disabled:opacity-40"
            >
              {exportingPdf === 'download' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Download PDF
            </button>
            <button
              type="submit"
              disabled={
                !pdfSubjectId ||
                (pdfTargetKind === 'assignment' && !pdfAssignmentId) ||
                Boolean(exportingPdf)
              }
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-40"
            >
              {exportingPdf === 'save' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileText className="h-3.5 w-3.5" />
              )}
              Save to Folder
            </button>
          </div>
        </form>
      </Modal>

      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 right-4 z-50 flex max-w-sm items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs shadow-2xl ${
            toast.tone === 'err'
              ? 'border-rose-500/40 bg-[#1a0f12] text-rose-200'
              : 'border-emerald-500/40 bg-[#0d1813] text-emerald-100'
          }`}
        >
          {toast.tone === 'err' ? (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
          )}
          <span className="min-w-0 flex-1 leading-relaxed">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="shrink-0 rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
