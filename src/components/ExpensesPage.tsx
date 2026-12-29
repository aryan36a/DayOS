import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Wallet,
  Plus,
  Trash2,
  Download,
  FileSpreadsheet,
  ChevronDown,
  TrendingDown,
  TrendingUp,
  ChevronLeft,
  ChevronRight,
  Search,
  CheckCircle2,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { api, currentMonthISO, formatINR, todayISO } from '../lib/api';
import { Modal } from './Modal';
import type { AppSettings, Transaction, TransactionsResponse } from '../types';

interface ExpensesPageProps {
  settings: AppSettings;
  refreshSignal: number;
  onDataChanged: () => void;
}

const EXPENSE_CATEGORIES = [
  'Food & Mess',
  'Travel & Commute',
  'College & Books',
  'Subscriptions',
  'Shopping',
  'Entertainment',
  'Health',
  'Misc',
];

const INCOME_CATEGORIES = ['Allowance', 'Internship / Stipend', 'Freelance', 'Gift / Refund', 'Other'];
const PAYMENT_MODES = ['UPI', 'Cash', 'Card', 'Bank Transfer'];

export function ExpensesPage({ settings, refreshSignal, onDataChanged }: ExpensesPageProps) {
  const [month, setMonth] = useState(currentMonthISO());
  const [data, setData] = useState<TransactionsResponse>({
    transactions: [],
    summary: { totalExpense: 0, totalIncome: 0, byCategory: {}, byDay: {} },
  });
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('All');
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [showRangeModal, setShowRangeModal] = useState(false);
  const [rangeForm, setRangeForm] = useState(() => ({
    from: `${currentMonthISO()}-01`,
    to: todayISO(),
  }));

  const createEmptyForm = () => ({
    type: 'expense' as 'expense' | 'income',
    amount: '',
    title: '',
    category: 'Food & Mess',
    paymentMode: 'UPI',
    date: todayISO(),
    notes: '',
  });

  const [form, setForm] = useState(createEmptyForm);

  const load = useCallback(async () => {
    const res = await api.get<TransactionsResponse>(`/api/transactions?month=${month}`);
    setData(res);
  }, [month]);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  function shiftMonth(delta: number) {
    const [y, m] = month.split('-').map(Number);
    const dt = new Date(y, m - 1 + delta, 1);
    setMonth(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`);
  }

  function openAddModal() {
    setForm(createEmptyForm());
    setFormError('');
    setShowAdd(true);
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    const title = form.title.trim();
    const amt = Number(form.amount);
    if (!title || !Number.isFinite(amt) || amt <= 0) {
      setFormError('Please enter a title and a positive amount.');
      return;
    }
    setSaving(true);
    try {
      const created = await api.post<Transaction>('/api/transactions', {
        ...form,
        title,
        amount: amt,
      });
      setForm(createEmptyForm());
      setShowAdd(false);
      setStatusMsg(
        `Added ${created.type === 'income' ? 'income' : 'expense'}: "${created.title}" (${formatINR(created.amount, settings.currencySymbol || '₹')})`
      );
      if (catFilter !== 'All' && catFilter !== created.category) {
        setCatFilter('All');
      }
      const createdMonth = created.date.slice(0, 7);
      if (createdMonth && createdMonth !== month) {
        setMonth(createdMonth);
      } else {
        await load();
      }
      onDataChanged();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to save entry');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: number) {
    await api.del(`/api/transactions/${id}`);
    await load();
    onDataChanged();
  }

  function exportCSV() {
    const header = 'Date,Type,Title,Category,PaymentMode,Amount,Notes';
    const rows = data.transactions.map((t) =>
      [
        t.date,
        t.type,
        `"${t.title.replace(/"/g, '""')}"`,
        `"${t.category}"`,
        t.payment_mode,
        t.amount,
        `"${(t.notes || '').replace(/"/g, '""')}"`,
      ].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `expenses-${month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function downloadExcelReport(
    scope: 'all' | 'month' | 'range',
    opts?: { from?: string; to?: string }
  ) {
    setExportMenuOpen(false);
    setErrorMsg('');
    setExportingXlsx(true);
    try {
      const params = new URLSearchParams({ scope });
      if (scope === 'month') params.set('month', month);
      if (scope === 'range' && opts?.from && opts?.to) {
        params.set('from', opts.from);
        params.set('to', opts.to);
      }
      const res = await fetch(`/api/transactions/export/xlsx?${params.toString()}`, {
        credentials: 'include',
      });
      if (!res.ok) {
        let msg = `Export failed (${res.status})`;
        try {
          const j = await res.json();
          if (j?.error) msg = j.error;
        } catch {}
        throw new Error(msg);
      }
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      const fnMatch = cd.match(/filename="?([^";]+)"?/i);
      const filename =
        fnMatch?.[1] ||
        `dayos-expense-report-${
          scope === 'month' ? month : scope === 'range' ? `${opts?.from}-to-${opts?.to}` : 'all-time'
        }.xlsx`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatusMsg(`Downloaded Excel report: ${filename}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate Excel report');
    } finally {
      setExportingXlsx(false);
    }
  }

  const sym = settings.currencySymbol || '₹';
  const budget = settings.monthlyBudget || 0;
  const spent = data.summary.totalExpense;
  const income = data.summary.totalIncome;
  const remaining = budget - spent;
  const budgetPct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;

  const [yr, mo] = month.split('-').map(Number);
  const daysInMonth = new Date(yr, mo, 0).getDate();
  const isCurrentMonth = month === currentMonthISO();
  const todayDay = new Date().getDate();
  const daysLeft = isCurrentMonth ? Math.max(1, daysInMonth - todayDay + 1) : daysInMonth;
  const safeDaily = remaining > 0 ? Math.round(remaining / daysLeft) : 0;

  const dailyBars = useMemo(() => {
    const bars: { day: number; date: string; amount: number }[] = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${month}-${String(d).padStart(2, '0')}`;
      bars.push({ day: d, date: dateStr, amount: data.summary.byDay[dateStr] || 0 });
    }
    return bars;
  }, [daysInMonth, month, data.summary.byDay]);

  const maxDaily = Math.max(1, ...dailyBars.map((b) => b.amount));

  const filteredTx = useMemo(() => {
    return data.transactions.filter((t) => {
      if (catFilter !== 'All' && t.category !== catFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        if (!t.title.toLowerCase().includes(q) && !t.category.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [data.transactions, catFilter, search]);

  const monthLabel = new Date(yr, mo - 1, 1).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.09] bg-[#111115] text-zinc-200">
            <Wallet className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-zinc-100">Expense & Budget</h1>
            <div className="mt-0.5 flex items-center gap-2">
              <button
                onClick={() => shiftMonth(-1)}
                className="rounded border border-white/[0.08] bg-[#111115] p-0.5 text-zinc-400 hover:text-zinc-100"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="font-mono text-xs text-zinc-300">{monthLabel}</span>
              <button
                onClick={() => shiftMonth(1)}
                className="rounded border border-white/[0.08] bg-[#111115] p-0.5 text-zinc-400 hover:text-zinc-100"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <button
              type="button"
              disabled={exportingXlsx}
              onClick={() => setExportMenuOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-3 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
            >
              {exportingXlsx ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-3.5 w-3.5" />
              )}
              {exportingXlsx ? 'Building...' : 'Excel Report'}
              <ChevronDown className="h-3 w-3 opacity-80" />
            </button>

            {exportMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-20"
                  onClick={() => setExportMenuOpen(false)}
                />
                <div className="absolute right-0 z-30 mt-1.5 w-56 overflow-hidden rounded-xl border border-white/[0.1] bg-[#111115] p-1 shadow-2xl">
                  <button
                    type="button"
                    onClick={() => downloadExcelReport('all')}
                    className="flex w-full flex-col items-start rounded-lg px-3 py-2 text-left transition hover:bg-white/[0.07]"
                  >
                    <span className="text-xs font-medium text-zinc-100">All Expenses (.xlsx)</span>
                    <span className="text-[10px] text-zinc-500">
                      Full 5-sheet workbook with live formulas
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadExcelReport('month')}
                    className="flex w-full flex-col items-start rounded-lg px-3 py-2 text-left transition hover:bg-white/[0.07]"
                  >
                    <span className="text-xs font-medium text-zinc-100">
                      {monthLabel} (.xlsx)
                    </span>
                    <span className="text-[10px] text-zinc-500">
                      Dashboard & ledger for selected month
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      setShowRangeModal(true);
                    }}
                    className="flex w-full flex-col items-start rounded-lg px-3 py-2 text-left transition hover:bg-white/[0.07]"
                  >
                    <span className="text-xs font-medium text-zinc-100">
                      Custom Date Range (.xlsx)
                    </span>
                    <span className="text-[10px] text-zinc-500">Pick start and end dates</span>
                  </button>
                </div>
              </>
            )}
          </div>
          <button
            onClick={exportCSV}
            disabled={data.transactions.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/20 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </button>
          <button
            onClick={openAddModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Entry
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {errorMsg}
          </span>
          <button
            type="button"
            onClick={() => setErrorMsg('')}
            className="text-[11px] text-rose-400 hover:text-rose-200"
          >
            Dismiss
          </button>
        </div>
      )}

      {statusMsg && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {statusMsg}
          </span>
          <button
            type="button"
            onClick={() => setStatusMsg('')}
            className="text-[11px] text-emerald-400 hover:text-emerald-200"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Spent</span>
            <TrendingDown className="h-3.5 w-3.5 text-rose-400" />
          </div>
          <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-zinc-100">
            {formatINR(spent, sym)}
          </div>
          <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className={`h-full rounded-full ${
                budgetPct >= 100 ? 'bg-rose-400' : budgetPct >= 80 ? 'bg-amber-400' : 'bg-zinc-100'
              }`}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
          <div className="mt-1.5 text-[11px] text-zinc-500">
            {budgetPct}% of {formatINR(budget, sym)}
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Remaining</div>
          <div
            className={`mt-1.5 font-mono text-xl font-semibold tabular-nums ${
              remaining >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {remaining >= 0 ? formatINR(remaining, sym) : `-${formatINR(Math.abs(remaining), sym)}`}
          </div>
          <div className="mt-2 text-[11px] text-zinc-500">
            {remaining >= 0 ? 'Within monthly cap' : 'Over monthly cap'}
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Daily Safe-to-Spend</div>
          <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-zinc-100">
            {formatINR(safeDaily, sym)}
          </div>
          <div className="mt-2 text-[11px] text-zinc-500">
            {daysLeft} day{daysLeft === 1 ? '' : 's'} left
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Income / Allowance</span>
            <TrendingUp className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-emerald-400">
            {formatINR(income, sym)}
          </div>
          <div className="mt-2 text-[11px] text-zinc-500">
            Net: {formatINR(income - spent, sym)}
          </div>
        </div>
      </div>

      {/* Category Breakdown + Daily Spend */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
          <h3 className="mb-3.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Category Caps
          </h3>
          <div className="space-y-3">
            {EXPENSE_CATEGORIES.map((cat) => {
              const catSpent = data.summary.byCategory[cat] || 0;
              const cap = settings.categoryBudgets?.[cat] || 0;
              const pct = cap > 0 ? Math.min(100, Math.round((catSpent / cap) * 100)) : catSpent > 0 ? 100 : 0;
              return (
                <div key={cat}>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <span className="text-zinc-300">{cat}</span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      {formatINR(catSpent, sym)}
                      {cap > 0 ? <span className="text-zinc-500"> / {formatINR(cap, sym)}</span> : null}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        cap > 0 && catSpent > cap
                          ? 'bg-rose-400'
                          : cap > 0 && catSpent >= cap * 0.8
                          ? 'bg-amber-400'
                          : 'bg-zinc-200'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Daily Spend
            </h3>
            <span className="font-mono text-xs text-zinc-500">Peak {formatINR(maxDaily, sym)}</span>
          </div>

          <div className="flex h-44 items-end gap-1 rounded-lg border border-white/[0.06] bg-[#08080a] p-3">
            {dailyBars.map((b) => {
              const heightPct = b.amount > 0 ? Math.max(6, Math.round((b.amount / maxDaily) * 100)) : 2;
              return (
                <div
                  key={b.day}
                  title={`${b.date}: ${formatINR(b.amount, sym)}`}
                  className="group flex h-full flex-1 flex-col items-center justify-end"
                >
                  <div
                    className={`w-full rounded-t transition-all ${
                      b.amount > 0 ? 'bg-zinc-200 group-hover:bg-white' : 'bg-white/[0.05]'
                    }`}
                    style={{ height: `${heightPct}%` }}
                  />
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex justify-between font-mono text-[10px] text-zinc-600">
            <span>01</span>
            <span>{String(Math.ceil(daysInMonth / 2)).padStart(2, '0')}</span>
            <span>{daysInMonth}</span>
          </div>
        </div>
      </div>

      {/* Transactions List */}
      <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Transactions ({filteredTx.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search..."
                className="rounded-lg border border-white/[0.08] bg-[#111115] py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder-zinc-600"
              />
            </div>
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="rounded-lg border border-white/[0.08] bg-[#111115] px-2.5 py-1.5 text-xs text-zinc-300"
            >
              <option value="All">All Categories</option>
              {[...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filteredTx.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/[0.08] py-10 text-center text-xs text-zinc-500">
            No transactions recorded for {monthLabel}.
          </p>
        ) : (
          <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.08] bg-[#08080a]">
            {filteredTx.map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-zinc-100">{t.title}</span>
                    <span className="rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-zinc-400">
                      {t.category}
                    </span>
                    <span className="font-mono text-[10px] text-zinc-500">{t.payment_mode}</span>
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                    {t.date}
                    {t.notes ? ` · ${t.notes}` : ''}
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      t.type === 'income' ? 'text-emerald-400' : 'text-zinc-100'
                    }`}
                  >
                    {t.type === 'income' ? '+' : '-'}
                    {formatINR(t.amount, sym)}
                  </span>
                  <button
                    onClick={() => handleDelete(t.id)}
                    className="rounded p-1 text-zinc-600 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add Transaction Modal */}
      <Modal open={showAdd} onClose={() => setShowAdd(false)} title="Add Expense or Income">
        <form onSubmit={handleAdd} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-white/[0.08] bg-[#111115] p-1">
            {(['expense', 'income'] as const).map((tp) => (
              <button
                type="button"
                key={tp}
                onClick={() =>
                  setForm({
                    ...form,
                    type: tp,
                    category: tp === 'expense' ? EXPENSE_CATEGORIES[0] : INCOME_CATEGORIES[0],
                  })
                }
                className={`rounded-md py-1.5 text-xs font-medium capitalize transition ${
                  form.type === tp ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400'
                }`}
              >
                {tp}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Amount ({sym}) *
              </label>
              <input
                type="number"
                required
                min="0.01"
                step="0.01"
                placeholder="250"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Date *</label>
              <input
                type="date"
                required
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Title / Merchant *
            </label>
            <input
              type="text"
              required
              placeholder="Canteen Lunch, Metro, Textbooks"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Category</label>
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              >
                {(form.type === 'expense' ? EXPENSE_CATEGORIES : INCOME_CATEGORIES).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Payment Mode</label>
              <select
                value={form.paymentMode}
                onChange={(e) => setForm({ ...form, paymentMode: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              >
                {PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Notes</label>
            <input
              type="text"
              placeholder="Optional"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          {formError && (
            <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {formError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => setShowAdd(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05] disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Entry'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Custom Date Range Excel Export Modal */}
      <Modal
        open={showRangeModal}
        onClose={() => setShowRangeModal(false)}
        title="Export Excel Report — Custom Range"
        subtitle="Generates a 5-sheet .xlsx workbook with dashboard KPIs, ledger, monthly trends, category matrix & insights."
        maxWidth="max-w-md"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!rangeForm.from || !rangeForm.to || rangeForm.from > rangeForm.to) {
              setErrorMsg('Start date must be on or before end date.');
              return;
            }
            setShowRangeModal(false);
            await downloadExcelReport('range', rangeForm);
          }}
          className="space-y-3.5"
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">From Date</label>
              <input
                type="date"
                required
                value={rangeForm.from}
                onChange={(e) => setRangeForm({ ...rangeForm, from: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">To Date</label>
              <input
                type="date"
                required
                value={rangeForm.to}
                onChange={(e) => setRangeForm({ ...rangeForm, to: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowRangeModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-300"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Download .xlsx
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
