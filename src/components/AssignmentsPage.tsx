import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Upload,
  Folder,
  FolderPlus,
  FolderOpen,
  FileText,
  FileImage,
  FileCode,
  FileArchive,
  File as FileIcon,
  Download,
  Trash2,
  Edit3,
  Eye,
  Paperclip,
  Search,
  Calendar,
  Clock,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  HardDrive,
  ArrowRight,
  X,
} from 'lucide-react';
import { api, formatBytes, formatTime12, todayISO } from '../lib/api';
import { Modal } from './Modal';
import type {
  Assignment,
  AssignmentPriority,
  AssignmentStatus,
  Subject,
  SubjectFile,
  SubjectFileKind,
  SubjectFilesResponse,
} from '../types';

interface AssignmentsPageProps {
  semesterId: number;
  semesterName: string;
  refreshSignal: number;
  onDataChanged: () => void;
}

const ASSIGNMENT_TYPES = [
  'Assignment',
  'Lab Manual',
  'Project',
  'Case Study',
  'Presentation',
  'Worksheet',
];

const STATUS_META: Record<
  AssignmentStatus,
  { label: string; badge: string; next: AssignmentStatus }
> = {
  pending: {
    label: 'Pending',
    badge: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
    next: 'in_progress',
  },
  in_progress: {
    label: 'In Progress',
    badge: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
    next: 'submitted',
  },
  submitted: {
    label: 'Submitted',
    badge: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    next: 'graded',
  },
  graded: {
    label: 'Graded',
    badge: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300',
    next: 'pending',
  },
};

const PRIORITY_META: Record<AssignmentPriority, { label: string; badge: string }> = {
  urgent: { label: 'Urgent', badge: 'border-rose-500/30 bg-rose-500/10 text-rose-300' },
  high: { label: 'High', badge: 'border-amber-500/30 bg-amber-500/10 text-amber-300' },
  medium: { label: 'Medium', badge: 'border-white/[0.1] bg-white/[0.04] text-zinc-300' },
  low: { label: 'Low', badge: 'border-white/[0.06] bg-transparent text-zinc-500' },
};

