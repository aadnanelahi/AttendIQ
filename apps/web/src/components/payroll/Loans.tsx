'use client';

import { useState } from 'react';
import { useConfirm } from '@/components/ConfirmProvider';
import { Modal } from '@/components/Modal';
import { Empty, ErrorNote, Field, PersonSelect, StateNote, Status } from '@/components/payroll/ui';
import { api } from '@/lib/api';
import { messageOf, nameOf, today, useLoad, usePay, type Person } from '@/lib/pay';

interface Loan {
  id: string;
  type: string;
  amount: number;
  installment: number;
  balance: number;
  startDate: string;
  status: string;
  note: string | null;
  employee: Person;
  repayments: { id: string }[];
}

export function Loans(): React.JSX.Element {
  const { p, num, date } = usePay();
  const confirm = useConfirm();
  const { data, state, reload } = useLoad<Loan[]>('/payroll/loans');
  const people = useLoad<{ items: Person[] }>('/payroll/employees');
  const blank = { employeeId: '', type: 'LOAN', amount: '', installment: '', startDate: `${today().slice(0, 7)}-01`, note: '' };
  const [form, setForm] = useState<typeof blank | null>(null);
  const [repay, setRepay] = useState<{ loan: Loan; amount: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return <StateNote state={state} onRetry={() => void reload()} />;

  async function send(path: string, method: string, body?: unknown): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await api(path, { method, body });
      setForm(null);
      setRepay(null);
      await reload();
    } catch (err) {
      setError(messageOf(err, p('loadError')));
    } finally {
      setBusy(false);
    }
  }
  const months = form && Number(form.installment) > 0 ? Math.ceil(Number(form.amount) / Number(form.installment)) : 0;
  const link = 'font-medium text-brand-700 hover:underline disabled:opacity-50';

  return (
    <div>
      <div className="mb-4 flex justify-end"><button className="btn-primary" onClick={() => { setError(''); setForm(blank); }}>{p('loans.new')}</button></div>
      {!form && !repay && error ? <div className="mb-3"><ErrorNote>{error}</ErrorNote></div> : null}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        {data.length === 0 ? <Empty>{p('loans.empty')}</Empty> : (
          <table className="table-base">
            <thead><tr><th>{p('employee')}</th><th>{p('loans.type')}</th><th className="!text-end">{p('loans.installment')}</th><th className="!text-end">{p('loans.balance')}</th><th>{p('runs.status')}</th><th><span className="sr-only">{p('edit')}</span></th></tr></thead>
            <tbody>
              {data.map((l) => (
                <tr key={l.id}>
                  <td><span className="font-medium text-slate-900">{nameOf(l.employee)}</span><span className="block text-xs text-slate-500">{l.employee.employeeNumber}</span></td>
                  <td>{p(`loans.${l.type}`)}<span className="block text-xs text-slate-500">{l.note || date(l.startDate)}</span></td>
                  <td className="text-end tabular-nums">{num(l.installment)}</td>
                  <td className="text-end tabular-nums font-medium text-slate-900">{num(l.balance)}<span className="block text-xs font-normal text-slate-500">{p('loans.progress', { paid: num(l.amount - l.balance), total: num(l.amount) })}</span></td>
                  <td><Status value={l.status} /></td>
                  <td>
                    <div className="flex justify-end gap-3 whitespace-nowrap">
                      {l.status !== 'CLOSED' ? <button className={link} disabled={busy} onClick={() => { setError(''); setRepay({ loan: l, amount: '' }); }}>{p('loans.repay')}</button> : null}
                      {l.status !== 'CLOSED' ? <button className={link} disabled={busy} onClick={() => void send(`/payroll/loans/${l.id}`, 'PUT', { status: l.status === 'PAUSED' ? 'ACTIVE' : 'PAUSED' })}>{l.status === 'PAUSED' ? p('loans.resume') : p('loans.pause')}</button> : null}
                      {l.repayments.length === 0 ? <button className="font-medium text-red-700 hover:underline" disabled={busy} onClick={() => void confirm(p('loans.deleteConfirm')).then((ok) => (ok ? send(`/payroll/loans/${l.id}`, 'DELETE') : undefined))}>{p('loans.delete')}</button> : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Modal open={form !== null} title={p('loans.new')} onClose={() => setForm(null)}>
        {form ? (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void send('/payroll/loans', 'POST', { ...form, note: form.note || undefined }); }}>
            <Field label={p('employee')}><PersonSelect people={people.data?.items ?? []} value={form.employeeId} onChange={(employeeId) => setForm({ ...form, employeeId })} /></Field>
            <Field label={p('loans.type')}><select className="input" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{['LOAN', 'ADVANCE'].map((x) => <option key={x} value={x}>{p(`loans.${x}`)}</option>)}</select></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={p('amount')}><input className="input" type="number" min="0.01" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
              <Field label={p('loans.installment')} hint={months > 0 ? p('loans.months', { n: months }) : undefined}><input className="input" type="number" min="0.01" step="0.01" required value={form.installment} onChange={(e) => setForm({ ...form, installment: e.target.value })} /></Field>
            </div>
            <Field label={p('loans.start')}><input className="input" type="date" required value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
            <Field label={`${p('note')} (${p('optional')})`}><input className="input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            <ErrorNote>{error}</ErrorNote>
            <div className="flex justify-end"><button className="btn-primary" disabled={busy}>{p('add')}</button></div>
          </form>
        ) : null}
      </Modal>
      <Modal open={repay !== null} title={p('loans.repay')} onClose={() => setRepay(null)}>
        {repay ? (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void send(`/payroll/loans/${repay.loan.id}/repay`, 'POST', { amount: repay.amount }); }}>
            <p className="text-sm text-slate-600">{nameOf(repay.loan.employee)}, {p('loans.balance')}: <bdi className="tabular-nums">{num(repay.loan.balance)}</bdi></p>
            <Field label={p('loans.repayAmount')}><input className="input" type="number" min="0.01" max={repay.loan.balance} step="0.01" required autoFocus value={repay.amount} onChange={(e) => setRepay({ ...repay, amount: e.target.value })} /></Field>
            <ErrorNote>{error}</ErrorNote>
            <div className="flex justify-end"><button className="btn-primary" disabled={busy}>{p('loans.repay')}</button></div>
          </form>
        ) : null}
      </Modal>
    </div>
  );
}
