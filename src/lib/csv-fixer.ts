import Papa from "papaparse";

/**
 * QuickBooks Online / Xero CSV 导入报错自动诊断与修复引擎（100% 浏览器本地运行）
 * 解决海外会计师高频痛点：
 * 1. 日期格式不统一（DD/MM/YYYY vs MM/DD/YYYY vs DD-MMM-YYYY）
 * 2. Debit / Credit 拆分列合并为带正负号单列 Amount
 * 3. 货币符号（$, €, £）、括号负数 (120.50)、千分位逗号清洗
 * 4. 多行换行符与特殊字符导致的错列修复
 * 5. 信用卡账单正负号一键反转 + 原生 QuickBooks 3列 / Xero 5列导出
 */

export type TargetSoftware = "quickbooks_3col" | "xero_5col";
export type DateOutputFormat = "MM/DD/YYYY" | "DD/MM/YYYY" | "YYYY-MM-DD";

export interface FixerOptions {
  target: TargetSoftware;
  dateFormat: DateOutputFormat;
  sourceDateOrder: "auto" | "MDY" | "DMY";
  invertSigns: boolean;
  stripSpecialChars: boolean;
  dropZeroRows: boolean;
  deduplicateRows?: boolean;
}

export interface FixedRow {
  date: string;
  description: string;
  payee: string;
  amount: number;
  reference: string;
  issues: string[];
}

export interface FixerDiagnostics {
  delimiter: string;
  skippedHeaderRows: number;
  rawRowCount: number;
  cleanRowCount: number;
  detectedColumns: {
    date: string | null;
    description: string | null;
    amount: string | null;
    debit: string | null;
    credit: string | null;
    reference: string | null;
  };
  fixedCounts: {
    datesNormalized: number;
    currencyOrParensCleaned: number;
    splitColumnsMerged: number;
    multilineSanitized: number;
    emptyOrSummarySkipped: number;
    signsInverted: number;
    duplicatesRemoved: number;
  };
  totalCredits: number;
  totalDebits: number;
  netFlow: number;
  warnings: string[];
  blockedRecords: number;
  needsDateOrder: boolean;
  zeroRowsRemoved: number;
}

export interface FixerResult {
  rows: FixedRow[];
  diagnostics: FixerDiagnostics;
  outputCsv: string;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

// Use the same complete header names for delimiter detection and column mapping.
const fields = {
  date: /^(?:(?:post(?:ing|ed)?|trans(?:action)?|booking|value|effective|settlement) )?date$/i,
  amount: /^(?:(?:transaction |net )?amount|value|net)(?: \([a-z]{3}\))?$/i,
  debit:
    /^(?:debits?|withdrawals?|money out|paid out|charges?|expenses?)(?: amount)?(?: \([a-z]{3}\))?$/i,
  credit:
    /^(?:credits?|deposits?|money in|paid in)(?: amount)?(?: \([a-z]{3}\))?$/i,
};
function isHeader(row: string[]) {
  const names = row.map((value) => value.trim());
  return (
    names.some((name) => fields.date.test(name)) &&
    names.some(
      (name) =>
        fields.amount.test(name) ||
        fields.debit.test(name) ||
        fields.credit.test(name),
    )
  );
}

// Detect from the header, not punctuation in merchant names or decimal amounts.
function detectDelimiter(text: string): string {
  for (const line of text.split(/\r\n?|\n/, 20)) {
    if (!/date/i.test(line)) continue;
    for (const delimiter of [",", ";", "\t"]) {
      const row = Papa.parse<string[]>(line, { delimiter }).data[0] ?? [];
      if (isHeader(row)) return delimiter;
    }
  }
  return ",";
}

function calendar(year: number, month: number, day: number) {
  if (
    year < 1000 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate()
  )
    return null;
  return { year, month, day };
}

function parseDateValue(raw: string, order: FixerOptions["sourceDateOrder"]) {
  const s = raw.trim().replace(/^'|'$/g, "");
  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (iso) return calendar(+iso[1], +iso[2], +iso[3]);
  const y = (value: string) =>
    value.length === 2 ? 2000 + Number(value) : Number(value);
  const numeric = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (numeric) {
    const [, a, b, year] = numeric;
    const us = calendar(y(year), +a, +b);
    const eu = calendar(y(year), +b, +a);
    if (order === "auto") return us && eu && +a !== +b ? null : (us ?? eu);
    return order === "DMY" ? eu : us;
  }
  const text =
    s.match(/^(\d{1,2})[\s/-]+([a-z]+)[\s/,-]+(\d{2}|\d{4})$/i) ??
    s
      .replace(/^([a-z]+)[\s/-]+(\d{1,2}),?[\s/-]+/i, "$2-$1-")
      .match(/^(\d{1,2})-([a-z]+)-(\d{2}|\d{4})$/i);
  if (
    !text ||
    !/^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|jun(e)?|jul(y)?|aug(ust)?|sep(t|tember)?|oct(ober)?|nov(ember)?|dec(ember)?)$/i.test(
      text[2],
    )
  )
    return null;
  return calendar(
    y(text[3]),
    MONTH_MAP[text[2].toLowerCase().slice(0, 3)],
    +text[1],
  );
}

