'use client';

import { useState } from 'react';
import { Modal } from '@/components/Modal';
import { PageHeader } from '@/components/PageHeader';
import { Empty, ErrorNote, Field, PersonSelect, StateNote, Status } from '@/components/payroll/ui';
import { api } from '@/lib/api';
import { messageOf, nameOf, today, useLoad, usePay, type Person } from '@/lib/pay';

interface Overtime {
  id: string;
  date: string;
  type: string;
  minutes: number;
  multiplier: number;
  status: string;
  employee: Person;
}

export default function OvertimePage(): React.JSX.Element {
  const { p, date } = usePay();
  const { data, state, reload } = useLoad<{ items: Overtime[] }>('/overtime?pageSize=200');
  const people = useLoad<{ items: Person[] }>('/employees?pageSize=200');
  const blank = { employeeId: '', date: today(), type: 'OVERTIME', hours: '', multiplier: '1' };
  const [form, setForm] = useState<typeof blank | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = [...(data?.items ?? [])].sort((a, b) => Number(b.status === 'PENDING') - Number(a.status === 'PENDING'));

  async function send(path: string, body: unknown): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await api(path, { method: 'POST', body });
      setForm(null);
      await reload();
    } catch (err) {
      setError(messageOf(err, p('loadError')));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <PageHeader title={p('ot.title')} subtitle={p('ot.subtitle')} action={data ? <button className="btn-primary" onClick={() => { setError(''); setForm(blank); }}>{p('ot.new')}</button> : undefined} />
      {!form && error ? <div className="mb-3"><ErrorNote>{error}</ErrorNote></div> : null}
      {!data ? <StateNote state={state} onRetry={() => void reload()} /> : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          {rows.length === 0 ? <Empty>{p('ot.empty')}</Empty> : (
            <table className="table-base">
              <thead><tr><th>{p('employee')}</th><th>{p('date')}</th><th>{p('ot.type')}</th><th className="!text-end">{p('ot.hours')}</th><th>{p('ot.rate')}</th><th>{p('runs.status')}</th><th><span className="sr-only">{p('approve')}</span></th></tr></thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id}>
                    <td className="font-medium text-slate-900">{nameOf(o.employee)}</td>
                    <td className="whitespace-nowrap">{date(o.date)}</td>
                    <td>{p(`ot.${o.type}`)}</td>
                    <td className="text-end tabular-nums">{Math.round((o.minutes / 60) * 100) / 100}</td>
                    <td>{o.multiplier > 1 ? <bdi>{o.multiplier}×</bdi> : p('ot.companyRate')}</td>
                    <td><Status value={o.status} /></td>
                    <td>
                      {o.status === 'PENDING' ? (
                        <div className="flex justify-end gap-3">
                          <button className="font-medium text-brand-700 hover:underline" disabled={busy} onClick={() => void send(`/overtime/${o.id}/decide`, { decision: 'APPROVED' })}>{p('approve')}</button>
                          <button className="font-medium text-red-700 hover:underline" disabled={busy} onClick={() => void send(`/overtime/${o.id}/decide`, { decision: 'REJECTED' })}>{p('reject')}</button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      <Modal open={form !== null} title={p('ot.new')} onClose={() => setForm(null)}>
        {form ? (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void send('/overtime', { employeeId: form.employeeId, date: form.date, type: form.type, minutes: Math.round(Number(form.hours) * 60), multiplier: form.multiplier || 1 }); }}>
            <Field label={p('employee')}><PersonSelect people={people.data?.items ?? []} value={form.employeeId} onChange={(employeeId) => setForm({ ...form, employeeId })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={p('date')}><input type="date" className="input" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
              <Field label={p('ot.type')}><select className="input" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{['OVERTIME', 'PRE_OT', 'POST_OT', 'REST_DAY_OT', 'HOLIDAY_OT'].map((x) => <option key={x} value={x}>{p(`ot.${x}`)}</option>)}</select></Field>
              <Field label={p('ot.hours')}><input type="number" className="input" min="0.25" max="24" step="0.25" required value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} /></Field>
              <Field label={p('ot.rate')} hint={p('ot.rateHint')}><input type="number" className="input" min="1" max="3" step="0.05" value={form.multiplier} onChange={(e) => setForm({ ...form, multiplier: e.target.value })} /></Field>
            </div>
            <ErrorNote>{error}</ErrorNote>
            <div className="flex justify-end"><button className="btn-primary" disabled={busy}>{p('add')}</button></div>
          </form>
        ) : null}
      </Modal>
    </div>
  );
}
