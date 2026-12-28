'use client';

import { useState } from 'react';
import { Modal } from '@/components/Modal';
import { Empty, ErrorNote, Field, StateNote, Status } from '@/components/payroll/ui';
import { api } from '@/lib/api';
import { messageOf, today, useLoad, usePay, type Go } from '@/lib/pay';

interface Run {
  id: string;
  status: string;
  ruleVersion: string | null;
  period?: { startDate: string } | null;
  totals?: { net: number; gross: number; count: number } | null;
}

export function PayRuns({ go }: { go: Go }): React.JSX.Element {
  const { p, aed, month } = usePay();
  const { data, state, reload } = useLoad<Run[]>('/payroll/runs');
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(today().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!data) return <StateNote state={state} onRetry={() => void reload()} />;
  const runs = [...data].sort((a, b) => (b.period?.startDate ?? '').localeCompare(a.period?.startDate ?? ''));

  async function create(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api<{ run: { id: string } }>('/payroll/runs', { method: 'POST', body: { month: value } });
      go('runs', res.run.id);
    } catch (err) {
      setError(messageOf(err, p('loadError')));
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="mb-4 flex justify-end">
        <button className="btn-primary" onClick={() => { setError(''); setOpen(true); }}>{p('runs.new')}</button>
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        {runs.length === 0 ? <Empty>{p('runs.empty')}</Empty> : (
          <table className="table-base">
            <thead>
              <tr><th>{p('runs.month')}</th><th>{p('runs.status')}</th><th>{p('runs.employees')}</th><th className="!text-end">{p('run.gross')}</th><th className="!text-end">{p('run.net')}</th><th><span className="sr-only">{p('runs.openRow')}</span></th></tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="font-medium text-slate-900">{r.period ? month(r.period.startDate.slice(0, 7)) : ''}</td>
                  <td><Status value={r.status} />{r.ruleVersion === 'payroll-engine-v1' ? <span className="ms-2 text-xs text-slate-500">{p('runs.old')}</span> : null}</td>
                  <td className="tabular-nums">{r.totals?.count ?? 0}</td>
                  <td className="text-end tabular-nums"><bdi>{aed(r.totals?.gross ?? 0)}</bdi></td>
                  <td className="text-end font-medium tabular-nums text-slate-900"><bdi>{aed(r.totals?.net ?? 0)}</bdi></td>
                  <td className="text-end"><button className="font-medium text-brand-700 hover:underline" onClick={() => go('runs', r.id)}>{p('runs.openRow')}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Modal open={open} title={p('runs.new')} onClose={() => setOpen(false)}>
        <form className="space-y-4" onSubmit={(e) => void create(e)}>
          <Field label={p('runs.month')}><input type="month" className="input" required value={value} onChange={(e) => setValue(e.target.value)} /></Field>
          <ErrorNote>{error}</ErrorNote>
          <div className="flex justify-end"><button className="btn-primary" disabled={busy}>{p('runs.create')}</button></div>
        </form>
      </Modal>
    </div>
  );
}
