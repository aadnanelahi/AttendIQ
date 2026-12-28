import { payrollSettingsSchema, type PayrollSettings } from '@attendiq/shared';
import { DEFAULT_PAY_RUN_POLICY, type PayRunPolicy } from '@attendiq/core';
import { prisma } from '../lib/db.js';

export async function loadPayrollSettings(tenantId: string): Promise<PayrollSettings> {
  const row = await prisma.payrollSetting.findUnique({ where: { tenantId } });
  const parsed = payrollSettingsSchema.safeParse(row?.config ?? {});
  return parsed.success ? parsed.data : payrollSettingsSchema.parse({});
}

export function policyFrom(s: PayrollSettings): PayRunPolicy {
  return {
    ...DEFAULT_PAY_RUN_POLICY,
    dayBasis: s.dayBasis,
    workingDays: s.workingDays,
    dailyHours: s.dailyHours,
    overtimeBase: s.overtimeBase,
    overtimeMultiplier: s.overtimeMultiplier,
    restDayOvertimeMultiplier: s.restDayOvertimeMultiplier,
    overtimeSource: s.overtimeSource,
    deductAbsence: s.deductAbsence,
    deductLateness: s.deductLateness,
    maxDeductionPercent: s.maxDeductionPercent,
  };
}

const STANDARD_COMPONENTS = [
  { code: 'BASIC', name: 'Basic salary', type: 'EARNING' },
  { code: 'HOUSING', name: 'Housing allowance', type: 'EARNING' },
  { code: 'TRANSPORT', name: 'Transport allowance', type: 'EARNING' },
  { code: 'OTHER', name: 'Other allowances', type: 'EARNING' },
] as const;

/** Creates the usual UAE salary parts the first time a tenant opens payroll. */
export async function ensureStandardComponents(tenantId: string): Promise<void> {
  const has = await prisma.salaryComponent.count({ where: { tenantId, structureId: null, code: 'BASIC' } });
  if (has > 0) return;
  await prisma.$transaction(async (tx) => {
    // Two people opening the page together must not create the list twice.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`payroll-components:${tenantId}`}))`;
    const existing = new Set((await tx.salaryComponent.findMany({ where: { tenantId, structureId: null }, select: { code: true } })).map((c) => c.code));
    const missing = STANDARD_COMPONENTS.filter((c) => !existing.has(c.code));
    if (missing.length > 0) await tx.salaryComponent.createMany({ data: missing.map((c) => ({ ...c, tenantId })) });
  });
}

/** Salary parts in the order people read them: basic first, custom ones next, "other" last, then deductions. */
export async function listComponents(tenantId: string) {
  const rank = (c: { code: string; type: string }): number =>
    c.type === 'DEDUCTION' ? 9 : ({ BASIC: 0, HOUSING: 1, TRANSPORT: 2, OTHER: 4 } as Record<string, number>)[c.code] ?? 3;
  const rows = await prisma.salaryComponent.findMany({ where: { tenantId, structureId: null } });
  return rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Today's date (YYYY-MM-DD) and time (HHMMSS) in the UAE, where salary files are stamped. */
export function uaeNow(now = new Date()): { date: string; time: string } {
  const local = new Date(now.getTime() + 4 * 3_600_000).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 19).replaceAll(':', '') };
}

export const toDate = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
export const toIso = (d: Date): string => d.toISOString().slice(0, 10);
