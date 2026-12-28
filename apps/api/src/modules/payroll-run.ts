import { AppError } from '@attendiq/shared';
import {
  PAY_RUN_ENGINE_VERSION,
  calculatePayRun,
  money,
  sumMoney,
  uaePension,
  type PayLine,
  type PayWarning,
  type PensionScheme,
  type SalaryVersion,
} from '@attendiq/core';
import { prisma, Prisma } from '../lib/db.js';
import { loadPayrollSettings, policyFrom, toDate, toIso } from './payroll-settings.js';

type Tx = Prisma.TransactionClient;

interface StoredComponent {
  componentId?: string;
  id?: string;
  code?: string;
  type?: string;
  amount: number;
}
interface ComponentDef {
  code: string;
  name: string;
  type: string;
}
interface SalaryRow {
  effectiveFrom: Date;
  active: boolean;
  components: unknown;
  structure?: { components: { code: string; name: string; type: string; defaultAmount: number }[] } | null;
}

/** Turns a stored salary into named components, falling back to its structure's defaults. */
export function salaryVersion(row: SalaryRow, defs: Map<string, ComponentDef>): SalaryVersion {
  const kind = (t?: string): 'EARNING' | 'DEDUCTION' => (t === 'DEDUCTION' ? 'DEDUCTION' : 'EARNING');
  const stored = Array.isArray(row.components) ? (row.components as StoredComponent[]) : [];
  let components = stored.flatMap((c) => {
    const def = c.componentId ? defs.get(c.componentId) : undefined;
    if (c.componentId && !def) return [];
    const code = def?.code ?? c.code ?? 'COMPONENT';
    return [{ code, name: def?.name ?? code, type: kind(def?.type ?? c.type), amount: Number(c.amount) || 0 }];
  });
  if (components.length === 0) {
    components = (row.structure?.components ?? []).map((c) => ({ code: c.code, name: c.name, type: kind(c.type), amount: c.defaultAmount }));
  }
  return { effectiveFrom: toIso(row.effectiveFrom), active: row.active, components };
}

export async function loadComponentDefs(tenantId: string): Promise<Map<string, ComponentDef>> {
  const rows = await prisma.salaryComponent.findMany({ where: { tenantId } });
  return new Map(rows.map((c) => [c.id, { code: c.code, name: c.name, type: c.type }]));
}

export interface RunTotals {
  gross: number;
  net: number;
  deductions: number;
  employerPension: number;
  count: number;
  skipped: number;
}

export function totalsOf(items: { gross: number; net: number; deductions: number; employerPension: number; skipped: boolean }[]): RunTotals {
  const paid = items.filter((i) => !i.skipped);
  return {
    gross: sumMoney(paid.map((i) => i.gross)),
    net: sumMoney(paid.map((i) => i.net)),
    deductions: sumMoney(paid.map((i) => i.deductions)),
    employerPension: sumMoney(paid.map((i) => i.employerPension)),
    count: paid.length,
    skipped: items.length - paid.length,
  };
}

