import { describe, expect, it } from 'vitest';
import { DEFAULT_PAY_RUN_POLICY, calculatePayRun, money, monthRange, splitFixedVariable, sumMoney } from './pay-run.js';
import type { PayRunInput, PayRunResult } from './pay-run.js';
import { payrollJournal } from './journal.js';
import { uaePension } from './uae.js';

const salary = (basic: number, housing: number, effectiveFrom = '2024-01-01', active = true) => ({
  effectiveFrom,
  active,
  components: [
    { code: 'BASIC', name: 'Basic', type: 'EARNING' as const, amount: basic },
    { code: 'HOUSING', name: 'Housing', type: 'EARNING' as const, amount: housing },
  ],
});

function run(over: Partial<PayRunInput> = {}): PayRunResult {
  return calculatePayRun({
    period: { start: '2026-12-01', end: '2026-12-31' },
    joiningDate: '2024-01-01',
    salaries: [salary(6000, 3000)],
    attendance: [{ date: '2026-12-01', status: 'PRESENT', lateMinutes: 0, overtimeMinutes: 0 }],
    leaves: [], overtime: [], adjustments: [], expenses: [], loans: [],
    policy: DEFAULT_PAY_RUN_POLICY,
    ...over,
  });
}
const line = (r: PayRunResult, code: string) => r.lines.find((l) => l.componentCode === code)?.amount ?? 0;
const codes = (r: PayRunResult) => r.warnings.map((w) => w.code);
const reconciles = (r: PayRunResult) => {
  const e = sumMoney(r.lines.filter((l) => l.type === 'EARNING').map((l) => l.amount));
  const d = sumMoney(r.lines.filter((l) => l.type === 'DEDUCTION').map((l) => l.amount));
  expect(r.gross).toBe(e);
  expect(r.deductions).toBe(d);
  expect(r.net).toBe(money(e - d));
  expect(r.net).toBeGreaterThanOrEqual(0);
};

