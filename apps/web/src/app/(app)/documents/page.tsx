'use client';

import { useState } from 'react';
import { useConfirm } from '@/components/ConfirmProvider';
import { Modal } from '@/components/Modal';
import { PageHeader } from '@/components/PageHeader';
import { Empty, ErrorNote, Field, PersonSelect, Segments, StateNote } from '@/components/payroll/ui';
import { api } from '@/lib/api';
import { messageOf, nameOf, useLoad, usePay, type Person } from '@/lib/pay';

const TYPES = ['PASSPORT', 'VISA', 'EMIRATES_ID', 'LABOUR_CARD', 'HEALTH_INSURANCE', 'CONTRACT', 'DRIVING_LICENCE', 'OTHER'];
interface Doc {
  id: string;
  employeeId: string;
  type: string;
  number: string | null;
  issueDate: string | null;
  expiryDate: string | null;
  employee: Person;
}
const BLANK = { id: '', employeeId: '', type: 'VISA', number: '', issueDate: '', expiryDate: '' };

export default function DocumentsPage(): React.JSX.Element {
  const { p, date } = usePay();
  const confirm = useConfirm();
  const { data, state, reload } = useLoad<{ today: string; items: Doc[] }>('/hr/documents');
  const people = useLoad<{ items: Person[] }>('/employees?pageSize=200');
  const [filter, setFilter] = useState<'all' | 'expired' | 'soon'>('all');
  const [form, setForm] = useState<typeof BLANK | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const daysLeft = (d: Doc): number | null => (d.expiryDate && data ? Math.round((Date.parse(d.expiryDate.slice(0, 10)) - Date.parse(data.today)) / 86_400_000) : null);
  const groups = { all: data?.items ?? [], expired: (data?.items ?? []).filter((d) => (daysLeft(d) ?? 1) < 0), soon: (data?.items ?? []).filter((d) => { const n = daysLeft(d); return n !== null && n >= 0 && n <= 60; }) };

  async function send(path: string, method: string, body?: unknown): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await api(path, { method, body });
      setForm(null);
      await reload();
    } catch (err) {
      setError(messageOf(err, p('loadError')));
    } finally {
      setBusy(false);
    }
  }
  const expiry = (d: Doc): React.JSX.Element => {
    const n = daysLeft(d);
    if (n === null) return <span className="text-slate-500">{p('hr.noExpiry')}</span>;
    return (
      <>
        <span className="block whitespace-nowrap text-slate-900">{date(d.expiryDate)}</span>
        <span className={`text-xs ${n < 0 ? 'font-medium text-red-700' : n <= 60 ? 'font-medium text-amber-800' : 'text-slate-500'}`}>{n < 0 ? p('hr.expired', { n: -n }) : n === 0 ? p('hr.today') : p('hr.left', { n })}</span>
      </>
    );
  };

  return (
    <div>
      <PageHeader title={p('hr.title')} subtitle={p('hr.subtitle')} action={data ? <button className="btn-primary" onClick={() => { setError(''); setForm(BLANK); }}>{p('hr.new')}</button> : undefined} />
      {!data ? <StateNote state={state} onRetry={() => void reload()} /> : (
        <>
          <div className="mb-3"><Segments value={filter} onChange={setFilter} options={[{ id: 'all', label: p('hr.all'), count: groups.all.length }, { id: 'expired', label: p('hr.expiredTab'), count: groups.expired.length }, { id: 'soon', label: p('hr.soon'), count: groups.soon.length }]} /></div>
          {!form && error ? <div className="mb-3"><ErrorNote>{error}</ErrorNote></div> : null}
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            {groups[filter].length === 0 ? <Empty>{data.items.length === 0 ? p('hr.empty') : p('run.none')}</Empty> : (
              <table className="table-base">
                <thead><tr><th>{p('employee')}</th><th>{p('hr.type')}</th><th>{p('hr.number')}</th><th>{p('hr.expires')}</th><th><span className="sr-only">{p('edit')}</span></th></tr></thead>
                <tbody>
                  {groups[filter].map((d) => (
                    <tr key={d.id}>
                      <td className="font-medium text-slate-900">{nameOf(d.employee)}<span className="block text-xs font-normal text-slate-500">{d.employee.employeeNumber}</span></td>
                      <td>{p(`hr.${d.type}`)}</td>
                      <td className="text-slate-600"><bdi>{d.number}</bdi></td>
                      <td>{expiry(d)}</td>
                      <td>
                        <div className="flex justify-end gap-3">
                          <button className="font-medium text-brand-700 hover:underline" onClick={() => { setError(''); setForm({ id: d.id, employeeId: d.employeeId, type: d.type, number: d.number ?? '', issueDate: d.issueDate?.slice(0, 10) ?? '', expiryDate: d.expiryDate?.slice(0, 10) ?? '' }); }}>{p('edit')}</button>
                          <button className="font-medium text-red-700 hover:underline" onClick={() => void confirm(p('hr.deleteConfirm')).then((ok) => (ok ? send(`/hr/documents/${d.id}`, 'DELETE') : undefined))}>{p('hr.delete')}</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
      <Modal open={form !== null} title={form?.id ? p('edit') : p('hr.new')} onClose={() => setForm(null)}>
        {form ? (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); const { id, ...rest } = form; void send(id ? `/hr/documents/${id}` : '/hr/documents', id ? 'PUT' : 'POST', { ...rest, issueDate: rest.issueDate || null, expiryDate: rest.expiryDate || null }); }}>
            <Field label={p('employee')}><PersonSelect people={people.data?.items ?? []} value={form.employeeId} onChange={(employeeId) => setForm({ ...form, employeeId })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={p('hr.type')}><select className="input" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{TYPES.map((x) => <option key={x} value={x}>{p(`hr.${x}`)}</option>)}</select></Field>
              <Field label={p('hr.number')}><input className="input" dir="ltr" value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} /></Field>
              <Field label={p('hr.issued')}><input className="input" type="date" value={form.issueDate} onChange={(e) => setForm({ ...form, issueDate: e.target.value })} /></Field>
              <Field label={p('hr.expires')}><input className="input" type="date" value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} /></Field>
            </div>
            <ErrorNote>{error}</ErrorNote>
            <div className="flex justify-end"><button className="btn-primary" disabled={busy}>{form.id ? p('save') : p('add')}</button></div>
          </form>
        ) : null}
      </Modal>
    </div>
  );
}
