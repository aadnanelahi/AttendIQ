'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { signOut } from '@/lib/api';
import { locales, type Locale } from '@/lib/i18n';
import { useI18n } from '@/lib/i18n-client';

const MOBILE_NAV_KEYS = [
  ['dashboard', '/dashboard'],
  ['employees', '/employees'],
  ['attendance', '/attendance'],
  ['devices', '/devices'],
  ['payroll', '/payroll'],
  ['documents', '/documents'],
  ['myPay', '/my-pay'],
] as const;

export function Topbar(): React.JSX.Element {
  const { t, locale, setLocale } = useI18n();
  const router = useRouter();

  async function onLogout(): Promise<void> {
    await signOut();
    router.replace('/login');
    router.refresh();
  }

  return (
    <header className="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-4">
      <div className="flex min-w-0 items-center gap-3 overflow-x-auto whitespace-nowrap pe-3 lg:hidden">
        {MOBILE_NAV_KEYS.map(([key, href]) => (
          <Link key={href} href={href} className="text-sm font-medium text-brand-700">
            {t(`nav.${key}`)}
          </Link>
        ))}
      </div>
      <span className="hidden text-sm font-semibold text-slate-700 lg:block">
        {t('common.appName')}
      </span>
      <div className="ms-auto flex shrink-0 items-center gap-3">
        <select
          aria-label={t('common.locale')}
          className="rounded-lg border border-slate-300 px-2 py-1 text-sm"
          value={locale}
          onChange={(e) => setLocale(e.target.value as Locale)}
        >
          {locales.map((l) => (
            <option key={l} value={l}>
              {l === 'ar' ? 'العربية' : 'English'}
            </option>
          ))}
        </select>
        <Link href="/account" className="hidden text-sm font-medium text-slate-700 hover:underline sm:block">
          {t('account.title')}
        </Link>
        <button onClick={() => void onLogout()} className="btn-ghost">
          {t('common.logout')}
        </button>
      </div>
    </header>
  );
}