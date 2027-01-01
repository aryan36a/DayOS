import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  ExternalLink,
  FileArchive,
  FileCode,
  File as FileIcon,
  FileImage,
  FileText,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import { Modal } from './Modal';
import { NotebookWorkspace } from './NotebookWorkspace';
import { formatBytes } from '../lib/api';
import { isNotebookFileName, parseIpynb, type NotebookDocument } from '../lib/colab';
import type { SubjectFile, SubjectFileKind } from '../types';

export const FILE_KIND_META: Record<SubjectFileKind, { label: string; badge: string }> = {
  brief: { label: 'Brief / Prompt', badge: 'border-amber-500/30 bg-amber-500/10 text-amber-300' },
  submission: { label: 'Submission', badge: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' },
  resource: { label: 'Resource / Doc', badge: 'border-sky-500/30 bg-sky-500/10 text-sky-300' },
  notes: { label: 'Notes', badge: 'border-violet-500/30 bg-violet-500/10 text-violet-300' },
};

export function isImageFile(f: SubjectFile): boolean {
  return (
    f.mime_type.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(f.original_name)
  );
}

export function isPdfFile(f: SubjectFile): boolean {
  return f.mime_type === 'application/pdf' || /\.pdf$/i.test(f.original_name);
}

export function isHtmlFile(f: SubjectFile): boolean {
  return f.mime_type === 'text/html' || /\.html?$/i.test(f.original_name);
}

export function isNotebookFile(f: SubjectFile): boolean {
  return isNotebookFileName(f.original_name, f.mime_type);
}

export function isTextFile(f: SubjectFile): boolean {
  if (isHtmlFile(f) || isNotebookFile(f)) return false;
  return (
    f.mime_type.startsWith('text/') ||
    f.mime_type === 'application/json' ||
    /\.(txt|md|markdown|csv|tsv|json|js|jsx|ts|tsx|py|java|c|cpp|h|hpp|sql|css|xml|yaml|yml|log)$/i.test(
      f.original_name
    )
  );
}

export function FileTypeIcon({ file }: { file: SubjectFile }) {
  if (isImageFile(file)) return <FileImage className="h-4 w-4 text-sky-400" />;
  if (isPdfFile(file)) return <FileText className="h-4 w-4 text-rose-400" />;
  if (isNotebookFile(file)) return <FileCode className="h-4 w-4 text-amber-300" />;
  if (isHtmlFile(file)) return <FileText className="h-4 w-4 text-indigo-400" />;
  if (isTextFile(file)) return <FileCode className="h-4 w-4 text-emerald-400" />;
  if (/\.(zip|rar|7z|tar|gz)$/i.test(file.original_name)) {
    return <FileArchive className="h-4 w-4 text-amber-400" />;
  }
  return <FileIcon className="h-4 w-4 text-zinc-400" />;
}

interface FilePreviewModalProps {
  file: SubjectFile | null;
  onClose: () => void;
  onFileUpdated?: () => void;
}

export function FilePreviewModal({ file, onClose, onFileUpdated }: FilePreviewModalProps) {
  const [textContent, setTextContent] = useState('');
  const [htmlContent, setHtmlContent] = useState('');
  const [notebookDoc, setNotebookDoc] = useState<NotebookDocument | null>(null);
  const [notebookError, setNotebookError] = useState('');
  const [loading, setLoading] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  const usedNativeFullscreenRef = useRef(false);

  const exitFullscreen = useCallback(() => {
    setIsFullscreen(false);
    if (document.fullscreenElement && document.fullscreenElement === modalRef.current) {
      document.exitFullscreen().catch(() => {});
    }
    usedNativeFullscreenRef.current = false;
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) {
      exitFullscreen();
      return;
    }
    setIsFullscreen(true);
    const el = modalRef.current;
    if (el && typeof el.requestFullscreen === 'function') {
      el.requestFullscreen()
        .then(() => {
          usedNativeFullscreenRef.current = true;
        })
        .catch(() => {
          usedNativeFullscreenRef.current = false;
        });
    }
  }, [exitFullscreen, isFullscreen]);

  const handleClose = useCallback(() => {
    exitFullscreen();
    onClose();
  }, [exitFullscreen, onClose]);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement && usedNativeFullscreenRef.current) {
        usedNativeFullscreenRef.current = false;
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!file || !isPdfFile(file)) {
      exitFullscreen();
    }
  }, [exitFullscreen, file]);

  useEffect(() => {
    if (!file) {
      setTextContent('');
      setHtmlContent('');
      setNotebookDoc(null);
      setNotebookError('');
      return;
    }

    const htmlMode = isHtmlFile(file);
    const notebookMode = isNotebookFile(file);
    const textMode = isTextFile(file);
    if (!htmlMode && !notebookMode && !textMode) {
      setTextContent('');
      setHtmlContent('');
      setNotebookDoc(null);
      setNotebookError('');
      return;
    }

    let cancelled = false;
    setLoading(true);
    setNotebookError('');
    fetch(`/api/files/${file.id}/content`, { credentials: 'include' })
      .then((r) => r.text())
      .then((txt) => {
        if (cancelled) return;
        if (notebookMode) {
          try {
            setNotebookDoc(parseIpynb(txt));
          } catch (err) {
            setNotebookDoc(null);
            setNotebookError(
              err instanceof Error ? err.message : 'Unable to parse .ipynb notebook.'
            );
          }
        } else if (htmlMode) {
          setHtmlContent(txt);
        } else {
          setTextContent(txt.slice(0, 120000));
        }
      })
      .catch(() => {
        if (cancelled) return;
        if (notebookMode) {
          setNotebookError('Unable to load notebook preview.');
        } else if (htmlMode) {
          setHtmlContent('<p style="color:#a1a1aa;font-family:sans-serif;padding:24px;">Unable to load preview.</p>');
        } else {
          setTextContent('Unable to load text preview.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [file]);

  const pdfFullscreen = Boolean(file && isPdfFile(file) && isFullscreen);

  return (
    <Modal
      open={Boolean(file)}
      onClose={handleClose}
      title={file?.original_name || 'File Preview'}
      subtitle={
        file
          ? `${file.subject_code || file.subject_name || ''} · ${formatBytes(
              file.size_bytes
            )} · ${file.folder_path || 'Root'}`
          : ''
      }
      maxWidth={file && isNotebookFile(file) ? 'max-w-6xl' : 'max-w-5xl'}
      fullscreen={pdfFullscreen}
      onExitFullscreen={exitFullscreen}
      contentRef={modalRef}
    >
      {file && (
        <div className={pdfFullscreen ? 'flex min-h-0 flex-1 flex-col' : 'space-y-3'}>
          <div
            className={`flex flex-wrap items-center justify-between gap-2 ${
              pdfFullscreen ? 'shrink-0 border-b border-white/[0.08] px-4 py-2' : ''
            }`}
          >
            <span
              className={`rounded border px-2 py-0.5 text-[11px] ${
                FILE_KIND_META[file.kind].badge
              }`}
            >
              {FILE_KIND_META[file.kind].label}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {file.source_url && (
                <a
                  href={file.source_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs text-sky-300 hover:underline"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Open original
                </a>
              )}
              {isPdfFile(file) && (
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:bg-white/[0.12]"
                  title={isFullscreen ? 'Exit fullscreen' : 'View PDF in fullscreen'}
                  aria-label={isFullscreen ? 'Exit fullscreen' : 'View PDF in fullscreen'}
                >
                  {isFullscreen ? (
                    <>
                      <Minimize2 className="h-3.5 w-3.5" />
                      Exit Fullscreen
                    </>
                  ) : (
                    <>
                      <Maximize2 className="h-3.5 w-3.5" />
                      Fullscreen
                    </>
                  )}
                </button>
              )}
              <a
                href={`/api/files/${file.id}/content?download=1`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
              >
                <Download className="h-3.5 w-3.5" />
                Download File
              </a>
            </div>
          </div>

          {isPdfFile(file) ? (
            <iframe
              src={`/api/files/${file.id}/content`}
              title={file.original_name}
              allowFullScreen
              className={
                pdfFullscreen
                  ? 'min-h-0 w-full flex-1 border-0 bg-black'
                  : 'h-[72vh] w-full rounded-lg border border-white/[0.08] bg-black'
              }
            />
          ) : isNotebookFile(file) ? (
            loading ? (
              <div className="flex h-[68vh] items-center justify-center rounded-lg border border-white/[0.08] bg-[#050506] font-mono text-xs text-zinc-500">
                Loading notebook...
              </div>
            ) : notebookError ? (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
                {notebookError}
              </div>
            ) : notebookDoc ? (
              <div className="max-h-[72vh] overflow-y-auto pr-1">
                <NotebookWorkspace
                  notebook={notebookDoc}
                  onChangeNotebook={setNotebookDoc}
                  title={file.original_name}
                  sessionPath={file.original_name}
                  dayosFile={file}
                  onDayosSaved={onFileUpdated}
                  compact
                />
              </div>
            ) : null
          ) : isHtmlFile(file) ? (
            loading ? (
              <div className="flex h-[68vh] items-center justify-center rounded-lg border border-white/[0.08] bg-[#050506] font-mono text-xs text-zinc-500">
                Loading document...
              </div>
            ) : (
              <iframe
                srcDoc={htmlContent}
                sandbox=""
                title={file.original_name}
                className="h-[72vh] w-full rounded-lg border border-white/[0.08] bg-[#050506]"
              />
            )
          ) : isImageFile(file) ? (
            <div className="flex max-h-[70vh] items-center justify-center overflow-auto rounded-lg border border-white/[0.08] bg-black p-2">
              <img
                src={`/api/files/${file.id}/content`}
                alt={file.original_name}
                className="max-h-[66vh] rounded object-contain"
              />
            </div>
          ) : isTextFile(file) ? (
            <div className="max-h-[65vh] overflow-auto rounded-lg border border-white/[0.08] bg-[#060608] p-4 font-mono text-xs leading-relaxed text-zinc-200">
              {loading ? (
                <span className="text-zinc-500">Loading preview...</span>
              ) : (
                <pre className="whitespace-pre-wrap break-words">{textContent}</pre>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#111115] py-12 text-center">
              <FileTypeIcon file={file} />
              <p className="mt-2 text-xs font-medium text-zinc-200">{file.original_name}</p>
              <p className="mt-1 text-[11px] text-zinc-500">
                Inline preview is not available for this file format ({file.mime_type}).
              </p>
              <a
                href={`/api/files/${file.id}/content?download=1`}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
              >
                <Download className="h-3.5 w-3.5" />
                Download ({formatBytes(file.size_bytes)})
              </a>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
