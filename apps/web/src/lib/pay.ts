'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useI18n } from '@/lib/i18n-client';

export const PAYROLL_TABS = ['overview', 'runs', 'salaries', 'loans', 'expenses', 'settlements', 'settings'] as const;
export type PayrollTab = (typeof PAYROLL_TABS)[number];
/** Moves between payroll tabs, optionally opening one pay run. */
export type Go = (tab: PayrollTab, run?: string) => void;

export interface Person {
  id: string;
  employeeNumber: string;
  firstName: string;
  lastName: string;
}
export const nameOf = (p: { firstName: string; lastName: string }): string => `${p.firstName} ${p.lastName}`.trim();

export interface PayLine {
  componentCode: string;
  name?: string;
  type: 'EARNING' | 'DEDUCTION';
  category?: string;
  amount: number;
  basis?: string;
  sourceId?: string;
}

/** Formatters and the `pay.*` translator shared by the payroll screens. */
export function usePay() {
  const { t, locale } = useI18n();
  return useMemo(() => {
    const p = (key: string, vars?: Record<string, string | number>): string => t(`pay.${key}`, vars);
    // Latin digits in both languages, as on UAE payslips and bank files.
    const lang = locale === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB';
    const number = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const date = (iso?: string | null): string =>
      iso ? new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`)) : '';
    const month = (ym: string, style: 'long' | 'short' = 'long'): string =>
      new Intl.DateTimeFormat(lang, { month: style, ...(style === 'long' ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));
    const has = (key: string): boolean => p(key) !== `pay.${key}`;
    return {
      p,
      locale,
      num: (n: number): string => number.format(n),
      aed: (n: number): string => (locale === 'ar' ? `${number.format(n)} درهم` : `AED ${number.format(n)}`),
      date,
      month,
      /** How a line was worked out. The engine writes it in English; Arabic gets the same figures. */
      basis: (text: string): string =>
        locale !== 'ar'
          ? text
          : text
              .replace(/^(\S+) days$/, '$1 يوم')
              .replace(/^(\S+) h × (\S+)$/, '$1 ساعة × $2')
              .replace(/^(\S+) min$/, '$1 دقيقة')
              .replace(/^(\S+) left$/, 'المتبقي $1')
              .replace(/^(\S+)% of (\S+)$/, '$1% من $2'),
      /** Built-in lines are translated; custom ones keep the name the user gave them. */
      line: (l: PayLine): string => (l.category !== 'ADDITION' && l.category !== 'EXPENSE' && l.category !== 'DEDUCTION' && has(`line.${l.componentCode}`) ? p(`line.${l.componentCode}`) : (l.name ?? l.componentCode)),
    };
  }, [t, locale]);
}

export function messageOf(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.fieldErrors) {
    const first = Object.entries(err.fieldErrors)[0];
    if (first) return `${first[0].split('.').pop()}: ${String(first[1])}`;
  }
  return err instanceof Error ? err.message : fallback;
}

export type LoadState = 'loading' | 'ready' | 'error' | 'denied';

/** Loads a resource and says plainly whether it is loading, refused or failed. */
export function useLoad<T>(path: string | null): { data: T | null; state: LoadState; reload: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api<T>(path));
      setState('ready');
    } catch (err) {
      setState(err instanceof ApiError && err.status === 403 ? 'denied' : 'error');
    }
  }, [path]);
  useEffect(() => {
    setData(null);
    setState('loading');
    void reload();
  }, [reload]);
  return { data, state, reload };
}

export function download(fileName: string, content: string, type = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Today in the UAE, as YYYY-MM-DD. */
export const today = (): string => new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10);
