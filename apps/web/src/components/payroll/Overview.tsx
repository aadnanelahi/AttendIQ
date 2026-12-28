'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ErrorNote, StateNote, Status } from '@/components/payroll/ui';
import { api, ApiError } from '@/lib/api';
import { messageOf, useLoad, usePay, type Go } from '@/lib/pay';
import { Steps } from '@/components/payroll/Steps';

interface OverviewData {
  month: string;
  dueDate: string;
  daysToDue: number;
  minPaidPercent: number;
  paidPercent: number;
  run: { id: string; status: string; totals: { net: number; count: number } | null } | null;
  setup: { employees: number; noSalary: number; noJoiningDate: number; noBankDetails: number; employerDetails: boolean };
  expenses: { pending: number; amount: number };
  loans: { active: number; balance: number };
  documentsExpiring: number;
  history: { id: string; month: string; net?: number; count?: number }[];
}

export function Overview({ go }: { go: Go }): React.JSX.Element {
  const { p, aed, date, month } = usePay();
  const { data, state, reload } = useLoad<OverviewData>('/payroll/overview');
  const gratuity = useLoad<{ total: number }>('/payroll/gratuity');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!data) return <StateNote state={state} onRetry={() => void reload()} />;

  const due = { date: date(data.dueDate), n: Math.abs(data.daysToDue) };
  const paid = data.run?.status === 'COMPLETED';
  const dueText = data.daysToDue > 1 ? p('overview.dueIn', due) : data.daysToDue === 1 ? p('overview.dueTomorrow', due) : data.daysToDue === 0 ? p('overview.dueToday', due) : p('overview.overdue', due);

  async function start(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const res = await api<{ run: { id: string } }>('/payroll/runs', { method: 'POST', body: { month: data!.month } });
      go('runs', res.run.id);
    } catch (err) {
      setError(messageOf(err, p('loadError')));
      if (err instanceof ApiError && err.status === 409) void reload();
      setBusy(false);
    }
  }

  const gaps: [number, string, () => void][] = [
    [data.setup.noSalary, p('overview.noSalary', { n: data.setup.noSalary }), () => go('salaries')],
    [data.setup.noJoiningDate, p('overview.noJoiningDate', { n: data.setup.noJoiningDate }), () => go('salaries')],
    [data.setup.noBankDetails, p('overview.noBank', { n: data.setup.noBankDetails }), () => go('salaries')],
    [data.setup.employerDetails ? 0 : 1, p('overview.noEmployer'), () => go('settings')],
  ];
  const openGaps = gaps.filter(([n]) => n > 0);
  const top = Math.max(1, ...data.history.map((h) => h.net ?? 0));

  return (
    <div className="space-y-6">
      <section className="card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-2xl font-semibold text-slate-900">{p('overview.title', { month: month(data.month) })}</h2>
              {data.run ? <Status value={data.run.status} /> : <span className="text-sm text-slate-500">{p('overview.notStarted')}</span>}
            </div>
            {!paid ? <p className={`mt-1.5 text-sm ${data.daysToDue < 0 ? 'font-medium text-red-700' : 'text-slate-600'}`}>{dueText}</p> : null}
          </div>
          {data.run ? (
            <button className="btn-primary" onClick={() => go('runs', data.run!.id)}>{p('overview.open')}</button>
          ) : (
            <button className="btn-primary" disabled={busy} onClick={() => void start()}>{p('overview.start', { month: month(data.month) })}</button>
          )}
        </div>
        {error ? <div className="mt-3"><ErrorNote>{error}</ErrorNote></div> : null}
        <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_auto] lg:items-end">
          <Steps status={data.run?.status ?? null} />
          {data.run?.totals ? <p className="text-2xl font-semibold tabular-nums text-slate-900 lg:text-end"><bdi>{aed(data.run.totals.net)}</bdi></p> : null}
        </div>
        {data.run?.status === 'APPROVED' ? (
          <p className="mt-4 text-sm text-slate-600">{p('overview.paidShare', { p: data.paidPercent, min: data.minPaidPercent })}</p>
        ) : null}
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-[3fr_2fr]">
        <section className="card">
          <h2 className="font-semibold text-slate-900">{p('overview.history')}</h2>
          {data.history.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">{p('overview.historyEmpty')}</p>
          ) : (
            <ul className="mt-4 space-y-1">
              {data.history.map((h) => (
                <li key={h.id}>
                  <button className="grid w-full grid-cols-[3rem_1fr_auto] items-center gap-3 rounded-lg px-1 py-1.5 text-start text-sm hover:bg-slate-50" onClick={() => go('runs', h.id)}>
                    <span className="text-slate-600">{month(h.month, 'short')}</span>
                    <span className="h-5"><span className="block h-full rounded bg-brand-600" style={{ width: `${Math.max(1, ((h.net ?? 0) / top) * 100)}%` }} /></span>
                    <span className="tabular-nums text-slate-900"><bdi>{aed(h.net ?? 0)}</bdi></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="space-y-6">
          <section className="card">
            <h2 className="font-semibold text-slate-900">{p('overview.setup')}</h2>
            {openGaps.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">{p('overview.setupDone')}</p>
            ) : (
              <ul className="mt-2 divide-y divide-slate-100">
                {openGaps.map(([, label, action]) => (
                  <li key={label} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <span className="text-slate-700">{label}</span>
                    <button className="font-medium text-brand-700 hover:underline" onClick={action}>{p('overview.fix')}</button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card">
            <h2 className="font-semibold text-slate-900">{p('overview.waiting')}</h2>
            <dl className="mt-2 divide-y divide-slate-100 text-sm">
              <Row label={p('overview.expenses')} value={String(data.expenses.pending)} onClick={() => go('expenses')} />
              <Row label={p('overview.loans')} value={aed(data.loans.balance)} onClick={() => go('loans')} />
              <Row label={p('overview.gratuity')} value={gratuity.data ? aed(gratuity.data.total) : '…'} onClick={() => go('settlements')} />
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt><Link href="/documents" className="text-slate-700 hover:underline">{p('overview.documents')}</Link></dt>
                <dd className="font-medium tabular-nums text-slate-900">{data.documentsExpiring}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, onClick }: { label: string; value: string; onClick: () => void }): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <dt><button className="text-start text-slate-700 hover:underline" onClick={onClick}>{label}</button></dt>
      <dd className="whitespace-nowrap font-medium tabular-nums text-slate-900"><bdi>{value}</bdi></dd>
    </div>
  );
}
