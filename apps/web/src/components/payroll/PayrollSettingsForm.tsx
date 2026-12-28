'use client';

import { useEffect, useState } from 'react';
import { useConfirm } from '@/components/ConfirmProvider';
import { Check, ErrorNote, Field, StateNote } from '@/components/payroll/ui';
import { api } from '@/lib/api';
import { messageOf, useLoad, usePay } from '@/lib/pay';

type Values = Record<string, string | number | boolean> & { leavePay?: never };
interface Data {
  settings: Record<string, string | number | boolean | Record<string, number>>;
  components: { id: string; code: string; name: string; type: 'EARNING' | 'DEDUCTION' }[];
  leaveTypes: { id: string; name: string; isPaid: boolean }[];
}

/** A stable internal code; the name is what people see. */
const codeFor = (name: string): string =>
  `${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 24) || 'ITEM'}_${Date.now().toString(36).slice(-4).toUpperCase()}`;

export function PayrollSettingsForm(): React.JSX.Element {
  const { p, line } = usePay();
  const confirm = useConfirm();
  const { data, state, reload } = useLoad<Data>('/payroll/settings');
  const [form, setForm] = useState<Values | null>(null);
  const [leavePay, setLeavePay] = useState<Record<string, string>>({});
  const [part, setPart] = useState({ name: '', type: 'EARNING' });
  const [leaveName, setLeaveName] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data || form) return;
    const { leavePay: saved, ...rest } = data.settings;
    setForm(rest as Values);
    setLeavePay(Object.fromEntries(data.leaveTypes.map((l) => [l.id, String((saved as Record<string, number>)[l.id] ?? (l.isPaid ? 100 : 0))])));
  }, [data, form]);

  if (!data || !form) return <StateNote state={state} onRetry={() => void reload()} />;
  const set = (key: string, value: string | boolean): void => { setMessage(null); setForm((f) => ({ ...f!, [key]: value }) as Values); };
  const text = (key: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}): React.JSX.Element => <input className="input" value={String(form[key] ?? '')} onChange={(e) => set(key, e.target.value)} {...props} />;
  const select = (key: string, options: string[]): React.JSX.Element => <select className="input" value={String(form[key])} onChange={(e) => set(key, e.target.value)}>{options.map((o) => <option key={o} value={o}>{p(`settings.${o}`)}</option>)}</select>;
  const check = (key: string): React.JSX.Element => <Check label={p(`settings.${key === 'wpsIncludeEvp' ? 'evp' : key === 'wpsExtendedFields' ? 'extended' : key}`)} checked={Boolean(form[key])} onChange={(v) => set(key, v)} />;

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/payroll/settings', { method: 'PUT', body: { ...form, leavePay: Object.fromEntries(Object.entries(leavePay).map(([k, v]) => [k, Number(v) || 0])) } });
      setMessage({ ok: true, text: p('saved') });
    } catch (err) {
      setMessage({ ok: false, text: messageOf(err, p('loadError')) });
    } finally {
      setBusy(false);
    }
  }
  async function parts(work: () => Promise<unknown>): Promise<void> {
    setMessage(null);
    try {
      await work();
      await reload();
    } catch (err) {
      setMessage({ ok: false, text: messageOf(err, p('loadError')) });
    }
  }
  function addLeaveType(): void {
    const name = leaveName.trim();
    if (!name) return;
    void parts(async () => {
      const row = await api<{ id: string }>('/leave/types', { method: 'POST', body: { name, code: codeFor(name), isPaid: true } });
      setLeavePay((prev) => ({ ...prev, [row.id]: '100' }));
      setLeaveName('');
    });
  }
  function addPart(): void {
    const name = part.name.trim();
    if (!name) return;
    void parts(async () => {
      await api('/payroll/components', { method: 'POST', body: { code: codeFor(name), name, type: part.type } });
      setPart({ name: '', type: 'EARNING' });
    });
  }

  return (
    <form className="max-w-4xl space-y-6 pb-20" onSubmit={(e) => void save(e)}>
      <Group title={p('settings.calc')}>
        <Field label={p('settings.dayBasis')}>{select('dayBasis', ['FIXED_30', 'CALENDAR', 'WORKING_DAYS'])}</Field>
        {form.dayBasis === 'WORKING_DAYS' ? <Field label={p('settings.workingDays')}>{text('workingDays', { type: 'number', min: 1, max: 31, required: true })}</Field> : null}
        <Field label={p('settings.dailyHours')}>{text('dailyHours', { type: 'number', min: 1, max: 24, step: 0.5, required: true })}</Field>
        <Field label={p('settings.overtimeSource')}>{select('overtimeSource', ['APPROVED', 'ATTENDANCE'])}</Field>
        <Field label={p('settings.overtimeBase')}>{select('overtimeBase', ['BASIC', 'GROSS'])}</Field>
        <Field label={p('settings.otRate')}>{text('overtimeMultiplier', { type: 'number', min: 1, max: 5, step: 0.05, required: true })}</Field>
        <Field label={p('settings.otRestRate')}>{text('restDayOvertimeMultiplier', { type: 'number', min: 1, max: 5, step: 0.05, required: true })}</Field>
        <Field label={p('settings.maxDeduction')} hint={p('settings.maxDeductionHint')}>{text('maxDeductionPercent', { type: 'number', min: 0, max: 100, required: true })}</Field>
        <div className="sm:col-span-2">{check('deductAbsence')}{check('deductLateness')}</div>
      </Group>

      <Group title={p('settings.wps')}>
        <Field label={p('settings.company')}>{text('companyName', { maxLength: 255 })}</Field>
        <Field label={p('settings.employerId')}>{text('wpsEmployerId', { dir: 'ltr', inputMode: 'numeric', maxLength: 13 })}</Field>
        <Field label={p('settings.routing')}>{text('wpsRoutingCode', { dir: 'ltr', inputMode: 'numeric', maxLength: 9 })}</Field>
        <Field label={`${p('settings.reference')} (${p('optional')})`}>{text('wpsReference', { maxLength: 35 })}</Field>
        <div className="sm:col-span-2">
          <h3 className="text-sm font-medium text-slate-700">{p('settings.format')}</h3>
          <p className="mb-2 mt-0.5 text-xs text-slate-500">{p('settings.formatHint')}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={p('settings.scr')}>{select('wpsControlRecord', ['LAST', 'FIRST'])}</Field>
            <div className="self-end">{check('wpsIncludeEvp')}{check('wpsExtendedFields')}</div>
          </div>
        </div>
      </Group>

      <Group title={p('settings.leave')} hint={p('settings.leaveHint')}>
        {data.leaveTypes.length === 0 ? <p className="text-sm text-slate-500 sm:col-span-2">{p('settings.leaveEmpty')}</p> : data.leaveTypes.map((l) => (
          <label key={l.id} className="flex items-center justify-between gap-3 text-sm text-slate-700">{l.name}
            <span className="flex items-center gap-2"><input className="input w-20 text-end" type="number" min={0} max={100} value={leavePay[l.id] ?? ''} onChange={(e) => { setMessage(null); setLeavePay({ ...leavePay, [l.id]: e.target.value }); }} />%</span>
          </label>
        ))}
        <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
          <input className="input w-56" placeholder={p('settings.partName')} aria-label={p('settings.newLeave')} value={leaveName} onChange={(e) => setLeaveName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addLeaveType(); } }} />
          <button type="button" className="btn-ghost" disabled={!leaveName.trim()} onClick={addLeaveType}>{p('settings.newLeave')}</button>
        </div>
      </Group>

      <Group title={p('settings.parts')} hint={p('settings.partsHint')}>
        <ul className="divide-y divide-slate-100 text-sm sm:col-span-2">
          {data.components.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 py-2">
              <span className="text-slate-900">{line({ componentCode: c.code, name: c.name, type: c.type, amount: 0 })}{c.type === 'DEDUCTION' ? <span className="ms-2 text-xs text-slate-500">{p('settings.monthlyDeduction')}</span> : null}</span>
              {c.code !== 'BASIC' ? <button type="button" className="font-medium text-red-700 hover:underline" onClick={() => void confirm(p('settings.deletePart')).then((ok) => (ok ? parts(() => api(`/payroll/components/${c.id}`, { method: 'DELETE' })) : undefined))}>{p('loans.delete')}</button> : null}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
          <input className="input w-56" placeholder={p('settings.partName')} aria-label={p('settings.partName')} value={part.name} onChange={(e) => setPart({ ...part, name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addPart(); } }} />
          <select className="input w-auto" aria-label={p('loans.type')} value={part.type} onChange={(e) => setPart({ ...part, type: e.target.value })}><option value="EARNING">{p('settings.earning')}</option><option value="DEDUCTION">{p('settings.monthlyDeduction')}</option></select>
          <button type="button" className="btn-ghost" disabled={!part.name.trim()} onClick={addPart}>{p('settings.newPart')}</button>
        </div>
      </Group>

      <div className="sticky bottom-0 -mx-6 flex items-center justify-end gap-4 border-t border-slate-200 bg-slate-50 px-6 py-3">
        {message ? (message.ok ? <span role="status" className="text-sm font-medium text-emerald-700">{message.text}</span> : <ErrorNote>{message.text}</ErrorNote>) : null}
        <button className="btn-primary" disabled={busy}>{p('settings.save')}</button>
      </div>
    </form>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <fieldset className="card">
      <legend className="sr-only">{title}</legend>
      <h2 className="font-semibold text-slate-900">{title}</h2>
      {hint ? <p className="mt-0.5 text-sm text-slate-600">{hint}</p> : null}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}
