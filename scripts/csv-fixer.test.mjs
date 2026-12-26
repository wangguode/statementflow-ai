import test from "node:test";
import assert from "node:assert/strict";
import { fixBankCsv, SAMPLE_MESSY_BANK_CSV } from "../src/lib/csv-fixer.ts";
const fix = (text, more = {}) =>
  fixBankCsv(text, {
    target: "quickbooks_3col",
    dateFormat: "YYYY-MM-DD",
    sourceDateOrder: "auto",
    invertSigns: false,
    stripSpecialChars: false,
    dropZeroRows: false,
    ...more,
  });
const header = "Date,Description,Amount\n";
for (const [name, source] of Object.entries({
  leap: "2026-02-29,Invalid,12",
  shortMonth: "31-Apr-2026,Invalid,12",
  trailing: "2026-12-021,Oversized,12",
  contradictory: "31/01/2026,One,10\n01/31/2026,Two,20",
  ambiguous: "03/04/2026,Test,10",
  typo: "2026-05-12,Typo,1O0.00",
  spaces: "2026-05-12,Typo,1 2",
  emptyAmount: "2026-01-01,Debit,",
  missing: "2026-01-01,Unknown,N/A",
  displaced: "2026-01-09,Shift,1,200.00",
  malformed: '2026-01-09,Broken,"12,34,567"',
  unclosed: '2026-01-09,"Shift,10',
  signs: "2026-01-09,Sign,(-23)",
  fraction: "2026-03-02,Precision,1.234",
}))
  test(`blocks entire export for ${name}`, () => {
    const r = fix(header + "2026-01-01,Valid,11\n" + source);
    assert.equal(r.outputCsv, "");
    assert.ok(r.diagnostics.warnings.length);
  });
test("preserves unambiguous source order and explicit choices", () => {
  const text = header + "03/04/2026,One,10";
  assert.ok(fix(text).diagnostics.needsDateOrder);
  for (const [order, expected] of [
    ["MDY", "2026-03-04"],
    ["DMY", "2026-04-03"],
  ])
    assert.equal(fix(text, { sourceDateOrder: order }).rows[0].date, expected);
  assert.equal(fix(text + "\n21/04/2026,Two,20").rows[0].date, "2026-04-03");
  assert.equal(fix(text + "\n04/21/2026,Two,20").rows[0].date, "2026-03-04");
  assert.equal(fix(header + "04/04/2026,Equal,1").rows[0].date, "2026-04-04");
});
test("BOM, banners, semicolons, quotes, multiline, decimal commas and leap day", () => {
  const r = fix(
    '\uFEFFExport,,,\r\nDate;Description;Amount\r\n29/02/2024;"Cafe, Inc, East, West, Ltd., \r\n""Paris""";€1.234,56\r\n01/03/2024;Book;(10,56)',
  );
  assert.equal(r.diagnostics.netFlow, 1224);
  assert.equal(r.rows[0].description, 'Cafe, Inc, East, West, Ltd., "Paris"');
  assert.equal(r.rows[1].date, "2024-03-01");
  assert.match(r.outputCsv, /""Paris"""/);
});
test("TSV, repeated equal payments kept, exact dedupe only when requested", () => {
  const t =
    "Value Date\tDescription\tAmount\n" +
    "2026-10-20\tCoffee\t-5.50\n".repeat(2);
  assert.equal(fix(t).rows.length, 2);
  assert.equal(fix(t, { deduplicateRows: true }).rows.length, 1);
});
test("split conflicts or typos do not net to a plausible amount", () => {
  for (const pair of ["10,3", "typo,10", "0,N/A"])
    assert.equal(
      fix("Date,Description,Debit,Credit\n2026-01-01,A," + pair).outputCsv,
      "",
    );
});
test("5 row sample retained, 3 and 5 columns, escaped text and zero", () => {
  const r = fix(SAMPLE_MESSY_BANK_CSV);
  assert.equal(r.rows.length, 5);
  assert.equal(r.diagnostics.netFlow, 7588.25);
  assert.equal(r.rows[3].amount, -0.5);
  const x = fix(header + '"Feb 29, 2024",=Example,0', { target: "xero_5col" });
  assert.equal(
    x.outputCsv,
    "\uFEFF*Date,*Amount,Payee,Description,Reference\r\n2024-02-29,0.00,'=Example,'=Example,",
  );
});
for (const cols of [
  "Date,Amount,Amount",
  "Date,Debit,Withdrawal",
  "Date,Amount,Credit",
  "Date,Credit,Credit",
  "Date,Posting Date,Amount",
  "Date,Credit Card,Charge ID",
]) {
  test(`rejects ambiguous headers: ${cols}`, () => {
    const result = fix(cols + "\n2026-04-03,10,50");
    assert.equal(result.outputCsv, "");
    assert.ok(result.diagnostics.warnings.length);
  });
}
test("metadata is not the header; transaction date and debit amount recognized", () => {
  const result = fix(
    "Last update,Current amount\nTransaction Date;Description;Debit Amount;Credit Amount\n2026-02-16;Book;20;",
  );
  assert.equal(result.rows[0].amount, -20);
});
test("rejects ambiguous single comma followed by three digits", () => {
  assert.equal(fix(header + '2026-02-16,Book,"1,234"').outputCsv, "");
  assert.equal(fix(header + '2026-02-16,Book,"1,234.00"').rows[0].amount, 1234);
});
