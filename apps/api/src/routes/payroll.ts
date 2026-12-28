import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError, payrollPeriodSchema, salaryComponentSchema } from '@attendiq/shared';
import { PAY_RUN_ENGINE_VERSION, monthRange } from '@attendiq/core';
import { prisma } from '../lib/db.js';
import { writeAudit } from '../plugins/audit.js';
import { requirePermission, requireTenantOfUser, requireUser } from '../plugins/auth.js';
import { parseId, parseListQuery, takeSkip } from '../lib/http.js';
import { calculateRun } from '../modules/payroll-run.js';

const structureSchema = z.object({
  name: z.string().min(1).max(255),
  currency: z.string().length(3).default('AED'),
  components: z.array(salaryComponentSchema).default([]),
});

const adjustmentSchema = z.object({
  employeeId: z.string().min(1),
  amount: z.coerce.number().positive().max(10_000_000),
  type: z.enum(['EARNING', 'DEDUCTION']),
  note: z.string().max(2000).optional(),
});

function toCsv(rows: (string | number)[][]): string {
  return rows.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
}

export function registerPayrollRoutes(app: FastifyInstance): void {
  // --- Salary structures ---
  app.get('/payroll/structures', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const structures = await prisma.salaryStructure.findMany({
      where: { tenantId },
      include: { components: true },
      orderBy: { createdAt: 'desc' },
    });
    reply.send({ data: structures });
  });

  app.post('/payroll/structures', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const body = structureSchema.parse(req.body);
    const structure = await prisma.salaryStructure.create({
      data: {
        tenantId,
        name: body.name,
        currency: body.currency,
        components: {
          create: body.components.map((c) => ({ ...c, tenantId })),
        },
      },
      include: { components: true },
    });
    await writeAudit(req, { action: 'create', resourceType: 'salary_structure', resourceId: structure.id });
    reply.code(201).send({ data: structure });
  });

  app.put('/payroll/structures/:id', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const existing = await prisma.salaryStructure.findFirst({ where: { id, tenantId } });
    if (!existing) throw AppError.notFound('Salary structure not found');
    const body = z.object({ name: z.string().min(1).max(255).optional(), currency: z.string().length(3).optional() }).parse(req.body);
    const updated = await prisma.salaryStructure.update({ where: { id }, data: body, include: { components: true } });
    await writeAudit(req, { action: 'update', resourceType: 'salary_structure', resourceId: id });
    reply.send({ data: updated });
  });

  app.delete('/payroll/structures/:id', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const existing = await prisma.salaryStructure.findFirst({ where: { id, tenantId } });
    if (!existing) throw AppError.notFound('Salary structure not found');
    await prisma.salaryStructure.delete({ where: { id } });
    await writeAudit(req, { action: 'delete', resourceType: 'salary_structure', resourceId: id });
    reply.code(204).send();
  });

  // --- Salary components ---
  app.get('/payroll/components', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const components = await prisma.salaryComponent.findMany({ where: { tenantId }, orderBy: { code: 'asc' } });
    reply.send({ data: components });
  });

  const componentCreate = salaryComponentSchema.extend({ structureId: z.string().optional() });
  app.post('/payroll/components', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const body = componentCreate.parse(req.body);
    if (body.structureId && !(await prisma.salaryStructure.findFirst({ where: { id: body.structureId, tenantId } }))) throw AppError.notFound('Salary structure not found');
    const row = await prisma.salaryComponent.create({ data: { ...body, code: body.code.trim().toUpperCase(), tenantId } });
    await writeAudit(req, { action: 'create', resourceType: 'salary_component', resourceId: row.id });
    reply.code(201).send({ data: row });
  });

  app.delete('/payroll/components/:id', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const existing = await prisma.salaryComponent.findFirst({ where: { id, tenantId } });
    if (!existing) throw AppError.notFound('Salary component not found');
    // Salaries point at components by id; deleting one in use would silently cut people's pay.
    const salaries = await prisma.employeeSalary.findMany({ where: { tenantId }, select: { components: true } });
    const inUse = salaries.some((s) => Array.isArray(s.components) && (s.components as { componentId?: string }[]).some((c) => c.componentId === id));
    if (inUse) throw AppError.conflict('This salary part is used in employee salaries and can’t be deleted');
    await prisma.salaryComponent.delete({ where: { id } });
    await writeAudit(req, { action: 'delete', resourceType: 'salary_component', resourceId: id });
    reply.code(204).send();
  });

  // --- Payroll periods ---
  app.get('/payroll/periods', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const q = parseListQuery(req.query);
    const [items, total] = await Promise.all([
      prisma.payrollPeriod.findMany({ where: { tenantId }, ...takeSkip(q), orderBy: { startDate: 'desc' } }),
      prisma.payrollPeriod.count({ where: { tenantId } }),
    ]);
    reply.send({ data: { items, page: q.page, pageSize: q.pageSize, total } });
  });

  app.post('/payroll/periods', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const body = payrollPeriodSchema.parse(req.body);
    const period = await prisma.payrollPeriod.create({
      data: {
        tenantId,
        name: body.name ?? `${body.startDate}..${body.endDate}`,
        startDate: new Date(`${body.startDate}T00:00:00.000Z`),
        endDate: new Date(`${body.endDate}T23:59:59.999Z`),
        currency: body.currency,
      },
    });
    await writeAudit(req, { action: 'create', resourceType: 'payroll_period', resourceId: period.id });
    reply.code(201).send({ data: period });
  });

  app.post('/payroll/periods/:id/lock', async (req, reply) => {
    requirePermission('payroll.lock')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const existing = await prisma.payrollPeriod.findFirst({ where: { id, tenantId } });
    if (!existing) throw AppError.notFound('Payroll period not found');
    const updated = await prisma.payrollPeriod.update({ where: { id }, data: { status: 'CLOSED' } });
    await writeAudit(req, { action: 'lock', resourceType: 'payroll_period', resourceId: id });
    reply.send({ data: updated });
  });

  // --- Payroll run ---
  app.get('/payroll/runs', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const runs = await prisma.payrollRun.findMany({
      where: { tenantId },
      include: { period: true, _count: { select: { items: true } } },
      orderBy: { startedAt: 'desc' },
    });
    reply.send({ data: runs });
  });

  app.get('/payroll/runs/:id', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const run = await prisma.payrollRun.findFirst({
      where: { id, tenantId },
      include: {
        period: true,
        items: { include: { employee: { select: { id: true, employeeNumber: true, firstName: true, lastName: true } } } },
        adjustments: true,
        payslips: true,
      },
    });
    if (!run) throw AppError.notFound('Payroll run not found');
    reply.send({ data: run });
  });

  /** Starts a draft pay run for a month ({ month: 'YYYY-MM' }) or an existing period ({ periodId }). */
  app.post('/payroll/runs', async (req, reply) => {
    requirePermission('payroll.run')(req);
    const tenantId = requireTenantOfUser(req);
    const user = requireUser(req);
    const body = z.object({ periodId: z.string().min(1).optional(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM').optional() }).parse(req.body ?? {});
    if (!body.periodId && !body.month) throw AppError.validation('month or periodId is required');

    const run = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`payroll-create:${tenantId}`}))`;
      let period = body.periodId ? await tx.payrollPeriod.findFirst({ where: { id: body.periodId, tenantId } }) : null;
      if (body.periodId && !period) throw AppError.notFound('Payroll period not found');
      if (!period) {
        const { start, end } = monthRange(body.month!);
        const startDate = new Date(`${start}T00:00:00.000Z`);
        const endDate = new Date(`${end}T23:59:59.999Z`);
        period =
          (await tx.payrollPeriod.findFirst({ where: { tenantId, startDate, endDate } })) ??
          (await tx.payrollPeriod.create({ data: { tenantId, name: body.month!, startDate, endDate } }));
      }
      const covered = await tx.payrollRun.findFirst({
        where: { tenantId, status: { in: ['APPROVED', 'COMPLETED'] }, period: { startDate: { lte: period.endDate }, endDate: { gte: period.startDate } } },
      });
      if (covered) throw new AppError('CONFLICT', 'This month already has an approved pay run', { details: { runId: covered.id } });
      if (period.status !== 'OPEN') throw AppError.conflict('This payroll period is closed');
      const draft = await tx.payrollRun.findFirst({ where: { tenantId, periodId: period.id, status: 'DRAFT' } });
      if (draft) throw new AppError('CONFLICT', 'There is already a draft pay run for this month', { details: { runId: draft.id } });
      return tx.payrollRun.create({ data: { tenantId, periodId: period.id, status: 'DRAFT', triggeredBy: user.userId, ruleVersion: PAY_RUN_ENGINE_VERSION } });
    });

    const { items, errors } = await calculateRun(tenantId, run.id);
    await writeAudit(req, { action: 'run', resourceType: 'payroll_run', resourceId: run.id, after: { items, errors: errors.length } });
    reply.code(201).send({ data: { run, items, payslips: 0, errors } });
  });

  // --- Run adjustments ---
  app.post('/payroll/runs/:id/adjustments', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const body = adjustmentSchema.parse(req.body);
    const run = await prisma.payrollRun.findFirst({ where: { id, tenantId } });
    if (!run) throw AppError.notFound('Payroll run not found');
    if (run.status !== 'DRAFT') throw AppError.conflict('Reopen the pay run before changing it');
    const employee = await prisma.employee.findFirst({ where: { id: body.employeeId, tenantId }, select: { id: true } });
    if (!employee) throw AppError.notFound('Employee not found');
    const row = await prisma.payrollAdjustment.create({
      data: { tenantId, runId: id, employeeId: body.employeeId, amount: body.amount, type: body.type, note: body.note },
    });
    await calculateRun(tenantId, id);
    await writeAudit(req, { action: 'create', resourceType: 'payroll_adjustment', resourceId: row.id, after: { employeeId: body.employeeId, type: body.type, amount: body.amount } });
    reply.code(201).send({ data: row });
  });

  app.delete('/payroll/runs/:id/adjustments/:adjustmentId', async (req, reply) => {
    requirePermission('payroll.write')(req);
    const tenantId = requireTenantOfUser(req);
    const { id, adjustmentId } = req.params as { id: string; adjustmentId: string };
    const run = await prisma.payrollRun.findFirst({ where: { id, tenantId } });
    if (!run) throw AppError.notFound('Payroll run not found');
    if (run.status !== 'DRAFT') throw AppError.conflict('Reopen the pay run before changing it');
    const removed = await prisma.payrollAdjustment.deleteMany({ where: { id: adjustmentId, runId: id, tenantId } });
    if (removed.count === 0) throw AppError.notFound('Adjustment not found');
    await calculateRun(tenantId, id);
    await writeAudit(req, { action: 'delete', resourceType: 'payroll_adjustment', resourceId: adjustmentId });
    reply.code(204).send();
  });

  // --- Payslips ---
  app.get('/payroll/payslips', async (req, reply) => {
    requirePermission('payroll.read')(req);
    const tenantId = requireTenantOfUser(req);
    const q = parseListQuery(req.query);
    const [items, total] = await Promise.all([
      prisma.payslip.findMany({
        where: { tenantId },
        include: { period: true },
        ...takeSkip(q),
        orderBy: { issuedAt: 'desc' },
      }),
      prisma.payslip.count({ where: { tenantId } }),
    ]);
    reply.send({ data: { items, page: q.page, pageSize: q.pageSize, total } });
  });

  // --- Export (CSV generation) ---
  app.post('/payroll/runs/:id/export', async (req, reply) => {
    requirePermission('payroll.export')(req);
    const tenantId = requireTenantOfUser(req);
    const user = requireUser(req);
    const id = parseId(req);
    const body = (req.body ?? {}) as { format?: string; country?: string };
    const run = await prisma.payrollRun.findFirst({
      where: { id, tenantId },
      include: { period: true, items: { include: { employee: { select: { employeeNumber: true, firstName: true, lastName: true } } } } },
    });
    if (!run) throw AppError.notFound('Payroll run not found');
    const rows: (string | number)[][] = [
      ['employeeNumber', 'firstName', 'lastName', 'gross', 'net'],
      ...run.items.filter((item) => !item.skipped).map((item) => [
        item.employee.employeeNumber,
        item.employee.firstName,
        item.employee.lastName,
        item.gross,
        item.net,
      ]),
    ];
    const content = toCsv(rows);
    const row = await prisma.payrollExport.create({
      data: { tenantId, runId: id, format: body.format ?? 'CSV', country: body.country, generatedBy: user.userId, status: 'GENERATED', storageKey: `csv:${Buffer.from(content).toString('base64')}` },
    });
    await writeAudit(req, { action: 'export', resourceType: 'payroll_export', resourceId: row.id, after: { format: row.format, items: run.items.length } });
    reply.code(201).send({ data: { id: row.id, format: row.format, status: row.status, items: run.items.length, csv: content } });
  });
}