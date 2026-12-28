'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { PasswordForm } from '@/components/PasswordForm';
import { api, setTokens, ApiError } from '@/lib/api';
import { useI18n } from '@/lib/i18n-client';

interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  mustChangePassword?: boolean;
  user: { id: string; email: string; name: string };
}

export default function LoginPage(): React.JSX.Element {
  const { t } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [changeToken, setChangeToken] = useState<string | null>(null);

  async function onSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<LoginResponse>('/auth/login', { method: 'POST', body: { email, password } });
      if (res.mustChangePassword) {
        setChangeToken(res.accessToken);
        return;
      }
      setTokens(res.accessToken, res.refreshToken);
      // Only follow paths on this site; "next" comes from the address and could point elsewhere.
      const next = searchParams.get('next') ?? '';
      router.replace(/^\/(?![/\\])/.test(next) ? next : '/dashboard');
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-brand-900 via-brand-700 to-brand-500 p-6">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <h1 className="text-3xl font-bold text-white">{t('common.appName')}</h1>
          <p className="mt-1 text-sm text-brand-100">{t('login.title')}</p>
        </div>
        {changeToken ? (
          <div className="card">
            <p className="mb-4 text-sm text-slate-700">{t('account.mustChange')}</p>
            <PasswordForm
              token={changeToken}
              current={password}
              onDone={() => {
                setChangeToken(null);
                setPassword('');
                setDone(true);
              }}
            />
          </div>
        ) : (
        <form onSubmit={onSubmit} className="card space-y-4">
          {done ? <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{t('account.done')}</p> : null}
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">{t('login.email')}</label>
            <input
              type="email"
              className="input"
              dir="ltr"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">{t('login.password')}</label>
            <input
              type="password"
              className="input"
              dir="ltr"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          {error ? (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
          ) : null}
          <button type="submit" disabled={busy} className="btn-primary w-full">
            {busy ? t('common.loading') : t('login.submit')}
          </button>
        </form>
        )}
      </div>
    </main>
  );
}
