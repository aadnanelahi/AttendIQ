import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError, createUserSchema, employeeSalarySchema, employeeSchema } from '@attendiq/shared';
import { prisma, Prisma } from '../lib/db.js';
import { hashPassword } from '../lib/hashing.js';
import { writeAudit } from '../plugins/audit.js';
import { ownRecordsOnly, requirePermission, requireTenantOfUser } from '../plugins/auth.js';
import { parseId, parseListQuery, takeSkip } from '../lib/http.js';

const EMPLOYEE_INCLUDE = {
  department: true,
  branch: true,
  location: true,
  manager: { select: { id: true, firstName: true, lastName: true, employeeNumber: true } },
  user: { select: { id: true, email: true, isActive: true } },
} as const;

function isoDateToDate(value?: string): Date | undefined {
  return value ? new Date(`${value}T00:00:00.000Z`) : undefined;
}

// On update, these links may be sent as null to clear them.
const employeeUpdateSchema = employeeSchema.partial().extend({
  departmentId: z.string().min(1).nullable().optional(),
  branchId: z.string().min(1).nullable().optional(),
  locationId: z.string().min(1).nullable().optional(),
  managerId: z.string().min(1).nullable().optional(),
});

/** Ensures linked branch / department / location / manager belong to the same tenant. */
async function assertEmployeeRefs(
  tenantId: string,
  refs: { branchId?: string | null; departmentId?: string | null; locationId?: string | null; managerId?: string | null },
): Promise<void> {
  const checks: [keyof typeof refs, string | null | undefined, () => Promise<{ tenantId: string } | null>][] = [
    ['branchId', refs.branchId, () => prisma.branch.findUnique({ where: { id: refs.branchId! }, select: { tenantId: true } })],
    ['departmentId', refs.departmentId, () => prisma.department.findUnique({ where: { id: refs.departmentId! }, select: { tenantId: true } })],
    ['locationId', refs.locationId, () => prisma.location.findUnique({ where: { id: refs.locationId! }, select: { tenantId: true } })],
    ['managerId', refs.managerId, () => prisma.employee.findUnique({ where: { id: refs.managerId! }, select: { tenantId: true } })],
  ];
  for (const [field, value, load] of checks) {
    if (!value) continue;
    const row = await load();
    if (!row || row.tenantId !== tenantId) throw AppError.validation(`Invalid ${field}`, { [field]: 'Not found' });
  }
}

