'use client';

import { useMemo, useState } from 'react';
import { useConfirm } from '@/components/ConfirmProvider';
import { Modal } from '@/components/Modal';
import { SalaryDrawer } from '@/components/payroll/SalaryDrawer';
import { Steps } from '@/components/payroll/Steps';
import { Drawer, Empty, ErrorNote, Field, Segments, StateNote, Status } from '@/components/payroll/ui';
import { api } from '@/lib/api';
import { download, messageOf, nameOf, today, useLoad, usePay, type Go, type PayLine, type Person } from '@/lib/pay';

interface Warning {
  code: string;
  severity: 'ERROR' | 'WARNING' | 'INFO';
  value?: number;
}
interface Item {
  id: string;
  employee: Person;
  snapshot: { designation?: string | null; department?: string | null; monthlySalary?: number; paymentMethod?: string } | null;
  gross: number;
  deductions: number;
  net: number;
  employerPension: number;
  previousNet: number | null;
  lines: PayLine[];
  warnings: Warning[];
  days: { present?: number; absent?: number; paidLeave?: number; unpaidLeave?: number; noData?: number; overtimeMinutes?: number } | null;
  skipped: boolean;
  paidAt: string | null;
}
interface Review {
  id: string;
  status: string;
  month: string;
  dueDate: string;
  calculatedAt: string | null;
  currentEngine: boolean;
  totals: { gross: number; net: number; deductions?: number; employerPension?: number; count: number } | null;
  previousMonth: string | null;
  previousNet: number | null;
  adjustments: { id: string }[];
  items: Item[];
}
interface WpsCheck {
  count: number;
  total: number;
  outside: number;
  issues: { code: string; employeeId: string | null; employee: string | null }[];
}
type Filter = 'all' | 'attention' | 'changed' | 'skipped';

const WARN_TONE = { ERROR: 'text-red-700', WARNING: 'text-amber-700', INFO: 'text-slate-600' } as const;