/** Works out every employee's pay for a draft run and replaces its items. Keeps adjustments and skips. */
export async function calculateRun(tenantId: string, runId: string): Promise<{ items: number; errors: { employeeId: string; message: string }[] }> {
  const run = await prisma.payrollRun.findFirst({ where: { id: runId, tenantId }, include: { period: true, adjustments: true, items: { select: { employeeId: true, skipped: true } } } });
  if (!run) throw AppError.notFound('Payroll run not found');
  if (run.status !== 'DRAFT') throw AppError.conflict('Only a draft pay run can be recalculated');

  const start = toIso(run.period.startDate);
  const end = toIso(run.period.endDate);
  const inPeriod = { gte: toDate(start), lte: new Date(`${end}T23:59:59.999Z`) };

  const [settings, defs, employees, attendance, leaves, overtime, loans, expenses] = await Promise.all([
    loadPayrollSettings(tenantId),
    loadComponentDefs(tenantId),
    prisma.employee.findMany({
      where: {
        tenantId,
        AND: [
          { OR: [{ joiningDate: null }, { joiningDate: { lte: inPeriod.lte } }] },
          // Leavers are still paid for the days they worked in this period.
          { OR: [{ employmentStatus: { not: 'TERMINATED' }, leavingDate: null }, { leavingDate: { gte: inPeriod.gte } }] },
        ],
      },
      include: {
        department: { select: { name: true } },
        branch: { select: { name: true } },
        payProfile: true,
        salary: { include: { structure: { include: { components: true } } } },
      },
      orderBy: { employeeNumber: 'asc' },
    }),
    prisma.attendanceDay.findMany({ where: { tenantId, date: inPeriod }, select: { employeeId: true, date: true, status: true, lateMinutes: true, overtimeMinutes: true } }),
    prisma.leaveRequest.findMany({ where: { tenantId, status: 'APPROVED', from: { lte: inPeriod.lte }, to: { gte: inPeriod.gte } }, include: { leaveType: true } }),
    prisma.overtime.findMany({ where: { tenantId, status: 'APPROVED', date: inPeriod } }),
    prisma.employeeLoan.findMany({ where: { tenantId, status: 'ACTIVE', balance: { gt: 0 }, startDate: { lte: inPeriod.lte } }, orderBy: { createdAt: 'asc' } }),
    prisma.expenseClaim.findMany({ where: { tenantId, status: 'APPROVED', runId: null, expenseDate: { lte: inPeriod.lte } }, orderBy: { expenseDate: 'asc' } }),
  ]);

  const group = <T extends { employeeId: string }>(rows: T[]): Map<string, T[]> => {
    const map = new Map<string, T[]>();
    for (const r of rows) {
      const list = map.get(r.employeeId);
      if (list) list.push(r);
      else map.set(r.employeeId, [r]);
    }
    return map;
  };
  const byAttendance = group(attendance);
  const byLeave = group(leaves);
  const byOvertime = group(overtime);
  const byLoan = group(loans);
  const byExpense = group(expenses);
  const byAdjustment = group(run.adjustments);
  const skipped = new Set(run.items.filter((i) => i.skipped).map((i) => i.employeeId));
  const policy = policyFrom(settings);

  const errors: { employeeId: string; message: string }[] = [];
  const rows: Prisma.PayrollItemCreateManyInput[] = [];
  for (const e of employees) {
    try {
      const profile = e.payProfile;
      const scheme = (profile?.pensionScheme ?? 'NONE') as PensionScheme;
      const r = calculatePayRun({
        period: { start, end },
        joiningDate: e.joiningDate ? toIso(e.joiningDate) : null,
        leavingDate: e.leavingDate ? toIso(e.leavingDate) : null,
        salaries: e.salary.map((s) => salaryVersion(s, defs)),
        attendance: (byAttendance.get(e.id) ?? []).map((d) => ({ ...d, date: toIso(d.date) })),
        leaves: (byLeave.get(e.id) ?? []).map((l) => ({
          from: toIso(l.from),
          to: toIso(l.to),
          halfDay: l.halfDay,
          name: l.leaveType.name,
          payPercent: settings.leavePay[l.leaveTypeId] ?? (l.leaveType.isPaid ? 100 : 0),
        })),
        overtime: (byOvertime.get(e.id) ?? []).map((o) => ({ date: toIso(o.date), minutes: o.minutes, multiplier: o.multiplier, type: o.type })),
        overtimeEligible: profile?.overtimeEligible ?? true,
        adjustments: (byAdjustment.get(e.id) ?? []).map((a) => ({ id: a.id, type: a.type === 'DEDUCTION' ? 'DEDUCTION' as const : 'EARNING' as const, amount: a.amount, note: a.note })),
        expenses: (byExpense.get(e.id) ?? []).map((x) => ({ id: x.id, amount: x.amount, title: x.title })),
        loans: (byLoan.get(e.id) ?? []).map((l) => ({ id: l.id, name: l.type === 'ADVANCE' ? 'Salary advance' : 'Loan instalment', balance: l.balance, installment: l.installment })),
        pension: scheme === 'NONE' ? undefined : (monthly) => uaePension(scheme, profile?.pensionSalary ?? monthly),
        policy,
      });
      rows.push({
        tenantId,
        runId,
        employeeId: e.id,
        gross: r.gross,
        net: r.net,
        deductions: r.deductions,
        employerPension: r.employerPension,
        totals: r.lines as never,
        warnings: r.warnings as never,
        attendanceSummary: r.days as never,
        overtimeSummary: { minutes: r.days.overtimeMinutes },
        leaveSummary: { paid: r.days.paidLeave, unpaid: r.days.unpaidLeave },
        snapshot: {
          designation: e.designation,
          department: e.department?.name ?? null,
          branch: e.branch?.name ?? null,
          monthlySalary: r.monthlySalary,
          basicSalary: r.basicSalary,
          paymentMethod: profile?.paymentMethod ?? 'WPS',
          joiningDate: e.joiningDate ? toIso(e.joiningDate) : null,
        },
        skipped: skipped.has(e.id),
      });
    } catch (err) {
      errors.push({ employeeId: e.id, message: err instanceof Error ? err.message : 'unknown error' });
    }
  }

  const totals = totalsOf(rows.map((r) => ({ gross: r.gross ?? 0, net: r.net ?? 0, deductions: r.deductions ?? 0, employerPension: r.employerPension ?? 0, skipped: r.skipped ?? false })));
  await prisma.$transaction(async (tx) => {
    // Claim the draft first so an approval happening now can't be overwritten.
    const claimed = await tx.payrollRun.updateMany({
      where: { id: runId, tenantId, status: 'DRAFT' },
      data: { completedAt: new Date(), ruleVersion: PAY_RUN_ENGINE_VERSION, totals: totals as never, errors: errors.length ? (errors as never) : Prisma.DbNull },
    });
    if (claimed.count === 0) throw AppError.conflict('This pay run was approved while it was being recalculated');
    await tx.payrollItem.deleteMany({ where: { runId } });
    await tx.payrollItem.createMany({ data: rows });
  }, { timeout: 30_000 });
  return { items: rows.length, errors };
}

