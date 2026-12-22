import React, { useState } from 'react';
import {
  LayoutDashboard,
  GraduationCap,
  FolderOpen,
  Library,
  FileCheck2,
  Moon,
  CheckSquare,
  Target,
  Wallet,
  Layers,
  Settings,
  ShieldCheck,
  LogOut,
  Upload,
  Menu,
  X,
} from 'lucide-react';
import type { AppSettings, AuthUser, PageKey, Semester } from '../types';

interface LayoutProps {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  settings: AppSettings;
  currentUser: AuthUser | null;
  pendingApprovalsCount?: number;
  semesters: Semester[];
  selectedSemesterId: number;
  onSelectSemester: (id: number) => void;
  onOpenTimetableUpload: () => void;
  onLogout: () => void;
  authDisabled: boolean;
  children: React.ReactNode;
}

const NAV_ITEMS: { key: PageKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: 'overview', label: 'Today', icon: LayoutDashboard },
  { key: 'college', label: 'Classes', icon: GraduationCap },
  { key: 'assignments', label: 'Assignments', icon: FolderOpen },
  { key: 'resources', label: 'Resources', icon: Library },
  { key: 'exams', label: 'Exams & Marks', icon: FileCheck2 },
  { key: 'sleep', label: 'Sleep', icon: Moon },
  { key: 'todos', label: 'To-Do', icon: CheckSquare },
  { key: 'goals', label: 'Goals', icon: Target },
  { key: 'expenses', label: 'Expenses', icon: Wallet },
  { key: 'semesters', label: 'Semesters', icon: Layers },
  { key: 'settings', label: 'Settings', icon: Settings },
];

