'use client';

import { useState } from 'react';
import { Modal } from '@/components/Modal';
import { Empty, ErrorNote, Field, PersonSelect, StateNote, Status } from '@/components/payroll/ui';
import { api } from '@/lib/api';
import { messageOf, nameOf, today, useLoad, usePay, type Person } from '@/lib/pay';

interface Claim {
  id: string;
  title: string;
  amount: number;
  expenseDate: string;
  status: string;
  employee: Person;
}

/** Shared by payroll staff (choose an employee) and employees claiming for themselves. */
export function ExpenseForm({ people, path, onDone }: { people?: Person[]; path: string; onDone: () => void }): React.JSX.Element {
  const { p } = usePay();
  const [form, setForm] = useState({ employeeId: '', title: '', amount: '', expenseDate: today() });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { employeeId, ...rest } = form;
      await api(path, { method: 'POST', body: people ? { ...rest, employeeId } : rest });
      onDone();
    } catch (err) {
      setError(messageOf(err, p('loadError')));
      setBusy(false);
    }
  }
  return (
    <form className="space-y-4" onSubmit={(e) => void submit(e)}>
      {people ? <Field label={p('employee')}><PersonSelect people={people} value={form.employeeId} onChange={(employeeId) => setForm({ ...form, employeeId })} /></Field> : null}
      <Field label={p('expenses.what')}><input className="input" required maxLength={255} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={p('amount')}><input className="input" type="number" min="0.01" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
        <Field label={p('date')}><input className="input" type="date" required max={today()} value={form.expenseDate} onChange={(e) => setForm({ ...form, expenseDate: e.target.value })} /></Field>
      </div>
      <ErrorNote>{error}</ErrorNote>
      <div className="flex justify-end"><button className="btn-primary" disabled={busy}>{p('add')}</button></div>
    </form>
  );
}

export function Expenses(): React.JSX.Element {
  const { p, num, date } = usePay();
  const { data, state, reload } = useLoad<Claim[]>('/payroll/expenses');
  const people = useLoad<{ items: Person[] }>('/payroll/employees');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  if (!data) return <StateNote state={state} onRetry={() => void reload()} />;
  const rows = [...data].sort((a, b) => Number(b.status === 'PENDING') - Number(a.status === 'PENDING'));

  async function decide(id: string, decision: string): Promise<void> {
    setError('');
    try {
      await api(`/payroll/expenses/${id}/decide`, { method: 'POST', body: { decision } });
      await reload();
    } catch (err) {
      setError(messageOf(err, p('loadError')));
    }
  }
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">{p('expenses.hint')}</p>
        <button className="btn-primary" onClick={() => setAdding(true)}>{p('expenses.new')}</button>
      </div>
      {error ? <div className="mb-3"><ErrorNote>{error}</ErrorNote></div> : null}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        {rows.length === 0 ? <Empty>{p('expenses.empty')}</Empty> : (
          <table className="table-base">
            <thead><tr><th>{p('employee')}</th><th>{p('expenses.what')}</th><th>{p('date')}</th><th className="!text-end">{p('amount')}</th><th>{p('runs.status')}</th><th><span className="sr-only">{p('approve')}</span></th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td className="font-medium text-slate-900">{nameOf(c.employee)}</td>
                  <td>{c.title}</td>
                  <td className="whitespace-nowrap text-slate-600">{date(c.expenseDate)}</td>
                  <td className="text-end tabular-nums font-medium text-slate-900">{num(c.amount)}</td>
                  <td><Status value={c.status} /></td>
                  <td>
                    {c.status === 'PENDING' ? (
                      <div className="flex justify-end gap-3">
                        <button className="font-medium text-brand-700 hover:underline" onClick={() => void decide(c.id, 'APPROVED')}>{p('approve')}</button>
                        <button className="font-medium text-red-700 hover:underline" onClick={() => void decide(c.id, 'REJECTED')}>{p('reject')}</button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Modal open={adding} title={p('expenses.new')} onClose={() => setAdding(false)}>
        <ExpenseForm people={people.data?.items ?? []} path="/payroll/expenses" onDone={() => { setAdding(false); void reload(); }} />
      </Modal>
    </div>
  );
}
