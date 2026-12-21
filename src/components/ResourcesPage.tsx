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
import { api, formatBytes } from '../lib/api';
import { Modal } from './Modal';
import { FILE_KIND_META, FilePreviewModal, FileTypeIcon } from './FilePreviewModal';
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
  description: string;
  defaultKind: SubjectFileKind;
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
}

export const RESOURCE_CATEGORIES: ResourceCategoryDef[] = [
  {
    id: 'Imp Resources',
    label: 'Imp Resources',
    description: 'Reference links, cheat sheets & key material',
    defaultKind: 'resource',
    icon: Sparkles,
    accent: 'text-amber-300',
  },
  {
    id: 'Syllabus',
    label: 'Syllabus',
    description: 'SPPU TE Computer 2024 Pattern curriculum',
    defaultKind: 'resource',
    icon: BookOpen,
    accent: 'text-sky-300',
  },
  {
    id: 'Notes',
    label: 'Notes',
    description: 'Unit-wise lecture notes & hand-outs',
    defaultKind: 'notes',
    icon: NotebookPen,
    accent: 'text-violet-300',
  },
  {
    id: 'Question Banks',
    label: 'Question Banks',
    description: 'Unit-wise important questions & viva prep',
    defaultKind: 'resource',
    icon: FileQuestion,
    accent: 'text-emerald-300',
  },
  {
    id: 'Previous Year Question Papers',
    label: 'Previous Year Question Papers',
    description: 'Past SPPU Insem & Endsem papers',
    defaultKind: 'resource',
    icon: History,
    accent: 'text-zinc-300',
  },
  {
    id: 'Current Question Papers',
    label: 'Current Question Papers',
    description: 'Latest CCE, Mid-Sem & recent exam papers',
    defaultKind: 'resource',
    icon: FileCheck2,
    accent: 'text-rose-300',
  },
];

