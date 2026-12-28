import { addDays, daysInclusive, eachDate, money, sumMoney } from './dates.js';

/**
 * Pay-run engine: turns one employee's salary, attendance, leave, overtime, loans,
 * expenses and adjustments into itemised pay lines. Pure and deterministic; every
 * line records how it was worked out. Country rules (pension) come in as a module.
 */
export const PAY_RUN_ENGINE_VERSION = 'payroll-engine-v2';

export type DayBasis = 'FIXED_30' | 'CALENDAR' | 'WORKING_DAYS';
export type PayLineCategory =
  | 'SALARY'
  | 'OVERTIME'
  | 'ADDITION'
  | 'EXPENSE'
  | 'UNPAID'
  | 'PENSION'
  | 'DEDUCTION'
  | 'LOAN';

export interface PayRunPolicy {
  /** What a monthly salary is divided by to get one day's pay. */
  dayBasis: DayBasis;
  /** Used when dayBasis is WORKING_DAYS. */
  workingDays: number;
  dailyHours: number;
  /** Component code treated as basic salary. */
  basicCode: string;
  overtimeBase: 'BASIC' | 'GROSS';
  overtimeMultiplier: number;
  restDayOvertimeMultiplier: number;
  /** APPROVED pays approved overtime records only; ATTENDANCE pays overtime measured by the devices. */
  overtimeSource: 'APPROVED' | 'ATTENDANCE';
  deductAbsence: boolean;
  deductLateness: boolean;
  /** Loan instalments are reduced so total deductions stay within this share of wages. */
  maxDeductionPercent: number;
}

export const DEFAULT_PAY_RUN_POLICY: PayRunPolicy = {
  dayBasis: 'FIXED_30',
  workingDays: 26,
  dailyHours: 8,
  basicCode: 'BASIC',
  overtimeBase: 'BASIC',
  overtimeMultiplier: 1.25,
  restDayOvertimeMultiplier: 1.5,
  overtimeSource: 'APPROVED',
  deductAbsence: true,
  deductLateness: false,
  maxDeductionPercent: 50,
};

export interface SalaryVersion {
  effectiveFrom: string;
  active: boolean;
  components: { code: string; name?: string; type: 'EARNING' | 'DEDUCTION'; amount: number }[];
}

export interface PensionResult {
  employee: number;
  employer: number;
  basis: string;
}

export interface PayRunInput {
  period: { start: string; end: string };
  joiningDate?: string | null;
  leavingDate?: string | null;
  salaries: SalaryVersion[];
  attendance: { date: string; status: string; lateMinutes: number; overtimeMinutes: number }[];
  /** payPercent: 100 = fully paid, 50 = half pay, 0 = unpaid. */
  leaves: { from: string; to: string; halfDay: boolean; payPercent: number; name: string }[];
  overtime: { date: string; minutes: number; multiplier: number; type: string }[];
  overtimeEligible?: boolean;
  adjustments: { id: string; type: 'EARNING' | 'DEDUCTION'; amount: number; note?: string | null }[];
  expenses: { id: string; amount: number; title: string }[];
  loans: { id: string; name: string; balance: number; installment: number }[];
  /** Country module hook: works out pension from the full monthly salary. */
  pension?: (monthlySalary: number) => PensionResult | null;
  policy: PayRunPolicy;
}

export interface PayLine {
  /** Kept as componentCode/type/amount so older payslip readers still work. */
  componentCode: string;
  name: string;
  type: 'EARNING' | 'DEDUCTION';
  category: PayLineCategory;
  amount: number;
  basis?: string;
  sourceId?: string;
}

export type PayWarningCode =
  | 'NO_SALARY'
  | 'NO_BASIC'
  | 'NOT_EMPLOYED'
  | 'NO_ATTENDANCE'
  | 'MISSING_ATTENDANCE'
  | 'JOINED_IN_PERIOD'
  | 'LEFT_IN_PERIOD'
  | 'SALARY_CHANGED'
  | 'LOAN_REDUCED'
  | 'OVER_DEDUCTION_LIMIT'
  | 'NOT_RECOVERED'
  | 'ZERO_NET';