describe('calculatePayRun', () => {
  it('pays the full package for a full month in any length of month', () => {
    for (const m of ['2026-02', '2026-04', '2026-12', '2028-02']) {
      const { start, end } = monthRange(m);
      const r = run({ period: { start, end } });
      expect(r.net).toBe(9000);
      reconciles(r);
    }
  });

  it('prorates joiners and leavers by calendar days', () => {
    const joined = run({ joiningDate: '2026-12-17' });
    expect(joined.days.employed).toBe(15);
    expect(joined.net).toBe(money((6000 * 15) / 31) + money((3000 * 15) / 31));
    const left = run({ leavingDate: '2026-12-10' });
    expect(left.net).toBeCloseTo((9000 * 10) / 31, 1);
    expect(codes(run({ joiningDate: '2027-01-05' }))).toContain('NOT_EMPLOYED');
  });

  it('blends a mid-month raise by the days each salary applied', () => {
    const r = run({ salaries: [salary(6000, 3000, '2024-01-01', false), salary(9100, 3000, '2026-12-16')] });
    expect(line(r, 'BASIC')).toBe(money((6000 * 15 + 9100 * 16) / 31));
    expect(line(r, 'HOUSING')).toBe(3000);
    expect(codes(r)).toContain('SALARY_CHANGED');
  });

  it('does not pay a future raise early', () => {
    expect(run({ salaries: [salary(6000, 3000, '2024-01-01', false), salary(9000, 3000, '2027-01-01')] }).net).toBe(9000);
  });

  it('deducts absences at one thirtieth, and never for days on approved leave', () => {
    const attendance = ['2026-12-02', '2026-12-03'].map((date) => ({ date, status: 'ABSENT', lateMinutes: 0, overtimeMinutes: 0 }));
    expect(line(run({ attendance }), 'UNPAID_ABSENCE')).toBe(600);
    const paid = run({ attendance, leaves: [{ from: '2026-12-02', to: '2026-12-02', halfDay: false, payPercent: 100, name: 'Annual' }] });
    expect(line(paid, 'UNPAID_ABSENCE')).toBe(300);
    expect(paid.days.paidLeave).toBe(1);
  });

  it('treats days without data as a warning, not an absence', () => {
    const r = run({ attendance: [{ date: '2026-12-02', status: 'NO_DATA', lateMinutes: 0, overtimeMinutes: 0 }] });
    expect(r.net).toBe(9000);
    expect(codes(r)).toContain('MISSING_ATTENDANCE');
    expect(codes(run({ attendance: [] }))).toContain('NO_ATTENDANCE');
  });

  it('handles unpaid, half-pay and half-day leave, only inside the period', () => {
    const leave = (o: object) => ({ from: '2026-12-10', to: '2026-12-10', halfDay: false, payPercent: 0, name: 'Leave', ...o });
    expect(line(run({ leaves: [leave({ from: '2026-11-25', to: '2026-12-02' })] }), 'UNPAID_LEAVE')).toBe(600);
    expect(line(run({ leaves: [leave({ payPercent: 50 })] }), 'UNPAID_LEAVE')).toBe(150);
    expect(line(run({ leaves: [leave({ halfDay: true })] }), 'UNPAID_LEAVE')).toBe(150);
  });

  it('pays nothing for a whole month of unpaid leave, even in February', () => {
    const { start, end } = monthRange('2026-02');
    const r = run({ period: { start, end }, leaves: [{ from: start, to: end, halfDay: false, payPercent: 0, name: 'Unpaid' }] });
    expect(r.net).toBe(0);
    expect(codes(r)).toContain('ZERO_NET');
    reconciles(r);
  });

  it('pays overtime on basic: 1.25x normal, 1.5x rest days, custom rates kept', () => {
    const r = run({ overtime: [
      { date: '2026-12-03', minutes: 120, multiplier: 1, type: 'OVERTIME' },
      { date: '2026-12-05', minutes: 60, multiplier: 1, type: 'REST_DAY_OT' },
      { date: '2026-12-06', minutes: 60, multiplier: 2, type: 'OVERTIME' },
      { date: '2026-11-30', minutes: 600, multiplier: 1, type: 'OVERTIME' },
    ] });
    // Hourly basic = 6000 / 30 / 8 = 25.
    expect(r.lines.filter((l) => l.componentCode === 'OVERTIME').map((l) => l.amount)).toEqual([62.5, 37.5, 50]);
  });

  it('ignores device overtime unless the policy says to use it', () => {
    const attendance = [{ date: '2026-12-03', status: 'PRESENT', lateMinutes: 0, overtimeMinutes: 120 }];
    expect(line(run({ attendance }), 'OVERTIME')).toBe(0);
    expect(line(run({ attendance, policy: { ...DEFAULT_PAY_RUN_POLICY, overtimeSource: 'ATTENDANCE' } }), 'OVERTIME')).toBe(62.5);
    expect(line(run({ attendance, overtimeEligible: false, policy: { ...DEFAULT_PAY_RUN_POLICY, overtimeSource: 'ATTENDANCE' } }), 'OVERTIME')).toBe(0);
  });

  it('includes additions, deductions and expenses', () => {
    const r = run({
      adjustments: [{ id: 'a', type: 'EARNING', amount: 500, note: 'Bonus' }, { id: 'b', type: 'DEDUCTION', amount: 120, note: 'Damage' }],
      expenses: [{ id: 'e', amount: 80.5, title: 'Taxi' }],
    });
    expect(r.net).toBe(9460.5);
    reconciles(r);
  });

  it('limits the last loan instalment to the balance', () => {
    expect(line(run({ loans: [{ id: 'l', name: 'Loan', balance: 300, installment: 1000 }] }), 'LOAN')).toBe(300);
  });

  it('reduces loan instalments to stay within the deduction limit', () => {
    const r = run({ loans: [{ id: 'l', name: 'Loan', balance: 20000, installment: 6000 }] });
    expect(line(r, 'LOAN')).toBe(4500);
    expect(r.warnings.find((w) => w.code === 'LOAN_REDUCED')?.value).toBe(1500);
  });

  it('never goes below zero and says what was not recovered', () => {
    const r = run({ adjustments: [{ id: 'b', type: 'DEDUCTION', amount: 10000, note: 'Recovery' }] });
    expect(r.net).toBe(0);
    expect(r.warnings.find((w) => w.code === 'NOT_RECOVERED')?.value).toBe(1000);
    reconciles(r);
  });

  it('deducts the national pension share and reports the employer share', () => {
    const r = run({ pension: (m) => uaePension('GPSSA_2023', m) });
    expect(line(r, 'PENSION')).toBe(990);
    expect(r.employerPension).toBe(1125);
    expect(r.net).toBe(8010);
  });

  it('blocks employees with no salary', () => {
    const r = run({ salaries: [] });
    expect(r.warnings).toContainEqual({ code: 'NO_SALARY', severity: 'ERROR' });
    expect(r.net).toBe(0);
  });

  it('deducts lateness only when switched on', () => {
    const attendance = [{ date: '2026-12-03', status: 'LATE', lateMinutes: 60, overtimeMinutes: 0 }];
    expect(run({ attendance }).net).toBe(9000);
    expect(line(run({ attendance, policy: { ...DEFAULT_PAY_RUN_POLICY, deductLateness: true } }), 'LATENESS')).toBe(37.5);
  });

  it('reconciles to the fils across many mixed cases', () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n;
    for (let i = 0; i < 500; i += 1) {
      const r = run({
        salaries: [salary(money(rnd(9000) + 1), money(rnd(4000)))],
        joiningDate: `2026-12-${String(1 + Math.floor(rnd(28))).padStart(2, '0')}`,
        leaves: [{ from: '2026-12-08', to: `2026-12-${String(8 + Math.floor(rnd(20))).padStart(2, '0')}`, halfDay: rnd(1) > 0.5, payPercent: Math.floor(rnd(101)), name: 'L' }],
        overtime: [{ date: '2026-12-29', minutes: Math.floor(rnd(300)), multiplier: 1, type: 'OVERTIME' }],
        adjustments: [{ id: 'x', type: rnd(1) > 0.5 ? 'EARNING' : 'DEDUCTION', amount: money(rnd(5000)) }],
        loans: [{ id: 'l', name: 'Loan', balance: money(rnd(9000)), installment: money(rnd(3000)) }],
        pension: (m) => uaePension('GPSSA_1999', m),
      });
      reconciles(r);
      const split = splitFixedVariable(r.lines, r.net);
      expect(money(split.fixed + split.variable)).toBe(r.net);
      expect(split.fixed).toBeGreaterThanOrEqual(0);
      const j = payrollJournal([r]);
      expect(sumMoney(j.map((x) => x.debit))).toBe(sumMoney(j.map((x) => x.credit)));
      expect(j.every((x) => x.debit >= 0 && x.credit >= 0)).toBe(true);
    }
  });
});
