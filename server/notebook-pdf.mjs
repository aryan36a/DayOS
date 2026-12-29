import PDFDocument from 'pdfkit';

const PAGE_MARGIN_X = 42;
const PAGE_MARGIN_TOP = 44;
const PAGE_MARGIN_BOTTOM = 44;
const FOOTER_RESERVE = 24;

const COLORS = {
  ink: '#18181b',
  muted: '#52525b',
  subtle: '#71717a',
  border: '#d4d4d8',
  codeBg: '#f4f4f5',
  codeAccent: '#0284c7',
  outBg: '#fafafa',
  outAccent: '#16a34a',
  errBg: '#fef2f2',
  errBorder: '#fca5a5',
  errAccent: '#dc2626',
  errInk: '#991b1b',
  bannerBg: '#0f172a',
  bannerInk: '#f8fafc',
  bannerMuted: '#cbd5e1',
  pillBg: '#e0f2fe',
  pillInk: '#0369a1',
};

const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function normalizeText(value) {
  if (Array.isArray(value)) return value.join('');
  return typeof value === 'string' ? value : '';
}

function stripAnsi(text) {
  return String(text || '').replace(ANSI_RE, '');
}

function sanitizeForPdf(raw) {
  let text = stripAnsi(String(raw ?? '')).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = text
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201c\u201d\u2033]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00a0/g, ' ')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u21d2/g, '=>')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u2260/g, '!=')
    .replace(/\u00d7/g, 'x')
    .replace(/\u00f7/g, '/')
    .replace(/[\u2500\u2501\u2550]/g, '-')
    .replace(/[\u2502\u2503\u2551]/g, '|')
    .replace(/[\u250c\u2510\u2514\u2518\u251c\u2524\u252c\u2534\u253c\u2552-\u256c]/g, '+')
    .replace(/[\u2580-\u259f]/g, '#')
    .replace(/[\u2713\u2714\u2705]/g, '[ok]')
    .replace(/[\u2715\u2716\u2717\u2718\u274c]/g, '[x]')
    .replace(/\t/g, '    ');
  // WinAnsiEncoding supports ASCII + U+00A1..U+00FF plus bullet U+2022
  return text.replace(/[^\x09\x0a\x20-\x7e\u00a1-\u00ff\u2022]/g, '');
}

function htmlToPlainText(html) {
  let s = String(html || '');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<\/(tr|p|div|li|h[1-6])>/gi, '\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(td|th)>/gi, ' | ');
  s = s.replace(/<[^>]+>/g, '');
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s;
}

