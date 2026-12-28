import type { PageKey } from '../types';

const SESSION_KEY_STORAGE = 'dayos_usage_sid_v1';
const LAST_ACTIVE_STORAGE = 'dayos_usage_last_v1';
const SESSION_IDLE_ROTATE_MS = 30 * 60 * 1000;
const USER_IDLE_TIMEOUT_MS = 90 * 1000;
const FLUSH_INTERVAL_MS = 20 * 1000;

interface QueuedEvent {
  type: 'page_view' | 'ui_action';
  page: PageKey;
  action?: string;
  durationSeconds?: number;
  meta?: Record<string, unknown>;
  ts: string;
}

let enabled = false;
let currentPage: PageKey = 'overview';
let lastRecordedPage: PageKey | null = null;
let sessionKey = '';
let lastInteractionAt = Date.now();
let lastTickAt = Date.now();
let lastMouseTouchAt = 0;
let tickTimer: number | null = null;
let flushTimer: number | null = null;
let listenersBound = false;

let pendingPageSeconds: Record<string, number> = {};
let pendingIdleSeconds = 0;
let pendingEvents: QueuedEvent[] = [];

function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `s_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function ensureSessionKey(): string {
  const now = Date.now();
  try {
    const existing = sessionStorage.getItem(SESSION_KEY_STORAGE);
    const lastTs = Number(sessionStorage.getItem(LAST_ACTIVE_STORAGE) || '0');
    if (existing && now - lastTs < SESSION_IDLE_ROTATE_MS) {
      sessionKey = existing;
      sessionStorage.setItem(LAST_ACTIVE_STORAGE, String(now));
      return existing;
    }
    const next = createSessionId();
    sessionKey = next;
    sessionStorage.setItem(SESSION_KEY_STORAGE, next);
    sessionStorage.setItem(LAST_ACTIVE_STORAGE, String(now));
    return next;
  } catch {
    if (!sessionKey) sessionKey = createSessionId();
    return sessionKey;
  }
}

export function getActiveUsageSessionKey(): string | null {
  if (!enabled) return null;
  return ensureSessionKey();
}

function markInteraction(throttled = false) {
  const now = Date.now();
  if (throttled && now - lastMouseTouchAt < 2000) return;
  if (throttled) lastMouseTouchAt = now;
  lastInteractionAt = now;
  try {
    sessionStorage.setItem(LAST_ACTIVE_STORAGE, String(now));
  } catch {}
}

function tick() {
  if (!enabled) return;
  const now = Date.now();
  const dt = Math.min(5, Math.max(0, Math.round((now - lastTickAt) / 1000)));
  lastTickAt = now;
  if (dt <= 0) return;

  if (document.visibilityState === 'visible') {
    if (now - lastInteractionAt <= USER_IDLE_TIMEOUT_MS) {
      pendingPageSeconds[currentPage] = (pendingPageSeconds[currentPage] || 0) + dt;
    } else {
      pendingIdleSeconds += dt;
    }
  }
}

function getEnvContext() {
  const isPwa =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)')?.matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
  let timezone = '';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {}
  const viewport =
    typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : '';
  return { isPwa, timezone, viewport };
}

function takePayload(ended = false) {
  tick();
  const pageTimes = pendingPageSeconds;
  const activeSeconds = Object.values(pageTimes).reduce((a, b) => a + b, 0);
  const idleSeconds = pendingIdleSeconds;
  const events = pendingEvents;

  if (!ended && activeSeconds === 0 && idleSeconds === 0 && events.length === 0) {
    return null;
  }

  pendingPageSeconds = {};
  pendingIdleSeconds = 0;
  pendingEvents = [];

  const env = getEnvContext();
  return {
    sessionKey: ensureSessionKey(),
    page: currentPage,
    activeSeconds,
    idleSeconds,
    pageTimes,
    events,
    ended,
    ...env,
  };
}

export async function flushUsageTracker({ beacon = false, ended = false } = {}): Promise<void> {
  if (!enabled) return;
  const payload = takePayload(ended);
  if (!payload) return;

  const json = JSON.stringify(payload);
  if (beacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const ok = navigator.sendBeacon(
        '/api/usage/collect',
        new Blob([json], { type: 'application/json' })
      );
      if (ok) return;
    } catch {}
  }

  try {
    await fetch('/api/usage/collect', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: json,
    });
  } catch {
    // Ignore transient network failures during background telemetry
  }
}

function onPointerOrKey() {
  markInteraction(false);
}

function onMoveOrScroll() {
  markInteraction(true);
}

function onVisibilityChange() {
  if (!enabled) return;
  if (document.visibilityState === 'hidden') {
    void flushUsageTracker({ beacon: true });
  } else {
    lastTickAt = Date.now();
    markInteraction(false);
  }
}

function onPageHide() {
  if (!enabled) return;
  void flushUsageTracker({ beacon: true, ended: true });
}

function bindListeners() {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  window.addEventListener('pointerdown', onPointerOrKey, { passive: true });
  window.addEventListener('keydown', onPointerOrKey, { passive: true });
  window.addEventListener('touchstart', onPointerOrKey, { passive: true });
  window.addEventListener('mousemove', onMoveOrScroll, { passive: true });
  window.addEventListener('scroll', onMoveOrScroll, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);
}

function unbindListeners() {
  if (!listenersBound || typeof window === 'undefined') return;
  listenersBound = false;
  window.removeEventListener('pointerdown', onPointerOrKey);
  window.removeEventListener('keydown', onPointerOrKey);
  window.removeEventListener('touchstart', onPointerOrKey);
  window.removeEventListener('mousemove', onMoveOrScroll);
  window.removeEventListener('scroll', onMoveOrScroll);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener('pagehide', onPageHide);
}

export function setUsageTrackingEnabled(nextEnabled: boolean, page: PageKey) {
  currentPage = page;
  if (nextEnabled === enabled) return;

  if (nextEnabled) {
    enabled = true;
    ensureSessionKey();
    lastTickAt = Date.now();
    markInteraction(false);
    bindListeners();

    lastRecordedPage = page;
    pendingEvents.push({
      type: 'page_view',
      page,
      ts: new Date().toISOString(),
    });

    if (tickTimer === null) {
      tickTimer = window.setInterval(tick, 1000);
    }
    if (flushTimer === null) {
      flushTimer = window.setInterval(() => {
        void flushUsageTracker();
      }, FLUSH_INTERVAL_MS);
    }
    void flushUsageTracker();
  } else {
    enabled = false;
    unbindListeners();
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
    if (flushTimer !== null) {
      window.clearInterval(flushTimer);
      flushTimer = null;
    }
    pendingPageSeconds = {};
    pendingIdleSeconds = 0;
    pendingEvents = [];
    lastRecordedPage = null;
  }
}

export function trackUsagePage(page: PageKey) {
  if (!enabled) {
    currentPage = page;
    return;
  }
  tick();
  currentPage = page;
  markInteraction(false);
  if (lastRecordedPage !== page) {
    lastRecordedPage = page;
    pendingEvents.push({
      type: 'page_view',
      page,
      ts: new Date().toISOString(),
    });
    if (pendingEvents.length >= 4) {
      void flushUsageTracker();
    }
  }
}

export function trackUiAction(action: string, page?: PageKey, meta?: Record<string, unknown>) {
  if (!enabled || !action) return;
  markInteraction(false);
  pendingEvents.push({
    type: 'ui_action',
    page: page || currentPage,
    action,
    meta,
    ts: new Date().toISOString(),
  });
}

export function resetUsageSessionKey() {
  try {
    sessionStorage.removeItem(SESSION_KEY_STORAGE);
    sessionStorage.removeItem(LAST_ACTIVE_STORAGE);
  } catch {}
  sessionKey = '';
}
