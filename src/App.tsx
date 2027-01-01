import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './lib/api';
import { COLAB_API, type ColabHeartbeatResponse, type ColabStatus } from './lib/colab';
import {
  flushUsageTracker,
  resetUsageSessionKey,
  setUsageTrackingEnabled,
  trackUsagePage,
} from './lib/usageTracker';
import { AuthGate } from './components/AuthGate';
import { Layout } from './components/Layout';
import { OverviewPage } from './components/OverviewPage';
import { CollegePage } from './components/CollegePage';
import { AssignmentsPage } from './components/AssignmentsPage';
import { ResourcesPage } from './components/ResourcesPage';
import { ClassroomPage } from './components/ClassroomPage';
import { ColabPage } from './components/ColabPage';
import { SpotifyPage } from './components/SpotifyPage';
import { ExamsPage } from './components/ExamsPage';
import { SleepPage } from './components/SleepPage';
import { TodosPage } from './components/TodosPage';
import { GoalsPage } from './components/GoalsPage';
import { ExpensesPage } from './components/ExpensesPage';
import { SemestersPage } from './components/SemestersPage';
import { SettingsPage } from './components/SettingsPage';
import { AdminPage } from './components/AdminPage';
import { TimetableUploadModal } from './components/TimetableUploadModal';
import type {
  AdminUserRecord,
  AppSettings,
  AuthStatus,
  BootstrapResponse,
  PageKey,
  SemestersResponse,
} from './types';

const VALID_PAGES = new Set<PageKey>([
  'overview',
  'college',
  'assignments',
  'resources',
  'classroom',
  'colab',
  'spotify',
  'exams',
  'sleep',
  'todos',
  'goals',
  'expenses',
  'semesters',
  'settings',
  'admin',
]);

function readInitialPageFromUrl(): PageKey {
  const qs = new URLSearchParams(window.location.search);
  if (qs.has('colab')) return 'colab';
  if (qs.has('spotify')) return 'spotify';
  if (qs.has('classroom')) return 'classroom';
  const requested = qs.get('page') as PageKey | null;
  if (requested && VALID_PAGES.has(requested)) return requested;
  return 'overview';
}

function buildPageUrl(target: PageKey): string {
  const url = new URL(window.location.href);
  url.searchParams.delete('colab');
  url.searchParams.delete('spotify');
  url.searchParams.delete('classroom');
  if (target === 'overview') {
    url.searchParams.delete('page');
  } else {
    url.searchParams.set('page', target);
  }
  const qs = url.searchParams.toString();
  return `${url.pathname}${qs ? `?${qs}` : ''}${url.hash}`;
}

