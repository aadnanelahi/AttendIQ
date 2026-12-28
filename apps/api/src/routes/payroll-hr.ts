import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError, expenseSchema, hrRecordSchema, loanSchema, payProfileSchema, payrollSettingsSchema, settlementSchema } from '@attendiq/shared';
import {
  WPS_MIN_PAID_PERCENT,
  addDays,
  buildSif,
  countUnpaidDays,
  isValidUaeIban,
  money,
  payrollJournal,
  salaryOn,
  splitFixedVariable,
  sumMoney,
  uaeGratuity,
  wpsDueDate,
  type SifIssueCode,
} from '@attendiq/core';
import { prisma } from '../lib/db.js';
import { parseId } from '../lib/http.js';
import { ensureStandardComponents, listComponents, loadPayrollSettings, toDate, toIso, uaeNow } from '../modules/payroll-settings.js';
import { approveRun, calculateRun, linesOf, loadComponentDefs, payRun, refreshTotals, reopenRun, salaryVersion, settleLoanBalance, warningsOf } from '../modules/payroll-run.js';
import { writeAudit } from '../plugins/audit.js';
import { requirePermission, requireTenantOfUser, requireUser } from '../plugins/auth.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const EMPLOYEE = { id: true, employeeNumber: true, firstName: true, lastName: true, designation: true } as const;
const fullName = (e: { firstName: string; lastName: string }): string => `${e.firstName} ${e.lastName}`.trim();

