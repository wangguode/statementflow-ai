import { computeReconciliation } from "@/lib/schema";
import type {
  DocumentType,
  ExtractionMode,
  ExtractionResult,
  TransactionCategory,
  TransactionItem,
} from "@/types/statement";

/**
 * 从上传的二进制缓冲区中提取可读文本（支持 UTF-8 文本/CSV 以及未压缩或含文本流的 PDF）
 */
export function extractReadableTextFromBuffer(
  buffer: Buffer,
  fileName: string
): string {
  const lower = fileName.toLowerCase();
  const rawLatin = buffer.toString("latin1");

  if (!lower.endsWith(".pdf") && !rawLatin.startsWith("%PDF")) {
    return buffer.toString("utf8");
  }

  const chunks: string[] = [];
  const parenRegex = /\(([^()\\]{2,200}(?:\\.[^()\\]*)*)\)\s*(?:Tj|')?/g;
  let match: RegExpExecArray | null;
  while ((match = parenRegex.exec(rawLatin)) !== null) {
    const cleaned = match[1]
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, " ")
      .replace(/\\\(/g, "(")
      .replace(/\\\)/g, ")")
      .replace(/[^\x20-\x7E\n£€¥]/g, " ")
      .trim();
    if (cleaned.length >= 2 && /[A-Za-z0-9]/.test(cleaned)) {
      chunks.push(cleaned);
    }
  }

  if (chunks.length >= 4) {
    return chunks.join("\n");
  }

  const printable = rawLatin
    .replace(/[^\x20-\x7E\n\r£€¥]/g, " ")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 5 && /[A-Za-z]{2,}/.test(l));

  return printable.slice(0, 400).join("\n");
}

function inferCategory(desc: string, type: "credit" | "debit"): TransactionCategory {
  const d = desc.toLowerCase();
  if (type === "credit" || /stripe|payout|deposit|wire credit|payment received|ach credit|interest paid/.test(d)) {
    return "Revenue & Payouts";
  }
  if (/aws|amazon web|vercel|figma|openai|github|notion|google cloud|cloudflare|saas|adobe|slack|microsoft/.test(d)) {
    return "Cloud & SaaS";
  }
  if (/gusto|payroll|deel|contractor|salary|upwork|rippling|adp/.test(d)) {
    return "Payroll & Contractors";
  }
  if (/ads|meta|facebook|google \*ads|linkedin|marketing|hubspot/.test(d)) {
    return "Marketing & Ads";
  }
  if (/uber|lyft|delta|united|airbnb|hotel|flight|starbucks|doordash|meal|airline/.test(d)) {
    return "Travel & Meals";
  }
  if (/tax|vat|irs|hmrc|ato|fee|service charge|overdraft|interest/.test(d)) {
    return "Taxes & Fees";
  }
  if (/apple|macbook|dell|monitor|logitech|hardware|laptop|lenovo/.test(d)) {
    return "Equipment & Hardware";
  }
  if (/wework|rent|lease|office|courier|fedex|ups|usps|amazon|staples/.test(d)) {
    return "Office & Operations";
  }
  if (/transfer|zelle|venmo|mercury|wise|revolut|wire/.test(d)) {
    return "Transfer";
  }
  return "Uncategorized";
}

export const INFERRED_BALANCE = "Balances estimated — check against the original statement";

const MONTH_MAP: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

type DateOrder = "DMY" | "MDY";
type DateContext = { order?: DateOrder };
const datePrefixRegex =
  /^"?(\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}\.\d{1,2}\.\d{2,4}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}\s+[A-Za-z]{3}[a-z]*(?:\s+\d{2,4})?|[A-Za-z]{3}[a-z]*\s+\d{1,2}(?:,?\s+\d{2,4})?)"?(?:\s+|[,;\t]+)(.+)$/;
const shortDate = /^(\d{1,2})([./-])(\d{1,2})(?:\2(\d{2}|\d{4}))?$/;
const datedSummary = /^(balance\s+forward|opening\s+balance|ending\s+balance|closing\s+balance|total\b)/i;

// A later transaction can disambiguate earlier rows, but never another file.
function dateHint(rawDate: string): DateOrder | undefined {
  const parts = rawDate.match(shortDate);
  if (!parts) return;
  const a = Number(parts[1]), b = Number(parts[3]);
  if (a > 12 && a <= 31 && b >= 1 && b <= 12) return "DMY";
  if (b > 12 && b <= 31 && a >= 1 && a <= 12) return "MDY";
}

