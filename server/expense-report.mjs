import ExcelJS from 'exceljs';

const THEME = {
  navy: 'FF0F172A',
  navySoft: 'FF1E293B',
  slateText: 'FF0F172A',
  mutedText: 'FF64748B',
  lightText: 'FF94A3B8',
  border: 'FFE2E8F0',
  borderStrong: 'FFCBD5E1',
  surface: 'FFFFFFFF',
  zebra: 'FFF8FAFC',
  headerFill: 'FF1E293B',
  subHeaderFill: 'FFE2E8F0',
  accentIndigo: 'FF4F46E5',
  accentIndigoBg: 'FFEEF2FF',
  emerald: 'FF059669',
  emeraldBg: 'FFECFDF5',
  rose: 'FFE11D48',
  roseBg: 'FFFFF1F2',
  amber: 'FFD97706',
  amberBg: 'FFFFFBEB',
  sky: 'FF0284C7',
  skyBg: 'FFF0F9FF',
};

const FONT_NAME = 'Segoe UI';

const DEFAULT_EXPENSE_CATEGORIES = [
  'Food & Mess',
  'Travel & Commute',
  'College & Books',
  'Subscriptions',
  'Shopping',
  'Entertainment',
  'Health',
  'Misc',
];

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function sanitizeCurrencySymbol(symbol) {
  const clean = String(symbol || '₹').replace(/"/g, '').trim();
  return clean || '₹';
}

function currencyFmt(symbol, decimals = 2) {
  const sym = sanitizeCurrencySymbol(symbol);
  const dec = decimals > 0 ? `.${'0'.repeat(decimals)}` : '';
  return `"${sym}"#,##0${dec};-"${sym}"#,##0${dec};"${sym}"0${dec}`;
}

function parseISODateUTC(iso) {
  const match = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return new Date(Date.UTC(2026, 0, 1));
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function dayShortFromISO(iso) {
  const d = parseISODateUTC(iso);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
}

function formatMonthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (!y || !m || m < 1 || m > 12) return ym;
  return `${names[m - 1]} ${y}`;
}

function enumerateMonths(startYM, endYM) {
  const [sy, sm] = startYM.split('-').map(Number);
  const [ey, em] = endYM.split('-').map(Number);
  if (!sy || !sm || !ey || !em) return [startYM].filter(Boolean);
  const out = [];
  let y = sy;
  let m = sm;
  let guard = 0;
  while ((y < ey || (y === ey && m <= em)) && guard < 120) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
    guard++;
  }
  return out;
}

function colLetter(n) {
  let num = n;
  let s = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    num = Math.floor((num - 1) / 26);
  }
  return s;
}

function applyThinBorder(cell, color = THEME.border) {
  cell.border = {
    top: { style: 'thin', color: { argb: color } },
    left: { style: 'thin', color: { argb: color } },
    bottom: { style: 'thin', color: { argb: color } },
    right: { style: 'thin', color: { argb: color } },
  };
}

function styleBanner(ws, lastCol, title, subtitle) {
  ws.mergeCells(1, 1, 1, lastCol);
  ws.mergeCells(2, 1, 2, lastCol);
  ws.getRow(1).height = 34;
  ws.getRow(2).height = 20;

  const tCell = ws.getCell(1, 1);
  tCell.value = title;
  tCell.font = { name: FONT_NAME, size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
  tCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.navy } };
  tCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  const sCell = ws.getCell(2, 1);
  sCell.value = subtitle;
  sCell.font = { name: FONT_NAME, size: 9.5, italic: false, color: { argb: 'FFCBD5E1' } };
  sCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.navySoft } };
  sCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  // Accent stripe along bottom of subtitle
  for (let c = 1; c <= lastCol; c++) {
    ws.getCell(2, c).border = {
      bottom: { style: 'medium', color: { argb: THEME.accentIndigo } },
    };
  }
}

function styleTableHeader(row, startCol, endCol, fillArgb = THEME.headerFill) {
  row.height = 24;
  for (let c = startCol; c <= endCol; c++) {
    const cell = row.getCell(c);
    cell.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: fillArgb } },
      bottom: { style: 'medium', color: { argb: THEME.accentIndigo } },
      left: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } },
    };
  }
}

function styleSectionTitle(ws, rowIdx, startCol, endCol, text) {
  ws.mergeCells(rowIdx, startCol, rowIdx, endCol);
  const cell = ws.getCell(rowIdx, startCol);
  cell.value = text;
  cell.font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: THEME.slateText } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.zebra } };
  cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(rowIdx).height = 22;
  for (let c = startCol; c <= endCol; c++) {
    ws.getCell(rowIdx, c).border = {
      bottom: { style: 'medium', color: { argb: THEME.accentIndigo } },
    };
  }
}

function configurePrint(ws, orientation = 'landscape', fitToWidth = 1) {
  ws.pageSetup = {
    orientation,
    paperSize: 9, // A4
    fitToPage: true,
    fitToWidth,
    fitToHeight: 0,
    margins: {
      left: 0.35,
      right: 0.35,
      top: 0.45,
      bottom: 0.45,
      header: 0.2,
      footer: 0.2,
    },
  };
  ws.headerFooter = {
    oddFooter: '&LDayOS Expense Report&CPage &P of &N&RGenerated &D',
  };
}

/**
 * Generates a styled, formula-driven multi-sheet Excel expense report.
 * Returns a Buffer containing the .xlsx workbook bytes.
 */
