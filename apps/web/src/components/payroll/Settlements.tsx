'use client';

import { useState } from 'react';
import { useConfirm } from '@/components/ConfirmProvider';
import { Drawer, Empty, ErrorNote, Field, PersonSelect, StateNote, Status } from '@/components/payroll/ui';
import { api } from '@/lib/api';
import { messageOf, nameOf, today, useLoad, usePay, type Person } from '@/lib/pay';

interface SettlementLine {
  code: string;
  name: string;
  type: 'EARNING' | 'DEDUCTION';
  amount: number;
  basis?: string;
}
interface Breakdown {
  lines: SettlementLine[];
  gratuity: { serviceYears: number } | null;
  basicSalary: number;
  loanLeft: number;
}
interface Settlement {
  id: string;
  employee: Person;
  lastWorkingDay: string;
  reason: string;
  status: string;
  total: number;
  breakdown: Breakdown;
}
interface Liability {
  asOf: string;
  total: number;
  items: { employee: Person; joiningDate: string | null; basicSalary: number; pension: boolean; gratuity: { serviceYears: number; accrued: number; amount: number } | null }[];
}

function BreakdownView({ breakdown, total }: { breakdown: Breakdown; total: number }): React.JSX.Element {
  const { p, num, aed, basis } = usePay();
  const label = (l: SettlementLine): string => (l.code === 'ADDITION' || l.code === 'DEDUCTION' ? l.name : p(`settle.${l.code}`));
  return (
    <div className="text-sm">
      {breakdown.gratuity ? <p className="mb-2 text-slate-600">{p('settle.gratuityBasis', { years: breakdown.gratuity.serviceYears.toFixed(2), basic: num(breakdown.basicSalary) })}</p> : null}
      <ul className="divide-y divide-slate-100">
        {breakdown.lines.map((l, n) => (
          <li key={n} className="flex justify-between gap-3 py-2">
            <span className="text-slate-700">{label(l)}{l.basis ? <span className="ms-2 text-xs text-slate-500"><bdi>{basis(l.basis)}</bdi></span> : null}</span>
            <span className="tabular-nums text-slate-900" dir="ltr">{l.type === 'DEDUCTION' ? '−' : ''}{num(l.amount)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 flex justify-between border-t border-slate-900 pt-3 text-base font-semibold text-slate-900"><span>{p('settle.total')}</span><bdi className="tabular-nums">{aed(total)}</bdi></p>
      {total < 0 ? <p className="mt-2 text-red-700">{p('settle.owes', { amount: aed(-total) })}</p> : null}
      {breakdown.loanLeft > 0 ? <p className="mt-2 text-amber-800">{p('settle.loanLeft', { amount: aed(breakdown.loanLeft) })}</p> : null}
    </div>
  );
}

export function Settlements(): React.JSX.Element {
  const { p, num, aed, date } = usePay();
  const confirm = useConfirm();
  const list = useLoad<Settlement[]>('/payroll/settlements');
  const liability = useLoad<Liability>('/payroll/gratuity');
  const blank = { employeeId: '', lastWorkingDay: today(), reason: 'RESIGNATION', leaveDays: '', noticeDays: '', extras: [] as { type: 'additions' | 'deductions'; name: string; amount: string }[] };
  const [form, setForm] = useState<typeof blank | null>(null);
  const [preview, setPreview] = useState<{ breakdown: Breakdown; total: number } | null>(null);
  const [viewing, setViewing] = useState<Settlement | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!list.data || !liability.data) return <StateNote state={list.data ? liability.state : list.state} onRetry={() => { void list.reload(); void liability.reload(); }} />;

  const edit = (patch: Partial<typeof blank>): void => {
    setPreview(null);
    setForm((f) => (f ? { ...f, ...patch } : f));
  };
  const body = (): unknown => {
    const pick = (type: string): { name: string; amount: string }[] => form!.extras.filter((x) => x.type === type && x.name.trim() && x.amount).map(({ name, amount }) => ({ name, amount }));
    return { employeeId: form!.employeeId, lastWorkingDay: form!.lastWorkingDay, reason: form!.reason, leaveDays: form!.leaveDays || 0, noticeDays: form!.noticeDays || 0, additions: pick('additions'), deductions: pick('deductions') };
  };
  async function run(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(messageOf(err, p('loadError')));
      void list.reload();
    } finally {
      setBusy(false);
    }
  }
  const refresh = async (): Promise<void> => {
    await Promise.all([list.reload(), liability.reload()]);
  };
  const act = (s: Settlement, action: 'approve' | 'pay' | 'delete'): Promise<void> =>
    run(async () => {
      const question = action === 'approve' ? p('settle.approveConfirm', { amount: aed(s.total), name: nameOf(s.employee) }) : action === 'pay' ? p('settle.payConfirm') : p('settle.deleteConfirm');
      if (!(await confirm(question, { confirmLabel: action === 'approve' ? p('approve') : action === 'pay' ? p('settle.pay') : undefined, tone: action === 'delete' ? 'danger' : 'primary' }))) return;
      if (action === 'delete') await api(`/payroll/settlements/${s.id}`, { method: 'DELETE' });
      else await api(`/payroll/settlements/${s.id}/${action}`, { method: 'POST', body: action === 'pay' ? { paidAt: today() } : {} });
      setViewing(null);
      await refresh();
    });

  return (
    <div className="space-y-8">
      <section>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-600">{p('settle.dueNote')}</p>
          <button className="btn-primary" onClick={() => { setError(''); setPreview(null); setForm(blank); }}>{p('settle.new')}</button>
        </div>
        {!form && !viewing && error ? <div className="mb-3"><ErrorNote>{error}</ErrorNote></div> : null}
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          {list.data.length === 0 ? <Empty>{p('settle.empty')}</Empty> : (
            <table className="table-base">
              <thead><tr><th>{p('employee')}</th><th>{p('settle.lastDay')}</th><th>{p('settle.reason')}</th><th className="!text-end">{p('settle.total')}</th><th>{p('runs.status')}</th><th><span className="sr-only">{p('runs.openRow')}</span></th></tr></thead>
              <tbody>
                {list.data.map((s) => (
                  <tr key={s.id}>
                    <td className="font-medium text-slate-900">{nameOf(s.employee)}</td>
                    <td className="whitespace-nowrap">{date(s.lastWorkingDay)}</td>
                    <td>{p(`settle.${s.reason}`)}</td>
                    <td className="text-end tabular-nums font-medium text-slate-900">{num(s.total)}</td>
                    <td><Status value={s.status} /></td>
                    <td className="text-end"><button className="font-medium text-brand-700 hover:underline" onClick={() => { setError(''); setViewing(s); }}>{p('runs.openRow')}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-semibold text-slate-900">{p('settle.liability')}</h2>
            <p className="mt-0.5 text-sm text-slate-600">{p('settle.liabilityHint', { date: date(liability.data.asOf) })}</p>
          </div>
          <bdi className="text-xl font-semibold tabular-nums text-slate-900">{aed(liability.data.total)}</bdi>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="table-base">
            <thead><tr><th>{p('employee')}</th><th className="!text-end">{p('settle.years')}</th><th className="!text-end">{p('salaries.basic')}</th><th className="!text-end">{p('settle.accrued')}</th><th className="!text-end">{p('settle.payable')}</th></tr></thead>
            <tbody>
              {liability.data.items.map((r) => (
                <tr key={r.employee.id}>
                  <td className="font-medium text-slate-900">{nameOf(r.employee)}</td>
                  {r.gratuity ? (
                    <><td className="text-end tabular-nums">{r.gratuity.serviceYears.toFixed(1)}</td><td className="text-end tabular-nums">{num(r.basicSalary)}</td><td className="text-end tabular-nums font-medium text-slate-900">{num(r.gratuity.accrued)}</td><td className="text-end tabular-nums">{num(r.gratuity.amount)}</td></>
                  ) : <td colSpan={4} className="text-end text-slate-500">{r.pension ? p('settle.nationalPension') : r.joiningDate ? '' : p('settle.noDate')}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Drawer
        open={form !== null}
        title={p('settle.new')}
        onClose={() => setForm(null)}
        footer={
          <>
            <button form="settle-form" className={preview ? 'btn-ghost' : 'btn-primary'} disabled={busy}>{p('settle.preview')}</button>
            {preview ? <button className="btn-primary" disabled={busy} onClick={() => void run(async () => { await api('/payroll/settlements', { method: 'POST', body: body() }); setForm(null); await refresh(); })}>{p('settle.save')}</button> : null}
          </>
        }
      >
        {form ? (
          <>
            <form id="settle-form" className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => setPreview(await api('/payroll/settlements/preview', { method: 'POST', body: body() }))); }}>
              <Field label={p('employee')}><PersonSelect people={liability.data.items.map((i) => i.employee)} value={form.employeeId} onChange={(employeeId) => edit({ employeeId })} /></Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={p('settle.lastDay')}><input type="date" className="input" required value={form.lastWorkingDay} onChange={(e) => edit({ lastWorkingDay: e.target.value })} /></Field>
                <Field label={p('settle.reason')}><select className="input" value={form.reason} onChange={(e) => edit({ reason: e.target.value })}>{['RESIGNATION', 'TERMINATION', 'CONTRACT_END', 'OTHER'].map((r) => <option key={r} value={r}>{p(`settle.${r}`)}</option>)}</select></Field>
                <Field label={p('settle.leaveDays')}><input type="number" min="0" max="365" step="0.5" className="input" value={form.leaveDays} onChange={(e) => edit({ leaveDays: e.target.value })} /></Field>
                <Field label={p('settle.notice')} hint={p('settle.noticeHint')}><input type="number" min="-365" max="365" className="input" value={form.noticeDays} onChange={(e) => edit({ noticeDays: e.target.value })} /></Field>
              </div>
              {form.extras.map((x, n) => {
                const update = (patch: object): void => edit({ extras: form.extras.map((y, i) => (i === n ? { ...y, ...patch } : y)) });
                return (
                  <div key={n} className="grid grid-cols-[7.5rem_1fr_7rem_auto] items-end gap-2">
                    <select className="input" aria-label={p('loans.type')} value={x.type} onChange={(e) => update({ type: e.target.value })}><option value="additions">{p('drawer.addition')}</option><option value="deductions">{p('drawer.deduction')}</option></select>
                    <input className="input" placeholder={p('settle.name')} aria-label={p('settle.name')} value={x.name} onChange={(e) => update({ name: e.target.value })} />
                    <input className="input" type="number" min="0.01" step="0.01" placeholder="0.00" aria-label={p('amount')} value={x.amount} onChange={(e) => update({ amount: e.target.value })} />
                    <button type="button" className="px-1 py-2 text-sm font-medium text-red-700 hover:underline" onClick={() => edit({ extras: form.extras.filter((_, i) => i !== n) })}>{p('drawer.remove')}</button>
                  </div>
                );
              })}
              <button type="button" className="text-sm font-medium text-brand-700 hover:underline" onClick={() => edit({ extras: [...form.extras, { type: 'additions', name: '', amount: '' }] })}>{p('settle.addExtra')}</button>
              <p className="text-sm text-slate-600">{p('settle.salaryNote')}</p>
            </form>
            <ErrorNote>{error}</ErrorNote>
            {preview ? <BreakdownView {...preview} /> : null}
          </>
        ) : null}
      </Drawer>

      <Drawer
        open={viewing !== null}
        title={viewing ? nameOf(viewing.employee) : ''}
        subtitle={viewing ? `${p('settle.lastDay')}: ${date(viewing.lastWorkingDay)}` : undefined}
        onClose={() => setViewing(null)}
        footer={viewing ? (
          <>
            {viewing.status === 'DRAFT' ? <button className="btn-ghost" disabled={busy} onClick={() => void act(viewing, 'delete')}>{p('loans.delete')}</button> : null}
            {viewing.status === 'DRAFT' ? <button className="btn-primary" disabled={busy || viewing.total < 0} onClick={() => void act(viewing, 'approve')}>{p('approve')}</button> : null}
            {viewing.status === 'APPROVED' ? <button className="btn-primary" disabled={busy} onClick={() => void act(viewing, 'pay')}>{p('settle.pay')}</button> : null}
          </>
        ) : null}
      >
        <ErrorNote>{error}</ErrorNote>
        {viewing ? (() => { const s = list.data.find((x) => x.id === viewing.id) ?? viewing; return <BreakdownView breakdown={s.breakdown} total={s.total} />; })() : null}
      </Drawer>
    </div>
  );
}
