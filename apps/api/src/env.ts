import 'dotenv/config';

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

/** Values printed in the public repository; anyone could sign their own access tokens with them. */
export const PUBLISHED_SECRETS = ['dev-secret-change-me', 'change-me-in-production'];

function jwtSecret(): string {
  const value = required('JWT_SECRET', process.env.NODE_ENV === 'production' ? undefined : 'dev-secret-change-me');
  if (process.env.NODE_ENV === 'production' && PUBLISHED_SECRETS.includes(value)) {
    throw new Error('JWT_SECRET is still the example value. Set a long random one.');
  }
  return value;
}

export const env = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: jwtSecret(),
  jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
  jwtRefreshTtlDays: Number(process.env.JWT_REFRESH_TTL_DAYS ?? 30),
  resendApiKey: process.env.RESEND_API_KEY,
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID,
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN,
  appBaseUrl: process.env.APP_BASE_URL ?? 'http://localhost:3000',
  ttSmartClientId: process.env.TTSMART_CLIENT_ID,
  ttSmartClientSecret: process.env.TTSMART_CLIENT_SECRET,
  ttSmartUsername: process.env.TTSMART_USERNAME,
  ttSmartPassword: process.env.TTSMART_PASSWORD,
  ttSmartAccessToken: process.env.TTSMART_ACCESS_TOKEN,
  ttSmartApiBase: process.env.TTSMART_API_BASE,
  zkConnectorBaseUrl: process.env.ZK_CONNECTOR_BASE_URL,
  zkConnectorDeviceId: process.env.ZK_CONNECTOR_DEVICE_ID,
  biometricKey: process.env.BIOMETRIC_ENCRYPTION_KEY || undefined,
  zkConnectorSyncIntervalMs: Number(process.env.ZK_CONNECTOR_SYNC_INTERVAL_MS ?? 30000),
};