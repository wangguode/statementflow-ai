"use client";

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  CircleAlert,
  CloudOff,
  Download,
  FileSpreadsheet,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  fixBankCsv,
  SAMPLE_MESSY_BANK_CSV,
  type DateOutputFormat,
  type FixerOptions,
  type TargetSoftware,
} from "@/lib/csv-fixer";
import { trackSfEvent } from "@/lib/telemetry";

// The static sample must not accept edits before React owns the textarea.
const subscribeToHydration = () => () => {};

export default function CsvFixerClient() {
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const router = useRouter();
  const [rawCsv, setRawCsv] = useState<string>(SAMPLE_MESSY_BANK_CSV);
  const [fileName, setFileName] = useState<string>(
    "sample-messy-bank-export.csv",
  );
  const [target, setTarget] = useState<TargetSoftware>("quickbooks_3col");
  const [dateFormat, setDateFormat] = useState<DateOutputFormat>("MM/DD/YYYY");
  const [sourceDateOrder, setSourceDateOrder] = useState<
    "auto" | "MDY" | "DMY"
  >("auto");
  const [invertSigns, setInvertSigns] = useState<boolean>(false);
  const [stripSpecialChars, setStripSpecialChars] = useState<boolean>(false);
  const [dropZeroRows, setDropZeroRows] = useState<boolean>(false);
  const [deduplicateRows, setDeduplicateRows] = useState(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [notice, setNotice] = useState<{
    result: typeof result;
    text: string;
  } | null>(null);
  const [fileError, setFileError] = useState("");
  const generation = useRef(0);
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
      surface: "tool_csv_fixer",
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
      source: "tool_csv_fixer",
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
      // fallback
    } finally {
      setOpeningCheckout(false);
    }
    router.push("/#pricing");
  };

  const options: FixerOptions = useMemo(
    () => ({
      target,
      dateFormat,
      sourceDateOrder,
      invertSigns,
      stripSpecialChars,
      dropZeroRows,
      deduplicateRows,
    }),
    [
      target,
      dateFormat,
      sourceDateOrder,
      invertSigns,
      stripSpecialChars,
      dropZeroRows,
      deduplicateRows,
    ],
  );

  const result = useMemo(() => fixBankCsv(rawCsv, options), [rawCsv, options]);

  const replaceSource = (value: string, name: string) => {
    generation.current++;
    setNotice(null);
    setFileError("");
    setSourceDateOrder("auto");
    setRawCsv(value);
    setFileName(name);
  };

  const loadFiles = async (files: FileList) => {
    if (!files.length) return;
    replaceSource("", "");
    const id = generation.current;
    if (files.length !== 1) return setFileError("Choose one CSV at a time.");
    const file = files[0];
    try {
      const source = await file.text();
      if (id !== generation.current) return;
      if (!source.trim() || /[\x00\uFFFD]/.test(source)) {
        return setFileError("Choose a nonempty UTF-8 CSV file.");
      }
      replaceSource(source, file.name);
    } catch {
      if (id === generation.current)
        setFileError("Cannot read that file. Try again or paste the CSV.");
    }
  };

  const { diagnostics, rows, outputCsv } = result;
  const isOverFreeCap =
    !isProUnlocked && rawCsv !== SAMPLE_MESSY_BANK_CSV && rows.length > 20;
  const effectiveCsvOutput = isOverFreeCap
    ? outputCsv.split("\r\n", 21).join("\r\n")
    : outputCsv;
  const handleDownload = () => {
    if (!effectiveCsvOutput) return;
    const blob = new Blob([effectiveCsvOutput], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const base = fileName.replace(/\.[^.]+$/, "");
    const suffix =
      target === "quickbooks_3col" ? "quickbooks-clean" : "xero-clean";
    a.href = url;
    a.download = isOverFreeCap
      ? `${base}-${suffix}-20row-preview.csv`
      : `${base}-${suffix}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice({
      result,
      text: isOverFreeCap
        ? "Downloaded the first 20 rows."
        : "CSV download started.",
    });
  };

  const handleCopy = async () => {
    if (!effectiveCsvOutput) return;
    try {
      await navigator.clipboard.writeText(effectiveCsvOutput);
      setNotice({
        result,
        text: isOverFreeCap ? "Copied the first 20 rows." : "CSV copied.",
      });
    } catch {
      setNotice({
        result,
        text: "Clipboard unavailable. Download the CSV instead.",
      });
    }
  };

  const money = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const card =
    "rounded-2xl border border-[#d8e1ee] bg-white shadow-[0_5px_18px_#38578b08]";
  const select =
    "block mt-2 w-full rounded-lg border border-[#d8e1ee] bg-white px-2 py-2 text-sm";
  const blocked = diagnostics.warnings.length > 0;
  const example = rawCsv === SAMPLE_MESSY_BANK_CSV;
  return (
    <div className="min-h-screen bg-linear-to-b from-[#eaf3ff] via-[#f6faff] to-[#f6faff] font-sans text-[#151f32] tabular-nums [&_button:enabled]:cursor-pointer [&_button:disabled]:opacity-50 [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-[#195bd1]">
      <header className="border-b border-[#d8e1ee] bg-white/85 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <Link
            href="/"
            className="flex items-center gap-2 font-bold tracking-tight"
          >
            <FileSpreadsheet size={22} color="#195bd1" />
            StatementFlow
          </Link>
          <nav className="flex items-center gap-6 text-sm text-[#374a66]">
            <Link
              href="/tools/ofx-qbo-to-csv"
              className="hidden sm:flex items-center gap-1 hover:underline"
            >
              OFX / QBO to CSV <ArrowUpRight size={15} />
            </Link>
            <Link
              href="/#workbench"
              className="flex gap-2 items-center hover:underline"
            >
              <ArrowLeft size={15} /> PDF to Excel
            </Link>
          </nav>
        </div>
      </header>
      <main className="max-w-7xl mx-auto p-6 lg:py-8">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">
              QuickBooks &amp; Xero CSV fixer
            </h1>
            <p className="mt-2 text-[15px] text-[#51627a]">
              Check dates and amounts before importing your bank transactions.
            </p>
          </div>
          <span className="flex items-center gap-2 text-sm text-[#39587f]">
            <CloudOff size={17} /> {ready ? "CSV stays in this browser" : "Loading CSV editor…"}
          </span>
        </div>
        <fieldset
          disabled={!ready}
          aria-busy={!ready}
          aria-label="CSV editor"
          className="grid min-w-0 lg:grid-cols-[minmax(350px,0.82fr)_minmax(0,1.4fr)] gap-5 items-start"
        >
          <section className={`${card} p-5 space-y-4 min-w-0`}>
            <div className="flex justify-between items-center">
              <h2 className="font-semibold">Source CSV</h2>
              <button
                type="button"
                onClick={() =>
                  replaceSource(
                    SAMPLE_MESSY_BANK_CSV,
                    "sample-messy-bank-export.csv",
                  )
                }
                className="text-sm text-[#195bd1] hover:underline"
              >
                Load sample
              </button>
            </div>
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                void loadFiles(e.dataTransfer.files);
              }}
              className={`block rounded-xl border border-dashed p-4 cursor-pointer text-center focus-within:ring-2 focus-within:ring-blue-600 ${isDragging ? "bg-blue-100 border-blue-500" : "bg-[#f6faff] border-[#a7c3ec]"}`}
            >
              <input
                type="file"
                accept=".csv,.txt,.tsv,text/csv"
                aria-label="Choose CSV"
                className="sr-only"
                onChange={(e) => {
                  if (e.target.files) void loadFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <span className="flex items-center justify-center gap-2 text-sm font-semibold text-[#195bd1]">
                <Upload size={16} /> Choose a file or drop it here
              </span>
              <span className="block mt-1.5 text-xs text-[#51627a] truncate">
                {fileName || "CSV or TSV · UTF-8"}
              </span>
            </label>
            {fileError && (
              <p role="alert" className="text-sm text-red-800">
                {fileError}
              </p>
            )}
            <textarea
              aria-label="Raw CSV input"
              spellCheck={false}
              value={rawCsv}
              rows={6}
              wrap="off"
              placeholder="Paste CSV with a header row…"
              onChange={(e) => {
                generation.current++;
                setFileError("");
                setRawCsv(e.target.value);
                setFileName("edited.csv");
                setSourceDateOrder("auto");
              }}
              className="block resize-y w-full border border-[#d8e1ee] rounded-xl text-xs leading-5 font-mono p-3"
            />
            <h2 className="font-semibold">Import settings</h2>
            <div className="flex rounded-xl bg-[#eef4fc] p-1">
              {(["quickbooks_3col", "xero_5col"] as const).map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={target === value}
                  onClick={() => {
                    setTarget(value);
                    setDateFormat(
                      value === "quickbooks_3col" ? "MM/DD/YYYY" : "DD/MM/YYYY",
                    );
                  }}
                  className="flex-1 text-sm py-2 rounded-lg font-medium text-[#51627a] aria-pressed:text-[#195bd1] aria-pressed:bg-white aria-pressed:shadow-sm"
                >
                  {value === "quickbooks_3col" ? "QuickBooks" : "Xero"}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <label>
                Source date order
                <select
                  className={select}
                  value={sourceDateOrder}
                  onChange={(e) =>
                    setSourceDateOrder(
                      e.target.value as FixerOptions["sourceDateOrder"],
                    )
                  }
                >
                  <option value="auto">Auto-detect</option>
                  <option value="MDY">Month first</option>
                  <option value="DMY">Day first</option>
                </select>
              </label>
              <label>
                Output date
                <select
                  className={select}
                  value={dateFormat}
                  onChange={(e) =>
                    setDateFormat(e.target.value as DateOutputFormat)
                  }
                >
                  {(["MM/DD/YYYY", "DD/MM/YYYY", "YYYY-MM-DD"] as const).map(
                    (value) => (
                      <option key={value}>{value}</option>
                    ),
                  )}
                </select>
              </label>
            </div>
            <details className="text-sm border-t border-[#d8e1ee] pt-3">
              <summary className="cursor-pointer font-medium">
                Cleanup rules ·{" "}
                {
                  [
                    invertSigns,
                    stripSpecialChars,
                    dropZeroRows,
                    deduplicateRows,
                  ].filter(Boolean).length
                }{" "}
                active
              </summary>
              {(
                [
                  ["Reverse amount signs", invertSigns, setInvertSigns],
                  [
                    "Strip # * ^ | ~ and backticks",
                    stripSpecialChars,
                    setStripSpecialChars,
                  ],
                  ["Skip zero amounts", dropZeroRows, setDropZeroRows],
                  [
                    "Remove identical source records",
                    deduplicateRows,
                    setDeduplicateRows,
                  ],
                ] as const
              ).map(([name, value, change]) => (
                <label key={name} className="flex gap-2 mt-3">
                  <input
                    type="checkbox"
                    checked={value}
                    onChange={(e) => change(e.target.checked)}
                  />
                  {name}
                </label>
              ))}
            </details>
          </section>
          <section className={`${card} min-w-0 overflow-hidden`}>
            <div className="flex items-center flex-wrap justify-between gap-3 p-5">
              <h2 className="font-semibold">
                {example ? "Sample preview" : "Import preview"}
              </h2>
              <div className="flex flex-wrap gap-2 text-sm font-medium">
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={!outputCsv}
                  className="border border-[#d8e1ee] hover:bg-[#f6faff] rounded-lg px-3 py-2"
                >
                  Copy CSV
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={!outputCsv}
                  className="flex items-center gap-2 rounded-lg bg-[#151f32] text-white px-4 py-2 hover:bg-[#25416d]"
                >
                  <Download size={16} />
                  {isOverFreeCap ? "Download 20 rows" : "Download CSV"}
                </button>
              </div>
            </div>
            {blocked && rawCsv.trim() && (
              <div
                role="alert"
                className="mx-5 mb-4 rounded-xl border border-amber-200 bg-amber-50 text-amber-950 p-4 text-sm space-y-1.5"
              >
                <h3 className="flex items-center gap-2 font-semibold">
                  <CircleAlert size={16} />
                  Export paused
                  {diagnostics.blockedRecords
                    ? ` · ${diagnostics.blockedRecords} to review`
                    : ""}
                </h3>
                {diagnostics.warnings.map((issue) => (
                  <p key={issue}>{issue}</p>
                ))}
                {diagnostics.needsDateOrder && (
                  <div className="flex gap-2 pt-1">
                    {(["MDY", "DMY"] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        className="bg-white rounded-lg border border-amber-300 px-3 py-1.5"
                        onClick={() => setSourceDateOrder(value)}
                      >
                        {value === "MDY" ? "Use month first" : "Use day first"}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div
              role="status"
              className="text-sm px-5 text-[#195bd1] empty:hidden mb-3"
            >
              {notice?.result === result ? notice.text : null}
            </div>
            <dl className="grid grid-cols-2 xl:grid-cols-4 gap-3 px-5 pb-5">
              {[
                ["Rows shown", rows.length],
                ["Credits", money.format(diagnostics.totalCredits)],
                ["Debits", money.format(diagnostics.totalDebits)],
                ["Net amount", money.format(diagnostics.netFlow)],
              ].map(([label, value], i) => (
                <div key={label}>
                  <dt className="text-xs text-[#51627a]">
                    {i === 0 ? "Parsed rows" : label}
                  </dt>
                  <dd className="text-xl font-semibold mt-1 [overflow-wrap:anywhere]">
                    {i !== 0 && (blocked || !rows.length) ? "—" : value}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="overflow-auto max-h-[420px]">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 text-[#51627a] bg-[#f1f6fd]">
                  <tr>
                    {(target === "quickbooks_3col"
                      ? ["Date", "Description", "Amount"]
                      : ["Date", "Amount", "Payee", "Description", "Reference"]
                    ).map((name) => (
                      <th
                        className={`py-3 px-5 font-medium ${name === "Amount" ? "text-right" : ""}`}
                        key={name}
                      >
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e8eef6]">
                  {rows.slice(0, 100).map((row, i) => (
                    <tr key={i} className="hover:bg-blue-50/60">
                      {(target === "quickbooks_3col"
                        ? [row.date, row.description, row.amount]
                        : [
                            row.date,
                            row.amount,
                            row.payee,
                            row.description,
                            row.reference,
                          ]
                      ).map((cell, j) => (
                        <td
                          key={j}
                          className={`px-5 py-3.5 ${typeof cell === "number" ? "text-right whitespace-nowrap font-medium" : j === 0 ? "whitespace-nowrap" : "min-w-36 [overflow-wrap:anywhere]"}`}
                        >
                          {typeof cell === "number" ? money.format(cell) : cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!rows.length && (
              <p className="p-6 text-sm text-[#51627a] text-center">
                {blocked && rawCsv.trim()
                  ? "Resolve the source issues above to continue."
                  : "No transactions to export."}
              </p>
            )}
            <div className="p-5 border-t border-[#d8e1ee] text-xs text-[#51627a] leading-5">
              {rows.length > 100 && <p>Showing the first 100 rows.</p>}
              {rawCsv.trim() && (
                <p>
                  {diagnostics.delimiter === "TAB"
                    ? "Tab"
                    : diagnostics.delimiter === ";"
                      ? "Semicolon"
                      : "Comma"}{" "}
                  separated · {diagnostics.fixedCounts.datesNormalized} dates
                  reformatted · {diagnostics.fixedCounts.splitColumnsMerged}{" "}
                  debit/credit pairs merged · {diagnostics.zeroRowsRemoved} zero
                  rows skipped · {diagnostics.fixedCounts.duplicatesRemoved}{" "}
                  duplicates removed
                </p>
              )}
              {isOverFreeCap && !blocked && (
                <p className="mt-3 text-sm">
                  Free exports include the first 20 rows.{" "}
                  <button
                    disabled={openingCheckout}
                    onClick={() => void handleQuickProUpgrade()}
                    className="font-semibold text-[#195bd1] hover:underline"
                  >
                    {openingCheckout ? "Opening…" : "Unlock all rows · $29"}
                  </button>
                </p>
              )}
            </div>
          </section>
        </fieldset>
      </main>
    </div>
  );
}