function normalizeDate(rawDate: string, fallbackYear: string, order?: DateOrder): string {
  const trimmed = rawDate.trim().replace(/,/g, "");
  const iso = trimmed.match(/^(\d{4})([./-])(\d{1,2})\2(\d{1,2})$/);
  if (iso) return `${iso[1]}-${iso[3].padStart(2, "0")}-${iso[4].padStart(2, "0")}`;

  const numeric = trimmed.match(shortDate);
  if (numeric) {
    const [, a, , b, y] = numeric;
    const year = y ? (y.length === 2 ? `20${y}` : y) : fallbackYear;
    const [month, day] = order === "DMY" ? [b, a] : [a, b];
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }

  // DD Mon YYYY or DD Mon (UK/AU/EU statements like Barclays, Lloyds, CommBank)
  const dMon = trimmed.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*(?:\s+(\d{2,4}))?$/);
  if (dMon) {
    const [, d, mStr, yStr] = dMon;
    const mm = MONTH_MAP[mStr.toLowerCase()];
    if (mm) {
      const year = yStr ? (yStr.length === 2 ? `20${yStr}` : yStr) : fallbackYear;
      return `${year}-${mm}-${d.padStart(2, "0")}`;
    }
  }

  // Mon DD YYYY or Mon DD (US/CA statements like BofA, RBC, Amex)
  const monD = trimmed.match(/^([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:\s+(\d{2,4}))?$/);
  if (monD) {
    const [, mStr, d, yStr] = monD;
    const mm = MONTH_MAP[mStr.toLowerCase()];
    if (mm) {
      const year = yStr ? (yStr.length === 2 ? `20${yStr}` : yStr) : fallbackYear;
      return `${year}-${mm}-${d.padStart(2, "0")}`;
    }
  }

  return "";
}

function parseAccountingAmount(token: string): {
  value: number;
  hasMinus: boolean;
  hasPlus: boolean;
  isCr: boolean;
  isDr: boolean;
} | null {
  const t = token.trim();
  const negative = t.startsWith("(") && t.endsWith(")");
  const match = (negative ? t.slice(1, -1).trim() : t).match(
    /^([+-]?)\s*(?:CA\$|A\$|[$£€])?\s*((?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2})(?:\s*(CR|DR))?$/i
  );
  if (!match || (negative && (match[1] || match[3]))) return null;
  const isCr = match[3]?.toUpperCase() === "CR";
  const isDr = match[3]?.toUpperCase() === "DR";
  const hasMinus = negative || match[1] === "-" || isDr;
  const hasPlus = match[1] === "+" || isCr;
  const value = Number(match[2].replaceAll(",", ""));
  if (!Number.isSafeInteger(Math.round(value * 100)) || (hasMinus && hasPlus)) return null;
  return { value, hasMinus, hasPlus, isCr, isDr };
}

/**
 * 100% 浏览器本地零网络请求确定性解析器（支持美/英/澳/加主流银行对账单多格式日期、会计括号负数及行尾余额差分自动定方向）
 */
