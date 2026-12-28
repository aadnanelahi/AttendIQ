import { money, sumMoney } from './dates.js';
import type { PayLine } from './pay-run.js';

export interface JournalRow {
  account: string;
  debit: number;
  credit: number;
}

/** Summary journal for a pay run. Debits always equal credits. */
export function payrollJournal(items: { lines: PayLine[]; net: number; employerPension: number }[]): JournalRow[] {
  const total = (pick: (l: PayLine) => boolean): number => sumMoney(items.flatMap((i) => i.lines.filter(pick).map((l) => l.amount)));
  const unpaid = total((l) => l.category === 'UNPAID');
  const salary = total((l) => l.category === 'SALARY');
  const employerPension = sumMoney(items.map((i) => i.employerPension));
  const rows: JournalRow[] = [
    { account: 'Salaries and wages', debit: money(salary - unpaid), credit: 0 },
    { account: 'Overtime', debit: total((l) => l.category === 'OVERTIME'), credit: 0 },
    { account: 'Bonuses and other additions', debit: total((l) => l.category === 'ADDITION'), credit: 0 },
    { account: 'Employee expense claims', debit: total((l) => l.category === 'EXPENSE'), credit: 0 },
    { account: 'Pension expense (employer share)', debit: employerPension, credit: 0 },
    { account: 'Salaries payable', debit: 0, credit: sumMoney(items.map((i) => i.net)) },
    { account: 'Pension payable', debit: 0, credit: money(employerPension + total((l) => l.category === 'PENSION')) },
    { account: 'Employee loans and advances', debit: 0, credit: total((l) => l.category === 'LOAN') },
    { account: 'Other payroll deductions', debit: 0, credit: total((l) => l.category === 'DEDUCTION') },
  ];
  return rows.filter((r) => r.debit !== 0 || r.credit !== 0);
}
