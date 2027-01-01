import React, { useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard,
  GraduationCap,
  FolderOpen,
  Library,
  BookOpen,
  Terminal,
  Music2,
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
  EyeOff,
  Lock,
  Unlock,
} from 'lucide-react';
import type {
  AdminUserRecord,
  AppSettings,
  AuthUser,
  ImpersonationState,
  PageKey,
  Semester,
} from '../types';

interface LayoutProps {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  settings: AppSettings;
  currentUser: AuthUser | null;
  actorUser?: AuthUser | null;
  impersonating?: ImpersonationState | null;
  adminUsers?: AdminUserRecord[];
  onImpersonateUser?: (userId: number, readOnly?: boolean) => void;
  onToggleImpersonateReadOnly?: (readOnly: boolean) => void;
  onExitImpersonation?: () => void;
  pendingApprovalsCount?: number;
  semesters: Semester[];
  selectedSemesterId: number;
  onSelectSemester: (id: number) => void;
  onOpenTimetableUpload: () => void;
  onLogout: () => void;
  authDisabled: boolean;
  children: React.ReactNode;
}

const pageHref = (key: PageKey) => (key === 'overview' ? '/' : `/?page=${key}`);

function isModifiedClick(e: React.MouseEvent<HTMLAnchorElement>) {
  return e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
}

