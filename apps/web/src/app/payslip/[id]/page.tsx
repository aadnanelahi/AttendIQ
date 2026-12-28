'use client';

import { useEffect } from 'react';
import { useParams } from 'next/navigation';
import { StateNote } from '@/components/payroll/ui';
import { nameOf, useLoad, usePay, type PayLine } from '@/lib/pay';

interface Slip {
  company: string;
  month: string;
  period: { start: string; end: string };
  employee: { firstName: string; lastName: string; employeeNumber: string; designation: string | null };
  snapshot: { designation?: string | null; department?: string | null; paymentMethod?: string } | null;
  days: { present?: number; absent?: number; paidLeave?: number; unpaidLeave?: number } | null;
  bank: { name: string | null; last4: string | null };
  lines: PayLine[];
  gross: number;
  deductions: number;
  net: number;
  paidAt: string | null;
}

/** Printable payslip. The browser's print dialog saves it as a PDF. */
export default function PayslipPage(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const { p, num, aed, date, month, line, basis } = usePay();
  const { data: s, state, reload } = useLoad<Slip>(`/payroll/payslips/${id}`);
  useEffect(() => {
    // Becomes the suggested PDF file name.
    if (s) document.title = `Payslip ${s.month} ${s.employee.employeeNumber}`;
  }, [s]);
  if (!s) return <main className="mx-auto max-w-3xl p-6"><StateNote state={state} onRetry={() => void reload()} /></main>;

  const table = (type: PayLine['type'], title: string, totalLabel: string, total: number): React.JSX.Element => (
    <section className="flex flex-col">
      <h2 className="border-b border-slate-300 pb-2 font-semibold text-slate-900">{title}</h2>
      <ul className="flex-1">
        {s.lines.filter((l) => l.type === type).map((l, n) => (
          <li key={n} className="flex justify-between gap-3 py-1.5"><span>{line(l)}{l.basis ? <bdi className="block text-xs text-slate-500">{basis(l.basis)}</bdi> : null}</span><span className="tabular-nums">{num(l.amount)}</span></li>
        ))}
      </ul>
      <p className="flex justify-between border-t border-slate-300 pt-2 font-semibold text-slate-900"><span>{totalLabel}</span><span className="tabular-nums">{num(total)}</span></p>
    </section>
  );
  const facts: [string, string | null | undefined][] = [
    [p('slip.employeeNo'), s.employee.employeeNumber],
    [p('slip.job'), s.snapshot?.designation ?? s.employee.designation],
    [p('slip.department'), s.snapshot?.department],
    [p('slip.period'), `${date(s.period.start)} – ${date(s.period.end)}`],
    [p('slip.paidOn'), s.paidAt ? date(s.paidAt) : p('slip.draft')],
    [p('slip.account'), s.bank.last4 ? `${s.bank.name ?? ''} ${p('slip.ending', { x: s.bank.last4 })}`.trim() : p(`method.${s.snapshot?.paymentMethod ?? 'CASH'}`)],
  ];

  return (
    <main className="mx-auto max-w-3xl p-4 sm:p-8 print:max-w-none print:p-0">
      <div className="mb-4 flex justify-end print:hidden"><button className="btn-primary" onClick={() => window.print()}>{p('slip.print')}</button></div>
      <article className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-700 sm:p-10 print:rounded-none print:border-0 print:p-0">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-5">
          <div><p className="text-lg font-semibold text-slate-900">{s.company}</p><p>{p('slip.title')}, {month(s.month)}</p></div>
          <p className="text-lg font-semibold text-slate-900">{nameOf(s.employee)}</p>
        </header>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 py-6 sm:grid-cols-3">
          {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="text-xs text-slate-500">{k}</dt><dd className="text-slate-900">{v}</dd></div>)}
        </dl>
        <div className="grid gap-8 sm:grid-cols-2">
          {table('EARNING', p('slip.earnings'), p('slip.totalEarnings'), s.gross)}
          {table('DEDUCTION', p('slip.deductions'), p('slip.totalDeductions'), s.deductions)}
        </div>
        <p className="mt-8 flex items-baseline justify-between bg-slate-100 px-4 py-4 text-lg font-semibold text-slate-900 [print-color-adjust:exact]"><span>{p('slip.net')}</span><bdi className="tabular-nums">{aed(s.net)}</bdi></p>
        {s.days ? <p className="mt-5 text-xs text-slate-500">{p('slip.days')}: {(['present', 'absent', 'paidLeave', 'unpaidLeave'] as const).map((k) => `${p(`drawer.${k}`)} ${s.days![k] ?? 0}`).join(', ')}</p> : null}
      </article>
    </main>
  );
}