export function PayRunView({ id, go }: { id: string; go: Go }): React.JSX.Element {
  const { p, aed, num, month, date, locale, line } = usePay();
  const confirm = useConfirm();
  const { data: run, state, reload } = useLoad<Review>(`/payroll/runs/${id}/review`);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [salaryFor, setSalaryFor] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [wps, setWps] = useState<WpsCheck | null>(null);
  const [paying, setPaying] = useState(false);
  const [payDate, setPayDate] = useState(today());

  const groups = useMemo(() => {
    const items = run?.items ?? [];
    const active = items.filter((i) => !i.skipped);
    return {
      all: active,
      attention: active.filter((i) => i.warnings.some((w) => w.severity !== 'INFO')),
      changed: active.filter((i) => i.previousNet === null || Math.abs(i.net - i.previousNet) >= 0.01),
      skipped: items.filter((i) => i.skipped),
    };
  }, [run]);

  if (!run) return <StateNote state={state} onRetry={() => void reload()} />;

  const draft = run.status === 'DRAFT';
  const approved = run.status === 'APPROVED';
  const settled = approved || run.status === 'COMPLETED';
  const blockers = groups.all.filter((i) => i.warnings.some((w) => w.severity === 'ERROR')).length;
  const unpaid = groups.all.filter((i) => !i.paidAt);
  const needle = q.trim().toLowerCase();
  const rows = groups[filter].filter((i) => !needle || `${i.employee.employeeNumber} ${nameOf(i.employee)}`.toLowerCase().includes(needle));
  const open = run.items.find((i) => i.id === openId) ?? null;
  // Recalculating gives items new ids, so follow the employee instead.
  const openEmployee = open?.employee.id;
  const sum = (f: (i: Item) => number): number => rows.reduce((s, i) => s + f(i), 0);
  const total = run.totals;

  async function act(path: string, options: { method?: string; body?: unknown }): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      await api(path, options);
      return true;
    } catch (err) {
      setError(messageOf(err, p('loadError')));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const post = async (action: string, body: unknown = {}): Promise<boolean> => {
    const ok = await act(`/payroll/runs/${id}/${action}`, { method: 'POST', body });
    await reload();
    return ok;
  };

  async function approve(): Promise<void> {
    if (await confirm(p('run.approveConfirm', { amount: aed(total?.net ?? 0), n: groups.all.length }), { confirmLabel: p('run.approve'), tone: 'primary' })) await post('approve');
  }
  async function reopen(): Promise<void> {
    if (await confirm(p('run.reopenConfirm'), { confirmLabel: p('run.reopen'), tone: 'primary' })) await post('reopen');
  }
  async function remove(): Promise<void> {
    if (!(await confirm(p('run.deleteConfirm')))) return;
    if (await act(`/payroll/runs/${id}`, { method: 'DELETE' })) go('runs');
  }
  async function getReport(type: string): Promise<void> {
    try {
      const file = await api<{ fileName: string; content: string }>(`/payroll/runs/${id}/report?type=${type}`);
      download(file.fileName, file.content);
    } catch (err) {
      setError(messageOf(err, p('loadError')));
    }
  }
  async function openWps(): Promise<void> {
    try {
      setWps(await api<WpsCheck>(`/payroll/runs/${id}/wps`));
    } catch (err) {
      setError(messageOf(err, p('loadError')));
    }
  }
  async function getSif(): Promise<void> {
    try {
      const file = await api<{ fileName: string; content: string }>(`/payroll/runs/${id}/wps`, { method: 'POST', body: {} });
      download(file.fileName, file.content, 'text/plain;charset=us-ascii');
      setWps(null);
    } catch (err) {
      setWps(null);
      setError(messageOf(err, p('loadError')));
    }
  }
  async function recordPayment(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (await post('pay', { paidAt: payDate, ...(picked.size > 0 ? { itemIds: [...picked] } : {}) })) setPicked(new Set());
    setPaying(false);
  }

  const warnText = (w: Warning): string => p(`warn.${w.code}`, { v: w.value === undefined ? '' : Number.isInteger(w.value) ? w.value : num(w.value) });
  const change = (i: Item): React.ReactNode => {
    if (i.previousNet === null) return <span className="text-slate-500">{run.previousMonth ? p('run.isNew') : ''}</span>;
    const d = i.net - i.previousNet;
    if (Math.abs(d) < 0.01) return <span className="text-slate-400">0.00</span>;
    return <span className={d > 0 ? 'text-emerald-700' : 'text-red-700'}>{d > 0 ? '+' : '−'}{num(Math.abs(d))}</span>;
  };
  const diff = run.previousNet !== null && run.previousMonth ? (total?.net ?? 0) - run.previousNet : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <button className="text-sm font-medium text-brand-700 hover:underline" onClick={() => go('runs')}>{p('run.back')}</button>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <h2 className="text-2xl font-semibold text-slate-900">{month(run.month)}</h2>
            <Status value={run.status} />
          </div>
          {draft && run.calculatedAt ? (
            <p className="mt-1 text-sm text-slate-500">
              {p('run.calculated', { when: new Intl.DateTimeFormat(locale === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(run.calculatedAt)) })}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {draft ? (
            <>
              <button className="btn-ghost" disabled={busy} onClick={() => void remove()}>{p('run.delete')}</button>
              <button className="btn-ghost" disabled={busy} title={p('run.recalculateHint')} onClick={() => void post('recalculate')}>{p('run.recalculate')}</button>
              <button className="btn-primary" disabled={busy || blockers > 0 || !run.currentEngine} onClick={() => void approve()}>{p('run.approve')}</button>
            </>
          ) : null}
          {settled ? (
            <>
              {approved && unpaid.length === groups.all.length ? <button className="btn-ghost" disabled={busy} onClick={() => void reopen()}>{p('run.reopen')}</button> : null}
              <select className="input w-auto" value="" aria-label={p('run.downloads')} onChange={(e) => void getReport(e.target.value)}>
                <option value="" disabled>{p('run.downloads')}</option>
                {['register', 'bank', 'journal'].map((x) => <option key={x} value={x}>{p(`run.${x}`)}</option>)}
              </select>
              <button className={approved ? 'btn-primary' : 'btn-ghost'} onClick={() => void openWps()}>{p('run.wps')}</button>
              {approved ? <button className="btn-ghost" disabled={busy} onClick={() => setPaying(true)}>{p('run.pay')}</button> : null}
            </>
          ) : null}
        </div>
      </div>

      <ErrorNote>{error}</ErrorNote>
      {draft && !run.currentEngine ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{p('run.old')}</p> : null}
      {draft && blockers > 0 ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{p('run.blockers', { n: blockers })}</p>
      ) : null}

      <section className="card space-y-6">
        <Steps status={run.status} />
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 lg:grid-cols-4">
          <Figure label={p('run.net')} value={aed(total?.net ?? 0)} strong note={diff !== null && Math.abs(diff) >= 0.01 ? p('run.vsLast', { sign: diff > 0 ? '+' : '−', amount: num(Math.abs(diff)), month: month(run.previousMonth!, 'short') }) : undefined} />
          <Figure label={p('run.gross')} value={aed(total?.gross ?? 0)} />
          <Figure label={p('run.deductions')} value={aed(total?.deductions ?? (total ? total.gross - total.net : 0))} />
          <Figure label={p('run.employerPension')} value={aed(total?.employerPension ?? 0)} />
        </dl>
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <Segments
            value={filter}
            onChange={setFilter}
            options={(['all', 'attention', 'changed', 'skipped'] as const).filter((f) => f !== 'changed' || run.previousMonth).map((f) => ({ id: f, label: p(`run.${f}`), count: groups[f].length }))}
          />
          <input type="search" className="input max-w-xs" placeholder={p('run.search')} aria-label={p('run.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="table-base">
            <thead>
              <tr>
                {approved ? <th className="w-8"><span className="sr-only">{p('run.pay')}</span></th> : null}
                <th>{p('employee')}</th>
                <th className="!text-end">{p('run.monthly')}</th>
                <th className="!text-end">{p('run.gross')}</th>
                <th className="!text-end">{p('run.deductions')}</th>
                <th className="!text-end">{p('run.net')}</th>
                {run.previousMonth ? <th className="!text-end">{p('run.change')}</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => {
                const flags = i.warnings.filter((w) => w.severity !== 'INFO');
                return (
                  <tr key={i.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpenId(i.id)}>
                    {approved ? (
                      <td onClick={(e) => e.stopPropagation()}>
                        {!i.paidAt && !i.skipped ? (
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-brand-600"
                            aria-label={p('run.select', { name: nameOf(i.employee) })}
                            checked={picked.has(i.id)}
                            onChange={(e) => setPicked((prev) => { const next = new Set(prev); if (e.target.checked) next.add(i.id); else next.delete(i.id); return next; })}
                          />
                        ) : null}
                      </td>
                    ) : null}
                    <td>
                      <button className="text-start font-medium text-slate-900 hover:underline" onClick={(e) => { e.stopPropagation(); setOpenId(i.id); }}>{nameOf(i.employee)}</button>
                      <span className="block text-xs text-slate-500">{[i.employee.employeeNumber, i.snapshot?.designation].filter(Boolean).join(', ')}</span>
                      {flags.map((w) => <span key={w.code} className={`mt-0.5 block text-xs ${WARN_TONE[w.severity]}`}>{warnText(w)}</span>)}
                      {settled && i.paidAt ? <span className="mt-0.5 block text-xs text-emerald-700">{p('run.paid', { date: date(i.paidAt) })}</span> : null}
                    </td>
                    <td className="text-end tabular-nums text-slate-600">{num(i.snapshot?.monthlySalary ?? 0)}</td>
                    <td className="text-end tabular-nums text-slate-600">{num(i.gross)}</td>
                    <td className="text-end tabular-nums text-slate-600">{num(i.deductions || i.gross - i.net)}</td>
                    <td className="text-end font-semibold tabular-nums text-slate-900">{num(i.net)}</td>
                    {run.previousMonth ? <td className="text-end tabular-nums" dir="ltr">{change(i)}</td> : null}
                  </tr>
                );
              })}
            </tbody>
            {rows.length > 0 ? (
              <tfoot>
                <tr className="bg-slate-50 font-semibold text-slate-900">
                  <td className="px-4 py-3" colSpan={approved ? 3 : 2}>{p('run.total', { n: rows.length })}</td>
                  <td className="px-4 py-3 text-end tabular-nums">{num(sum((i) => i.gross))}</td>
                  <td className="px-4 py-3 text-end tabular-nums">{num(sum((i) => i.deductions || i.gross - i.net))}</td>
                  <td className="px-4 py-3 text-end tabular-nums">{num(sum((i) => i.net))}</td>
                  {run.previousMonth ? <td /> : null}
                </tr>
              </tfoot>
            ) : null}
          </table>
          {rows.length === 0 ? <Empty>{p('run.none')}</Empty> : null}
        </div>
      </section>

      <ItemDrawer
        item={open}
        run={run}
        canEdit={draft && run.currentEngine}
        settled={settled}
        warnText={warnText}
        lineName={line}
        onClose={() => setOpenId(null)}
        onSalary={() => { setSalaryFor(openEmployee ?? null); setOpenId(null); }}
        onChanged={async () => {
          const fresh = await api<Review>(`/payroll/runs/${id}/review`);
          await reload();
          setOpenId(fresh.items.find((i) => i.employee.id === openEmployee)?.id ?? null);
        }}
      />
      <SalaryDrawer employeeId={salaryFor} onClose={() => setSalaryFor(null)} onSaved={() => { setSalaryFor(null); if (draft) void post('recalculate'); }} />

      <Modal open={wps !== null} title={p('wps.title')} onClose={() => setWps(null)}>
        {wps ? (
          <div className="space-y-4 text-sm text-slate-700">
            {wps.issues.length > 0 ? (
              <>
                <p>{p('wps.fix')}</p>
                <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
                  {wps.issues.map((x, n) => (
                    <li key={n} className="flex items-center justify-between gap-3 py-2">
                      <span>{x.employee ? <><b className="font-medium text-slate-900">{x.employee}</b><span className="block text-slate-600">{p(`wps.${x.code}`)}</span></> : p(`wps.${x.code}`)}</span>
                      <button className="font-medium text-brand-700 hover:underline" onClick={() => { setWps(null); if (x.employeeId) setSalaryFor(x.employeeId); else go('settings'); }}>{p('overview.fix')}</button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <p className="text-base font-medium text-slate-900">{p('wps.ready', { n: wps.count, amount: aed(wps.total) })}</p>
                <p>{p('wps.upload')}</p>
              </>
            )}
            {wps.outside > 0 ? <p className="text-slate-500">{p('wps.outside', { n: wps.outside })}</p> : null}
            <div className="flex justify-end"><button className="btn-primary" disabled={wps.issues.length > 0} onClick={() => void getSif()}>{p('wps.download')}</button></div>
          </div>
        ) : null}
      </Modal>

      <Modal open={paying} title={p('run.pay')} onClose={() => setPaying(false)}>
        <form className="space-y-4" onSubmit={(e) => void recordPayment(e)}>
          <p className="text-sm font-medium text-slate-900">{picked.size > 0 ? p('run.paySelected', { n: picked.size }) : p('run.payAll', { n: unpaid.length })}</p>
          <Field label={p('run.payDate')} hint={p('run.payHint')}><input type="date" className="input" required value={payDate} onChange={(e) => setPayDate(e.target.value)} /></Field>
          <div className="flex justify-end"><button className="btn-primary" disabled={busy}>{p('run.pay')}</button></div>
        </form>
      </Modal>
    </div>
  );
}

function Figure({ label, value, note, strong }: { label: string; value: string; note?: string; strong?: boolean }): React.JSX.Element {
  return (
    <div>
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className={`mt-0.5 whitespace-nowrap text-base tabular-nums text-slate-900 sm:text-xl ${strong ? 'font-semibold' : ''}`}><bdi>{value}</bdi></dd>
      {note ? <dd className="mt-0.5 text-xs text-slate-500">{note}</dd> : null}
    </div>
  );
}

interface ItemDrawerProps {
  item: Item | null;
  run: Review;
  canEdit: boolean;
  settled: boolean;
  warnText: (w: Warning) => string;
  lineName: (l: PayLine) => string;
  onClose: () => void;
  onSalary: () => void;
  onChanged: () => Promise<void>;
}

function ItemDrawer({ item, run, canEdit, settled, warnText, lineName, onClose, onSalary, onChanged }: ItemDrawerProps): React.JSX.Element | null {
  const { p, num, aed, basis } = usePay();
  const [form, setForm] = useState({ type: 'EARNING', amount: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const slips = useLoad<{ id: string; employeeId: string }[]>(item && settled ? `/payroll/runs/${run.id}/payslips` : null);
  if (!item) return null;
  const adjustable = new Set(run.adjustments.map((a) => a.id));
  const slip = slips.data?.find((s) => s.employeeId === item.employee.id);

  async function change(path: string, method: string, body?: unknown): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await api(path, { method, body });
      setForm({ type: form.type, amount: '', note: '' });
      await onChanged();
    } catch (err) {
      setError(messageOf(err, p('loadError')));
    } finally {
      setBusy(false);
    }
  }
  const lines = (type: string): React.ReactNode =>
    item.lines.filter((l) => l.type === type).map((l, n) => (
      <li key={n} className="flex items-baseline justify-between gap-3 py-1.5">
        <span className="text-slate-700">
          {lineName(l)}
          {l.basis ? <span className="ms-2 text-xs text-slate-500"><bdi>{basis(l.basis)}</bdi></span> : null}
          {canEdit && l.sourceId && adjustable.has(l.sourceId) ? (
            <button className="ms-2 text-xs font-medium text-red-700 hover:underline" disabled={busy} onClick={() => void change(`/payroll/runs/${run.id}/adjustments/${l.sourceId}`, 'DELETE')}>{p('drawer.remove')}</button>
          ) : null}
        </span>
        <span className="tabular-nums text-slate-900">{num(l.amount)}</span>
      </li>
    ));
  const days = item.days ?? {};
  const facts: [string, string][] = [
    ['present', String(days.present ?? 0)], ['absent', String(days.absent ?? 0)], ['paidLeave', String(days.paidLeave ?? 0)],
    ['unpaidLeave', String(days.unpaidLeave ?? 0)], ['noData', String(days.noData ?? 0)], ['overtime', `${Math.round(((days.overtimeMinutes ?? 0) / 60) * 10) / 10} h`],
  ];

  return (
    <Drawer
      open
      title={nameOf(item.employee)}
      subtitle={[item.employee.employeeNumber, item.snapshot?.designation, item.snapshot?.department].filter(Boolean).join(', ')}
      onClose={onClose}
      footer={
        <>
          <button className="btn-ghost" onClick={onSalary}>{p('drawer.salary')}</button>
          {canEdit ? <button className="btn-ghost" disabled={busy} onClick={() => void change(`/payroll/runs/${run.id}/items/${item.id}`, 'PUT', { skipped: !item.skipped })}>{item.skipped ? p('drawer.include') : p('drawer.skip')}</button> : null}
          {slip ? <a className="btn-primary" href={`/payslip/${slip.id}`} target="_blank" rel="noreferrer">{p('run.payslip')}</a> : null}
        </>
      }
    >
      <ErrorNote>{error}</ErrorNote>
      {item.skipped ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{p('drawer.skippedNote')}</p> : null}
      {item.warnings.length > 0 ? <ul className="space-y-1 text-sm">{item.warnings.map((w) => <li key={w.code} className={WARN_TONE[w.severity]}>{warnText(w)}</li>)}</ul> : null}
      <section className="text-sm">
        <h3 className="border-b border-slate-200 pb-1.5 font-semibold text-slate-900">{p('drawer.earnings')}</h3>
        <ul>{lines('EARNING')}</ul>
        <h3 className="mt-4 border-b border-slate-200 pb-1.5 font-semibold text-slate-900">{p('drawer.deductions')}</h3>
        <ul>{lines('DEDUCTION')}</ul>
        <p className="mt-3 flex items-baseline justify-between border-t border-slate-900 pt-3 text-base font-semibold text-slate-900"><span>{p('drawer.net')}</span><bdi className="tabular-nums">{aed(item.net)}</bdi></p>
      </section>
      <section className="text-sm">
        <h3 className="font-semibold text-slate-900">{p('drawer.attendance')}</h3>
        <dl className="mt-2 grid grid-cols-3 gap-3">
          {facts.map(([k, v]) => <div key={k}><dt className="text-xs text-slate-500">{p(`drawer.${k}`)}</dt><dd className="tabular-nums text-slate-900"><bdi>{v}</bdi></dd></div>)}
        </dl>
      </section>
      {canEdit ? (
        <form className="space-y-3 rounded-lg bg-slate-50 p-4" onSubmit={(e) => { e.preventDefault(); void change(`/payroll/runs/${run.id}/adjustments`, 'POST', { employeeId: item.employee.id, type: form.type, amount: form.amount, note: form.note }); }}>
          <h3 className="text-sm font-semibold text-slate-900">{p('drawer.addTitle')}</h3>
          <Segments value={form.type} onChange={(type) => setForm({ ...form, type })} options={[{ id: 'EARNING', label: p('drawer.addition') }, { id: 'DEDUCTION', label: p('drawer.deduction') }]} />
          <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
            <Field label={p('drawer.what')} hint={p('drawer.whatHint')}><input className="input" required maxLength={120} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            <Field label={p('amount')}><input className="input" required type="number" inputMode="decimal" min="0.01" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
          </div>
          <button className="btn-primary" disabled={busy}>{p('add')}</button>
        </form>
      ) : null}
    </Drawer>
  );
}
