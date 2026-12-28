# UAE Payroll

How the pay-run engine (`payroll-engine-v2`) and the UAE country module work. Code: `packages/core/src/payroll/` (`pay-run.ts`, `uae.ts`, `journal.ts`), API: `apps/api/src/modules/payroll-run.ts` and `apps/api/src/routes/payroll-hr.ts`.

This describes how the software calculates pay. It is not legal advice; check the rules with MOHRE, GPSSA or an adviser before relying on them.

## Pay run lifecycle
Draft (calculated, editable) → Approved (figures locked, loan instalments taken, expenses marked paid, payslips written) → Paid (`COMPLETED`; employees can see their payslips).

- One draft per period, and no two approved runs may cover the same dates.
- Recalculating a draft keeps one-off items and skipped employees.
- An approved run can be reopened until the first payment is recorded. Reopening returns loan balances and expense claims to how they were.
- Approval is refused if anyone has no salary, or if a loan or expense changed since the last calculation.

## Calculation rules
| Item | Rule | Setting |
| --- | --- | --- |
| Joiners and leavers | Calendar days employed ÷ days in the month | – |
| Salary change mid-month | Split by the days each salary applied | – |
| One day's pay | Monthly salary ÷ 30 | 30 / days in month / working days |
| Absence | One day's full salary per `ABSENT` day without approved leave | On / off |
| Days without attendance data | Flagged, never deducted | – |
| Leave | Percent of pay per leave type | 0–100% |
| Overtime | Basic ÷ 30 ÷ 8 × 1.25; 1.5 on rest days and holidays; approved records only | Rates, base and source |
| Night overtime (22:00–04:00) | Not detected automatically: set 1.5 on the overtime record | – |
| Loan instalments | Reduced so deductions stay within 50% of wages | Percent |
| Net pay | Never below zero; anything not recovered is reported | – |

## UAE module
- **WPS due date**: the 1st of the following month; compliant from 85% of wages (Ministerial Resolution 340 of 2026, in force 1 June 2026).
- **SIF file**: one EDR per employee, one SCR as the last line, times in UAE time. Options: SCR first, EVP lines, and the justification and residency columns some banks need after MOHRE registration. The file is refused while any ID, routing code or IBAN is missing or invalid. Its SHA-256 hash is stored and audited, not its content.
- **Pension (nationals)**: GPSSA 1999 law 5% + 12.5%, salary 1,000–50,000; 2023 law 11% + 15% (12.5% below 20,000), salary 3,000–70,000. Always a full month.
- **Gratuity (expatriates)**: 21 days' basic a year for five years, then 30; nothing below one year; capped at 24 months' basic; unpaid leave excluded.
- **Not included**: DEWS and other savings schemes, ADPF and other GCC pension funds, sending the file to a bank.

## Permissions
No new permission names, so existing roles keep working: `payroll.read / write / run / approve / export`, `employee.salary.read / write`, `employee.write` (HR documents) and `payslip.read` (own pay only). Lists show only the last four characters of an IBAN, and audit entries record that bank details changed, not what they are.

## Sources
- WPS: https://u.ae/en/information-and-services/jobs/Sector-of-employment/employment-in-the-private-sector/payment-of-wages
- SIF: Mashreq https://netbanking.mashreqbank.com/B001/WPS_File_Format_eng.html, Emirates Islamic salary WPS file guide, ADIB WPS MOHRE registration guide
- Pension: GPSSA and the MOHRE employer guideline for Law 57 of 2023
- Overtime and gratuity: Federal Decree-Law 33 of 2021, Articles 19 and 51
