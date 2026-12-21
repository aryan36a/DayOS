import { useEffect, useRef, useState } from 'react';

type CursorMode = 'default' | 'pointer' | 'text';

const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'select',
  'summary',
  'label',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="option"]',
  '[data-cursor="pointer"]',
  '.cursor-pointer',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="file"]',
  'input[type="range"]',
  'input[type="submit"]',
  'input[type="button"]',
  'input[type="reset"]',
  'input[type="color"]',
  'input[type="date"]',
  'input[type="time"]',
  'input[type="datetime-local"]',
].join(',');

const TEXT_INPUT_SELECTOR = [
  'textarea',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  'input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="range"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="color"]):not([type="date"]):not([type="time"]):not([type="datetime-local"])',
].join(',');

function resolveCursorMode(target: EventTarget | null): { mode: CursorMode; hideForFrame: boolean } {
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  if (!element) {
    return { mode: 'default', hideForFrame: false };
  }

  if (element.closest('iframe, object, embed')) {
    return { mode: 'default', hideForFrame: true };
  }

  const textTarget = element.closest(TEXT_INPUT_SELECTOR);
  if (textTarget && !textTarget.matches(':disabled, [aria-disabled="true"]')) {
    return { mode: 'text', hideForFrame: false };
  }

  const interactiveTarget = element.closest(INTERACTIVE_SELECTOR);
  if (interactiveTarget) {
    if (interactiveTarget.matches(':disabled, [aria-disabled="true"]')) {
      return { mode: 'default', hideForFrame: false };
    }
    return { mode: 'pointer', hideForFrame: false };
  }

  return { mode: 'default', hideForFrame: false };
}

export function CustomCursor() {
  const [enabled, setEnabled] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const corePosRef = useRef<HTMLDivElement | null>(null);
  const ringPosRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const finePointerMq = window.matchMedia('(pointer: fine) and (hover: hover)');
    const updateEnabled = () => setEnabled(finePointerMq.matches);
    updateEnabled();

    finePointerMq.addEventListener('change', updateEnabled);
    return () => finePointerMq.removeEventListener('change', updateEnabled);
  }, []);

  useEffect(() => {
    if (!enabled) {
      document.documentElement.classList.remove('has-custom-cursor');
      return;
    }

    const reducedMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reducedMotion = reducedMotionMq.matches;
    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
    };
    reducedMotionMq.addEventListener('change', onMotionChange);

    let targetX = -100;
    let targetY = -100;
    let ringX = -100;
    let ringY = -100;
    let hasPosition = false;
    let isVisible = false;
    let isPressed = false;
    let currentMode: CursorMode = 'default';
    let rafId: number | null = null;
    let lastTime = 0;

    const setRootAttr = (name: string, value: string) => {
      rootRef.current?.setAttribute(name, value);
    };

    const setNativeHidden = (hidden: boolean) => {
      document.documentElement.classList.toggle('has-custom-cursor', hidden);
    };

    const showCursor = () => {
      if (!isVisible) {
        isVisible = true;
        setRootAttr('data-visible', 'true');
      }
      setNativeHidden(true);
    };

    const hideCursor = (keepNativeHidden = false) => {
      if (isVisible) {
        isVisible = false;
        setRootAttr('data-visible', 'false');
      }
      if (!keepNativeHidden) {
        setNativeHidden(false);
      }
    };

    const setMode = (mode: CursorMode) => {
      if (currentMode !== mode) {
        currentMode = mode;
        setRootAttr('data-mode', mode);
      }
    };

    const applyPositions = (cx: number, cy: number, rx: number, ry: number) => {
      if (corePosRef.current) {
        corePosRef.current.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
      }
      if (ringPosRef.current) {
        ringPosRef.current.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
      }
    };

    const step = (now: number) => {
      rafId = null;
      if (!isVisible || !hasPosition) return;

      if (reducedMotion) {
        ringX = targetX;
        ringY = targetY;
        applyPositions(targetX, targetY, ringX, ringY);
        return;
      }

      const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 1 / 60;
      lastTime = now;
      const alpha = 1 - Math.exp(-20 * dt);

      ringX += (targetX - ringX) * alpha;
      ringY += (targetY - ringY) * alpha;

      const dx = targetX - ringX;
      const dy = targetY - ringY;
      if (Math.abs(dx) < 0.08 && Math.abs(dy) < 0.08) {
        ringX = targetX;
        ringY = targetY;
        applyPositions(targetX, targetY, ringX, ringY);
        lastTime = 0;
        return;
      }

      applyPositions(targetX, targetY, ringX, ringY);
      rafId = window.requestAnimationFrame(step);
    };

    const ensureLoop = () => {
      if (rafId === null && isVisible && hasPosition) {
        lastTime = 0;
        rafId = window.requestAnimationFrame(step);
      }
    };

    const updateModeFromTarget = (target: EventTarget | null) => {
      const { mode, hideForFrame } = resolveCursorMode(target);
      if (hideForFrame) {
        hideCursor(false);
        return;
      }
      showCursor();
      setMode(mode);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        hideCursor(false);
        return;
      }

      targetX = e.clientX;
      targetY = e.clientY;

      if (!hasPosition) {
        hasPosition = true;
        ringX = targetX;
        ringY = targetY;
      }

      if (reducedMotion) {
        ringX = targetX;
        ringY = targetY;
      }

      applyPositions(targetX, targetY, ringX, ringY);
      updateModeFromTarget(e.target);
      ensureLoop();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        hideCursor(false);
        return;
      }
      if (!isPressed) {
        isPressed = true;
        setRootAttr('data-pressed', 'true');
      }
      updateModeFromTarget(e.target);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (isPressed) {
        isPressed = false;
        setRootAttr('data-pressed', 'false');
      }
      updateModeFromTarget(e.target);
    };

    const onScroll = () => {
      if (!hasPosition || !isVisible) return;
      const el = document.elementFromPoint(targetX, targetY);
      updateModeFromTarget(el);
    };

    const onDocumentLeave = () => {
      isPressed = false;
      setRootAttr('data-pressed', 'false');
      hideCursor(false);
    };

    const onWindowBlur = () => {
      isPressed = false;
      setRootAttr('data-pressed', 'false');
      hideCursor(false);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onWindowBlur, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    document.documentElement.addEventListener('mouseleave', onDocumentLeave);
    window.addEventListener('blur', onWindowBlur);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      document.documentElement.classList.remove('has-custom-cursor');
      reducedMotionMq.removeEventListener('change', onMotionChange);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onWindowBlur);
      window.removeEventListener('scroll', onScroll, true);
      document.documentElement.removeEventListener('mouseleave', onDocumentLeave);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      data-visible="false"
      data-mode="default"
      data-pressed="false"
      className="dayos-cursor-layer"
    >
      <div ref={ringPosRef} className="dayos-cursor-pos">
        <div className="dayos-cursor-ring">
          <span className="dayos-cursor-tick dayos-cursor-tick-n" />
          <span className="dayos-cursor-tick dayos-cursor-tick-e" />
          <span className="dayos-cursor-tick dayos-cursor-tick-s" />
          <span className="dayos-cursor-tick dayos-cursor-tick-w" />
        </div>
      </div>

      <div ref={corePosRef} className="dayos-cursor-pos">
        <div className="dayos-cursor-core" />
      </div>
    </div>
  );
}