export function registerEmployeeRoutes(app: FastifyInstance): void {
  app.get('/employees', async (req, reply) => {
    requirePermission('employee.read')(req);
    const tenantId = requireTenantOfUser(req);
    const q = parseListQuery(req.query);
    const own = await ownRecordsOnly(req);
    const where: Prisma.EmployeeWhereInput = { tenantId, ...(own !== null ? { id: own } : {}) };
    if (q.q) {
      where.OR = [
        { employeeNumber: { contains: q.q, mode: 'insensitive' } },
        { firstName: { contains: q.q, mode: 'insensitive' } },
        { lastName: { contains: q.q, mode: 'insensitive' } },
      ];
    }
    if (q.from || q.to) {
      where.joiningDate = {};
      if (q.from) where.joiningDate.gte = new Date(`${q.from}T00:00:00.000Z`);
      if (q.to) where.joiningDate.lte = new Date(`${q.to}T23:59:59.999Z`);
    }
    const [items, total] = await Promise.all([
      prisma.employee.findMany({ where, include: EMPLOYEE_INCLUDE, ...takeSkip(q), orderBy: { updatedAt: 'desc' } }),
      prisma.employee.count({ where }),
    ]);
    reply.send({ data: { items, page: q.page, pageSize: q.pageSize, total } });
  });

  app.get('/employees/:id', async (req, reply) => {
    requirePermission('employee.read')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const own = await ownRecordsOnly(req);
    const employee = await prisma.employee.findUnique({ where: { id }, include: EMPLOYEE_INCLUDE });
    if (!employee || employee.tenantId !== tenantId || (own !== null && own !== id)) throw AppError.notFound('Employee not found');
    reply.send({ data: employee });
  });

  app.post('/employees', async (req, reply) => {
    requirePermission('employee.write')(req);
    const tenantId = requireTenantOfUser(req);
    const body = employeeSchema.parse(req.body);
    await assertEmployeeRefs(tenantId, body);
    const { joiningDate, leavingDate, birthDate, ...rest } = body;
    const data = {
      tenantId,
      ...rest,
      birthDate: isoDateToDate(birthDate),
      joiningDate: isoDateToDate(joiningDate),
      leavingDate: isoDateToDate(leavingDate),
    };
    const employee = await prisma.employee.create({ data: data as never });
    await writeAudit(req, { action: 'create', resourceType: 'employee', resourceId: employee.id, after: { employeeNumber: employee.employeeNumber } });
    reply.code(201).send({ data: employee });
  });

  app.put('/employees/:id', async (req, reply) => {
    requirePermission('employee.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const existing = await prisma.employee.findFirst({ where: { id, tenantId } });
    if (!existing) throw AppError.notFound('Employee not found');
    const body = employeeUpdateSchema.parse(req.body);
    await assertEmployeeRefs(tenantId, body);
    const { joiningDate, leavingDate, birthDate, ...rest } = body;
    const data = {
      ...rest,
      ...(birthDate !== undefined && { birthDate: isoDateToDate(birthDate) }),
      ...(joiningDate !== undefined && { joiningDate: isoDateToDate(joiningDate) }),
      ...(leavingDate !== undefined && { leavingDate: isoDateToDate(leavingDate) }),
    };
    const employee = await prisma.employee.update({ where: { id }, data: data as never });
    await writeAudit(req, { action: 'update', resourceType: 'employee', resourceId: id, before: { employmentStatus: existing.employmentStatus }, after: { employmentStatus: employee.employmentStatus } });
    reply.send({ data: employee });
  });

  app.delete('/employees/:id', async (req, reply) => {
    requirePermission('employee.delete')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const existing = await prisma.employee.findFirst({ where: { id, tenantId } });
    if (!existing) throw AppError.notFound('Employee not found');
    await prisma.employee.delete({ where: { id } });
    await writeAudit(req, { action: 'delete', resourceType: 'employee', resourceId: id, before: { employeeNumber: existing.employeeNumber } });
    reply.code(204).send();
  });

  // --- Salary ---
  app.get('/employees/:id/salary', async (req, reply) => {
    requirePermission('employee.salary.read')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const employee = await prisma.employee.findFirst({ where: { id, tenantId } });
    if (!employee) throw AppError.notFound('Employee not found');
    const salary = await prisma.employeeSalary.findMany({
      where: { employeeId: id },
      include: { structure: { include: { components: true } } },
      orderBy: { effectiveFrom: 'desc' },
    });
    reply.send({ data: salary });
  });

  app.post('/employees/:id/salary', async (req, reply) => {
    requirePermission('employee.salary.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const employee = await prisma.employee.findFirst({ where: { id, tenantId } });
    if (!employee) throw AppError.notFound('Employee not found');
    const body = employeeSalarySchema.parse({ ...(req.body as object), employeeId: id });
    const salary = await prisma.$transaction(async (tx) => {
      await tx.employeeSalary.updateMany({ where: { employeeId: id, active: true }, data: { active: false } });
      return tx.employeeSalary.create({
        data: {
          tenantId,
          employeeId: id,
          effectiveFrom: body.effectiveFrom ? new Date(`${body.effectiveFrom}T00:00:00.000Z`) : new Date(),
          components: body.components as never,
          currency: body.currency,
        },
      });
    });
    await writeAudit(req, { action: 'update_salary', resourceType: 'employee_salary', resourceId: salary.id, after: { components: salary.components } });
    reply.code(201).send({ data: salary });
  });

  // --- Biometrics (metadata only; templates are never exposed) ---
  app.get('/employees/:id/biometrics', async (req, reply) => {
    requirePermission('employee.read')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const employee = await prisma.employee.findFirst({ where: { id, tenantId } });
    const own = await ownRecordsOnly(req);
    if (!employee || (own !== null && own !== id)) throw AppError.notFound('Employee not found');
    const biometrics = await prisma.biometricIdentifier.findMany({
      where: { employeeId: id },
      select: { id: true, type: true, enrolledAt: true, deviceId: true, fingerIndex: true, format: true, updatedAt: true },
      orderBy: [{ type: 'asc' }, { fingerIndex: 'asc' }],
    });
    reply.send({ data: biometrics });
  });

  // --- Login user for an employee ---
  app.post('/employees/:id/user', async (req, reply) => {
    requirePermission('user.write')(req);
    const tenantId = requireTenantOfUser(req);
    const id = parseId(req);
    const employee = await prisma.employee.findFirst({ where: { id, tenantId } });
    if (!employee) throw AppError.notFound('Employee not found');
    const body = createUserSchema.parse({ ...(req.body as object), employeeId: id, tenantId: undefined });
    const role = await prisma.role.findFirst({ where: { tenantId, code: body.role } });
    if (!role || role.code === 'PLATFORM_SUPER_ADMIN') throw AppError.validation(`Unknown role ${body.role}`);
    if (!body.password) throw AppError.validation('Set a starting password', { password: 'Required' });
    const passwordHash = await hashPassword(body.password);
    const user = await prisma.user.create({
      data: {
        tenantId,
        email: body.email.toLowerCase(),
        passwordHash,
        name: body.name,
        employee: { connect: { id } },
      },
    });
    await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
    await writeAudit(req, { action: 'create', resourceType: 'user', resourceId: user.id, after: { email: user.email, role: role.code } });
    reply.code(201).send({ data: { id: user.id, email: user.email, name: user.name, role: role.code } });
  });
}