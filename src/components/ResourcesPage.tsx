import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  FileCheck2,
  FileQuestion,
  Folder,
  FolderPlus,
  History,
  Library,
  NotebookPen,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { api, formatBytes, type UploadProgress } from '../lib/api';
import { Modal } from './Modal';
import { FILE_KIND_META, FilePreviewModal, FileTypeIcon } from './FilePreviewModal';
import { UploadProgressBar } from './UploadProgressBar';
import type { Subject, SubjectFile, SubjectFileKind, SubjectFilesResponse } from '../types';

interface ResourcesPageProps {
  semesterId: number;
  semesterName: string;
  refreshSignal: number;
  onDataChanged: () => void;
}

export interface ResourceCategoryDef {
  id: string;
  label: string;
  shortLabel: string;
  defaultKind: SubjectFileKind;
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
}

export const RESOURCE_CATEGORIES: ResourceCategoryDef[] = [
  {
    id: 'Imp Resources',
    label: 'Imp Resources',
    shortLabel: 'Imp Resources',
    defaultKind: 'resource',
    icon: Sparkles,
    accent: 'text-amber-300',
  },
  {
    id: 'Syllabus',
    label: 'Syllabus',
    shortLabel: 'Syllabus',
    defaultKind: 'resource',
    icon: BookOpen,
    accent: 'text-sky-300',
  },
  {
    id: 'Notes',
    label: 'Notes',
    shortLabel: 'Notes',
    defaultKind: 'notes',
    icon: NotebookPen,
    accent: 'text-violet-300',
  },
  {
    id: 'Question Banks',
    label: 'Question Banks',
    shortLabel: 'Question Banks',
    defaultKind: 'resource',
    icon: FileQuestion,
    accent: 'text-emerald-300',
  },
  {
    id: 'Previous Year Question Papers',
    label: 'Previous Year Question Papers',
    shortLabel: 'Prev Year Papers',
    defaultKind: 'resource',
    icon: History,
    accent: 'text-zinc-300',
  },
  {
    id: 'Current Question Papers',
    label: 'Current Question Papers',
    shortLabel: 'Current Papers',
    defaultKind: 'resource',
    icon: FileCheck2,
    accent: 'text-rose-300',
  },
];

const OTHER_CATEGORY_ID = '__other__';

const OTHER_CATEGORY_DEF: ResourceCategoryDef = {
  id: OTHER_CATEGORY_ID,
  label: 'Other Files',
  shortLabel: 'Other',
  defaultKind: 'resource',
  icon: Folder,
  accent: 'text-zinc-300',
};

function isStandardCategoryFolder(folderPath: string): boolean {
  const clean = (folderPath || '').trim();
  return RESOURCE_CATEGORIES.some((c) => clean === c.id || clean.startsWith(`${c.id}/`));
}

function isAssignmentFolder(folderPath: string): boolean {
  const clean = (folderPath || '').trim();
  return clean === 'Assignments' || clean.startsWith('Assignments/');
}

function belongsToCategory(folderPath: string, categoryId: string): boolean {
  const clean = (folderPath || '').trim();
  if (categoryId === OTHER_CATEGORY_ID) {
    return !isStandardCategoryFolder(clean) && !isAssignmentFolder(clean);
  }
  return clean === categoryId || clean.startsWith(`${categoryId}/`);
}

