'use client';

import { useState } from 'react';
import { SalaryDrawer } from '@/components/payroll/SalaryDrawer';
import { Check, Empty, StateNote } from '@/components/payroll/ui';
import { nameOf, useLoad, usePay, type Person } from '@/lib/pay';

interface Row extends Person {
  designation: string | null;
  department: string | null;
  monthlySalary: number;
  basicSalary: number;
  nextChange: string | null;
  paymentMethod: string;
  ibanLast4: string | null;
  issues: string[];
}

export function Salaries(): React.JSX.Element {
  const { p, num, date } = usePay();
  const { data, state, reload } = useLoad<{ items: Row[] }>('/payroll/employees');
  const [q, setQ] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  if (!data) return <StateNote state={state} onRetry={() => void reload()} />;
  const needle = q.trim().toLowerCase();
  const rows = data.items.filter((r) => (!onlyMissing || r.issues.length > 0) && (!needle || `${r.employeeNumber} ${nameOf(r)} ${r.department ?? ''}`.toLowerCase().includes(needle)));

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <input type="search" className="input max-w-xs" placeholder={p('salaries.search')} aria-label={p('salaries.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <Check label={p('salaries.onlyMissing')} checked={onlyMissing} onChange={setOnlyMissing} />
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="table-base">
          <thead><tr><th>{p('employee')}</th><th className="!text-end">{p('salaries.monthly')}</th><th className="!text-end">{p('salaries.basic')}</th><th>{p('salaries.paidBy')}</th><th>{p('salaries.missing')}</th><th><span className="sr-only">{p('salaries.edit')}</span></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setEditing(r.id)}>
                <td><span className="font-medium text-slate-900">{nameOf(r)}</span><span className="block text-xs text-slate-500">{[r.employeeNumber, r.designation, r.department].filter(Boolean).join(', ')}</span></td>
                <td className="text-end tabular-nums font-medium text-slate-900">{num(r.monthlySalary)}{r.nextChange ? <span className="block text-xs font-normal text-slate-500">{p('salaries.nextChange', { date: date(r.nextChange) })}</span> : null}</td>
                <td className="text-end tabular-nums text-slate-600">{num(r.basicSalary)}</td>
                <td className="whitespace-nowrap text-slate-700">{p(`method.${r.paymentMethod}`)}{r.ibanLast4 ? <span className="block text-xs text-slate-500" dir="ltr">•••• {r.ibanLast4}</span> : null}</td>
                <td className={r.issues.length > 0 ? 'text-amber-800' : 'text-slate-500'}>{r.issues.length > 0 ? r.issues.map((i) => p(`salaries.${i}`)).join(', ') : p('salaries.complete')}</td>
                <td className="text-end"><button className="font-medium text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setEditing(r.id); }}>{p('salaries.edit')}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 ? <Empty>{p('run.none')}</Empty> : null}
      </div>
      <SalaryDrawer employeeId={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} />
    </div>
  );
}
