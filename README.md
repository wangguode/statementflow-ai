# StatementFlow AI · Bank statements to Excel and CSV

**Reconcile bank statements before you export them.** Parse PDF statements in the browser, compare calculated and reported closing balances, and export Excel or QuickBooks / Xero CSV.

[![Live](https://img.shields.io/badge/live-statementflow.win-2563eb?style=flat-square)](https://statementflow.win)
![Next.js](https://img.shields.io/badge/Next.js-black?style=flat-square&logo=nextdotjs)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?style=flat-square)
![License MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

[简体中文](./README.zh-CN.md) · [Try the app](https://statementflow.win) · [CSV import fixer](https://statementflow.win/tools/quickbooks-csv-fixer) · [OFX / QFX / QBO converter](https://statementflow.win/tools/ofx-qbo-to-csv) · [Quick start](#4-quick-start--regression-evaluation) · [Author profile](https://github.com/wangguode)

StatementFlow extracts transactions from PDF statements, compares the calculated and reported closing balances, and exports the result for review. It also handles invoices and receipts. Start with a sample document before trying your own data.

A missing $20 debit can hide in a long statement. [Open the workspace](https://statementflow.win/#workbench) and choose **Open sample** for the balanced example. The separate synthetic case below shows what to look for: the reported balance is $3,310 but the rows add up to $3,330. Check the source before exporting.

[![Synthetic statement with a negative $20 difference](./assets/statementflow-workbench.png)](https://statementflow.win/#workbench)

### A letter O in a dollar amount

On page 2, line 3 of this synthetic PDF, the amount reads `1O.25`. The workbench pauses export. Choose **Edit text** to select the line, compare it with the original, and change the letter `O` to `0` only if the statement shows `10.25`. Run extraction again to check the balance.

[![Synthetic PDF: the workbench flags page 2, line 3 before export](./assets/statementflow-pdf-review.png)](https://statementflow.win/#workbench)

### Is 03/04 March 4 or April 3?

In a PDF, `03/04/2026` on page 1 could mean either date. If page 2 contains a transaction dated `13/04/2026`, the [workbench](https://statementflow.win/#workbench) reads the first date as April 3. If the order is unclear, export pauses. Choose **Edit text**, check the original and enter the date as `YYYY-MM-DD` before retrying.

Try the four synthetic rows below in the [CSV import tool](https://statementflow.win/tools/quickbooks-csv-fixer). When the file gives no clue, choose the date order from the original statement before exporting. Both identical coffee purchases are kept by default. Fix shifted columns or amounts such as `1O0.00` in the source first.

[![Synthetic transactions: export pauses and identifies the ambiguous date](./assets/statementflow-csv.png)](https://statementflow.win/tools/quickbooks-csv-fixer)

## 1. What a matching balance can miss

Remove a deposit and a withdrawal of **USD 800 each** from a four-row statement. The closing balance still reads **USD 12,374.50**, but total deposits drop from USD 3,300 to USD 2,500.

[Reproduce this example](https://github.com/wangguode/wangguode/blob/main/cases/statement.md) with four synthetic rows. The example uses a separate reference list to identify missing lines. A balance check by itself cannot do that.

Before exporting, compare transaction counts, total deposits and total withdrawals with the original statement. If a total differs, check individual rows against the source.

**Test a split transaction.** [Download the synthetic example](https://statementflow.win/#example), choose **Upload file**, keep **Local** selected and run extraction. Groceries on page one and 10.25 on page two should form one entry. Expect three rows and a closing balance of 129.75. A matching balance cannot rule out offsetting errors or verify your general ledger.

**Where does the file go?** Local parses one selectable-text statement in your browser. Bank guides use session storage to pass text to the workspace; saving recent results on this device is optional. Running Cloud AI OCR sends text or page images to the extraction service and model provider. Send only synthetic or redacted examples for manual review. [Data handling](https://statementflow.win/privacy)

## 2. Full-Stack System Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg">
    <img alt="StatementFlow AI Full-Stack Architecture" src="./docs/assets/architecture-light.svg" width="100%">
  </picture>
</p>

---

## 3. Follow a transaction through the code

- **Extract.** The [rule-based parser](./src/lib/heuristic-parser.ts) uses patterns and changes in running balances. The [AI extractor](./src/lib/ai-extractor.ts) handles provider calls, timeouts, retries and fallback.
- **Reconcile.** For bank statements, [`computeReconciliation`](./src/lib/schema.ts) adds credits to the opening balance, subtracts debits and compares the result with the reported closing balance. It rounds the difference to two decimal places and flags a gap of one cent or more.
- **Export.** [Export utilities](./src/lib/export-utils.ts) build a two-sheet `.xlsx` workbook, QuickBooks and Xero CSVs, and escape formula-like text in CSV fields.

### Exports, pilots and deployment

Unedited samples allow full exports. Full exports for your own files require a one-time $29 license. For a $199, 14-day pilot, agree on layouts, export columns and acceptance criteria first. Assess private deployment separately and test offline requirements with networking disabled. Cloud OCR and remote model calls need connectivity. [Review plans](https://statementflow.win/#pricing)

---

## 4. Quick Start & Regression Evaluation

Stack: Next.js, React, pdf.js (`pdfjs-dist`) for local parsing and SheetJS (`xlsx`) for workbooks, deployed on Cloudflare Workers. Requires Node.js 24 or later (`.nvmrc`, `engines`).

### Run Locally (Zero Configuration)

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. Built-in verified financial statement fixtures let you test the entire reconciliation and Excel export pipeline immediately:
1. **JPMorgan Chase Commercial Checking Statement** (`USD`)
2. **Stripe / Vercel Enterprise SaaS Tax Invoice** (`USD`)
3. **Amazon Business UK VAT Receipt** (`GBP`)

### Run the 12-Case Safety, Reconciliation & Injection Test Suite

```bash
# Type check, lint, and production build verification
npm run check

# Run the 12-case automated evaluation suite (fallback, $0.01 balancing, formula injection)
node scripts/eval-extractor.mjs
```

---

## 5. Attribution & License

- **UI Scaffold Attribution**: Frontend scaffold adapted from [`JCodesMore/ai-website-cloner-template`](https://github.com/JCodesMore/ai-website-cloner-template) (Commit `ee3f5a2`, **MIT License**).
- **License**: **MIT License**.

See also: [LaunchPulse](https://github.com/wangguode/launchpulse) · [TERRA](https://github.com/wangguode/terra-world-travel) · [Profile](https://github.com/wangguode)
