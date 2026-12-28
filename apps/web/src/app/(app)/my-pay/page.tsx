'use client';

import { useState } from 'react';
import { Modal } from '@/components/Modal';
import { PageHeader } from '@/components/PageHeader';
import { ExpenseForm } from '@/components/payroll/Expenses';
import { StateNote, Status } from '@/components/payroll/ui';
import { nameOf, useLoad, usePay } from '@/lib/pay';

interface MyPay {
  employee: { firstName: string; lastName: string; employeeNumber: string } | null;
  payslips: { id: string; month: string; net: number; paidAt: string }[];
  loans: { id: string; type: string; balance: number; installment: number; status: string }[];
  expenses: { id: string; title: string; amount: number; expenseDate: string; status: string }[];
  documents: { id: string; type: string; expiryDate: string | null }[];
}

export default function MyPayPage(): React.JSX.Element {
  const { p, aed, date, month } = usePay();
  const { data, state, reload } = useLoad<MyPay>('/me/pay');
  const [claiming, setClaiming] = useState(false);
  const loans = data?.loans.filter((l) => l.status !== 'CLOSED') ?? [];
  return (
    <div className="max-w-3xl">
      <PageHeader title={p('me.title')} subtitle={data?.employee ? `${nameOf(data.employee)}, ${data.employee.employeeNumber}` : undefined} />
      {!data ? <StateNote state={state} onRetry={() => void reload()} /> : !data.employee ? <p className="card text-sm text-slate-600">{p('me.notLinked')}</p> : (
        <div className="space-y-6">
          <section className="card">
            <h2 className="font-semibold text-slate-900">{p('me.payslips')}</h2>
            {data.payslips.length === 0 ? <p className="mt-2 text-sm text-slate-500">{p('me.noPayslips')}</p> : (
              <ul className="mt-2 divide-y divide-slate-100">
                {data.payslips.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-3">
                    <span><span className="block font-medium text-slate-900">{month(s.month)}</span><span className="text-sm text-slate-500">{p('run.paid', { date: date(s.paidAt) })}</span></span>
                    <span className="flex items-center gap-4"><bdi className="whitespace-nowrap tabular-nums text-slate-900">{aed(s.net)}</bdi><a className="btn-ghost px-3 py-1.5" href={`/payslip/${s.id}`} target="_blank" rel="noreferrer">{p('me.open')}</a></span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card">
            <div className="flex items-center justify-between gap-3"><h2 className="font-semibold text-slate-900">{p('me.expenses')}</h2><button className="btn-ghost px-3 py-1.5" onClick={() => setClaiming(true)}>{p('me.claim')}</button></div>
            {data.expenses.length === 0 ? <p className="mt-2 text-sm text-slate-500">{p('me.noExpenses')}</p> : (
              <ul className="mt-2 divide-y divide-slate-100 text-sm">
                {data.expenses.map((x) => <li key={x.id} className="flex items-center justify-between gap-3 py-2.5"><span><span className="block text-slate-900">{x.title}</span><span className="text-slate-500">{date(x.expenseDate)}</span></span><span className="flex items-center gap-3"><bdi className="whitespace-nowrap tabular-nums">{aed(x.amount)}</bdi><Status value={x.status} /></span></li>)}
              </ul>
            )}
          </section>
          {loans.length > 0 ? (
            <section className="card">
              <h2 className="font-semibold text-slate-900">{p('me.loans')}</h2>
              <ul className="mt-2 space-y-2 text-sm">{loans.map((l) => <li key={l.id} className="flex flex-wrap justify-between gap-2"><span className="text-slate-900">{p(`loans.${l.type}`)}</span><span className="text-slate-600">{p('me.owed', { amount: aed(l.balance), installment: aed(l.installment) })}</span></li>)}</ul>
            </section>
          ) : null}
          {data.documents.length > 0 ? (
            <section className="card">
              <h2 className="font-semibold text-slate-900">{p('me.documents')}</h2>
              <ul className="mt-2 space-y-2 text-sm">{data.documents.map((d) => <li key={d.id} className="flex justify-between gap-2"><span className="text-slate-900">{p(`hr.${d.type}`)}</span><span className="text-slate-600">{d.expiryDate ? `${p('hr.expires')}: ${date(d.expiryDate)}` : p('hr.noExpiry')}</span></li>)}</ul>
            </section>
          ) : null}
        </div>
      )}
      <Modal open={claiming} title={p('me.claim')} onClose={() => setClaiming(false)}><ExpenseForm path="/me/expenses" onDone={() => { setClaiming(false); void reload(); }} /></Modal>
    </div>
  );
}