function formatDate(
  d: { year: number; month: number; day: number },
  fmt: DateOutputFormat,
): string {
  const mm = String(d.month).padStart(2, "0");
  const dd = String(d.day).padStart(2, "0");
  const yyyy = String(d.year);
  if (fmt === "MM/DD/YYYY") return `${mm}/${dd}/${yyyy}`;
  if (fmt === "DD/MM/YYYY") return `${dd}/${mm}/${yyyy}`;
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * 解析金额：支持货币符号、会计括号负数 (120.50)、欧式逗号小数 (1.234,56)、前导小数点 (.50)
 */
function parseAmountValue(raw: string): {
  value: number | null;
  wasDirty: boolean;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, wasDirty: false };

  const invalid = { value: null, wasDirty: false };
  const parens = /^\(.*\)$/.test(trimmed);
  const body = parens ? trimmed.slice(1, -1).trim() : trimmed;
  const parts = body.match(
    /^([+-]?)\s*(USD|EUR|GBP|CAD|AUD|INR|CNY|JPY|[$€£¥₹])?\s*([+-]?)\s*([\d., \u00a0\u202f]+?)\s*(USD|EUR|GBP|CAD|AUD|INR|CNY|JPY|[$€£¥₹])?$/i,
  );
  if (!parts || (parts[1] && parts[3]) || (parts[2] && parts[5]))
    return invalid;
  const sign = parts[1] || parts[3];
  if (parens && sign) return invalid;
  let value = parts[4];
  // A single comma and three digits may mean thousands or fractional units.
  if (/^\d{1,3},\d{3}$/.test(value)) return invalid;
  if (/^\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d{1,2})?$/.test(value))
    value = value.replace(/\s/g, "");
  if (/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(value)) {
    value = value.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(value)) {
    value = value.replace(/,/g, "");
  }
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)) return invalid;
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole + fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents >= 2 ** 52) return invalid;
  return {
    value: (parens || sign === "-" ? -cents : cents) / 100,
    wasDirty: trimmed !== value && trimmed !== `-${value}`,
  };
}