export function parseDocumentHeuristically(
  text: string,
  fileName: string,
  modeUsed: ExtractionMode = "heuristic_fallback",
  extraWarnings: string[] = []
): ExtractionResult & { sourceLine?: number } {
  const start = Date.now();
  const lines: { line: string; sourceLine: number; position: string; expectsBalance: boolean; dates: DateContext; conflict: boolean }[] = [];
  let dates: DateContext = {};
  let page = 0, lineNo = 0, expectsBalance = false;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    const marker = line.match(/^--- PDF page (\d+) ---$/);
    if (marker) { page = Number(marker[1]); lineNo = 0; continue; }
    lineNo++;
    if (/^=== FILE:/i.test(line)) {
      dates = {}; page = 0; expectsBalance = false;
      continue;
    }
    if (!line || /^page\s+\d+\b/i.test(line)) continue;
    const header = line.match(/^date[\s,;]+(?:\(?(DD[./-]MM|MM[./-]DD)(?:[./-](?:YYYY|YY))?\)?[\s,;]+)?(?:description|details|transaction)\b/i);
    const match = line.match(datePrefixRegex);
    const format = header?.[1]?.toUpperCase();
    const hint = format ? (format.startsWith("DD") ? "DMY" : "MDY")
      : match && !datedSummary.test(match[2].trim()) ? dateHint(match[1]) : undefined;
    const conflict = !!hint && !!dates.order && hint !== dates.order;
    dates.order ??= hint;
    if (header && !conflict) {
      expectsBalance = /\bbalance\b/i.test(line);
      continue;
    }
    lines.push({ line, dates, conflict, sourceLine: index + 1, position: page ? `Page ${page}, line ${lineNo}` : `Line ${lineNo}`, expectsBalance });
  }
  let sourceLine: number | undefined;
  let problem = "";

  const yearMatch = text.match(/\b(202[0-9])\b/);
  const fallbackYear = yearMatch?.[1] || new Date().getFullYear().toString();

  const currency = /\bCAD\b|CA\$/i.test(text)
    ? "CAD"
    : /\bAUD\b|A\$/i.test(text)
    ? "AUD"
    : /£|\bGBP\b/i.test(text)
    ? "GBP"
    : /€|\bEUR\b/i.test(text)
    ? "EUR"
    : "USD";

  const documentType: DocumentType = /invoice|inv-/i.test(text + " " + fileName)
    ? "invoice"
    : /receipt|vat/i.test(text + " " + fileName)
    ? "receipt"
    : "bank_statement";

  let hasOpening = false;
  let hasClosing = false;
  let openingBalance: number | null = null;
  let closingBalance: number | null = null;
  const transactions: TransactionItem[] = [];

  const trailingAmountsRegex =
    /(\(?[+-]?\s*(?:CA\$|A\$|[$£€])?\s*\d[\d,]*\.\d{2}\)?(?:\s*(?:CR|DR))?)(?:(?:\s+|[,;\t]+)(\(?[+-]?\s*(?:CA\$|A\$|[$£€])?\s*\d[\d,]*\.\d{2}\)?(?:\s*(?:CR|DR))?))?\s*$/i;

  let runningBalanceCents: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const { line, expectsBalance } = lines[i];
    const source = lines[i];
    const stop = (reason: string) => {
      sourceLine = source.sourceLine;
      problem = `${source.position}: ${reason}. Check the source, then run again.`;
      transactions.length = 0;
    };

    if (source.conflict) {
      stop("conflicting date formats. Use YYYY-MM-DD"); break;
    }
    const summary = line.match(
      /^((?:beginning|opening|previous|ending|closing|new)\s+balance|(?:brought|carried)\s+forward\s+balance|balance\s+(?:brought|carried)\s+forward|grand\s+total|total\s+amount\s+due)\b\s*[:;,]?\s*(.*)$/i
    );
    if (summary) {
      const [, label, amount] = summary;
      const parsed = parseAccountingAmount(amount);
      if (!parsed) { stop("unreadable statement balance"); break; }
      const balance = parsed.hasMinus ? -parsed.value : parsed.value;
      const cents = Math.round(balance * 100);
      if (/forward/i.test(label)) {
        if (runningBalanceCents !== null && cents !== runningBalanceCents) {
          stop("page balance does not match the previous rows"); break;
        }
        runningBalanceCents = cents;
        if (!transactions.length && /brought/i.test(label)) {
          openingBalance = balance;
          hasOpening = true;
        }
      } else if (/^(beginning|opening|previous)/i.test(label)) {
        if (hasOpening && openingBalance !== balance) { stop("conflicting opening balances"); break; }
        hasOpening = true;
        openingBalance = balance;
        if (!transactions.length) runningBalanceCents = cents;
      } else {
        if (hasClosing && closingBalance !== balance) { stop("conflicting closing balances"); break; }
        hasClosing = true;
        closingBalance = balance;
      }
      continue;
    }

    const dm = line.match(datePrefixRegex);
    if (!dm) {
      if (/^"?(?:\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})\b/.test(line)) {
        stop("incomplete transaction"); break;
      }
      continue;
    }
    const rawDate = dm[1];
    let rest = dm[2];
    // The permissive date pattern also matches headings like "Account 12".
    if (/^[A-Za-z]/.test(rawDate) && !MONTH_MAP[rawDate.slice(0, 3).toLowerCase()]) continue;
    if (datedSummary.test(rest.trim())) {
      continue;
    }

    let am = rest.match(trailingAmountsRegex);
    // Join only a standalone amount row after removing known page furniture.
    // A subsequent dated row or ambiguous description must never be consumed.
    if (!am) {
      const next = lines[i + 1]?.line;
      const continuation = next?.match(trailingAmountsRegex);
      if (continuation?.index === 0 && !/[\d,]+\.\d+\s*$/.test(rest)) {
        rest += ` ${next}`;
        am = rest.match(trailingAmountsRegex);
        i++;
      }
    }
    const numeric = rawDate.match(shortDate);
    if (numeric && !source.dates.order && Number(numeric[1]) !== Number(numeric[3])) {
      stop("unclear date. Use YYYY-MM-DD"); break;
    }
    const date = normalizeDate(rawDate, fallbackYear, source.dates.order);
    if (!date || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
      stop("invalid transaction date"); break;
    }
    if (!am || (am.index && !/^[\s,;]|^$/.test(am[0]) && !/[\s,;]$/.test(rest.slice(0, am.index)))) {
      stop("missing or unreadable amount"); break;
    }
    const amt1 = parseAccountingAmount(am[1]);
    const amt2 = am[2] ? parseAccountingAmount(am[2]) : null;
    if (!amt1 || ((expectsBalance || am[2]) && !amt2)) {
      stop("check the amount and balance columns"); break;
    }

    const rawDesc = rest
      .slice(0, am.index ?? rest.length)
      .replace(/^[,;\t\s"]+|[,;\t\s"]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!rawDesc || /(?:^|[\s,;])[($£€+\-]*[\dO,]+\.[\dO]+\)?$/i.test(rawDesc)) {
      stop("unclear description or extra amount"); break;
    }

    const txAmount = amt1.value;
    let txType: "credit" | "debit" = "debit";

    if (amt2) {
      // 双金额列（金额 + 行尾运行余额）：利用与上一行余额的精确分位差值 100% 确定借贷方向
      const nextBalCents = Math.round((amt2.hasMinus ? -amt2.value : amt2.value) * 100);
      const txCents = Math.round(txAmount * 100);


      if (runningBalanceCents !== null) {
        const delta = nextBalCents - runningBalanceCents;
        if (Math.abs(delta) !== txCents || (delta > 0 && amt1.hasMinus) || (delta < 0 && amt1.hasPlus)) {
          stop("amount does not match the change in balance"); break;
        }
        txType = delta > 0 ? "credit" : "debit";
      } else {
        txType =
          amt1.hasPlus || (!amt1.hasMinus && /\b(credit|deposit|payout|transfer in|refund|ach credit|stripe)\b/i.test(rawDesc))
            ? "credit"
            : "debit";
        if (openingBalance === null) {
          openingBalance =
            (txType === "credit" ? nextBalCents - txCents : nextBalCents + txCents) / 100;
        }
      }
      if (amt1.hasMinus) txType = "debit";
      else if (amt1.hasPlus) txType = "credit";
      runningBalanceCents = nextBalCents;
      if (!hasClosing) {
        closingBalance = nextBalCents / 100;
      }
    } else {

      const isExplicitCredit =
        amt1.hasPlus ||
        /\b(credit|deposit|payout|transfer in|refund|payment received|ach credit|wire in)\b/i.test(rawDesc);
      txType = isExplicitCredit && !amt1.hasMinus ? "credit" : "debit";
      if (runningBalanceCents !== null) runningBalanceCents += Math.round(txAmount * 100) * (txType === "credit" ? 1 : -1);
    }

    const merchant = rawDesc
      .replace(/[^A-Za-z0-9\s.&*-]/g, " ")
      .trim()
      .split(/\s+/)
      .slice(0, 3)
      .join(" ");

    transactions.push({
      id: `local-${transactions.length + 1}`,
      date,
      description: rawDesc,
      merchant: merchant || "Merchant",
      category: inferCategory(rawDesc, txType),
      type: txType,
      amount: txAmount,
      confidence: amt2 ? 0.98 : 0.91,
    });
  }

  const warnings = [...extraWarnings];
  if (problem) warnings.unshift(problem);
  else if (transactions.length === 0) {
    warnings.push(
      "Local zero-network rule parser found 0 standard date/amount rows in this layout. Switch to 'Cloud AI Deep Parse' to handle complex multi-column or scanned statements."
    );
  }

  if (!hasClosing || (documentType === "bank_statement" && !hasOpening)) warnings.push(INFERRED_BALANCE);
  const effectiveOpening = openingBalance ?? 0;
  const computedCredits = transactions
    .filter((t) => t.type === "credit")
    .reduce((s, t) => s + t.amount, 0);
  const computedDebits = transactions
    .filter((t) => t.type === "debit")
    .reduce((s, t) => s + t.amount, 0);

  const effectiveClosing =
    closingBalance ??
    (documentType === "bank_statement"
      ? Math.round((effectiveOpening + computedCredits - computedDebits) * 100) / 100
      : Math.round(computedDebits * 100) / 100);

  return {
    ...(sourceLine && { sourceLine }),
    documentTitle: fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "),
    institution:
      documentType === "invoice"
        ? "Vendor Billing Statement"
        : "Browser-Local Deterministic Parser",
    documentType,
    accountOrInvoiceNumber: "",
    statementPeriod:
      transactions.length > 0
        ? `${transactions[0].date} – ${transactions[transactions.length - 1].date}`
        : `${fallbackYear}`,
    currency,
    transactions,
    reconciliation: computeReconciliation(
      effectiveOpening,
      effectiveClosing,
      transactions,
      documentType
    ),
    meta: {
      modeUsed,
      providerName: "Local parser",
      modelName: "statementflow-local-v2",
      latencyMs: Date.now() - start,
      warnings,
    },
  };
}
