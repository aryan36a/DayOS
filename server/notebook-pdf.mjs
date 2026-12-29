import PDFDocument from 'pdfkit';

const PAGE_MARGIN_X = 36;
const PAGE_MARGIN_TOP = 34;
const PAGE_MARGIN_BOTTOM = 34;
const FOOTER_RESERVE = 20;

const COLORS = {
  ink: '#18181b',
  muted: '#52525b',
  subtle: '#71717a',
  border: '#d4d4d8',
  rule: '#e4e4e7',
  codeBg: '#f8fafc',
  codeAccent: '#0369a1',
  outBg: '#ffffff',
  outAccent: '#15803d',
  errBg: '#fef2f2',
  errBorder: '#fca5a5',
  errAccent: '#dc2626',
  errInk: '#991b1b',
  headerAccent: '#0f172a',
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
  const cleaned = sanitizeForPdf(text).replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  if (!cleaned) return [];
  const rawLines = cleaned.split('\n');
  const out = [];
  const charWidth = doc.widthOfString('M') || fontSize * 0.6;
  const maxChars = Math.max(24, Math.floor(maxWidth / charWidth));

  for (const rawLine of rawLines) {
    if (rawLine.length === 0) {
      out.push('');
      continue;
    }
    // Trim trailing spaces to avoid unnecessary blank wraps
    const trimmedRight = rawLine.replace(/\s+$/, '');
    let idx = 0;
    while (idx < trimmedRight.length) {
      out.push(trimmedRight.slice(idx, idx + maxChars));
      idx += maxChars;
    }
  }
  return out;
}

