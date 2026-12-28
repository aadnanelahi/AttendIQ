import { afterEach, describe, expect, it, vi } from 'vitest';

async function withSecret(secret: string) {
  vi.resetModules();
  vi.stubEnv('DATABASE_URL', 'postgresql://unused');
  vi.stubEnv('BIOMETRIC_ENCRYPTION_KEY', '');
  vi.stubEnv('JWT_SECRET', secret);
  return import('./biometric-crypto.js');
}

describe('biometric template encryption', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('still reads templates saved with an example secret after a real one is set', async () => {
    for (const old of ['dev-secret-change-me', 'change-me-in-production']) {
      const stored = (await withSecret(old)).encryptTemplate('finger');
      const now = await withSecret('a-real-long-random-secret');
      expect(now.decryptTemplate(stored)).toBe('finger');
      expect(now.encryptTemplate('finger').split(':')[1]).not.toBe(stored.split(':')[1]);
    }
  });

  it('refuses templates saved with an unknown key', async () => {
    const stored = (await withSecret('first-secret')).encryptTemplate('finger');
    const other = await withSecret('second-secret');
    expect(() => other.decryptTemplate(stored)).toThrow(/different key/);
  });
});