const NAV_ITEMS: { key: PageKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: 'overview', label: 'Today', icon: LayoutDashboard },
  { key: 'college', label: 'Classes', icon: GraduationCap },
  { key: 'assignments', label: 'Assignments', icon: FolderOpen },
  { key: 'resources', label: 'Resources', icon: Library },
  { key: 'classroom', label: 'Classroom', icon: BookOpen },
  { key: 'colab', label: 'Colab', icon: Terminal },
  { key: 'spotify', label: 'Spotify', icon: Music2 },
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
  actorUser,
  impersonating,
  adminUsers = [],
  onImpersonateUser,
  onToggleImpersonateReadOnly,
  onExitImpersonation,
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
  const [moreEnterFrom, setMoreEnterFrom] = useState<'up' | 'right'>('up');
  const [drawerDrag, setDrawerDrag] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [slideDir, setSlideDir] = useState<'left' | 'right' | null>(null);
  const lastPrimaryPageRef = useRef<PageKey>('overview');
  const desktopNavRef = useRef<HTMLDivElement | null>(null);
  const swipeStateRef = useRef<{
    x: number;
    y: number;
    time: number;
    locked: 'h' | 'v' | null;
    canPrev: boolean;
    canNext: boolean;
  } | null>(null);
  const drawerTouchRef = useRef<{
    y: number;
    x: number;
    time: number;
    axis: 'x' | 'y' | null;
  } | null>(null);
  const dockTouchRef = useRef<{ x: number; y: number } | null>(null);

  const isAdminActor = (actorUser ?? currentUser)?.role === 'admin';
  const navItems = isAdminActor
    ? [...NAV_ITEMS, { key: 'admin' as PageKey, label: 'Admin', icon: ShieldCheck }]
    : NAV_ITEMS;

  const primaryMobileKeys: PageKey[] = ['overview', 'college', 'todos', 'expenses'];
  const primaryMobileItems = navItems.filter((item) => primaryMobileKeys.includes(item.key));
  const secondaryMobileItems = navItems.filter((item) => !primaryMobileKeys.includes(item.key));
  const academicMoreKeys: PageKey[] = ['assignments', 'resources', 'classroom', 'colab', 'exams', 'semesters'];
  const academicMoreItems = secondaryMobileItems.filter((i) => academicMoreKeys.includes(i.key));
  const systemMoreItems = secondaryMobileItems.filter((i) => !academicMoreKeys.includes(i.key));
  const isSecondaryActive = secondaryMobileItems.some((item) => item.key === page);

  useEffect(() => {
    if (primaryMobileKeys.includes(page)) {
      lastPrimaryPageRef.current = page;
    }
    const navEl = desktopNavRef.current;
    const activeLink = navEl?.querySelector<HTMLAnchorElement>(`[data-nav-key="${page}"]`);
    if (activeLink) {
      activeLink.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
  }, [page]);

  function openMoreMenu(from: 'up' | 'right' = 'up') {
    setMoreEnterFrom(from);
    setDrawerDrag({ x: 0, y: 0 });
    setMobileMenuOpen(true);
  }

  function navigateWithSlide(nextPage: PageKey, explicitDir?: 'left' | 'right') {
    if (nextPage === page) return;
    if (explicitDir) {
      setSlideDir(explicitDir);
    } else {
      const curIdx = primaryMobileKeys.indexOf(page);
      const nextIdx = primaryMobileKeys.indexOf(nextPage);
      if (curIdx !== -1 && nextIdx !== -1) {
        setSlideDir(nextIdx > curIdx ? 'left' : 'right');
      } else {
        setSlideDir('left');
      }
    }
    onNavigate(nextPage);
    window.scrollTo({ top: 0 });
  }

  function getSwipeTargets(): { prev: PageKey | null; next: PageKey | 'more' | null } {
    const idx = primaryMobileKeys.indexOf(page);
    if (idx !== -1) {
      return {
        prev: idx > 0 ? primaryMobileKeys[idx - 1] : null,
        next: idx < primaryMobileKeys.length - 1 ? primaryMobileKeys[idx + 1] : 'more',
      };
    }
    return {
      prev: lastPrimaryPageRef.current || 'overview',
      next: 'more',
    };
  }

  function shouldIgnoreSwipeTarget(target: EventTarget | null, boundary: HTMLElement): boolean {
    let el = target as HTMLElement | null;
    while (el && el !== boundary) {
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.dataset.noSwipe === 'true') {
        return true;
      }
      if (el.scrollWidth > el.clientWidth + 4) {
        const ox = window.getComputedStyle(el).overflowX;
        if (ox === 'auto' || ox === 'scroll') return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  function handleMainTouchStart(e: React.TouchEvent<HTMLElement>) {
    if (window.innerWidth >= 1024 || e.touches.length !== 1 || mobileMenuOpen) {
      swipeStateRef.current = null;
      return;
    }
    if (shouldIgnoreSwipeTarget(e.target, e.currentTarget)) {
      swipeStateRef.current = null;
      return;
    }
    const { prev, next } = getSwipeTargets();
    if (!prev && !next) {
      swipeStateRef.current = null;
      return;
    }
    const touch = e.touches[0];
    swipeStateRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      locked: null,
      canPrev: Boolean(prev),
      canNext: Boolean(next),
    };
  }

  function handleMainTouchMove(e: React.TouchEvent<HTMLElement>) {
    const st = swipeStateRef.current;
    if (!st || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const dx = touch.clientX - st.x;
    const dy = touch.clientY - st.y;

    if (!st.locked) {
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      st.locked = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'h' : 'v';
    }
    if (st.locked !== 'h') return;

    if ((dx > 0 && !st.canPrev) || (dx < 0 && !st.canNext)) {
      setSwipeOffset(Math.max(-18, Math.min(18, dx * 0.1)));
    } else {
      setSwipeOffset(Math.max(-110, Math.min(110, dx * 0.45)));
    }
  }

  function handleMainTouchEnd(e: React.TouchEvent<HTMLElement>) {
    const st = swipeStateRef.current;
    swipeStateRef.current = null;
    setSwipeOffset(0);
    if (!st || st.locked !== 'h') return;

    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - st.x;
    const dy = touch.clientY - st.y;
    const dt = Date.now() - st.time;

    if (dt > 650 || Math.abs(dx) < 52 || Math.abs(dx) <= Math.abs(dy) * 1.25) return;

    const { prev, next } = getSwipeTargets();
    if (dx < 0 && next) {
      if (next === 'more') {
        openMoreMenu('right');
      } else {
        navigateWithSlide(next, 'left');
      }
    } else if (dx > 0 && prev) {
      navigateWithSlide(prev, 'right');
    }
  }

  const fullBleed = page === 'spotify';

  return (
    <div
      className={
        fullBleed
          ? 'flex h-[100dvh] flex-col overflow-hidden bg-[#050506] text-zinc-100 pb-[calc(3.9rem+env(safe-area-inset-bottom))] lg:pb-0'
          : 'flex min-h-screen flex-col bg-[#050506] text-zinc-100 pb-[calc(4.75rem+env(safe-area-inset-bottom))] lg:pb-0'
      }
    >
      {/* Sticky Navigation Wrapper */}
      <div className="sticky top-0 z-30 shrink-0">
        {impersonating?.active && (
          <div className="border-b border-amber-500/25 bg-[#120f08]/95 px-3 py-2 backdrop-blur-md sm:px-6">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/35 bg-amber-400/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                  <EyeOff className="h-3 w-3" />
                  Anonymous View
                </span>
                <span className="text-zinc-200">
                  Viewing{' '}
                  <strong className="font-semibold text-white">
                    {impersonating.targetUser.displayName}
                  </strong>{' '}
                  <span className="font-mono text-[11px] text-zinc-400">
                    (@{impersonating.targetUser.username})
                  </span>
                </span>
                {impersonating.targetUser.status !== 'approved' && (
                  <span className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10px] capitalize text-rose-300">
                    {impersonating.targetUser.status}
                  </span>
                )}
                <span className="hidden font-mono text-[10px] text-zinc-500 lg:inline">
                  · Silent &amp; untracked
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {onImpersonateUser && adminUsers.length > 1 && (
                  <select
                    aria-label="Switch viewed user"
                    value={impersonating.targetUser.id}
                    onChange={(e) => {
                      const nextId = Number(e.target.value);
                      if (nextId && nextId !== impersonating.targetUser.id) {
                        onImpersonateUser(nextId, impersonating.readOnly);
                      }
                    }}
                    className="max-w-[160px] truncate rounded-md border border-white/[0.12] bg-[#0b0b0e] px-2 py-1 text-[11px] text-zinc-200 outline-none hover:border-white/25"
                  >
                    {adminUsers
                      .filter((u) => u.id !== (actorUser?.id ?? -1))
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.display_name} (@{u.username})
                        </option>
                      ))}
                  </select>
                )}

                {onToggleImpersonateReadOnly && (
                  <button
                    type="button"
                    onClick={() => onToggleImpersonateReadOnly(!impersonating.readOnly)}
                    title={
                      impersonating.readOnly
                        ? 'Read-Only active: click to allow edits on this profile'
                        : 'Edit Mode active: click to lock profile to Read-Only'
                    }
                    className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                      impersonating.readOnly
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                        : 'border-amber-400/40 bg-amber-400/20 text-amber-200 hover:bg-amber-400/30'
                    }`}
                  >
                    {impersonating.readOnly ? (
                      <>
                        <Lock className="h-3 w-3" />
                        Read-Only
                      </>
                    ) : (
                      <>
                        <Unlock className="h-3 w-3" />
                        Edits Enabled
                      </>
                    )}
                  </button>
                )}

                {page !== 'admin' && (
                  <button
                    type="button"
                    onClick={() => onNavigate('admin')}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.12] bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.1]"
                  >
                    <ShieldCheck className="h-3 w-3" />
                    Admin
                  </button>
                )}

                {onExitImpersonation && (
                  <button
                    type="button"
                    onClick={onExitImpersonation}
                    className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-white"
                  >
                    <X className="h-3 w-3" />
                    Exit Profile
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

      {/* Sleek Top Navigation Bar (Linear / Vercel style) */}
      <header className="border-b border-white/[0.08] bg-[#050506]/85 backdrop-blur-md">
        <div
          className={`mx-auto flex items-center justify-between gap-3 px-4 py-2.5 sm:px-6 ${
            fullBleed ? 'max-w-none' : 'max-w-7xl'
          }`}
        >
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
              className="min-h-[36px] max-w-[138px] truncate rounded-lg border border-white/[0.09] bg-[#0e0e12] px-2 py-1.5 text-xs font-medium text-zinc-200 outline-none transition hover:border-white/20 focus:border-white/30 sm:max-w-none sm:px-2.5 lg:min-h-0"
            >
              {semesters.map((s) => (
                <option key={s.id} value={s.id}>
                  Sem {s.id} {s.id === settings.activeSemester ? '• Active' : `(${s.status})`}
                </option>
              ))}
            </select>

            <button
              onClick={onOpenTimetableUpload}
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09] lg:min-h-0 lg:min-w-0"
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Upload Timetable</span>
            </button>

            {!authDisabled && (
              <button
                onClick={onLogout}
                title="Lock Session"
                className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-white/[0.08] p-1.5 text-zinc-400 transition hover:border-white/20 hover:text-zinc-100 lg:min-h-0 lg:min-w-0"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Desktop Hairline Sub-Nav */}
        <div
          ref={desktopNavRef}
          className={`no-scrollbar mx-auto hidden w-full items-center gap-0.5 overflow-x-auto px-4 sm:px-6 lg:flex ${
            fullBleed ? 'max-w-none' : 'max-w-7xl'
          }`}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = page === item.key;
            return (
              <a
                key={item.key}
                data-nav-key={item.key}
                href={pageHref(item.key)}
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  onNavigate(item.key);
                }}
                className={`relative flex shrink-0 items-center gap-1.5 whitespace-nowrap py-2 font-medium transition ${
                  fullBleed ? 'px-2 text-[11px] xl:px-2.5 xl:text-xs' : 'px-2.5 text-xs xl:px-3'
                } ${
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
              </a>
            );
          })}
        </div>
      </header>
      </div>

      {/* Main Container (swipe left/right on mobile to switch tabs) */}
      <main
        onTouchStart={handleMainTouchStart}
        onTouchMove={handleMainTouchMove}
        onTouchEnd={handleMainTouchEnd}
        onTouchCancel={() => {
          swipeStateRef.current = null;
          setSwipeOffset(0);
        }}
        className={
          fullBleed
            ? 'flex w-full min-h-0 flex-1 flex-col overflow-hidden p-0'
            : 'mx-auto w-full min-w-0 max-w-7xl flex-1 px-3 py-4 sm:px-6 sm:py-6'
        }
      >
        <div
          key={page}
          onAnimationEnd={() => setSlideDir(null)}
          style={
            fullBleed
              ? undefined
              : swipeOffset !== 0
              ? {
                  transform: `translateX(${swipeOffset}px)`,
                  opacity: Math.max(0.55, 1 - Math.abs(swipeOffset) / 300),
                  transition: 'none',
                }
              : {
                  transition:
                    'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease',
                }
          }
          className={
            fullBleed
              ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
              : slideDir === 'left'
              ? 'animate-slide-from-right'
              : slideDir === 'right'
              ? 'animate-slide-from-left'
              : undefined
          }
        >
          {children}
        </div>
      </main>

      {/* Mobile Bottom Dock (4 Primary Tabs + More Swipe Menu) */}
      <nav
        onTouchStart={(e) => {
          if (e.touches.length === 1) {
            dockTouchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          }
        }}
        onTouchEnd={(e) => {
          const start = dockTouchRef.current;
          dockTouchRef.current = null;
          if (!start || !e.changedTouches[0]) return;
          const dy = e.changedTouches[0].clientY - start.y;
          const dx = e.changedTouches[0].clientX - start.x;
          if (dy < -28 && Math.abs(dy) > Math.abs(dx)) {
            openMoreMenu('up');
          } else if (dx < -45 && Math.abs(dx) > Math.abs(dy) * 1.3 && page === 'expenses') {
            openMoreMenu('right');
          }
        }}
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-white/[0.08] bg-[#050506]/95 px-1.5 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] backdrop-blur-md lg:hidden"
      >
        {primaryMobileItems.map((item) => {
          const Icon = item.icon;
          const active = page === item.key && !mobileMenuOpen;
          return (
            <button
              key={item.key}
              onClick={() => {
                setMobileMenuOpen(false);
                navigateWithSlide(item.key);
              }}
              className={`relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1 text-[10px] font-medium transition-all duration-200 active:scale-95 ${
                active ? 'text-zinc-100' : 'text-zinc-500'
              }`}
            >
              <span
                className={`flex h-6 w-10 items-center justify-center rounded-full transition-all duration-200 ${
                  active ? 'bg-white/[0.1] text-sky-300 scale-105' : 'bg-transparent'
                }`}
              >
                <Icon className="h-4 w-4" />
              </span>
              <span>{item.label}</span>
            </button>
          );
        })}
        <button
          onClick={() => (mobileMenuOpen ? setMobileMenuOpen(false) : openMoreMenu('up'))}
          className={`relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1 text-[10px] font-medium transition-all duration-200 active:scale-95 ${
            mobileMenuOpen || isSecondaryActive ? 'text-zinc-100' : 'text-zinc-500'
          }`}
        >
          <span
            className={`flex h-6 w-10 items-center justify-center rounded-full transition-all duration-200 ${
              mobileMenuOpen || isSecondaryActive
                ? 'bg-white/[0.1] text-sky-300 scale-105'
                : 'bg-transparent'
            }`}
          >
            {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </span>
          <span>More</span>
          {pendingApprovalsCount > 0 && (
            <span className="absolute right-3 top-0.5 h-2 w-2 rounded-full bg-amber-400" />
          )}
        </button>
      </nav>

      {/* Mobile "More" Swipe Menu */}
      {mobileMenuOpen && (
        <div
          className="animate-fade-in fixed inset-0 z-30 bg-black/75 backdrop-blur-sm lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            style={
              drawerDrag.x !== 0 || drawerDrag.y !== 0
                ? {
                    transform: `translate3d(${drawerDrag.x}px, ${drawerDrag.y}px, 0)`,
                    opacity: Math.max(0.45, 1 - (drawerDrag.x + drawerDrag.y) / 360),
                    transition: 'none',
                  }
                : {
                    transition:
                      'transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease',
                  }
            }
            className={`${
              moreEnterFrom === 'right' ? 'animate-sheet-right' : 'animate-sheet-up'
            } fixed inset-x-0 bottom-[calc(4.1rem+env(safe-area-inset-bottom))] mx-2 max-h-[78dvh] overflow-y-auto overscroll-y-contain rounded-2xl border border-white/[0.12] bg-[#0b0b0e]/95 p-4 pt-2.5 shadow-2xl backdrop-blur-xl`}
            onClick={(e) => e.stopPropagation()}
            onTouchStart={(e) => {
              if (e.touches.length === 1) {
                drawerTouchRef.current = {
                  x: e.touches[0].clientX,
                  y: e.touches[0].clientY,
                  time: Date.now(),
                  axis: null,
                };
              }
            }}
            onTouchMove={(e) => {
              const st = drawerTouchRef.current;
              if (!st || !e.touches[0]) return;
              const dx = e.touches[0].clientX - st.x;
              const dy = e.touches[0].clientY - st.y;
              if (!st.axis) {
                if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
                st.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
              }
              if (st.axis === 'y' && dy > 0 && e.currentTarget.scrollTop <= 0) {
                setDrawerDrag({ x: 0, y: Math.min(260, dy) });
              } else if (st.axis === 'x' && dx > 0) {
                setDrawerDrag({ x: Math.min(260, dx), y: 0 });
              }
            }}
            onTouchEnd={(e) => {
              const st = drawerTouchRef.current;
              drawerTouchRef.current = null;
              setDrawerDrag({ x: 0, y: 0 });
              if (!st || !e.changedTouches[0]) return;
              const dy = e.changedTouches[0].clientY - st.y;
              const dx = e.changedTouches[0].clientX - st.x;
              const dt = Date.now() - st.time;
              if (
                (st.axis === 'y' && dy > 52 && e.currentTarget.scrollTop <= 0) ||
                (st.axis === 'x' && dx > 60 && dt < 650)
              ) {
                setMobileMenuOpen(false);
              }
            }}
            onTouchCancel={() => {
              drawerTouchRef.current = null;
              setDrawerDrag({ x: 0, y: 0 });
            }}
          >
            <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-white/25" />

            {/* Profile & Quick Actions Bar */}
            <div className="mb-3.5 flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#111115] p-3">
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-zinc-100">{settings.userName}</p>
                <p className="truncate font-mono text-[10px] text-zinc-400">
                  {currentUser?.username ? `@${currentUser.username} · ` : ''}Sem {settings.activeSemester}/
                  {settings.totalSemesters}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenTimetableUpload();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.06] px-2.5 py-1.5 text-[11px] font-medium text-zinc-100 transition active:scale-95"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Timetable
                </button>
                {!authDisabled && (
                  <button
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onLogout();
                    }}
                    title="Lock Session"
                    className="rounded-lg border border-white/[0.1] bg-white/[0.04] p-1.5 text-zinc-300 transition active:scale-95"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Academics Section */}
            <div className="mb-3">
              <p className="mb-1.5 px-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Academics
              </p>
              <div className="grid grid-cols-2 gap-2">
                {academicMoreItems.map((item) => {
                  const Icon = item.icon;
                  const active = page === item.key;
                  return (
                    <a
                      key={item.key}
                      href={pageHref(item.key)}
                      onClick={(e) => {
                        if (isModifiedClick(e)) return;
                        e.preventDefault();
                        setMobileMenuOpen(false);
                        navigateWithSlide(item.key, 'left');
                      }}
                      className={`relative flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition-all duration-150 active:scale-[0.97] ${
                        active
                          ? 'border-sky-400/40 bg-sky-500/15 text-sky-100'
                          : 'border-white/[0.07] bg-[#111115] text-zinc-300 hover:border-white/15'
                      }`}
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                          active ? 'bg-sky-400/20 text-sky-300' : 'bg-white/[0.05] text-zinc-400'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                      <span className="truncate">{item.label}</span>
                    </a>
                  );
                })}
              </div>
            </div>

            {/* Life & System Section */}
            <div>
              <p className="mb-1.5 px-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Cockpit &amp; System
              </p>
              <div className="grid grid-cols-2 gap-2">
                {systemMoreItems.map((item) => {
                  const Icon = item.icon;
                  const active = page === item.key;
                  return (
                    <a
                      key={item.key}
                      href={pageHref(item.key)}
                      onClick={(e) => {
                        if (isModifiedClick(e)) return;
                        e.preventDefault();
                        setMobileMenuOpen(false);
                        navigateWithSlide(item.key, 'left');
                      }}
                      className={`relative flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition-all duration-150 active:scale-[0.97] ${
                        active
                          ? 'border-sky-400/40 bg-sky-500/15 text-sky-100'
                          : 'border-white/[0.07] bg-[#111115] text-zinc-300 hover:border-white/15'
                      }`}
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                          active ? 'bg-sky-400/20 text-sky-300' : 'bg-white/[0.05] text-zinc-400'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                      <span className="truncate">{item.label}</span>
                      {item.key === 'admin' && pendingApprovalsCount > 0 && (
                        <span className="ml-auto rounded-full bg-amber-400 px-1.5 py-0.2 font-mono text-[9px] font-bold text-zinc-950">
                          {pendingApprovalsCount}
                        </span>
                      )}
                    </a>
                  );
                })}
              </div>
            </div>

            <p className="mt-3 text-center font-mono text-[10px] text-zinc-600">
              Swipe down or right to close
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
