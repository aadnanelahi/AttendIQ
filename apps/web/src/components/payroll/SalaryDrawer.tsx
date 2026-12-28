'use client';

import { useEffect, useState } from 'react';
import { Check, Drawer, ErrorNote, Field, StateNote } from '@/components/payroll/ui';
import { api } from '@/lib/api';
import { messageOf, nameOf, today, useLoad, usePay } from '@/lib/pay';

interface Component {
  id: string;
  code: string;
  name: string;
  type: 'EARNING' | 'DEDUCTION';
}
interface Detail {
  employee: { id: string; employeeNumber: string; firstName: string; lastName: string; joiningDate: string | null };
  profile: { paymentMethod: string; wpsPersonId: string | null; bankName: string | null; iban: string | null; routingCode: string | null; pensionScheme: string; pensionSalary: number | null; gratuityEligible: boolean; overtimeEligible: boolean; uaeResident: boolean } | null;
  current: { code: string; amount: number }[];
  history: { effectiveFrom: string; total: number }[];
}

/** Salary, bank and entitlement details for one employee. */
export function SalaryDrawer({ employeeId, onClose, onSaved }: { employeeId: string | null; onClose: () => void; onSaved: () => void }): React.JSX.Element | null {
  const { p, aed, date, line } = usePay();
  const detail = useLoad<Detail>(employeeId ? `/payroll/employees/${employeeId}` : null);
  const setup = useLoad<{ components: Component[] }>(employeeId ? '/payroll/employees' : null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [from, setFrom] = useState('');
  const [joining, setJoining] = useState('');
  const [profile, setProfile] = useState({ paymentMethod: 'WPS', wpsPersonId: '', bankName: '', iban: '', routingCode: '', pensionScheme: 'NONE', pensionSalary: '', gratuityEligible: true, overtimeEligible: true, uaeResident: true });
  const [salaryTouched, setSalaryTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const d = detail.data;
  const components = setup.data?.components;
  useEffect(() => {
    if (!d || !components) return;
    setAmounts(Object.fromEntries(components.map((c) => [c.id, String(d.current.find((x) => x.code === c.code)?.amount || '')])));
    // First salary starts on the joining date; later ones default to the 1st of this month.
    setFrom(d.history.length === 0 ? (d.employee.joiningDate ?? `${today().slice(0, 7)}-01`) : `${today().slice(0, 7)}-01`);
    setJoining(d.employee.joiningDate ?? '');
    const x = d.profile;
    setProfile({
      paymentMethod: x?.paymentMethod ?? 'WPS', wpsPersonId: x?.wpsPersonId ?? '', bankName: x?.bankName ?? '', iban: x?.iban ?? '', routingCode: x?.routingCode ?? '',
      pensionScheme: x?.pensionScheme ?? 'NONE', pensionSalary: x?.pensionSalary ? String(x.pensionSalary) : '', gratuityEligible: x?.gratuityEligible ?? true, overtimeEligible: x?.overtimeEligible ?? true, uaeResident: x?.uaeResident ?? true,
    });
    setSalaryTouched(false);
    setError('');
  }, [d, components]);

  if (!employeeId) return null;
  const set = (patch: Partial<typeof profile>): void => setProfile((prev) => ({ ...prev, ...patch }));
  const earnings = components?.filter((c) => c.type === 'EARNING') ?? [];
  const deductions = components?.filter((c) => c.type === 'DEDUCTION') ?? [];
  const total = earnings.reduce((s, c) => s + (Number(amounts[c.id]) || 0), 0);

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/payroll/employees/${employeeId}`, {
        method: 'PUT',
        body: {
          ...(joining ? { joiningDate: joining } : {}),
          profile: { ...profile, pensionSalary: profile.pensionSalary ? Number(profile.pensionSalary) : null },
          // Only write a salary record when the amounts or start date were changed.
          ...(salaryTouched && total > 0 ? { salary: { effectiveFrom: from, components: (components ?? []).map((c) => ({ componentId: c.id, amount: Number(amounts[c.id]) || 0 })) } } : {}),
        },
      });
      onSaved();
    } catch (err) {
      setError(messageOf(err, p('loadError')));
    } finally {
      setBusy(false);
    }
  }

  const amountInput = (c: Component): React.JSX.Element => (
    <label key={c.id} className="grid grid-cols-[1fr_9rem] items-center gap-3 text-sm">
      <span className="text-slate-700">{line({ componentCode: c.code, name: c.name, type: c.type, amount: 0 })}</span>
      <input className="input text-end tabular-nums" type="number" inputMode="decimal" min="0" step="0.01" value={amounts[c.id] ?? ''} onChange={(e) => { setSalaryTouched(true); setAmounts((a) => ({ ...a, [c.id]: e.target.value })); }} />
    </label>
  );

  return (
    <Drawer
      open
      title={d ? nameOf(d.employee) : '…'}
      subtitle={d?.employee.employeeNumber}
      onClose={onClose}
      footer={<button form="salary-form" className="btn-primary" disabled={busy || !d}>{p('save')}</button>}
    >
      {!d || !components ? <StateNote state={detail.state === 'ready' ? setup.state : detail.state} onRetry={() => { void detail.reload(); void setup.reload(); }} /> : (
        <form id="salary-form" className="space-y-7" onSubmit={(e) => void save(e)}>
          <ErrorNote>{error}</ErrorNote>
          <section className="space-y-3">
            <h3 className="font-semibold text-slate-900">{p('salaries.parts')}</h3>
            {earnings.map(amountInput)}
            <p className="flex justify-between border-t border-slate-200 pt-3 text-sm font-semibold text-slate-900"><span>{p('salaries.total')}</span><bdi className="tabular-nums">{aed(total)}</bdi></p>
            {deductions.length > 0 ? <div className="space-y-3 pt-2">{deductions.map(amountInput)}</div> : null}
            <Field label={p('salaries.from')} hint={p('salaries.fromHint')}><input type="date" className="input max-w-[12rem]" required value={from} onChange={(e) => { setSalaryTouched(true); setFrom(e.target.value); }} /></Field>
          </section>
          <section className="space-y-3">
            <h3 className="font-semibold text-slate-900">{p('salaries.payment')}</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={p('salaries.method')}>
                <select className="input" value={profile.paymentMethod} onChange={(e) => set({ paymentMethod: e.target.value })}>{['WPS', 'BANK', 'CASH'].map((m) => <option key={m} value={m}>{p(`method.${m}`)}</option>)}</select>
              </Field>
              {profile.paymentMethod !== 'CASH' ? <Field label={p('salaries.bank')}><input className="input" value={profile.bankName} onChange={(e) => set({ bankName: e.target.value })} /></Field> : null}
              {profile.paymentMethod !== 'CASH' ? <Field label={p('salaries.iban')} className="sm:col-span-2"><input className="input" dir="ltr" autoComplete="off" placeholder="AE00 0000 0000 0000 0000 000" value={profile.iban} onChange={(e) => set({ iban: e.target.value })} /></Field> : null}
              {profile.paymentMethod === 'WPS' ? <Field label={p('salaries.personId')}><input className="input" dir="ltr" inputMode="numeric" maxLength={14} value={profile.wpsPersonId} onChange={(e) => set({ wpsPersonId: e.target.value })} /></Field> : null}
              {profile.paymentMethod !== 'CASH' ? <Field label={p('salaries.routing')}><input className="input" dir="ltr" inputMode="numeric" maxLength={9} value={profile.routingCode} onChange={(e) => set({ routingCode: e.target.value })} /></Field> : null}
            </div>
          </section>
          <section className="space-y-3">
            <h3 className="font-semibold text-slate-900">{p('salaries.rules')}</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={p('salaries.joining')}><input type="date" className="input" value={joining} onChange={(e) => setJoining(e.target.value)} /></Field>
              <Field label={p('salaries.pension')}>
                <select className="input" value={profile.pensionScheme} onChange={(e) => set({ pensionScheme: e.target.value })}>{['NONE', 'GPSSA_1999', 'GPSSA_2023'].map((m) => <option key={m} value={m}>{p(`scheme.${m}`)}</option>)}</select>
              </Field>
              {profile.pensionScheme !== 'NONE' ? <Field label={p('salaries.pensionSalary')} hint={p('salaries.pensionSalaryHint')}><input type="number" min="0" step="0.01" className="input" value={profile.pensionSalary} onChange={(e) => set({ pensionSalary: e.target.value })} /></Field> : null}
            </div>
            <div>
              <Check label={p('salaries.overtime')} checked={profile.overtimeEligible} onChange={(overtimeEligible) => set({ overtimeEligible })} />
              {profile.pensionScheme === 'NONE' ? <Check label={p('salaries.gratuity')} checked={profile.gratuityEligible} onChange={(gratuityEligible) => set({ gratuityEligible })} /> : null}
              <Check label={p('salaries.resident')} checked={profile.uaeResident} onChange={(uaeResident) => set({ uaeResident })} />
            </div>
          </section>
          {d.history.length > 0 ? (
            <section>
              <h3 className="font-semibold text-slate-900">{p('salaries.history')}</h3>
              <ul className="mt-2 divide-y divide-slate-100 text-sm">{d.history.map((h, n) => <li key={n} className="flex justify-between py-2"><span className="text-slate-600">{date(h.effectiveFrom)}</span><bdi className="tabular-nums text-slate-900">{aed(h.total)}</bdi></li>)}</ul>
            </section>
          ) : null}
        </form>
      )}
    </Drawer>
  );
}