const linesOf = (json: unknown): PayLine[] => (Array.isArray(json) ? (json as PayLine[]) : []);
const warningsOf = (json: unknown): PayWarning[] => (Array.isArray(json) ? (json as PayWarning[]) : []);
export { linesOf, warningsOf };

export async function refreshTotals(tx: Tx, runId: string): Promise<void> {
  const items = await tx.payrollItem.findMany({ where: { runId }, select: { gross: true, net: true, deductions: true, employerPension: true, skipped: true } });
  await tx.payrollRun.update({ where: { id: runId }, data: { totals: totalsOf(items) as never } });
}

/** Locks the figures: takes loan instalments, marks expenses as used and writes payslips. */
export async function approveRun(tenantId: string, runId: string, userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.payrollRun.updateMany({ where: { id: runId, tenantId, status: 'DRAFT' }, data: { status: 'APPROVED', approvedAt: new Date(), approvedBy: userId } });
    if (claimed.count === 0) throw AppError.conflict('Only a draft pay run can be approved');
    // One approval at a time per tenant, so two runs can't both claim the same month.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`payroll-approve:${tenantId}`}))`;
    const run = await tx.payrollRun.findUniqueOrThrow({ where: { id: runId }, include: { period: true, items: { include: { employee: { select: { employeeNumber: true } } } } } });
    if (run.ruleVersion !== PAY_RUN_ENGINE_VERSION) throw AppError.conflict('Recalculate this pay run before approving it');

    const overlap = await tx.payrollRun.findFirst({
      where: { tenantId, id: { not: runId }, status: { in: ['APPROVED', 'COMPLETED'] }, period: { startDate: { lte: run.period.endDate }, endDate: { gte: run.period.startDate } } },
      include: { period: true },
    });
    if (overlap) throw AppError.conflict(`These dates are already covered by an approved pay run (${overlap.period.name})`);

    const active = run.items.filter((i) => !i.skipped);
    if (active.length === 0) throw AppError.conflict('There is nobody to pay in this run');
    const blocked = active.filter((i) => warningsOf(i.warnings).some((w) => w.severity === 'ERROR'));
    if (blocked.length > 0) {
      throw AppError.conflict(`Fix or skip these employees first: ${blocked.slice(0, 5).map((i) => i.employee.employeeNumber).join(', ')}${blocked.length > 5 ? '…' : ''}`);
    }

    for (const item of active) {
      for (const line of linesOf(item.totals)) {
        if (line.category === 'LOAN' && line.sourceId) {
          const ok = await tx.employeeLoan.updateMany({ where: { id: line.sourceId, tenantId, status: 'ACTIVE', balance: { gte: line.amount - 0.001 } }, data: { balance: { decrement: line.amount } } });
          if (ok.count === 0) throw AppError.conflict(`A loan for ${item.employee.employeeNumber} has changed. Recalculate the pay run.`);
          await tx.loanRepayment.create({ data: { tenantId, loanId: line.sourceId, amount: line.amount, source: 'PAYROLL', runId } });
          await settleLoanBalance(tx, line.sourceId);
        }
        if (line.category === 'EXPENSE' && line.sourceId) {
          const ok = await tx.expenseClaim.updateMany({ where: { id: line.sourceId, tenantId, status: 'APPROVED', runId: null, amount: line.amount }, data: { runId, status: 'PAID' } });
          if (ok.count === 0) throw AppError.conflict(`An expense claim for ${item.employee.employeeNumber} has changed. Recalculate the pay run.`);
        }
      }
    }
    await tx.payslip.deleteMany({ where: { runId } });
    await tx.payslip.createMany({
      data: active.map((i) => ({ tenantId, runId, periodId: run.periodId, employeeId: i.employeeId, gross: i.gross, net: i.net, components: i.totals as never })),
    });
    await tx.payrollPeriod.update({ where: { id: run.periodId }, data: { status: 'LOCKED' } });
  }, { timeout: 30_000 });
}

