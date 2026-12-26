"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  exportOfxToCsv,
  type OfxParseResult,
  SAMPLE_QBO_FILE,
} from "@/lib/ofx-parser";
import { checkedStatement, readStatement } from "@/lib/ofx-checked";
import {
  ArrowUpFromLine,
  ArrowDownLeft,
  ArrowUpRight,
  CircleAlert,
  CircleCheck,
  FileCheck2,
  ListChecks,
  Scale,
  Copy,
  Download,
  FileSpreadsheet,
  LockKeyhole,
  X,
} from "lucide-react";
import { trackSfEvent } from "@/lib/telemetry";

export default function OfxConverterClient() {
  const router = useRouter();
  const [parsed, setParsed] = useState<OfxParseResult | null>(null);
  const [fileName, setFileName] = useState("");
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [reading, setReading] = useState(false);
  const [page, setPage] = useState(0);
  const [sample, setSample] = useState(false);
  const revision = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const formatOptions = useRef<HTMLFieldSetElement>(null);
  const [exportMode, setExportMode] = useState<
    "quickbooks" | "xero" | "standard"
  >("quickbooks");
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [openingCheckout, setOpeningCheckout] = useState<boolean>(false);
  const [isProUnlocked, setIsProUnlocked] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      const saved = JSON.parse(
        window.localStorage.getItem("statementflow_billing_v1") || "{}",
      );
      return saved?.plan === "pro" || saved?.plan === "business";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    trackSfEvent("page_view", {
      surface: "tool_ofx_qbo",
    });
    try {
      const tok = new URLSearchParams(window.location.search)
        .get("restore_token")
        ?.trim();
      if (tok) {
        fetch("/api/license/restore", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: tok }),
        })
          .then((r) => r.json())
          .then(
            (d: {
              ok?: boolean;
              restored?: boolean;
              plan?: string;
              email?: string;
              restoreToken?: string;
            }) => {
              if (d?.ok && d?.restored) {
                window.localStorage.setItem(
                  "statementflow_billing_v1",
                  JSON.stringify({
                    plan: d.plan || "pro",
                    customerEmail: d.email || "",
                    restoreToken: d.restoreToken || tok,
                    creditsUsed: 0,
                  }),
                );
                setIsProUnlocked(true);
                window.history.replaceState({}, "", window.location.pathname);
              }
            },
          )
          .catch(() => {});
      }
    } catch {
      // ignore
    }
  }, []);

  const handleQuickProUpgrade = async () => {
    trackSfEvent("checkout_direct_click", {
      plan: "pro",
      source: "tool_ofx_qbo",
    });
    setOpeningCheckout(true);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "pro", gateway: "creem" }),
      });
      const data = (await res.json()) as { checkoutUrl?: string };
      if (res.ok && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
      }
    } catch {
      // fallback to pricing
    } finally {
      setOpeningCheckout(false);
    }
    router.push("/#pricing");
  };

  const count = parsed?.transactions.length || 0;
  const limit = !isProUnlocked && count > 20 ? 20 : count;
  const formats = [
    ["quickbooks", "QuickBooks", "3 columns · MM/DD/YYYY"],
    ["xero", "Xero", "5 columns · DD/MM/YYYY"],
    ["standard", "Standard CSV", "7 columns · YYYY-MM-DD"],
  ] as const;
  const selectedFormat = formats.find(([mode]) => mode === exportMode)!;
  const money = (value: number) =>
    value.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const wideTotals = parsed && [parsed.totalCredits, parsed.totalDebits, parsed.netFlow]
    .some(value => money(value).length > 11);
  const button =
    "sf-btn inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-default";
  const secondary = `${button} border border-slate-200 bg-white hover:bg-slate-50`;
  const primary = `${button} bg-[#0066cc] text-white hover:bg-blue-700`;

  function reset() {
    revision.current++;
    setParsed(null);
    setReading(false);
    setSample(false);
    setFileName("");
    setNotice("");
    setProblem("");
    setPage(0);
  }

  async function load(files: File[]) {
    reset();
    if (files.length !== 1)
      return setProblem("Select one statement at a time.");
    const id = revision.current;
    setFileName(files[0].name);
    setReading(true);
    try {
      const result = await readStatement(files[0]);
      if (revision.current !== id) return;
      setParsed(result);
      trackSfEvent("ofx_import_ready", { surface: "tool_ofx_qbo" });
    } catch (error) {
      if (revision.current !== id) return;
      setProblem(
        error instanceof Error ? error.message : "Unable to open this file.",
      );
    } finally {
      if (revision.current === id) setReading(false);
    }
  }

  async function exportRows(action: "copy" | "download") {
    if (!parsed) return;
    const id = revision.current;
    const csv = exportOfxToCsv(parsed, exportMode, limit);
    if (action === "copy") {
      try {
        await navigator.clipboard.writeText(csv);
        if (id !== revision.current) return;
        setNotice(`${limit} rows copied.`);
      } catch {
        if (id === revision.current)
          setNotice("Clipboard unavailable. Download the CSV instead.");
        return;
      }
    } else {
      const url = URL.createObjectURL(
        new Blob([csv], { type: "text/csv;charset=utf-8;" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = `${fileName.replace(/\.[^.]+$/, "")}-${exportMode}${limit < count ? "-20row-preview" : ""}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`Download requested for ${limit} rows.`);
    }
    if (!sample)
      trackSfEvent("ofx_export_request", {
        surface: "tool_ofx_qbo",
        action,
        format: exportMode,
        preview: limit < count,
      });
  }

  return (
    <div className="min-h-screen bg-linear-to-b from-[#edf4fc] to-[#f8fafc] text-slate-950">
      <header className="border-b border-slate-200 bg-white/90">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-7">
          <Link
            href="/"
            className="flex items-center gap-2.5 font-semibold tracking-tight"
          >
            <span className="grid size-8 place-items-center rounded-[10px] bg-linear-to-b from-[#0a74e6] to-[#0058b3] text-white">
              S
            </span>
            StatementFlow
          </Link>
          <nav className="flex gap-3 text-xs font-medium text-slate-600 sm:gap-6 sm:text-sm">
            <Link
              className="hover:text-blue-700"
              href="/tools/quickbooks-csv-fixer"
            >
              CSV Fixer
            </Link>
            <Link className="hover:text-blue-700" href="/#workbench">
              PDF to Excel
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-7 lg:py-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight lg:text-4xl">
              OFX, QFX &amp; QBO to CSV
            </h1>
            <p className="mt-2 max-w-none text-slate-600">
              Check dates, amounts and totals against your bank file before
              export.
            </p>
          </div>
          <span className="flex items-center gap-2 text-sm font-medium text-slate-600">
            <LockKeyhole className="size-4 text-emerald-700" />
            File stays in your browser
          </span>
        </div>
        <div className="grid items-start gap-5 lg:grid-cols-[286px_minmax(0,1fr)] xl:grid-cols-[316px_minmax(0,1fr)]">
          <aside className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm xl:p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold">Bank file</h2>
              {!parsed && !reading && (
                <button
                  className="min-h-9 cursor-pointer rounded-lg bg-blue-50 px-3 text-sm font-semibold text-blue-800 hover:bg-blue-100"
                  onClick={() => {
                    reset();
                    setSample(true);
                    setFileName("Example.qbo");
                    setParsed(checkedStatement(SAMPLE_QBO_FILE));
                    requestAnimationFrame(() => formatOptions.current?.querySelector<HTMLInputElement>("input:checked")?.focus());
                  }}
                >
                  Try a sample
                </button>
              )}
            </div>
            <input
              ref={input}
              type="file"
              className="hidden"
              accept=".ofx,.qfx,.qbo,.xml,.txt"
              onChange={(e) => {
                const files = Array.from(e.target.files || []);
                e.target.value = "";
                if (files.length) void load(files);
              }}
            />
            <button
              ref={picker}
              onClick={() => input.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                void load(Array.from(e.dataTransfer.files));
              }}
              aria-label="Choose or drop a file"
              className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed px-3 text-sm hover:bg-blue-50 ${parsed ? "py-3" : "flex-col py-5"} ${isDragging ? "border-blue-600 bg-blue-100" : "border-blue-300 bg-blue-50/40"}`}
            >
              <ArrowUpFromLine
                className={`text-[#0066cc] ${parsed ? "size-4" : "size-6"}`}
              />
              <span className="font-semibold">
                {reading
                  ? "Reading…"
                  : parsed
                    ? "Replace file"
                    : "Choose or drop a file"}
              </span>
              {!parsed && (
                <span className="text-xs text-slate-600">
                  UTF-8 · 5 MB · Up to 5,000 rows
                </span>
              )}
            </button>
            {fileName && (
              <div className="mt-3 flex items-center gap-2 text-sm">
                <FileSpreadsheet className="size-4 shrink-0 text-slate-500" />
                <span
                  className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]"
                  title={fileName}
                >
                  {fileName}
                </span>
                <button
                  className="cursor-pointer rounded-lg p-2 text-slate-600 hover:bg-slate-100"
                  aria-label="Clear statement"
                  title="Clear statement"
                  onClick={() => {
                    reset();
                    picker.current?.focus();
                  }}
                >
                  <X className="size-4" />
                </button>
              </div>
            )}
            <fieldset
              ref={formatOptions}
              className={`mt-4 min-w-0 border-t border-slate-200 pt-4 ${parsed ? "" : "hidden lg:block"}`}
            >
              <legend className="float-left mb-3 w-full font-semibold">
                Export format
              </legend>
              {formats.map(([mode, label, hint]) => (
                <label
                  key={mode}
                  className={`mb-2 flex cursor-pointer items-start gap-3 rounded-xl border p-3 hover:border-blue-300 text-sm ${exportMode === mode ? "border-blue-500 bg-blue-50/70" : "border-slate-200"}`}
                >
                  <input
                    type="radio"
                    name="export"
                    checked={mode === exportMode}
                    onChange={() => {
                      setExportMode(mode);
                      setNotice("");
                    }}
                    className="mt-1 accent-[#0066cc]"
                  />
                  <span>
                    <strong>{label}</strong>
                    <span className="mt-0.5 block text-[13px] leading-5 text-slate-600">
                      {hint}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {!isProUnlocked && (!parsed || limit < count) && (
              <p className="mt-2 text-[13px] leading-5 text-slate-600">
                Export up to 20 rows free. A one-time $29 license unlocks all
                rows.
              </p>
            )}
          </aside>
          <section
            className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
            aria-label="Statement review"
          >
            {!parsed ? (
              <div className="mx-auto grid max-w-lg content-center gap-5 px-5 py-9 sm:p-10 lg:min-h-[508px]">
                {problem ? (
                  <CircleAlert className="size-9 text-amber-700" />
                ) : (
                  <FileCheck2 className="size-9 text-[#0066cc]" />
                )}
                <h2 className="text-2xl font-semibold tracking-tight">
                  {problem
                    ? "Statement not imported"
                    : reading
                      ? "Checking transactions…"
                      : "What the report checks"}
                </h2>
                {problem ? (
                  <p role="alert" className="text-slate-700">
                    {problem}
                  </p>
                ) : (
                  !reading && (
                    <>
                      <ul className="space-y-4 text-sm text-slate-600">
                        <li className="flex gap-3">
                          <ListChecks className="size-5 shrink-0 text-blue-700" />
                          <span>
                            <b className="mb-1 block text-slate-900">
                              Transaction details
                            </b>
                            Match each posting date and signed amount to the
                            file. Flag repeated transaction IDs.
                          </span>
                        </li>
                        <li className="flex gap-3">
                          <Scale className="size-5 shrink-0 text-blue-700" />
                          <span>
                            <b className="mb-1 block text-slate-900">
                              Statement totals
                            </b>
                            Compare the row count, credits, debits and net
                            change before creating a CSV.
                          </span>
                        </li>
                      </ul>
                      <p className="border-t border-slate-200 pt-4 text-sm text-slate-600">
                        Choose one account and one currency per file.
                      </p>
                    </>
                  )
                )}
                {!reading && (
                  <button
                    className={`${primary} justify-self-start`}
                    onClick={() => input.current?.click()}
                  >
                    {problem ? "Choose another file" : "Select statement"}
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="p-4 xl:p-6">
                  <div className="sf-report" data-state="match" role="status">
                    <CircleCheck aria-hidden="true" />
                    <div>
                      <h2>{sample ? "Sample · " : ""}Source check passed</h2>
                      <p>
                        Dates, signed amounts, row count and totals match the
                        file.
                      </p>
                    </div>
                    <div className="sf-report-result">
                      <span>Rows checked</span>
                      <strong>
                        {count.toLocaleString("en-US")} /{" "}
                        {count.toLocaleString("en-US")}
                      </strong>
                    </div>
                  </div>
                  <dl className={`mt-5 grid divide-slate-200 tabular-nums ${wideTotals ? "divide-y" : "grid-cols-3 divide-x"}`}>
                    {(
                      [
                        [
                          "Money in",
                          parsed.totalCredits,
                          ArrowDownLeft,
                          "text-emerald-700",
                        ],
                        [
                          "Money out",
                          parsed.totalDebits,
                          ArrowUpRight,
                          "text-slate-900",
                        ],
                        ["Net change", parsed.netFlow, Scale, "text-[#005cb9]"],
                      ] as const
                    ).map(([name, value, Icon, color]) => (
                      <div
                        key={name}
                        className={wideTotals ? "flex flex-wrap items-center justify-between gap-x-3 py-1.5" : "min-w-0 px-2 first:pl-0 last:pr-0 sm:px-5"}
                      >
                        <dt className="flex items-center gap-1.5 text-xs text-slate-600 sm:text-sm">
                          <Icon className={`hidden size-4 sm:block ${color}`} />
                          {name}
                        </dt>
                        <dd
                          className={`font-semibold tracking-tight ${wideTotals ? "sm:text-lg" : "mt-1 [overflow-wrap:anywhere] sm:text-2xl xl:text-[27px]"} ${color}`}
                        >
                          {money(value)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-4 xl:px-6">
                  <div>
                    <h3 className="text-lg font-semibold">
                      Transactions{" "}
                      <span className="ml-1 text-sm font-medium text-slate-600">
                        {parsed.currency}
                      </span>
                    </h3>
                    <p className="mt-1 text-[13px] text-slate-600 [overflow-wrap:anywhere]">
                      {parsed.format}
                      {parsed.accountIdMasked !== "N/A" &&
                        ` · ${parsed.accountIdMasked}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      className={secondary}
                      onClick={() => void exportRows("copy")}
                    >
                      <Copy className="size-4" />
                      Copy {limit < count ? "preview" : "CSV"}
                    </button>
                    <button
                      className={primary}
                      onClick={() => void exportRows("download")}
                    >
                      <Download className="size-4" />
                      {limit < count ? "Download 20 rows" : "Download CSV"}
                    </button>
                  </div>
                </div>
                {limit < count && (
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-50 px-4 py-3 text-sm">
                    Exporting the first 20 of {count} rows. Totals cover all
                    rows.
                    <button
                      disabled={openingCheckout}
                      className={secondary}
                      onClick={() => void handleQuickProUpgrade()}
                    >
                      Unlock all rows · $29
                    </button>
                  </div>
                )}
                <div
                  role="status"
                  className="bg-blue-50 px-5 py-2 text-sm text-blue-800 empty:hidden"
                >
                  {notice}
                </div>
                <div role="region" aria-label="Transactions" tabIndex={0} className="max-h-96 overflow-auto focus-visible:-outline-offset-2">
                  <table className="sf-bank-table w-full text-left text-sm tabular-nums">
                    <thead className="sticky top-0 bg-slate-50 text-[13px] text-slate-600">
                      <tr>
                        <th>Posted</th>
                        <th>Payee</th>
                        <th className="hidden sm:table-cell">Memo</th>
                        <th className="text-right">
                          Amount ({parsed.currency})
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {parsed.transactions
                        .slice(page * 50, page * 50 + 50)
                        .map((row, i) => (
                          <tr
                            key={i}
                            className="border-t border-slate-100 hover:bg-slate-50"
                          >
                            <td className="whitespace-nowrap text-slate-600">
                              {row.dateIso}
                            </td>
                            <td className="max-w-56 font-medium [overflow-wrap:anywhere]">
                              {row.name}
                              <span className="block font-normal text-slate-600 sm:hidden">
                                {row.memo}
                              </span>
                            </td>
                            <td className="hidden max-w-56 text-slate-600 [overflow-wrap:anywhere] sm:table-cell">
                              {row.memo || "—"}
                            </td>
                            <td
                              className={`whitespace-nowrap text-right font-semibold ${row.amount > 0 ? "text-emerald-700" : "text-slate-900"}`}
                            >
                              {row.amount > 0 && "+"}
                              {money(row.amount)}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
                {count > 50 && (
                  <div className="flex items-center justify-between p-4 text-sm">
                    <button
                      className={secondary}
                      disabled={!page}
                      onClick={() => setPage(page - 1)}
                    >
                      Previous
                    </button>
                    {page * 50 + 1}–{Math.min(count, page * 50 + 50)} of {count}
                    <button
                      className={secondary}
                      disabled={(page + 1) * 50 >= count}
                      onClick={() => setPage(page + 1)}
                    >
                      Next
                    </button>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/60 px-4 py-3.5 text-[13px] text-slate-600 xl:px-6">
                  <span className="flex items-center gap-2 font-medium">
                    <FileSpreadsheet className="size-4" />
                    {selectedFormat[1]} · {selectedFormat[2]}
                  </span>
                  {parsed.ledgerBalance !== null && (
                    <span>
                      Bank balance
                      {parsed.balanceDate && ` on ${parsed.balanceDate}`}:{" "}
                      {parsed.currency} {money(parsed.ledgerBalance)}
                    </span>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