export function Layout({
  page,
  onNavigate,
  settings,
  currentUser,
  pendingApprovalsCount = 0,
  semesters,
  selectedSemesterId,
  onSelectSemester,
  onOpenTimetableUpload,
  onLogout,
  authDisabled,
  children,
}: LayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems =
    currentUser?.role === 'admin'
      ? [...NAV_ITEMS, { key: 'admin' as PageKey, label: 'Admin', icon: ShieldCheck }]
      : NAV_ITEMS;

  const primaryMobileKeys: PageKey[] = ['overview', 'college', 'todos', 'expenses'];
  const primaryMobileItems = navItems.filter((item) => primaryMobileKeys.includes(item.key));
  const secondaryMobileItems = navItems.filter((item) => !primaryMobileKeys.includes(item.key));
  const isSecondaryActive = secondaryMobileItems.some((item) => item.key === page);

  return (
    <div className="flex min-h-screen flex-col bg-[#050506] text-zinc-100 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0">
      {/* Sleek Top Navigation Bar (Linear / Vercel style) */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#050506]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          {/* Brand + Active Sem */}
          <div className="flex items-center gap-3">
            <button
              onClick={() => onNavigate('overview')}
              className="flex items-center gap-2 text-left"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-zinc-100 text-xs font-bold text-zinc-950">
                D
              </span>
              <span className="text-sm font-semibold tracking-tight text-zinc-100">DayOS</span>
            </button>
            <span className="hidden h-4 w-px bg-white/[0.1] sm:block" />
            <span className="hidden rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 font-mono text-[11px] text-zinc-400 sm:inline-block">
              {settings.userName}
              {currentUser?.username ? ` (@${currentUser.username})` : ''}
              {currentUser?.role === 'admin' ? ' · Admin' : ''} • Sem {settings.activeSemester}/
              {settings.totalSemesters}
            </span>
          </div>

          {/* Right Controls */}
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <select
              value={selectedSemesterId}
              onChange={(e) => onSelectSemester(Number(e.target.value))}
              aria-label="Select semester"
              className="max-w-[138px] truncate rounded-lg border border-white/[0.09] bg-[#0e0e12] px-2 py-1.5 text-xs font-medium text-zinc-200 outline-none transition hover:border-white/20 focus:border-white/30 sm:max-w-none sm:px-2.5"
            >
              {semesters.map((s) => (
                <option key={s.id} value={s.id}>
                  Sem {s.id} {s.id === settings.activeSemester ? '• Active' : `(${s.status})`}
                </option>
              ))}
            </select>

            <button
              onClick={onOpenTimetableUpload}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09]"
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Upload Timetable</span>
            </button>

            {!authDisabled && (
              <button
                onClick={onLogout}
                title="Lock Session"
                className="rounded-lg border border-white/[0.08] p-1.5 text-zinc-400 transition hover:border-white/20 hover:text-zinc-100"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Desktop Hairline Sub-Nav */}
        <div className="mx-auto hidden max-w-7xl items-center gap-1 px-4 sm:px-6 md:flex">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = page === item.key;
            return (
              <button
                key={item.key}
                onClick={() => onNavigate(item.key)}
                className={`relative flex items-center gap-1.5 px-3 py-2 text-xs font-medium transition ${
                  active ? 'text-zinc-100' : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
                {item.key === 'admin' && pendingApprovalsCount > 0 && (
                  <span className="rounded-full bg-amber-400 px-1.5 py-0.2 font-mono text-[10px] font-bold text-zinc-950">
                    {pendingApprovalsCount}
                  </span>
                )}
                {active && (
                  <span className="absolute inset-x-2 bottom-0 h-[1.5px] bg-zinc-100" />
                )}
              </button>
            );
          })}
        </div>
      </header>

      {/* Main Container */}
      <main className="mx-auto w-full min-w-0 max-w-7xl flex-1 px-3 py-4 sm:px-6 sm:py-6">{children}</main>

      {/* Mobile Bottom Dock (4 Primary Tabs + More Drawer) */}
      <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-white/[0.08] bg-[#050506]/95 px-1 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] backdrop-blur-md md:hidden">
        {primaryMobileItems.map((item) => {
          const Icon = item.icon;
          const active = page === item.key;
          return (
            <button
              key={item.key}
              onClick={() => {
                setMobileMenuOpen(false);
                onNavigate(item.key);
              }}
              className={`relative flex flex-col items-center justify-center gap-0.5 rounded-lg py-1 text-[10px] font-medium ${
                active ? 'text-zinc-100' : 'text-zinc-500'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
              {active && <span className="mt-0.5 h-1 w-1 rounded-full bg-sky-400" />}
            </button>
          );
        })}
        <button
          onClick={() => setMobileMenuOpen((v) => !v)}
          className={`relative flex flex-col items-center justify-center gap-0.5 rounded-lg py-1 text-[10px] font-medium ${
            mobileMenuOpen || isSecondaryActive ? 'text-zinc-100' : 'text-zinc-500'
          }`}
        >
          {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          <span>More</span>
          {isSecondaryActive && !mobileMenuOpen && (
            <span className="mt-0.5 h-1 w-1 rounded-full bg-sky-400" />
          )}
          {pendingApprovalsCount > 0 && (
            <span className="absolute right-3 top-0.5 h-2 w-2 rounded-full bg-amber-400" />
          )}
        </button>
      </nav>

      {/* Mobile "More" Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/75 backdrop-blur-sm md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="fixed inset-x-0 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] mx-2 rounded-2xl border border-white/[0.1] bg-[#0b0b0e] p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between border-b border-white/[0.08] pb-2.5">
              <div>
                <p className="text-xs font-semibold text-zinc-100">{settings.userName}</p>
                <p className="font-mono text-[10px] text-zinc-500">
                  {currentUser?.username ? `@${currentUser.username} · ` : ''}Sem {settings.activeSemester}/
                  {settings.totalSemesters}
                </p>
              </div>
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  onOpenTimetableUpload();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.05] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Timetable
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {secondaryMobileItems.map((item) => {
                const Icon = item.icon;
                const active = page === item.key;
                return (
                  <button
                    key={item.key}
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onNavigate(item.key);
                    }}
                    className={`relative flex flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-3 text-[11px] font-medium transition ${
                      active
                        ? 'border-zinc-200/40 bg-white/[0.1] text-zinc-100'
                        : 'border-white/[0.07] bg-[#111115] text-zinc-400'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span className="truncate">{item.label}</span>
                    {item.key === 'admin' && pendingApprovalsCount > 0 && (
                      <span className="absolute right-2 top-2 rounded-full bg-amber-400 px-1.5 py-0.2 font-mono text-[9px] font-bold text-zinc-950">
                        {pendingApprovalsCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