/** Rounds away float dust and closes a loan once it is repaid (or reopens it if a repayment is undone). */
export async function settleLoanBalance(tx: Tx, loanId: string): Promise<void> {
  const loan = await tx.employeeLoan.findUniqueOrThrow({ where: { id: loanId } });
  const balance = Math.max(0, money(loan.balance));
  const status = balance === 0 ? 'CLOSED' : loan.status === 'CLOSED' ? 'ACTIVE' : loan.status;
  await tx.employeeLoan.update({ where: { id: loanId }, data: { balance, status } });
}

/** Returns an approved, unpaid run to draft and undoes what approval did. */
export async function reopenRun(tenantId: string, runId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.payrollRun.updateMany({ where: { id: runId, tenantId, status: 'APPROVED' }, data: { status: 'DRAFT', approvedAt: null, approvedBy: null } });
    if (claimed.count === 0) throw AppError.conflict('Only an approved, unpaid pay run can be reopened');
    const paid = await tx.payrollItem.count({ where: { runId, paidAt: { not: null } } });
    if (paid > 0) throw AppError.conflict('Some employees are already marked as paid, so this run can’t be reopened');
    const repayments = await tx.loanRepayment.findMany({ where: { runId, tenantId } });
    for (const r of repayments) {
      await tx.employeeLoan.update({ where: { id: r.loanId }, data: { balance: { increment: r.amount } } });
      await settleLoanBalance(tx, r.loanId);
    }
    await tx.loanRepayment.deleteMany({ where: { runId, tenantId } });
    await tx.expenseClaim.updateMany({ where: { runId, tenantId }, data: { runId: null, status: 'APPROVED' } });
    await tx.payslip.deleteMany({ where: { runId } });
    const run = await tx.payrollRun.findUniqueOrThrow({ where: { id: runId } });
    await tx.payrollPeriod.update({ where: { id: run.periodId }, data: { status: 'OPEN' } });
  }, { timeout: 30_000 });
}

/** Records payment for some or all employees; the run is complete once everyone is paid. */
export async function payRun(tenantId: string, runId: string, paidAt: Date, itemIds?: string[]): Promise<{ paid: number; complete: boolean }> {
  return prisma.$transaction(async (tx) => {
    const run = await tx.payrollRun.findFirst({ where: { id: runId, tenantId } });
    if (!run) throw AppError.notFound('Payroll run not found');
    if (run.status !== 'APPROVED') throw AppError.conflict('Approve the pay run before recording payment');
    const res = await tx.payrollItem.updateMany({ where: { runId, skipped: false, paidAt: null, ...(itemIds ? { id: { in: itemIds } } : {}) }, data: { paidAt } });
    const left = await tx.payrollItem.count({ where: { runId, skipped: false, paidAt: null } });
    if (left === 0) {
      await tx.payrollRun.update({ where: { id: runId }, data: { status: 'COMPLETED', paidAt } });
      await tx.payrollPeriod.update({ where: { id: run.periodId }, data: { status: 'CLOSED' } });
    }
    return { paid: res.count, complete: left === 0 };
  });
}