export interface PayWarning {
  code: PayWarningCode;
  /** ERROR blocks approval; WARNING asks for a look; INFO explains. */
  severity: 'ERROR' | 'WARNING' | 'INFO';
  value?: number;
}

export interface PayRunResult {
  lines: PayLine[];
  gross: number;
  deductions: number;
  net: number;
  employerPension: number;
  /** Full monthly package and basic at the end of the period, before proration. */
  monthlySalary: number;
  basicSalary: number;
  days: {
    period: number;
    employed: number;
    present: number;
    absent: number;
    paidLeave: number;
    unpaidLeave: number;
    noData: number;
    lateMinutes: number;
    overtimeMinutes: number;
  };
  warnings: PayWarning[];
}

/** The salary in force on a date: latest effectiveFrom not after it; ties go to the active record. */
export function salaryOn(salaries: SalaryVersion[], date: string): SalaryVersion | null {
  if (salaries.length === 0) return null;
  const sorted = [...salaries].sort((a, b) =>
    a.effectiveFrom === b.effectiveFrom ? Number(a.active) - Number(b.active) : a.effectiveFrom < b.effectiveFrom ? -1 : 1,
  );
  let found: SalaryVersion | null = null;
  for (const s of sorted) if (s.effectiveFrom <= date) found = s;
  // Before the first record was entered, use that first record.
  return found ?? sorted.find((s) => s.effectiveFrom === sorted[0]!.effectiveFrom && s.active) ?? sorted[0]!;
}

const earningsOf = (s: SalaryVersion | null): number =>
  s ? sumMoney(s.components.filter((c) => c.type === 'EARNING').map((c) => c.amount)) : 0;

const amountOf = (s: SalaryVersion | null, code: string): number =>
  s ? sumMoney(s.components.filter((c) => c.type === 'EARNING' && c.code === code).map((c) => c.amount)) : 0;

const trim = (n: number): string => String(Math.round(n * 100) / 100);