function belongsToCategory(folderPath: string, categoryId: string): boolean {
  const clean = (folderPath || '').trim();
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
  const [selectedSubjectId, setSelectedSubjectId] = useState<number | 'all'>('all');
  const [subjectSubPaths, setSubjectSubPaths] = useState<Record<number, string>>({});
  const [search, setSearch] = useState('');
  const [uploadingSubjectId, setUploadingSubjectId] = useState<number | null>(null);
  const [dragSubjectId, setDragSubjectId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  // Preview modal
  const [previewFile, setPreviewFile] = useState<SubjectFile | null>(null);

  // Create subfolder modal
  const [folderModalSubject, setFolderModalSubject] = useState<Subject | null>(null);
  const [newFolderName, setNewFolderName] = useState('');

  // Edit / Move file modal
  const [editingFile, setEditingFile] = useState<SubjectFile | null>(null);
  const [fileEditForm, setFileEditForm] = useState({
    originalName: '',
    folderPath: '',
    kind: 'resource' as SubjectFileKind,
    notes: '',
  });

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'file'; file: SubjectFile }
    | { kind: 'folder'; subjectId: number; name: string; fullPath: string; fileCount: number }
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

  // Reset per-subject subfolder path when switching top-level category
  function handleSelectCategory(categoryId: string) {
    setActiveCategory(categoryId);
    setSubjectSubPaths({});
  }

  const activeCategoryDef =
    RESOURCE_CATEGORIES.find((c) => c.id === activeCategory) || RESOURCE_CATEGORIES[0];

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const cat of RESOURCE_CATEGORIES) {
      map[cat.id] = filesData.files.filter((f) => belongsToCategory(f.folder_path, cat.id)).length;
    }
    return map;
  }, [filesData.files]);

  // Filter out non-academic Mentor slot unless it actually has files in the active category
  const displaySubjects = useMemo(() => {
    return subjects.filter((sub) => {
      if (sub.code?.toUpperCase() !== 'MENTOR') return true;
      return filesData.files.some(
        (f) => f.subject_id === sub.id && belongsToCategory(f.folder_path, activeCategory)
      );
    });
  }, [subjects, filesData.files, activeCategory]);

  const visibleSubjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return displaySubjects.filter((sub) => {
      if (selectedSubjectId !== 'all' && sub.id !== selectedSubjectId) return false;
      if (!q) return true;
      const subMatches =
        sub.name.toLowerCase().includes(q) ||
        sub.code.toLowerCase().includes(q) ||
        sub.instructor.toLowerCase().includes(q);
      if (subMatches) return true;
      return filesData.files.some(
        (f) =>
          f.subject_id === sub.id &&
          belongsToCategory(f.folder_path, activeCategory) &&
          (f.original_name.toLowerCase().includes(q) ||
            (f.notes || '').toLowerCase().includes(q))
      );
    });
  }, [displaySubjects, selectedSubjectId, search, filesData.files, activeCategory]);

  async function uploadFilesToSubject(subjectId: number, fileList: FileList | File[]) {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;
    setErrorMsg('');
    setUploadingSubjectId(subjectId);
    try {
      const folderPath = subjectSubPaths[subjectId] || activeCategory;
      const fd = new FormData();
      fd.append('semesterId', String(semesterId));
      fd.append('subjectId', String(subjectId));
      fd.append('folderPath', folderPath);
      fd.append('kind', activeCategoryDef.defaultKind);
      for (const f of arr) {
        fd.append('files', f);
      }
      await api.upload('/api/files/upload', fd);
      await load();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadingSubjectId(null);
    }
  }

  async function handleCreateSubfolder(e: React.FormEvent) {
    e.preventDefault();
    if (!folderModalSubject || !newFolderName.trim()) return;
    setErrorMsg('');
    const base = subjectSubPaths[folderModalSubject.id] || activeCategory;
    const clean = newFolderName.trim().replace(/^\/+|\/+$/g, '');
    const fullPath = `${base}/${clean}`;
    try {
      await api.post('/api/files/folders', {
        semesterId,
        subjectId: folderModalSubject.id,
        folderPath: fullPath,
      });
      setFolderModalSubject(null);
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
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      if (deleteTarget.kind === 'file') {
        await api.del(`/api/files/${deleteTarget.file.id}`);
      } else {
        await api.del(
          `/api/files/folders?semesterId=${semesterId}&subjectId=${deleteTarget.subjectId}&folderPath=${encodeURIComponent(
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
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.1] bg-[#111115] text-zinc-100">
            <Library className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-100">
              {semesterName} Study Resources
            </h1>
            <p className="text-xs text-zinc-500">
              Organized into 6 resource categories and divided subject-wise across{' '}
              {displaySubjects.length} subjects.
            </p>
          </div>
        </div>

        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search subjects or files..."
            className="w-60 rounded-lg border border-white/[0.09] bg-[#111115] py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-white/25"
          />
        </div>
      </div>

      {/* Level 1: 6 Resource Categories */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {RESOURCE_CATEGORIES.map((cat) => {
          const Icon = cat.icon;
          const active = activeCategory === cat.id;
          const count = categoryCounts[cat.id] || 0;
          return (
            <button
              key={cat.id}
              onClick={() => handleSelectCategory(cat.id)}
              className={`flex flex-col justify-between rounded-xl border p-3.5 text-left transition ${
                active
                  ? 'border-white/25 bg-zinc-100 text-zinc-950'
                  : 'border-white/[0.08] bg-[#0b0b0e] text-zinc-200 hover:border-white/20 hover:bg-[#111115]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <Icon className={`h-4 w-4 ${active ? 'text-zinc-950' : cat.accent}`} />
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                    active ? 'bg-zinc-950/10 text-zinc-900' : 'bg-white/[0.06] text-zinc-400'
                  }`}
                >
                  {count}
                </span>
              </div>
              <div className="mt-2.5">
                <div className="text-xs font-semibold leading-snug">{cat.label}</div>
                <div
                  className={`mt-0.5 line-clamp-1 text-[10px] ${
                    active ? 'text-zinc-700' : 'text-zinc-500'
                  }`}
                >
                  {cat.description}
                </div>
              </div>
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
        <>
          {/* Subject Filter Chips */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3">
            <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              {activeCategory} · Subjects:
            </span>
            <button
              onClick={() => setSelectedSubjectId('all')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                selectedSubjectId === 'all'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'border border-white/[0.07] bg-[#111115] text-zinc-300 hover:border-white/20'
              }`}
            >
              All ({categoryCounts[activeCategory] || 0})
            </button>
            {displaySubjects.map((sub) => {
              const count = filesData.files.filter(
                (f) => f.subject_id === sub.id && belongsToCategory(f.folder_path, activeCategory)
              ).length;
              const active = selectedSubjectId === sub.id;
              return (
                <button
                  key={sub.id}
                  onClick={() => setSelectedSubjectId(sub.id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'border border-white/[0.07] bg-[#111115] text-zinc-300 hover:border-white/20'
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: sub.color }}
                  />
                  <span>{sub.code || sub.name}</span>
                  <span
                    className={`rounded px-1.5 py-0.2 font-mono text-[10px] ${
                      active ? 'bg-zinc-900/15 text-zinc-900' : 'bg-white/[0.08] text-zinc-400'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Level 2: Subject-Wise Sections inside Selected Category */}
          <div className="grid gap-4 lg:grid-cols-2">
            {visibleSubjects.map((sub) => {
              const currentPath = subjectSubPaths[sub.id] || activeCategory;
              const subAllCategoryFiles = filesData.files.filter(
                (f) => f.subject_id === sub.id && belongsToCategory(f.folder_path, activeCategory)
              );
              const q = search.trim().toLowerCase();

              const currentFiles = subAllCategoryFiles.filter((f) => {
                if (f.folder_path !== currentPath) return false;
                if (!q) return true;
                return (
                  f.original_name.toLowerCase().includes(q) ||
                  (f.notes || '').toLowerCase().includes(q) ||
                  sub.name.toLowerCase().includes(q) ||
                  sub.code.toLowerCase().includes(q)
                );
              });

              // Direct child subfolders under currentPath
              const prefix = `${currentPath}/`;
              const childMap = new Map<string, number>();
              for (const sf of filesData.folders) {
                if (sf.subject_id !== sub.id) continue;
                if (!sf.folder_path.startsWith(prefix)) continue;
                const rest = sf.folder_path.slice(prefix.length);
                if (!rest) continue;
                const childName = rest.split('/')[0];
                const fullChild = `${prefix}${childName}`;
                if (!childMap.has(fullChild)) childMap.set(fullChild, 0);
              }
              for (const f of subAllCategoryFiles) {
                if (!f.folder_path.startsWith(prefix)) continue;
                const rest = f.folder_path.slice(prefix.length);
                if (!rest) continue;
                const childName = rest.split('/')[0];
                const fullChild = `${prefix}${childName}`;
                childMap.set(fullChild, (childMap.get(fullChild) || 0) + 1);
              }
              const childFolders = Array.from(childMap.entries())
                .map(([fullPath, fileCount]) => ({
                  fullPath,
                  name: fullPath.split('/').pop() || fullPath,
                  fileCount,
                }))
                .sort((a, b) => a.name.localeCompare(b.name));

              const relParts = currentPath
                .slice(activeCategory.length)
                .split('/')
                .filter(Boolean);
              const breadcrumbs = relParts.map((part, idx) => ({
                name: part,
                path: `${activeCategory}/${relParts.slice(0, idx + 1).join('/')}`,
              }));

              const isDragging = dragSubjectId === sub.id;
              const isUploading = uploadingSubjectId === sub.id;

              return (
                <section
                  key={sub.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragSubjectId(sub.id);
                  }}
                  onDragLeave={() => setDragSubjectId(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragSubjectId(null);
                    if (e.dataTransfer.files?.length) {
                      uploadFilesToSubject(sub.id, e.dataTransfer.files);
                    }
                  }}
                  className={`flex flex-col justify-between rounded-xl border bg-[#0b0b0e] p-4 transition ${
                    isDragging ? 'border-zinc-200 bg-white/[0.04]' : 'border-white/[0.08]'
                  }`}
                >
                  <div>
                    {/* Subject Header */}
                    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-white/[0.06] pb-3">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <span
                          className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: sub.color }}
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {sub.code && (
                              <span className="rounded border border-white/[0.08] bg-[#111115] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-300">
                                {sub.code}
                              </span>
                            )}
                            <h2 className="truncate text-sm font-semibold text-zinc-100">
                              {sub.name}
                            </h2>
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                            {subAllCategoryFiles.length} file(s) in {activeCategory}
                            {sub.instructor ? ` · ${sub.instructor}` : ''}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setNewFolderName('');
                            setFolderModalSubject(sub);
                          }}
                          title="Create subfolder"
                          className="inline-flex items-center gap-1 rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:border-white/25 hover:text-zinc-100"
                        >
                          <FolderPlus className="h-3 w-3" />
                          Folder
                        </button>
                        <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-zinc-100 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-white">
                          <Upload className="h-3 w-3" />
                          {isUploading ? 'Uploading...' : 'Upload'}
                          <input
                            type="file"
                            multiple
                            disabled={isUploading}
                            onChange={(e) => {
                              if (e.target.files?.length) {
                                uploadFilesToSubject(sub.id, e.target.files);
                              }
                              e.target.value = '';
                            }}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </div>

                    {/* Breadcrumbs when inside a subfolder */}
                    {breadcrumbs.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#111115] px-2.5 py-1.5 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            onClick={() =>
                              setSubjectSubPaths((prev) => ({ ...prev, [sub.id]: activeCategory }))
                            }
                            className="font-medium text-zinc-400 hover:text-zinc-100"
                          >
                            {activeCategory}
                          </button>
                          {breadcrumbs.map((bc) => (
                            <React.Fragment key={bc.path}>
                              <ChevronRight className="h-3 w-3 text-zinc-600" />
                              <button
                                onClick={() =>
                                  setSubjectSubPaths((prev) => ({ ...prev, [sub.id]: bc.path }))
                                }
                                className="font-medium text-zinc-200 hover:underline"
                              >
                                {bc.name}
                              </button>
                            </React.Fragment>
                          ))}
                        </div>
                        <button
                          onClick={() => {
                            const parent = currentPath.slice(0, currentPath.lastIndexOf('/'));
                            setSubjectSubPaths((prev) => ({
                              ...prev,
                              [sub.id]: parent || activeCategory,
                            }));
                          }}
                          className="inline-flex items-center gap-1 text-[10px] text-zinc-400 hover:text-zinc-200"
                        >
                          <ArrowRight className="h-3 w-3 rotate-180" />
                          Up
                        </button>
                      </div>
                    )}

                    {/* Subfolders inside this subject + category */}
                    {childFolders.length > 0 && (
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        {childFolders.map((cf) => (
                          <div
                            key={cf.fullPath}
                            className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-[#111115] px-2.5 py-1.5 transition hover:border-white/20"
                          >
                            <button
                              onClick={() =>
                                setSubjectSubPaths((prev) => ({ ...prev, [sub.id]: cf.fullPath }))
                              }
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-300" />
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
                                  subjectId: sub.id,
                                  name: cf.name,
                                  fullPath: cf.fullPath,
                                  fileCount: cf.fileCount,
                                })
                              }
                              title="Delete folder"
                              className="rounded p-1 text-zinc-600 hover:text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Files in current subject + category */}
                    <div className="mt-3">
                      {currentFiles.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-white/[0.07] bg-[#08080a] px-3 py-5 text-center text-[11px] text-zinc-500">
                          No files in <span className="text-zinc-300">{currentPath}</span> yet — drop files here or click{' '}
                          <span className="text-zinc-300">Upload</span>.
                        </div>
                      ) : (
                        <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.08] bg-[#08080a]">
                          {currentFiles.map((f) => (
                            <div
                              key={f.id}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-xs transition hover:bg-white/[0.025]"
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                <FileTypeIcon file={f} />
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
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
                                        <span className="truncate font-sans text-zinc-400">
                                          {f.notes}
                                        </span>
                                      </>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  onClick={() => setPreviewFile(f)}
                                  title="Open / Preview"
                                  className="rounded p-1.5 text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                                >
                                  <Eye className="h-3.5 w-3.5" />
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
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}

      {/* Preview Modal */}
      <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />

      {/* Modal: Create Subfolder */}
      <Modal
        open={Boolean(folderModalSubject)}
        onClose={() => setFolderModalSubject(null)}
        title="Create Subfolder"
        subtitle={
          folderModalSubject
            ? `Inside ${folderModalSubject.code || folderModalSubject.name} / ${
                subjectSubPaths[folderModalSubject.id] || activeCategory
              }`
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
              onClick={() => setFolderModalSubject(null)}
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
                placeholder="e.g. Syllabus or Notes/Unit 1"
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
