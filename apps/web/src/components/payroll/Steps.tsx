'use client';

import { usePay } from '@/lib/pay';

const STEPS = ['calculate', 'review', 'approve', 'pay', 'done'] as const;

/** Where a pay run is, from calculation to payslips. */
export function Steps({ status }: { status: string | null }): React.JSX.Element {
  const { p } = usePay();
  const done = status === 'COMPLETED' ? 5 : status === 'APPROVED' ? 3 : status === 'DRAFT' ? 1 : 0;
  return (
    <ol className="grid grid-cols-5 gap-1.5">
      {STEPS.map((step, i) => (
        <li key={step} aria-current={i === done ? 'step' : undefined}>
          <span className={`block h-1.5 rounded-full ${i < done ? 'bg-brand-600' : i === done ? 'bg-brand-300' : 'bg-slate-200'}`} />
          <span className={`mt-2 block text-xs sm:text-sm ${i === done ? 'font-semibold text-slate-900' : i < done ? 'text-slate-700' : 'text-slate-500'}`}>{p(`steps.${step}`)}</span>
        </li>
      ))}
    </ol>
  );
}
