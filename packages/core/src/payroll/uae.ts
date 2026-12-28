import { daysInclusive, eachDate, money, toUtcMs } from './dates.js';
import type { PensionResult } from './pay-run.js';

/**
 * UAE country module: pension, end-of-service gratuity, WPS dates and the WPS salary file.
 * Sources are listed in docs/payroll/PAYROLL_UAE.md; figures are parameters here so a
 * change in the rules is a one-line edit with a test.
 */

// ---------- Pension (UAE nationals) ----------

export type PensionScheme = 'NONE' | 'GPSSA_1999' | 'GPSSA_2023';

interface PensionRule {
  employee: number;
  employer: number;
  min: number;
  max: number;
  /** Share of the employer contribution paid by the government below supportBelow. */
  support: number;
  supportBelow: number;
}

export const UAE_PENSION_RULES: Record<Exclude<PensionScheme, 'NONE'>, PensionRule> = {
  // Federal Law 7 of 1999 (registered before 31 Oct 2023), private sector.
  GPSSA_1999: { employee: 5, employer: 15, min: 1000, max: 50000, support: 2.5, supportBelow: Infinity },
  // Federal Decree-Law 57 of 2023 (first registered from 31 Oct 2023), private sector.
  GPSSA_2023: { employee: 11, employer: 15, min: 3000, max: 70000, support: 2.5, supportBelow: 20000 },
};

/** Full contributions are due for any part-month, so the base is never prorated. */
export function uaePension(scheme: PensionScheme, contributionSalary: number): PensionResult | null {
  if (scheme === 'NONE') return null;
  const rule = UAE_PENSION_RULES[scheme];
  const base = Math.min(rule.max, Math.max(rule.min, contributionSalary));
  const employerRate = rule.employer - (base < rule.supportBelow ? rule.support : 0);
  return {
    employee: money((base * rule.employee) / 100),
    employer: money((base * employerRate) / 100),
    basis: `${rule.employee}% of ${money(base).toFixed(2)}`,
  };
}

// ---------- End-of-service gratuity ----------

export interface GratuityInput {
  basicSalary: number;
  joiningDate: string;
  /** Last working day, or the date to value the liability at. */
  endDate: string;
  /** Unpaid days don't count as service. */
  unpaidDays?: number;
}

export interface GratuityResult {
  serviceDays: number;
  serviceYears: number;
  dailyBasic: number;
  /** Days of basic pay earned. */
  days: number;
  /** Payable if employment ended on endDate (nil below one year). */
  amount: number;
  /** Value built up so far, including the first year. */
  accrued: number;
  capped: boolean;
}

/** 21 days' basic pay a year for five years, 30 a year after that, at most two years' pay. */
export function uaeGratuity(input: GratuityInput): GratuityResult {
  const serviceDays = Math.max(0, daysInclusive(input.joiningDate, input.endDate) - (input.unpaidDays ?? 0));
  // Whole years by anniversary plus the remainder, so leap years don't shift the result.
  const serviceYears = yearsOfService(input.joiningDate, input.endDate, input.unpaidDays ?? 0);
  const days = Math.min(serviceYears, 5) * 21 + Math.max(0, serviceYears - 5) * 30;
  const daily = input.basicSalary / 30;
  const cap = input.basicSalary * 24;
  const accrued = money(Math.min(cap, daily * days));
  return {
    serviceDays,
    serviceYears: Math.round(serviceYears * 10000) / 10000,
    dailyBasic: money(daily),
    days: Math.round(days * 100) / 100,
    amount: serviceYears >= 1 ? accrued : 0,
    accrued,
    capped: daily * days > cap,
  };
}

function yearsOfService(joining: string, end: string, unpaidDays: number): number {
  // Employment runs to the end of the last day, so count to the day after it, less unpaid days.
  const stop = toUtcMs(end) + 86_400_000 - unpaidDays * 86_400_000;
  const start = new Date(toUtcMs(joining));
  const anniversary = (n: number): number => Date.UTC(start.getUTCFullYear() + n, start.getUTCMonth(), start.getUTCDate());
  if (stop <= start.getTime()) return 0;
  let years = 0;
  while (anniversary(years + 1) <= stop) years += 1;
  return years + (stop - anniversary(years)) / (anniversary(years + 1) - anniversary(years));
}

// ---------- WPS ----------

