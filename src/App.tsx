import { useCallback, useEffect, useState } from 'react';
import { api } from './lib/api';
import { AuthGate } from './components/AuthGate';
import { Layout } from './components/Layout';
import { OverviewPage } from './components/OverviewPage';
import { CollegePage } from './components/CollegePage';
import { AssignmentsPage } from './components/AssignmentsPage';
import { ExamsPage } from './components/ExamsPage';
import { SleepPage } from './components/SleepPage';
import { TodosPage } from './components/TodosPage';
import { GoalsPage } from './components/GoalsPage';
import { ExpensesPage } from './components/ExpensesPage';
import { SemestersPage } from './components/SemestersPage';
import { SettingsPage } from './components/SettingsPage';
import { AdminPage } from './components/AdminPage';
import { TimetableUploadModal } from './components/TimetableUploadModal';
import type { AppSettings, AuthStatus, PageKey, SemestersResponse } from './types';

export function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [page, setPage] = useState<PageKey>('overview');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [semestersData, setSemestersData] = useState<SemestersResponse | null>(null);
  const [selectedSemesterId, setSelectedSemesterId] = useState<number>(1);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const checkAuth = useCallback(async () => {
    const status = await api.get<AuthStatus>('/api/auth/status');
    setAuth(status);
  }, []);

  const loadWorkspace = useCallback(async () => {
    const [s, sems] = await Promise.all([
      api.get<AppSettings>('/api/settings'),
      api.get<SemestersResponse>('/api/semesters'),
    ]);
    setSettings(s);
    setSemestersData(sems);
    setSelectedSemesterId((prev) =>
      sems.semesters.some((x) => x.id === prev) ? prev : s.activeSemester || 1
    );
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (auth?.authenticated) {
      loadWorkspace();
    } else {
      setSettings(null);
      setSemestersData(null);
      setPage('overview');
    }
  }, [auth?.authenticated, loadWorkspace]);

  const bumpRefresh = useCallback(() => {
    setRefreshSignal((n) => n + 1);
    checkAuth();
    loadWorkspace();
  }, [checkAuth, loadWorkspace]);

  async function handleLogout() {
    await api.post('/api/auth/logout');
    setAuth({ authenticated: false, setupRequired: false, authDisabled: false, user: null });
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
        onAuthenticated={async () => {
          await checkAuth();
          await loadWorkspace();
        }}
      />
    );
  }

  if (!settings || !semestersData) {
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
        onNavigate={setPage}
        settings={settings}
        currentUser={auth.user}
        pendingApprovalsCount={auth.pendingApprovalsCount || 0}
        semesters={semestersData.semesters}
        selectedSemesterId={selectedSemesterId}
        onSelectSemester={setSelectedSemesterId}
        onOpenTimetableUpload={() => setUploadOpen(true)}
        onLogout={handleLogout}
        authDisabled={auth.authDisabled}
      >
        {page === 'overview' && (
          <OverviewPage
            settings={settings}
            semesterId={selectedSemesterId}
            semestersData={semestersData}
            onNavigate={setPage}
            onOpenUpload={() => setUploadOpen(true)}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}

        {page === 'college' && (
          <CollegePage
            semesterId={selectedSemesterId}
            semesterName={selectedSemName}
            settings={settings}
            onOpenUpload={() => setUploadOpen(true)}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}

        {page === 'assignments' && (
          <AssignmentsPage
            semesterId={selectedSemesterId}
            semesterName={selectedSemName}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}

        {page === 'exams' && (
          <ExamsPage
            semesterId={selectedSemesterId}
            semesterName={selectedSemName}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}

        {page === 'sleep' && (
          <SleepPage
            semesterId={selectedSemesterId}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}

        {page === 'todos' && (
          <TodosPage
            semesterId={selectedSemesterId}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}

        {page === 'goals' && (
          <GoalsPage
            semesters={semestersData.semesters}
            activeSemester={settings.activeSemester}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}

        {page === 'expenses' && (
          <ExpensesPage
            settings={settings}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}

        {page === 'semesters' && (
          <SemestersPage
            data={semestersData}
            onRefresh={bumpRefresh}
            onOpenSemesterTimetable={(id) => {
              setSelectedSemesterId(id);
              setPage('college');
            }}
          />
        )}

        {page === 'settings' && (
          <SettingsPage
            settings={settings}
            currentUser={auth.user}
            onUpdated={bumpRefresh}
            onLoggedOutAll={handleLogout}
            authDisabled={auth.authDisabled}
          />
        )}

        {page === 'admin' && auth.user?.role === 'admin' && (
          <AdminPage
            currentUserId={auth.user.id}
            refreshSignal={refreshSignal}
            onDataChanged={bumpRefresh}
          />
        )}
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