function csvEscape(value: string): string {
  const safe =
    !/^[+-]?\d+(\.\d+)?$/.test(value.trim()) &&
    /^[=+\-@]/.test(value.trimStart())
      ? `'${value}`
      : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function fixBankCsv(rawCsv: string, options: FixerOptions): FixerResult {
  const delimiter = detectDelimiter(rawCsv);
  const parsed = Papa.parse<string[]>(rawCsv, { delimiter });
  const matrix = parsed.data;
  const headerIdx = Math.max(0, matrix.slice(0, 20).findIndex(isHeader));
  const headers = (matrix[headerIdx] || []).map((h) => h.trim());
  const lowerHeaders = headers.map((h) => h.toLowerCase());

  const findCol = (patterns: RegExp[]): number =>
    lowerHeaders.findIndex((h) => patterns.some((re) => re.test(h)));

  const dateCol = findCol([fields.date]);
  const descCol = findCol([
    /^description$/,
    /narrative/,
    /merchant/,
    /payee/,
    /details/,
    /memo/,
    /particulars/,
  ]);
  const amountCol = findCol([fields.amount]);
  const debitCol = findCol([fields.debit]);
  const creditCol = findCol([fields.credit]);
  const refCol = findCol([
    /^ref/,
    /check/,
    /cheque/,
    /transaction id/,
    /fitid/,
  ]);

  const diagnostics: FixerDiagnostics = {
    delimiter: delimiter === "\t" ? "TAB" : delimiter,
    skippedHeaderRows: headerIdx,
    rawRowCount: Math.max(0, matrix.length - headerIdx - 1),
    cleanRowCount: 0,
    detectedColumns: {
      date: dateCol >= 0 ? headers[dateCol] : null,
      description: descCol >= 0 ? headers[descCol] : null,
      amount: amountCol >= 0 ? headers[amountCol] : null,
      debit: debitCol >= 0 ? headers[debitCol] : null,
      credit: creditCol >= 0 ? headers[creditCol] : null,
      reference: refCol >= 0 ? headers[refCol] : null,
    },
    fixedCounts: {
      datesNormalized: 0,
      currencyOrParensCleaned: 0,
      splitColumnsMerged: 0,
      multilineSanitized: 0,
      emptyOrSummarySkipped: 0,
      signsInverted: 0,
      duplicatesRemoved: 0,
    },
    totalCredits: 0,
    totalDebits: 0,
    netFlow: 0,
    warnings: [],
    blockedRecords: 0,
    needsDateOrder: false,
    zeroRowsRemoved: 0,
  };

  const ambiguous = Object.values(fields).some(
    (pattern) => headers.filter((name) => pattern.test(name)).length > 1,
  );
  if (ambiguous || (amountCol >= 0 && (debitCol >= 0 || creditCol >= 0))) {
    diagnostics.warnings.push(
      "Keep one Date column and either one Amount column or a Debit/Credit pair. Remove competing columns before exporting.",
    );
  }
  if (dateCol < 0) {
    diagnostics.warnings.push(
      "Could not detect a Date column automatically. Ensure your file has a Date header.",
    );
  }
  if (amountCol < 0 && debitCol < 0 && creditCol < 0) {
    diagnostics.warnings.push(
      "Could not detect Amount, Debit, or Credit columns.",
    );
  }

  if (parsed.errors.length)
    diagnostics.warnings.push(
      "Unclosed or invalid quotes. Check quoted fields in the source.",
    );
  if (diagnostics.warnings.length)
    return { rows: [], diagnostics, outputCsv: "" };

  const block = (index: number, reason: string) => {
    diagnostics.blockedRecords++;
    if (diagnostics.warnings.length < 3)
      diagnostics.warnings.push(`Record ${index + 1}: ${reason}`);
  };
  // Only infer a shared order from calendar-valid, unambiguous dates.
  let effectiveDateOrder = options.sourceDateOrder;
  if (effectiveDateOrder === "auto") {
    const hints = new Set<"DMY" | "MDY">();
    for (let i = headerIdx + 1; i < matrix.length; i++) {
      const cell = matrix[i][dateCol] ?? "";
      const us = parseDateValue(cell, "MDY");
      const eu = parseDateValue(cell, "DMY");
      if (us && !eu) hints.add("MDY");
      if (eu && !us) hints.add("DMY");
    }
    if (hints.size > 1) {
      diagnostics.warnings.push(
        "Mixed month-first and day-first dates. Convert numeric dates to YYYY-MM-DD before exporting.",
      );
      return { rows: [], diagnostics, outputCsv: "" };
    }
    effectiveDateOrder = hints.values().next().value ?? "auto";
  }

  const rows: FixedRow[] = [];
  const seenKeys = new Set<string>();

  for (let i = headerIdx + 1; i < matrix.length; i++) {
    const cols = matrix[i];
    if (!cols || cols.every((c) => c.trim() === "")) {
      diagnostics.fixedCounts.emptyOrSummarySkipped++;
      continue;
    }

    const rawDate = dateCol >= 0 ? (cols[dateCol] || "").trim() : "";
    if (
      /^(?:totals?(?: summary)?|opening balance|closing balance)$/i.test(
        rawDate,
      )
    ) {
      diagnostics.fixedCounts.emptyOrSummarySkipped++;
      continue;
    }
    if (cols.length !== headers.length) {
      block(
        i,
        `expected ${headers.length} columns, found ${cols.length}. Check separators and quotes.`,
      );
      continue;
    }
    const parsedDate = parseDateValue(rawDate, effectiveDateOrder);
    if (!parsedDate) {
      if (
        effectiveDateOrder === "auto" &&
        parseDateValue(rawDate, "MDY") &&
        parseDateValue(rawDate, "DMY")
      ) {
        diagnostics.needsDateOrder = true;
        block(i, `${rawDate} could mean two different dates.`);
      } else block(i, "check the date against the source, or use YYYY-MM-DD.");
      continue;
    }

    const issues: string[] = [];
    const formattedDate = formatDate(parsedDate, options.dateFormat);
    if (formattedDate !== rawDate) {
      diagnostics.fixedCounts.datesNormalized++;
      issues.push(`Date: ${rawDate} → ${formattedDate}`);
    }

    let rawDesc = descCol >= 0 ? cols[descCol] || "" : "";
    if (/[\r\n]/.test(rawDesc)) {
      rawDesc = rawDesc.replace(/\s*[\r\n]+\s*/g, " ").trim();
      diagnostics.fixedCounts.multilineSanitized++;
      issues.push("Flattened multiline description");
    }
    rawDesc = rawDesc.replace(/\s{2,}/g, " ").trim();
    if (options.stripSpecialChars) {
      const sanitized = rawDesc.replace(/[#*^|~`]/g, "").trim();
      if (sanitized !== rawDesc) {
        rawDesc = sanitized;
        issues.push("Removed illegal QuickBooks symbols");
      }
    }
    if (!rawDesc) rawDesc = "Bank Transaction";

    let amount: number | null = null;
    if (amountCol >= 0 && (cols[amountCol] || "").trim() !== "") {
      const parsed = parseAmountValue(cols[amountCol] || "");
      amount = parsed.value;
      if (parsed.wasDirty) {
        diagnostics.fixedCounts.currencyOrParensCleaned++;
        issues.push("Cleaned currency/brackets");
      }
    } else if (debitCol >= 0 || creditCol >= 0) {
      const debitParsed =
        debitCol >= 0
          ? parseAmountValue(cols[debitCol] || "")
          : { value: null, wasDirty: false };
      const creditParsed =
        creditCol >= 0
          ? parseAmountValue(cols[creditCol] || "")
          : { value: null, wasDirty: false };
      if (
        (cols[debitCol]?.trim() && debitParsed.value === null) ||
        (cols[creditCol]?.trim() && creditParsed.value === null) ||
        (debitParsed.value && creditParsed.value)
      ) {
        block(
          i,
          "check debit and credit. Enter one nonzero amount per record.",
        );
        continue;
      }
      if (debitParsed.value !== null || creditParsed.value !== null) {
        const dVal = debitParsed.value ? Math.abs(debitParsed.value) : 0;
        const cVal = creditParsed.value ? Math.abs(creditParsed.value) : 0;
        amount = Math.round((cVal - dVal) * 100) / 100;
        diagnostics.fixedCounts.splitColumnsMerged++;
        issues.push("Merged Debit/Credit → Amount");
        if (debitParsed.wasDirty || creditParsed.wasDirty) {
          diagnostics.fixedCounts.currencyOrParensCleaned++;
        }
      }
    }

    if (amount === null) {
      block(
        i,
        "check the amount, sign and decimal places. Write thousands as 1234 or 1,234.00 in a quoted field.",
      );
      continue;
    }
    if (options.dropZeroRows && amount === 0) {
      diagnostics.zeroRowsRemoved++;
      continue;
    }

    if (options.invertSigns && amount !== 0) {
      amount = -amount;
      diagnostics.fixedCounts.signsInverted++;
      issues.push("Inverted sign");
    }

    const reference =
      refCol >= 0 ? (cols[refCol] || "").replace(/[\r\n]+/g, " ").trim() : "";
    const payee =
      rawDesc
        .split(/\s+-\s+|\s+\|\s+/)[0]
        .slice(0, 60)
        .trim() || rawDesc.slice(0, 60);

    if (options.deduplicateRows) {
      const dedupeKey = JSON.stringify(cols);
      if (seenKeys.has(dedupeKey)) {
        diagnostics.fixedCounts.duplicatesRemoved++;
        continue;
      }
      seenKeys.add(dedupeKey);
    }

    if (amount >= 0) {
      diagnostics.totalCredits =
        Math.round((diagnostics.totalCredits + amount) * 100) / 100;
    } else {
      diagnostics.totalDebits =
        Math.round((diagnostics.totalDebits + Math.abs(amount)) * 100) / 100;
    }

    rows.push({
      date: formattedDate,
      description: rawDesc,
      payee,
      amount,
      reference,
      issues,
    });
  }

  diagnostics.cleanRowCount = rows.length;
  diagnostics.netFlow =
    Math.round((diagnostics.totalCredits - diagnostics.totalDebits) * 100) /
    100;

  let outputLines: string[] = [];
  if (options.target === "quickbooks_3col") {
    outputLines = [
      "Date,Description,Amount",
      ...rows.map((r) =>
        [csvEscape(r.date), csvEscape(r.description), r.amount.toFixed(2)].join(
          ",",
        ),
      ),
    ];
  } else {
    outputLines = [
      "*Date,*Amount,Payee,Description,Reference",
      ...rows.map((r) =>
        [
          csvEscape(r.date),
          r.amount.toFixed(2),
          csvEscape(r.payee),
          csvEscape(r.description),
          csvEscape(r.reference),
        ].join(","),
      ),
    ];
  }

  return {
    rows,
    diagnostics,
    outputCsv:
      diagnostics.warnings.length || !rows.length
        ? ""
        : "\uFEFF" + outputLines.join("\r\n"),
  };
}

export const SAMPLE_MESSY_BANK_CSV = `Account Summary: Chase Business Checking ****4821
Exported On: 2026-11-20,,
,,
Posting Date,Transaction Details,Debit,Credit,Reference
15/11/2026,"AWS CLOUD SERVICES
US-EAST-1 #INV-8821","$1,240.50",,ACH-9021
16-Nov-2026,"STRIPE PAYOUT #2026-11",,"$8,450.00",DEP-4410
2026-11-17,"GUSTO PAYROLL **NOV RUN**","($3,820.75)",,ACH-9029
18/11/2026,"SLACK TECHNOLOGIES #PRO",".50",,CARD-1102
19/11/2026,"CLIENT RETAINER - ACME CORP",,"$4,200.00",WIRE-7712
TOTALS SUMMARY,,"$5,061.75","$12,650.00",`;
