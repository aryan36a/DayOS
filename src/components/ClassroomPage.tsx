import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, BookOpen, Calendar, CheckSquare, ChevronDown, ExternalLink, FileDown, FileText, Link2, Loader2, LogOut, Megaphone, Pencil, RefreshCw, Search, ShieldCheck, Sparkles, User } from 'lucide-react';
import { api, formatTime12 } from '../lib/api';
import { CLASSROOM_API, type ClassroomCourse, type ClassroomItem, type ClassroomKind, type ClassroomStatus } from '../lib/classroom';
import { ClassroomImportModal } from './ClassroomImportModal';
import { Modal } from './Modal';
import type { PageKey, Subject, TimetableSlot } from '../types';

const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-white/25 disabled:cursor-not-allowed disabled:opacity-40';
const tabs: { key: ClassroomKind; label: string; icon: typeof BookOpen }[] = [
  { key: 'coursework', label: 'Assignments', icon: CheckSquare },
  { key: 'materials', label: 'Materials', icon: FileText },
  { key: 'announcements', label: 'Announcements', icon: Megaphone },
];
type Submission = { state: string; late: boolean; grade: number | null; url: string };

function ItemCard({ item, course, onImport }: { item: ClassroomItem; course: ClassroomCourse; onImport: (item: ClassroomItem, todo: boolean) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [submission, setSubmission] = useState<Submission | null | undefined>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  async function checkSubmission() {
    setChecking(true); setError('');
    try {
      const result = await api.get<{ submission: Submission | null }>(`${CLASSROOM_API}/courses/${encodeURIComponent(course.id)}/items/${encodeURIComponent(item.id)}/submission`);
      setSubmission(result.submission);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not read submission.'); }
    finally { setChecking(false); }
  }
  return <article className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 className="break-words text-sm font-semibold leading-relaxed text-zinc-100">{item.title}</h3>
        <div className="mt-1.5 flex flex-wrap gap-3 font-mono text-[10px] text-zinc-500">
          {item.updatedAt && <span>{new Date(item.updatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>}
          {item.dueDate && <span className="inline-flex items-center gap-1 text-amber-300"><Calendar className="h-3 w-3" />Due {item.dueDate} {formatTime12(item.dueTime)}</span>}
          {item.maxPoints !== null && <span>{item.maxPoints} points</span>}
        </div>
      </div>
      {item.url && <a href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${item.title} in Classroom`} className="shrink-0 rounded-lg p-1.5 text-zinc-500 hover:bg-white/5 hover:text-zinc-100"><ExternalLink className="h-4 w-4" /></a>}
    </div>
    {item.description && <div>
      <p className={`whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-400 ${expanded ? '' : 'line-clamp-3'}`}>{item.description}</p>
      {item.description.length > 180 && <button onClick={() => setExpanded(!expanded)} className="mt-1 text-[11px] text-sky-300 hover:underline">{expanded ? 'Show less' : 'Read full post'}</button>}
    </div>}
    {item.materials.length > 0 && <div className="flex flex-wrap gap-2">
      {item.materials.map((material) => {
        const isColabAttachment =
          material.type === 'drive' &&
          Boolean(material.driveId) &&
          (/\.ipynb$/i.test(material.title) || /colab\.research\.google\.com/i.test(material.url));
        const href = isColabAttachment
          ? `https://colab.research.google.com/drive/${encodeURIComponent(material.driveId!)}`
          : material.url;
        return <a key={material.key} href={href} target="_blank" rel="noopener noreferrer"
          className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#111115] px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-white/20">
          {material.type === 'drive' ? <FileText className={`h-3 w-3 shrink-0 ${isColabAttachment ? 'text-amber-300' : 'text-sky-300'}`} /> : <Link2 className="h-3 w-3 shrink-0 text-zinc-500" />}<span className="truncate">{material.title}</span>{isColabAttachment && <span className="font-mono text-[9px] text-amber-300">Colab</span>}
        </a>;
      })}
    </div>}
    {submission !== undefined && <p className="font-mono text-[11px] text-sky-300">{submission ? `${submission.state.replaceAll('_', ' ')}${submission.late ? ' · Late' : ''}${submission.grade !== null ? ` · Grade ${submission.grade}${item.maxPoints !== null ? `/${item.maxPoints}` : ''}` : ''}` : 'No submission recorded.'}</p>}
    {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
      <div className="flex flex-wrap gap-2">
        <button onClick={() => onImport(item, false)} className={button}><FileDown className="h-3.5 w-3.5" />Import selected…</button>
        <button onClick={() => onImport(item, true)} className="inline-flex items-center gap-1.5 px-2 py-2 text-xs text-sky-300 hover:underline"><CheckSquare className="h-3.5 w-3.5" />Add to-do</button>
      </div>
      {item.kind === 'coursework' && <button disabled={checking} onClick={checkSubmission} className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-white disabled:opacity-40">{checking && <Loader2 className="h-3 w-3 animate-spin" />}Check my submission</button>}
    </div>
  </article>;
}

export function ClassroomPage({ semesterId, semesterName, onDataChanged, onNavigate }: {
  semesterId: number; semesterName: string; onDataChanged: () => void; onNavigate: (page: PageKey) => void;
}) {
  const [status, setStatus] = useState<ClassroomStatus | null>(null);
  const [courses, setCourses] = useState<ClassroomCourse[]>([]);
  const [courseToken, setCourseToken] = useState('');
  const [courseId, setCourseId] = useState('');
  const [kind, setKind] = useState<ClassroomKind>('coursework');
  const [items, setItems] = useState<ClassroomItem[]>([]);
  const [itemToken, setItemToken] = useState('');
  const [search, setSearch] = useState('');
  const [courseSearch, setCourseSearch] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [coursesLoading, setCoursesLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [matching, setMatching] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [importTarget, setImportTarget] = useState<{ item: ClassroomItem; course: ClassroomCourse; todo: boolean } | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [editCourse, setEditCourse] = useState<ClassroomCourse | null>(null);
  const [editForm, setEditForm] = useState({ customName: '', faculty: '', subjectId: '', hostName: '' });
  const [savingEdit, setSavingEdit] = useState(false);
  const requestRef = useRef(0);
  const courseRequestRef = useRef(0);
  const course = courses.find((entry) => entry.id === courseId);

  const loadCourses = useCallback(async (pageToken = '') => {
    const requestId = ++courseRequestRef.current;
    setCoursesLoading(true); setError('');
    try {
      const data = await api.get<{ courses: ClassroomCourse[]; nextPageToken: string }>(`${CLASSROOM_API}/courses?semesterId=${semesterId}&pageToken=${encodeURIComponent(pageToken)}`);
      if (requestId !== courseRequestRef.current) return;
      setCourses((prev) => pageToken ? [...prev, ...data.courses.filter((entry) => !prev.some((p) => p.id === entry.id))] : data.courses);
      setCourseToken(data.nextPageToken);
      if (!pageToken) setCourseId((prev) => data.courses.some((entry) => entry.id === prev) ? prev : data.courses[0]?.id || '');
    } catch (e) { if (requestId === courseRequestRef.current) setError(e instanceof Error ? e.message : 'Could not load courses.'); }
    finally { if (requestId === courseRequestRef.current) setCoursesLoading(false); }
  }, [semesterId]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.get<Subject[]>(`/api/subjects?semesterId=${semesterId}`),
      api.get<TimetableSlot[]>(`/api/timetable?semesterId=${semesterId}`),
    ]).then(([subs, sl]) => {
      if (cancelled) return;
      setSubjects(subs);
      setSlots(sl);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [semesterId]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get('classroom');
    if (outcome) {
      const messages: Record<string, string> = {
        connected: 'Google Classroom connected. Choose a course to get started.',
        permissions: 'Classroom permissions were incomplete. Reconnect and approve all requested Classroom permissions.',
        denied: 'Google sign-in was cancelled or denied by your Google account policy.',
        invalid_state: 'This Google sign-in session expired or did not match this browser. Try connecting again.',
        error: 'DayOS could not complete the Google connection. Check server logs and OAuth configuration, then try again.',
      };
      setNotice(messages[outcome] || 'Google connection was not completed. Reconnect and approve the Classroom permissions.');
      const url = new URL(window.location.href); url.searchParams.delete('classroom');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    api.get<ClassroomStatus>(`${CLASSROOM_API}/status`).then((data) => {
      if (cancelled) return;
      setStatus(data);
      if (data.connected && data.configured) void loadCourses();
    }).catch((e: Error) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; courseRequestRef.current++; requestRef.current++; };
  }, [loadCourses]);

  const loadItems = useCallback(async (pageToken = '') => {
    const requestId = ++requestRef.current;
    if (!courseId) { setItems([]); setItemToken(''); setLoading(false); return; }
    setLoading(true); setError('');
    if (!pageToken) { setItems([]); setItemToken(''); }
    try {
      const data = await api.get<{ items: ClassroomItem[]; nextPageToken: string }>(`${CLASSROOM_API}/courses/${encodeURIComponent(courseId)}/items?kind=${kind}&pageToken=${encodeURIComponent(pageToken)}`);
      if (requestId !== requestRef.current) return;
      setItems((prev) => pageToken ? [...prev, ...data.items.filter((entry) => !prev.some((p) => p.id === entry.id))] : data.items);
      setItemToken(data.nextPageToken);
    } catch (e) { if (requestId === requestRef.current) setError(e instanceof Error ? e.message : 'Could not load Classroom content.'); }
    finally { if (requestId === requestRef.current) setLoading(false); }
  }, [courseId, kind]);
  useEffect(() => { void loadItems(); return () => { requestRef.current++; }; }, [loadItems]);

  async function connect(includeDrive = false, includeRosters = true) {
    setConnecting(true); setError('');
    try {
      const data = await api.post<{ url: string }>(`${CLASSROOM_API}/connect`, { includeDrive, includeRosters });
      window.location.assign(data.url);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not connect Google.'); setConnecting(false); }
  }
  async function autoMatchTimetable() {
    setMatching(true); setError(''); setNotice('');
    try {
      const data = await api.post<{ updated: number; courses: ClassroomCourse[] }>(`${CLASSROOM_API}/courses/auto-match`, { semesterId });
      setCourses(data.courses);
      setCourseToken('');
      setNotice(`Synced ${data.updated} Classroom course(s) with ${semesterName} timetable and hosts.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not match courses to timetable.'); }
    finally { setMatching(false); }
  }
  function openEditCourse(target: ClassroomCourse) {
    setEditCourse(target);
    setEditForm({
      customName: target.customName || target.name || '',
      faculty: target.faculty || '',
      subjectId: target.subjectId ? String(target.subjectId) : '',
      hostName: target.hostName || '',
    });
  }
  function pickSubjectInEdit(nextSubjectId: string) {
    const sub = subjects.find((s) => String(s.id) === nextSubjectId);
    if (!sub) {
      setEditForm((prev) => ({ ...prev, subjectId: '' }));
      return;
    }
    const subSlotInstructors = slots.filter((s) => s.subject_id === sub.id).map((s) => s.instructor).filter(Boolean);
    const hostClean = editForm.hostName.toLowerCase().replace(/\b(prof|dr|mr|ms|mrs)\.?\s+/g, '').trim();
    const hostMatched = hostClean
      ? [...subSlotInstructors, sub.instructor].find((inst) => inst && inst.toLowerCase().includes(hostClean))
      : '';
    setEditForm((prev) => ({
      ...prev,
      subjectId: nextSubjectId,
      customName: sub.name,
      faculty: hostMatched || sub.instructor || prev.faculty,
    }));
  }
  async function saveCourseEdit() {
    if (!editCourse) return;
    setSavingEdit(true); setError('');
    try {
      await api.patch(`${CLASSROOM_API}/courses/${encodeURIComponent(editCourse.id)}`, {
        customName: editForm.customName.trim(),
        faculty: editForm.faculty.trim(),
        subjectId: editForm.subjectId ? Number(editForm.subjectId) : null,
        hostName: editForm.hostName.trim(),
        rawName: editCourse.rawName || editCourse.name,
      });
      setEditCourse(null);
      await loadCourses();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save Classroom course details.'); }
    finally { setSavingEdit(false); }
  }
  async function disconnect() {
    setConnecting(true); setError('');
    try {
      const response = await api.post<{ revoked: boolean }>(`${CLASSROOM_API}/disconnect`);
      courseRequestRef.current++; requestRef.current++;
      setStatus((prev) => prev ? { ...prev, connected: false, email: '', driveEnabled: false, rostersEnabled: false } : prev);
      setCourses([]); setCourseId(''); setItems([]); setDisconnectOpen(false);
      setNotice(response.revoked ? 'Google disconnected. Your imported resources and tasks are still in DayOS.' : 'Disconnected from DayOS. Google could not confirm permission revocation; you can remove DayOS access in your Google account.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not disconnect.'); }
    finally { setConnecting(false); }
  }
  const visibleCourses = courses.filter((entry) => `${entry.name} ${entry.rawName || ''} ${entry.section} ${entry.faculty || ''} ${entry.hostName || ''} ${entry.subjectCode || ''}`.toLowerCase().includes(courseSearch.toLowerCase()));
  const visibleItems = items.filter((item) => `${item.title} ${item.description} ${item.materials.map((m) => m.title).join(' ')}`.toLowerCase().includes(search.toLowerCase()));

  return <div className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
      <div className="flex items-start gap-3"><span className="rounded-lg border border-sky-400/20 bg-sky-500/10 p-2.5 text-sky-300"><BookOpen className="h-5 w-5" /></span>
        <div><h1 className="text-base font-semibold tracking-tight text-zinc-100">Google Classroom</h1><p className="mt-1 max-w-lg text-xs leading-relaxed text-zinc-500">Your courses, classwork and materials. Bring only what you need into {semesterName}.</p>
          {status?.connected && <p className="mt-2 inline-flex items-center gap-1.5 font-mono text-[10px] text-emerald-300"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />{status.email}</p>}
        </div>
      </div>
      {status?.connected && status.configured && <div className="flex flex-wrap gap-2">
        <button className={button} disabled={connecting || coursesLoading || loading || matching} onClick={() => { void loadCourses(); void loadItems(); }}><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
        <button className={button} disabled={connecting || coursesLoading || matching} onClick={autoMatchTimetable}>{matching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}Match timetable</button>
        <button className={button} disabled={connecting} onClick={() => connect(!status.driveEnabled ? true : status.driveEnabled, true)}>{!status.driveEnabled ? 'Enable file imports' : !status.rostersEnabled ? 'Enable host detection' : 'Reconnect Google'}</button>
        <button className={button} disabled={connecting} onClick={() => setDisconnectOpen(true)}><LogOut className="h-3.5 w-3.5" />Disconnect</button>
      </div>}
    </div>
    {error && <div role="alert" className="flex gap-2 rounded-lg border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-rose-300"><AlertCircle className="h-4 w-4 shrink-0" />{error}</div>}
    {notice && <p role="status" className="rounded-lg border border-sky-500/20 bg-sky-500/5 p-3 text-xs text-sky-200">{notice}</p>}
    {!status && !error && <p className="py-12 text-center font-mono text-xs text-zinc-500">Checking your Google connection…</p>}
    {status && (!status.connected || !status.configured) && <section className="mx-auto max-w-2xl rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-6 sm:p-8">
      <h2 className="text-lg font-semibold text-zinc-100">Classroom, inside your daily workspace.</h2>
      <p className="mt-2 text-sm leading-relaxed text-zinc-400">Browse assignments, announcements and shared materials. Select a post, choose files or a to-do, then pick the DayOS subject and resource folder.</p>
      <div className="my-6 grid gap-3 sm:grid-cols-3">{['Browse your courses', 'Choose what to import', 'Organize by subject'].map((text, index) => <div key={text} className="rounded-lg border border-white/[0.07] bg-[#111115] p-3"><span className="font-mono text-[10px] text-sky-300">0{index + 1}</span><p className="mt-1 text-xs text-zinc-300">{text}</p></div>)}</div>
      {!status.configured ? <div className="rounded-lg border border-amber-400/20 bg-amber-500/5 p-4"><p className="text-xs font-medium text-amber-200">Google connection setup is pending</p><p className="mt-1 text-xs leading-relaxed text-zinc-400">The DayOS server needs its Google OAuth configuration before accounts can connect. Your current DayOS data is ready to receive imports.</p></div>
        : <button onClick={() => connect(false, true)} disabled={connecting} className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2.5 text-xs font-semibold text-zinc-950 disabled:opacity-40">{connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}Connect Google Classroom<ArrowRight className="h-3.5 w-3.5" /></button>}
      <p className="mt-4 flex items-start gap-2 text-[11px] leading-relaxed text-zinc-500"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />Classroom access is read-only. Copying Drive attachments uses a separate, optional Google Drive permission.</p>
    </section>}
    {status?.connected && status.configured && <div className="grid min-w-0 gap-4 lg:grid-cols-12">
      <aside className="min-w-0 space-y-3 lg:col-span-3">
        <div className="relative"><Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-600" /><input aria-label="Search courses" value={courseSearch} onChange={(e) => setCourseSearch(e.target.value)} placeholder="Find a course…" className="w-full rounded-lg border border-white/[0.08] bg-[#0b0b0e] py-2 pl-9 pr-3 text-xs outline-none focus:border-white/25" /></div>
        <div className="no-scrollbar flex gap-2 overflow-x-auto lg:max-h-[70vh] lg:flex-col lg:overflow-y-auto">{visibleCourses.map((entry) => <button key={entry.id} onClick={() => { setCourseId(entry.id); setSearch(''); }} className={`min-w-[190px] rounded-lg border p-3 text-left transition lg:min-w-0 ${courseId === entry.id ? 'border-sky-400/30 bg-sky-500/[0.08]' : 'border-white/[0.07] bg-[#0b0b0e] hover:border-white/20'}`}>
          <div className="flex items-start justify-between gap-2">
            <p className={`text-xs font-semibold leading-snug ${courseId === entry.id ? 'text-sky-100' : 'text-zinc-300'}`}>{entry.name}</p>
            {entry.subjectCode && <span className="shrink-0 rounded border border-white/[0.08] bg-[#111115] px-1.5 py-0.5 font-mono text-[9px] text-sky-300">{entry.subjectCode}</span>}
          </div>
          {entry.faculty && <p className="mt-1 flex items-center gap-1 truncate text-[11px] text-zinc-400"><User className="h-3 w-3 shrink-0 text-zinc-500" /><span className="truncate">{entry.faculty}</span></p>}
          <p className="mt-1 truncate text-[10px] text-zinc-500">{entry.section || (entry.renamed && entry.rawName ? entry.rawName : 'Google Classroom')}{entry.state === 'ARCHIVED' ? ' · Archived' : ''}</p>
        </button>)}</div>
        {coursesLoading && <p className="text-xs text-zinc-500">Loading courses…</p>}
        {!coursesLoading && !courses.length && <p className="p-3 text-xs text-zinc-500">No enrolled courses found for this Google account.</p>}
        {courseToken && <button className={`${button} w-full`} disabled={coursesLoading} onClick={() => loadCourses(courseToken)}>More courses<ChevronDown className="h-3.5 w-3.5" /></button>}
      </aside>
      <section className="min-w-0 space-y-4 lg:col-span-9">
        {course && <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {course.subjectCode && <span className="rounded border border-sky-400/25 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">{course.subjectCode}</span>}
                <h2 className="text-sm font-semibold text-zinc-100">{course.name}</h2>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
                {course.faculty && <span className="inline-flex items-center gap-1 text-zinc-300"><User className="h-3.5 w-3.5 text-sky-300" />{course.faculty}</span>}
                {course.hostName && <span className="font-mono text-[11px] text-zinc-500">Host: {course.hostName}</span>}
                {course.section && <span className="text-zinc-500">{course.section}</span>}
                {course.renamed && course.rawName && <span className="text-[11px] text-zinc-500">Classroom title: {course.rawName}</span>}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <button type="button" onClick={() => openEditCourse(course)} className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-white/25 hover:text-white"><Pencil className="h-3 w-3" />Edit name &amp; faculty</button>
              {course.url && <a href={course.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white">Open Classroom<ExternalLink className="h-3 w-3" /></a>}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
            <div className="flex flex-wrap gap-1">{tabs.map((tab) => <button key={tab.key} onClick={() => { setKind(tab.key); setSearch(''); }} className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[11px] font-medium ${kind === tab.key ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-500 hover:text-zinc-200'}`}><tab.icon className="h-3.5 w-3.5" />{tab.label}</button>)}</div>
            <input aria-label="Search loaded Classroom posts" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search loaded posts…" className="w-full rounded-lg border border-white/[0.08] bg-[#111115] px-3 py-2 text-xs outline-none focus:border-white/25 sm:w-52" />
          </div>
          {visibleItems.map((item) => <ItemCard key={`${course.id}:${kind}:${item.id}`} item={item} course={course} onImport={(selected, todo) => setImportTarget({ item: selected, course, todo })} />)}
          {loading && <p className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" />Loading Classroom…</p>}
          {!loading && !visibleItems.length && !error && <div className="rounded-xl border border-dashed border-white/[0.1] py-12 text-center text-xs text-zinc-500">{search ? 'No matching posts in the loaded results.' : 'No published posts in this view yet.'}</div>}
          {itemToken && <button onClick={() => loadItems(itemToken)} disabled={loading} className={`${button} w-full`}>Load more posts<ChevronDown className="h-3.5 w-3.5" /></button>}
        </>}
      </section>
    </div>}
    {importTarget && <ClassroomImportModal key={`${semesterId}:${importTarget.course.id}:${importTarget.item.kind}:${importTarget.item.id}`} item={importTarget.item} course={importTarget.course}
      semesterId={semesterId} semesterName={semesterName} driveEnabled={Boolean(status?.driveEnabled)} initialTodo={importTarget.todo}
      onClose={() => setImportTarget(null)} onImported={onDataChanged} onNavigate={onNavigate} />}
    <Modal open={Boolean(editCourse)} onClose={() => { if (!savingEdit) setEditCourse(null); }} title="Rename course & assign faculty" subtitle={editCourse?.rawName || editCourse?.name || ''}>
      {editCourse && <div className="space-y-4">
        <div>
          <label htmlFor="classroom-edit-subject" className="mb-1.5 block text-xs text-zinc-400">Linked DayOS subject ({semesterName})</label>
          <select id="classroom-edit-subject" value={editForm.subjectId} disabled={savingEdit} onChange={(e) => pickSubjectInEdit(e.target.value)}
            className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100 outline-none focus:border-white/30">
            <option value="">Not linked</option>
            {subjects.map((s) => <option key={s.id} value={s.id}>{s.code ? `${s.code} · ` : ''}{s.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="classroom-edit-name" className="mb-1.5 block text-xs text-zinc-400">Course name in DayOS</label>
          <input id="classroom-edit-name" value={editForm.customName} disabled={savingEdit} onChange={(e) => setEditForm((prev) => ({ ...prev, customName: e.target.value }))}
            placeholder={editCourse.rawName || 'Subject name'} className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100 outline-none focus:border-white/30" />
        </div>
        <div>
          <label htmlFor="classroom-edit-faculty" className="mb-1.5 block text-xs text-zinc-400">Assigned faculty</label>
          <input id="classroom-edit-faculty" value={editForm.faculty} disabled={savingEdit} onChange={(e) => setEditForm((prev) => ({ ...prev, faculty: e.target.value }))}
            placeholder="e.g. Prof. Shital Wadaganve" className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100 outline-none focus:border-white/30" />
          {editForm.subjectId && (() => {
            const subId = Number(editForm.subjectId);
            const sub = subjects.find((s) => s.id === subId);
            const candidates = Array.from(new Set([
              ...slots.filter((s) => s.subject_id === subId).map((s) => s.instructor),
              ...(sub?.instructor ? sub.instructor.split('/').map((v) => v.trim()) : []),
            ].filter(Boolean)));
            if (!candidates.length) return null;
            return <div className="mt-2 flex flex-wrap gap-1.5">
              {candidates.map((inst) => <button key={inst} type="button" onClick={() => setEditForm((prev) => ({ ...prev, faculty: inst }))}
                className={`rounded-md border px-2 py-1 text-[11px] transition ${editForm.faculty === inst ? 'border-sky-400/40 bg-sky-500/15 text-sky-200' : 'border-white/[0.08] bg-[#111115] text-zinc-400 hover:text-zinc-200'}`}>{inst}</button>)}
            </div>;
          })()}
        </div>
        <div>
          <label htmlFor="classroom-edit-host" className="mb-1.5 block text-xs text-zinc-400">Classroom host (teacher)</label>
          <input id="classroom-edit-host" value={editForm.hostName} disabled={savingEdit} onChange={(e) => setEditForm((prev) => ({ ...prev, hostName: e.target.value }))}
            placeholder="e.g. Shital Wadaganve" className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100 outline-none focus:border-white/30" />
        </div>
        <div className="flex justify-end gap-2 border-t border-white/[0.08] pt-3">
          <button type="button" className={button} disabled={savingEdit} onClick={() => setEditCourse(null)}>Cancel</button>
          <button type="button" disabled={savingEdit} onClick={saveCourseEdit} className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 disabled:opacity-40">{savingEdit ? 'Saving…' : 'Save'}</button>
        </div>
      </div>}
    </Modal>
    <Modal open={disconnectOpen} onClose={() => { if (!connecting) setDisconnectOpen(false); }} title="Disconnect Google Classroom?">
      <p className="text-xs leading-relaxed text-zinc-400">DayOS will remove this Google connection and ask Google to revoke its permission. Your imported files, links, assignments and to-dos stay in DayOS.</p>
      <div className="mt-5 flex justify-end gap-2"><button className={button} disabled={connecting} onClick={() => setDisconnectOpen(false)}>Cancel</button><button className={button} disabled={connecting} onClick={disconnect}>{connecting ? 'Disconnecting…' : 'Disconnect'}</button></div>
    </Modal>
  </div>;
}