const FILE_KIND_META: Record<SubjectFileKind, { label: string; badge: string }> = {
  brief: { label: 'Brief / Prompt', badge: 'border-amber-500/30 bg-amber-500/10 text-amber-300' },
  submission: { label: 'Submission', badge: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' },
  resource: { label: 'Resource / Doc', badge: 'border-sky-500/30 bg-sky-500/10 text-sky-300' },
  notes: { label: 'Notes', badge: 'border-violet-500/30 bg-violet-500/10 text-violet-300' },
};

function isImageFile(f: SubjectFile): boolean {
  return (
    f.mime_type.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(f.original_name)
  );
}

function isPdfFile(f: SubjectFile): boolean {
  return f.mime_type === 'application/pdf' || /\.pdf$/i.test(f.original_name);
}

function isTextFile(f: SubjectFile): boolean {
  return (
    f.mime_type.startsWith('text/') ||
    f.mime_type === 'application/json' ||
    /\.(txt|md|markdown|csv|tsv|json|js|jsx|ts|tsx|py|java|c|cpp|h|hpp|sql|html|css|xml|yaml|yml|log)$/i.test(
      f.original_name
    )
  );
}

function FileTypeIcon({ file }: { file: SubjectFile }) {
  if (isImageFile(file)) return <FileImage className="h-4 w-4 text-sky-400" />;
  if (isPdfFile(file)) return <FileText className="h-4 w-4 text-rose-400" />;
  if (isTextFile(file)) return <FileCode className="h-4 w-4 text-emerald-400" />;
  if (/\.(zip|rar|7z|tar|gz)$/i.test(file.original_name)) {
    return <FileArchive className="h-4 w-4 text-amber-400" />;
  }
  return <FileIcon className="h-4 w-4 text-zinc-400" />;
}

function dueBadge(dueDate: string, status: AssignmentStatus, today: string) {
  if (!dueDate) return null;
  if (status === 'submitted' || status === 'graded') {
    return { text: dueDate, tone: 'text-zinc-500' };
  }
  const [ty, tm, td] = today.split('-').map(Number);
  const [dy, dm, dd] = dueDate.split('-').map(Number);
  const tMs = new Date(ty, tm - 1, td).getTime();
  const dMs = new Date(dy, dm - 1, dd).getTime();
  const diffDays = Math.round((dMs - tMs) / 86400000);

  if (diffDays < 0) {
    return { text: `Overdue ${Math.abs(diffDays)}d (${dueDate})`, tone: 'text-rose-400' };
  }
  if (diffDays === 0) {
    return { text: `Due Today (${dueDate})`, tone: 'text-amber-300' };
  }
  if (diffDays <= 3) {
    return { text: `Due in ${diffDays}d (${dueDate})`, tone: 'text-amber-300' };
  }
  return { text: `${dueDate} (${diffDays}d left)`, tone: 'text-zinc-400' };
}

export function AssignmentsPage({
  semesterId,
  semesterName,
  refreshSignal,
  onDataChanged,
}: AssignmentsPageProps) {
  const today = todayISO();

  const [tab, setTab] = useState<'assignments' | 'filesystem'>('assignments');
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [filesData, setFilesData] = useState<SubjectFilesResponse>({
    rootPath: '',
    files: [],
    folders: [],
  });

  // Shared subject filter / active subject in Explorer
  const [selectedSubjectId, setSelectedSubjectId] = useState<number | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<
    'open' | AssignmentStatus | 'overdue' | 'all'
  >('open');
  const [groupBySubject, setGroupBySubject] = useState(true);
  const [search, setSearch] = useState('');

  // Filesystem navigation state
  const [fsSubjectId, setFsSubjectId] = useState<number | null>(null);
  const [fsFolderPath, setFsFolderPath] = useState<string>('');
  const [dragOver, setDragOver] = useState(false);
  const [uploadKind, setUploadKind] = useState<SubjectFileKind>('resource');
  const [uploadAssignmentId, setUploadAssignmentId] = useState<string>('');
  const [uploading, setUploading] = useState(false);
  const [fsError, setFsError] = useState('');

  // Assignment Create/Edit Modal
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Assignment | null>(null);
  const [form, setForm] = useState({
    subjectId: '',
    title: '',
    description: '',
    assignmentType: 'Assignment',
    status: 'pending' as AssignmentStatus,
    priority: 'medium' as AssignmentPriority,
    dueDate: today,
    dueTime: '23:59',
    maxMarks: '',
    obtainedMarks: '',
    submissionUrl: '',
    notes: '',
  });
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [stagedKind, setStagedKind] = useState<SubjectFileKind>('brief');
  const [savingAssignment, setSavingAssignment] = useState(false);

  // Quick attach directly onto an existing assignment
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const [attachTarget, setAttachTarget] = useState<{
    assignment: Assignment;
    kind: SubjectFileKind;
  } | null>(null);

  // New Folder Modal
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  // File Edit / Move Modal
  const [editingFile, setEditingFile] = useState<SubjectFile | null>(null);
  const [fileEditForm, setFileEditForm] = useState({
    originalName: '',
    folderPath: '',
    assignmentId: '',
    kind: 'resource' as SubjectFileKind,
    notes: '',
  });

  // File Preview Modal
  const [previewFile, setPreviewFile] = useState<SubjectFile | null>(null);
  const [previewText, setPreviewText] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);

  // Unified UI Delete Confirmation Modal
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'folder'; name: string; fullPath: string; fileCount: number }
    | { kind: 'file'; file: SubjectFile }
    | { kind: 'assignment'; assignment: Assignment; deleteFiles: boolean }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    const [subs, assigns, filesRes] = await Promise.all([
      api.get<Subject[]>(`/api/subjects?semesterId=${semesterId}`),
      api.get<Assignment[]>(`/api/assignments?semesterId=${semesterId}`),
      api.get<SubjectFilesResponse>(`/api/files?semesterId=${semesterId}`),
    ]);
    setSubjects(subs);
    setAssignments(assigns);
    setFilesData(filesRes);
    setFsSubjectId((prev) => {
      if (prev && subs.some((s) => s.id === prev)) return prev;
      return subs[0]?.id ?? null;
    });
  }, [semesterId]);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  // Load text preview when previewing text/code file
  useEffect(() => {
    if (!previewFile || !isTextFile(previewFile)) {
      setPreviewText('');
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    fetch(`/api/files/${previewFile.id}/content`, { credentials: 'include' })
      .then((r) => r.text())
      .then((txt) => {
        if (!cancelled) setPreviewText(txt.slice(0, 120000));
      })
      .catch(() => {
        if (!cancelled) setPreviewText('Unable to load text preview.');
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewFile]);

  function openAddAssignment(presetSubjectId?: number) {
    setEditing(null);
    setStagedFiles([]);
    setStagedKind('brief');
    setForm({
      subjectId: presetSubjectId
        ? String(presetSubjectId)
        : selectedSubjectId !== 'all'
        ? String(selectedSubjectId)
        : subjects[0]?.id
        ? String(subjects[0].id)
        : '',
      title: '',
      description: '',
      assignmentType: 'Assignment',
      status: 'pending',
      priority: 'medium',
      dueDate: today,
      dueTime: '23:59',
      maxMarks: '',
      obtainedMarks: '',
      submissionUrl: '',
      notes: '',
    });
    setShowModal(true);
  }

  function openEditAssignment(a: Assignment) {
    setEditing(a);
    setStagedFiles([]);
    setStagedKind('submission');
    setForm({
      subjectId: String(a.subject_id),
      title: a.title,
      description: a.description || '',
      assignmentType: a.assignment_type || 'Assignment',
      status: a.status,
      priority: a.priority,
      dueDate: a.due_date || '',
      dueTime: a.due_time || '',
      maxMarks: a.max_marks !== null && a.max_marks !== undefined ? String(a.max_marks) : '',
      obtainedMarks:
        a.obtained_marks !== null && a.obtained_marks !== undefined ? String(a.obtained_marks) : '',
      submissionUrl: a.submission_url || '',
      notes: a.notes || '',
    });
    setShowModal(true);
  }

  async function saveAssignment(e: React.FormEvent) {
    e.preventDefault();
    if (!form.subjectId || !form.title.trim()) return;
    setSavingAssignment(true);
    try {
      const payload = {
        semesterId,
        subjectId: Number(form.subjectId),
        title: form.title.trim(),
        description: form.description,
        assignmentType: form.assignmentType,
        status: form.status,
        priority: form.priority,
        dueDate: form.dueDate,
        dueTime: form.dueTime,
        maxMarks: form.maxMarks === '' ? null : Number(form.maxMarks),
        obtainedMarks: form.obtainedMarks === '' ? null : Number(form.obtainedMarks),
        submissionUrl: form.submissionUrl,
        notes: form.notes,
      };

      let saved: Assignment;
      if (editing) {
        saved = await api.patch<Assignment>(`/api/assignments/${editing.id}`, payload);
      } else {
        saved = await api.post<Assignment>('/api/assignments', payload);
      }

      if (stagedFiles.length > 0) {
        const fd = new FormData();
        fd.append('semesterId', String(semesterId));
        fd.append('subjectId', String(saved.subject_id));
        fd.append('assignmentId', String(saved.id));
        fd.append('kind', stagedKind);
        for (const f of stagedFiles) {
          fd.append('files', f);
        }
        await api.upload('/api/files/upload', fd);
      }

      setShowModal(false);
      setStagedFiles([]);
      await load();
      onDataChanged();
    } finally {
      setSavingAssignment(false);
    }
  }

  async function cycleStatus(a: Assignment) {
    const next = STATUS_META[a.status].next;
    await api.patch(`/api/assignments/${a.id}`, { status: next });
    await load();
    onDataChanged();
  }

  async function setStatusDirect(a: Assignment, status: AssignmentStatus) {
    await api.patch(`/api/assignments/${a.id}`, { status });
    await load();
    onDataChanged();
  }

  async function deleteAssignment(a: Assignment, deleteFiles = false) {
    await api.del(`/api/assignments/${a.id}${deleteFiles ? '?deleteFiles=true' : ''}`);
    await load();
    onDataChanged();
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      if (deleteTarget.kind === 'folder') {
        await deleteFolder(deleteTarget.fullPath, deleteTarget.fileCount > 0);
      } else if (deleteTarget.kind === 'file') {
        await deleteFile(deleteTarget.file.id);
      } else {
        await deleteAssignment(deleteTarget.assignment, deleteTarget.deleteFiles);
      }
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  function triggerQuickAttach(a: Assignment, kind: SubjectFileKind) {
    setAttachTarget({ assignment: a, kind });
    setTimeout(() => attachInputRef.current?.click(), 0);
  }

  async function handleQuickAttachChange(e: React.ChangeEvent<HTMLInputElement>) {
    const list = e.target.files;
    if (!list || list.length === 0 || !attachTarget) return;
    const fd = new FormData();
    fd.append('semesterId', String(semesterId));
    fd.append('subjectId', String(attachTarget.assignment.subject_id));
    fd.append('assignmentId', String(attachTarget.assignment.id));
    fd.append('kind', attachTarget.kind);
    for (const file of Array.from(list)) {
      fd.append('files', file);
    }
    e.target.value = '';
    setUploading(true);
    try {
      await api.upload('/api/files/upload', fd);
      await load();
      onDataChanged();
    } finally {
      setUploading(false);
      setAttachTarget(null);
    }
  }

  async function uploadToFilesystem(fileList: FileList | File[]) {
    const filesArr = Array.from(fileList);
    if (filesArr.length === 0 || !fsSubjectId) return;
    setFsError('');
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('semesterId', String(semesterId));
      fd.append('subjectId', String(fsSubjectId));
      fd.append('folderPath', fsFolderPath);
      fd.append('kind', uploadKind);
      if (uploadAssignmentId) {
        fd.append('assignmentId', uploadAssignmentId);
      }
      for (const f of filesArr) {
        fd.append('files', f);
      }
      await api.upload('/api/files/upload', fd);
      await load();
      onDataChanged();
    } catch (err) {
      setFsError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  async function createFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!fsSubjectId || !newFolderName.trim()) return;
    setFsError('');
    const nextPath = fsFolderPath
      ? `${fsFolderPath}/${newFolderName.trim()}`
      : newFolderName.trim();
    try {
      await api.post('/api/files/folders', {
        semesterId,
        subjectId: fsSubjectId,
        folderPath: nextPath,
      });
      setNewFolderName('');
      setShowFolderModal(false);
      await load();
    } catch (err) {
      setFsError(err instanceof Error ? err.message : 'Failed to create folder');
    }
  }

  async function deleteFolder(folderPath: string, hasFiles: boolean) {
    if (!fsSubjectId) return;
    setFsError('');
    try {
      await api.del(
        `/api/files/folders?semesterId=${semesterId}&subjectId=${fsSubjectId}&folderPath=${encodeURIComponent(
          folderPath
        )}&recursive=${hasFiles ? 'true' : 'false'}`
      );
      if (fsFolderPath === folderPath || fsFolderPath.startsWith(`${folderPath}/`)) {
        const parent = folderPath.includes('/')
          ? folderPath.slice(0, folderPath.lastIndexOf('/'))
          : '';
        setFsFolderPath(parent);
      }
      await load();
      onDataChanged();
    } catch (err) {
      setFsError(err instanceof Error ? err.message : 'Failed to delete folder');
    }
  }

  async function deleteFile(fileId: number) {
    await api.del(`/api/files/${fileId}`);
    if (previewFile?.id === fileId) setPreviewFile(null);
    await load();
    onDataChanged();
  }

  function openEditFile(f: SubjectFile) {
    setEditingFile(f);
    setFileEditForm({
      originalName: f.original_name,
      folderPath: f.folder_path || '',
      assignmentId: f.assignment_id ? String(f.assignment_id) : '',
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
      assignmentId: fileEditForm.assignmentId ? Number(fileEditForm.assignmentId) : null,
      kind: fileEditForm.kind,
      notes: fileEditForm.notes,
    });
    setEditingFile(null);
    await load();
    onDataChanged();
  }

  function openSubjectFilesystem(subjectId: number, folderPath = '') {
    setFsSubjectId(subjectId);
    setFsFolderPath(folderPath);
    setTab('filesystem');
  }

  // Computed KPIs
  const stats = useMemo(() => {
    const openCount = assignments.filter(
      (a) => a.status === 'pending' || a.status === 'in_progress'
    ).length;
    const overdueCount = assignments.filter(
      (a) =>
        (a.status === 'pending' || a.status === 'in_progress') &&
        Boolean(a.due_date) &&
        a.due_date < today
    ).length;
    const completedCount = assignments.filter(
      (a) => a.status === 'submitted' || a.status === 'graded'
    ).length;
    const graded = assignments.filter(
      (a) => a.obtained_marks !== null && a.obtained_marks !== undefined && a.max_marks
    );
    const totalObt = graded.reduce((acc, a) => acc + Number(a.obtained_marks), 0);
    const totalMax = graded.reduce((acc, a) => acc + Number(a.max_marks), 0);
    const avgPct = totalMax > 0 ? Math.round((totalObt / totalMax) * 1000) / 10 : null;
    const totalBytes = filesData.files.reduce((acc, f) => acc + (Number(f.size_bytes) || 0), 0);

    const [ty, tm, td] = today.split('-').map(Number);
    const weekAhead = new Date(ty, tm - 1, td + 7);
    const weekAheadISO = `${weekAhead.getFullYear()}-${String(weekAhead.getMonth() + 1).padStart(
      2,
      '0'
    )}-${String(weekAhead.getDate()).padStart(2, '0')}`;
    const dueSoonCount = assignments.filter(
      (a) =>
        (a.status === 'pending' || a.status === 'in_progress') &&
        Boolean(a.due_date) &&
        a.due_date >= today &&
        a.due_date <= weekAheadISO
    ).length;

    return {
      openCount,
      overdueCount,
      completedCount,
      avgPct,
      totalFiles: filesData.files.length,
      totalBytes,
      dueSoonCount,
    };
  }, [assignments, filesData.files, today]);

  // Filtered assignments
  const filteredAssignments = useMemo(() => {
    return assignments.filter((a) => {
      if (selectedSubjectId !== 'all' && a.subject_id !== selectedSubjectId) return false;
      if (statusFilter === 'open' && a.status !== 'pending' && a.status !== 'in_progress') {
        return false;
      }
      if (
        statusFilter === 'overdue' &&
        !((a.status === 'pending' || a.status === 'in_progress') && a.due_date && a.due_date < today)
      ) {
        return false;
      }
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'open' &&
        statusFilter !== 'overdue' &&
        a.status !== statusFilter
      ) {
        return false;
      }
      if (search.trim()) {
        const q = search.toLowerCase();
        const fileHit = a.files.some((f) => f.original_name.toLowerCase().includes(q));
        if (
          !a.title.toLowerCase().includes(q) &&
          !(a.description || '').toLowerCase().includes(q) &&
          !a.subject_name.toLowerCase().includes(q) &&
          !(a.subject_code || '').toLowerCase().includes(q) &&
          !fileHit
        ) {
          return false;
        }
      }
      return true;
    });
  }, [assignments, selectedSubjectId, statusFilter, search, today]);

  // Subject-wise grouped view
  const groupedBySubject = useMemo(() => {
    const subs =
      selectedSubjectId === 'all'
        ? subjects
        : subjects.filter((s) => s.id === selectedSubjectId);

    return subs
      .map((sub) => ({
        subject: sub,
        items: filteredAssignments.filter((a) => a.subject_id === sub.id),
        allCount: assignments.filter((a) => a.subject_id === sub.id).length,
        openCount: assignments.filter(
          (a) => a.subject_id === sub.id && (a.status === 'pending' || a.status === 'in_progress')
        ).length,
        fileCount: filesData.files.filter((f) => f.subject_id === sub.id).length,
      }))
      .filter((g) => selectedSubjectId !== 'all' || g.items.length > 0 || !search.trim());
  }, [subjects, selectedSubjectId, filteredAssignments, assignments, filesData.files, search]);

  // Filesystem computed children for current (fsSubjectId, fsFolderPath)
  const fsView = useMemo(() => {
    if (!fsSubjectId) {
      return {
        currentSubject: null,
        subjectFiles: [] as SubjectFile[],
        subjectFolders: [] as string[],
        childFolders: [] as { name: string; fullPath: string; fileCount: number }[],
        currentFiles: [] as SubjectFile[],
        subjectAssignments: [] as Assignment[],
      };
    }

    const currentSubject = subjects.find((s) => s.id === fsSubjectId) || null;
    const subjectFiles = filesData.files.filter((f) => f.subject_id === fsSubjectId);
    const subjectAssignments = assignments.filter((a) => a.subject_id === fsSubjectId);

    // Combine explicit folders + implicit folders from files
    const folderSet = new Set<string>();
    for (const sf of filesData.folders) {
      if (sf.subject_id === fsSubjectId && sf.folder_path) folderSet.add(sf.folder_path);
    }
    for (const f of subjectFiles) {
      if (f.folder_path) {
        const parts = f.folder_path.split('/');
        let acc = '';
        for (const p of parts) {
          acc = acc ? `${acc}/${p}` : p;
          folderSet.add(acc);
        }
      }
    }

    const prefix = fsFolderPath ? `${fsFolderPath}/` : '';
    const immediateChildNames = new Set<string>();
    for (const fp of folderSet) {
      if (!fp.startsWith(prefix)) continue;
      const rest = fp.slice(prefix.length);
      if (!rest) continue;
      const firstSeg = rest.split('/')[0];
      if (firstSeg) immediateChildNames.add(firstSeg);
    }

    const childFolders = Array.from(immediateChildNames)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => {
        const fullPath = prefix ? `${prefix}${name}` : name;
        const fileCount = subjectFiles.filter(
          (f) => f.folder_path === fullPath || f.folder_path.startsWith(`${fullPath}/`)
        ).length;
        return { name, fullPath, fileCount };
      });

    const currentFiles = subjectFiles.filter((f) => (f.folder_path || '') === fsFolderPath);

    return {
      currentSubject,
      subjectFiles,
      subjectFolders: Array.from(folderSet).sort((a, b) => a.localeCompare(b)),
      childFolders,
      currentFiles,
      subjectAssignments,
    };
  }, [fsSubjectId, fsFolderPath, subjects, filesData, assignments]);

  const breadcrumbs = useMemo(() => {
    if (!fsFolderPath) return [];
    const parts = fsFolderPath.split('/');
    return parts.map((name, idx) => ({
      name,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [fsFolderPath]);

  function renderAssignmentCard(a: Assignment) {
    const st = STATUS_META[a.status];
    const pr = PRIORITY_META[a.priority];
    const due = dueBadge(a.due_date, a.status, today);
    const hasMarks = a.obtained_marks !== null && a.obtained_marks !== undefined;

    return (
      <div
        key={a.id}
        className="rounded-lg border border-white/[0.07] bg-[#08080a] p-3.5 transition hover:border-white/[0.15]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => cycleStatus(a)}
                title="Click to advance status"
                className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold transition hover:opacity-85 ${st.badge}`}
              >
                {st.label}
              </button>
              <span className="text-xs font-semibold text-zinc-100">{a.title}</span>
              <span className="rounded border border-white/[0.08] bg-[#111115] px-1.5 py-0.5 text-[10px] text-zinc-400">
                {a.assignment_type}
              </span>
              <span className={`rounded border px-1.5 py-0.5 text-[10px] ${pr.badge}`}>
                {pr.label}
              </span>
              {!groupBySubject && (
                <span className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#111115] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: a.subject_color }}
                  />
                  {a.subject_code || a.subject_name}
                </span>
              )}
            </div>

            {a.description && (
              <p className="text-xs leading-relaxed text-zinc-400">{a.description}</p>
            )}

            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
              {due && (
                <span className={`inline-flex items-center gap-1 ${due.tone}`}>
                  {due.text.startsWith('Overdue') ? (
                    <AlertTriangle className="h-3 w-3" />
                  ) : (
                    <Calendar className="h-3 w-3" />
                  )}
                  {due.text}
                </span>
              )}
              {a.due_time && (
                <span className="inline-flex items-center gap-1 text-zinc-500">
                  <Clock className="h-3 w-3" />
                  {formatTime12(a.due_time)}
                </span>
              )}
              {a.max_marks !== null && a.max_marks !== undefined && (
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] ${
                    hasMarks
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-white/[0.08] bg-[#111115] text-zinc-400'
                  }`}
                >
                  {hasMarks ? `${a.obtained_marks} / ${a.max_marks} marks` : `Max ${a.max_marks}`}
                </span>
              )}
              {a.submission_url && (
                <a
                  href={a.submission_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                >
                  <ExternalLink className="h-3 w-3" />
                  Link
                </a>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1">
            <select
              value={a.status}
              onChange={(e) => setStatusDirect(a, e.target.value as AssignmentStatus)}
              aria-label="Assignment status"
              className="rounded-md border border-white/[0.08] bg-[#111115] px-2 py-1 text-[11px] text-zinc-300 outline-none"
            >
              <option value="pending">Pending</option>
              <option value="in_progress">In Progress</option>
              <option value="submitted">Submitted</option>
              <option value="graded">Graded</option>
            </select>
            <button
              onClick={() => openEditAssignment(a)}
              title="Edit assignment"
              className="rounded p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
            >
              <Edit3 className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() =>
                setDeleteTarget({
                  kind: 'assignment',
                  assignment: a,
                  deleteFiles: false,
                })
              }
              title="Delete assignment"
              className="rounded p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Attached Files Strip */}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2.5">
          {a.files.map((f) => (
            <div
              key={f.id}
              className="flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#111115] px-2 py-1 text-[11px]"
            >
              <FileTypeIcon file={f} />
              <button
                onClick={() => setPreviewFile(f)}
                className="max-w-[170px] truncate font-medium text-zinc-200 hover:text-white"
                title={`${f.original_name} (${formatBytes(f.size_bytes)})`}
              >
                {f.original_name}
              </button>
              <span className={`rounded border px-1 py-0.2 text-[9px] ${FILE_KIND_META[f.kind].badge}`}>
                {f.kind}
              </span>
              <a
                href={`/api/files/${f.id}/content?download=1`}
                title="Download"
                className="text-zinc-500 hover:text-zinc-200"
              >
                <Download className="h-3 w-3" />
              </a>
              <button
                onClick={() => setDeleteTarget({ kind: 'file', file: f })}
                title="Remove file"
                className="text-zinc-600 hover:text-rose-400"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}

          <button
            onClick={() => triggerQuickAttach(a, 'brief')}
            className="inline-flex items-center gap-1 rounded-md border border-dashed border-white/[0.14] px-2 py-1 text-[11px] text-zinc-400 transition hover:border-white/30 hover:text-zinc-200"
          >
            <Paperclip className="h-3 w-3" />
            Attach Doc
          </button>
          <button
            onClick={() => triggerQuickAttach(a, 'submission')}
            className="inline-flex items-center gap-1 rounded-md border border-dashed border-emerald-500/25 px-2 py-1 text-[11px] text-emerald-300/80 transition hover:border-emerald-400/50 hover:text-emerald-200"
          >
            <Upload className="h-3 w-3" />
            Upload Solution
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Hidden input for one-click attach on existing assignment cards */}
      <input
        ref={attachInputRef}
        type="file"
        multiple
        onChange={handleQuickAttachChange}
        className="hidden"
      />

      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.1] bg-[#111115] text-zinc-100">
            <FolderOpen className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-100">
              {semesterName} Assignments & Subject Filesystem
            </h1>
            <p className="text-xs text-zinc-500">
              Track uploaded assignments subject-wise and store briefs, submissions, and study docs in organized folders.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#111115] p-1">
            <button
              onClick={() => setTab('assignments')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                tab === 'assignments'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Assignments ({assignments.length})
            </button>
            <button
              onClick={() => setTab('filesystem')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                tab === 'filesystem'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <HardDrive className="h-3.5 w-3.5" />
              Filesystem ({filesData.files.length})
            </button>
          </div>

          <button
            onClick={() => openAddAssignment()}
            disabled={subjects.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            Upload Assignment
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Open Assignments</div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">{stats.openCount}</div>
          <div className="mt-1 text-[11px]">
            {stats.overdueCount > 0 ? (
              <span className="text-rose-400">{stats.overdueCount} overdue</span>
            ) : (
              <span className="text-zinc-500">Nothing overdue</span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Due Within 7 Days</div>
          <div className="mt-1 font-mono text-xl font-semibold text-amber-300">
            {stats.dueSoonCount}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">Upcoming deadlines</div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Submitted / Graded</div>
          <div className="mt-1 font-mono text-xl font-semibold text-emerald-400">
            {stats.completedCount}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {stats.avgPct !== null ? `Avg score: ${stats.avgPct}%` : `Of ${assignments.length} total`}
          </div>
        </div>

        <button
          onClick={() => setTab('filesystem')}
          className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 text-left transition hover:border-white/20"
        >
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Subject Filesystem</span>
            <HardDrive className="h-3.5 w-3.5 text-sky-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
            {stats.totalFiles} files
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {formatBytes(stats.totalBytes)} across {subjects.length} subjects
          </div>
        </button>
      </div>

      {subjects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#0b0b0e] p-10 text-center text-xs text-zinc-500">
          No subjects found in {semesterName}. Add subjects or upload your timetable in the{' '}
          <strong className="text-zinc-300">Classes</strong> tab first.
        </div>
      ) : tab === 'assignments' ? (
        <div className="space-y-4">
          {/* Subject Filter Chips */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3">
            <button
              onClick={() => setSelectedSubjectId('all')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                selectedSubjectId === 'all'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'border border-white/[0.07] bg-[#111115] text-zinc-300 hover:border-white/20'
              }`}
            >
              All Subjects ({assignments.length})
            </button>
            {subjects.map((sub) => {
              const openSub = assignments.filter(
                (a) =>
                  a.subject_id === sub.id && (a.status === 'pending' || a.status === 'in_progress')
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
                  {openSub > 0 && (
                    <span
                      className={`rounded px-1.5 py-0.2 font-mono text-[10px] ${
                        active ? 'bg-zinc-900/15 text-zinc-900' : 'bg-white/[0.08] text-zinc-300'
                      }`}
                    >
                      {openSub}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Filter + Search Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0b0b0e] px-4 py-3">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { key: 'open', label: 'Open' },
                  { key: 'pending', label: 'Pending' },
                  { key: 'in_progress', label: 'In Progress' },
                  { key: 'submitted', label: 'Submitted' },
                  { key: 'graded', label: 'Graded' },
                  { key: 'overdue', label: 'Overdue' },
                  { key: 'all', label: 'All' },
                ] as const
              ).map((f) => (
                <button
                  key={f.key}
                  onClick={() => setStatusFilter(f.key)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                    statusFilter === f.key
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setGroupBySubject((v) => !v)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  groupBySubject
                    ? 'border-white/20 bg-white/[0.07] text-zinc-100'
                    : 'border-white/[0.08] bg-[#111115] text-zinc-400'
                }`}
              >
                {groupBySubject ? 'Grouped by Subject' : 'Flat Timeline'}
              </button>

              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search assignments or files..."
                  className="rounded-lg border border-white/[0.08] bg-[#111115] py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-white/25"
                />
              </div>
            </div>
          </div>

          {/* Assignments List */}
          {groupBySubject ? (
            <div className="space-y-4">
              {groupedBySubject.map(({ subject, items, openCount, fileCount }) => (
                <section
                  key={subject.id}
                  className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="h-3 w-3 rounded-full"
                        style={{ backgroundColor: subject.color }}
                      />
                      <div>
                        <h2 className="text-sm font-semibold text-zinc-100">
                          {subject.code ? `${subject.code} · ` : ''}
                          {subject.name}
                        </h2>
                        <div className="font-mono text-[10px] text-zinc-500">
                          {openCount} open · {fileCount} file(s) in subject folder
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => openSubjectFilesystem(subject.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:border-white/25 hover:text-white"
                      >
                        <FolderOpen className="h-3 w-3" />
                        Files ({fileCount})
                      </button>
                      <button
                        onClick={() => openAddAssignment(subject.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.1]"
                      >
                        <Plus className="h-3 w-3" />
                        Add
                      </button>
                    </div>
                  </div>

                  {items.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-white/[0.07] py-5 text-center text-xs text-zinc-500">
                      No matching assignments for {subject.code || subject.name}.
                    </p>
                  ) : (
                    <div className="space-y-2.5">{items.map(renderAssignmentCard)}</div>
                  )}
                </section>
              ))}
            </div>
          ) : filteredAssignments.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#0b0b0e] py-12 text-center text-xs text-zinc-500">
              No assignments match this filter.
            </div>
          ) : (
            <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
              {filteredAssignments.map(renderAssignmentCard)}
            </div>
          )}
        </div>
      ) : (
        /* ---------------- SUBJECT-WISE FILESYSTEM TAB ---------------- */
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Left Pane: Subject Directory Sidebar */}
          <aside className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 lg:col-span-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Subject Directories
              </h2>
              <span className="font-mono text-[10px] text-zinc-500">Sem {semesterId}</span>
            </div>

            <div className="space-y-1.5">
              {subjects.map((sub) => {
                const active = fsSubjectId === sub.id;
                const count = filesData.files.filter((f) => f.subject_id === sub.id).length;
                const subBytes = filesData.files
                  .filter((f) => f.subject_id === sub.id)
                  .reduce((acc, f) => acc + (Number(f.size_bytes) || 0), 0);

                return (
                  <button
                    key={sub.id}
                    onClick={() => {
                      setFsSubjectId(sub.id);
                      setFsFolderPath('');
                    }}
                    className={`flex w-full items-center justify-between rounded-lg border px-3 py-2.5 text-left transition ${
                      active
                        ? 'border-white/20 bg-white/[0.08] text-zinc-100'
                        : 'border-white/[0.05] bg-[#111115] text-zinc-300 hover:border-white/15'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Folder
                        className="h-4 w-4 shrink-0"
                        style={{ color: sub.color }}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium">
                          {sub.code ? `${sub.code} · ` : ''}
                          {sub.name}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500">
                          {count} file(s) · {formatBytes(subBytes)}
                        </div>
                      </div>
                    </div>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  </button>
                );
              })}
            </div>

            <div className="mt-4 rounded-lg border border-white/[0.06] bg-[#111115] p-3">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Storage Backend
              </div>
              <div className="mt-1 text-xs font-medium text-zinc-200">
                {filesData.storageMode === 's3'
                  ? 'S3 / R2 Object Storage (persistent)'
                  : filesData.storageMode === 'turso'
                  ? 'Turso Cloud DB (persistent) + Disk Cache'
                  : 'Local Disk + SQLite DB'}
              </div>
              {filesData.rootPath && (
                <div className="mt-1 break-all font-mono text-[10px] text-zinc-500">
                  {filesData.rootPath}
                </div>
              )}
            </div>
          </aside>

          {/* Right Pane: Active Subject Explorer */}
          <section className="space-y-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 lg:col-span-8">
            {/* Breadcrumb & Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  onClick={() => setFsFolderPath('')}
                  className={`inline-flex items-center gap-1.5 rounded px-2 py-1 font-medium transition ${
                    fsFolderPath === ''
                      ? 'bg-white/[0.08] text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: fsView.currentSubject?.color || '#fff' }}
                  />
                  {fsView.currentSubject?.code || fsView.currentSubject?.name || 'Subject'}
                </button>
                {breadcrumbs.map((bc) => (
                  <React.Fragment key={bc.path}>
                    <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
                    <button
                      onClick={() => setFsFolderPath(bc.path)}
                      className={`rounded px-2 py-1 font-medium transition ${
                        fsFolderPath === bc.path
                          ? 'bg-white/[0.08] text-zinc-100'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {bc.name}
                    </button>
                  </React.Fragment>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setNewFolderName('');
                    setShowFolderModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  New Folder
                </button>
              </div>
            </div>

            {/* Drag & Drop Upload Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (e.dataTransfer.files?.length) {
                  uploadToFilesystem(e.dataTransfer.files);
                }
              }}
              className={`rounded-xl border border-dashed p-4 transition ${
                dragOver
                  ? 'border-zinc-200 bg-white/[0.07]'
                  : 'border-white/[0.14] bg-[#111115]/60'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Upload className="h-5 w-5 text-zinc-400" />
                  <div>
                    <div className="text-xs font-semibold text-zinc-200">
                      {uploading
                        ? 'Uploading files...'
                        : `Drop files into "${fsFolderPath || 'Root'}" or browse`}
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      PDFs, docs, slides, code, images, ZIPs (up to 25 MB per file)
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={uploadKind}
                    onChange={(e) => setUploadKind(e.target.value as SubjectFileKind)}
                    aria-label="Document type"
                    className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-200"
                  >
                    <option value="resource">Resource / Doc</option>
                    <option value="brief">Assignment Brief</option>
                    <option value="submission">My Submission</option>
                    <option value="notes">Notes</option>
                  </select>

                  <select
                    value={uploadAssignmentId}
                    onChange={(e) => setUploadAssignmentId(e.target.value)}
                    aria-label="Link to assignment"
                    className="max-w-[180px] rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-200"
                  >
                    <option value="">General Subject Doc</option>
                    {fsView.subjectAssignments.map((a) => (
                      <option key={a.id} value={a.id}>
                        Link: {a.title}
                      </option>
                    ))}
                  </select>

                  <label className="cursor-pointer rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white">
                    Choose Files
                    <input
                      type="file"
                      multiple
                      disabled={uploading}
                      onChange={(e) => {
                        if (e.target.files?.length) uploadToFilesystem(e.target.files);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            </div>

            {fsError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {fsError}
              </div>
            )}

            {/* Subfolders Grid */}
            {fsView.childFolders.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  Folders
                </div>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {fsView.childFolders.map((cf) => (
                    <div
                      key={cf.fullPath}
                      className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-[#111115] px-3 py-2 transition hover:border-white/20"
                    >
                      <button
                        onClick={() => setFsFolderPath(cf.fullPath)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <Folder className="h-4 w-4 shrink-0 text-amber-300" />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-zinc-200">
                            {cf.name}
                          </div>
                          <div className="font-mono text-[10px] text-zinc-500">
                            {cf.fileCount} file(s)
                          </div>
                        </div>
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
              </div>
            )}

            {/* Files List */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  Files in {fsFolderPath || 'Root'} ({fsView.currentFiles.length})
                </div>
                {fsFolderPath && (
                  <button
                    onClick={() => {
                      const parent = fsFolderPath.includes('/')
                        ? fsFolderPath.slice(0, fsFolderPath.lastIndexOf('/'))
                        : '';
                      setFsFolderPath(parent);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                  >
                    <ArrowRight className="h-3 w-3 rotate-180" />
                    Up one level
                  </button>
                )}
              </div>

              {fsView.currentFiles.length === 0 ? (
                <p className="rounded-lg border border-dashed border-white/[0.08] py-10 text-center text-xs text-zinc-500">
                  No files in this folder yet. Drop files above to upload.
                </p>
              ) : (
                <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.08] bg-[#08080a]">
                  {fsView.currentFiles.map((f) => (
                    <div
                      key={f.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs transition hover:bg-white/[0.02]"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <FileTypeIcon file={f} />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              onClick={() => setPreviewFile(f)}
                              className="truncate font-medium text-zinc-100 hover:underline"
                            >
                              {f.original_name}
                            </button>
                            <span
                              className={`rounded border px-1.5 py-0.2 text-[10px] ${
                                FILE_KIND_META[f.kind].badge
                              }`}
                            >
                              {FILE_KIND_META[f.kind].label}
                            </span>
                            {f.assignment_title && (
                              <span className="rounded border border-white/[0.08] bg-[#111115] px-1.5 py-0.2 text-[10px] text-zinc-300">
                                {f.assignment_title}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-500">
                            <span>{formatBytes(f.size_bytes)}</span>
                            <span>·</span>
                            <span>{new Date(f.created_at).toLocaleDateString('en-IN')}</span>
                            {f.notes && (
                              <>
                                <span>·</span>
                                <span className="text-zinc-400">{f.notes}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setPreviewFile(f)}
                          title="Preview"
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
                          title="Move / Rename / Link Assignment"
                          className="rounded p-1.5 text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => setDeleteTarget({ kind: 'file', file: f })}
                          title="Delete file"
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
          </section>
        </div>
      )}

      {/* Modal: Upload / Edit Assignment */}
      <Modal
        open={showModal}
        onClose={() => setShowModal(false)}
        title={editing ? 'Edit Assignment' : 'Upload / Add Assignment'}
        subtitle="Track deadlines, marks, and attach relevant assignment files directly into the subject folder."
        maxWidth="max-w-2xl"
      >
        <form onSubmit={saveAssignment} className="space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Subject *</label>
              <select
                required
                value={form.subjectId}
                onChange={(e) => setForm({ ...form, subjectId: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              >
                <option value="">Select subject</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code ? `${s.code} - ` : ''}
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Type</label>
              <select
                value={form.assignmentType}
                onChange={(e) => setForm({ ...form, assignmentType: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              >
                {ASSIGNMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Assignment Title *
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Lab 3 - Lexical Analyzer Implementation"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Instructions / Description
            </label>
            <textarea
              rows={2}
              placeholder="Brief notes, deliverables, rubric..."
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Status</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as AssignmentStatus })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              >
                <option value="pending">Pending</option>
                <option value="in_progress">In Progress</option>
                <option value="submitted">Submitted</option>
                <option value="graded">Graded</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Priority</label>
              <select
                value={form.priority}
                onChange={(e) =>
                  setForm({ ...form, priority: e.target.value as AssignmentPriority })
                }
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              >
                <option value="urgent">Urgent</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Due Date</label>
              <input
                type="date"
                value={form.dueDate}
                onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Due Time</label>
              <input
                type="time"
                value={form.dueTime}
                onChange={(e) => setForm({ ...form, dueTime: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Max Marks</label>
              <input
                type="number"
                step="0.5"
                min="0"
                placeholder="Optional"
                value={form.maxMarks}
                onChange={(e) => setForm({ ...form, maxMarks: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Obtained Marks
              </label>
              <input
                type="number"
                step="0.5"
                min="0"
                placeholder="Leave blank if ungraded"
                value={form.obtainedMarks}
                onChange={(e) => setForm({ ...form, obtainedMarks: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Submission / Portal Link
              </label>
              <input
                type="url"
                placeholder="https://..."
                value={form.submissionUrl}
                onChange={(e) => setForm({ ...form, submissionUrl: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              />
            </div>
          </div>

          {/* Attach Files Directly Inside Modal */}
          <div className="rounded-xl border border-dashed border-white/[0.15] bg-[#111115]/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-zinc-200">
                  Attach Assignment Files / Docs
                </div>
                <div className="text-[11px] text-zinc-500">
                  Stored in the subject's filesystem under Assignments/{form.title || '...'}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={stagedKind}
                  onChange={(e) => setStagedKind(e.target.value as SubjectFileKind)}
                  className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2 py-1 text-[11px] text-zinc-200"
                >
                  <option value="brief">Brief / Prompt</option>
                  <option value="submission">My Submission</option>
                  <option value="resource">Reference Doc</option>
                  <option value="notes">Notes</option>
                </select>
                <label className="cursor-pointer rounded-lg border border-white/[0.12] bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-zinc-100 hover:bg-white/[0.12]">
                  Add Files
                  <input
                    type="file"
                    multiple
                    onChange={(e) => {
                      const files = Array.from(e.target.files || []);
                      if (files.length) setStagedFiles((prev) => [...prev, ...files]);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {stagedFiles.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {stagedFiles.map((f, idx) => (
                  <span
                    key={`${f.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded border border-white/[0.08] bg-[#0b0b0e] px-2 py-1 text-[11px] text-zinc-200"
                  >
                    <Paperclip className="h-3 w-3 text-zinc-400" />
                    <span className="max-w-[180px] truncate">{f.name}</span>
                    <span className="font-mono text-[10px] text-zinc-500">
                      {formatBytes(f.size)}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setStagedFiles((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-zinc-500 hover:text-rose-400"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingAssignment}
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
            >
              {savingAssignment
                ? 'Saving...'
                : editing
                ? 'Save Changes'
                : 'Create Assignment'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: New Folder */}
      <Modal
        open={showFolderModal}
        onClose={() => setShowFolderModal(false)}
        title="Create Subject Folder"
        subtitle={`Inside ${fsView.currentSubject?.code || fsView.currentSubject?.name || ''}${
          fsFolderPath ? ` / ${fsFolderPath}` : ''
        }`}
        maxWidth="max-w-md"
      >
        <form onSubmit={createFolder} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Folder Name</label>
            <input
              type="text"
              required
              autoFocus
              placeholder="e.g. Lab Manuals, Unit 2 Slides, Reference PDFs"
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

      {/* Modal: Edit / Move / Link File */}
      <Modal
        open={Boolean(editingFile)}
        onClose={() => setEditingFile(null)}
        title="Manage File"
        subtitle="Rename, move to another folder, or link this document to an assignment."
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
                Folder Path (blank = subject root)
              </label>
              <input
                type="text"
                placeholder="e.g. Assignments/Lab 1 or Notes"
                value={fileEditForm.folderPath}
                onChange={(e) => setFileEditForm({ ...fileEditForm, folderPath: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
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
                  <option value="brief">Brief / Prompt</option>
                  <option value="submission">Submission</option>
                  <option value="resource">Resource / Doc</option>
                  <option value="notes">Notes</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Linked Assignment
                </label>
                <select
                  value={fileEditForm.assignmentId}
                  onChange={(e) =>
                    setFileEditForm({ ...fileEditForm, assignmentId: e.target.value })
                  }
                  className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
                >
                  <option value="">None (General doc)</option>
                  {assignments
                    .filter((a) => a.subject_id === editingFile.subject_id)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title}
                      </option>
                    ))}
                </select>
              </div>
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
                Save File
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal: File Preview */}
      <Modal
        open={Boolean(previewFile)}
        onClose={() => setPreviewFile(null)}
        title={previewFile?.original_name || 'File Preview'}
        subtitle={
          previewFile
            ? `${previewFile.subject_code || previewFile.subject_name || ''} · ${formatBytes(
                previewFile.size_bytes
              )} · ${previewFile.folder_path || 'Root'}`
            : ''
        }
        maxWidth="max-w-4xl"
      >
        {previewFile && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={`rounded border px-2 py-0.5 text-[11px] ${
                  FILE_KIND_META[previewFile.kind].badge
                }`}
              >
                {FILE_KIND_META[previewFile.kind].label}
              </span>
              <a
                href={`/api/files/${previewFile.id}/content?download=1`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
              >
                <Download className="h-3.5 w-3.5" />
                Download File
              </a>
            </div>

            {isPdfFile(previewFile) ? (
              <iframe
                src={`/api/files/${previewFile.id}/content`}
                title={previewFile.original_name}
                className="h-[70vh] w-full rounded-lg border border-white/[0.08] bg-black"
              />
            ) : isImageFile(previewFile) ? (
              <div className="flex max-h-[70vh] items-center justify-center overflow-auto rounded-lg border border-white/[0.08] bg-black p-2">
                <img
                  src={`/api/files/${previewFile.id}/content`}
                  alt={previewFile.original_name}
                  className="max-h-[66vh] rounded object-contain"
                />
              </div>
            ) : isTextFile(previewFile) ? (
              <div className="max-h-[65vh] overflow-auto rounded-lg border border-white/[0.08] bg-[#060608] p-4 font-mono text-xs leading-relaxed text-zinc-200">
                {previewLoading ? (
                  <span className="text-zinc-500">Loading preview...</span>
                ) : (
                  <pre className="whitespace-pre-wrap break-words">{previewText}</pre>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#111115] py-12 text-center">
                <FileTypeIcon file={previewFile} />
                <p className="mt-2 text-xs font-medium text-zinc-200">
                  {previewFile.original_name}
                </p>
                <p className="mt-1 text-[11px] text-zinc-500">
                  Inline preview is not available for this file format ({previewFile.mime_type}).
                </p>
                <a
                  href={`/api/files/${previewFile.id}/content?download=1`}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download ({formatBytes(previewFile.size_bytes)})
                </a>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Modal: Themed Delete Confirmation */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        title={
          deleteTarget?.kind === 'folder'
            ? 'Delete Folder'
            : deleteTarget?.kind === 'file'
            ? 'Delete File'
            : 'Delete Assignment'
        }
        subtitle="This action cannot be undone."
        maxWidth="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-rose-500/25 bg-rose-500/[0.07] p-3.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div className="min-w-0 text-xs leading-relaxed text-zinc-300">
                {deleteTarget.kind === 'folder' && (
                  <>
                    Are you sure you want to delete folder{' '}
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
                )}

                {deleteTarget.kind === 'file' && (
                  <>
                    Delete{' '}
                    <span className="break-all font-semibold text-zinc-100">
                      "{deleteTarget.file.original_name}"
                    </span>{' '}
                    <span className="font-mono text-[11px] text-zinc-400">
                      ({formatBytes(deleteTarget.file.size_bytes)})
                    </span>{' '}
                    permanently from your subject filesystem?
                  </>
                )}

                {deleteTarget.kind === 'assignment' && (
                  <>
                    Delete assignment{' '}
                    <span className="font-semibold text-zinc-100">
                      "{deleteTarget.assignment.title}"
                    </span>
                    ?
                  </>
                )}
              </div>
            </div>

            {deleteTarget.kind === 'assignment' && deleteTarget.assignment.fileCount > 0 && (
              <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#111115] px-3 py-2.5 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={deleteTarget.deleteFiles}
                  onChange={(e) =>
                    setDeleteTarget({
                      ...deleteTarget,
                      deleteFiles: e.target.checked,
                    })
                  }
                  className="h-3.5 w-3.5 rounded border-white/20 bg-[#0b0b0e] accent-rose-500"
                />
                <span>
                  Also permanently delete{' '}
                  <strong className="font-mono text-zinc-100">
                    {deleteTarget.assignment.fileCount}
                  </strong>{' '}
                  attached file(s) from the filesystem
                </span>
              </label>
            )}

            <div className="flex justify-end gap-2 border-t border-white/[0.08] pt-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-white/[0.08] bg-[#111115] px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-white/20 hover:text-zinc-100 disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDelete}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deleting
                  ? 'Deleting...'
                  : deleteTarget.kind === 'folder'
                  ? 'Delete Folder'
                  : deleteTarget.kind === 'file'
                  ? 'Delete File'
                  : 'Delete Assignment'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