function formatDisplayTitle(rawTitle) {
  const cleaned = String(rawTitle || 'Colab Notebook')
    .trim()
    .replace(/\.(ipynb|pdf)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/([A-Za-z0-9])-([A-Za-z0-9])/g, '$1 $2')
    .replace(/\b(assignemnt|assignmnet|asignment|assigment|assignement|assignment|lab|exp|experiment|practical|unit|chapter|task|hw|homework)(\d+)\b/gi, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Colab Notebook';
  return cleaned
    .split(' ')
    .map((word) => {
      if (word === '-' || word === '&' || word === '+') return word;
      if (/^(assignemnt|assignmnet|asignment|assigment|assignement)$/i.test(word)) {
        return 'Assignment';
      }
      if (/^[A-Z0-9]{2,}$/.test(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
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
 * Group consecutive non-error text outputs inside a single code cell so stdout
 * and display_data tables flow cleanly under one compact "Output:" block.
 */
function buildOutputSegments(outputs) {
  const segments = [];
  let textBuf = [];

  const flushText = () => {
    const joined = textBuf
      .map((t) => t.replace(/\n+$/, ''))
      .filter((t) => t.trim().length > 0)
      .join('\n');
    if (joined) {
      segments.push({ kind: 'text', text: joined });
    }
    textBuf = [];
  };

  for (const out of outputs) {
    if (!out) continue;

    if (out.output_type === 'stream') {
      const text = normalizeText(out.text);
      if (!text.trim()) continue;
      if (out.name === 'stderr') {
        flushText();
        segments.push({ kind: 'error', label: 'stderr', text });
      } else {
        textBuf.push(text);
      }
      continue;
    }

    if (out.output_type === 'error') {
      flushText();
      const header = `${out.ename || 'Error'}: ${out.evalue || ''}`.trim();
      const tb = Array.isArray(out.traceback) ? out.traceback.join('\n') : '';
      segments.push({ kind: 'error', label: header.slice(0, 90), text: tb || header });
      continue;
    }

    const data = out.data && typeof out.data === 'object' ? out.data : {};
    let drewImage = false;

    if (data['image/png']) {
      const buf = parseDataUrlOrBase64(data['image/png']);
      if (buf) {
        flushText();
        segments.push({ kind: 'image', mimeType: 'image/png', buf });
        drewImage = true;
      }
    } else if (data['image/jpeg'] || data['image/jpg']) {
      const buf = parseDataUrlOrBase64(data['image/jpeg'] || data['image/jpg']);
      if (buf) {
        flushText();
        segments.push({ kind: 'image', mimeType: 'image/jpeg', buf });
        drewImage = true;
      }
    }

    if (data['text/plain']) {
      const plain = normalizeText(data['text/plain']);
      const isPlaceholder = drewImage && /^\s*<(Figure size|IPython\.core\.display)/i.test(plain);
      if (plain.trim() && !isPlaceholder) {
        textBuf.push(plain);
        continue;
      }
    }

    if (!drewImage && data['text/html']) {
      const text = htmlToPlainText(normalizeText(data['text/html']));
      if (text) {
        textBuf.push(text);
        continue;
      }
    }

    if (!drewImage && data['application/json'] !== undefined) {
      const jsonText =
        typeof data['application/json'] === 'string'
          ? data['application/json']
          : JSON.stringify(data['application/json'], null, 2);
      if (jsonText.trim()) textBuf.push(jsonText);
    }
  }

  flushText();
  return segments;
}

/**
 * Renders a Jupyter/Colab notebook document into a compact, print-ready A4 PDF Buffer.
 * Uses bottom margin 0 on the PDFDocument instance and manages page breaks manually
 * so pdfkit never spawns phantom blank pages when drawing footers.
 */
export function renderNotebookToPdf({
  title = 'Colab Notebook',
  notebook,
  mode = 'both',
  includeMarkdown = true,
}) {
  const validMode = mode === 'code' || mode === 'output' ? mode : 'both';
  const cells = Array.isArray(notebook?.cells) ? notebook.cells : [];
  const displayTitle = formatDisplayTitle(title);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: {
        top: PAGE_MARGIN_TOP,
        bottom: 0, // Managed manually below so footers never trigger auto-addPage()
        left: PAGE_MARGIN_X,
        right: PAGE_MARGIN_X,
      },
      bufferPages: true,
      autoFirstPage: true,
      info: {
        Title: sanitizeForPdf(displayTitle),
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

    const addNextPage = () => {
      doc.addPage();
      doc.y = PAGE_MARGIN_TOP;
    };

    const ensureSpace = (needed) => {
      if (doc.y + needed > bottomLimit) {
        addNextPage();
      }
    };

    const drawSectionLabel = (text, color) => {
      ensureSpace(24);
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(color)
        .text(sanitizeForPdf(text), PAGE_MARGIN_X, doc.y, {
          width: contentWidth,
          lineBreak: false,
        });
      doc.y += 11;
    };

    const drawMonoBlock = ({
      text,
      bgColor = COLORS.codeBg,
      borderColor = COLORS.border,
      accentColor = COLORS.codeAccent,
      textColor = COLORS.ink,
      fontSize = 7.2,
      lineGap = 1.25,
      padX = 8,
      padY = 5,
      sectionLabel = '',
      continuedSuffix = '',
      labelColor = accentColor,
    }) => {
      const lineHeight = fontSize + lineGap;
      const innerWidth = contentWidth - padX * 2 - 4;
      const lines = wrapMonoLines(doc, text, innerWidth, fontSize);
      if (lines.length === 0) return;

      let idx = 0;
      let firstChunk = true;

      while (idx < lines.length) {
        const headerH = firstChunk ? (sectionLabel ? 12 : 0) : (continuedSuffix ? 10 : 0);
        const available = bottomLimit - doc.y - headerH - padY * 2;
        const maxFit = Math.floor(available / lineHeight);

        if (maxFit < 2 && doc.y > PAGE_MARGIN_TOP + 20) {
          addNextPage();
          continue;
        }
        const safeFit = Math.max(1, maxFit);
        const slice = lines.slice(idx, idx + safeFit);

        if (firstChunk && sectionLabel) {
          doc
            .font('Helvetica-Bold')
            .fontSize(7.8)
            .fillColor(labelColor)
            .text(sanitizeForPdf(sectionLabel), PAGE_MARGIN_X, doc.y, {
              width: contentWidth,
              lineBreak: false,
            });
          doc.y += 11;
        } else if (!firstChunk && continuedSuffix) {
          doc
            .font('Helvetica')
            .fontSize(6.8)
            .fillColor(COLORS.subtle)
            .text(sanitizeForPdf(continuedSuffix), PAGE_MARGIN_X, doc.y, {
              width: contentWidth,
              lineBreak: false,
            });
          doc.y += 9;
        }

        const boxHeight = padY * 2 + slice.length * lineHeight;
        const startY = doc.y;

        doc
          .save()
          .roundedRect(PAGE_MARGIN_X, startY, contentWidth, boxHeight, 2.5)
          .fillAndStroke(bgColor, borderColor)
          .rect(PAGE_MARGIN_X, startY, 2.5, boxHeight)
          .fill(accentColor)
          .restore();

        let textY = startY + padY + 0.5;
        doc.font('Courier').fontSize(fontSize).fillColor(textColor);
        for (const line of slice) {
          doc.text(line, PAGE_MARGIN_X + padX + 1.5, textY, {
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

    const drawImageBuffer = (buf, mimeType) => {
      const dims = mimeType === 'image/png' ? getPngDimensions(buf) : getJpegDimensions(buf);
      if (!dims || !dims.width || !dims.height) return false;

      const maxImgW = contentWidth - 16;
      const maxImgH = Math.min(340, bottomLimit - PAGE_MARGIN_TOP - 30);
      const scale = Math.min(1, maxImgW / dims.width, maxImgH / dims.height);
      const drawW = Math.max(40, dims.width * scale);
      const drawH = Math.max(30, dims.height * scale);
      const totalH = drawH + 10;

      ensureSpace(totalH);
      const startY = doc.y;
      const imgX = PAGE_MARGIN_X + (contentWidth - drawW) / 2;

      doc
        .save()
        .roundedRect(PAGE_MARGIN_X, startY, contentWidth, drawH + 8, 2.5)
        .fillAndStroke('#ffffff', COLORS.border)
        .restore();

      try {
        doc.image(buf, imgX, startY + 4, { width: drawW, height: drawH });
      } catch {
        return false;
      }

      doc.y = startY + drawH + 13;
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
            fontSize: 7.1,
            lineGap: 1.2,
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
          doc.y += 2;
          continue;
        }

        const headingMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
        if (headingMatch) {
          const level = headingMatch[1].length;
          const fontSize = level === 1 ? 11.5 : level === 2 ? 10 : 9;
          const text = stripInlineMarkdown(headingMatch[2]);
          ensureSpace(fontSize + 8);
          doc
            .font('Helvetica-Bold')
            .fontSize(fontSize)
            .fillColor(COLORS.ink)
            .text(text, PAGE_MARGIN_X, doc.y, { width: contentWidth });
          doc.y += 2;
          continue;
        }

        const bulletMatch = /^[-*+]\s+(.*)$/.exec(trimmed);
        if (bulletMatch) {
          ensureSpace(11);
          doc
            .font('Helvetica')
            .fontSize(8.2)
            .fillColor(COLORS.muted)
            .text(`\u2022  ${stripInlineMarkdown(bulletMatch[1])}`, PAGE_MARGIN_X + 8, doc.y, {
              width: contentWidth - 8,
              lineGap: 1.2,
            });
          doc.y += 1.5;
          continue;
        }

        ensureSpace(11);
        doc
          .font('Helvetica')
          .fontSize(8.2)
          .fillColor(COLORS.muted)
          .text(stripInlineMarkdown(line), PAGE_MARGIN_X, doc.y, {
            width: contentWidth,
            lineGap: 1.2,
          });
        doc.y += 1.5;
      }

      flushFence();
      doc.y += 4;
    };

    // Clean, minimal header
    const codeCount = cells.filter((c) => c.cell_type === 'code').length;

    const headerY = PAGE_MARGIN_TOP;
    doc
      .font('Helvetica-Bold')
      .fontSize(19)
      .fillColor(COLORS.headerAccent)
      .text(sanitizeForPdf(displayTitle), PAGE_MARGIN_X, headerY, {
        width: contentWidth,
        ellipsis: true,
        lineBreak: false,
      });

    const ruleY = headerY + 26;
    doc
      .save()
      .moveTo(PAGE_MARGIN_X, ruleY)
      .lineTo(PAGE_MARGIN_X + contentWidth, ruleY)
      .lineWidth(0.6)
      .strokeColor(COLORS.border)
      .stroke()
      .moveTo(PAGE_MARGIN_X, ruleY)
      .lineTo(PAGE_MARGIN_X + 64, ruleY)
      .lineWidth(2)
      .strokeColor(COLORS.headerAccent)
      .stroke()
      .restore();
    doc.y = ruleY + 14;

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
      const source = normalizeText(cell.source);
      const outputs = Array.isArray(cell.outputs) ? cell.outputs : [];
      const segments = validMode === 'code' ? [] : buildOutputSegments(outputs);

      if (validMode === 'output' && segments.length === 0) continue;

      if (validMode !== 'output' && source.trim().length > 0) {
        drawMonoBlock({
          text: source,
          sectionLabel: codeCount > 1 ? `Code [${codeIndex}]:` : 'Code:',
          continuedSuffix: codeCount > 1 ? `Code [${codeIndex}] (cont.):` : 'Code (cont.):',
          bgColor: COLORS.codeBg,
          borderColor: COLORS.border,
          accentColor: COLORS.codeAccent,
          labelColor: COLORS.codeAccent,
          textColor: COLORS.ink,
          fontSize: 7.2,
          lineGap: 1.2,
        });
        renderedAny = true;
      }

      if (validMode === 'code' || segments.length === 0) {
        doc.y += 3;
        continue;
      }

      const outputHeading = codeCount > 1 ? `Output [${codeIndex}]:` : 'Output:';
      let printedHeading = false;

      for (const seg of segments) {
        if (seg.kind === 'image') {
          if (!printedHeading) {
            drawSectionLabel(outputHeading, COLORS.outAccent);
            printedHeading = true;
          }
          if (drawImageBuffer(seg.buf, seg.mimeType)) {
            renderedAny = true;
          }
          continue;
        }

        if (seg.kind === 'error') {
          drawMonoBlock({
            text: seg.text,
            sectionLabel: !printedHeading ? `${outputHeading} ${seg.label}` : seg.label,
            continuedSuffix: `${seg.label} (cont.):`,
            bgColor: COLORS.errBg,
            borderColor: COLORS.errBorder,
            accentColor: COLORS.errAccent,
            labelColor: COLORS.errAccent,
            textColor: COLORS.errInk,
            fontSize: 6.9,
            lineGap: 1.1,
          });
          printedHeading = true;
          renderedAny = true;
          continue;
        }

        if (seg.kind === 'text') {
          drawMonoBlock({
            text: seg.text,
            sectionLabel: !printedHeading ? outputHeading : '',
            continuedSuffix: codeCount > 1 ? `Output [${codeIndex}] (cont.):` : 'Output (cont.):',
            bgColor: COLORS.outBg,
            borderColor: COLORS.border,
            accentColor: COLORS.outAccent,
            labelColor: COLORS.outAccent,
            textColor: COLORS.ink,
            fontSize: 6.8,
            lineGap: 1.05,
            padX: 8,
            padY: 4.5,
          });
          printedHeading = true;
          renderedAny = true;
        }
      }

      doc.y += 5;
    }

    if (!renderedAny) {
      doc
        .font('Helvetica')
        .fontSize(9.5)
        .fillColor(COLORS.subtle)
        .text(
          validMode === 'output'
            ? 'No cell outputs were found in this notebook yet. Run cells first or choose "Code + Output" / "Code Only".'
            : 'This notebook has no content to export.',
          PAGE_MARGIN_X,
          doc.y + 8,
          { width: contentWidth }
        );
    }

    // Stamp page footers safely (bottom margin is already 0 so no phantom pages are created)
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const footerY = pageHeight - PAGE_MARGIN_BOTTOM - 2;
      doc
        .save()
        .moveTo(PAGE_MARGIN_X, footerY - 5)
        .lineTo(pageWidth - PAGE_MARGIN_X, footerY - 5)
        .lineWidth(0.4)
        .strokeColor(COLORS.rule)
        .stroke()
        .restore();

      doc
        .font('Helvetica')
        .fontSize(7)
        .fillColor(COLORS.subtle)
        .text(sanitizeForPdf(displayTitle), PAGE_MARGIN_X, footerY, {
          width: contentWidth - 80,
          ellipsis: true,
          lineBreak: false,
        })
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