export function ResourcesPage({
  semesterId,
  semesterName,
  refreshSignal,
  onDataChanged,
}: ResourcesPageProps) {
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [filesData, setFilesData] = useState<SubjectFilesResponse>({
    rootPath: '',
    files: [],
    folders: [],
  });
  const [activeCategory, setActiveCategory] = useState<string>('Syllabus');
  const [activeSubjectId, setActiveSubjectId] = useState<number | null>(null);
  const [currentSubPath, setCurrentSubPath] = useState<string>('Syllabus');
  const [search, setSearch] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const [uploadLabel, setUploadLabel] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [previewFile, setPreviewFile] = useState<SubjectFile | null>(null);
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [editingFile, setEditingFile] = useState<SubjectFile | null>(null);
  const [fileEditForm, setFileEditForm] = useState({
    originalName: '',
    folderPath: '',
    kind: 'resource' as SubjectFileKind,
    notes: '',
  });

  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'file'; file: SubjectFile }
    | { kind: 'folder'; name: string; fullPath: string; fileCount: number }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    const [subs, filesRes] = await Promise.all([
      api.get<Subject[]>(`/api/subjects?semesterId=${semesterId}`),
      api.get<SubjectFilesResponse>(`/api/files?semesterId=${semesterId}`),
    ]);
    setSubjects(subs);
    setFilesData(filesRes);
  }, [semesterId]);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  const displaySubjects = useMemo(() => {
    return subjects.filter((sub) => {
      if (sub.code?.toUpperCase() !== 'MENTOR') return true;
      return filesData.files.some(
        (f) => f.subject_id === sub.id && belongsToCategory(f.folder_path, activeCategory)
      );
    });
  }, [subjects, filesData.files, activeCategory]);

  // Keep an active subject selected cleanly
  useEffect(() => {
    if (displaySubjects.length === 0) {
      setActiveSubjectId(null);
      return;
    }
    if (activeSubjectId && displaySubjects.some((s) => s.id === activeSubjectId)) return;
    const withFiles = displaySubjects.find((s) =>
      filesData.files.some(
        (f) => f.subject_id === s.id && belongsToCategory(f.folder_path, activeCategory)
      )
    );
    setActiveSubjectId((withFiles || displaySubjects[0]).id);
  }, [displaySubjects, activeSubjectId, filesData.files, activeCategory]);

  function handleSelectCategory(categoryId: string) {
    setActiveCategory(categoryId);
    setCurrentSubPath(categoryId === OTHER_CATEGORY_ID ? '' : categoryId);
  }

  function handleSelectSubject(subjectId: number) {
    setActiveSubjectId(subjectId);
    setCurrentSubPath(activeCategory === OTHER_CATEGORY_ID ? '' : activeCategory);
  }

  const activeCategoryDef =
    RESOURCE_CATEGORIES.find((c) => c.id === activeCategory) ||
    (activeCategory === OTHER_CATEGORY_ID ? OTHER_CATEGORY_DEF : RESOURCE_CATEGORIES[0]);

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const cat of RESOURCE_CATEGORIES) {
      map[cat.id] = filesData.files.filter((f) => belongsToCategory(f.folder_path, cat.id)).length;
    }
    map[OTHER_CATEGORY_ID] = filesData.files.filter((f) =>
      belongsToCategory(f.folder_path, OTHER_CATEGORY_ID)
    ).length;
    return map;
  }, [filesData.files]);

  const visibleCategories = useMemo(
    () =>
      (categoryCounts[OTHER_CATEGORY_ID] || 0) > 0
        ? [...RESOURCE_CATEGORIES, OTHER_CATEGORY_DEF]
        : RESOURCE_CATEGORIES,
    [categoryCounts]
  );

  const activeSubject = useMemo(
    () => displaySubjects.find((s) => s.id === activeSubjectId) || null,
    [displaySubjects, activeSubjectId]
  );

  const explorerView = useMemo(() => {
    if (!activeSubject) {
      return { files: [] as SubjectFile[], childFolders: [] as { fullPath: string; name: string; fileCount: number }[], breadcrumbs: [] as { name: string; path: string }[] };
    }
    const q = search.trim().toLowerCase();
    const subjectCategoryFiles = filesData.files.filter(
      (f) =>
        f.subject_id === activeSubject.id &&
        belongsToCategory(f.folder_path, activeCategory)
    );

    const files = subjectCategoryFiles.filter((f) => {
      if (q) {
        return (
          f.original_name.toLowerCase().includes(q) ||
          (f.notes || '').toLowerCase().includes(q) ||
          f.folder_path.toLowerCase().includes(q)
        );
      }
      return f.folder_path === currentSubPath;
    });

    const prefix = currentSubPath ? `${currentSubPath}/` : '';
    const childMap = new Map<string, number>();
    for (const sf of filesData.folders) {
      if (sf.subject_id !== activeSubject.id) continue;
      if (activeCategory === OTHER_CATEGORY_ID && !belongsToCategory(sf.folder_path, OTHER_CATEGORY_ID)) {
        continue;
      }
      if (prefix && !sf.folder_path.startsWith(prefix)) continue;
      if (!prefix && !sf.folder_path) continue;
      const rest = prefix ? sf.folder_path.slice(prefix.length) : sf.folder_path;
      if (!rest) continue;
      const name = rest.split('/')[0];
      const fullPath = `${prefix}${name}`;
      if (!childMap.has(fullPath)) childMap.set(fullPath, 0);
    }
    for (const f of subjectCategoryFiles) {
      if (prefix && !f.folder_path.startsWith(prefix)) continue;
      if (!prefix && !f.folder_path) continue;
      const rest = prefix ? f.folder_path.slice(prefix.length) : f.folder_path;
      if (!rest) continue;
      const name = rest.split('/')[0];
      const fullPath = `${prefix}${name}`;
      childMap.set(fullPath, (childMap.get(fullPath) || 0) + 1);
    }

    const childFolders = Array.from(childMap.entries())
      .map(([fullPath, fileCount]) => ({
        fullPath,
        name: fullPath.split('/').pop() || fullPath,
        fileCount,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const relParts =
      activeCategory === OTHER_CATEGORY_ID
        ? currentSubPath.split('/').filter(Boolean)
        : currentSubPath.slice(activeCategory.length).split('/').filter(Boolean);
    const breadcrumbs = relParts.map((name, idx) => ({
      name,
      path:
        activeCategory === OTHER_CATEGORY_ID
          ? relParts.slice(0, idx + 1).join('/')
          : `${activeCategory}/${relParts.slice(0, idx + 1).join('/')}`,
    }));

    return { files, childFolders, breadcrumbs };
  }, [activeSubject, filesData, activeCategory, currentSubPath, search]);

  async function uploadFiles(fileList: FileList | File[]) {
    if (!activeSubject) return;
    const arr = Array.from(fileList);
    if (arr.length === 0) return;
    setErrorMsg('');
    setUploading(true);
    setUploadLabel(
      arr.length === 1 ? `Uploading ${arr[0].name}...` : `Uploading ${arr.length} files...`
    );
    setUploadProgress({ loaded: 0, total: 0, percent: 0 });
    try {
      const fd = new FormData();
      fd.append('semesterId', String(semesterId));
      fd.append('subjectId', String(activeSubject.id));
      fd.append('folderPath', currentSubPath || activeCategory);
      fd.append('kind', activeCategoryDef.defaultKind);
      for (const f of arr) fd.append('files', f);
      await api.upload('/api/files/upload', fd, (progress) => {
        setUploadProgress(progress);
      });
      await load();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      setUploadLabel('');
    }
  }

  async function handleCreateSubfolder(e: React.FormEvent) {
    e.preventDefault();
    if (!activeSubject || !newFolderName.trim()) return;
    setErrorMsg('');
    const clean = newFolderName.trim().replace(/^\/+|\/+$/g, '');
    const fullPath = `${currentSubPath || activeCategory}/${clean}`;
    try {
      await api.post('/api/files/folders', {
        semesterId,
        subjectId: activeSubject.id,
        folderPath: fullPath,
      });
      setShowFolderModal(false);
      setNewFolderName('');
      await load();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create folder');
    }
  }

  function openEditFile(f: SubjectFile) {
    setEditingFile(f);
    setFileEditForm({
      originalName: f.original_name,
      folderPath: f.folder_path,
      kind: f.kind,
      notes: f.notes || '',
    });
  }

  async function saveFileEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingFile) return;
    await api.patch(`/api/files/${editingFile.id}`, {
      originalName: fileEditForm.originalName,
      folderPath: fileEditForm.folderPath,
      kind: fileEditForm.kind,
      notes: fileEditForm.notes,
    });
    setEditingFile(null);
    await load();
    onDataChanged();
  }

  async function confirmDelete() {
    if (!deleteTarget || !activeSubject) return;
    setDeleting(true);
    try {
      if (deleteTarget.kind === 'file') {
        await api.del(`/api/files/${deleteTarget.file.id}`);
      } else {
        await api.del(
          `/api/files/folders?semesterId=${semesterId}&subjectId=${activeSubject.id}&folderPath=${encodeURIComponent(
            deleteTarget.fullPath
          )}&recursive=true`
        );
      }
      setDeleteTarget(null);
      await load();
      onDataChanged();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0b0b0e] px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.1] bg-[#111115] text-zinc-100">
            <Library className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-100">
              {semesterName} Resources
            </h1>
            <p className="text-xs text-zinc-500">
              Browse by resource type, then pick a subject.
            </p>
          </div>
        </div>

        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search files in subject..."
            className="w-56 rounded-lg border border-white/[0.09] bg-[#111115] py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-white/25"
          />
        </div>
      </div>

      {/* Slim 6-Category Navigation Strip */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-1.5">
        {visibleCategories.map((cat) => {
          const Icon = cat.icon;
          const active = activeCategory === cat.id;
          const count = categoryCounts[cat.id] || 0;
          return (
            <button
              key={cat.id}
              onClick={() => handleSelectCategory(cat.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${active ? 'text-zinc-950' : cat.accent}`} />
              <span>{cat.label}</span>
              <span
                className={`rounded px-1.5 py-0.2 font-mono text-[10px] ${
                  active ? 'bg-zinc-950/10 text-zinc-900' : 'bg-white/[0.06] text-zinc-500'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {errorMsg}
        </div>
      )}

      {displaySubjects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#0b0b0e] p-10 text-center text-xs text-zinc-500">
          No subjects found in {semesterName}. Upload your timetable in the{' '}
          <strong className="text-zinc-300">Classes</strong> tab first.
        </div>
      ) : (
        /* Clean 2-Pane Subject -> Files Explorer */
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Left Pane: Subject List */}
          <aside className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3 lg:col-span-4">
            <div className="mb-2.5 flex items-center justify-between px-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Subjects · {activeCategoryDef.shortLabel}
              </span>
              <span className="font-mono text-[10px] text-zinc-500">
                {displaySubjects.length}
              </span>
            </div>

            <div className="space-y-1">
              {displaySubjects.map((sub) => {
                const count = filesData.files.filter(
                  (f) => f.subject_id === sub.id && belongsToCategory(f.folder_path, activeCategory)
                ).length;
                const active = activeSubject?.id === sub.id;
                return (
                  <button
                    key={sub.id}
                    onClick={() => handleSelectSubject(sub.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition ${
                      active
                        ? 'border-white/20 bg-white/[0.08] text-zinc-100'
                        : 'border-transparent bg-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: sub.color }}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium">
                          {sub.code ? `${sub.code} · ` : ''}
                          {sub.name}
                        </div>
                        {sub.instructor && (
                          <div className="truncate text-[10px] text-zinc-500">
                            {sub.instructor}
                          </div>
                        )}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                        count > 0
                          ? 'bg-white/[0.08] text-zinc-200'
                          : 'text-zinc-600'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Pane: Active Subject Explorer */}
          <section
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files?.length) uploadFiles(e.dataTransfer.files);
            }}
            className={`min-w-0 space-y-4 rounded-xl border bg-[#0b0b0e] p-4 transition lg:col-span-8 ${
              dragOver ? 'border-zinc-200 bg-white/[0.03]' : 'border-white/[0.08]'
            }`}
          >
            {activeSubject && (
              <>
                {/* Subject + Breadcrumb Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: activeSubject.color }}
                      />
                      {activeSubject.code && (
                        <span className="rounded border border-white/[0.08] bg-[#111115] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-300">
                          {activeSubject.code}
                        </span>
                      )}
                      <h2 className="text-sm font-semibold text-zinc-100">
                        {activeSubject.name}
                      </h2>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-zinc-500">
                      <button
                        onClick={() => setCurrentSubPath(activeCategory)}
                        className="hover:text-zinc-200"
                      >
                        {activeCategory}
                      </button>
                      {explorerView.breadcrumbs.map((bc) => (
                        <React.Fragment key={bc.path}>
                          <ChevronRight className="h-3 w-3 text-zinc-600" />
                          <button
                            onClick={() => setCurrentSubPath(bc.path)}
                            className="text-zinc-300 hover:underline"
                          >
                            {bc.name}
                          </button>
                        </React.Fragment>
                      ))}
                      {activeSubject.instructor && (
                        <span className="ml-2 text-zinc-500">· {activeSubject.instructor}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {explorerView.breadcrumbs.length > 0 && (
                      <button
                        onClick={() => {
                          const parent = currentSubPath.slice(0, currentSubPath.lastIndexOf('/'));
                          setCurrentSubPath(parent || activeCategory);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#111115] px-2.5 py-1.5 text-xs text-zinc-300 hover:border-white/20"
                      >
                        <ArrowRight className="h-3 w-3 rotate-180" />
                        Up
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setNewFolderName('');
                        setShowFolderModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                      Subfolder
                    </button>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white">
                      <Upload className="h-3.5 w-3.5" />
                      {uploading ? 'Uploading...' : 'Upload'}
                      <input
                        type="file"
                        multiple
                        disabled={uploading}
                        onChange={(e) => {
                          if (e.target.files?.length) uploadFiles(e.target.files);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                {/* Upload Progress */}
                {uploading && uploadProgress && (
                  <UploadProgressBar
                    progress={uploadProgress}
                    label={uploadLabel || 'Uploading files...'}
                  />
                )}

                {/* Subfolders (if any) */}
                {explorerView.childFolders.length > 0 && !search.trim() && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {explorerView.childFolders.map((cf) => (
                      <div
                        key={cf.fullPath}
                        className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-[#111115] px-3 py-2 transition hover:border-white/20"
                      >
                        <button
                          onClick={() => setCurrentSubPath(cf.fullPath)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <Folder className="h-4 w-4 shrink-0 text-amber-300" />
                          <span className="truncate text-xs font-medium text-zinc-200">
                            {cf.name}
                          </span>
                          <span className="font-mono text-[10px] text-zinc-500">
                            ({cf.fileCount})
                          </span>
                        </button>
                        <button
                          onClick={() =>
                            setDeleteTarget({
                              kind: 'folder',
                              name: cf.name,
                              fullPath: cf.fullPath,
                              fileCount: cf.fileCount,
                            })
                          }
                          title="Delete folder"
                          className="rounded p-1 text-zinc-600 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Files List */}
                {explorerView.files.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#08080a] py-14 text-center">
                    <Upload className="mb-2 h-5 w-5 text-zinc-500" />
                    <p className="text-xs font-medium text-zinc-300">
                      No files in {currentSubPath} yet
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Drag & drop PDFs, notes, or papers here, or click Upload above.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-[#08080a]">
                    {explorerView.files.map((f) => (
                      <div
                        key={f.id}
                        className="flex flex-col gap-2.5 px-4 py-3 text-xs transition hover:bg-white/[0.025] sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex min-w-0 items-center gap-3 sm:flex-1">
                          <FileTypeIcon file={f} />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                onClick={() => setPreviewFile(f)}
                                className="truncate text-left font-medium text-zinc-100 hover:underline"
                              >
                                {f.original_name}
                              </button>
                              <span
                                className={`rounded border px-1.5 py-0.2 text-[9px] ${
                                  FILE_KIND_META[f.kind].badge
                                }`}
                              >
                                {FILE_KIND_META[f.kind].label}
                              </span>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-500">
                              <span>{formatBytes(f.size_bytes)}</span>
                              {f.notes && (
                                <>
                                  <span>·</span>
                                  <span className="font-sans text-zinc-400">{f.notes}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
                          <button
                            onClick={() => setPreviewFile(f)}
                            className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#111115] px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-white/25"
                          >
                            <Eye className="h-3 w-3" />
                            View
                          </button>
                          <a
                            href={`/api/files/${f.id}/content?download=1`}
                            title="Download"
                            className="rounded p-1.5 text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                          <button
                            onClick={() => openEditFile(f)}
                            title="Move / Rename"
                            className="rounded p-1.5 text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={() => setDeleteTarget({ kind: 'file', file: f })}
                            title="Delete"
                            className="rounded p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
        onFileUpdated={() => {
          load();
          onDataChanged();
        }}
      />

      {/* Modal: Create Subfolder */}
      <Modal
        open={showFolderModal}
        onClose={() => setShowFolderModal(false)}
        title="Create Subfolder"
        subtitle={
          activeSubject
            ? `Inside ${activeSubject.code || activeSubject.name} / ${currentSubPath}`
            : ''
        }
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCreateSubfolder} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Folder Name</label>
            <input
              type="text"
              required
              autoFocus
              placeholder="e.g. Unit 1, Endsem 2024, Lab Manual"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowFolderModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              Create Folder
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Edit / Move File */}
      <Modal
        open={Boolean(editingFile)}
        onClose={() => setEditingFile(null)}
        title="Manage Resource File"
        subtitle="Rename, move across categories/folders, or add notes."
        maxWidth="max-w-md"
      >
        {editingFile && (
          <form onSubmit={saveFileEdit} className="space-y-3.5">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">File Name</label>
              <input
                type="text"
                required
                value={fileEditForm.originalName}
                onChange={(e) =>
                  setFileEditForm({ ...fileEditForm, originalName: e.target.value })
                }
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Category / Folder Path
              </label>
              <input
                type="text"
                value={fileEditForm.folderPath}
                onChange={(e) =>
                  setFileEditForm({ ...fileEditForm, folderPath: e.target.value })
                }
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Kind</label>
              <select
                value={fileEditForm.kind}
                onChange={(e) =>
                  setFileEditForm({
                    ...fileEditForm,
                    kind: e.target.value as SubjectFileKind,
                  })
                }
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              >
                <option value="resource">Resource / Doc</option>
                <option value="notes">Notes</option>
                <option value="brief">Brief / Prompt</option>
                <option value="submission">Submission</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Notes</label>
              <input
                type="text"
                placeholder="Optional note..."
                value={fileEditForm.notes}
                onChange={(e) => setFileEditForm({ ...fileEditForm, notes: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingFile(null)}
                className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
              >
                Save Changes
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal: Delete Confirmation */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        title={deleteTarget?.kind === 'folder' ? 'Delete Folder' : 'Delete File'}
        subtitle="This action cannot be undone."
        maxWidth="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-rose-500/25 bg-rose-500/[0.07] p-3.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div className="min-w-0 text-xs leading-relaxed text-zinc-300">
                {deleteTarget.kind === 'folder' ? (
                  <>
                    Delete folder{' '}
                    <span className="font-semibold text-zinc-100">"{deleteTarget.name}"</span>
                    {deleteTarget.fileCount > 0 ? (
                      <>
                        {' '}
                        and all{' '}
                        <span className="font-mono font-semibold text-rose-300">
                          {deleteTarget.fileCount} file(s)
                        </span>{' '}
                        inside it?
                      </>
                    ) : (
                      '?'
                    )}
                  </>
                ) : (
                  <>
                    Delete{' '}
                    <span className="break-all font-semibold text-zinc-100">
                      "{deleteTarget.file.original_name}"
                    </span>{' '}
                    <span className="font-mono text-[11px] text-zinc-400">
                      ({formatBytes(deleteTarget.file.size_bytes)})
                    </span>{' '}
                    permanently?
                  </>
                )}
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-white/[0.08] pt-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-white/[0.08] bg-[#111115] px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:border-white/20"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDelete}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