/** CSV with quoting, and with formula characters defused for Excel. */
function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined): string => {
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(2);
    const s = String(v ?? '');
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  // The BOM makes Excel read Arabic names correctly.
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}`;
}

function requireAny(req: FastifyRequest, permissions: string[]): void {
  const user = requireUser(req);
  if (user.roles.includes('PLATFORM_SUPER_ADMIN') || permissions.some((p) => user.perms.includes(p))) return;
  throw AppError.forbidden(`Requires permission: ${permissions.join(' or ')}`);
}

async function employeeOf(tenantId: string, id: string) {
  const employee = await prisma.employee.findFirst({ where: { id, tenantId } });
  if (!employee) throw AppError.notFound('Employee not found');
  return employee;
}

async function ownEmployee(req: FastifyRequest) {
  const user = requireUser(req);
  const tenantId = requireTenantOfUser(req);
  return prisma.employee.findFirst({ where: { tenantId, userId: user.userId }, include: { department: { select: { name: true } } } });
}

async function runWithItems(tenantId: string, id: string) {
  const run = await prisma.payrollRun.findFirst({
    where: { id, tenantId },
    include: { period: true, items: { include: { employee: { select: { ...EMPLOYEE, payProfile: true } } } } },
  });
  if (!run) throw AppError.notFound('Payroll run not found');
  run.items.sort((a, b) => a.employee.employeeNumber.localeCompare(b.employee.employeeNumber, undefined, { numeric: true }));
  return run;
}

type RunWithItems = Awaited<ReturnType<typeof runWithItems>>;

const methodOf = (item: RunWithItems['items'][number]): string => item.employee.payProfile?.paymentMethod ?? 'WPS';

async function sifFor(tenantId: string, run: RunWithItems, notes: Record<string, string> = {}) {
  const settings = await loadPayrollSettings(tenantId);
  const now = uaeNow();
  const payable = run.items.filter((i) => !i.skipped && i.net > 0);
  const viaWps = payable.filter((i) => methodOf(i) === 'WPS');
  const sif = buildSif({
    employerId: settings.wpsEmployerId,
    employerRoutingCode: settings.wpsRoutingCode,
    employerReference: settings.wpsReference,
    periodStart: toIso(run.period.startDate),
    periodEnd: toIso(run.period.endDate),
    createdDate: now.date,
    createdTime: now.time,
    extendedFields: settings.wpsExtendedFields,
    includeEvp: settings.wpsIncludeEvp,
    controlRecord: settings.wpsControlRecord,
    employees: viaWps.map((i) => {
      const split = splitFixedVariable(linesOf(i.totals), i.net);
      const p = i.employee.payProfile;
      return {
        ref: i.id,
        personId: p?.wpsPersonId ?? '',
        routingCode: p?.routingCode ?? '',
        iban: p?.iban ?? '',
        fixed: split.fixed,
        variable: split.variable,
        overtime: split.overtime,
        unpaidLeaveDays: (i.leaveSummary as { unpaid?: number } | null)?.unpaid ?? 0,
        uaeResident: p?.uaeResident ?? true,
        justification: notes[i.id],
      };
    }),
  });
  const byId = new Map(run.items.map((i) => [i.id, i.employee]));
  return {
    sif,
    issues: sif.issues.map((x) => {
      const e = x.ref ? byId.get(x.ref) : undefined;
      return { code: x.code as SifIssueCode, employeeId: e?.id ?? null, employee: e ? `${e.employeeNumber} ${fullName(e)}` : null };
    }),
    outside: payable.length - viaWps.length,
  };
}

/** Values the gratuity owed to each employee as of a date. */
async function gratuityFor(tenantId: string, asOf: string, employeeId?: string) {
  const [employees, defs, leaves, settings] = await Promise.all([
    prisma.employee.findMany({
      where: { tenantId, ...(employeeId ? { id: employeeId } : { employmentStatus: { not: 'TERMINATED' } }) },
      include: { salary: { include: { structure: { include: { components: true } } } }, payProfile: true, department: { select: { name: true } } },
      orderBy: { employeeNumber: 'asc' },
    }),
    loadComponentDefs(tenantId),
    prisma.leaveRequest.findMany({ where: { tenantId, status: 'APPROVED', from: { lte: new Date(`${asOf}T23:59:59.999Z`) }, ...(employeeId ? { employeeId } : {}) }, include: { leaveType: true } }),
    loadPayrollSettings(tenantId),
  ]);
  return employees.map((e) => {
    const salary = salaryOn(e.salary.map((s) => salaryVersion(s, defs)), asOf);
    const earnings = salary?.components.filter((c) => c.type === 'EARNING') ?? [];
    const basicSalary = sumMoney(earnings.filter((c) => c.code === 'BASIC').map((c) => c.amount));
    const monthlySalary = sumMoney(earnings.map((c) => c.amount));
    const joining = e.joiningDate ? toIso(e.joiningDate) : null;
    const unpaid = leaves.filter((l) => l.employeeId === e.id && (settings.leavePay[l.leaveTypeId] ?? (l.leaveType.isPaid ? 100 : 0)) === 0);
    const unpaidDays = joining ? countUnpaidDays(unpaid.map((l) => ({ from: toIso(l.from), to: toIso(l.to), halfDay: l.halfDay })), joining, asOf) : 0;
    const pension = (e.payProfile?.pensionScheme ?? 'NONE') !== 'NONE';
    const eligible = (e.payProfile?.gratuityEligible ?? true) && !pension;
    const gratuity = eligible && joining && joining <= asOf ? uaeGratuity({ basicSalary, joiningDate: joining, endDate: asOf, unpaidDays }) : null;
    return { employee: { id: e.id, employeeNumber: e.employeeNumber, firstName: e.firstName, lastName: e.lastName, designation: e.designation }, department: e.department?.name ?? null, joiningDate: joining, basicSalary, monthlySalary, unpaidDays, eligible, pension, gratuity };
  });
}

export function registerPayrollHrRoutes(app: FastifyInstance): void {
  // ---------- Overview ----------
  app.get('/payroll/overview', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const today = uaeNow().date;
    const soon = toDate(addDays(today, 60));
    const [runs, employees, expenses, loans, documents, settings] = await Promise.all([
      prisma.payrollRun.findMany({ where: { tenantId }, include: { period: true }, orderBy: [{ period: { startDate: 'desc' } }, { startedAt: 'desc' }], take: 24 }),
      prisma.employee.findMany({
        where: { tenantId, employmentStatus: { not: 'TERMINATED' } },
        select: { id: true, joiningDate: true, payProfile: true, salary: { where: { active: true }, select: { id: true } } },
      }),
      prisma.expenseClaim.aggregate({ where: { tenantId, status: 'PENDING' }, _count: true, _sum: { amount: true } }),
      prisma.employeeLoan.aggregate({ where: { tenantId, status: { in: ['ACTIVE', 'PAUSED'] } }, _count: true, _sum: { balance: true } }),
      prisma.employeeHrRecord.count({ where: { tenantId, expiryDate: { lte: soon }, employee: { employmentStatus: { not: 'TERMINATED' } } } }),
      loadPayrollSettings(tenantId),
    ]);

    // The month to act on: last month until it is paid, then the current one.
    const thisMonth = today.slice(0, 7);
    const lastMonth = addDays(`${thisMonth}-01`, -1).slice(0, 7);
    const runFor = (m: string) => runs.find((r) => toIso(r.period.startDate).slice(0, 7) === m && r.status !== 'FAILED');
    const last = runFor(lastMonth);
    const current = runFor(thisMonth);
    const month = last && last.status !== 'COMPLETED' ? lastMonth : thisMonth;
    const run = month === lastMonth ? last : current;
    const due = wpsDueDate(`${month}-28`);
    let paidPercent = 0;
    if (run) {
      const items = await prisma.payrollItem.findMany({ where: { runId: run.id }, select: { net: true, paidAt: true, skipped: true } });
      const total = sumMoney(items.map((i) => i.net));
      const paid = sumMoney(items.filter((i) => i.paidAt).map((i) => i.net));
      paidPercent = total > 0 ? Math.floor((paid / total) * 1000) / 10 : 0;
    }
    reply.send({
      data: {
        month,
        dueDate: due,
        daysToDue: Math.round((toDate(due).getTime() - toDate(today).getTime()) / 86_400_000),
        minPaidPercent: WPS_MIN_PAID_PERCENT,
        paidPercent,
        run: run ? { id: run.id, status: run.status, totals: run.totals } : null,
        setup: {
          employees: employees.length,
          noSalary: employees.filter((e) => e.salary.length === 0).length,
          noJoiningDate: employees.filter((e) => !e.joiningDate).length,
          noBankDetails: employees.filter((e) => (e.payProfile?.paymentMethod ?? 'WPS') === 'WPS' && !(e.payProfile?.iban && e.payProfile.wpsPersonId && e.payProfile.routingCode)).length,
          employerDetails: Boolean(settings.wpsEmployerId && settings.wpsRoutingCode),
        },
        expenses: { pending: expenses._count, amount: money(expenses._sum.amount ?? 0) },
        loans: { active: loans._count, balance: money(loans._sum.balance ?? 0) },
        documentsExpiring: documents,
        history: runs
          .filter((r) => r.status === 'APPROVED' || r.status === 'COMPLETED')
          .slice(0, 6)
          .reverse()
          .map((r) => ({ id: r.id, month: toIso(r.period.startDate).slice(0, 7), ...(r.totals as { net?: number; gross?: number; count?: number; employerPension?: number } | null) })),
      },
    });
  });

  // ---------- Settings ----------
  app.get('/payroll/settings', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    await ensureStandardComponents(tenantId);
    const [settings, components, leaveTypes] = await Promise.all([
      loadPayrollSettings(tenantId),
      listComponents(tenantId),
      prisma.leaveType.findMany({ where: { tenantId }, orderBy: { name: 'asc' }, select: { id: true, name: true, isPaid: true } }),
    ]);
    reply.send({ data: { settings, components, leaveTypes } });
  });

  app.put('/payroll/settings', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const before = await loadPayrollSettings(tenantId);
    const config = payrollSettingsSchema.parse({ ...before, ...(req.body as object) });
    await prisma.payrollSetting.upsert({ where: { tenantId }, update: { config: config as never }, create: { tenantId, config: config as never } });
    await writeAudit(req, { action: 'update', resourceType: 'payroll_settings', before, after: config });
    reply.send({ data: config });
  });

  // ---------- Employee pay details ----------
  app.get('/payroll/employees', async (req, reply) => {
    requirePermission('employee.salary.read')(req);
    const tenantId = requireTenantOfUser(req);
    await ensureStandardComponents(tenantId);
    const today = uaeNow().date;
    const [employees, defs, components] = await Promise.all([
      prisma.employee.findMany({
        where: { tenantId, employmentStatus: { not: 'TERMINATED' } },
        include: { department: { select: { name: true } }, payProfile: true, salary: { include: { structure: { include: { components: true } } } } },
        orderBy: { employeeNumber: 'asc' },
      }),
      loadComponentDefs(tenantId),
      listComponents(tenantId),
    ]);
    const items = employees.map((e) => {
      const versions = e.salary.map((s) => salaryVersion(s, defs));
      const salary = salaryOn(versions, today);
      const earnings = salary?.components.filter((c) => c.type === 'EARNING') ?? [];
      const p = e.payProfile;
      const method = p?.paymentMethod ?? 'WPS';
      const issues: string[] = [];
      if (sumMoney(earnings.map((c) => c.amount)) <= 0) issues.push('NO_SALARY');
      if (!e.joiningDate) issues.push('NO_JOINING_DATE');
      if (method === 'WPS' && !p?.wpsPersonId) issues.push('NO_PERSON_ID');
      if (method !== 'CASH' && !p?.iban) issues.push('NO_IBAN');
      if (method === 'WPS' && !p?.routingCode) issues.push('NO_ROUTING');
      return {
        id: e.id,
        employeeNumber: e.employeeNumber,
        firstName: e.firstName,
        lastName: e.lastName,
        designation: e.designation,
        department: e.department?.name ?? null,
        monthlySalary: sumMoney(earnings.map((c) => c.amount)),
        basicSalary: sumMoney(earnings.filter((c) => c.code === 'BASIC').map((c) => c.amount)),
        nextChange: versions.map((v) => v.effectiveFrom).filter((d) => d > today).sort()[0] ?? null,
        paymentMethod: method,
        ibanLast4: p?.iban ? p.iban.slice(-4) : null,
        pensionScheme: p?.pensionScheme ?? 'NONE',
        issues,
      };
    });
    reply.send({ data: { items, components } });
  });

  app.get('/payroll/employees/:id', async (req, reply) => {
    requirePermission('employee.salary.read')(req);
    const tenantId = requireTenantOfUser(req);
    const employee = await employeeOf(tenantId, parseId(req));
    const [profile, salaries, defs] = await Promise.all([
      prisma.employeePayProfile.findUnique({ where: { employeeId: employee.id } }),
      prisma.employeeSalary.findMany({ where: { employeeId: employee.id }, include: { structure: { include: { components: true } } }, orderBy: { effectiveFrom: 'desc' } }),
      loadComponentDefs(tenantId),
    ]);
    const versions = salaries.map((s) => salaryVersion(s, defs));
    const current = salaryOn(versions, uaeNow().date);
    reply.send({
      data: {
        employee: { id: employee.id, employeeNumber: employee.employeeNumber, firstName: employee.firstName, lastName: employee.lastName, joiningDate: employee.joiningDate ? toIso(employee.joiningDate) : null },
        profile,
        current: current?.components ?? [],
        history: versions.map((v) => ({ ...v, total: sumMoney(v.components.filter((c) => c.type === 'EARNING').map((c) => c.amount)) })),
      },
    });
  });

  const payDetailsSchema = z.object({
    joiningDate: isoDate.optional(),
    profile: payProfileSchema.optional(),
    salary: z.object({ effectiveFrom: isoDate, components: z.array(z.object({ componentId: z.string().min(1), amount: z.coerce.number().min(0).max(10_000_000) })).min(1) }).optional(),
  });

  app.put('/payroll/employees/:id', async (req, reply) => {
    requirePermission('employee.salary.write')(req);
    const tenantId = requireTenantOfUser(req);
    const employee = await employeeOf(tenantId, parseId(req));
    const body = payDetailsSchema.parse(req.body);
    const profile = body.profile;
    if (profile?.iban && !isValidUaeIban(profile.iban)) {
      throw AppError.validation('This is not a valid UAE IBAN. Check the 23 characters.', { 'profile.iban': 'This is not a valid UAE IBAN. Check the 23 characters.' });
    }
    if (body.salary) {
      const ids = body.salary.components.map((c) => c.componentId);
      const known = await prisma.salaryComponent.count({ where: { tenantId, id: { in: ids } } });
      if (new Set(ids).size !== ids.length || known !== ids.length) throw AppError.validation('Unknown or repeated salary part');
    }
    await prisma.$transaction(async (tx) => {
      if (body.joiningDate) await tx.employee.update({ where: { id: employee.id }, data: { joiningDate: toDate(body.joiningDate) } });
      if (profile) {
        const data = { ...profile, wpsPersonId: profile.wpsPersonId || null, bankName: profile.bankName || null, iban: profile.iban || null, routingCode: profile.routingCode || null };
        await tx.employeePayProfile.upsert({ where: { employeeId: employee.id }, update: data, create: { ...data, tenantId, employeeId: employee.id } });
      }
      if (body.salary) {
        const from = toDate(body.salary.effectiveFrom);
        // Saving again for the same start date is a correction, so it replaces that record.
        await tx.employeeSalary.deleteMany({ where: { employeeId: employee.id, effectiveFrom: { gte: from, lt: new Date(from.getTime() + 86_400_000) } } });
        await tx.employeeSalary.updateMany({ where: { employeeId: employee.id, active: true }, data: { active: false } });
        await tx.employeeSalary.create({ data: { tenantId, employeeId: employee.id, effectiveFrom: from, components: body.salary.components.filter((c) => c.amount > 0) as never } });
      }
    });
    if (body.salary) await writeAudit(req, { action: 'update_salary', resourceType: 'employee_salary', resourceId: employee.id, after: body.salary });
    // Bank details stay out of the audit log; it records only that they changed.
    if (profile) await writeAudit(req, { action: 'update', resourceType: 'employee_pay_profile', resourceId: employee.id, after: { paymentMethod: profile.paymentMethod, pensionScheme: profile.pensionScheme, bankDetails: 'updated' } });
    reply.send({ data: { id: employee.id } });
  });

  // ---------- Pay run actions ----------
  app.get('/payroll/runs/:id/review', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const run = await runWithItems(tenantId, parseId(req));
    const [previous, adjustments] = await Promise.all([
      prisma.payrollRun.findFirst({
        where: { tenantId, id: { not: run.id }, status: { in: ['APPROVED', 'COMPLETED'] }, period: { endDate: { lt: run.period.startDate } } },
        orderBy: { period: { endDate: 'desc' } },
        include: { period: true, items: { where: { skipped: false }, select: { employeeId: true, net: true } } },
      }),
      prisma.payrollAdjustment.findMany({ where: { runId: run.id, tenantId } }),
    ]);
    const before = new Map(previous?.items.map((i) => [i.employeeId, i.net]));
    reply.send({
      data: {
        id: run.id,
        status: run.status,
        month: toIso(run.period.startDate).slice(0, 7),
        period: { start: toIso(run.period.startDate), end: toIso(run.period.endDate) },
        dueDate: wpsDueDate(toIso(run.period.endDate)),
        calculatedAt: run.completedAt,
        approvedAt: run.approvedAt,
        paidAt: run.paidAt,
        currentEngine: run.ruleVersion === 'payroll-engine-v2',
        totals: run.totals,
        errors: run.errors ?? [],
        previousMonth: previous ? toIso(previous.period.startDate).slice(0, 7) : null,
        previousNet: previous ? sumMoney(previous.items.map((i) => i.net)) : null,
        adjustments,
        items: run.items.map((i) => ({
          id: i.id,
          employee: { id: i.employee.id, employeeNumber: i.employee.employeeNumber, firstName: i.employee.firstName, lastName: i.employee.lastName },
          snapshot: i.snapshot,
          gross: i.gross,
          deductions: i.deductions,
          net: i.net,
          employerPension: i.employerPension,
          previousNet: before.get(i.employeeId) ?? null,
          lines: linesOf(i.totals),
          warnings: warningsOf(i.warnings),
          days: i.attendanceSummary,
          skipped: i.skipped,
          paidAt: i.paidAt,
        })),
      },
    });
  });

  app.post('/payroll/runs/:id/recalculate', async (req, reply) => {
    requirePermission('payroll.run')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const result = await calculateRun(tenantId, id);
    await writeAudit(req, { action: 'recalculate', resourceType: 'payroll_run', resourceId: id, after: { items: result.items } });
    reply.send({ data: result });
  });

  app.delete('/payroll/runs/:id', async (req, reply) => {
    requirePermission('payroll.run')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const removed = await prisma.payrollRun.deleteMany({ where: { id, tenantId, status: { in: ['DRAFT', 'FAILED'] } } });
    if (removed.count === 0) throw AppError.conflict('Only a draft pay run can be deleted');
    await writeAudit(req, { action: 'delete', resourceType: 'payroll_run', resourceId: id });
    reply.code(204).send();
  });

  app.put('/payroll/runs/:id/items/:itemId', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const { id, itemId } = req.params as { id: string; itemId: string };
    const { skipped } = z.object({ skipped: z.boolean() }).parse(req.body);
    await prisma.$transaction(async (tx) => {
      const changed = await tx.payrollItem.updateMany({ where: { id: itemId, runId: id, tenantId, run: { status: 'DRAFT' } }, data: { skipped } });
      if (changed.count === 0) throw AppError.conflict('Reopen the pay run before changing it');
      await refreshTotals(tx, id);
    });
    await writeAudit(req, { action: skipped ? 'skip' : 'include', resourceType: 'payroll_item', resourceId: itemId });
    reply.send({ data: { id: itemId, skipped } });
  });

  app.post('/payroll/runs/:id/approve', async (req, reply) => {
    requirePermission('payroll.approve')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    await approveRun(tenantId, id, requireUser(req).userId);
    await writeAudit(req, { action: 'approve', resourceType: 'payroll_run', resourceId: id });
    reply.send({ data: { id, status: 'APPROVED' } });
  });

  app.post('/payroll/runs/:id/reopen', async (req, reply) => {
    requirePermission('payroll.approve')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    await reopenRun(tenantId, id);
    await writeAudit(req, { action: 'reopen', resourceType: 'payroll_run', resourceId: id });
    reply.send({ data: { id, status: 'DRAFT' } });
  });

  app.post('/payroll/runs/:id/pay', async (req, reply) => {
    requirePermission('payroll.approve')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const body = z.object({ paidAt: isoDate, itemIds: z.array(z.string()).min(1).optional() }).parse(req.body);
    const result = await payRun(tenantId, id, toDate(body.paidAt), body.itemIds);
    await writeAudit(req, { action: 'record_payment', resourceType: 'payroll_run', resourceId: id, after: { paidAt: body.paidAt, ...result } });
    reply.send({ data: result });
  });

  // ---------- WPS file ----------
  app.get('/payroll/runs/:id/wps', async (req, reply) => {
    requirePermission('payroll.export')(req);
    const tenantId = requireTenantOfUser(req);
    const run = await runWithItems(tenantId, parseId(req));
    const { sif, issues, outside } = await sifFor(tenantId, run);
    reply.send({ data: { count: sif.count, total: sif.total, issues, outside } });
  });

  app.post('/payroll/runs/:id/wps', async (req, reply) => {
    requirePermission('payroll.export')(req);
    const tenantId = requireTenantOfUser(req);
    const run = await runWithItems(tenantId, parseId(req));
    if (run.status !== 'APPROVED' && run.status !== 'COMPLETED') throw AppError.conflict('Approve the pay run before creating the WPS file');
    const { sif, issues } = await sifFor(tenantId, run);
    if (issues.length > 0) throw new AppError('CONFLICT', 'Some details are missing for the WPS file', { details: { issues } });
    const hash = createHash('sha256').update(sif.content).digest('hex');
    const row = await prisma.payrollExport.create({ data: { tenantId, runId: run.id, format: 'SIF', country: 'AE', generatedBy: requireUser(req).userId, storageKey: `sha256:${hash}` } });
    await writeAudit(req, { action: 'export', resourceType: 'payroll_export', resourceId: row.id, after: { format: 'SIF', fileName: sif.fileName, count: sif.count, total: sif.total, sha256: hash } });
    reply.code(201).send({ data: { fileName: sif.fileName, content: sif.content, count: sif.count, total: sif.total } });
  });

  // ---------- Downloads ----------
  app.get('/payroll/runs/:id/report', async (req, reply) => {
    requirePermission('payroll.export')(req);
    const tenantId = requireTenantOfUser(req);
    const run = await runWithItems(tenantId, parseId(req));
    const { type } = z.object({ type: z.enum(['register', 'bank', 'journal']) }).parse(req.query);
    const month = toIso(run.period.startDate).slice(0, 7);
    const items = run.items.filter((i) => !i.skipped);
    let csv: string;
    if (type === 'register') {
      const columns = [...new Map(items.flatMap((i) => linesOf(i.totals)).filter((l) => l.category === 'SALARY').map((l) => [l.componentCode, l.name])).entries()];
      const sum = (i: (typeof items)[number], categories: string[]): number => sumMoney(linesOf(i.totals).filter((l) => categories.includes(l.category)).map((l) => l.amount));
      csv = toCsv([
        ['Employee #', 'Name', 'Department', 'Job title', ...columns.map(([, name]) => name), 'Overtime', 'Additions', 'Expenses', 'Gross', 'Unpaid time', 'Pension', 'Loans', 'Other deductions', 'Net pay', 'Employer pension', 'Paid by', 'Paid on'],
        ...items.map((i) => {
          const s = i.snapshot as { department?: string; designation?: string } | null;
          return [
            i.employee.employeeNumber, fullName(i.employee), s?.department, s?.designation,
            ...columns.map(([code]) => sumMoney(linesOf(i.totals).filter((l) => l.category === 'SALARY' && l.componentCode === code).map((l) => l.amount))),
            sum(i, ['OVERTIME']), sum(i, ['ADDITION']), sum(i, ['EXPENSE']), i.gross, sum(i, ['UNPAID']), sum(i, ['PENSION']), sum(i, ['LOAN']), sum(i, ['DEDUCTION']), i.net, i.employerPension, methodOf(i), i.paidAt ? toIso(i.paidAt) : '',
          ];
        }),
      ]);
    } else if (type === 'bank') {
      csv = toCsv([
        ['Employee #', 'Name', 'Paid by', 'Bank', 'IBAN', 'Routing code', 'Net pay (AED)'],
        ...items.map((i) => [i.employee.employeeNumber, fullName(i.employee), methodOf(i), i.employee.payProfile?.bankName, i.employee.payProfile?.iban, i.employee.payProfile?.routingCode, i.net]),
      ]);
    } else {
      const date = toIso(run.period.endDate);
      const rows = payrollJournal(items.map((i) => ({ lines: linesOf(i.totals), net: i.net, employerPension: i.employerPension })));
      csv = toCsv([['Date', 'Reference', 'Account', 'Description', 'Debit', 'Credit'], ...rows.map((r) => [date, `PAYROLL-${month}`, r.account, `Payroll ${month}`, r.debit, r.credit])]);
    }
    await writeAudit(req, { action: 'export', resourceType: 'payroll_export', resourceId: run.id, after: { format: type, items: items.length } });
    reply.send({ data: { fileName: `payroll-${type}-${month}.csv`, content: csv } });
  });

  // ---------- Loans and advances ----------
  app.get('/payroll/loans', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const loans = await prisma.employeeLoan.findMany({ where: { tenantId }, include: { employee: { select: EMPLOYEE }, repayments: { orderBy: { paidAt: 'desc' } } }, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }] });
    reply.send({ data: loans });
  });

  app.post('/payroll/loans', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const body = loanSchema.parse(req.body);
    await employeeOf(tenantId, body.employeeId);
    if (body.installment > body.amount) throw AppError.validation('The monthly instalment can’t be more than the loan');
    const amount = money(body.amount);
    const loan = await prisma.employeeLoan.create({ data: { ...body, tenantId, amount, installment: money(body.installment), balance: amount, startDate: toDate(body.startDate), createdBy: requireUser(req).userId } });
    await writeAudit(req, { action: 'create', resourceType: 'employee_loan', resourceId: loan.id, after: { employeeId: body.employeeId, amount, installment: loan.installment } });
    reply.code(201).send({ data: loan });
  });

  app.put('/payroll/loans/:id', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const body = z.object({ status: z.enum(['ACTIVE', 'PAUSED']).optional(), installment: z.coerce.number().positive().optional() }).parse(req.body);
    const changed = await prisma.employeeLoan.updateMany({ where: { id, tenantId, status: { not: 'CLOSED' } }, data: body });
    if (changed.count === 0) throw AppError.conflict('This loan is closed or doesn’t exist');
    await writeAudit(req, { action: 'update', resourceType: 'employee_loan', resourceId: id, after: body });
    reply.send({ data: { id, ...body } });
  });

  app.post('/payroll/loans/:id/repay', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const body = z.object({ amount: z.coerce.number().positive(), note: z.string().max(1000).optional() }).parse(req.body);
    const amount = money(body.amount);
    await prisma.$transaction(async (tx) => {
      const ok = await tx.employeeLoan.updateMany({ where: { id, tenantId, status: { not: 'CLOSED' }, balance: { gte: amount - 0.001 } }, data: { balance: { decrement: amount } } });
      if (ok.count === 0) throw AppError.conflict('The repayment is more than the balance');
      await tx.loanRepayment.create({ data: { tenantId, loanId: id, amount, source: 'MANUAL', note: body.note } });
      await settleLoanBalance(tx, id);
    });
    await writeAudit(req, { action: 'repay', resourceType: 'employee_loan', resourceId: id, after: { amount } });
    reply.code(201).send({ data: { id, amount } });
  });

  app.delete('/payroll/loans/:id', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const removed = await prisma.employeeLoan.deleteMany({ where: { id, tenantId, repayments: { none: {} } } });
    if (removed.count === 0) throw AppError.conflict('A loan with repayments can’t be deleted');
    await writeAudit(req, { action: 'delete', resourceType: 'employee_loan', resourceId: id });
    reply.code(204).send();
  });

  // ---------- Expense claims ----------
  app.get('/payroll/expenses', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const claims = await prisma.expenseClaim.findMany({ where: { tenantId }, include: { employee: { select: EMPLOYEE } }, orderBy: { createdAt: 'desc' }, take: 500 });
    reply.send({ data: claims });
  });

  app.post('/payroll/expenses', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const body = expenseSchema.extend({ employeeId: z.string().min(1) }).parse(req.body);
    await employeeOf(tenantId, body.employeeId);
    const claim = await prisma.expenseClaim.create({ data: { ...body, tenantId, amount: money(body.amount), expenseDate: toDate(body.expenseDate), submittedBy: requireUser(req).userId } });
    await writeAudit(req, { action: 'create', resourceType: 'expense_claim', resourceId: claim.id, after: { amount: claim.amount } });
    reply.code(201).send({ data: claim });
  });

  app.post('/payroll/expenses/:id/decide', async (req, reply) => {
    requirePermission('payroll.approve')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const { decision } = z.object({ decision: z.enum(['APPROVED', 'REJECTED']) }).parse(req.body);
    const own = await ownEmployee(req);
    const claim = await prisma.expenseClaim.findFirst({ where: { id, tenantId } });
    if (!claim) throw AppError.notFound('Expense claim not found');
    if (own && claim.employeeId === own.id) throw AppError.conflict('You can’t decide your own expense claim');
    const changed = await prisma.expenseClaim.updateMany({ where: { id, tenantId, status: { not: 'PAID' }, runId: null }, data: { status: decision, decidedBy: requireUser(req).userId, decidedAt: new Date() } });
    if (changed.count === 0) throw AppError.conflict('This claim has already been paid');
    await writeAudit(req, { action: 'decide', resourceType: 'expense_claim', resourceId: id, after: { decision } });
    reply.send({ data: { id, status: decision } });
  });

  // ---------- Gratuity and final settlement ----------
  app.get('/payroll/gratuity', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const { asOf } = z.object({ asOf: isoDate.optional() }).parse(req.query);
    const date = asOf ?? uaeNow().date;
    const rows = await gratuityFor(tenantId, date);
    reply.send({ data: { asOf: date, total: sumMoney(rows.map((r) => r.gratuity?.accrued ?? 0)), items: rows } });
  });

  async function settlementFor(tenantId: string, raw: unknown) {
    const input = settlementSchema.parse(raw);
    const employee = await employeeOf(tenantId, input.employeeId);
    if (!employee.joiningDate) throw AppError.validation('Add the employee’s joining date first');
    if (toIso(employee.joiningDate) > input.lastWorkingDay) throw AppError.validation('The last working day is before the joining date');
    const [info] = await gratuityFor(tenantId, input.lastWorkingDay, employee.id);
    if (!info || info.monthlySalary <= 0) throw AppError.validation('Add the employee’s salary first');
    const loans = input.recoverLoans ? await prisma.employeeLoan.findMany({ where: { tenantId, employeeId: employee.id, status: { not: 'CLOSED' }, balance: { gt: 0 } } }) : [];

    const lines: { code: string; name: string; type: 'EARNING' | 'DEDUCTION'; amount: number; basis?: string; loanId?: string }[] = [];
    if (info.gratuity && info.gratuity.amount > 0) lines.push({ code: 'GRATUITY', name: 'End-of-service gratuity', type: 'EARNING', amount: info.gratuity.amount, basis: `${info.gratuity.days} days` });
    if (input.leaveDays > 0) lines.push({ code: 'LEAVE_ENCASHMENT', name: 'Unused annual leave', type: 'EARNING', amount: money((info.basicSalary / 30) * input.leaveDays), basis: `${input.leaveDays} days` });
    if (input.noticeDays !== 0) {
      lines.push({ code: input.noticeDays > 0 ? 'NOTICE_PAY' : 'NOTICE_DEDUCTION', name: input.noticeDays > 0 ? 'Notice pay' : 'Notice not served', type: input.noticeDays > 0 ? 'EARNING' : 'DEDUCTION', amount: money((info.monthlySalary / 30) * Math.abs(input.noticeDays)), basis: `${Math.abs(input.noticeDays)} days` });
    }
    for (const a of input.additions) lines.push({ code: 'ADDITION', name: a.name, type: 'EARNING', amount: money(a.amount) });
    for (const d of input.deductions) lines.push({ code: 'DEDUCTION', name: d.name, type: 'DEDUCTION', amount: money(d.amount) });
    const sum = (t: string): number => sumMoney(lines.filter((l) => l.type === t).map((l) => l.amount));
    let room = Math.max(0, money(sum('EARNING') - sum('DEDUCTION')));
    let loanLeft = 0;
    for (const loan of loans) {
      const take = Math.min(loan.balance, room);
      room = money(room - take);
      loanLeft = money(loanLeft + loan.balance - take);
      if (take > 0) lines.push({ code: 'LOAN', name: loan.type === 'ADVANCE' ? 'Salary advance' : 'Loan balance', type: 'DEDUCTION', amount: take, loanId: loan.id });
    }
    const total = money(sum('EARNING') - sum('DEDUCTION'));
    return { input, employee, breakdown: { lines, gratuity: info.gratuity, basicSalary: info.basicSalary, monthlySalary: info.monthlySalary, unpaidDays: info.unpaidDays, pension: info.pension, loanLeft }, total };
  }

  app.get('/payroll/settlements', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    reply.send({ data: await prisma.finalSettlement.findMany({ where: { tenantId }, include: { employee: { select: EMPLOYEE } }, orderBy: { createdAt: 'desc' } }) });
  });

  app.post('/payroll/settlements/preview', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const { breakdown, total } = await settlementFor(requireTenantOfUser(req), req.body);
    reply.send({ data: { breakdown, total } });
  });

  app.post('/payroll/settlements', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const { input, breakdown, total } = await settlementFor(tenantId, req.body);
    const open = await prisma.finalSettlement.findFirst({ where: { tenantId, employeeId: input.employeeId, status: { in: ['DRAFT', 'APPROVED'] } } });
    if (open) throw AppError.conflict('This employee already has an open settlement');
    const row = await prisma.finalSettlement.create({ data: { tenantId, employeeId: input.employeeId, lastWorkingDay: toDate(input.lastWorkingDay), reason: input.reason, input: input as never, breakdown: breakdown as never, total } });
    await writeAudit(req, { action: 'create', resourceType: 'final_settlement', resourceId: row.id, after: { employeeId: input.employeeId, total } });
    reply.code(201).send({ data: row });
  });

  app.post('/payroll/settlements/:id/approve', async (req, reply) => {
    requirePermission('payroll.approve')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const row = await prisma.finalSettlement.findFirst({ where: { id, tenantId } });
    if (!row) throw AppError.notFound('Settlement not found');
    // Work it out again so a loan repaid since the draft isn't taken twice.
    const fresh = await settlementFor(tenantId, row.input);
    if (fresh.total < 0) throw AppError.conflict('Deductions are more than the settlement. Adjust them first.');
    if (fresh.total !== row.total) {
      await prisma.finalSettlement.updateMany({ where: { id, tenantId, status: 'DRAFT' }, data: { breakdown: fresh.breakdown as never, total: fresh.total } });
      throw AppError.conflict('The figures changed since this draft was saved. They have been updated; review and approve again.');
    }
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.finalSettlement.updateMany({ where: { id, tenantId, status: 'DRAFT' }, data: { status: 'APPROVED', approvedAt: new Date(), approvedBy: requireUser(req).userId, breakdown: fresh.breakdown as never } });
      if (claimed.count === 0) throw AppError.conflict('Only a draft settlement can be approved');
      for (const l of fresh.breakdown.lines) {
        if (!l.loanId) continue;
        const ok = await tx.employeeLoan.updateMany({ where: { id: l.loanId, balance: { gte: l.amount - 0.001 } }, data: { balance: { decrement: l.amount } } });
        if (ok.count === 0) throw AppError.conflict('A loan changed. Review and approve again.');
        await tx.loanRepayment.create({ data: { tenantId, loanId: l.loanId, amount: l.amount, source: 'SETTLEMENT', settlementId: id } });
        await settleLoanBalance(tx, l.loanId);
      }
      await tx.employee.update({ where: { id: row.employeeId }, data: { leavingDate: row.lastWorkingDay, employmentStatus: 'TERMINATED' } });
    });
    await writeAudit(req, { action: 'approve', resourceType: 'final_settlement', resourceId: id, after: { total: row.total } });
    reply.send({ data: { id, status: 'APPROVED' } });
  });

  app.post('/payroll/settlements/:id/pay', async (req, reply) => {
    requirePermission('payroll.approve')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const { paidAt } = z.object({ paidAt: isoDate }).parse(req.body);
    const changed = await prisma.finalSettlement.updateMany({ where: { id, tenantId, status: 'APPROVED' }, data: { status: 'PAID', paidAt: toDate(paidAt) } });
    if (changed.count === 0) throw AppError.conflict('Approve the settlement before recording payment');
    await writeAudit(req, { action: 'record_payment', resourceType: 'final_settlement', resourceId: id, after: { paidAt } });
    reply.send({ data: { id, status: 'PAID' } });
  });

  app.delete('/payroll/settlements/:id', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const removed = await prisma.finalSettlement.deleteMany({ where: { id, tenantId, status: 'DRAFT' } });
    if (removed.count === 0) throw AppError.conflict('Only a draft settlement can be deleted');
    await writeAudit(req, { action: 'delete', resourceType: 'final_settlement', resourceId: id });
    reply.code(204).send();
  });

  // ---------- HR documents ----------
  const HR_READ = ['employee.write', 'employee.salary.read'];
  app.get('/hr/documents', async (req, reply) => {
    requireAny(req, HR_READ);
    const tenantId = requireTenantOfUser(req);
    const items = await prisma.employeeHrRecord.findMany({
      where: { tenantId, employee: { employmentStatus: { not: 'TERMINATED' } } },
      include: { employee: { select: EMPLOYEE } },
      orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }],
    });
    reply.send({ data: { today: uaeNow().date, items } });
  });

  const hrData = (b: z.infer<typeof hrRecordSchema>) => {
    if (b.issueDate && b.expiryDate && b.expiryDate < b.issueDate) throw AppError.validation('The expiry date is before the issue date');
    return { employeeId: b.employeeId, type: b.type, number: b.number || null, note: b.note || null, issueDate: b.issueDate ? toDate(b.issueDate) : null, expiryDate: b.expiryDate ? toDate(b.expiryDate) : null };
  };
  app.post('/hr/documents', async (req, reply) => {
    requirePermission('employee.write')(req);
    const tenantId = requireTenantOfUser(req);
    const data = hrData(hrRecordSchema.parse(req.body));
    await employeeOf(tenantId, data.employeeId);
    const row = await prisma.employeeHrRecord.create({ data: { ...data, tenantId } });
    await writeAudit(req, { action: 'create', resourceType: 'hr_document', resourceId: row.id, after: { type: row.type } });
    reply.code(201).send({ data: row });
  });

  app.put('/hr/documents/:id', async (req, reply) => {
    requirePermission('employee.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const data = hrData(hrRecordSchema.parse(req.body));
    await employeeOf(tenantId, data.employeeId);
    const changed = await prisma.employeeHrRecord.updateMany({ where: { id, tenantId }, data });
    if (changed.count === 0) throw AppError.notFound('Document not found');
    await writeAudit(req, { action: 'update', resourceType: 'hr_document', resourceId: id, after: { type: data.type } });
    reply.send({ data: { id } });
  });

  app.delete('/hr/documents/:id', async (req, reply) => {
    requirePermission('employee.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const removed = await prisma.employeeHrRecord.deleteMany({ where: { id, tenantId } });
    if (removed.count === 0) throw AppError.notFound('Document not found');
    await writeAudit(req, { action: 'delete', resourceType: 'hr_document', resourceId: id });
    reply.code(204).send();
  });

  // ---------- Employee self-service ----------
  app.get('/me/pay', async (req, reply) => {
    requirePermission('payslip.read')(req);
    const tenantId = requireTenantOfUser(req);
    const employee = await ownEmployee(req);
    if (!employee) {
      reply.send({ data: { employee: null, payslips: [], loans: [], expenses: [], documents: [] } });
      return;
    }
    const where = { tenantId, employeeId: employee.id };
    const [paid, slips, loans, expenses, documents] = await Promise.all([
      // Payslips appear once the salary has been paid.
      prisma.payrollItem.findMany({ where: { ...where, paidAt: { not: null }, skipped: false }, select: { runId: true, paidAt: true } }),
      prisma.payslip.findMany({ where, include: { period: true }, orderBy: { period: { startDate: 'desc' } } }),
      prisma.employeeLoan.findMany({ where, orderBy: { createdAt: 'desc' }, select: { id: true, type: true, amount: true, balance: true, installment: true, status: true } }),
      prisma.expenseClaim.findMany({ where, orderBy: { createdAt: 'desc' }, select: { id: true, title: true, amount: true, expenseDate: true, status: true } }),
      prisma.employeeHrRecord.findMany({ where, orderBy: { expiryDate: 'asc' }, select: { id: true, type: true, expiryDate: true } }),
    ]);
    const paidOn = new Map(paid.map((p) => [p.runId, p.paidAt]));
    reply.send({
      data: {
        employee: { firstName: employee.firstName, lastName: employee.lastName, employeeNumber: employee.employeeNumber },
        payslips: slips.filter((s) => paidOn.has(s.runId)).map((s) => ({ id: s.id, month: toIso(s.period.startDate).slice(0, 7), net: s.net, paidAt: paidOn.get(s.runId) })),
        loans,
        expenses,
        documents,
      },
    });
  });

  app.post('/me/expenses', async (req, reply) => {
    requirePermission('payslip.read')(req);
    const tenantId = requireTenantOfUser(req);
    const employee = await ownEmployee(req);
    if (!employee) throw AppError.conflict('Your login isn’t linked to an employee');
    const body = expenseSchema.parse(req.body);
    const claim = await prisma.expenseClaim.create({ data: { ...body, tenantId, employeeId: employee.id, amount: money(body.amount), expenseDate: toDate(body.expenseDate), submittedBy: requireUser(req).userId } });
    await writeAudit(req, { action: 'create', resourceType: 'expense_claim', resourceId: claim.id, after: { amount: claim.amount } });
    reply.code(201).send({ data: { id: claim.id } });
  });

  /** One payslip: payroll staff can open any, employees only their own once paid. */
  app.get('/payroll/payslips/:id', async (req, reply) => {
    requireAny(req, ['payroll.read', 'payslip.read']);
    const tenantId = requireTenantOfUser(req);
    const user = requireUser(req);
    const slip = await prisma.payslip.findFirst({ where: { id: parseId(req), tenantId }, include: { period: true } });
    if (!slip) throw AppError.notFound('Payslip not found');
    const item = await prisma.payrollItem.findFirst({ where: { runId: slip.runId, employeeId: slip.employeeId, tenantId }, include: { employee: { select: { ...EMPLOYEE, userId: true, payProfile: { select: { bankName: true, iban: true } } } } } });
    if (!item) throw AppError.notFound('Payslip not found');
    if (!user.perms.includes('payroll.read') && (item.employee.userId !== user.userId || !item.paidAt)) throw AppError.notFound('Payslip not found');
    const [settings, tenant] = await Promise.all([loadPayrollSettings(tenantId), prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } })]);
    const { payProfile, userId: _userId, ...employee } = item.employee;
    void _userId;
    reply.send({
      data: {
        id: slip.id,
        company: settings.companyName || tenant?.name || '',
        month: toIso(slip.period.startDate).slice(0, 7),
        period: { start: toIso(slip.period.startDate), end: toIso(slip.period.endDate) },
        employee,
        snapshot: item.snapshot,
        days: item.attendanceSummary,
        bank: { name: payProfile?.bankName ?? null, last4: payProfile?.iban?.slice(-4) ?? null },
        lines: linesOf(slip.components),
        gross: slip.gross,
        deductions: money(slip.gross - slip.net),
        net: slip.net,
        paidAt: item.paidAt,
      },
    });
  });

  app.get('/payroll/runs/:id/payslips', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const slips = await prisma.payslip.findMany({ where: { tenantId, runId: parseId(req) }, select: { id: true, employeeId: true } });
    reply.send({ data: slips });
  });
}
