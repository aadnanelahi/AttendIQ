import { describe, expect, it } from 'vitest';
import { buildSif, countUnpaidDays, isValidUaeIban, uaeGratuity, uaePension, wpsDueDate } from './uae.js';
import type { SifInput } from './uae.js';

describe('gratuity', () => {
  const g = (joiningDate: string, endDate: string, basicSalary = 6000, unpaidDays = 0) => uaeGratuity({ basicSalary, joiningDate, endDate, unpaidDays });
  it('is nil under one year but still accrues', () => {
    const r = g('2026-01-01', '2026-06-30');
    expect(r.amount).toBe(0);
    expect(r.accrued).toBeGreaterThan(0);
  });
  it('matches published worked examples', () => {
    expect(g('2023-01-01', '2025-12-31', 5000).amount).toBe(10500); // 3 years
    expect(g('2019-01-01', '2025-12-31', 6000).amount).toBe(33000); // 7 years
  });
  it('is payable from exactly one year', () => {
    expect(g('2025-03-01', '2026-02-28').amount).toBe(4200);
    expect(g('2025-03-01', '2026-02-27').amount).toBe(0);
  });
  it('caps at two years of basic pay', () => {
    const r = g('1990-01-01', '2025-12-31', 5000);
    expect(r.amount).toBe(120000);
    expect(r.capped).toBe(true);
  });
  it('leaves out unpaid days', () => {
    expect(g('2025-01-01', '2025-12-31', 6000, 1).amount).toBe(0);
  });
});

describe('pension', () => {
  it('applies the 2023 law, with government support below 20,000', () => {
    expect(uaePension('GPSSA_2023', 10000)).toMatchObject({ employee: 1100, employer: 1250 });
    expect(uaePension('GPSSA_2023', 20000)).toMatchObject({ employee: 2200, employer: 3000 });
    expect(uaePension('GPSSA_2023', 90000)).toMatchObject({ employee: 7700, employer: 10500 });
  });
  it('applies the 1999 law', () => {
    expect(uaePension('GPSSA_1999', 20000)).toMatchObject({ employee: 1000, employer: 2500 });
    expect(uaePension('GPSSA_1999', 60000)).toMatchObject({ employee: 2500, employer: 6250 });
    expect(uaePension('NONE', 20000)).toBeNull();
  });
});

describe('WPS', () => {
  const IBAN = 'AE070331234567890123456';
  const base: SifInput = {
    employerId: '330894', employerRoutingCode: '203526101', employerReference: 'TEM1',
    periodStart: '2026-11-01', periodEnd: '2026-11-30', createdDate: '2026-11-29', createdTime: '093745',
    employees: [
      { ref: 'E1', personId: '10003128177364', routingCode: '201234567', iban: IBAN, fixed: 9500, variable: 0, unpaidLeaveDays: 0 },
      { ref: 'E2', personId: '30109038897489', routingCode: '405010101', iban: 'AE07 0331 2345 6789 0123 456', fixed: 2150.1, variable: 100.25, overtime: 60.25, unpaidLeaveDays: 2 },
    ],
  };
  it('checks IBAN check digits', () => {
    expect(isValidUaeIban(IBAN)).toBe(true);
    expect(isValidUaeIban('AE080331234567890123456')).toBe(false);
    expect(isValidUaeIban('GB82WEST12345698765432')).toBe(false);
  });
  it('writes the file in the bank layout', () => {
    const r = buildSif(base);
    expect(r.issues).toEqual([]);
    expect(r.fileName).toBe('0000000330894261129093745.SIF');
    expect(r.content.split('\r\n')).toEqual([
      `EDR,10003128177364,201234567,${IBAN},2026-11-01,2026-11-30,30,9500.00,0.00,0`,
      `EDR,30109038897489,405010101,${IBAN},2026-11-01,2026-11-30,30,2150.10,100.25,2`,
      'SCR,0000000330894,203526101,2026-11-29,0937,112026,2,11750.35,AED,TEM1',
      '',
    ]);
  });
  it('supports the optional bank variations', () => {
    const lines = buildSif({ ...base, includeEvp: true, extendedFields: true, controlRecord: 'FIRST' }).content.split('\r\n');
    expect(lines[0]).toMatch(/^SCR,/);
    expect(lines[1]).toMatch(/,0,,Yes$/);
    expect(lines[3]).toBe('EVP,30109038897489,405010101,0.00,0.00,0.00,0.00,60.25,40.00,0.00');
  });
  it('refuses to write a file with bad data and says who', () => {
    const r = buildSif({ ...base, employerId: '', employees: [{ ...base.employees[0]!, iban: 'AE00' }, { ...base.employees[0]!, ref: 'E3' }] });
    expect(r.content).toBe('');
    expect(r.issues).toEqual(expect.arrayContaining([
      { ref: null, code: 'EMPLOYER_ID' }, { ref: 'E1', code: 'IBAN' }, { ref: 'E3', code: 'DUPLICATE' },
    ]));
  });
  it('puts the due date on the 1st of the next month', () => {
    expect(wpsDueDate('2026-12-31')).toBe('2027-01-01');
    expect(wpsDueDate('2026-11-30')).toBe('2026-12-01');
  });
  it('counts overlapping unpaid leave once', () => {
    expect(countUnpaidDays([{ from: '2026-01-01', to: '2026-01-03', halfDay: false }, { from: '2026-01-03', to: '2026-01-04', halfDay: true }], '2026-01-01', '2026-12-31')).toBe(3.5);
  });
});
