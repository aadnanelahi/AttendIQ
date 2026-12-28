'use client';

import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { usePay, type LoadState, type Person, nameOf } from '@/lib/pay';

const TONES: Record<string, string> = {
  DRAFT: 'bg-slate-100 text-slate-700',
  PENDING: 'bg-amber-50 text-amber-800',
  APPROVED: 'bg-brand-50 text-brand-800',
  ACTIVE: 'bg-brand-50 text-brand-800',
  PAUSED: 'bg-amber-50 text-amber-800',
  COMPLETED: 'bg-emerald-50 text-emerald-800',
  PAID: 'bg-emerald-50 text-emerald-800',
  CLOSED: 'bg-emerald-50 text-emerald-800',
  REJECTED: 'bg-red-50 text-red-800',
  FAILED: 'bg-red-50 text-red-800',
};

export function Status({ value }: { value: string }): React.JSX.Element {
  const { p } = usePay();
  return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${TONES[value] ?? 'bg-slate-100 text-slate-700'}`}>{p(`st.${value}`)}</span>;
}

export function StateNote({ state, onRetry }: { state: LoadState; onRetry: () => void }): React.JSX.Element | null {
  const { p } = usePay();
  if (state === 'ready') return null;
  if (state === 'loading') return <div className="h-40 animate-pulse rounded-xl bg-slate-100 motion-reduce:animate-none" aria-busy="true" />;
  return (
    <div className="card text-sm text-slate-600">
      <p className="max-w-prose">{state === 'denied' ? p('noAccess') : p('loadError')}</p>
      {state === 'error' ? <button className="btn-ghost mt-3" onClick={onRetry}>{p('retry')}</button> : null}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }): React.JSX.Element | null {
  return children ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{children}</p> : null;
}

export function Empty({ children }: { children: ReactNode }): React.JSX.Element {
  return <p className="px-4 py-10 text-center text-sm text-slate-500">{children}</p>;
}

export function Field({ label, hint, children, className = '' }: { label: string; hint?: string; children: ReactNode; className?: string }): React.JSX.Element {
  return (
    <label className={`block text-sm ${className}`}>
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-slate-500">{hint}</span> : null}
    </label>
  );
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }): React.JSX.Element {
  return (
    <label className="flex items-center gap-2.5 py-1 text-sm text-slate-700">
      <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function PersonSelect({ people, value, onChange }: { people: Person[]; value: string; onChange: (id: string) => void }): React.JSX.Element {
  const { p } = usePay();
  return (
    <select className="input" required value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{p('chooseEmployee')}</option>
      {people.map((e) => (
        <option key={e.id} value={e.id}>{`${e.employeeNumber} ${nameOf(e)}`}</option>
      ))}
    </select>
  );
}

export function Segments<T extends string>({ value, options, onChange }: { value: T; options: { id: T; label: string; count?: number }[]; onChange: (v: T) => void }): React.JSX.Element {
  return (
    <div className="flex max-w-full gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition ${value === o.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          {o.label}
          {o.count !== undefined ? <span className="ms-1.5 tabular-nums text-slate-500">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Side panel for one record. Closes on Escape, keeps focus inside and gives it back afterwards. */
export function Drawer({ open, title, subtitle, onClose, children, footer }: { open: boolean; title: string; subtitle?: string; onClose: () => void; children: ReactNode; footer?: ReactNode }): React.JSX.Element | null {
  const { p } = usePay();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close.current();
      if (e.key !== 'Tab' || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select,textarea,a[href]')];
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      before?.focus();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 !m-0 flex justify-end bg-slate-900/40" onClick={onClose}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className="flex h-full w-full max-w-xl flex-col bg-white shadow-xl outline-none" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold text-slate-900">{title}</h2>
            {subtitle ? <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p> : null}
          </div>
          <button type="button" className="btn-ghost px-3 py-1.5" onClick={onClose}>{p('close')}</button>
        </div>
        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">{children}</div>
        {footer ? <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">{footer}</div> : null}
      </div>
    </div>
  );
}
