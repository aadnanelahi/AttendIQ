import 'dotenv/config';
import { argon2id, hash } from 'argon2';
import { randomBytes } from 'node:crypto';
import { DEFAULT_ROLE_PERMISSIONS, PUBLISHED_DEFAULT_PASSWORD, ROLES } from '@attendiq/shared';
import { prisma } from '../src/index.js';

async function upsertRole(tenantId: string | null, code: string, name: string, permissions: string[]): Promise<{ id: string }> {
  const existing = await prisma.role.findFirst({ where: { tenantId, code } });
  if (existing) return existing;
  return prisma.role.create({
    data: { tenantId, code, name, isSystem: true, permissions },
  });
}

async function main() {
  const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@attendiq.local';
  // The default password is in the public README, so it is used for local development only.
  // On Vercel a new account gets SEED_ADMIN_PASSWORD, or a random one shown once in the build log.
  const hosted = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || (hosted ? randomBytes(12).toString('base64url') : PUBLISHED_DEFAULT_PASSWORD);
  const isNewInstall = (await prisma.user.count({ where: { email: { in: [adminEmail, 'admin@demo.local'] } } })) === 0;
  const passwordHash = await hash(adminPassword, { type: argon2id });

  // Platform super admin (no tenant).
  const platformAdmin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: { email: adminEmail, passwordHash, name: 'Platform Super Admin' },
  });
  await prisma.userRole.deleteMany({ where: { userId: platformAdmin.id } });
  const platformRole = await upsertRole(
    null,
    'PLATFORM_SUPER_ADMIN',
    'Platform Super Admin',
    DEFAULT_ROLE_PERMISSIONS.PLATFORM_SUPER_ADMIN,
  );
  await prisma.userRole.create({
    data: { userId: platformAdmin.id, roleId: platformRole.id },
  });

  // Demo tenant.
  const slug = process.env.SEED_TENANT_SLUG ?? 'demo';
  const tenant = await prisma.tenant.upsert({
    where: { slug },
    update: {},
    create: { name: 'Demo Organization', slug, locale: 'en', timezone: 'UTC' },
  });

  for (const roleCode of ROLES.filter((r) => r !== 'PLATFORM_SUPER_ADMIN')) {
    await upsertRole(
      tenant.id,
      roleCode,
      roleCode.replaceAll('_', ' '),
      DEFAULT_ROLE_PERMISSIONS[roleCode],
    );
  }

  const tenantAdmin = await prisma.user.upsert({
    where: { email: 'admin@demo.local' },
    update: { tenantId: tenant.id },
    create: {
      tenantId: tenant.id,
      email: 'admin@demo.local',
      passwordHash,
      name: 'Demo Admin',
    },
  });
  await prisma.userRole.deleteMany({ where: { userId: tenantAdmin.id } });
  const tenantAdminRole = await prisma.role.findFirstOrThrow({
    where: { tenantId: tenant.id, code: 'TENANT_ADMIN' },
  });
  await prisma.userRole.create({
    data: { userId: tenantAdmin.id, roleId: tenantAdminRole.id },
  });

  const existingOrg = await prisma.organization.findFirst({
    where: { tenantId: tenant.id },
  });
  if (!existingOrg) {
    await prisma.organization.create({
      data: { tenantId: tenant.id, name: 'Demo Org' },
    });
  }

  console.log('Seed complete.');
  console.log(`  Platform admin: ${adminEmail}`);
  console.log(`  Tenant admin:   admin@demo.local`);
  if (isNewInstall && !process.env.SEED_ADMIN_PASSWORD) console.log(`  Password:       ${adminPassword}  (change it after signing in)`);
  else console.log('  Password:       unchanged, or SEED_ADMIN_PASSWORD for new accounts');
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});