/** Ministerial Resolution 340 of 2026: wages for a month are due on the 1st of the next month. */
export function wpsDueDate(periodEnd: string): string {
  const d = new Date(toUtcMs(periodEnd));
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

/** Share of wages due that must be transferred on time to count as compliant. */
export const WPS_MIN_PAID_PERCENT = 85;

export function isValidUaeIban(value: string): boolean {
  const iban = value.replace(/\s+/g, '').toUpperCase();
  if (!/^AE\d{21}$/.test(iban)) return false;
  const digits = `${iban.slice(4)}1014${iban.slice(2, 4)}`; // A=10, E=14
  let rem = 0;
  for (const ch of digits) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1;
}

export interface SifEmployee {
  ref: string;
  personId: string;
  routingCode: string;
  iban: string;
  fixed: number;
  variable: number;
  overtime?: number;
  unpaidLeaveDays: number;
  uaeResident?: boolean;
  justification?: string | null;
}

export interface SifInput {
  employerId: string;
  employerRoutingCode: string;
  employerReference?: string | null;
  periodStart: string;
  periodEnd: string;
  /** Local (UAE) creation date YYYY-MM-DD and time HHMMSS. */
  createdDate: string;
  createdTime: string;
  employees: SifEmployee[];
  /** Adds the justification and residency columns some banks require after MOHRE registration. */
  extendedFields?: boolean;
  /** Adds an EVP line that breaks down variable pay, for banks that ask for it. */
  includeEvp?: boolean;
  controlRecord?: 'LAST' | 'FIRST';
}

export type SifIssueCode = 'EMPLOYER_ID' | 'EMPLOYER_ROUTING' | 'PERSON_ID' | 'ROUTING' | 'IBAN' | 'AMOUNT' | 'DUPLICATE' | 'EMPTY';

export interface SifResult {
  fileName: string;
  content: string;
  count: number;
  total: number;
  issues: { ref: string | null; code: SifIssueCode }[];
}

const cell = (s: string, max: number): string => s.replace(/[,\r\n"]+/g, ' ').trim().slice(0, max);

/** Builds a WPS Salary Information File. Content is empty while there are issues. */
export function buildSif(input: SifInput): SifResult {
  const issues: SifResult['issues'] = [];
  const employerId = input.employerId.trim();
  if (!/^\d{1,13}$/.test(employerId)) issues.push({ ref: null, code: 'EMPLOYER_ID' });
  if (!/^\d{9}$/.test(input.employerRoutingCode.trim())) issues.push({ ref: null, code: 'EMPLOYER_ROUTING' });
  if (input.employees.length === 0) issues.push({ ref: null, code: 'EMPTY' });

  const people = new Set<string>();
  for (const e of input.employees) {
    const id = e.personId.trim();
    if (!/^\d{1,14}$/.test(id)) issues.push({ ref: e.ref, code: 'PERSON_ID' });
    else if (people.has(id.padStart(14, '0'))) issues.push({ ref: e.ref, code: 'DUPLICATE' });
    people.add(id.padStart(14, '0'));
    if (!/^\d{9}$/.test(e.routingCode.trim())) issues.push({ ref: e.ref, code: 'ROUTING' });
    if (!isValidUaeIban(e.iban)) issues.push({ ref: e.ref, code: 'IBAN' });
    if (!(e.fixed >= 0) || !(e.variable >= 0) || e.fixed + e.variable <= 0) issues.push({ ref: e.ref, code: 'AMOUNT' });
  }

  const paddedEmployer = employerId.padStart(13, '0');
  const stamp = `${input.createdDate.slice(2).replaceAll('-', '')}${input.createdTime}`;
  const fileName = `${paddedEmployer}${stamp}.SIF`;
  const total = money(input.employees.reduce((s, e) => s + e.fixed + e.variable, 0));
  const count = input.employees.length;
  if (issues.length > 0) return { fileName, content: '', count, total, issues };

  const days = daysInclusive(input.periodStart, input.periodEnd);
  const lines: string[] = [];
  for (const e of input.employees) {
    const id = e.personId.trim().padStart(14, '0');
    const record = ['EDR', id, e.routingCode.trim(), e.iban.replace(/\s+/g, '').toUpperCase(), input.periodStart, input.periodEnd, days, e.fixed.toFixed(2), e.variable.toFixed(2), Math.round(e.unpaidLeaveDays)];
    if (input.extendedFields) record.push(cell(e.justification ?? '', 100), e.uaeResident === false ? 'No' : 'Yes');
    lines.push(record.join(','));
    if (input.includeEvp && e.variable > 0) {
      // Housing, conveyance, medical, annual passage, overtime, other, leave encashment.
      const overtime = Math.min(e.overtime ?? 0, e.variable);
      lines.push(['EVP', id, e.routingCode.trim(), '0.00', '0.00', '0.00', '0.00', overtime.toFixed(2), money(e.variable - overtime).toFixed(2), '0.00'].join(','));
    }
  }
  const month = `${input.periodEnd.slice(5, 7)}${input.periodEnd.slice(0, 4)}`;
  const control = ['SCR', paddedEmployer, input.employerRoutingCode.trim(), input.createdDate, input.createdTime.slice(0, 4), month, count, total.toFixed(2), 'AED', cell(input.employerReference ?? '', 35)].join(',');
  if (input.controlRecord === 'FIRST') lines.unshift(control);
  else lines.push(control);
  return { fileName, content: `${lines.join('\r\n')}\r\n`, count, total, issues };
}

/** Counts fully unpaid days in a date range from leave spans, without counting a date twice. */
export function countUnpaidDays(leaves: { from: string; to: string; halfDay: boolean }[], from: string, to: string): number {
  const days = new Map<string, number>();
  for (const l of leaves) {
    for (const d of eachDate(l.from > from ? l.from : from, l.to < to ? l.to : to)) {
      days.set(d, Math.max(days.get(d) ?? 0, l.halfDay ? 0.5 : 1));
    }
  }
  return [...days.values()].reduce((s, v) => s + v, 0);
}