function parseDataUrlOrBase64(raw) {
  const str = normalizeText(raw).replace(/\s+/g, '');
  if (!str) return null;
  const commaIdx = str.indexOf(',');
  const payload = str.startsWith('data:') && commaIdx >= 0 ? str.slice(commaIdx + 1) : str;
  try {
    const buf = Buffer.from(payload, 'base64');
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

function getPngDimensions(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  return null;
}

function getJpegDimensions(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = buf[offset + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    const len = buf.readUInt16BE(offset + 2);
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      if (width > 0 && height > 0) return { width, height };
    }
    if (len < 2) break;
    offset += 2 + len;
  }
  return null;
}

function stripInlineMarkdown(text) {
  return String(text || '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '[Image: $1]')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1');
}

function wrapMonoLines(doc, text, maxWidth, fontSize) {
  doc.font('Courier').fontSize(fontSize);
  const rawLines = sanitizeForPdf(text).split('\n');
  const out = [];
  const charWidth = doc.widthOfString('M') || fontSize * 0.6;
  const maxChars = Math.max(20, Math.floor(maxWidth / charWidth));

  for (const rawLine of rawLines) {
    if (rawLine.length === 0) {
      out.push('');
      continue;
    }
    let idx = 0;
    while (idx < rawLine.length) {
      out.push(rawLine.slice(idx, idx + maxChars));
      idx += maxChars;
    }
  }
  return out;
}

function modeLabel(mode) {
  if (mode === 'code') return 'Code Only';
  if (mode === 'output') return 'Output Only';
  return 'Code + Output';
}

export function sanitizePdfFilename(rawTitle, mode = 'both') {
  const base = String(rawTitle || 'notebook')
    .trim()
    .replace(/\.ipynb$/i, '')
    .replace(/\.pdf$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  const stem = base || 'notebook';
  if (mode === 'code') return `${stem} - code.pdf`;
  if (mode === 'output') return `${stem} - output.pdf`;
  return `${stem}.pdf`;
}

/**
 * Renders a Jupyter/Colab notebook document into a crisp, print-ready PDF Buffer.
 * @param {object} options
 * @param {string} options.title
 * @param {object} options.notebook
 * @param {'both'|'code'|'output'} [options.mode='both']
 * @param {boolean} [options.includeMarkdown=true]
 * @returns {Promise<Buffer>}
 */
export function renderNotebookToPdf({
  title = 'Colab Notebook',
  notebook,
  mode = 'both',
  includeMarkdown = true,
}) {
  const validMode = mode === 'code' || mode === 'output' ? mode : 'both';
  const cells = Array.isArray(notebook?.cells) ? notebook.cells : [];

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: {
        top: PAGE_MARGIN_TOP,
        bottom: PAGE_MARGIN_BOTTOM,
        left: PAGE_MARGIN_X,
        right: PAGE_MARGIN_X,
      },
      bufferPages: true,
      autoFirstPage: true,
      info: {
        Title: sanitizeForPdf(title || 'Colab Notebook'),
        Author: 'DayOS Google Colab Runner',
        Creator: 'DayOS',
      },
    });

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const contentWidth = pageWidth - PAGE_MARGIN_X * 2;
    const bottomLimit = pageHeight - PAGE_MARGIN_BOTTOM - FOOTER_RESERVE;

    const ensureSpace = (needed) => {
      if (doc.y + needed > bottomLimit) {
        doc.addPage();
      }
    };

    const drawMonoBlock = ({
      text,
      label = '',
      bgColor = COLORS.codeBg,
      borderColor = COLORS.border,
      accentColor = COLORS.codeAccent,
      textColor = COLORS.ink,
      fontSize = 8,
    }) => {
      const padX = 10;
      const padY = 6;
      const lineGap = 2.2;
      const lineHeight = fontSize + lineGap;
      const innerWidth = contentWidth - padX * 2 - 4;
      const lines = wrapMonoLines(doc, text, innerWidth, fontSize);
      if (lines.length === 0) return;

      let idx = 0;
      let firstChunk = true;

      while (idx < lines.length) {
        const labelExtra = firstChunk && label ? 14 : 0;
        const available = bottomLimit - doc.y - padY * 2 - labelExtra;
        const maxFit = Math.floor(available / lineHeight);

        if (maxFit < 1) {
          doc.addPage();
          continue;
        }

        const slice = lines.slice(idx, idx + maxFit);
        const boxHeight = padY * 2 + labelExtra + slice.length * lineHeight;
        const startY = doc.y;

        // Background + hairline border + left accent bar
        doc
          .save()
          .roundedRect(PAGE_MARGIN_X, startY, contentWidth, boxHeight, 3)
          .fillAndStroke(bgColor, borderColor)
          .rect(PAGE_MARGIN_X, startY, 3, boxHeight)
          .fill(accentColor)
          .restore();

        let textY = startY + padY;
        if (firstChunk && label) {
          doc
            .font('Helvetica-Bold')
            .fontSize(7)
            .fillColor(accentColor)
            .text(sanitizeForPdf(label), PAGE_MARGIN_X + padX + 2, textY, {
              width: innerWidth,
              lineBreak: false,
            });
          textY += labelExtra;
        }

        doc.font('Courier').fontSize(fontSize).fillColor(textColor);
        for (const line of slice) {
          doc.text(line, PAGE_MARGIN_X + padX + 2, textY, {
            width: innerWidth,
            lineBreak: false,
          });
          textY += lineHeight;
        }

        doc.y = startY + boxHeight + 5;
        idx += slice.length;
        firstChunk = false;
      }
    };

    const drawImageBuffer = (buf, mimeType, label = '') => {
      const dims = mimeType === 'image/png' ? getPngDimensions(buf) : getJpegDimensions(buf);
      if (!dims || !dims.width || !dims.height) return false;

      const maxImgW = contentWidth - 16;
      const maxImgH = Math.min(430, bottomLimit - PAGE_MARGIN_TOP - 40);
      const scale = Math.min(1, maxImgW / dims.width, maxImgH / dims.height);
      const drawW = Math.max(40, dims.width * scale);
      const drawH = Math.max(30, dims.height * scale);
      const totalH = drawH + (label ? 18 : 8) + 8;

      ensureSpace(totalH);
      const startY = doc.y;

      if (label) {
        doc
          .font('Helvetica-Bold')
          .fontSize(7)
          .fillColor(COLORS.outAccent)
          .text(sanitizeForPdf(label), PAGE_MARGIN_X + 2, startY, {
            width: contentWidth,
            lineBreak: false,
          });
      }

      const imgTop = startY + (label ? 12 : 2);
      const imgX = PAGE_MARGIN_X + (contentWidth - drawW) / 2;

      doc
        .save()
        .roundedRect(PAGE_MARGIN_X, imgTop - 3, contentWidth, drawH + 10, 3)
        .fillAndStroke('#ffffff', COLORS.border)
        .restore();

      try {
        doc.image(buf, imgX, imgTop + 2, { width: drawW, height: drawH });
      } catch {
        return false;
      }

      doc.y = imgTop + drawH + 13;
      return true;
    };

    const drawMarkdown = (source) => {
      const lines = sanitizeForPdf(source).split('\n');
      let inFence = false;
      let fenceBuf = [];

      const flushFence = () => {
        if (fenceBuf.length > 0) {
          drawMonoBlock({
            text: fenceBuf.join('\n'),
            bgColor: COLORS.codeBg,
            borderColor: COLORS.border,
            accentColor: COLORS.subtle,
            textColor: COLORS.ink,
            fontSize: 7.8,
          });
          fenceBuf = [];
        }
      };

      for (const line of lines) {
        if (line.trim().startsWith('```')) {
          if (inFence) {
            flushFence();
            inFence = false;
          } else {
            inFence = true;
          }
          continue;
        }
        if (inFence) {
          fenceBuf.push(line);
          continue;
        }

        const trimmed = line.trim();
        if (!trimmed) {
          doc.y += 4;
          continue;
        }

        const headingMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
        if (headingMatch) {
          const level = headingMatch[1].length;
          const fontSize = level === 1 ? 14 : level === 2 ? 12 : level === 3 ? 10.5 : 9.5;
          const text = stripInlineMarkdown(headingMatch[2]);
          ensureSpace(fontSize + 12);
          doc.y += level === 1 ? 4 : 2;
          doc
            .font('Helvetica-Bold')
            .fontSize(fontSize)
            .fillColor(COLORS.ink)
            .text(text, PAGE_MARGIN_X, doc.y, { width: contentWidth });
          if (level <= 2) {
            const ruleY = doc.y + 1;
            doc
              .save()
              .moveTo(PAGE_MARGIN_X, ruleY)
              .lineTo(PAGE_MARGIN_X + contentWidth, ruleY)
              .lineWidth(level === 1 ? 0.8 : 0.4)
              .strokeColor(COLORS.border)
              .stroke()
              .restore();
            doc.y = ruleY + 5;
          } else {
            doc.y += 3;
          }
          continue;
        }

        const bulletMatch = /^[-*+]\s+(.*)$/.exec(trimmed);
        if (bulletMatch) {
          ensureSpace(14);
          doc
            .font('Helvetica')
            .fontSize(9.2)
            .fillColor(COLORS.ink)
            .text(`\u2022  ${stripInlineMarkdown(bulletMatch[1])}`, PAGE_MARGIN_X + 10, doc.y, {
              width: contentWidth - 10,
              lineGap: 1.5,
            });
          doc.y += 2;
          continue;
        }

        ensureSpace(14);
        doc
          .font('Helvetica')
          .fontSize(9.2)
          .fillColor(COLORS.ink)
          .text(stripInlineMarkdown(line), PAGE_MARGIN_X, doc.y, {
            width: contentWidth,
            lineGap: 1.6,
          });
        doc.y += 2;
      }

      flushFence();
      doc.y += 4;
    };

    // Header Banner
    const exportDate = new Date().toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: 'Asia/Kolkata',
    });
    const codeCount = cells.filter((c) => c.cell_type === 'code').length;
    const outputCellCount = cells.filter(
      (c) => c.cell_type === 'code' && Array.isArray(c.outputs) && c.outputs.length > 0
    ).length;

    const bannerH = 56;
    doc
      .save()
      .roundedRect(PAGE_MARGIN_X, PAGE_MARGIN_TOP, contentWidth, bannerH, 5)
      .fill(COLORS.bannerBg)
      .restore();

    doc
      .font('Helvetica-Bold')
      .fontSize(14)
      .fillColor(COLORS.bannerInk)
      .text(sanitizeForPdf(title || 'Colab Notebook'), PAGE_MARGIN_X + 16, PAGE_MARGIN_TOP + 13, {
        width: contentWidth - 32,
        ellipsis: true,
        lineBreak: false,
      });

    const subtitle = `${modeLabel(validMode)}  |  ${codeCount} code cell${codeCount === 1 ? '' : 's'} (${outputCellCount} with output)  |  Exported ${exportDate} IST`;
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(COLORS.bannerMuted)
      .text(sanitizeForPdf(subtitle), PAGE_MARGIN_X + 16, PAGE_MARGIN_TOP + 34, {
        width: contentWidth - 32,
        lineBreak: false,
      });

    doc.y = PAGE_MARGIN_TOP + bannerH + 14;

    let renderedAny = false;
    let codeIndex = 0;

    for (const cell of cells) {
      if (cell.cell_type === 'markdown') {
        if (!includeMarkdown) continue;
        const src = normalizeText(cell.source).trim();
        if (!src) continue;
        drawMarkdown(src);
        renderedAny = true;
        continue;
      }

      if (cell.cell_type !== 'code') continue;
      codeIndex++;
      const execLabel = cell.execution_count ? `${cell.execution_count}` : `${codeIndex}`;
      const source = normalizeText(cell.source);
      const outputs = Array.isArray(cell.outputs) ? cell.outputs : [];

      if (validMode === 'output' && outputs.length === 0) continue;

      if (validMode !== 'output' && source.trim().length > 0) {
        drawMonoBlock({
          text: source,
          label: `In [${execLabel}]`,
          bgColor: COLORS.codeBg,
          borderColor: COLORS.border,
          accentColor: COLORS.codeAccent,
          textColor: COLORS.ink,
          fontSize: 8,
        });
        renderedAny = true;
      }

      if (validMode === 'code' || outputs.length === 0) {
        doc.y += 4;
        continue;
      }

      if (validMode === 'output') {
        ensureSpace(16);
        doc
          .font('Helvetica-Bold')
          .fontSize(7.5)
          .fillColor(COLORS.codeAccent)
          .text(`Cell [${execLabel}] Output`, PAGE_MARGIN_X, doc.y, {
            width: contentWidth,
            lineBreak: false,
          });
        doc.y += 11;
      }

      for (const out of outputs) {
        if (!out) continue;

        if (out.output_type === 'stream') {
          const text = normalizeText(out.text);
          if (!text.trim()) continue;
          const isErr = out.name === 'stderr';
          drawMonoBlock({
            text,
            label: isErr ? 'stderr' : 'stdout',
            bgColor: isErr ? COLORS.errBg : COLORS.outBg,
            borderColor: isErr ? COLORS.errBorder : COLORS.border,
            accentColor: isErr ? COLORS.errAccent : COLORS.outAccent,
            textColor: isErr ? COLORS.errInk : COLORS.ink,
            fontSize: 7.8,
          });
          renderedAny = true;
          continue;
        }

        if (out.output_type === 'error') {
          const header = `${out.ename || 'Error'}: ${out.evalue || ''}`.trim();
          const tb = Array.isArray(out.traceback) ? out.traceback.join('\n') : '';
          drawMonoBlock({
            text: tb || header,
            label: header.slice(0, 90),
            bgColor: COLORS.errBg,
            borderColor: COLORS.errBorder,
            accentColor: COLORS.errAccent,
            textColor: COLORS.errInk,
            fontSize: 7.6,
          });
          renderedAny = true;
          continue;
        }

        const data = out.data && typeof out.data === 'object' ? out.data : {};
        const outBadge = out.output_type === 'execute_result' ? `Out [${out.execution_count ?? execLabel}]` : 'Display';
        let drewRich = false;

        if (data['image/png']) {
          const buf = parseDataUrlOrBase64(data['image/png']);
          if (buf && drawImageBuffer(buf, 'image/png', outBadge)) {
            drewRich = true;
            renderedAny = true;
          }
        } else if (data['image/jpeg'] || data['image/jpg']) {
          const buf = parseDataUrlOrBase64(data['image/jpeg'] || data['image/jpg']);
          if (buf && drawImageBuffer(buf, 'image/jpeg', outBadge)) {
            drewRich = true;
            renderedAny = true;
          }
        }

        if (data['text/plain']) {
          const plain = normalizeText(data['text/plain']);
          const isFigurePlaceholder = drewRich && /^\s*<(Figure size|IPython\.core\.display)/i.test(plain);
          if (plain.trim() && !isFigurePlaceholder) {
            drawMonoBlock({
              text: plain,
              label: drewRich ? '' : outBadge,
              bgColor: COLORS.outBg,
              borderColor: COLORS.border,
              accentColor: COLORS.outAccent,
              textColor: COLORS.ink,
              fontSize: 7.8,
            });
            renderedAny = true;
            drewRich = true;
          }
        }

        if (!drewRich && data['text/html']) {
          const text = htmlToPlainText(normalizeText(data['text/html']));
          if (text) {
            drawMonoBlock({
              text,
              label: outBadge,
              bgColor: COLORS.outBg,
              borderColor: COLORS.border,
              accentColor: COLORS.outAccent,
              textColor: COLORS.ink,
              fontSize: 7.6,
            });
            renderedAny = true;
            drewRich = true;
          }
        }

        if (!drewRich && data['application/json'] !== undefined) {
          const jsonText =
            typeof data['application/json'] === 'string'
              ? data['application/json']
              : JSON.stringify(data['application/json'], null, 2);
          drawMonoBlock({
            text: jsonText,
            label: outBadge,
            bgColor: COLORS.outBg,
            borderColor: COLORS.border,
            accentColor: COLORS.outAccent,
            textColor: COLORS.ink,
            fontSize: 7.6,
          });
          renderedAny = true;
        }
      }

      doc.y += 5;
    }

    if (!renderedAny) {
      doc
        .font('Helvetica')
        .fontSize(10)
        .fillColor(COLORS.subtle)
        .text(
          validMode === 'output'
            ? 'No cell outputs were found in this notebook yet. Run cells first or choose "Code + Output" / "Code Only".'
            : 'This notebook has no content to export.',
          PAGE_MARGIN_X,
          doc.y + 12,
          { width: contentWidth }
        );
    }

    // Stamp page footers
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const footerY = pageHeight - PAGE_MARGIN_BOTTOM + 6;
      doc
        .save()
        .moveTo(PAGE_MARGIN_X, footerY - 6)
        .lineTo(pageWidth - PAGE_MARGIN_X, footerY - 6)
        .lineWidth(0.4)
        .strokeColor(COLORS.border)
        .stroke()
        .restore();

      doc
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor(COLORS.subtle)
        .text(
          sanitizeForPdf(`${title || 'Colab Notebook'}  -  ${modeLabel(validMode)}`),
          PAGE_MARGIN_X,
          footerY,
          { width: contentWidth - 80, ellipsis: true, lineBreak: false }
        )
        .text(
          `Page ${i - range.start + 1} of ${range.count}`,
          PAGE_MARGIN_X,
          footerY,
          { width: contentWidth, align: 'right', lineBreak: false }
        );
    }

    doc.end();
  });
}
