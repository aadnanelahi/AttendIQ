'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '@/lib/api';
import { useI18n } from '@/lib/i18n-client';

/** Changing the password ends every session, so onDone should lead back to sign-in. */
export function PasswordForm({ token, current: known, onDone }: { token?: string; current?: string; onDone: () => void }): React.JSX.Element {
  const { t } = useI18n();
  const [current, setCurrent] = useState(known ?? '');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (next !== repeat) {
      setError(t('account.mismatch'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api('/auth/change-password', { method: 'POST', body: { currentPassword: current, newPassword: next }, headers: token ? { Authorization: `Bearer ${token}` } : undefined });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }
  const field = (label: string, value: string, set: (v: string) => void, autoComplete: string, hint?: string): React.JSX.Element => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      <input type="password" className="input" dir="ltr" required minLength={autoComplete === 'new-password' ? 8 : 1} autoComplete={autoComplete} value={value} onChange={(e) => set(e.target.value)} />
      {hint ? <span className="mt-1 block text-xs text-slate-500">{hint}</span> : null}
    </label>
  );
  return (
    <form className="space-y-4" onSubmit={(e) => void submit(e)}>
      {known === undefined ? field(t('account.current'), current, setCurrent, 'current-password') : null}
      {field(t('account.next'), next, setNext, 'new-password', t('account.hint'))}
      {field(t('account.repeat'), repeat, setRepeat, 'new-password')}
      {error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      <button type="submit" disabled={busy} className="btn-primary w-full">{t('account.save')}</button>
    </form>
  );
}