export function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [page, setPage] = useState<PageKey>(readInitialPageFromUrl);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [semestersData, setSemestersData] = useState<SemestersResponse | null>(null);
  const [selectedSemesterId, setSelectedSemesterId] = useState<number | null>(null);
  const lastActiveSemesterRef = useRef<number | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [adminUsers, setAdminUsers] = useState<AdminUserRecord[]>([]);

  const applyWorkspace = useCallback((s: AppSettings, sems: SemestersResponse) => {
    const activeSem = sems.semesters.some((x) => x.id === s.activeSemester)
      ? s.activeSemester
      : sems.semesters.find((x) => x.isCurrent)?.id ?? sems.semesters[0]?.id ?? 1;
    const activeChanged =
      lastActiveSemesterRef.current !== null && lastActiveSemesterRef.current !== activeSem;
    lastActiveSemesterRef.current = activeSem;

    setSettings(s);
    setSemestersData(sems);
    setSelectedSemesterId((prev) => {
      if (prev === null || activeChanged) return activeSem;
      return sems.semesters.some((x) => x.id === prev) ? prev : activeSem;
    });
  }, []);

  const navigateToPage = useCallback((nextPage: PageKey, { replace = false } = {}) => {
    setPage(nextPage);
    const nextUrl = buildPageUrl(nextPage);
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
      if (replace) {
        window.history.replaceState({}, '', nextUrl);
      } else {
        window.history.pushState({}, '', nextUrl);
      }
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setPage(readInitialPageFromUrl());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const bootstrap = useCallback(async () => {
    const data = await api.get<BootstrapResponse>('/api/bootstrap');
    setAuth(data.auth);
    if (data.auth.authenticated && data.settings && data.semesters) {
      applyWorkspace(data.settings, data.semesters);
      const actorRole = (data.auth.actor ?? data.auth.user)?.role;
      const requested = readInitialPageFromUrl();
      if (requested === 'admin' && actorRole !== 'admin') {
        navigateToPage('overview', { replace: true });
      }
    } else {
      setSettings(null);
      setSemestersData(null);
      setSelectedSemesterId(null);
      lastActiveSemesterRef.current = null;
    }
  }, [applyWorkspace, navigateToPage]);

  const checkAuth = useCallback(async () => {
    const status = await api.get<AuthStatus>('/api/auth/status');
    setAuth(status);
  }, []);

  const loadWorkspace = useCallback(async () => {
    const [s, sems] = await Promise.all([
      api.get<AppSettings>('/api/settings'),
      api.get<SemestersResponse>('/api/semesters'),
    ]);
    applyWorkspace(s, sems);
  }, [applyWorkspace]);

  const actorUser = auth?.actor ?? auth?.user ?? null;
  const isAdminActor = actorUser?.role === 'admin';
  const isImpersonating = Boolean(auth?.impersonating?.active);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    setUsageTrackingEnabled(Boolean(auth?.authenticated && !isImpersonating), page);
  }, [auth?.authenticated, isImpersonating]);

  useEffect(() => {
    trackUsagePage(page);
  }, [page]);

  // Keep Google Colab online presence alive while authenticated so the server
  // only auto-stops active VMs after 10+ minutes offline.
  useEffect(() => {
    if (!auth?.authenticated || isImpersonating) return;
    let cancelled = false;
    let colabLinked = false;
    let heartbeatInFlight = false;

    const sendHeartbeat = async () => {
      if (cancelled || !colabLinked || heartbeatInFlight) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      heartbeatInFlight = true;
      try {
        const res = await api.post<ColabHeartbeatResponse>(`${COLAB_API}/heartbeat`);
        if (!cancelled) {
          window.dispatchEvent(new CustomEvent('dayos:colab-status-sync', { detail: res }));
        }
      } catch {
        // Ignore transient offline/network errors; missed heartbeats trigger offline auto-stop
      } finally {
        heartbeatInFlight = false;
      }
    };

    const refreshColabLink = async () => {
      try {
        const st = await api.get<ColabStatus>(`${COLAB_API}/status`);
        if (cancelled) return;
        colabLinked = Boolean(st.configured && st.connected);
        if (colabLinked) {
          await sendHeartbeat();
        }
      } catch {
        // Ignore transient check errors
      }
    };

    void refreshColabLink();
    const timer = window.setInterval(() => {
      void sendHeartbeat();
    }, 60_000);
    const onOnline = () => {
      void sendHeartbeat();
    };
    const onColabChanged = () => {
      void refreshColabLink();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('dayos:colab-changed', onColabChanged);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('dayos:colab-changed', onColabChanged);
    };
  }, [auth?.authenticated, isImpersonating]);

  useEffect(() => {
    if (!isAdminActor || !isImpersonating) return;
    api
      .get<AdminUserRecord[]>('/api/admin/users')
      .then(setAdminUsers)
      .catch(() => {});
  }, [isAdminActor, isImpersonating, refreshSignal]);

  const refreshWorkspaceOnly = useCallback(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const noopChanged = useCallback(() => {}, []);

  const bumpRefresh = useCallback(() => {
    setRefreshSignal((n) => n + 1);
    checkAuth();
    loadWorkspace();
  }, [checkAuth, loadWorkspace]);

  async function handleImpersonateUser(targetUserId: number, readOnly = true) {
    await flushUsageTracker();
    setUsageTrackingEnabled(false, page);
    await api.post('/api/admin/impersonate', { userId: targetUserId, readOnly });
    lastActiveSemesterRef.current = null;
    setSelectedSemesterId(null);
    await bootstrap();
    navigateToPage('overview', { replace: true });
  }

  async function handleToggleImpersonateReadOnly(readOnly: boolean) {
    await api.patch('/api/admin/impersonate', { readOnly });
    await checkAuth();
  }

  async function handleExitImpersonation() {
    await api.post('/api/admin/impersonate/stop');
    lastActiveSemesterRef.current = null;
    setSelectedSemesterId(null);
    await bootstrap();
    navigateToPage('admin', { replace: true });
  }

  async function handleLogout() {
    await flushUsageTracker({ ended: true });
    setUsageTrackingEnabled(false, 'overview');
    resetUsageSessionKey();
    await api.post('/api/auth/logout');
    setAuth({ authenticated: false, setupRequired: false, authDisabled: false, user: null });
    setSettings(null);
    setSemestersData(null);
    setSelectedSemesterId(null);
    lastActiveSemesterRef.current = null;
    navigateToPage('overview', { replace: true });
  }

  if (!auth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#050506] font-mono text-xs text-zinc-500">
        Loading DayOS...
      </div>
    );
  }

  if (!auth.authenticated) {
    return (
      <AuthGate
        setupRequired={auth.setupRequired}
        onAuthenticated={bootstrap}
      />
    );
  }

  if (!settings || !semestersData || selectedSemesterId === null) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#050506] font-mono text-xs text-zinc-500">
        Loading workspace...
      </div>
    );
  }

  const selectedSemObj = semestersData.semesters.find((s) => s.id === selectedSemesterId);
  const selectedSemName = selectedSemObj?.name || `Semester ${selectedSemesterId}`;

  return (
    <>
      <Layout
        page={page}
        onNavigate={navigateToPage}
        settings={settings}
        currentUser={auth.user}
        actorUser={actorUser}
        impersonating={auth.impersonating || null}
        adminUsers={adminUsers}
        onImpersonateUser={handleImpersonateUser}
        onToggleImpersonateReadOnly={handleToggleImpersonateReadOnly}
        onExitImpersonation={handleExitImpersonation}
        pendingApprovalsCount={auth.pendingApprovalsCount || 0}
        semesters={semestersData.semesters}
        selectedSemesterId={selectedSemesterId}
        onSelectSemester={setSelectedSemesterId}
        onOpenTimetableUpload={() => setUploadOpen(true)}
        onLogout={handleLogout}
        authDisabled={auth.authDisabled}
      >
        <div
          key={auth.user?.id ?? 0}
          className={
            page === 'spotify' ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : undefined
          }
        >
        {page === 'overview' && (
          <OverviewPage
            settings={settings}
            semesterId={selectedSemesterId}
            semestersData={semestersData}
            onNavigate={navigateToPage}
            onOpenUpload={() => setUploadOpen(true)}
            refreshSignal={refreshSignal}
            onDataChanged={refreshWorkspaceOnly}
          />
        )}

        {page === 'college' && (
          <CollegePage
            semesterId={selectedSemesterId}
            semesterName={selectedSemName}
            settings={settings}
            onOpenUpload={() => setUploadOpen(true)}
            refreshSignal={refreshSignal}
            onDataChanged={refreshWorkspaceOnly}
          />
        )}

        {page === 'assignments' && (
          <AssignmentsPage
            semesterId={selectedSemesterId}
            semesterName={selectedSemName}
            refreshSignal={refreshSignal}
            onDataChanged={noopChanged}
          />
        )}

        {page === 'resources' && (
          <ResourcesPage
            semesterId={selectedSemesterId}
            semesterName={selectedSemName}
            refreshSignal={refreshSignal}
            onDataChanged={noopChanged}
          />
        )}

        {page === 'exams' && (
          <ExamsPage
            semesterId={selectedSemesterId}
            semesterName={selectedSemName}
            refreshSignal={refreshSignal}
            onDataChanged={noopChanged}
          />
        )}

        {page === 'classroom' && (
          <ClassroomPage semesterId={selectedSemesterId} semesterName={selectedSemName}
            onDataChanged={refreshWorkspaceOnly} onNavigate={navigateToPage} />
        )}

        {page === 'colab' && (
          <ColabPage
            semesterId={selectedSemesterId}
            semesterName={selectedSemName}
            onDataChanged={refreshWorkspaceOnly}
          />
        )}

        {page === 'spotify' && <SpotifyPage />}

        {page === 'sleep' && (
          <SleepPage
            semesterId={selectedSemesterId}
            refreshSignal={refreshSignal}
            onDataChanged={noopChanged}
          />
        )}

        {page === 'todos' && (
          <TodosPage
            semesterId={selectedSemesterId}
            refreshSignal={refreshSignal}
            onDataChanged={noopChanged}
          />
        )}

        {page === 'goals' && (
          <GoalsPage
            semesters={semestersData.semesters}
            activeSemester={settings.activeSemester}
            refreshSignal={refreshSignal}
            onDataChanged={noopChanged}
          />
        )}

        {page === 'expenses' && (
          <ExpensesPage
            settings={settings}
            refreshSignal={refreshSignal}
            onDataChanged={noopChanged}
          />
        )}

        {page === 'semesters' && (
          <SemestersPage
            data={semestersData}
            onRefresh={bumpRefresh}
            onOpenSemesterTimetable={(id) => {
              setSelectedSemesterId(id);
              navigateToPage('college');
            }}
          />
        )}

        {page === 'settings' && (
          <SettingsPage
            settings={settings}
            currentUser={auth.user}
            impersonating={auth.impersonating || null}
            onUpdated={bumpRefresh}
            onLoggedOutAll={handleLogout}
            authDisabled={auth.authDisabled}
          />
        )}

        {page === 'admin' && isAdminActor && (
          <AdminPage
            currentUserId={actorUser?.id ?? auth.user?.id ?? 0}
            impersonating={auth.impersonating || null}
            onImpersonateUser={handleImpersonateUser}
            onExitImpersonation={handleExitImpersonation}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}
        </div>
      </Layout>

      <TimetableUploadModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        semesterId={selectedSemesterId}
        semesterName={selectedSemName}
        onImported={bumpRefresh}
      />
    </>
  );
}

export default App;