export async function buildExpenseWorkbookBuffer({
  transactions = [],
  settings = {},
  scopeLabel = 'All Time',
  userName = 'Student',
  monthCountOverride = null,
}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'DayOS';
  wb.lastModifiedBy = 'DayOS';
  wb.created = new Date();
  wb.modified = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  const sym = sanitizeCurrencySymbol(settings.currencySymbol || '₹');
  const moneyFmt = currencyFmt(sym, 2);
  const moneyFmt0 = currencyFmt(sym, 0);
  const pctFmt = '0.0%';
  const monthlyBudget = Number(settings.monthlyBudget) || 0;
  const categoryBudgets = settings.categoryBudgets && typeof settings.categoryBudgets === 'object'
    ? settings.categoryBudgets
    : {};

  // Chronological order (oldest -> newest) so running balance flows naturally
  const sortedTx = [...transactions].sort((a, b) => {
    const dc = String(a.date || '').localeCompare(String(b.date || ''));
    if (dc !== 0) return dc;
    return (Number(a.id) || 0) - (Number(b.id) || 0);
  });

  const expenses = sortedTx.filter((t) => t.type !== 'income');
  const incomes = sortedTx.filter((t) => t.type === 'income');

  const totalExpense = round2(expenses.reduce((s, t) => s + Number(t.amount || 0), 0));
  const totalIncome = round2(incomes.reduce((s, t) => s + Number(t.amount || 0), 0));
  const netCashflow = round2(totalIncome - totalExpense);
  const savingsRate = totalIncome > 0 ? netCashflow / totalIncome : 0;

  // Determine months covered
  const txMonths = sortedTx.map((t) => String(t.date || '').slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort();
  const todayStr = new Date().toISOString().slice(0, 10);
  const months = txMonths.length > 0
    ? enumerateMonths(txMonths[0], txMonths[txMonths.length - 1])
    : [todayStr.slice(0, 7)];
  const monthsCovered = monthCountOverride || months.length || 1;
  const totalBudget = round2(monthlyBudget * monthsCovered);

  // Active day span for avg daily spend
  let spanDays = 1;
  if (sortedTx.length >= 2) {
    const first = parseISODateUTC(sortedTx[0].date);
    const last = parseISODateUTC(sortedTx[sortedTx.length - 1].date);
    spanDays = Math.max(1, Math.round((last - first) / 86400000) + 1);
  } else if (monthCountOverride === 1) {
    const [yy, mm] = months[0].split('-').map(Number);
    spanDays = new Date(yy, mm, 0).getDate();
  }
  const avgDailySpend = totalExpense / spanDays;

  // Category & Payment Mode & Income Source sets
  const expCatSet = new Set(DEFAULT_EXPENSE_CATEGORIES);
  for (const k of Object.keys(categoryBudgets)) if (k) expCatSet.add(k);
  for (const t of expenses) if (t.category) expCatSet.add(t.category);
  const expCategories = Array.from(expCatSet);

  const expByCat = {};
  const expCountByCat = {};
  for (const t of expenses) {
    const cat = t.category || 'Misc';
    expByCat[cat] = round2((expByCat[cat] || 0) + Number(t.amount || 0));
    expCountByCat[cat] = (expCountByCat[cat] || 0) + 1;
  }

  const modeSet = new Set(['UPI', 'Cash', 'Card', 'Bank Transfer']);
  const expByMode = {};
  const expCountByMode = {};
  for (const t of expenses) {
    const mode = t.payment_mode || 'UPI';
    modeSet.add(mode);
    expByMode[mode] = round2((expByMode[mode] || 0) + Number(t.amount || 0));
    expCountByMode[mode] = (expCountByMode[mode] || 0) + 1;
  }
  const paymentModes = Array.from(modeSet);

  const incSrcSet = new Set();
  const incByCat = {};
  const incCountByCat = {};
  for (const t of incomes) {
    const cat = t.category || 'Other';
    incSrcSet.add(cat);
    incByCat[cat] = round2((incByCat[cat] || 0) + Number(t.amount || 0));
    incCountByCat[cat] = (incCountByCat[cat] || 0) + 1;
  }
  const incomeSources = incSrcSet.size > 0 ? Array.from(incSrcSet) : ['Allowance'];

  // Create sheets in executive order
  const wsOverview = wb.addWorksheet('Overview', {
    views: [{ showGridLines: false }],
    properties: { tabColor: { argb: THEME.accentIndigo } },
  });
  const wsTx = wb.addWorksheet('Transactions', {
    views: [{ state: 'frozen', ySplit: 4 }],
    properties: { tabColor: { argb: THEME.navySoft } },
  });
  const wsMonthly = wb.addWorksheet('Monthly Trend', {
    views: [{ state: 'frozen', ySplit: 4 }],
    properties: { tabColor: { argb: THEME.sky } },
  });
  const wsMatrix = wb.addWorksheet('Category Matrix', {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 4 }],
    properties: { tabColor: { argb: THEME.amber } },
  });
  const wsInsights = wb.addWorksheet('Insights & Daily', {
    views: [{ showGridLines: false }],
    properties: { tabColor: { argb: THEME.emerald } },
  });

  // =========================================================================
  // SHEET 2: TRANSACTIONS (built first conceptually so row bounds are exact)
  // =========================================================================
  const txHeaderRowIdx = 4;
  const txStartRow = 5;
  const txLastRow = sortedTx.length > 0 ? txStartRow + sortedTx.length - 1 : txStartRow;
  const txRef = (col) => `'Transactions'!$${col}$${txStartRow}:$${col}$${txLastRow}`;
  const hasTx = sortedTx.length > 0;

  styleBanner(
    wsTx,
    12,
    'TRANSACTION LEDGER',
    `${userName}  ·  ${scopeLabel}  ·  ${sortedTx.length} entries (chronological oldest → newest for running balance)`
  );
  wsTx.getRow(3).height = 10;

  const txHeaders = [
    '#',
    'Date',
    'Day',
    'Month',
    'Type',
    'Title / Merchant',
    'Category',
    'Payment Mode',
    'Amount',
    'Signed Cashflow',
    'Running Balance',
    'Notes',
  ];
  const txHeaderRow = wsTx.getRow(txHeaderRowIdx);
  txHeaders.forEach((h, i) => {
    txHeaderRow.getCell(i + 1).value = h;
  });
  styleTableHeader(txHeaderRow, 1, 12);

  let runningBal = 0;
  if (hasTx) {
    sortedTx.forEach((t, idx) => {
      const r = txStartRow + idx;
      const row = wsTx.getRow(r);
      row.height = 20;
      const isIncome = t.type === 'income';
      const amt = round2(Number(t.amount || 0));
      const signed = isIncome ? amt : -amt;
      runningBal = round2(runningBal + signed);
      const dayStr = dayShortFromISO(t.date);
      const monthStr = String(t.date || '').slice(0, 7);

      row.getCell(1).value = idx + 1;
      row.getCell(2).value = parseISODateUTC(t.date);
      row.getCell(3).value = { formula: `TEXT(B${r},"ddd")`, result: dayStr };
      row.getCell(4).value = { formula: `TEXT(B${r},"yyyy-mm")`, result: monthStr };
      row.getCell(5).value = isIncome ? 'Income' : 'Expense';
      row.getCell(6).value = String(t.title || '');
      row.getCell(7).value = String(t.category || (isIncome ? 'Other' : 'Misc'));
      row.getCell(8).value = String(t.payment_mode || 'UPI');
      row.getCell(9).value = amt;
      row.getCell(10).value = { formula: `IF(E${r}="Income",I${r},-I${r})`, result: signed };
      row.getCell(11).value = {
        formula: idx === 0 ? `J${r}` : `K${r - 1}+J${r}`,
        result: runningBal,
      };
      row.getCell(12).value = String(t.notes || '');

      const zebraBg = idx % 2 === 1 ? THEME.zebra : THEME.surface;
      for (let c = 1; c <= 12; c++) {
        const cell = row.getCell(c);
        cell.font = { name: FONT_NAME, size: 9.5, color: { argb: THEME.slateText } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebraBg } };
        cell.alignment = { vertical: 'middle' };
        applyThinBorder(cell);
      }

      row.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
      row.getCell(1).font = { name: FONT_NAME, size: 9, color: { argb: THEME.mutedText } };
      row.getCell(2).numFmt = 'yyyy-mm-dd';
      row.getCell(2).alignment = { vertical: 'middle', horizontal: 'center' };
      row.getCell(3).alignment = { vertical: 'middle', horizontal: 'center' };
      row.getCell(3).font = { name: FONT_NAME, size: 9, color: { argb: THEME.mutedText } };
      row.getCell(4).alignment = { vertical: 'middle', horizontal: 'center' };
      row.getCell(4).font = { name: FONT_NAME, size: 9, color: { argb: THEME.mutedText } };

      const typeCell = row.getCell(5);
      typeCell.alignment = { vertical: 'middle', horizontal: 'center' };
      typeCell.font = {
        name: FONT_NAME,
        size: 9,
        bold: true,
        color: { argb: isIncome ? THEME.emerald : THEME.rose },
      };
      typeCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: isIncome ? THEME.emeraldBg : THEME.roseBg },
      };

      row.getCell(8).alignment = { vertical: 'middle', horizontal: 'center' };
      row.getCell(9).numFmt = moneyFmt;
      row.getCell(9).alignment = { vertical: 'middle', horizontal: 'right' };
      row.getCell(9).font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: THEME.slateText } };
      row.getCell(10).numFmt = moneyFmt;
      row.getCell(10).alignment = { vertical: 'middle', horizontal: 'right' };
      row.getCell(10).font = {
        name: FONT_NAME,
        size: 9.5,
        color: { argb: isIncome ? THEME.emerald : THEME.rose },
      };
      row.getCell(11).numFmt = moneyFmt;
      row.getCell(11).alignment = { vertical: 'middle', horizontal: 'right' };
      row.getCell(11).font = {
        name: FONT_NAME,
        size: 9.5,
        color: { argb: runningBal >= 0 ? THEME.slateText : THEME.rose },
      };
      row.getCell(12).font = { name: FONT_NAME, size: 9, color: { argb: THEME.mutedText } };
    });
  } else {
    const row = wsTx.getRow(txStartRow);
    row.height = 24;
    row.getCell(5).value = 'Expense';
    row.getCell(6).value = 'No transactions recorded in this period';
    row.getCell(9).value = 0;
    row.getCell(10).value = 0;
    row.getCell(11).value = 0;
    for (let c = 1; c <= 12; c++) {
      const cell = row.getCell(c);
      cell.font = { name: FONT_NAME, size: 9.5, italic: true, color: { argb: THEME.mutedText } };
      applyThinBorder(cell);
    }
    row.getCell(9).numFmt = moneyFmt;
    row.getCell(10).numFmt = moneyFmt;
    row.getCell(11).numFmt = moneyFmt;
  }

  // Totals Row using SUBTOTAL so filtering in Excel dynamically updates totals!
  const txTotRowIdx = txLastRow + 1;
  const txTotRow = wsTx.getRow(txTotRowIdx);
  txTotRow.height = 24;
  txTotRow.getCell(1).value = 'TOTAL';
  wsTx.mergeCells(txTotRowIdx, 1, txTotRowIdx, 5);
  txTotRow.getCell(6).value = {
    formula: `SUBTOTAL(103,F${txStartRow}:F${txLastRow})&" shown"`,
    result: `${sortedTx.length} shown`,
  };
  txTotRow.getCell(9).value = {
    formula: `SUBTOTAL(109,I${txStartRow}:I${txLastRow})`,
    result: round2(totalExpense + totalIncome),
  };
  txTotRow.getCell(10).value = {
    formula: `SUBTOTAL(109,J${txStartRow}:J${txLastRow})`,
    result: netCashflow,
  };
  txTotRow.getCell(11).value = {
    formula: `K${txLastRow}`,
    result: netCashflow,
  };
  for (let c = 1; c <= 12; c++) {
    const cell = txTotRow.getCell(c);
    cell.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: THEME.slateText } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderFill } };
    cell.alignment = { vertical: 'middle' };
    cell.border = {
      top: { style: 'medium', color: { argb: THEME.navySoft } },
      bottom: { style: 'double', color: { argb: THEME.navySoft } },
      left: { style: 'thin', color: { argb: THEME.borderStrong } },
      right: { style: 'thin', color: { argb: THEME.borderStrong } },
    };
  }
  txTotRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'right' };
  txTotRow.getCell(9).numFmt = moneyFmt;
  txTotRow.getCell(9).alignment = { vertical: 'middle', horizontal: 'right' };
  txTotRow.getCell(10).numFmt = moneyFmt;
  txTotRow.getCell(10).alignment = { vertical: 'middle', horizontal: 'right' };
  txTotRow.getCell(10).font = {
    name: FONT_NAME,
    size: 9.5,
    bold: true,
    color: { argb: netCashflow >= 0 ? THEME.emerald : THEME.rose },
  };
  txTotRow.getCell(11).numFmt = moneyFmt;
  txTotRow.getCell(11).alignment = { vertical: 'middle', horizontal: 'right' };

  wsTx.autoFilter = {
    from: { row: txHeaderRowIdx, column: 1 },
    to: { row: txLastRow, column: 12 },
  };

  wsTx.columns = [
    { width: 6 },
    { width: 12.5 },
    { width: 6.5 },
    { width: 9.5 },
    { width: 10 },
    { width: 32 },
    { width: 20 },
    { width: 14 },
    { width: 14 },
    { width: 15 },
    { width: 15 },
    { width: 30 },
  ];
  configurePrint(wsTx, 'landscape', 1);

  // =========================================================================
  // SHEET 1: OVERVIEW (Executive Dashboard)
  // =========================================================================
  const generatedAt = new Date().toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  styleBanner(
    wsOverview,
    13,
    'DAYOS EXPENSE & BUDGET REPORT',
    `${userName}   ·   Period: ${scopeLabel} (${monthsCovered} month${monthsCovered === 1 ? '' : 's'})   ·   Generated ${generatedAt}   ·   Live Formulas`
  );
  wsOverview.getRow(3).height = 12;

  // 6 KPI Cards spanning cols 1..13 (with 1-col gutter? No, compact 2-col cards + 1 gutter col 7? Better: 6 cards at cols [1,2], [3,4], [5,6], [8,9], [10,11], [12,13])
  const kpiCards = [
    {
      cols: [1, 2],
      label: 'TOTAL EXPENSES',
      value: {
        formula: `SUMIFS(${txRef('I')},${txRef('E')},"Expense")`,
        result: totalExpense,
      },
      sub: `${expenses.length} expense txn${expenses.length === 1 ? '' : 's'}`,
      fmt: moneyFmt,
      accent: THEME.rose,
      bg: THEME.roseBg,
    },
    {
      cols: [3, 4],
      label: 'TOTAL INCOME',
      value: {
        formula: `SUMIFS(${txRef('I')},${txRef('E')},"Income")`,
        result: totalIncome,
      },
      sub: `${incomes.length} income entr${incomes.length === 1 ? 'y' : 'ies'}`,
      fmt: moneyFmt,
      accent: THEME.emerald,
      bg: THEME.emeraldBg,
    },
    {
      cols: [5, 6],
      label: 'NET CASHFLOW',
      value: { formula: 'C5-A5', result: netCashflow },
      sub: netCashflow >= 0 ? 'Positive cashflow' : 'Spent above income',
      fmt: moneyFmt,
      accent: netCashflow >= 0 ? THEME.emerald : THEME.rose,
      bg: netCashflow >= 0 ? THEME.emeraldBg : THEME.roseBg,
    },
    {
      cols: [8, 9],
      label: 'BUDGET TARGET',
      value: totalBudget,
      sub:
        totalBudget > 0
          ? `${sym}${Math.round(monthlyBudget).toLocaleString('en-IN')}/mo × ${monthsCovered} mo`
          : 'No budget configured',
      fmt: moneyFmt0,
      accent: THEME.accentIndigo,
      bg: THEME.accentIndigoBg,
    },
    {
      cols: [10, 11],
      label: 'AVG DAILY SPEND',
      value: { formula: `IFERROR(A5/${spanDays},0)`, result: round2(avgDailySpend) },
      sub: `Over ${spanDays} day span`,
      fmt: moneyFmt,
      accent: THEME.sky,
      bg: THEME.skyBg,
    },
    {
      cols: [12, 13],
      label: 'SAVINGS RATE',
      value: { formula: 'IF(C5>0,(C5-A5)/C5,0)', result: savingsRate },
      sub: totalIncome > 0 ? 'Share of income saved' : 'Add income to track',
      fmt: pctFmt,
      accent: savingsRate >= 0.2 ? THEME.emerald : savingsRate >= 0 ? THEME.amber : THEME.rose,
      bg: savingsRate >= 0.2 ? THEME.emeraldBg : savingsRate >= 0 ? THEME.amberBg : THEME.roseBg,
    },
  ];

  wsOverview.getRow(4).height = 17;
  wsOverview.getRow(5).height = 30;
  wsOverview.getRow(6).height = 17;

  for (const card of kpiCards) {
    const [c1, c2] = card.cols;
    wsOverview.mergeCells(4, c1, 4, c2);
    wsOverview.mergeCells(5, c1, 5, c2);
    wsOverview.mergeCells(6, c1, 6, c2);

    const lbl = wsOverview.getCell(4, c1);
    lbl.value = card.label;
    lbl.font = { name: FONT_NAME, size: 8, bold: true, color: { argb: THEME.mutedText } };
    lbl.alignment = { vertical: 'bottom', horizontal: 'left', indent: 1 };

    const val = wsOverview.getCell(5, c1);
    val.value = card.value;
    val.numFmt = card.fmt;
    val.font = { name: FONT_NAME, size: 15, bold: true, color: { argb: card.accent } };
    val.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

    const sub = wsOverview.getCell(6, c1);
    sub.value = card.sub;
    sub.font = { name: FONT_NAME, size: 8, color: { argb: THEME.mutedText } };
    sub.alignment = { vertical: 'top', horizontal: 'left', indent: 1 };

    for (let r = 4; r <= 6; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = wsOverview.getCell(r, c);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: card.bg } };
        cell.border = {
          top: r === 4 ? { style: 'medium', color: { argb: card.accent } } : undefined,
          bottom: r === 6 ? { style: 'thin', color: { argb: THEME.borderStrong } } : undefined,
          left: c === c1 ? { style: 'thin', color: { argb: THEME.borderStrong } } : undefined,
          right: c === c2 ? { style: 'thin', color: { argb: THEME.borderStrong } } : undefined,
        };
      }
    }
  }

  wsOverview.getRow(7).height = 14;

  // Left: Category Breakdown vs Budget (Cols 1..7)
  styleSectionTitle(wsOverview, 8, 1, 7, 'CATEGORY BREAKDOWN & BUDGET STATUS');
  const catHdr = wsOverview.getRow(9);
  ['Category', 'Spent', 'Budget Cap', 'Variance', 'Budget %', 'Share %', 'Status'].forEach((h, i) => {
    catHdr.getCell(i + 1).value = h;
  });
  styleTableHeader(catHdr, 1, 7);

  const catStartRow = 10;
  expCategories.forEach((cat, idx) => {
    const r = catStartRow + idx;
    const row = wsOverview.getRow(r);
    row.height = 20;
    const spentVal = expByCat[cat] || 0;
    const capVal = round2((Number(categoryBudgets[cat]) || 0) * monthsCovered);
    const variance = round2(capVal - spentVal);
    const budgetUsed = capVal > 0 ? spentVal / capVal : 0;
    const share = totalExpense > 0 ? spentVal / totalExpense : 0;
    const statusText =
      capVal === 0 ? (spentVal > 0 ? 'Unbudgeted' : '—') : spentVal > capVal ? 'Over Budget' : spentVal >= capVal * 0.8 ? 'Near Cap' : 'On Track';

    row.getCell(1).value = cat;
    row.getCell(2).value = {
      formula: `SUMIFS(${txRef('I')},${txRef('E')},"Expense",${txRef('G')},A${r})`,
      result: spentVal,
    };
    row.getCell(3).value = capVal;
    row.getCell(4).value = { formula: `IF(C${r}>0,C${r}-B${r},0)`, result: capVal > 0 ? variance : 0 };
    row.getCell(5).value = { formula: `IF(C${r}>0,B${r}/C${r},0)`, result: budgetUsed };
    row.getCell(6).value = { formula: `IF($A$5>0,B${r}/$A$5,0)`, result: share };
    row.getCell(7).value = {
      formula: `IF(C${r}=0,IF(B${r}>0,"Unbudgeted","—"),IF(B${r}>C${r},"Over Budget",IF(B${r}>=C${r}*0.8,"Near Cap","On Track")))`,
      result: statusText,
    };

    const bg = idx % 2 === 1 ? THEME.zebra : THEME.surface;
    for (let c = 1; c <= 7; c++) {
      const cell = row.getCell(c);
      cell.font = { name: FONT_NAME, size: 9.5, color: { argb: THEME.slateText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.alignment = { vertical: 'middle' };
      applyThinBorder(cell);
    }
    row.getCell(2).numFmt = moneyFmt;
    row.getCell(2).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(3).numFmt = moneyFmt0;
    row.getCell(3).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(4).numFmt = moneyFmt;
    row.getCell(4).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(4).font = {
      name: FONT_NAME,
      size: 9.5,
      color: { argb: capVal === 0 ? THEME.mutedText : variance >= 0 ? THEME.emerald : THEME.rose },
    };
    row.getCell(5).numFmt = pctFmt;
    row.getCell(5).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(6).numFmt = pctFmt;
    row.getCell(6).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(7).alignment = { vertical: 'middle', horizontal: 'center' };
    const stCell = row.getCell(7);
    if (statusText === 'Over Budget') {
      stCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.roseBg } };
      stCell.font = { name: FONT_NAME, size: 8.5, bold: true, color: { argb: THEME.rose } };
    } else if (statusText === 'Near Cap') {
      stCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.amberBg } };
      stCell.font = { name: FONT_NAME, size: 8.5, bold: true, color: { argb: THEME.amber } };
    } else if (statusText === 'On Track') {
      stCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.emeraldBg } };
      stCell.font = { name: FONT_NAME, size: 8.5, bold: true, color: { argb: THEME.emerald } };
    } else {
      stCell.font = { name: FONT_NAME, size: 8.5, color: { argb: THEME.mutedText } };
    }
  });

  const catLastRow = catStartRow + expCategories.length - 1;
  const catTotRow = catLastRow + 1;
  const totalCatCap = round2(expCategories.reduce((s, c) => s + (Number(categoryBudgets[c]) || 0) * monthsCovered, 0));
  const cTot = wsOverview.getRow(catTotRow);
  cTot.height = 22;
  cTot.getCell(1).value = 'TOTAL';
  cTot.getCell(2).value = { formula: `SUM(B${catStartRow}:B${catLastRow})`, result: totalExpense };
  cTot.getCell(3).value = { formula: `SUM(C${catStartRow}:C${catLastRow})`, result: totalCatCap };
  cTot.getCell(4).value = { formula: `C${catTotRow}-B${catTotRow}`, result: round2(totalCatCap - totalExpense) };
  cTot.getCell(5).value = { formula: `IF(C${catTotRow}>0,B${catTotRow}/C${catTotRow},0)`, result: totalCatCap > 0 ? totalExpense / totalCatCap : 0 };
  cTot.getCell(6).value = { formula: `SUM(F${catStartRow}:F${catLastRow})`, result: totalExpense > 0 ? 1 : 0 };
  cTot.getCell(7).value = totalCatCap > 0 ? (totalExpense > totalCatCap ? 'Over Cap' : 'Within Cap') : '—';
  for (let c = 1; c <= 7; c++) {
    const cell = cTot.getCell(c);
    cell.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: THEME.slateText } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderFill } };
    cell.border = {
      top: { style: 'medium', color: { argb: THEME.navySoft } },
      bottom: { style: 'double', color: { argb: THEME.navySoft } },
      left: { style: 'thin', color: { argb: THEME.borderStrong } },
      right: { style: 'thin', color: { argb: THEME.borderStrong } },
    };
    cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'left' : c === 7 ? 'center' : 'right' };
  }
  cTot.getCell(2).numFmt = moneyFmt;
  cTot.getCell(3).numFmt = moneyFmt0;
  cTot.getCell(4).numFmt = moneyFmt;
  cTot.getCell(5).numFmt = pctFmt;
  cTot.getCell(6).numFmt = pctFmt;

  // Data bars on Category Share %
  wsOverview.addConditionalFormatting({
    ref: `F${catStartRow}:F${catLastRow}`,
    rules: [
      {
        type: 'dataBar',
        priority: 1,
        cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }],
        color: { argb: THEME.accentIndigo },
      },
    ],
  });

  // Right: Payment Modes (Cols 9..13) — leave col 8 as sleek breathing gutter? Wait: 9..13 = 5 cols
  styleSectionTitle(wsOverview, 8, 9, 13, 'PAYMENT MODES (EXPENSES)');
  const pmHdr = wsOverview.getRow(9);
  ['Mode', 'Spent', 'Txns', 'Share %', 'Avg Txn'].forEach((h, i) => {
    pmHdr.getCell(9 + i).value = h;
  });
  styleTableHeader(pmHdr, 9, 13);

  paymentModes.forEach((mode, idx) => {
    const r = 10 + idx;
    const row = wsOverview.getRow(r);
    const mSpent = expByMode[mode] || 0;
    const mCnt = expCountByMode[mode] || 0;
    row.getCell(9).value = mode;
    row.getCell(10).value = {
      formula: `SUMIFS(${txRef('I')},${txRef('E')},"Expense",${txRef('H')},I${r})`,
      result: mSpent,
    };
    row.getCell(11).value = {
      formula: `COUNTIFS(${txRef('E')},"Expense",${txRef('H')},I${r})`,
      result: mCnt,
    };
    row.getCell(12).value = { formula: `IF($A$5>0,J${r}/$A$5,0)`, result: totalExpense > 0 ? mSpent / totalExpense : 0 };
    row.getCell(13).value = { formula: `IF(K${r}>0,J${r}/K${r},0)`, result: mCnt > 0 ? mSpent / mCnt : 0 };
    const bg = idx % 2 === 1 ? THEME.zebra : THEME.surface;
    for (let c = 9; c <= 13; c++) {
      const cell = row.getCell(c);
      cell.font = { name: FONT_NAME, size: 9.5, color: { argb: THEME.slateText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.alignment = { vertical: 'middle', horizontal: c === 9 ? 'left' : 'right' };
      applyThinBorder(cell);
    }
    row.getCell(10).numFmt = moneyFmt;
    row.getCell(11).numFmt = '#,##0';
    row.getCell(12).numFmt = pctFmt;
    row.getCell(13).numFmt = moneyFmt;
  });

  // Right below Payment Modes: Income Sources
  const incTitleRow = 10 + paymentModes.length + 1;
  styleSectionTitle(wsOverview, incTitleRow, 9, 13, 'INCOME & ALLOWANCE SOURCES');
  const incHdr = wsOverview.getRow(incTitleRow + 1);
  ['Source', 'Received', 'Entries', 'Share %', 'Avg Entry'].forEach((h, i) => {
    incHdr.getCell(9 + i).value = h;
  });
  styleTableHeader(incHdr, 9, 13, 'FF065F46');

  incomeSources.forEach((src, idx) => {
    const r = incTitleRow + 2 + idx;
    const row = wsOverview.getRow(r);
    if (row.height < 20) row.height = 20;
    const sVal = incByCat[src] || 0;
    const sCnt = incCountByCat[src] || 0;
    row.getCell(9).value = src;
    row.getCell(10).value = {
      formula: `SUMIFS(${txRef('I')},${txRef('E')},"Income",${txRef('G')},I${r})`,
      result: sVal,
    };
    row.getCell(11).value = {
      formula: `COUNTIFS(${txRef('E')},"Income",${txRef('G')},I${r})`,
      result: sCnt,
    };
    row.getCell(12).value = { formula: `IF($C$5>0,J${r}/$C$5,0)`, result: totalIncome > 0 ? sVal / totalIncome : 0 };
    row.getCell(13).value = { formula: `IF(K${r}>0,J${r}/K${r},0)`, result: sCnt > 0 ? sVal / sCnt : 0 };
    const bg = idx % 2 === 1 ? THEME.zebra : THEME.surface;
    for (let c = 9; c <= 13; c++) {
      const cell = row.getCell(c);
      cell.font = { name: FONT_NAME, size: 9.5, color: { argb: THEME.slateText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.alignment = { vertical: 'middle', horizontal: c === 9 ? 'left' : 'right' };
      applyThinBorder(cell);
    }
    row.getCell(10).numFmt = moneyFmt;
    row.getCell(11).numFmt = '#,##0';
    row.getCell(12).numFmt = pctFmt;
    row.getCell(13).numFmt = moneyFmt;
  });

  // Quick Highlights section across bottom of Overview
  const expByDay = {};
  let weekdaySpend = 0;
  let weekendSpend = 0;
  let topExpense = null;
  for (const t of expenses) {
    const a = Number(t.amount || 0);
    expByDay[t.date] = round2((expByDay[t.date] || 0) + a);
    const dShort = dayShortFromISO(t.date);
    if (dShort === 'Sat' || dShort === 'Sun') weekendSpend += a;
    else weekdaySpend += a;
    if (!topExpense || a > Number(topExpense.amount || 0)) topExpense = t;
  }
  const peakDayEntry = Object.entries(expByDay).sort((a, b) => b[1] - a[1])[0] || null;
  const topCatEntry = Object.entries(expByCat).sort((a, b) => b[1] - a[1])[0] || null;
  const topModeEntry = Object.entries(expByMode).sort((a, b) => b[1] - a[1])[0] || null;

  const hlStartRow = Math.max(catTotRow, incTitleRow + 1 + incomeSources.length) + 2;
  styleSectionTitle(wsOverview, hlStartRow, 1, 13, 'KEY SPENDING HIGHLIGHTS');
  const highlights = [
    ['Highest Single Expense', topExpense ? `${topExpense.title} (${topExpense.date}) — ${sym}${formatAmt(topExpense.amount)}` : '—'],
    ['Highest Spend Day', peakDayEntry ? `${peakDayEntry[0]} — ${sym}${formatAmt(peakDayEntry[1])}` : '—'],
    ['Top Spending Category', topCatEntry ? `${topCatEntry[0]} — ${sym}${formatAmt(topCatEntry[1])} (${totalExpense > 0 ? Math.round((topCatEntry[1] / totalExpense) * 1000) / 10 : 0}%)` : '—'],
    ['Most Used Payment Mode', topModeEntry ? `${topModeEntry[0]} — ${sym}${formatAmt(topModeEntry[1])} (${expCountByMode[topModeEntry[0]] || 0} txns)` : '—'],
    ['Weekday vs Weekend Spend', totalExpense > 0 ? `Weekday ${sym}${formatAmt(weekdaySpend)} (${Math.round((weekdaySpend / totalExpense) * 100)}%)  ·  Weekend ${sym}${formatAmt(weekendSpend)} (${Math.round((weekendSpend / totalExpense) * 100)}%)` : '—'],
    ['Average Expense Transaction', expenses.length > 0 ? `${sym}${formatAmt(totalExpense / expenses.length)} across ${expenses.length} expense transactions` : '—'],
  ];

  highlights.forEach(([k, v], idx) => {
    const r = hlStartRow + 1 + idx;
    wsOverview.mergeCells(r, 1, r, 3);
    wsOverview.mergeCells(r, 4, r, 13);
    wsOverview.getRow(r).height = 20;
    const kc = wsOverview.getCell(r, 1);
    const vc = wsOverview.getCell(r, 4);
    kc.value = k;
    vc.value = v;
    const bg = idx % 2 === 1 ? THEME.zebra : THEME.surface;
    for (let c = 1; c <= 13; c++) {
      const cell = wsOverview.getCell(r, c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      applyThinBorder(cell);
    }
    kc.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: THEME.mutedText } };
    kc.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    vc.font = { name: FONT_NAME, size: 9.5, color: { argb: THEME.slateText } };
    vc.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  });

  wsOverview.columns = [
    { width: 20 },
    { width: 13.5 },
    { width: 13 },
    { width: 13.5 },
    { width: 10.5 },
    { width: 10.5 },
    { width: 12 },
    { width: 3 }, // sleek visual spacer
    { width: 18 },
    { width: 13.5 },
    { width: 8 },
    { width: 10 },
    { width: 13 },
  ];
  configurePrint(wsOverview, 'landscape', 1);

  // =========================================================================
  // SHEET 3: MONTHLY TREND
  // =========================================================================
  styleBanner(
    wsMonthly,
    10,
    'MONTHLY SPENDING TREND',
    `${userName}  ·  ${months.length} month${months.length === 1 ? '' : 's'} tracked  ·  All figures linked dynamically to Transactions`
  );
  wsMonthly.getRow(3).height = 10;

  const mHdr = wsMonthly.getRow(4);
  [
    'Month',
    'Label',
    'Expenses',
    'Income',
    'Net Cashflow',
    'Budget',
    'Budget Used %',
    'Savings Rate',
    'Expense Txns',
    'Avg Expense',
  ].forEach((h, i) => {
    mHdr.getCell(i + 1).value = h;
  });
  styleTableHeader(mHdr, 1, 10);

  const mStartRow = 5;
  months.forEach((ym, idx) => {
    const r = mStartRow + idx;
    const row = wsMonthly.getRow(r);
    row.height = 20;
    const mExp = round2(expenses.filter((t) => String(t.date).startsWith(ym)).reduce((s, t) => s + Number(t.amount || 0), 0));
    const mInc = round2(incomes.filter((t) => String(t.date).startsWith(ym)).reduce((s, t) => s + Number(t.amount || 0), 0));
    const mCnt = expenses.filter((t) => String(t.date).startsWith(ym)).length;
    const mNet = round2(mInc - mExp);
    const mBgtPct = monthlyBudget > 0 ? mExp / monthlyBudget : 0;
    const mSav = mInc > 0 ? mNet / mInc : 0;

    row.getCell(1).value = ym;
    row.getCell(2).value = formatMonthLabel(ym);
    row.getCell(3).value = {
      formula: `SUMIFS(${txRef('I')},${txRef('E')},"Expense",${txRef('D')},A${r})`,
      result: mExp,
    };
    row.getCell(4).value = {
      formula: `SUMIFS(${txRef('I')},${txRef('E')},"Income",${txRef('D')},A${r})`,
      result: mInc,
    };
    row.getCell(5).value = { formula: `D${r}-C${r}`, result: mNet };
    row.getCell(6).value = monthlyBudget;
    row.getCell(7).value = { formula: `IF(F${r}>0,C${r}/F${r},0)`, result: mBgtPct };
    row.getCell(8).value = { formula: `IF(D${r}>0,(D${r}-C${r})/D${r},0)`, result: mSav };
    row.getCell(9).value = {
      formula: `COUNTIFS(${txRef('E')},"Expense",${txRef('D')},A${r})`,
      result: mCnt,
    };
    row.getCell(10).value = { formula: `IF(I${r}>0,C${r}/I${r},0)`, result: mCnt > 0 ? mExp / mCnt : 0 };

    const bg = idx % 2 === 1 ? THEME.zebra : THEME.surface;
    for (let c = 1; c <= 10; c++) {
      const cell = row.getCell(c);
      cell.font = { name: FONT_NAME, size: 9.5, color: { argb: THEME.slateText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.alignment = { vertical: 'middle', horizontal: c <= 2 ? 'left' : 'right' };
      applyThinBorder(cell);
    }
    row.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(3).numFmt = moneyFmt;
    row.getCell(4).numFmt = moneyFmt;
    row.getCell(5).numFmt = moneyFmt;
    row.getCell(5).font = {
      name: FONT_NAME,
      size: 9.5,
      color: { argb: mNet >= 0 ? THEME.emerald : THEME.rose },
    };
    row.getCell(6).numFmt = moneyFmt0;
    row.getCell(7).numFmt = pctFmt;
    row.getCell(8).numFmt = pctFmt;
    row.getCell(9).numFmt = '#,##0';
    row.getCell(10).numFmt = moneyFmt;
  });

  const mLastRow = mStartRow + months.length - 1;
  const mTotRow = mLastRow + 1;
  const mAvgRow = mTotRow + 1;
  const totRow = wsMonthly.getRow(mTotRow);
  totRow.height = 22;
  totRow.getCell(1).value = 'TOTAL';
  totRow.getCell(2).value = `${months.length} month${months.length === 1 ? '' : 's'}`;
  totRow.getCell(3).value = { formula: `SUM(C${mStartRow}:C${mLastRow})`, result: totalExpense };
  totRow.getCell(4).value = { formula: `SUM(D${mStartRow}:D${mLastRow})`, result: totalIncome };
  totRow.getCell(5).value = { formula: `D${mTotRow}-C${mTotRow}`, result: netCashflow };
  totRow.getCell(6).value = { formula: `SUM(F${mStartRow}:F${mLastRow})`, result: round2(monthlyBudget * months.length) };
  totRow.getCell(7).value = { formula: `IF(F${mTotRow}>0,C${mTotRow}/F${mTotRow},0)`, result: monthlyBudget > 0 ? totalExpense / (monthlyBudget * months.length) : 0 };
  totRow.getCell(8).value = { formula: `IF(D${mTotRow}>0,(D${mTotRow}-C${mTotRow})/D${mTotRow},0)`, result: savingsRate };
  totRow.getCell(9).value = { formula: `SUM(I${mStartRow}:I${mLastRow})`, result: expenses.length };
  totRow.getCell(10).value = { formula: `IF(I${mTotRow}>0,C${mTotRow}/I${mTotRow},0)`, result: expenses.length > 0 ? totalExpense / expenses.length : 0 };

  const avgRow = wsMonthly.getRow(mAvgRow);
  avgRow.height = 21;
  avgRow.getCell(1).value = 'AVG / MO';
  avgRow.getCell(2).value = 'Monthly average';
  avgRow.getCell(3).value = { formula: `AVERAGE(C${mStartRow}:C${mLastRow})`, result: round2(totalExpense / months.length) };
  avgRow.getCell(4).value = { formula: `AVERAGE(D${mStartRow}:D${mLastRow})`, result: round2(totalIncome / months.length) };
  avgRow.getCell(5).value = { formula: `AVERAGE(E${mStartRow}:E${mLastRow})`, result: round2(netCashflow / months.length) };
  avgRow.getCell(6).value = { formula: `AVERAGE(F${mStartRow}:F${mLastRow})`, result: monthlyBudget };
  avgRow.getCell(7).value = { formula: `AVERAGE(G${mStartRow}:G${mLastRow})`, result: monthlyBudget > 0 ? totalExpense / (monthlyBudget * months.length) : 0 };
  avgRow.getCell(8).value = { formula: `AVERAGE(H${mStartRow}:H${mLastRow})`, result: savingsRate };
  avgRow.getCell(9).value = { formula: `AVERAGE(I${mStartRow}:I${mLastRow})`, result: round2(expenses.length / months.length) };
  avgRow.getCell(10).value = { formula: `AVERAGE(J${mStartRow}:J${mLastRow})`, result: expenses.length > 0 ? round2(totalExpense / expenses.length) : 0 };

  [totRow, avgRow].forEach((rw, i) => {
    for (let c = 1; c <= 10; c++) {
      const cell = rw.getCell(c);
      cell.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: THEME.slateText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: i === 0 ? THEME.subHeaderFill : THEME.accentIndigoBg } };
      cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'center' : c === 2 ? 'left' : 'right' };
      cell.border = {
        top: { style: i === 0 ? 'medium' : 'thin', color: { argb: THEME.navySoft } },
        bottom: { style: i === 0 ? 'thin' : 'double', color: { argb: THEME.navySoft } },
        left: { style: 'thin', color: { argb: THEME.borderStrong } },
        right: { style: 'thin', color: { argb: THEME.borderStrong } },
      };
    }
    rw.getCell(3).numFmt = moneyFmt;
    rw.getCell(4).numFmt = moneyFmt;
    rw.getCell(5).numFmt = moneyFmt;
    rw.getCell(6).numFmt = moneyFmt0;
    rw.getCell(7).numFmt = pctFmt;
    rw.getCell(8).numFmt = pctFmt;
    rw.getCell(9).numFmt = i === 0 ? '#,##0' : '0.0';
    rw.getCell(10).numFmt = moneyFmt;
  });

  wsMonthly.addConditionalFormatting({
    ref: `C${mStartRow}:C${mLastRow}`,
    rules: [
      {
        type: 'dataBar',
        priority: 1,
        cfvo: [{ type: 'min' }, { type: 'max' }],
        color: { argb: THEME.rose },
      },
    ],
  });

  wsMonthly.columns = [
    { width: 11 },
    { width: 14 },
    { width: 14.5 },
    { width: 14.5 },
    { width: 14.5 },
    { width: 13 },
    { width: 13 },
    { width: 13 },
    { width: 12 },
    { width: 14 },
  ];
  configurePrint(wsMonthly, 'landscape', 1);

  // =========================================================================
  // SHEET 4: CATEGORY × MONTH PIVOT MATRIX
  // =========================================================================
  const mxLastCol = 1 + months.length + 3; // Category | months... | Total | Avg/Mo | Share%
  styleBanner(
    wsMatrix,
    mxLastCol,
    'CATEGORY × MONTH MATRIX',
    `${userName}  ·  Live SUMIFS matrix — edit or add rows in Transactions and Excel updates automatically`
  );
  wsMatrix.getRow(3).height = 10;

  const mxHdr = wsMatrix.getRow(4);
  mxHdr.getCell(1).value = 'Category';
  months.forEach((ym, i) => {
    mxHdr.getCell(2 + i).value = ym;
  });
  const mxTotCol = 2 + months.length;
  const mxAvgCol = mxTotCol + 1;
  const mxShareCol = mxTotCol + 2;
  mxHdr.getCell(mxTotCol).value = 'Total';
  mxHdr.getCell(mxAvgCol).value = 'Avg / Mo';
  mxHdr.getCell(mxShareCol).value = 'Share %';
  styleTableHeader(mxHdr, 1, mxLastCol);

  const mxStartRow = 5;
  expCategories.forEach((cat, rIdx) => {
    const r = mxStartRow + rIdx;
    const row = wsMatrix.getRow(r);
    row.height = 20;
    row.getCell(1).value = cat;

    months.forEach((ym, cIdx) => {
      const col = 2 + cIdx;
      const cl = colLetter(col);
      const val = round2(
        expenses
          .filter((t) => (t.category || 'Misc') === cat && String(t.date).startsWith(ym))
          .reduce((s, t) => s + Number(t.amount || 0), 0)
      );
      row.getCell(col).value = {
        formula: `SUMIFS(${txRef('I')},${txRef('E')},"Expense",${txRef('G')},$A${r},${txRef('D')},${cl}$4)`,
        result: val,
      };
      row.getCell(col).numFmt = moneyFmt0;
      row.getCell(col).alignment = { vertical: 'middle', horizontal: 'right' };
    });

    const catTotal = expByCat[cat] || 0;
    const firstMoLtr = colLetter(2);
    const lastMoLtr = colLetter(1 + months.length);
    const totLtr = colLetter(mxTotCol);

    row.getCell(mxTotCol).value = {
      formula: `SUM(${firstMoLtr}${r}:${lastMoLtr}${r})`,
      result: catTotal,
    };
    row.getCell(mxAvgCol).value = {
      formula: `AVERAGE(${firstMoLtr}${r}:${lastMoLtr}${r})`,
      result: round2(catTotal / months.length),
    };
    row.getCell(mxShareCol).value = {
      formula: `IF(${totLtr}$${mxStartRow + expCategories.length}>0,${totLtr}${r}/${totLtr}$${mxStartRow + expCategories.length},0)`,
      result: totalExpense > 0 ? catTotal / totalExpense : 0,
    };

    const bg = rIdx % 2 === 1 ? THEME.zebra : THEME.surface;
    for (let c = 1; c <= mxLastCol; c++) {
      const cell = row.getCell(c);
      cell.font = {
        name: FONT_NAME,
        size: 9.5,
        bold: c === mxTotCol,
        color: { argb: THEME.slateText },
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: c === mxTotCol ? THEME.accentIndigoBg : bg },
      };
      applyThinBorder(cell);
    }
    row.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
    row.getCell(mxTotCol).numFmt = moneyFmt;
    row.getCell(mxTotCol).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(mxAvgCol).numFmt = moneyFmt;
    row.getCell(mxAvgCol).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(mxShareCol).numFmt = pctFmt;
    row.getCell(mxShareCol).alignment = { vertical: 'middle', horizontal: 'right' };
  });

  const mxLastRow = mxStartRow + expCategories.length - 1;
  const mxTotRowIdx = mxLastRow + 1;
  const mxTotRow = wsMatrix.getRow(mxTotRowIdx);
  mxTotRow.height = 22;
  mxTotRow.getCell(1).value = 'TOTAL';
  for (let c = 2; c <= mxAvgCol; c++) {
    const cl = colLetter(c);
    let cached = 0;
    if (c < mxTotCol) {
      const ym = months[c - 2];
      cached = round2(expenses.filter((t) => String(t.date).startsWith(ym)).reduce((s, t) => s + Number(t.amount || 0), 0));
    } else if (c === mxTotCol) {
      cached = totalExpense;
    } else {
      cached = round2(totalExpense / months.length);
    }
    mxTotRow.getCell(c).value = { formula: `SUM(${cl}${mxStartRow}:${cl}${mxLastRow})`, result: cached };
    mxTotRow.getCell(c).numFmt = c === mxTotCol || c === mxAvgCol ? moneyFmt : moneyFmt0;
    mxTotRow.getCell(c).alignment = { vertical: 'middle', horizontal: 'right' };
  }
  mxTotRow.getCell(mxShareCol).value = {
    formula: `SUM(${colLetter(mxShareCol)}${mxStartRow}:${colLetter(mxShareCol)}${mxLastRow})`,
    result: totalExpense > 0 ? 1 : 0,
  };
  mxTotRow.getCell(mxShareCol).numFmt = pctFmt;
  mxTotRow.getCell(mxShareCol).alignment = { vertical: 'middle', horizontal: 'right' };

  for (let c = 1; c <= mxLastCol; c++) {
    const cell = mxTotRow.getCell(c);
    cell.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: THEME.slateText } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.subHeaderFill } };
    cell.border = {
      top: { style: 'medium', color: { argb: THEME.navySoft } },
      bottom: { style: 'double', color: { argb: THEME.navySoft } },
      left: { style: 'thin', color: { argb: THEME.borderStrong } },
      right: { style: 'thin', color: { argb: THEME.borderStrong } },
    };
  }

  wsMatrix.addConditionalFormatting({
    ref: `${colLetter(mxTotCol)}${mxStartRow}:${colLetter(mxTotCol)}${mxLastRow}`,
    rules: [
      {
        type: 'dataBar',
        priority: 1,
        cfvo: [{ type: 'num', value: 0 }, { type: 'max' }],
        color: { argb: THEME.amber },
      },
    ],
  });

  const mxCols = [{ width: 22 }];
  months.forEach(() => mxCols.push({ width: 12.5 }));
  mxCols.push({ width: 14.5 }, { width: 13.5 }, { width: 10.5 });
  wsMatrix.columns = mxCols;
  configurePrint(wsMatrix, 'landscape', 1);

  // =========================================================================
  // SHEET 5: INSIGHTS & DAILY (Day-of-Week + Top 15 + Daily Spend Log)
  // =========================================================================
  styleBanner(
    wsInsights,
    8,
    'SPENDING INSIGHTS & DAILY LOG',
    `${userName}  ·  Day-of-week patterns, biggest individual expenses, and full daily spend log`
  );
  wsInsights.getRow(3).height = 10;

  // Section 1: Day of Week Analysis
  styleSectionTitle(wsInsights, 4, 1, 6, 'SPENDING BY DAY OF WEEK');
  const dowHdr = wsInsights.getRow(5);
  ['Day', 'Type', 'Total Spent', 'Txns', 'Avg / Txn', 'Share %'].forEach((h, i) => {
    dowHdr.getCell(i + 1).value = h;
  });
  styleTableHeader(dowHdr, 1, 6);

  WEEKDAYS.forEach((dShort, idx) => {
    const r = 6 + idx;
    const row = wsInsights.getRow(r);
    row.height = 20;
    const isWknd = dShort === 'Sat' || dShort === 'Sun';
    const dExp = round2(expenses.filter((t) => dayShortFromISO(t.date) === dShort).reduce((s, t) => s + Number(t.amount || 0), 0));
    const dCnt = expenses.filter((t) => dayShortFromISO(t.date) === dShort).length;

    row.getCell(1).value = dShort;
    row.getCell(2).value = isWknd ? 'Weekend' : 'Weekday';
    row.getCell(3).value = {
      formula: `SUMIFS(${txRef('I')},${txRef('E')},"Expense",${txRef('C')},A${r})`,
      result: dExp,
    };
    row.getCell(4).value = {
      formula: `COUNTIFS(${txRef('E')},"Expense",${txRef('C')},A${r})`,
      result: dCnt,
    };
    row.getCell(5).value = { formula: `IF(D${r}>0,C${r}/D${r},0)`, result: dCnt > 0 ? dExp / dCnt : 0 };
    row.getCell(6).value = { formula: `IF(SUM($C$6:$C$12)>0,C${r}/SUM($C$6:$C$12),0)`, result: totalExpense > 0 ? dExp / totalExpense : 0 };

    const bg = isWknd ? THEME.amberBg : idx % 2 === 1 ? THEME.zebra : THEME.surface;
    for (let c = 1; c <= 6; c++) {
      const cell = row.getCell(c);
      cell.font = { name: FONT_NAME, size: 9.5, color: { argb: THEME.slateText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.alignment = { vertical: 'middle', horizontal: c <= 2 ? 'center' : 'right' };
      applyThinBorder(cell);
    }
    row.getCell(3).numFmt = moneyFmt;
    row.getCell(4).numFmt = '#,##0';
    row.getCell(5).numFmt = moneyFmt;
    row.getCell(6).numFmt = pctFmt;
  });

  wsInsights.addConditionalFormatting({
    ref: 'C6:C12',
    rules: [
      {
        type: 'dataBar',
        priority: 1,
        cfvo: [{ type: 'num', value: 0 }, { type: 'max' }],
        color: { argb: THEME.accentIndigo },
      },
    ],
  });

  // Section 2: Top 15 Biggest Expenses
  const topList = [...expenses].sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0)).slice(0, 15);
  styleSectionTitle(wsInsights, 14, 1, 8, 'TOP 15 BIGGEST EXPENSES');
  const topHdr = wsInsights.getRow(15);
  ['Rank', 'Date', 'Title / Merchant', 'Category', 'Mode', 'Amount', 'Share %', 'Notes'].forEach((h, i) => {
    topHdr.getCell(i + 1).value = h;
  });
  styleTableHeader(topHdr, 1, 8);

  if (topList.length > 0) {
    topList.forEach((t, idx) => {
      const r = 16 + idx;
      const row = wsInsights.getRow(r);
      row.height = 19.5;
      const amt = round2(Number(t.amount || 0));
      row.getCell(1).value = idx + 1;
      row.getCell(2).value = parseISODateUTC(t.date);
      row.getCell(3).value = String(t.title || '');
      row.getCell(4).value = String(t.category || 'Misc');
      row.getCell(5).value = String(t.payment_mode || 'UPI');
      row.getCell(6).value = amt;
      row.getCell(7).value = totalExpense > 0 ? amt / totalExpense : 0;
      row.getCell(8).value = String(t.notes || '');

      const bg = idx % 2 === 1 ? THEME.zebra : THEME.surface;
      for (let c = 1; c <= 8; c++) {
        const cell = row.getCell(c);
        cell.font = { name: FONT_NAME, size: 9.5, color: { argb: THEME.slateText } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
        cell.alignment = { vertical: 'middle' };
        applyThinBorder(cell);
      }
      row.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
      row.getCell(2).numFmt = 'yyyy-mm-dd';
      row.getCell(2).alignment = { vertical: 'middle', horizontal: 'center' };
      row.getCell(5).alignment = { vertical: 'middle', horizontal: 'center' };
      row.getCell(6).numFmt = moneyFmt;
      row.getCell(6).alignment = { vertical: 'middle', horizontal: 'right' };
      row.getCell(6).font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: THEME.rose } };
      row.getCell(7).numFmt = pctFmt;
      row.getCell(7).alignment = { vertical: 'middle', horizontal: 'right' };
      row.getCell(8).font = { name: FONT_NAME, size: 9, color: { argb: THEME.mutedText } };
    });
  } else {
    const row = wsInsights.getRow(16);
    wsInsights.mergeCells(16, 1, 16, 8);
    row.getCell(1).value = 'No expenses recorded yet.';
    row.getCell(1).font = { name: FONT_NAME, size: 9.5, italic: true, color: { argb: THEME.mutedText } };
    row.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
    applyThinBorder(row.getCell(1));
  }

  // Section 3: Daily Spend Log (every active date)
  const activeDates = Array.from(new Set(sortedTx.map((t) => String(t.date || '').slice(0, 10))))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const dailyTitleRow = 16 + Math.max(1, topList.length) + 2;
  styleSectionTitle(wsInsights, dailyTitleRow, 1, 7, 'DAILY CASHFLOW LOG');
  const dHdr = wsInsights.getRow(dailyTitleRow + 1);
  ['Date', 'Day', 'Spent', 'Income', 'Net', 'Txns', 'Share of Spend'].forEach((h, i) => {
    dHdr.getCell(i + 1).value = h;
  });
  styleTableHeader(dHdr, 1, 7);

  const dStartRow = dailyTitleRow + 2;
  activeDates.forEach((dt, idx) => {
    const r = dStartRow + idx;
    const row = wsInsights.getRow(r);
    row.height = 19;
    const dExp = round2(expenses.filter((t) => t.date === dt).reduce((s, t) => s + Number(t.amount || 0), 0));
    const dInc = round2(incomes.filter((t) => t.date === dt).reduce((s, t) => s + Number(t.amount || 0), 0));
    const dCnt = sortedTx.filter((t) => t.date === dt).length;
    const dNet = round2(dInc - dExp);

    row.getCell(1).value = parseISODateUTC(dt);
    row.getCell(2).value = { formula: `TEXT(A${r},"ddd")`, result: dayShortFromISO(dt) };
    row.getCell(3).value = { formula: `SUMIFS(${txRef('I')},${txRef('E')},"Expense",${txRef('B')},A${r})`, result: dExp };
    row.getCell(4).value = { formula: `SUMIFS(${txRef('I')},${txRef('E')},"Income",${txRef('B')},A${r})`, result: dInc };
    row.getCell(5).value = { formula: `D${r}-C${r}`, result: dNet };
    row.getCell(6).value = { formula: `COUNTIFS(${txRef('B')},A${r})`, result: dCnt };
    row.getCell(7).value = { formula: `IF(Overview!$A$5>0,C${r}/Overview!$A$5,0)`, result: totalExpense > 0 ? dExp / totalExpense : 0 };

    const bg = idx % 2 === 1 ? THEME.zebra : THEME.surface;
    for (let c = 1; c <= 7; c++) {
      const cell = row.getCell(c);
      cell.font = { name: FONT_NAME, size: 9.5, color: { argb: THEME.slateText } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.alignment = { vertical: 'middle', horizontal: c <= 2 ? 'center' : 'right' };
      applyThinBorder(cell);
    }
    row.getCell(1).numFmt = 'yyyy-mm-dd';
    row.getCell(3).numFmt = moneyFmt;
    row.getCell(4).numFmt = moneyFmt;
    row.getCell(5).numFmt = moneyFmt;
    row.getCell(5).font = { name: FONT_NAME, size: 9.5, color: { argb: dNet >= 0 ? THEME.emerald : THEME.rose } };
    row.getCell(6).numFmt = '#,##0';
    row.getCell(7).numFmt = pctFmt;
  });

  if (activeDates.length > 0) {
    wsInsights.addConditionalFormatting({
      ref: `C${dStartRow}:C${dStartRow + activeDates.length - 1}`,
      rules: [
        {
          type: 'dataBar',
          priority: 1,
          cfvo: [{ type: 'num', value: 0 }, { type: 'max' }],
          color: { argb: THEME.rose },
        },
      ],
    });
  }

  wsInsights.columns = [
    { width: 12.5 },
    { width: 12 },
    { width: 28 },
    { width: 19 },
    { width: 13.5 },
    { width: 14 },
    { width: 14 },
    { width: 26 },
  ];
  configurePrint(wsInsights, 'landscape', 1);

  const rawBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(rawBuffer);
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function formatAmt(n) {
  return (Number(n) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
