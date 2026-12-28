'use client';

import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Overview } from '@/components/payroll/Overview';
import { PayRunView } from '@/components/payroll/PayRunView';
import { PayRuns } from '@/components/payroll/PayRuns';
import { Salaries } from '@/components/payroll/Salaries';
import { Loans } from '@/components/payroll/Loans';
import { Expenses } from '@/components/payroll/Expenses';
import { Settlements } from '@/components/payroll/Settlements';
import { PayrollSettingsForm } from '@/components/payroll/PayrollSettingsForm';
import { useI18n } from '@/lib/i18n-client';
import { PAYROLL_TABS as TABS, usePay, type PayrollTab } from '@/lib/pay';

interface Place {
  tab: PayrollTab;
  run?: string;
}

function readPlace(): Place {
  const q = new URLSearchParams(window.location.search);
  const tab = q.get('tab') as PayrollTab | null;
  return { tab: tab && TABS.includes(tab) ? tab : 'overview', run: q.get('run') ?? undefined };
}

export default function PayrollPage(): React.JSX.Element {
  const { t } = useI18n();
  const { p } = usePay();
  const [place, setPlace] = useState<Place>({ tab: 'overview' });

  // The tab and open pay run live in the address, so refresh and Back keep your place.
  useEffect(() => {
    const sync = (): void => setPlace(readPlace());
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const go = useCallback((tab: PayrollTab, run?: string) => {
    const q = new URLSearchParams({ tab, ...(run ? { run } : {}) });
    window.history.pushState(null, '', `/payroll?${q.toString()}`);
    setPlace({ tab, run });
    window.scrollTo({ top: 0 });
  }, []);

  return (
    <div>
      <PageHeader title={t('payroll.title')} />
      <nav className="-mt-2 mb-6 flex gap-5 overflow-x-auto border-b border-slate-200" aria-label={t('payroll.title')}>
        {TABS.map((tab) => (
          <button
            key={tab}
            aria-current={place.tab === tab ? 'page' : undefined}
            onClick={() => go(tab)}
            className={`-mb-px whitespace-nowrap border-b-2 pb-2.5 pt-1 text-sm font-medium transition ${place.tab === tab ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
          >
            {p(`tabs.${tab}`)}
          </button>
        ))}
      </nav>
      {place.tab === 'overview' ? <Overview go={go} /> : null}
      {place.tab === 'runs' && place.run ? <PayRunView key={place.run} id={place.run} go={go} /> : null}
      {place.tab === 'runs' && !place.run ? <PayRuns go={go} /> : null}
      {place.tab === 'salaries' ? <Salaries /> : null}
      {place.tab === 'loans' ? <Loans /> : null}
      {place.tab === 'expenses' ? <Expenses /> : null}
      {place.tab === 'settlements' ? <Settlements /> : null}
      {place.tab === 'settings' ? <PayrollSettingsForm /> : null}
    </div>
  );
}
