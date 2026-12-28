import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, FileDown, Loader2, Plus } from 'lucide-react';
import { Modal } from './Modal';
import { api } from '../lib/api';
import { CLASSROOM_API, type ClassroomCourse, type ClassroomImportResult, type ClassroomItem } from '../lib/classroom';
import type { PageKey, Subject, SubjectFilesResponse } from '../types';

const ROOTS = ['Imp Resources', 'Syllabus', 'Notes', 'Question Banks', 'Previous Year Question Papers', 'Current Question Papers'];
const field = 'w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100 outline-none focus:border-white/30';

export function ClassroomImportModal({ item, course, semesterId, semesterName, driveEnabled, initialTodo, onClose, onImported, onNavigate }: {
  item: ClassroomItem; course: ClassroomCourse; semesterId: number; semesterName: string;
  driveEnabled: boolean; initialTodo: boolean; onClose: () => void; onImported: () => void; onNavigate: (page: PageKey) => void;
}) {
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [folders, setFolders] = useState<SubjectFilesResponse['folders']>([]);
  const [subjectId, setSubjectId] = useState('');
  const [root, setRoot] = useState('Imp Resources');
  const [subfolder, setSubfolder] = useState('');
  const [todo, setTodo] = useState(initialTodo);
  const [assignment, setAssignment] = useState(false);
  const [includePost, setIncludePost] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [fileMode, setFileMode] = useState<'links' | 'copy'>('links');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ClassroomImportResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSubjectId('');
    setResult(null);
    Promise.all([api.get<Subject[]>(`/api/subjects?semesterId=${semesterId}`), api.get<SubjectFilesResponse>(`/api/files?semesterId=${semesterId}`)])
      .then(([subs, files]) => {
        if (cancelled) return;
        setSubjects(subs); setFolders(files.folders);
        const match =
          (course.subjectId ? subs.find((s) => s.id === course.subjectId) : undefined) ||
          subs.find((s) => s.name.toLowerCase() === course.name.toLowerCase()) ||
          (course.rawName ? subs.find((s) => s.name.toLowerCase() === course.rawName!.toLowerCase()) : undefined);
        if (match) setSubjectId(String(match.id));
      }).catch((e: Error) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [semesterId, course.name, course.rawName, course.subjectId]);

  async function createSubject() {
    setBusy(true); setError('');
    try {
      const subject = await api.post<Subject>('/api/subjects', { semesterId, name: course.name, code: '', color: '#38bdf8' });
      const subs = await api.get<Subject[]>(`/api/subjects?semesterId=${semesterId}`);
      setSubjects(subs); setSubjectId(String(subject.id)); onImported();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create subject.'); }
    finally { setBusy(false); }
  }

  async function importSelected() {
    setBusy(true); setError(''); setResult(null);
    try {
      const response = await api.post<ClassroomImportResult>(`${CLASSROOM_API}/import`, {
        courseId: course.id, kind: item.kind, itemId: item.id, subjectId: Number(subjectId), semesterId,
        folderPath: subfolder.trim() ? `${root}/${subfolder.trim()}` : root,
        createTodo: todo, createAssignment: assignment, includePost, attachmentKeys: selected, fileMode,
      });
      setResult(response); onImported();
    } catch (e) { setError(e instanceof Error ? e.message : 'Import failed.'); }
    finally { setBusy(false); }
  }
  const canImport = Boolean(subjectId) && (todo || assignment || includePost || selected.length > 0) && !busy && !loading;
  const selectedHasDrive = item.materials.some((m) => m.type === 'drive' && selected.includes(m.key));
  const folderSuggestions = folders.filter((f) => f.subject_id === Number(subjectId) && f.folder_path.startsWith(`${root}/`));

  return <Modal open onClose={() => { if (!busy) onClose(); }} title="Import into DayOS" subtitle={`${course.name} → ${semesterName}`} maxWidth="max-w-2xl">
    <div className="space-y-5">
      <div className="rounded-lg border border-white/[0.07] bg-[#111115] p-3">
        <p className="text-sm font-semibold text-zinc-100">{item.title}</p>
        {item.dueDate && <p className="mt-1 font-mono text-[11px] text-amber-300">Due {item.dueDate} {item.dueTime}</p>}
      </div>
      {error && <p role="alert" className="rounded-lg border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</p>}
      <div>
        <label htmlFor="classroom-subject" className="mb-1.5 block text-xs text-zinc-400">Destination subject · {semesterName}</label>
        <select id="classroom-subject" value={subjectId} onChange={(e) => setSubjectId(e.target.value)} className={field} disabled={busy || loading}>
          <option value="">{loading ? 'Loading subjects…' : 'Choose a subject'}</option>
          {subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.code ? `${subject.code} · ` : ''}{subject.name}</option>)}
        </select>
        <button type="button" onClick={createSubject} disabled={busy || loading}
          className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-sky-300 hover:underline disabled:opacity-40">
          <Plus className="h-3 w-3" /> Create a subject named “{course.name}”
        </button>
      </div>
      <fieldset disabled={busy} className="space-y-2.5">
        <legend className="mb-2 text-xs font-semibold text-zinc-200">Choose what to import</legend>
        <label className="flex items-center gap-2 text-xs text-zinc-300"><input type="checkbox" checked={todo} onChange={(e) => setTodo(e.target.checked)} /> Add a to-do with the description and deadline</label>
        <label className="flex items-center gap-2 text-xs text-zinc-300"><input type="checkbox" checked={assignment} onChange={(e) => setAssignment(e.target.checked)} /> Add to the assignment tracker</label>
        <label className="flex items-center gap-2 text-xs text-zinc-300"><input type="checkbox" checked={includePost} onChange={(e) => setIncludePost(e.target.checked)} /> Save this post as a subject resource</label>
        <p className="text-[11px] leading-relaxed text-zinc-500">Imported tasks and assignments are local copies. Their progress is managed in DayOS; use Classroom to submit work.</p>
      </fieldset>
      {item.materials.length > 0 && <fieldset disabled={busy} className="space-y-2">
        <legend className="mb-2 text-xs font-semibold text-zinc-200">Attachments · select individual files or links</legend>
        {item.materials.map((material) => <label key={material.key} className="flex items-center gap-3 rounded-lg border border-white/[0.08] bg-[#111115] px-3 py-2.5">
          <input type="checkbox" checked={selected.includes(material.key)} onChange={(e) => setSelected((prev) => e.target.checked ? [...prev, material.key] : prev.filter((key) => key !== material.key))} />
          <span className="min-w-0 flex-1"><span className="block truncate text-xs text-zinc-200">{material.title}</span><span className="font-mono text-[10px] uppercase text-zinc-500">{material.type === 'drive' ? 'Google Drive file' : material.type}</span></span>
          <a href={material.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${material.title}`} className="text-zinc-400 hover:text-white"><ExternalLink className="h-3.5 w-3.5" /></a>
        </label>)}
      </fieldset>}
      {(includePost || selected.length > 0) && <div className="space-y-3 rounded-lg border border-white/[0.08] p-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label htmlFor="classroom-folder-root" className="mb-1 block text-[11px] text-zinc-400">Resource category</label>
            <select id="classroom-folder-root" value={root} disabled={busy} onChange={(e) => { setRoot(e.target.value); setSubfolder(''); }} className={field}>{ROOTS.map((name) => <option key={name}>{name}</option>)}</select></div>
          <div><label htmlFor="classroom-subfolder" className="mb-1 block text-[11px] text-zinc-400">Subfolder (optional)</label>
            <input id="classroom-subfolder" value={subfolder} disabled={busy} onChange={(e) => setSubfolder(e.target.value)} list="classroom-folders" placeholder="e.g. Unit 1" className={field} />
            <datalist id="classroom-folders">{folderSuggestions.map((f) => <option key={f.id} value={f.folder_path.slice(root.length + 1)} />)}</datalist></div>
        </div>
        {selectedHasDrive && <div>
          <label htmlFor="classroom-file-mode" className="mb-1 block text-[11px] text-zinc-400">Google Drive attachments</label>
          <select id="classroom-file-mode" value={fileMode} disabled={busy} onChange={(e) => setFileMode(e.target.value as 'links' | 'copy')} className={field}>
            <option value="links">Save links to the originals</option><option value="copy" disabled={!driveEnabled}>Copy files into DayOS{!driveEnabled ? ' · enable file imports first' : ''}</option>
          </select>
          <p className="mt-1 text-[11px] text-zinc-500">Copies: up to 25 MB each. Google Docs export as PDF, Slides as PPTX, Sheets as XLSX.</p>
        </div>}
      </div>}
      {result && <div role="status" className="space-y-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3 text-xs">
        <p className="flex items-start gap-2 text-emerald-300"><CheckCircle2 className="h-4 w-4 shrink-0" />
          Imported {result.created.files} resource(s), {result.created.todos} to-do(s), and {result.created.assignments} assignment(s). {result.skipped > 0 && `${result.skipped} already imported; kept existing copies.`}</p>
        {result.errors.map((entry, index) => <p key={index} className="text-amber-300">{entry.title}: {entry.message}</p>)}
        <div className="flex flex-wrap gap-3 text-zinc-300">
          {result.created.files > 0 && <button onClick={() => onNavigate('resources')} className="underline">Open Resources</button>}
          {result.created.todos > 0 && <button onClick={() => onNavigate('todos')} className="underline">Open To-Do</button>}
          {result.created.assignments > 0 && <button onClick={() => onNavigate('assignments')} className="underline">Open Assignments</button>}
        </div>
      </div>}
      <div className="flex items-center justify-between gap-3 border-t border-white/[0.08] pt-3">
        <button onClick={onClose} disabled={busy} className="text-xs text-zinc-400 hover:text-white disabled:opacity-40">{result ? 'Done' : 'Cancel'}</button>
        <button onClick={importSelected} disabled={!canImport} className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 disabled:opacity-40">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5" />}{busy ? 'Importing…' : result?.errors.length ? 'Retry selected imports' : 'Import selected'}
        </button>
      </div>
    </div>
  </Modal>;
}
