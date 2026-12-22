import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  children: React.ReactNode;
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = 'max-w-lg',
  children,
}: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const touchRef = useRef<{ x: number; y: number } | null>(null);
  const [dragY, setDragY] = useState(0);

  useEffect(() => {
    if (!open) setDragY(0);
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="animate-fade-in fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={
          dragY > 0
            ? { transform: `translateY(${dragY}px)`, transition: 'none' }
            : { transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' }
        }
        className={`animate-sheet-up w-full ${maxWidth} flex max-h-[92dvh] flex-col overscroll-y-contain rounded-t-2xl border border-white/[0.1] bg-[#0b0b0e] shadow-2xl sm:max-h-[90vh] sm:rounded-xl`}
      >
        <div
          className="border-b border-white/[0.08] px-4 pt-2 pb-3.5 sm:px-5 sm:py-4"
          onTouchStart={(e) => {
            if (window.innerWidth < 640 && e.touches.length === 1) {
              touchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
            }
          }}
          onTouchMove={(e) => {
            const start = touchRef.current;
            if (!start || !e.touches[0]) return;
            const dy = e.touches[0].clientY - start.y;
            const dx = e.touches[0].clientX - start.x;
            if (dy > 8 && dy > Math.abs(dx)) {
              setDragY(Math.min(240, dy));
            }
          }}
          onTouchEnd={(e) => {
            const start = touchRef.current;
            touchRef.current = null;
            if (!start || !e.changedTouches[0]) {
              setDragY(0);
              return;
            }
            const dy = e.changedTouches[0].clientY - start.y;
            const dx = e.changedTouches[0].clientX - start.x;
            setDragY(0);
            if (dy > 55 && dy > Math.abs(dx) * 1.2) {
              onClose();
            }
          }}
          onTouchCancel={() => {
            touchRef.current = null;
            setDragY(0);
          }}
        >
          <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-white/25 sm:hidden" />
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-zinc-100">{title}</h3>
              {subtitle && <p className="mt-0.5 text-xs text-zinc-400">{subtitle}</p>}
            </div>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-white/[0.06] hover:text-zinc-200"
              aria-label="Close modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="overflow-y-auto px-4 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:px-5 sm:pb-4">
          {children}
        </div>
      </div>
    </div>
  );
}