export function calculatePayRun(input: PayRunInput): PayRunResult {
  const { period, policy } = input;
  const warnings: PayWarning[] = [];
  const periodDays = daysInclusive(period.start, period.end);
  const basisDays =
    policy.dayBasis === 'FIXED_30' ? 30 : policy.dayBasis === 'CALENDAR' ? periodDays : policy.workingDays;
  if (basisDays <= 0 || policy.dailyHours <= 0 || periodDays <= 0) throw new Error('Pay basis must be positive');

  const from = input.joiningDate && input.joiningDate > period.start ? input.joiningDate : period.start;
  const to = input.leavingDate && input.leavingDate < period.end ? input.leavingDate : period.end;
  const employed = eachDate(from, to);

  const lastSalary = salaryOn(input.salaries, employed[employed.length - 1] ?? period.end);
  const monthlySalary = earningsOf(lastSalary);
  const basicSalary = amountOf(lastSalary, policy.basicCode);

  const result: PayRunResult = {
    lines: [],
    gross: 0,
    deductions: 0,
    net: 0,
    employerPension: 0,
    monthlySalary,
    basicSalary,
    days: { period: periodDays, employed: employed.length, present: 0, absent: 0, paidLeave: 0, unpaidLeave: 0, noData: 0, lateMinutes: 0, overtimeMinutes: 0 },
    warnings,
  };

  if (employed.length === 0) {
    warnings.push({ code: 'NOT_EMPLOYED', severity: 'ERROR' });
    return result;
  }
  if (!lastSalary || monthlySalary <= 0) {
    warnings.push({ code: 'NO_SALARY', severity: 'ERROR' });
    return result;
  }
  if (basicSalary <= 0) warnings.push({ code: 'NO_BASIC', severity: 'WARNING' });
  if (from > period.start) warnings.push({ code: 'JOINED_IN_PERIOD', severity: 'INFO', value: employed.length });
  if (to < period.end) warnings.push({ code: 'LEFT_IN_PERIOD', severity: 'INFO', value: employed.length });

  // --- Salary, split by the days each salary version was in force ---
  const versionDays = new Map<SalaryVersion, number>();
  for (const d of employed) {
    const s = salaryOn(input.salaries, d)!;
    versionDays.set(s, (versionDays.get(s) ?? 0) + 1);
  }
  if (versionDays.size > 1) warnings.push({ code: 'SALARY_CHANGED', severity: 'INFO' });

  const salaryLines = new Map<string, PayLine & { raw: number }>();
  for (const [version, days] of versionDays) {
    for (const c of version.components) {
      if (c.type !== 'EARNING' || c.amount <= 0) continue;
      const line = salaryLines.get(c.code) ?? {
        componentCode: c.code, name: c.name ?? c.code, type: 'EARNING' as const, category: 'SALARY' as const, amount: 0, raw: 0,
      };
      line.raw += days === periodDays ? c.amount : (c.amount * days) / periodDays;
      if (employed.length < periodDays) line.basis = `${employed.length}/${periodDays} days`;
      salaryLines.set(c.code, line);
    }
  }
  for (const { raw, ...line } of salaryLines.values()) result.lines.push({ ...line, amount: money(raw) });
  const proratedSalary = sumMoney(result.lines.map((l) => l.amount));

  // --- Unpaid time: leave first, then absences on days without approved leave ---
  const employedSet = new Set(employed);
  const leaveByDate = new Map<string, { off: number; unpaid: number }>();
  for (const leave of input.leaves) {
    const start = leave.from > from ? leave.from : from;
    const end = leave.to < to ? leave.to : to;
    const off = leave.halfDay ? 0.5 : 1;
    const unpaid = off * (1 - Math.min(100, Math.max(0, leave.payPercent)) / 100);
    for (const d of eachDate(start, end)) {
      const prev = leaveByDate.get(d);
      if (!prev || unpaid > prev.unpaid) leaveByDate.set(d, { off, unpaid });
    }
  }
  let unpaidLeaveCost = 0;
  let absenceCost = 0;
  const dayRate = (d: string): number => earningsOf(salaryOn(input.salaries, d)) / basisDays;
  for (const [d, l] of leaveByDate) {
    result.days.unpaidLeave += l.unpaid;
    result.days.paidLeave += l.off - l.unpaid;
    unpaidLeaveCost += l.unpaid * dayRate(d);
  }

  const seen = new Set<string>();
  let lateCost = 0;
  for (const day of input.attendance) {
    if (!employedSet.has(day.date) || seen.has(day.date)) continue;
    seen.add(day.date);
    if (day.status === 'PRESENT' || day.status === 'LATE') result.days.present += 1;
    if (day.status === 'NO_DATA') result.days.noData += 1;
    if (day.status === 'ABSENT' && !leaveByDate.has(day.date)) {
      result.days.absent += 1;
      if (policy.deductAbsence) absenceCost += dayRate(day.date);
    }
    result.days.lateMinutes += day.lateMinutes;
    lateCost += (day.lateMinutes / 60 / policy.dailyHours) * dayRate(day.date);
  }
  const missing = employed.filter((d) => !seen.has(d) && !leaveByDate.has(d)).length;
  result.days.noData += missing;
  if (seen.size === 0 && leaveByDate.size === 0) warnings.push({ code: 'NO_ATTENDANCE', severity: 'WARNING' });
  else if (result.days.noData > 0) warnings.push({ code: 'MISSING_ATTENDANCE', severity: 'INFO', value: result.days.noData });

  const unpaidDays = result.days.unpaidLeave + (policy.deductAbsence ? result.days.absent : 0);
  // Nothing worked at all: take the whole salary, whatever the day basis leaves over.
  const fullyUnpaid = unpaidDays >= employed.length;
  const totalUnpaid = fullyUnpaid ? proratedSalary : Math.min(proratedSalary, money(unpaidLeaveCost + absenceCost));
  const rawUnpaid = unpaidLeaveCost + absenceCost;
  const leavePart = rawUnpaid > 0 ? money((totalUnpaid * unpaidLeaveCost) / rawUnpaid) : 0;
  const absencePart = money(totalUnpaid - leavePart);
  if (leavePart > 0) {
    result.lines.push({ componentCode: 'UNPAID_LEAVE', name: 'Unpaid leave', type: 'DEDUCTION', category: 'UNPAID', amount: leavePart, basis: `${trim(result.days.unpaidLeave)} days` });
  }
  if (absencePart > 0) {
    result.lines.push({ componentCode: 'UNPAID_ABSENCE', name: 'Absence', type: 'DEDUCTION', category: 'UNPAID', amount: absencePart, basis: `${trim(result.days.absent)} days` });
  }
  if (policy.deductLateness && lateCost > 0) {
    const late = Math.min(money(lateCost), money(proratedSalary - totalUnpaid));
    if (late > 0) result.lines.push({ componentCode: 'LATENESS', name: 'Late arrival', type: 'DEDUCTION', category: 'UNPAID', amount: late, basis: `${result.days.lateMinutes} min` });
  }

  // --- Overtime ---
  if (input.overtimeEligible !== false) {
    const records =
      policy.overtimeSource === 'ATTENDANCE'
        ? input.attendance.filter((d) => d.overtimeMinutes > 0).map((d) => ({ date: d.date, minutes: d.overtimeMinutes, multiplier: 0, type: 'OVERTIME' }))
        : input.overtime;
    const byRate = new Map<number, { minutes: number; pay: number }>();
    for (const r of records) {
      if (!employedSet.has(r.date) || r.minutes <= 0) continue;
      const standard = r.type === 'REST_DAY_OT' || r.type === 'HOLIDAY_OT' ? policy.restDayOvertimeMultiplier : policy.overtimeMultiplier;
      // 1x is the form's default, meaning "use the company rate".
      const rate = r.multiplier > 1 ? r.multiplier : standard;
      const s = salaryOn(input.salaries, r.date);
      const base = policy.overtimeBase === 'BASIC' ? amountOf(s, policy.basicCode) : earningsOf(s);
      const bucket = byRate.get(rate) ?? { minutes: 0, pay: 0 };
      bucket.minutes += r.minutes;
      bucket.pay += (r.minutes / 60) * (base / basisDays / policy.dailyHours) * rate;
      byRate.set(rate, bucket);
      result.days.overtimeMinutes += r.minutes;
    }
    for (const [rate, b] of [...byRate].sort((a, c) => a[0] - c[0])) {
      if (money(b.pay) > 0) {
        result.lines.push({ componentCode: 'OVERTIME', name: 'Overtime', type: 'EARNING', category: 'OVERTIME', amount: money(b.pay), basis: `${trim(b.minutes / 60)} h × ${rate}` });
      }
    }
  }

  // --- One-off additions and expense claims ---
  for (const a of input.adjustments) {
    if (a.type === 'EARNING' && a.amount > 0) {
      result.lines.push({ componentCode: 'ADDITION', name: a.note || 'Addition', type: 'EARNING', category: 'ADDITION', amount: money(a.amount), sourceId: a.id });
    }
  }
  for (const e of input.expenses) {
    if (e.amount > 0) result.lines.push({ componentCode: 'EXPENSE', name: e.title, type: 'EARNING', category: 'EXPENSE', amount: money(e.amount), sourceId: e.id });
  }

  // --- Deductions, in the order they have first claim on pay ---
  const pension = input.pension?.(monthlySalary) ?? null;
  const deductions: PayLine[] = [];
  if (pension) {
    result.employerPension = money(pension.employer);
    if (pension.employee > 0) deductions.push({ componentCode: 'PENSION', name: 'Pension (employee share)', type: 'DEDUCTION', category: 'PENSION', amount: money(pension.employee), basis: pension.basis });
  }
  for (const c of lastSalary.components) {
    if (c.type === 'DEDUCTION' && c.amount > 0) deductions.push({ componentCode: c.code, name: c.name ?? c.code, type: 'DEDUCTION', category: 'DEDUCTION', amount: money(c.amount) });
  }
  for (const a of input.adjustments) {
    if (a.type === 'DEDUCTION' && a.amount > 0) deductions.push({ componentCode: 'DEDUCTION', name: a.note || 'Deduction', type: 'DEDUCTION', category: 'DEDUCTION', amount: money(a.amount), sourceId: a.id });
  }

  const sumOf = (type: 'EARNING' | 'DEDUCTION'): number => sumMoney(result.lines.filter((l) => l.type === type).map((l) => l.amount));
  const wages = money(sumOf('EARNING') - sumOf('DEDUCTION'));
  const expenses = sumMoney(result.lines.filter((l) => l.category === 'EXPENSE').map((l) => l.amount));

  // Pay can't go below zero: trim the last deductions and report what is still owed.
  let room = wages;
  let notRecovered = 0;
  for (const d of deductions) {
    const take = Math.min(d.amount, room);
    notRecovered = money(notRecovered + d.amount - take);
    room = money(room - take);
    if (take > 0) result.lines.push({ ...d, amount: take });
  }
  if (notRecovered > 0) warnings.push({ code: 'NOT_RECOVERED', severity: 'WARNING', value: notRecovered });

  const limit = money(((wages - expenses) * policy.maxDeductionPercent) / 100);
  const taken = money(wages - room);
  if (taken > limit) warnings.push({ code: 'OVER_DEDUCTION_LIMIT', severity: 'WARNING', value: money(taken - limit) });
  let loanRoom = Math.max(0, Math.min(room, money(limit - taken)));
  let loanShort = 0;
  for (const loan of input.loans) {
    const due = Math.min(money(loan.installment), money(loan.balance));
    if (due <= 0) continue;
    const take = Math.min(due, loanRoom);
    loanShort = money(loanShort + due - take);
    loanRoom = money(loanRoom - take);
    if (take > 0) {
      result.lines.push({ componentCode: 'LOAN', name: loan.name, type: 'DEDUCTION', category: 'LOAN', amount: take, sourceId: loan.id, basis: `${money(loan.balance - take).toFixed(2)} left` });
    }
  }
  if (loanShort > 0) warnings.push({ code: 'LOAN_REDUCED', severity: 'WARNING', value: loanShort });

  result.gross = sumOf('EARNING');
  result.deductions = sumOf('DEDUCTION');
  result.net = money(result.gross - result.deductions);
  if (result.net <= 0) warnings.push({ code: 'ZERO_NET', severity: 'WARNING' });
  return result;
}

/** Splits net pay into the fixed and variable parts a salary file needs. They always add up to net. */
export function splitFixedVariable(lines: PayLine[], net: number): { fixed: number; variable: number; overtime: number; other: number } {
  const total = (cat: PayLineCategory[]): number => sumMoney(lines.filter((l) => l.type === 'EARNING' && cat.includes(l.category)).map((l) => l.amount));
  // When deductions eat into variable pay, overtime is kept first.
  const overtime = Math.min(total(['OVERTIME']), net);
  const other = Math.min(total(['ADDITION', 'EXPENSE']), money(net - overtime));
  const variable = money(overtime + other);
  return { fixed: money(net - variable), variable, overtime, other };
}

export { addDays, daysInclusive, eachDate, monthRange, money, sumMoney } from './dates.js';
