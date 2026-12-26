"use client";

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  ScanLine,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { FAQ_ITEMS } from "@/components/statement-copy";
import { StatementExample } from "@/components/statement-example";
import { SAMPLE_PRESETS, findSampleById } from "@/lib/samples";
import { trackSfEvent } from "@/lib/telemetry";
import { PSEO_BANK_ENTRIES, findPseoBankBySlug } from "@/lib/pseo-banks";
import { computeReconciliation } from "@/lib/schema";
import { INFERRED_BALANCE, parseDocumentHeuristically } from "@/lib/heuristic-parser";
import { extractWithAISafety } from "@/lib/ai-extractor";
import {
  buildCsvContent,
  buildExcelXlsxBytes,
  buildQuickBooksCsvContent,
  buildXeroCsvContent,
  triggerBrowserDownload,
} from "@/lib/export-utils";
import {
  AISettingsModal,
  CheckoutModal,
  RestoreLicenseModal,
} from "@/components/modals";
import type {
  AIConfigSettings,
  BillingState,
  ExtractionResult,
  PlanTier,
  TransactionCategory,
  TransactionItem,
} from "@/types/statement";

const STORAGE_KEY_AI = "statementflow_ai_config_v1";
const STORAGE_KEY_BILLING = "statementflow_billing_v1";
const STORAGE_KEY_RECENT = "statementflow_recent_ledgers_v1";

interface RecentLedgerItem {
  id: string;
  savedAt: string;
  rawText: string;
  result: ExtractionResult;
}

const DEFAULT_AI_CONFIG: AIConfigSettings = {
  provider: "demo",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
};

const DEFAULT_BILLING: BillingState = {
  plan: "free",
  creditsUsed: 0,
  creditsLimit: 2,
};

/**
 * 零 Cookie、零个人数据的轻量转化漏斗埋点，自动携带跨页持久化的 UTM 归因参数
 */
function trackFunnelEvent(
  event: string,
  meta?: Record<string, string | number | boolean>
) {
  trackSfEvent(event, meta);
}

const ALL_CATEGORIES: TransactionCategory[] = [
  "Revenue & Payouts",
  "Cloud & SaaS",
  "Payroll & Contractors",
  "Office & Operations",
  "Marketing & Ads",
  "Travel & Meals",
  "Taxes & Fees",
  "Equipment & Hardware",
  "Transfer",
  "Uncategorized",
];

const PIPELINE_STAGES = [
  {
    stepWord: "First",
    title: "Open a file",
    shareClass: "lg:col-span-3",
    bgClass: "bg-[#141413] text-[#f5f5f7]",
    detail:
      "Open one text PDF, CSV or TXT file locally. Scans and batch merging require cloud processing.",
  },
  {
    stepWord: "Second",
    title: "Review entries",
    shareClass: "lg:col-span-3",
    bgClass: "bg-[#0066cc] text-white",
    detail:
      "Check transaction dates, merchants and amounts. Correct any credit or debit marked the wrong way.",
  },
  {
    stepWord: "Third",
    title: "Compare balances",
    shareClass: "lg:col-span-3",
    bgClass: "bg-[#262624] text-[#f5f5f7]",
    detail:
      "Compare the calculated closing balance to the statement. Check any estimated balances against the original.",
  },
  {
    stepWord: "Fourth",
    title: "Export your rows",
    shareClass: "lg:col-span-3",
    bgClass: "bg-[#cfcec9] text-[#141413]",
    detail:
      "Export both sheets to Excel, or choose CSV for QuickBooks or Xero.",
  },
];

const ARCHIVAL_PLATES = [
  {
    src: "/assets/specimen-sheet-of-bank-note-engraving.jpg",
    width: 2848,
    height: 3713,
    alt: "Specimen Sheet of Bank Note Engraving by Asher Brown Durand, circa 1828",
    title: "Bank Note Engraving Specimen, ca. 1828",
    caption:
      "Asher Brown Durand copperplate engraving proof. Before digital schemas, financial authenticity relied on geometric lathe work.",
    spanClass: "lg:col-span-5",
    aspectClass: "aspect-[4/5]",
  },
  {
    src: "/assets/1000-bill-for-the-greenwich-bank-the.jpg",
    width: 2391,
    height: 1053,
    alt: "$1000 Bill for The Greenwich Bank, The City of New York, circa 1828",
    title: "Greenwich Bank $1,000 Draft, New York",
    caption:
      "High-denomination clearing instrument requiring dual-signature ledger verification across Manhattan merchant banks.",
    spanClass: "lg:col-span-7",
    aspectClass: "aspect-[16/9]",
  },
  {
    src: "/assets/first-merchant-s-exchange-new-york-plan.jpg",
    width: 3004,
    height: 3719,
    alt: "First Merchant's Exchange, New York: plan of main floor by Alexander Jackson Davis, 1826",
    title: "First Merchant's Exchange Floor Plan, 1826",
    caption:
      "Alexander Jackson Davis architectural drawing of Wall Street's central settlement rotunda and counting chambers.",
    spanClass: "lg:col-span-6",
    aspectClass: "aspect-[5/4]",
  },
  {
    src: "/assets/new-york-stock-exchange-new-york-new.jpg",
    width: 1920,
    height: 2484,
    alt: "New York Stock Exchange trading floor photographed by Carol M. Highsmith",
    title: "New York Exchange Settlement Floor",
    caption:
      "Modern high-volume clearing floor where manual paper tickets gave way to automated electronic reconciliation.",
    spanClass: "lg:col-span-6",
    aspectClass: "aspect-[5/4]",
  },
];

function formatMoney(amount: number, currency = "USD"): string {
  const symbolMap: Record<string, string> = {
    USD: "$",
    GBP: "£",
    EUR: "€",
    CAD: "CA$",
    AUD: "A$",
  };
  const sym = symbolMap[currency.toUpperCase()] ?? `${currency} `;
  const absFormatted = Math.abs(amount).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return amount < 0 ? `-${sym}${absFormatted}` : `${sym}${absFormatted}`;
}

// Read-only illustration: no extraction, saved ledger or funnel event until opened.
function SamplePreview({ sample, onOpen }: {
  sample: (typeof SAMPLE_PRESETS)[number];
  onOpen: () => void;
}) {
  const { currency, transactions, reconciliation: summary, documentType } = sample.result;
  const money = (amount: number) => formatMoney(amount, currency);
  const rows = transactions.slice(0, 4);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="text-sm font-semibold text-blue-700">Sample preview · Synthetic data</span>
          <h3 className="mt-0.5 text-xl font-semibold">{sample.name}</h3>
        </div>
        <button type="button" onClick={onOpen} className="sf-btn inline-flex min-h-11 items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 text-sm font-semibold text-blue-800 hover:bg-blue-100">
          Open sample <ArrowUpRight className="size-4" />
        </button>
      </div>
      <dl className="grid grid-cols-2 gap-y-3 rounded-xl border border-slate-200 bg-slate-50 py-4 sm:grid-cols-3">
        <div className="px-3 sm:px-5">
          <dt className="text-sm text-slate-600">Calculated total</dt>
          <dd className="mt-1 text-lg font-semibold sm:text-xl">{money(summary.calculatedClosing)}</dd>
        </div>
        <div className="border-l border-slate-200 px-3 sm:px-5">
          <dt className="text-sm text-slate-600">{documentType === "bank_statement" ? "Closing balance" : "Total due"}</dt>
          <dd className="mt-1 text-lg font-semibold sm:text-xl">{money(summary.closingBalance)}</dd>
        </div>
        <div className="col-span-2 flex items-center justify-between px-3 sm:col-auto sm:block sm:border-l sm:border-slate-200 sm:px-5">
          <dt className="text-sm text-slate-600">Difference</dt>
          <dd className={`flex items-center gap-2 text-lg font-semibold sm:mt-1 sm:text-xl ${summary.isBalanced ? "text-emerald-800" : "text-rose-800"}`}>
            {summary.isBalanced && <CheckCircle2 className="size-5" />}{money(summary.discrepancy)}
          </dd>
        </div>
      </dl>
      <div className="overflow-hidden rounded-lg border border-slate-200">
        <table className="w-full text-left text-sm" aria-label="Sample transactions">
          <thead className="bg-slate-50 text-[13px] text-slate-600">
            <tr className="[&>th]:px-3 [&>th]:py-2.5 [&>th]:font-medium">
              <th className="hidden sm:table-cell">Date</th>
              <th>Merchant</th>
              <th className="hidden sm:table-cell">Category</th>
              <th className="text-right">Amount ({currency})</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(tx => (
              <tr key={tx.id} className="border-t border-slate-200 [&>td]:px-3 [&>td]:py-3">
                <td className="hidden text-slate-600 sm:table-cell">{tx.date}</td>
                <td className="font-medium">{tx.merchant}</td>
                <td className="hidden text-slate-600 sm:table-cell">{tx.category}</td>
                <td className={`text-right font-semibold whitespace-nowrap ${tx.type === "credit" ? "text-emerald-800" : ""}`}>
                  {tx.type === "credit" ? "+" : "−"}{money(tx.amount)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="flex max-w-none items-start gap-2 text-sm text-slate-600">
        <FileSpreadsheet className="mt-0.5 size-4 shrink-0 text-emerald-800" />
        {rows.length} of {transactions.length} rows shown. Export the unedited sample to try both Excel sheets.
      </p>
    </div>
  );
}

// 静态导出与首次水合使用同一份默认值；之后才展示浏览器保存的设置。
const subscribeToHydration = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

export function StatementWorkbench() {
  const hydrated = useSyncExternalStore(subscribeToHydration, clientSnapshot, serverSnapshot);
  // 当前选中的预设样本与输入源模式（支持从 /convert/[slug]?bank=... 深链自动预载入）
  const [selectedSampleId, setSelectedSampleId] = useState<string>(
    SAMPLE_PRESETS[0].id
  );
  const [inputMode, setInputMode] = useState<"sample" | "upload" | "paste">(
    "paste"
  );
  const [customRawText, setCustomRawText] = useState("");
  const [uploadedFileName, setUploadedFileName] = useState<string>("");
  const [uploadedPdfBase64, setUploadedPdfBase64] = useState<string>("");
  const [uploadedPageImages, setUploadedPageImages] = useState<string[]>([]);

  // 当前结构化提取结果（支持行内实时编辑与重算）
  const [extraction, setExtraction] = useState<ExtractionResult>(() => {
    const preset = SAMPLE_PRESETS[0];
    return {
      ...preset.result,
      meta: {
        modeUsed: "demo_sample",
        providerName: "Synthetic sample",
        modelName: "Deterministic Ledger Engine",
        latencyMs: 0,
        warnings: [],
      },
    };
  });

  // 过滤与检索状态
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");

  // AI 配置与计费状态（惰性初始化）
  const [storedAiConfig, setAiConfig] = useState<AIConfigSettings>(() => {
    if (typeof window === "undefined") return DEFAULT_AI_CONFIG;
    try {
      const savedAi = window.localStorage.getItem(STORAGE_KEY_AI);
      return savedAi
        ? { ...DEFAULT_AI_CONFIG, ...JSON.parse(savedAi) }
        : DEFAULT_AI_CONFIG;
    } catch {
      return DEFAULT_AI_CONFIG;
    }
  });
  const [storedBilling, setBilling] = useState<BillingState>(() => {
    if (typeof window === "undefined") return DEFAULT_BILLING;
    try {
      const savedBilling = window.localStorage.getItem(STORAGE_KEY_BILLING);
      return savedBilling
        ? { ...DEFAULT_BILLING, ...JSON.parse(savedBilling) }
        : DEFAULT_BILLING;
    } catch {
      return DEFAULT_BILLING;
    }
  });
  const aiConfig = hydrated ? storedAiConfig : DEFAULT_AI_CONFIG;
  const billing = hydrated ? storedBilling : DEFAULT_BILLING;
  const [gateway] = useState<"creem" | "stripe">(
    "creem"
  );

  // 弹窗与交互反馈状态
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState<Exclude<
    PlanTier,
    "free"
  > | null>(null);
  const [checkoutReason, setCheckoutReason] = useState<string>("");
  const [directCheckoutLoading, setDirectCheckoutLoading] = useState<string | null>(null);
  const [engineMode, setEngineMode] = useState<"local_zero_upload" | "cloud_ai">(
    "local_zero_upload"
  );
  const [ledgerReady, setLedgerReady] = useState(false);
  const [rememberLedger, setRememberLedger] = useState(false);
  const inputRevision = useRef(0);
  const [isExtracting, setIsExtracting] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [batchFiles, setBatchFiles] = useState<{ name: string; text: string }[]>([]);
  const [extractProgress, setExtractProgress] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [notice, setStatusNotice] = useState<string | { problem: string; sourceLine?: number } | { exported: string }>("");
  const importFailed = typeof notice !== "string" && "problem" in notice;
  const statusNotice = typeof notice === "string" ? notice : importFailed ? notice.problem : "";
  const exportNotice = typeof notice !== "string" && "exported" in notice ? notice.exported : "";
  const reportProblem = (problem: string) => setStatusNotice({ problem });
  const editSource = () => {
    const field = document.querySelector<HTMLTextAreaElement>("#raw-statement-stream");
    if (!field) return;
    field.focus();
    if (!importFailed || !notice.sourceLine) return;
    const lines = field.value.split("\n");
    const index = notice.sourceLine - 1;
    const offset = lines.slice(0, index).reduce((n, row) => n + row.length + 1, 0);
    field.setSelectionRange(offset, offset + lines[index].length);
  };
  const [copiedJson, setCopiedJson] = useState(false);
  const [navDark, setNavDark] = useState(false);
  const [storedLedgers, setRecentLedgers] = useState<RecentLedgerItem[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY_RECENT);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as RecentLedgerItem[];
      return Array.isArray(parsed) ? parsed.slice(0, 8) : [];
    } catch {
      return [];
    }
  });
  const recentLedgers = hydrated ? storedLedgers : [];
  const [pilotLeadEmail, setPilotLeadEmail] = useState("");
  const [pilotLeadBank, setPilotLeadBank] = useState("");
  const [pilotSampleFile, setPilotSampleFile] = useState<{
    name: string;
    snippet: string;
  } | null>(null);
  const [pilotLeadLoading, setPilotLeadLoading] = useState(false);
  const [pilotLeadMsg, setPilotLeadMsg] = useState("");

  function persistRecentLedger(res: ExtractionResult, rawStream: string) {
    if (!rememberLedger) return;
    try {
      const keyId = `${res.institution}-${res.accountOrInvoiceNumber}-${res.statementPeriod}`
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .slice(0, 80);
      const entry: RecentLedgerItem = {
        id: keyId || `ledger-${Date.now()}`,
        savedAt: new Date().toISOString(),
        rawText: rawStream.slice(0, 24000),
        result: res,
      };
      setRecentLedgers((prev) => {
        const next = [entry, ...prev.filter((item) => item.id !== entry.id)].slice(0, 8);
        try {
          window.localStorage.setItem(STORAGE_KEY_RECENT, JSON.stringify(next));
        } catch {
          // 忽略浏览器配额溢出
        }
        return next;
      });
    } catch {
      // ignore
    }
  }

  function handleClearRecentLedgers() {
    setRememberLedger(false);
    setRecentLedgers([]);
    try {
      window.localStorage.removeItem(STORAGE_KEY_RECENT);
    } catch {
      // ignore
    }
    setStatusNotice("Cleared browser-local ledger history.");
  }

  async function handlePilotSampleAttach(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".pdf")) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const { extractTextFromPdfBytes } = await import("@/lib/client-pdf");
        const { text, pages, unreadablePages } = await extractTextFromPdfBytes(bytes);
        setPilotSampleFile({
          name: `${file.name} (${pages}p)`,
          snippet:
            !unreadablePages.length && text.trim().length > 20
              ? text.slice(0, 14000)
              : `[Scanned image PDF: ${pages} page(s), ${Math.round(file.size / 1024)}KB]`,
        });
      } else if (/\.(txt|csv|tsv)$/.test(lower)) {
        const text = await file.text().catch(() => "");
        setPilotSampleFile({
          name: file.name,
          snippet: text.slice(0, 14000),
        });
      }
    } catch {
      setPilotSampleFile({ name: file.name, snippet: "[Binary/Protected PDF]" });
    }
  }

  async function startDirectCheckout(
    targetPlan: Exclude<PlanTier, "free">,
    source: string
  ) {
    trackFunnelEvent("checkout_direct_click", { plan: targetPlan, source });
    setDirectCheckoutLoading(targetPlan);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan: targetPlan,
          email: billing.customerEmail || "",
          gateway,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          mode?: string;
          checkoutUrl?: string;
        };
        if (data.mode === "live_redirect" && data.checkoutUrl) {
          window.location.href = data.checkoutUrl;
          return;
        }
      }
      setCheckoutPlan(targetPlan);
    } catch {
      setCheckoutPlan(targetPlan);
    } finally {
      setDirectCheckoutLoading(null);
    }
  }

  async function handlePrePilotLeadSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!pilotLeadEmail.trim() || !pilotLeadBank.trim()) return;
    setPilotLeadLoading(true);
    setPilotLeadMsg("");
    try {
      const res = await fetch("/api/pre-pilot-lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: pilotLeadEmail.trim(),
          firmOrBank: pilotLeadBank.trim(),
          sampleFileName: pilotSampleFile?.name || undefined,
          sampleSnippet: pilotSampleFile?.snippet || undefined,
          notes: "Submitted from Pricing Free 4h Sample Proof card",
        }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !data.ok) {
        setPilotLeadMsg(data.error || "Could not submit right now. Email hello@statementflow.win directly.");
        return;
      }
      setPilotLeadMsg("Request received. Check your inbox and share only redacted or synthetic examples.");
      setPilotLeadEmail("");
      setPilotLeadBank("");
      setPilotSampleFile(null);
    } catch {
      setPilotLeadMsg("Network error — please email hello@statementflow.win.");
    } finally {
      setPilotLeadLoading(false);
    }
  }

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const firstMerchant = useRef<HTMLTextAreaElement>(null);
  const addRow = useRef<HTMLButtonElement>(null);
  const pressVideoRef = useRef<HTMLVideoElement | null>(null);

  // 承接 /convert/[slug] 银行专页首屏本地直传过来的 PDF 文本流与扫描件标记，无缝回填进工作台
  useEffect(() => {
    // Resolve bank links after hydration; never load a sample over a pending file.
    let bankSlug = new URLSearchParams(window.location.search).get("bank");
    try {
      const remembered = window.sessionStorage.getItem("sf_workspace_bank_v1");
      if (remembered) {
        window.sessionStorage.removeItem("sf_workspace_bank_v1");
        if (!bankSlug) bankSlug = remembered;
      }
    } catch {
      // ignore
    }
    const bank = bankSlug && findPseoBankBySlug(bankSlug);
    if (bank) queueMicrotask(() => setSelectedSampleId(bank.recommendedSampleId));
    try {
      const rawPending = window.sessionStorage.getItem("sf_pending_upload_v1");
      if (!rawPending) return;
      window.sessionStorage.removeItem("sf_pending_upload_v1");
      const parsed = JSON.parse(rawPending) as {
        fileName?: string;
        text?: string;
        batchParts?: Array<{ name: string; text: string }>;
        isScanned?: boolean;
      };
      const fname = parsed.fileName || "statement.pdf";
      queueMicrotask(() => {
        if (parsed.text && parsed.text.trim().length > 0) {
          setInputMode("upload");
          setUploadedFileName(fname);
          setCustomRawText(parsed.text);
          setBatchFiles(
            parsed.batchParts && parsed.batchParts.length > 0
              ? parsed.batchParts
              : [{ name: fname, text: parsed.text }]
          );
          const instantLocal = parseDocumentHeuristically(
            parsed.text,
            fname,
            "heuristic_fallback"
          );
          if (instantLocal.transactions.length > 0 && (parsed.batchParts?.length ?? 0) < 2) {
            setLedgerReady(true);
            setExtraction(instantLocal);
            setStatusNotice(
              `Read ${instantLocal.transactions.length} rows on this device. No document uploaded.`
            );
          } else if (instantLocal.sourceLine && (parsed.batchParts?.length ?? 0) < 2) {
            setLedgerReady(false);
            setStatusNotice({ problem: `${instantLocal.meta.warnings[0]} Nothing was uploaded.`, sourceLine: instantLocal.sourceLine });
          } else {
            setLedgerReady(false);
            setStatusNotice(
              `Loaded ${fname}. Review the source and choose how to extract it.`
            );
          }
        } else if (parsed.isScanned || parsed.fileName) {
          setInputMode("upload");
          setUploadedFileName(fname);
          setLedgerReady(false);
          setCustomRawText("");
          setStatusNotice(
            `Detected scanned/image statement (${fname}) with no embedded text layer — drop ${fname} directly into the uploader below to run Vision AI OCR.`
          );
        }
      });
    } catch {
      // ignore
    }
  }, []);

  // Creem 支付成功回跳或点击邮件跨设备激活链接（?restore_token=...）时自动服务端核验并持久解锁
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const restoreToken = params.get("restore_token")?.trim();
    const checkoutId = params.get("checkout_id")?.trim();

    if (restoreToken) {
      let cancelled = false;
      (async () => {
        try {
          const res = await fetch("/api/license/restore", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: restoreToken }),
          });
          if (!res.ok || cancelled) return;
          const data = (await res.json()) as {
            restored?: boolean;
            plan?: Exclude<PlanTier, "free">;
            email?: string;
            restoreToken?: string;
          };
          if (data.restored && data.plan && !cancelled) {
            const next: BillingState = {
              plan: data.plan,
              creditsUsed: 0,
              creditsLimit: 999999,
              customerEmail: data.email,
              restoreToken: data.restoreToken || restoreToken,
              activatedAt: new Date().toISOString(),
            };
            setBilling(next);
            localStorage.setItem(STORAGE_KEY_BILLING, JSON.stringify(next));
            setStatusNotice(
              `License restored (active) for ${data.email || "your workspace"} — unlimited conversions unlocked.`
            );
            params.delete("restore_token");
            const qs = params.toString();
            window.history.replaceState(
              {},
              "",
              qs ? `${window.location.pathname}?${qs}` : window.location.pathname
            );
          }
        } catch {
          // ignore
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    if (params.get("checkout") !== "success") return;
    if (!checkoutId) {
      queueMicrotask(() => {
        setRestoreModalOpen(true);
        setStatusNotice(
          "Payment completed! Enter your checkout email in the Restore window to activate your license immediately."
        );
      });
      return;
    }

    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (cancelled) return;
        try {
          const res = await fetch(
            `/api/verify-checkout?checkout_id=${encodeURIComponent(checkoutId)}`
          );
          if (res.ok && !cancelled) {
            const data = (await res.json()) as {
              verified?: boolean;
              plan?: string;
              email?: string;
              restoreToken?: string;
            };
            if (data.verified && !cancelled) {
              const unlockedPlan: PlanTier =
                data.plan === "business" ? "business" : "pro";
              setBilling((prev) => {
                const next: BillingState = {
                  ...prev,
                  plan: unlockedPlan,
                  creditsLimit: 999999,
                  customerEmail: data.email || prev.customerEmail,
                  restoreToken: data.restoreToken || prev.restoreToken,
                  activatedAt: new Date().toISOString(),
                };
                localStorage.setItem(STORAGE_KEY_BILLING, JSON.stringify(next));
                return next;
              });
              setStatusNotice(
                `Payment verified via Creem.io — your license is now active.`
              );
              try {
                const w = window as Window & { lpConvert?: (ev: string, val: number) => void };
                w.lpConvert?.("purchase", unlockedPlan === "business" ? 199 : 29);
              } catch {
                // ignore
              }
              for (const k of [
                "checkout",
                "checkout_id",
                "order_id",
                "customer_id",
                "product_id",
                "signature",
                "plan",
              ]) {
                params.delete(k);
              }
              const nextSearch = params.toString();
              window.history.replaceState(
                {},
                "",
                nextSearch ? `${window.location.pathname}?${nextSearch}` : window.location.pathname
              );
              return;
            }
          }
        } catch {
          // retry
        }
        await new Promise((r) => setTimeout(r, 1800));
      }
      if (!cancelled) {
        setRestoreModalOpen(true);
        setStatusNotice(
          "Payment is finalizing — enter your checkout email to receive or activate your license link."
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // 滚动揭示动画 + 顶栏色彩随章节自适应 + 视频可见性播放控制
  useEffect(() => {
    const revealNodes = Array.from(
      document.querySelectorAll<HTMLElement>("[data-reveal]")
    );

    const revealObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-in");
            revealObserver.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.12, rootMargin: "0px 0px -6% 0px" }
    );

    revealNodes.forEach((node) => revealObserver.observe(node));

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    const videoEl = pressVideoRef.current;
    let videoObserver: IntersectionObserver | null = null;

    if (videoEl) {
      if (reducedMotion) {
        videoEl.pause();
      } else {
        videoObserver = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                videoEl.play().catch(() => {});
              } else {
                videoEl.pause();
              }
            }
          },
          { threshold: 0.25 }
        );
        videoObserver.observe(videoEl);
      }
    }

    const handleScroll = () => {
      const bottom = document.getElementById("workbench")?.getBoundingClientRect().bottom;
      setNavDark(bottom !== undefined && bottom <= 64);
    };
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    trackFunnelEvent("page_view", {
      path: window.location.pathname,
    });

    return () => {
      revealObserver.disconnect();
      if (videoObserver) videoObserver.disconnect();
      window.removeEventListener("scroll", handleScroll);
    };
  }, []);

  function saveAiConfig(next: AIConfigSettings) {
    setAiConfig(next);
    try {
      localStorage.setItem(STORAGE_KEY_AI, JSON.stringify(next));
    } catch {
      // ignore
    }
    setStatusNotice(
      next.provider === "openai_compatible"
        ? `Custom model selected: ${next.model}.`
        : "Managed cloud selected. Local extraction remains available."
    );
  }

  function handleActivatePlan(
    plan: Exclude<PlanTier, "free">,
    email: string,
    restoreToken?: string
  ) {
    const nextBilling: BillingState = {
      plan,
      creditsUsed: billing.creditsUsed,
      creditsLimit: 999999,
      customerEmail: email,
      restoreToken: restoreToken || billing.restoreToken,
      activatedAt: new Date().toISOString(),
    };
    setBilling(nextBilling);
    try {
      localStorage.setItem(STORAGE_KEY_BILLING, JSON.stringify(nextBilling));
    } catch {
      // ignore
    }
    setCheckoutReason("");
    setStatusNotice(
      `${plan === "business" ? "Accounting Firm" : "StatementFlow"} license activated for ${email}. Full Excel, QuickBooks and Xero exports unlocked.`
    );
  }

  // 切换预设样本
  function focusWorkbench(targetId: string) {
    const target = document.getElementById(targetId);
    target?.focus({ preventScroll: true });
    const desktop = window.matchMedia("(min-width: 1024px)").matches;
    (desktop ? document.getElementById("workbench") : target)?.scrollIntoView();
  }

  useEffect(() => {
    if (!ledgerReady && !importFailed) return;
    // Leave focus alone if the user moved away during a cloud run.
    const active = document.activeElement;
    if (active !== document.body && !active?.closest("#workbench")) return;
    const target = document.getElementById(importFailed ? "import-status" : "review-result");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }, [ledgerReady, importFailed]);

  function clearFilters() {
    setSearchQuery("");
    setCategoryFilter("ALL");
    searchField.current?.focus();
  }

  function openSample(sampleId: string) {
    if (isExtracting) return;
    handleSelectSample(sampleId);
    focusWorkbench("ledger-review");
  }

  function handleSelectSample(sampleId: string) {
    const preset = SAMPLE_PRESETS.find((s) => s.id === sampleId);
    if (!preset || isExtracting) return;
    inputRevision.current++;
    setEngineMode("local_zero_upload");
    setUploadedPageImages([]);
    setLedgerReady(true);
    trackFunnelEvent("sample_try", { sampleId });
    setSearchQuery("");
    setCategoryFilter("ALL");
    setSelectedSampleId(sampleId);
    setInputMode("sample");
    setCustomRawText(preset.rawPreviewText);
    setUploadedFileName(preset.fileName);
    setUploadedPdfBase64("");
    setBatchFiles([]);
    setExtraction({
      ...preset.result,
      meta: {
        modeUsed: "demo_sample",
        providerName: "Synthetic sample",
        modelName: "Deterministic Ledger Engine",
        latencyMs: 0,
        warnings: [],
      },
    });
    setStatusNotice("");
  }

  // 处理本地单文件或多文件批量上传 (.pdf, .csv, .txt)，全部在浏览器端 100% 本地提取
  async function processUploadedFiles(fileList: File[]) {
    if (fileList.length === 0 || isExtracting) return;
    const revision = ++inputRevision.current;
    focusWorkbench("statement-source");
    setLedgerReady(false);
    setEngineMode("local_zero_upload");
    setBatchFiles([]);
    setCustomRawText("");
    setCategoryFilter("ALL");
    setSearchQuery("");
    trackFunnelEvent("pdf_upload", { count: fileList.length });

    const batchLabel =
      fileList.length === 1
        ? fileList[0].name
        : `${fileList.length} files (${fileList[0].name} +${fileList.length - 1} more)`;
    setUploadedFileName(batchLabel);
    setInputMode("upload");
    setUploadedPdfBase64("");
    setUploadedPageImages([]);

    setStatusNotice(
      "Reading files in your browser…"
    );

    const combinedChunks: string[] = [];
    const parsedEntries: { name: string; text: string }[] = [];
    const scannedImages: string[] = [];
    let totalPages = 0;
    let parsedCount = 0;
    let failedCount = 0;
    let scanNotice = "";

    if (fileList.length > 12 || fileList.some(file => !file.size)) {
      reportProblem("Nothing imported. Select up to 12 non-empty files.");
      return;
    }
    for (const file of fileList) {
      if (revision !== inputRevision.current) return;
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".pdf")) {
        try {
          const buffer = await file.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          const { extractTextFromPdfBytes, renderPdfPagesToJpegDataUrls, missingPageNotice } =
            await import("@/lib/client-pdf");
          const { text, pages, textPages, unreadablePages } = await extractTextFromPdfBytes(bytes.slice());
          if (textPages === pages && text.trim().length > 20) {
            combinedChunks.push(`=== FILE: ${file.name} ===\n${text}`);
            parsedEntries.push({ name: file.name, text });
            totalPages += pages;
            parsedCount += 1;
          } else {
            if (fileList.length === 1) scanNotice = missingPageNotice(unreadablePages);
            if (pages > 4 - scannedImages.length) {
              if (revision === inputRevision.current) reportProblem(scanNotice + "Split scans into groups of up to 4 pages. No partial statement was imported.");
              return;
            }
            const imgs = await renderPdfPagesToJpegDataUrls(
              bytes,
              Math.max(1, 4 - scannedImages.length)
            );
            if (imgs.length === pages && pages > 0) {
              scannedImages.push(...imgs);
              totalPages += imgs.length;
              parsedCount += 1;
            } else {
              failedCount += 1;
            }
          }
        } catch {
          failedCount += 1;
        }
      } else if (/\.(png|jpe?g|webp)$/.test(lower)) {
        try {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(new Error("Image read failed"));
            reader.readAsDataURL(file);
          });
          if (dataUrl && scannedImages.length < 4) {
            scannedImages.push(dataUrl);
            totalPages += 1;
            parsedCount += 1;
          }
        } catch {
          failedCount += 1;
        }
      } else if (/\.(txt|csv|tsv)$/.test(lower)) {
        const text = await file.text().catch(() => "");
        if (text.trim().length > 0) {
          combinedChunks.push(`=== FILE: ${file.name} ===\n${text}`);
          parsedEntries.push({ name: file.name, text });
          totalPages += 1;
          parsedCount += 1;
        }
      }
    }

    if (revision !== inputRevision.current) return;
    if (failedCount || parsedCount !== fileList.length || (scannedImages.length && combinedChunks.length)) {
      reportProblem("Nothing imported. Separate scans (up to 4 pages) from text files. Check for empty, unreadable or unsupported files.");
      return;
    }
    if (combinedChunks.length > 0) {
      setCustomRawText(parsedEntries.length === 1 ? parsedEntries[0].text : combinedChunks.join("\n\n"));
      setBatchFiles(parsedEntries);
      setUploadedPageImages([]);
      trackFunnelEvent("upload_files", {
        files: parsedCount,
        pages: totalPages,
        mode: "text",
      });
      setStatusNotice(
        parsedEntries.length > 1
          ? `Merging ${parsedEntries.length} files requires Cloud AI OCR. Local mode reads one statement.`
          : `Text ready · ${totalPages} ${totalPages === 1 ? "page" : "pages"}`
      );
    } else if (scannedImages.length > 0) {
      setCustomRawText("");
      setBatchFiles([]);
      setUploadedPageImages(scannedImages);
      trackFunnelEvent("upload_files", {
        files: parsedCount,
        pages: scannedImages.length,
        mode: "vision_ocr",
      });
      setStatusNotice(
        `${scanNotice}Scan ready · ${scannedImages.length} ${scannedImages.length === 1 ? "page" : "pages"}. Nothing uploaded. Select Cloud AI OCR to process the full scan.`
      );
    } else {
      setCustomRawText("");
      setUploadedPageImages([]);
      reportProblem(
        `No selectable text or readable images found in the uploaded file(s). Please ensure PDFs are not password-protected.`
      );
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = Array.from(e.target.files || []);
    e.target.value = "";
    await processUploadedFiles(fileList);
  }

  async function handleWorkbenchDrop(e: React.DragEvent<HTMLElement>) {
    e.preventDefault();
    setIsDraggingFile(false);
    const fileList = Array.from(e.dataTransfer.files || []);
    if (fileList.length > 0) {
      await processUploadedFiles(fileList);
    }
  }

  // 按换行安全切分超长对账单文本（每块 <= 7500 字符），彻底消除 15–20 页商业银行长账单大模型解析超时
  function splitTextIntoLineChunks(raw: string, maxChars = 7500): string[] {
    const trimmed = raw.trim();
    if (trimmed.length <= maxChars) return [trimmed];
    const lines = trimmed.split(/\r?\n/);
    const headerContext = lines.slice(0, 12).join("\n");
    const chunks: string[] = [];
    let current = "";
    for (const line of lines) {
      if (current.length + line.length + 1 > maxChars && current.length > 0) {
        chunks.push(current);
        current = `[Context Header]\n${headerContext}\n[Continued Lines]\n${line}`;
      } else {
        current = current ? `${current}\n${line}` : line;
      }
    }
    if (current.trim().length > 0) chunks.push(current);
    return chunks;
  }

  // 执行提取与对账：支持「真 100% 浏览器本地 0 网络请求」与「零留存分块云端 AI 深度解析」双引擎
  async function handleRunExtraction() {
    if (isExtracting) return;
    if (inputMode !== "sample" && !customRawText.trim() && !uploadedPageImages.length) {
      reportProblem("Choose a statement or paste its text first.");
      return;
    }
    if (inputMode === "sample") {
      const preset = findSampleById(selectedSampleId) || SAMPLE_PRESETS[0];
      setExtraction({
        ...preset.result,
        meta: {
          modeUsed: "demo_sample",
          providerName: "Synthetic sample",
          modelName: "Deterministic Ledger Engine",
          latencyMs: 0,
          warnings: [],
        },
      });
      setStatusNotice("");
      return;
    }

    setLedgerReady(false);
    setSearchQuery("");
    setCategoryFilter("ALL");
    if (engineMode === "local_zero_upload") {
      if (uploadedPageImages.length || batchFiles.length > 1) {
        reportProblem("Local mode reads one text statement. Use a single text file, or select Cloud AI OCR to send this batch or scan for processing.");
        return;
      }
      const localRes = parseDocumentHeuristically(
        customRawText,
        uploadedFileName || "statement.pdf",
        "heuristic_fallback"
      );
      if (localRes.transactions.length > 0) {
        setLedgerReady(true);
        setExtraction(localRes);
        persistRecentLedger(localRes, customRawText);
        trackFunnelEvent("extract_local_zero_upload", {
          txCount: localRes.transactions.length,
          balanced: !localRes.meta.warnings.includes(INFERRED_BALANCE) && localRes.reconciliation.isBalanced,
        });
        setStatusNotice(
          "Processed on this device. Nothing uploaded."
        );
        return;
      }
      // 本地规则对特殊多栏排版未识别出行时，不塞假数据，诚实提示切换云端 AI 深度解析
      if (localRes.sourceLine) {
        setStatusNotice({ problem: `${localRes.meta.warnings[0]} Nothing was uploaded.`, sourceLine: localRes.sourceLine });
        return;
      }
      reportProblem(
        "No transaction rows found. Nothing was uploaded. Check that each row has a valid date and amount, then run extraction again."
      );
      return;
    }

    if (billing.plan === "free" && aiConfig.provider !== "openai_compatible") {
      if (inputMode === "upload" && batchFiles.length > 1) {
        trackFunnelEvent("paywall_hit", {
          gate: "batch_merge",
          files: batchFiles.length,
        });
        setCheckoutReason(
          `Merging ${batchFiles.length} statements sends their text to the cloud. Use the $29 license or your own compatible provider key.`
        );
        setCheckoutPlan("pro");
        return;
      }
      if (uploadedPageImages.length > 0) {
        trackFunnelEvent("paywall_hit", {
          gate: "vision_ocr",
          pages: uploadedPageImages.length,
        });
        setCheckoutReason(
          `Cloud OCR sends ${uploadedPageImages.length} page image(s) for processing. Use the $29 license or your own compatible provider key.`
        );
        setCheckoutPlan("pro");
        return;
      }
      if (billing.creditsUsed >= billing.creditsLimit) {
        trackFunnelEvent("paywall_hit", {
          gate: "free_quota",
          creditsUsed: billing.creditsUsed,
        });
        setCheckoutReason(
          "You’ve used both free cloud previews. Continue locally for free, use your own compatible provider key or unlock full exports and cloud access for $29 once."
        );
        setCheckoutPlan("pro");
        return;
      }
    }

    const effectiveBatch =
      inputMode === "upload" && batchFiles.length > 1
        ? batchFiles
        : uploadedPageImages.length === 0 && customRawText.length > 9500
        ? splitTextIntoLineChunks(customRawText, 7500).map((chunk, idx) => ({
            name: `${uploadedFileName || "statement"} (Part ${idx + 1})`,
            text: chunk,
          }))
        : null;

    const runBatchId = `batch_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setIsExtracting(true);
    setStatusNotice("");
    setExtractProgress(
      effectiveBatch && effectiveBatch.length > 1
        ? { current: 0, total: effectiveBatch.length, label: "Preparing statements…" }
        : { current: 1, total: 1, label: `Extracting ${uploadedFileName || "statement"}...` }
    );

    const runSingleChunk = async (
      chunkText: string,
      chunkFileName: string,
      sampleId?: string,
      pageImgs?: string[]
    ): Promise<ExtractionResult> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45000);
      try {
        const res = await fetch("/api/extract", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SF-Client": "workbench",
          },
          body: JSON.stringify({
            sampleId,
            rawText: chunkText,
            fileName: chunkFileName,
            batchId: runBatchId,
            pdfBase64: uploadedPdfBase64 || undefined,
            pageImages: pageImgs && pageImgs.length > 0 ? pageImgs : undefined,
            licenseToken: billing.restoreToken || undefined,
            aiConfig:
              aiConfig.provider === "openai_compatible" ? aiConfig : undefined,
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (res.status === 404) {
          const sample = sampleId ? findSampleById(sampleId) : undefined;
          return await extractWithAISafety(
            sample ? sample.rawPreviewText : chunkText,
            sample ? sample.fileName : chunkFileName,
            aiConfig.provider === "openai_compatible"
              ? {
                  apiKey: aiConfig.apiKey,
                  baseUrl: aiConfig.baseUrl,
                  model: aiConfig.model,
                }
              : undefined
          );
        }
        if (res.status === 402) {
          const msg = "This cloud request requires a paid license or a compatible provider key. Local text extraction remains free.";
          trackFunnelEvent("paywall_hit", { gate: "server_402" });
          setCheckoutReason(msg);
          setCheckoutPlan("pro");
          throw new Error(msg);
        }
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(errData.error || `Extraction failed (${res.status})`);
        }
        const data = (await res.json()) as {
          result?: ExtractionResult;
        } & ExtractionResult;
        return data.result ?? data;
      } catch (err) {
        clearTimeout(timer);
        throw err;
      }
    };

    try {
      let result: ExtractionResult;
      if (effectiveBatch && effectiveBatch.length > 1) {
        // 先串行提交第 1 分块以在 D1 原子注册 runBatchId（防止并发多分块重复扣减免费配额），随后以并发度=3 加速剩余分块
        const chunkResults: ExtractionResult[] = new Array(effectiveBatch.length);
        setExtractProgress({
          current: 0,
          total: effectiveBatch.length,
          label: `Extracting 1 / ${effectiveBatch.length}: ${effectiveBatch[0].name}`,
        });
        chunkResults[0] = await runSingleChunk(effectiveBatch[0].text, effectiveBatch[0].name);
        let completed = 1;
        setExtractProgress({
          current: completed,
          total: effectiveBatch.length,
          label: `Merged 1 / ${effectiveBatch.length} chunk(s)...`,
        });
        const concurrency = 3;
        for (let start = 1; start < effectiveBatch.length; start += concurrency) {
          const slice = effectiveBatch.slice(start, start + concurrency);
          setExtractProgress({
            current: completed,
            total: effectiveBatch.length,
            label: `Extracting ${Math.min(start + slice.length, effectiveBatch.length)} / ${effectiveBatch.length}: ${slice.map((s) => s.name).join(", ")}`,
          });
          const batchOut = await Promise.all(
            slice.map((item) => runSingleChunk(item.text, item.name))
          );
          batchOut.forEach((resItem, offset) => {
            chunkResults[start + offset] = resItem;
            completed += 1;
          });
          setExtractProgress({
            current: completed,
            total: effectiveBatch.length,
            label: `Merged ${completed} / ${effectiveBatch.length} chunk(s)...`,
          });
        }
        if (chunkResults.some(chunk => !chunk.transactions.length || chunk.currency !== chunkResults[0].currency || chunk.documentType !== chunkResults[0].documentType)) {
          throw new Error("Cannot combine empty results, different currencies or mixed document types. Review each statement separately.");
        }
        const mergedTx: TransactionItem[] = chunkResults
          .flatMap((cr, cIdx) =>
            cr.transactions.map((tx, tIdx) => ({
              ...tx,
              id: `${tx.id || "tx"}-m${cIdx + 1}-${tIdx + 1}`,
            }))
          )
          .sort((a, b) => a.date.localeCompare(b.date));
        const first = chunkResults[0];
        const last = chunkResults[chunkResults.length - 1];
        const mergedRec = computeReconciliation(
          first.reconciliation.openingBalance,
          last.reconciliation.closingBalance,
          mergedTx,
          first.documentType
        );
        const totalLatency = chunkResults.reduce(
          (acc, cr) => acc + (cr.meta?.latencyMs || 0),
          0
        );
        result = {
          ...first,
          statementPeriod: `${first.statementPeriod} → ${last.statementPeriod} (${chunkResults.length} merged)`,
          transactions: mergedTx,
          reconciliation: mergedRec,
          meta: {
            ...first.meta,
            warnings: [...new Set(chunkResults.flatMap(chunk => chunk.meta.warnings || []))],
            latencyMs: totalLatency,
            providerName: `${first.meta.providerName} · ${chunkResults.length}-File Merge`,
          },
        };
      } else {
        result = await runSingleChunk(
          customRawText,
          uploadedFileName || "statement.txt",
          undefined,
          uploadedPageImages
        );
      }

      if (!result.transactions.length) {
        reportProblem("No rows found. Check the original statement before trying again.");
        return;
      }
      setLedgerReady(true);
      setExtraction(result);
      persistRecentLedger(result, customRawText);
      trackFunnelEvent(
        result.meta.warnings?.includes(INFERRED_BALANCE) ? "extract_review" : result.reconciliation.isBalanced
          ? "extract_balanced"
          : "extract_unbalanced",
        {
          txCount: result.transactions.length,
          currency: result.currency,
          mode: result.meta.modeUsed,
        }
      );

      if (billing.plan === "free") {
        const nextBilling: BillingState = {
          ...billing,
          creditsUsed: Math.min(billing.creditsLimit, billing.creditsUsed + 1),
        };
        setBilling(nextBilling);
        try {
          localStorage.setItem(
            STORAGE_KEY_BILLING,
            JSON.stringify(nextBilling)
          );
        } catch {
          // ignore
        }
      }

      setStatusNotice(
        "Processed with Cloud AI OCR."
      );
    } catch (err) {
      reportProblem(
        err instanceof Error
          ? err.message
          : "Extraction timed out. Please verify your input and retry."
      );
    } finally {
      setIsExtracting(false);
      setExtractProgress(null);
    }
  }

  // 行内编辑期初或期末余额并实时重算复式恒等式
  function updateReconciliationBalance(
    field: "openingBalance" | "closingBalance",
    value: number
  ): void {
    if (exportNotice) setStatusNotice("");
    setExtraction((prev) => {
      const nextOpening =
        field === "openingBalance" ? value : prev.reconciliation.openingBalance;
      const nextClosing =
        field === "closingBalance" ? value : prev.reconciliation.closingBalance;
      return {
        ...prev,
        meta: { ...prev.meta, modeUsed: "heuristic_fallback" },
        reconciliation: computeReconciliation(
          nextOpening,
          nextClosing,
          prev.transactions,
          prev.documentType
        ),
      };
    });
  }

  // 行内编辑单笔交易并实时重算财务恒等式
  function updateTransaction(
    id: string,
    patch: Partial<TransactionItem>
  ): void {
    if (exportNotice) setStatusNotice("");
    if (filtering) {
      // An edit can remove the focused row from the current results.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) searchField.current?.focus();
      });
    }
    setExtraction((prev) => {
      const nextTx = prev.transactions.map((tx) =>
        tx.id === id ? { ...tx, ...patch } : tx
      );
      const nextRec = computeReconciliation(
        prev.reconciliation.openingBalance,
        prev.reconciliation.closingBalance,
        nextTx,
        prev.documentType
      );
      return {
        ...prev,
        meta: { ...prev.meta, modeUsed: "heuristic_fallback" },
        transactions: nextTx,
        reconciliation: nextRec,
      };
    });
  }

  function handleAddTransactionRow() {
    const newItem: TransactionItem = {
      id: `manual-${Date.now()}`,
      date: new Date().toISOString().slice(0, 10),
      merchant: "Manual Adjustment Entry",
      description: "Reconciliation journal line item",
      category: "Office & Operations",
      type: "debit",
      amount: 0,
      confidence: 1,
    };
    setSearchQuery("");
    setCategoryFilter("ALL");
    requestAnimationFrame(() => {
      firstMerchant.current?.focus();
      firstMerchant.current?.select();
    });
    if (exportNotice) setStatusNotice("");
    setExtraction((prev) => {
      const nextTx = [newItem, ...prev.transactions];
      return {
        ...prev,
        meta: { ...prev.meta, modeUsed: "heuristic_fallback" },
        transactions: nextTx,
        reconciliation: computeReconciliation(
          prev.reconciliation.openingBalance,
          prev.reconciliation.closingBalance,
          nextTx,
          prev.documentType
        ),
      };
    });
  }

  function handleDeleteTransactionRow(id: string) {
    addRow.current?.focus();
    if (exportNotice) setStatusNotice("");
    setExtraction((prev) => {
      const nextTx = prev.transactions.filter((tx) => tx.id !== id);
      return {
        ...prev,
        meta: { ...prev.meta, modeUsed: "heuristic_fallback" },
        transactions: nextTx,
        reconciliation: computeReconciliation(
          prev.reconciliation.openingBalance,
          prev.reconciliation.closingBalance,
          nextTx,
          prev.documentType
        ),
      };
    });
  }

  // 过滤后的交易列表
  const filteredTransactions = useMemo(() => {
    return extraction.transactions.filter((tx) => {
      const matchesCat =
        categoryFilter === "ALL" || tx.category === categoryFilter;
      const q = searchQuery.trim().toLowerCase();
      const matchesQuery =
        !q ||
        tx.merchant.toLowerCase().includes(q) ||
        tx.description.toLowerCase().includes(q) ||
        tx.date.includes(q);
      return matchesCat && matchesQuery;
    });
  }, [extraction.transactions, categoryFilter, searchQuery]);

  // 导出处理函数：仅当处于原始未篡改的 3 份内置样本时开放全格式免费下载；自有账单或手动篡改后，界面 100% 透明展示平账明细 + 免费导出 5 行预览 CSV，全量导出承接 $29 终身买断
  const isPristineSample =
    inputMode === "sample" && extraction.meta?.modeUsed === "demo_sample";
  const isCustomUnpaid = billing.plan === "free" && !isPristineSample;

  function openCustomExportPaywall(formatLabel: string, formatKey: string) {
    trackFunnelEvent("export_paywall_hit", {
      format: formatKey,
      txCount: extraction.transactions.length,
    });
    setCheckoutReason(
      `Your ${extraction.transactions.length}-row ${extraction.institution} ledger is ready for review. Unlock ${formatLabel} and full Excel and CSV exports for $29 once.`
    );
    setCheckoutPlan("pro");
  }

  function requestDownload(
    build: () => string | Uint8Array,
    fileName: string,
    mimeType: string,
    label: string
  ) {
    try {
      const result = triggerBrowserDownload(build(), fileName, mimeType);
      setStatusNotice({
        exported: result === "cancelled"
          ? "Download cancelled. Try again when ready."
          : `Download requested · Check your browser’s downloads for the ${label}.`,
      });
    } catch {
      setStatusNotice({ exported: "Could not start the download. Please try again." });
    }
  }

  function handleExportCsv() {
    const safeName =
      extraction.accountOrInvoiceNumber
        .replace(/[^a-zA-Z0-9-]+/g, "_")
        .replace(/^_+|_+$/g, "") || "statement";

    if (isCustomUnpaid) {
      if (extraction.transactions.length <= 5) {
        openCustomExportPaywall("Full UTF-8 CSV", "csv_short");
        return;
      }
      trackFunnelEvent("export_csv_preview", {
        txCount: extraction.transactions.length,
      });
      const previewExtraction: ExtractionResult = {
        ...extraction,
        transactions: extraction.transactions.slice(0, 5),
      };
      requestDownload(
        () => buildCsvContent(previewExtraction),
        `StatementFlow_5RowPreview_${safeName}.csv`,
        "text/csv;charset=utf-8;",
        "5-row CSV preview"
      );
      return;
    }

    trackFunnelEvent("export_csv", { txCount: extraction.transactions.length });
    requestDownload(
      () => buildCsvContent(extraction),
      `StatementFlow_${safeName}.csv`,
      "text/csv;charset=utf-8;",
      "CSV file"
    );
  }

  function handleExportExcel() {
    if (isCustomUnpaid) {
      openCustomExportPaywall("Multi-Sheet Audit Excel (.xlsx)", "excel");
      return;
    }
    trackFunnelEvent("export_excel", {
      txCount: extraction.transactions.length,
    });
    const safeName =
      extraction.accountOrInvoiceNumber
        .replace(/[^a-zA-Z0-9-]+/g, "_")
        .replace(/^_+|_+$/g, "") || "statement";
    requestDownload(
      () => buildExcelXlsxBytes(extraction),
      `StatementFlow_${safeName}.xlsx`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Excel workbook"
    );
  }

  function handleExportQuickBooks() {
    if (isCustomUnpaid) {
      openCustomExportPaywall("QuickBooks Online 3-Column CSV", "quickbooks");
      return;
    }
    trackFunnelEvent("export_quickbooks", {
      txCount: extraction.transactions.length,
    });
    const safeName =
      extraction.accountOrInvoiceNumber
        .replace(/[^a-zA-Z0-9-]+/g, "_")
        .replace(/^_+|_+$/g, "") || "statement";
    requestDownload(
      () => buildQuickBooksCsvContent(extraction),
      `StatementFlow_QuickBooks_${safeName}.csv`,
      "text/csv;charset=utf-8;",
      "QuickBooks CSV"
    );
  }

  function handleExportXero() {
    if (isCustomUnpaid) {
      openCustomExportPaywall("Xero 5-Column Bank Feed CSV", "xero");
      return;
    }
    trackFunnelEvent("export_xero", { txCount: extraction.transactions.length });
    const safeName =
      extraction.accountOrInvoiceNumber
        .replace(/[^a-zA-Z0-9-]+/g, "_")
        .replace(/^_+|_+$/g, "") || "statement";
    requestDownload(
      () => buildXeroCsvContent(extraction),
      `StatementFlow_Xero_${safeName}.csv`,
      "text/csv;charset=utf-8;",
      "Xero CSV"
    );
  }

  function handleExportJson() {
    if (isCustomUnpaid) {
      openCustomExportPaywall("Structured Audit JSON", "json");
      return;
    }
    const safeName =
      extraction.accountOrInvoiceNumber
        .replace(/[^a-zA-Z0-9-]+/g, "_")
        .replace(/^_+|_+$/g, "") || "statement";
    requestDownload(
      () => JSON.stringify(extraction, null, 2),
      `StatementFlow_${safeName}.json`,
      "application/json",
      "JSON file"
    );
  }

  async function handleCopyJson() {
    if (isCustomUnpaid) {
      openCustomExportPaywall("Full Clipboard JSON", "copy_json");
      return;
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(extraction, null, 2));
      setStatusNotice({ exported: "JSON copied to clipboard." });
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      setStatusNotice({ exported: "Clipboard unavailable. Download the JSON file instead." });
    }
  }

  const rec = extraction.reconciliation;
  const inferred = extraction.meta.warnings?.includes(INFERRED_BALANCE);
  const rowCount = extraction.transactions.length;
  const reportState = !rowCount || inferred ? "estimate" : rec.isBalanced ? "match" : "difference";
  const showPreview = !ledgerReady && !isExtracting && !statusNotice && !customRawText.trim() && inputMode === "paste";
  const preparing = !ledgerReady && !showPreview;
  const needsCloud = uploadedPageImages.length > 0 || batchFiles.length > 1;
  const localMode = engineMode === "local_zero_upload";
  const canRun = !isExtracting && !(localMode && needsCloud) && Boolean(customRawText.trim() || uploadedPageImages.length);
  const csvPreview = isCustomUnpaid && rowCount > 5;
  const filtering = searchQuery.trim() !== "" || categoryFilter !== "ALL";
  const visibleCount = isCustomUnpaid ? Math.min(5, filteredTransactions.length) : filteredTransactions.length;
  const rowSummary = filtering && visibleCount < filteredTransactions.length
    ? `${visibleCount} of ${filteredTransactions.length} matches`
    : `${visibleCount < rowCount ? `${visibleCount} of ` : ""}${rowCount} ${rowCount === 1 ? "row" : "rows"}`;
  const statement = extraction.documentType === "bank_statement";
  const amountLabel = (value: number) => formatMoney(value, extraction.currency);
  const wideTotals = [rec.openingBalance, rec.closingBalance, rec.totalCredits, rec.totalDebits]
    .some(value => amountLabel(value).length > 11);
  const localHistoryLabel = (institution: string) =>
    institution === "Browser-Local Deterministic Parser" ? "Local statement" : institution;

  const csvButton = (
    <button type="button" disabled={!rowCount} onClick={handleExportCsv}
      className={`sf-btn ${csvPreview ? "sf-primary" : ""}`}>
      <Download className="size-4" />
      {csvPreview ? "CSV preview" : "CSV"}
    </button>
  );

  const engineControls = (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Extraction mode" className="sf-switch inline-flex rounded-xl p-1 text-sm">
          <button type="button" disabled={isExtracting} aria-pressed={localMode}
            onClick={() => setEngineMode("local_zero_upload")}>Local</button>
          <button type="button" disabled={isExtracting} aria-pressed={!localMode}
            onClick={() => setEngineMode("cloud_ai")}>Cloud AI OCR</button>
        </div>
        {!localMode && billing.plan === "free" && aiConfig.provider !== "openai_compatible" && (
          <span className="text-xs text-slate-600">Cloud runs: {billing.creditsUsed}/{billing.creditsLimit}</span>
        )}
      </div>
      {inputMode !== "sample" && (localMode ? (
        !ledgerReady && !needsCloud && (
          <p className="mt-3 flex items-start gap-2 text-sm text-slate-600">
            <ShieldCheck className="mt-0.5 size-4 shrink-0" />
            Local reads one text statement on this device. Scans and batches need Cloud AI OCR.
          </p>
        )
      ) : (
        <p role="status" className="mt-3 text-sm text-amber-800">Running Cloud AI sends your text or page images to the extraction service and model provider. Only send files you have permission to share.</p>
      ))}
      {extractProgress && (
        <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3">
          <div className="flex items-center justify-between text-xs font-mono text-slate-700">
            <span className="truncate">{extractProgress.label}</span>
            <span className="tabular-nums">
              {Math.round(
                (extractProgress.current / Math.max(1, extractProgress.total)) *
                  100
              )}
              %
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-[#3b82f6] transition-all duration-300"
              style={{
                width: `${Math.max(
                  12,
                  Math.round(
                    (extractProgress.current /
                      Math.max(1, extractProgress.total)) *
                      100
                  )
                )}%`,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );

  const runControls = (
    <>
      <label className="mt-4 flex cursor-pointer items-start gap-2 text-[13px] text-slate-700">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-slate-900" checked={rememberLedger}
          disabled={isExtracting} onChange={e => setRememberLedger(e.target.checked)} />
        Save future results and source text on this device
      </label>
      <button type="button" disabled={!canRun} onClick={handleRunExtraction}
        className={`sf-btn mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60 ${ledgerReady ? "border border-slate-200 bg-white" : "sf-primary"}`}>
        {isExtracting ? <RefreshCw className="size-4 animate-spin" /> : ledgerReady ? <RotateCcw className="size-4" /> : <ScanLine className="size-4" />}
        {isExtracting
          ? extractProgress && extractProgress.total > 1
            ? `Merging ${extractProgress.current}/${extractProgress.total}…`
            : "Extracting…"
          : batchFiles.length > 1 ? `Merge ${batchFiles.length} files`
          : inputMode === "sample" ? "Reset sample" : ledgerReady ? "Run again" : "Run Extraction"}
      </button>
    </>
  );

  return (
    <div className="min-h-svh overflow-x-clip bg-[#f5f5f7] text-[#111215]">
      {/* V8 悬浮光学磨砂胶囊顶栏：随滚动章节自适应亮暗玻璃态 */}
      <div className="sticky top-3 z-40 px-3 sm:px-6">
        <header
          className={`mx-auto max-w-[1680px] rounded-2xl transition-all duration-300 ${
            navDark
              ? "sf-frosted-topbar-dark text-[#f5f5f7]"
              : "sf-frosted-topbar text-[#111215]"
          }`}
        >
          <div className="flex min-h-14 items-center justify-between gap-1 px-2 py-2 sm:gap-3 sm:px-5 lg:whitespace-nowrap">
            <a
              href="#top"
              className="inline-flex items-center gap-2.5 text-[15px] font-semibold tracking-tight"
            >
              <span className="inline-flex size-8 items-center justify-center rounded-[10px] bg-gradient-to-b from-[#0a74e6] to-[#0058b3] text-sm font-semibold text-white shadow-sm">
                S
              </span>
              <span className="max-[380px]:sr-only">StatementFlow</span>
            </a>

            <nav
              aria-label="Primary Navigation"
              className="hidden items-center gap-4 whitespace-nowrap text-sm font-medium lg:flex xl:gap-6"
            >
              <a href="#workbench" className="opacity-75 transition-opacity hover:opacity-100">
                Workspace
              </a>
              <a href="#how-it-works" className="hidden xl:inline opacity-75 transition-opacity hover:opacity-100">
                Verification
              </a>
              <a href="#pricing" className="opacity-75 transition-opacity hover:opacity-100">
                Pricing
              </a>
              <a
                href="/tools/quickbooks-csv-fixer"
                className="opacity-75 transition-opacity hover:opacity-100"
              >
                CSV Fixer
              </a>
              <a
                href="/tools/ofx-qbo-to-csv"
                className="opacity-75 transition-opacity hover:opacity-100"
              >
                OFX Converter
              </a>
              <a href="#faq" className="hidden xl:inline opacity-75 transition-opacity hover:opacity-100">
                FAQ
              </a>
              <a
                href="https://github.com/wangguode/statementflow-ai"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => trackFunnelEvent("github_click")}
                className="opacity-75 transition-opacity hover:opacity-100 hidden xl:inline-flex items-center gap-1"
              >
                <span>GitHub</span>
                <ArrowUpRight className="size-3.5" />
              </a>
            </nav>

            <div className="flex items-center gap-1.5 sm:gap-2">
              {billing.plan === "free" && (
                <button
                  type="button"
                  onClick={() => setRestoreModalOpen(true)}
                  aria-label="Restore License"
                  className={`sf-btn inline-flex min-h-9 items-center gap-1.5 rounded-xl px-2.5 sm:px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                    navDark
                      ? "border border-white/12 bg-white/6 text-[#f5f5f7] hover:bg-white/12"
                      : "border border-black/8 bg-white/80 text-[#111215] hover:bg-white"
                  }`}
                >
                  <RotateCcw className="size-3.5 text-[#0066cc]" />
                  <span className="hidden md:inline">Restore License</span>
                  <span className="hidden min-[460px]:inline md:hidden">Restore</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setAiModalOpen(true)}
                aria-label="AI Engine Settings"
                className={`sf-btn inline-flex min-h-9 items-center gap-1.5 rounded-xl px-2.5 sm:px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                  navDark
                    ? "border border-white/12 bg-white/6 text-[#f5f5f7] hover:bg-white/12"
                    : "border border-black/8 bg-white/80 text-[#111215] hover:bg-white"
                }`}
              >
                <Settings2 className="size-3.5 text-[#0066cc]" />
                <span className="hidden sm:inline">
                  {aiConfig.provider === "openai_compatible"
                    ? "Custom model"
                    : "AI Engine"}
                </span>
              </button>

              <button
                type="button"
                disabled={directCheckoutLoading === "pro"}
                onClick={() => {
                  if (billing.plan !== "free") {
                    document
                      .getElementById("workbench")
                      ?.scrollIntoView({ behavior: "smooth" });
                    return;
                  }
                  void startDirectCheckout("pro", "topbar");
                }}
                className="sf-btn inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#0066cc] px-3 sm:px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap text-white shadow-sm hover:bg-[#0058b3] disabled:opacity-60 cursor-pointer"
              >
                <span>
                  {billing.plan === "free"
                    ? directCheckoutLoading === "pro"
                      ? "Opening..."
                      : <><span className="max-sm:hidden">Full </span>Export · $29</>
                    : "License active"}
                </span>
                <ArrowUpRight className="size-3.5" />
              </button>
            </div>
          </div>
        </header>
      </div>

      <main id="top" className="overflow-x-clip">
        {/* =====================================================================
            CHAPTER 1: OPTICAL FROSTED HERO + INSTANT ABOVE-THE-FOLD PDF DROPZONE
            ===================================================================== */}
        <section className="sf-hero-aura pt-10 pb-16 text-[#111215] lg:pt-16 lg:pb-22">
          <div className="sf-wrap">
            <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-black/8 bg-white/75 px-3.5 py-1 text-xs font-semibold text-[#31343b] backdrop-blur-md">
                  <span className="size-2 rounded-full bg-emerald-500" />
                  <span>Local parsing by default · Optional cloud OCR</span>
                </div>
                <h1
                  data-load
                  style={{ "--d": "40ms" } as React.CSSProperties}
                  className="sf-display text-[#111215] [--step-display:clamp(2.1rem,8.8vw,5.75rem)] lg:[--step-display:clamp(3.5rem,5.9vw,5.75rem)]"
                >
                  Bank statements,
                  <br />
                  <span className="text-[#075cb5]">ready for Excel.</span>
                </h1>
                <p
                  data-load
                  style={{ "--d": "110ms" } as React.CSSProperties}
                  className="sf-lead mt-6 text-[#494b52]"
                >
                  Review each row and compare closing balances before you export to Excel, QuickBooks or Xero.
                </p>
                <div
                  data-load
                  style={{ "--d": "170ms" } as React.CSSProperties}
                  className="mt-8 flex flex-wrap items-center gap-3.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      fileInputRef.current?.click();
                    }}
                    className="sf-btn inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#0066cc] px-6 py-3 text-sm font-semibold text-white shadow-sm hover:bg-[#0058b3] cursor-pointer"
                  >
                    <Upload className="size-4" />
                    <span>Choose PDF or CSV</span>
                  </button>
                  <button
                    type="button"
                    disabled={isExtracting}
                    onClick={() => openSample(selectedSampleId)}
                    className="sf-btn inline-flex min-h-12 items-center gap-2 rounded-xl border border-[#0066cc]/30 bg-white/90 px-5 py-3 text-sm font-semibold text-[#0066cc] backdrop-blur-md hover:bg-white cursor-pointer"
                  >
                    <span>Try a sample</span>
                  </button>
                  <a href="#example" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-blue-800 hover:underline">
                    See a balance check <ArrowUpRight className="size-4" />
                  </a>
                </div>
              </div>

              {/* 首屏即用光学磨砂拖拽舱：会计师进站无需滚屏即可直接拖入 PDF 并直达对账台 */}
              <div
                data-load
                style={{ "--d": "220ms" } as React.CSSProperties}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!isDraggingFile) setIsDraggingFile(true);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget === e.target) setIsDraggingFile(false);
                }}
                onDrop={handleWorkbenchDrop}
                className={`sf-frosted-card rounded-2xl p-6 transition-all lg:col-span-5 ${
                  isDraggingFile ? "ring-2 ring-[#0066cc] bg-white" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#494b52]">
                  <span className="inline-flex items-center gap-1.5 text-[#111215]">
                    <ShieldCheck className="size-4 text-emerald-600" />
                    Import a statement
                  </span>
                  <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-800">
                    Local by default
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-4 flex w-full flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#0066cc]/30 bg-white/75 px-5 py-8 text-center transition-colors hover:border-[#0066cc] hover:bg-white cursor-pointer"
                >
                  <span className="flex size-11 items-center justify-center rounded-xl bg-[#0066cc]/10 text-[#0066cc]">
                    <Upload className="size-5" />
                  </span>
                  <span className="mt-3 text-base font-semibold text-[#111215]">
                    Drop a statement or choose a file
                  </span>
                  <span className="mt-1 text-xs text-[#494b52]">
                    PDF, CSV or TXT · Scans and batches use cloud OCR
                  </span>
                </button>

                <div className="mt-4 space-y-2">
                  <div className="flex items-center justify-between text-xs text-[#494b52]">
                    <span>Synthetic samples</span>
                    <span className="font-mono text-[11px] text-[#111215]">No file needed</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {SAMPLE_PRESETS.map((sample) => (
                      <button
                        key={sample.id}
                        type="button"
                        disabled={isExtracting}
                        onClick={() => openSample(sample.id)}
                        className="sf-btn rounded-lg border border-black/8 bg-white/90 px-2.5 py-1.5 text-xs font-medium text-[#111215] hover:border-[#0066cc] hover:text-[#0066cc] cursor-pointer"
                      >
                        {sample.name}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* =====================================================================
            CHAPTER 2: LIVE STUDIO WORKBENCH - OBSIDIAN SLATE (#101216)
            紧接首屏拖拽区，零滚屏障碍直达交互式平账工作台与本地历史账本保险箱
            ===================================================================== */}
        <section
          id="workbench"
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDraggingFile) setIsDraggingFile(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setIsDraggingFile(false);
          }}
          onDrop={handleWorkbenchDrop}
          className={`min-h-svh pt-21 pb-12 text-slate-950 transition-colors ${
            isDraggingFile ? "ring-4 ring-inset ring-[#3b82f6]/70 bg-blue-50" : ""
          }`}
        >
          <div className="sf-wrap">
            {/* 章节标题与输入源切换 */}
            <div
              data-reveal
              className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center"
            >
              <h2 className="text-2xl font-semibold tracking-tight xl:text-[28px]">Statement review</h2>
              <div role="group" aria-label="Statement source" className="sf-switch flex flex-wrap items-center rounded-xl p-1 text-sm">
                <button
                  type="button"
                  disabled={isExtracting}
                  aria-pressed={inputMode === "sample"}
                  onClick={() => handleSelectSample(selectedSampleId)}
                  className="sf-btn inline-flex items-center gap-2"
                >
                  Samples
                </button>
                <button
                  type="button"
                  disabled={isExtracting}
                  aria-pressed={inputMode === "upload"}
                  onClick={() => {
                    fileInputRef.current?.click();
                  }}
                  className="sf-btn inline-flex items-center gap-2"
                >
                  <Upload className="size-4" />
                  <span>Upload file</span>
                </button>
                <button
                  type="button"
                  aria-pressed={inputMode === "paste"}
                  disabled={isExtracting}
                  onClick={() => {
                    document.getElementById("raw-statement-stream")?.focus();
                    if (inputMode === "paste") return;
                    inputRevision.current++;
                    setLedgerReady(false);
                    setInputMode("paste");
                    setEngineMode("local_zero_upload");
                    setCustomRawText("");
                    setUploadedFileName("");
                    setBatchFiles([]);
                    setUploadedPageImages([]);
                    setStatusNotice("");
                  }}
                  className="sf-btn inline-flex items-center gap-2"
                >
                  Paste text
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.csv"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
            </div>

            {/* 本地浏览器零上传账本留存保险箱（防止刷新丢失，支持 1 键恢复与 1 键隐私擦除） */}
            {recentLedgers.length > 0 && (
              <div
                data-ui="recent-vault"
                className="mt-6 rounded-xl border border-slate-200 bg-white p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                    <ShieldCheck className="size-4 text-emerald-800" />
                    <span>
                      Saved on this device
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearRecentLedgers}
                    className="sf-btn inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-950 cursor-pointer"
                  >
                    <Trash2 className="size-3.5" />
                    <span>Clear Local Vault</span>
                  </button>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {recentLedgers.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        if (isExtracting) return;
                        inputRevision.current++;
                        setEngineMode("local_zero_upload");
                        setBatchFiles([]);
                        setUploadedPageImages([]);
                        setUploadedFileName("");
                        setLedgerReady(true);
                        setSearchQuery("");
                        setCategoryFilter("ALL");
                        setExtraction(item.result);
                        setCustomRawText(item.rawText || "");
                        setInputMode("paste");
                        setStatusNotice(
                          `Restored ${localHistoryLabel(item.result.institution)} · ${item.result.statementPeriod}`
                        );
                      }}
                      className="sf-btn inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-950 hover:border-[#3b82f6] cursor-pointer"
                    >
                      <span className="truncate max-w-[180px] font-semibold">
                        {localHistoryLabel(item.result.institution)}
                      </span>
                      <span className="font-mono text-slate-600 tabular-nums">
                        {item.result.transactions.length} tx
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          !item.result.meta.warnings?.includes(INFERRED_BALANCE) && item.result.reconciliation.isBalanced
                            ? "bg-emerald-50 text-emerald-800"
                            : "bg-amber-50 text-amber-800"
                        }`}
                      >
                        {!item.result.meta.warnings?.includes(INFERRED_BALANCE) && item.result.reconciliation.isBalanced ? "Balanced" : "Review"}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 预设样本选择栏（标记 data-ui 作为工作台顶部控件） */}
            {inputMode === "sample" && <div
              data-ui="sample-switcher"
              className="mt-4 flex flex-wrap gap-2"
            >
              {SAMPLE_PRESETS.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  aria-pressed={selectedSampleId === sample.id}
                  onClick={() => handleSelectSample(sample.id)}
                  className="sf-btn rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 aria-pressed:border-blue-400 aria-pressed:bg-blue-50 aria-pressed:text-blue-800"
                >
                  {sample.name}
                </button>
              ))}
            </div>}

            {/* $199 Firm Pilot 专属自助交付舱：一键提交疑难银行定制模板需求 & 多席位激活指引 */}
            {billing.plan === "business" && (
              <div className="mt-4 rounded-xl border border-[#0066cc]/40 bg-blue-50 p-4 text-xs text-slate-700">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="font-semibold text-slate-950">
                      Boutique Firm Pilot Concierge Active (Unlimited Team Seats)
                    </div>
                    <div className="mt-0.5 text-slate-600">
                      Keep your activation link private. Describe your bank layout or the columns you need. Do not include account numbers.
                    </div>
                  </div>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const fd = new FormData(e.currentTarget);
                      const contactEmail = String(fd.get("contactEmail") || billing.customerEmail || "").trim();
                      const bankName = String(fd.get("bankName") || "").trim();
                      if (!bankName || !contactEmail) return;
                      const formEl = e.currentTarget;
                      try {
                        const r = await fetch("/api/pilot-intake", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            email: contactEmail,
                            restoreToken: billing.restoreToken || undefined,
                            bankName,
                            notes: "Submitted from Firm Pilot Workbench",
                          }),
                        });
                        const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
                        if (!r.ok || !d.ok) {
                          setStatusNotice(d.error || "Unable to queue bank tuning — please email hello@statementflow.win.");
                          return;
                        }
                        formEl.reset();
                        setStatusNotice(`Tuning request received for "${bankName}". Contact: ${contactEmail}.`);
                      } catch {
                        setStatusNotice("Network error — please email hello@statementflow.win directly.");
                      }
                    }}
                    className="flex flex-wrap items-center gap-2 shrink-0"
                  >
                    <input
                      name="contactEmail"
                      type="email"
                      required
                      defaultValue={billing.customerEmail || ""}
                      placeholder="Your firm email..."
                      className="ui-input px-3 py-2 text-xs w-44"
                    />
                    <input
                      name="bankName"
                      type="text"
                      required
                      placeholder="Bank name & QBO/Xero format..."
                      className="ui-input px-3 py-2 text-xs w-52"
                    />
                    <button
                      type="submit"
                      className="sf-btn rounded-lg bg-[#0066cc] px-3.5 py-2 font-semibold text-white cursor-pointer"
                    >
                      Request tuning
                    </button>
                  </form>
                </div>
              </div>
            )}

            {/* 双栏工作台：左右各自独立标记 [data-ui] 并严格控制高度 < 820px */}
            <div className={`sf-panels mt-4 grid grid-cols-1 items-start gap-4 ${preparing ? "lg:grid-cols-[1.65fr_1fr]" : "lg:grid-cols-[1fr_2.25fr]"}`}>
              {/* 左栏 [data-ui]：原始票据文本流与一键提取引擎 */}
              <div
                data-ui="source-panel"
                data-reveal
                style={{ "--delay": "120ms" } as React.CSSProperties}
                className="ui-surface min-w-0 p-4 xl:p-5 [overflow-wrap:anywhere]"
              >
                <div className="flex items-center gap-2.5">
                  <FileText className="size-5 shrink-0 text-slate-600" />
                  <h3 id="statement-source" tabIndex={-1} className="min-w-0 text-lg font-semibold">Source statement</h3>
                </div>
                {uploadedFileName && <p className="mt-2 text-sm font-medium">{inputMode === "sample" && "Sample · "}{uploadedFileName}</p>}
                {ledgerReady && (
                  <p className="mt-1.5 text-sm text-slate-600 tabular-nums">
                    {extraction.currency} · {extraction.statementPeriod}
                  </p>
                )}
                {showPreview && engineControls}
                <div className="mt-4">
                  <label
                    htmlFor="raw-statement-stream"
                    className="block text-sm font-medium text-slate-700"
                  >
                    {uploadedPageImages.length ? "Scan selected" : batchFiles.length > 1 ? "Batch source (read only)" : "Statement text"}
                    {preparing && localMode && canRun && (
                      <span aria-hidden="true" className="float-right hidden text-xs font-normal text-slate-600 lg:inline">Run: Ctrl / ⌘ + Enter</span>
                    )}
                  </label>
                  <textarea
                    id="raw-statement-stream"
                    aria-keyshortcuts={preparing && localMode && canRun ? "Control+Enter Meta+Enter" : undefined}
                    value={customRawText}
                    readOnly={isExtracting || batchFiles.length > 1 || uploadedPageImages.length > 0}
                    placeholder={uploadedPageImages.length ? `${uploadedPageImages.length} pages ready for Cloud AI OCR` : "Paste a date, description and amount per line. Include opening and closing balances if available."}
                    onChange={(e) => {
                      inputRevision.current++;
                      setLedgerReady(false);
                      setStatusNotice(e.target.value.trim() ? "Text ready" : inputMode === "upload" ? "Paste new text or choose another file." : "");
                      setCustomRawText(e.target.value);
                      if (inputMode === "sample") {
                        setInputMode("paste");
                        setUploadedFileName("");
                      }
                    }}
                    onKeyDown={e => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && localMode && preparing && canRun && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleRunExtraction();
                      }
                    }}
                    rows={uploadedPageImages.length ? 3 : preparing ? 13 : ledgerReady ? 9 : 6}
                    className="ui-input mt-2 block min-h-36 w-full p-3 text-sm leading-6 tabular-nums text-slate-950 placeholder:text-slate-500"
                  />
                </div>
                {!preparing && (
                  <>
                    {ledgerReady && engineControls}
                    {runControls}
                  </>
                )}
                {ledgerReady && statusNotice && (
                  <p role="status" className="mt-3 text-[13px] text-slate-600">{statusNotice}</p>
                )}
              </div>

              {/* 右栏 [data-ui]：确定性对账面板 + 导出工具栏 + 可编辑明细表 */}
              <div
                id="ledger-review"
                tabIndex={-1}
                role="region"
                aria-label="Statement review"
                data-ui="ledger-panel"
                data-reveal
                style={{ "--delay": "180ms" } as React.CSSProperties}
                className="ui-surface min-w-0 scroll-mt-20 p-4 xl:p-5 [overflow-wrap:anywhere]"
              >
                {showPreview ? (
                  <SamplePreview
                    sample={findSampleById(selectedSampleId) ?? SAMPLE_PRESETS[0]}
                    onOpen={() => openSample(selectedSampleId)}
                  />
                ) : !ledgerReady ? (
                  <>
                    <div role={importFailed ? "alert" : "status"} className="flex items-start gap-3">
                      {importFailed ? <AlertTriangle className="mt-0.5 size-6 shrink-0 text-amber-700" /> : <FileCheck2 className="mt-0.5 size-6 shrink-0 text-slate-600" />}
                      <div>
                        <h3 id="import-status" tabIndex={-1} className="text-lg font-semibold">
                          {importFailed ? "Check your statement" : isExtracting ? "Reading statement…" : "Extraction settings"}
                        </h3>
                        {statusNotice && <p className="mt-1 text-sm text-slate-600">{statusNotice}</p>}
                        {importFailed && (
                          <div className="mt-3 flex flex-wrap gap-2 text-sm font-medium">
                            {customRawText && !needsCloud && <button type="button" className="sf-btn rounded-lg border border-slate-200 bg-white px-3 py-2" onClick={editSource}>Edit text</button>}
                            <button type="button" onClick={() => fileInputRef.current?.click()} className="sf-btn rounded-lg border border-slate-200 bg-white px-3 py-2">Choose another file</button>
                          </div>
                        )}
                      </div>
                    </div>
                    {engineControls}
                    {runControls}
                  </>
                ) : <>
                <div className="sf-report" role="status" data-state={reportState}>
                  {reportState === "match" ? <CheckCircle2 /> : <AlertTriangle />}
                  <div>
                    <h3 id="review-result" tabIndex={-1}>{inputMode === "sample" && "Sample · "}{!rowCount ? "No transactions to check" : inferred ? "Balances estimated" : rec.isBalanced ? "Equation Balanced" : statement ? "Balances differ" : "Totals differ"}</h3>
                    <p>{rowCount ? `Calculated ${amountLabel(rec.calculatedClosing)} · ${statement ? "Closing balance" : "Total"} ${amountLabel(rec.closingBalance)}` : "Add a row or run extraction again."}</p>
                    {rowCount > 0 && inferred && <p>Check missing balances against the original.</p>}
                  </div>
                  <div className="sf-report-result">
                    <span>{reportState === "estimate" ? "Source check" : "Difference"}</span>
                    <strong>{reportState === "estimate" ? "Review" : amountLabel(rec.discrepancy)}</strong>
                  </div>
                </div>
                {/* 4 项关键核算指标（期初与期末余额支持直接行内校准） */}
                <div className={`sf-totals mt-4 grid gap-2 ${wideTotals ? "grid-cols-1 min-[480px]:grid-cols-2" : "grid-cols-2 sm:grid-cols-4"}`}>
                  <div className="ui-tile p-3.5">
                    <div className="flex items-center justify-between text-sm text-slate-600">
                      Opening balance <Pencil className="size-3" />
                    </div>
                    <div className="sf-edit mt-1">
                      <span aria-hidden="true">{amountLabel(rec.openingBalance)}</span>
                    <input
                      type="number"
                      step="0.01"
                      aria-label="Opening Balance"
                      value={rec.openingBalance}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        updateReconciliationBalance(
                          "openingBalance",
                          Number.isFinite(val) ? val : 0
                        );
                      }}
                      className="ui-input w-full px-2 py-1 text-base font-semibold tabular-nums text-slate-950"
                    />
                    </div>
                  </div>
                  <div className="ui-tile p-3.5">
                    <div className="text-sm text-slate-600">
                      Credits
                    </div>
                    <div className="mt-1 text-base font-semibold tabular-nums text-emerald-800">
                      {rec.totalCredits > 0 && "+"}{amountLabel(rec.totalCredits)}
                    </div>
                  </div>
                  <div className="ui-tile p-3.5">
                    <div className="text-sm text-slate-600">
                      Debits
                    </div>
                    <div className="mt-1 text-base font-semibold tabular-nums text-slate-950">
                      {statement && rec.totalDebits > 0 && "−"}{amountLabel(rec.totalDebits)}
                    </div>
                  </div>
                  <div className="ui-tile p-3.5">
                    <div className="flex items-center justify-between text-sm text-slate-600">
                      {statement ? "Closing balance" : "Total due"} <Pencil className="size-3" />
                    </div>
                    <div className="sf-edit mt-1">
                      <span aria-hidden="true">{amountLabel(rec.closingBalance)}</span>
                    <input
                      type="number"
                      step="0.01"
                      aria-label="Closing Balance"
                      value={rec.closingBalance}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        updateReconciliationBalance(
                          "closingBalance",
                          Number.isFinite(val) ? val : 0
                        );
                      }}
                      className="ui-input w-full px-2 py-1 text-base font-semibold tabular-nums text-slate-950"
                    />
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-base font-semibold">
                    Transactions
                    <span role="status" className="text-[13px] font-normal text-slate-600">
                      {rowSummary}
                    </span>
                  </h3>
                  <div className="sf-filters flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-600" />
                      <input
                        ref={searchField}
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={e => {
                          if (filtering && e.key === "Escape") {
                            e.preventDefault();
                            clearFilters();
                          }
                        }}
                        placeholder="Search"
                        aria-label="Search by merchant, description or date"
                        className="ui-input min-h-11 w-44 pr-9 pl-9 text-sm xl:w-48"
                      />
                      {filtering && filteredTransactions.length > 0 && (
                        <button type="button" className="sf-btn absolute inset-y-0 right-0 grid w-9 place-items-center rounded-lg text-slate-600" aria-label="Clear filters" title="Clear filters" onClick={clearFilters}>
                          <X className="size-4" />
                        </button>
                      )}
                    </div>

                    <select
                      aria-label="Filter by category"
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                      className="ui-input min-h-11 max-w-40 px-3 text-sm xl:max-w-none"
                    >
                      <option value="ALL">All categories</option>
                      {ALL_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      ref={addRow}
                      onClick={handleAddTransactionRow}
                      className="sf-btn inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-slate-100 px-3.5 py-2 text-sm font-medium text-slate-950"
                    >
                      <Plus className="size-4" />
                      <span>Add row</span>
                    </button>

                  </div>

                </div>

                {/* 紧凑滚动交易明细表（限制最大高度以避免 [data-ui] 超出 1.6×视口高度） */}
                <a href="#ledger-exports"
                  onClick={event => {
                    event.preventDefault();
                    document.getElementById("ledger-exports")?.focus();
                  }}
                  className="sr-only focus:not-sr-only focus:mt-3 focus:inline-block focus:text-blue-800">
                  Skip to export options
                </a>
                <div className="sf-ledger-scroll mt-3 max-h-80 scroll-pt-12 overflow-auto rounded-lg border border-slate-200 bg-white">
                  <table className="ui-table w-full text-left text-sm" aria-label="Editable transactions">
                    <thead className="sticky top-0 z-10 bg-slate-50">
                      <tr className="text-[13px] text-slate-600">
                        <th className="py-2.5 pr-2 pl-2 font-medium">Date</th>
                        <th className="py-2.5 px-2 font-medium">Merchant</th>
                        <th className="py-2.5 px-2 font-medium">Category</th>
                        <th className="py-2.5 px-2 font-medium">Type</th>
                        <th className="py-2.5 px-2 text-right font-medium">
                          Amount ({extraction.currency})
                        </th>
                        <th className="py-2.5 pl-2 text-right font-medium">
                          <span className="sr-only">Remove</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTransactions.slice(0, visibleCount).map((tx, index) => (
                        <tr key={tx.id} className="align-middle">
                          <td className="py-2 pr-2 pl-2 tabular-nums text-slate-700">
                            <input
                              type="text"
                              value={tx.date}
                              aria-label={`Date for ${tx.merchant}`}
                              onChange={(e) =>
                                updateTransaction(tx.id, {
                                  date: e.target.value,
                                })
                              }
                              className="ui-input w-[106px] px-2 py-1.5 font-mono text-xs tabular-nums"
                            />
                          </td>
                          <td className="py-2 px-1">
                            <textarea
                              ref={index === 0 ? firstMerchant : undefined}
                              rows={1}
                              value={tx.merchant}
                              title={tx.merchant}
                              aria-label={`Merchant for ${tx.date}`}
                              onChange={(e) => updateTransaction(tx.id, {
                                merchant: e.target.value.replace(/[\r\n]+/g, " "),
                              })}
                              className="ui-input block w-full min-w-0 resize-none px-2.5 py-1.5"
                            />
                          </td>
                          <td className="py-2 px-1">
                            <select
                              aria-label={`Category for ${tx.merchant}`}
                              title={tx.category}
                              value={tx.category}
                              onChange={(e) =>
                                updateTransaction(tx.id, {
                                  category: e.target
                                    .value as TransactionCategory,
                                })
                              }
                              className="ui-input min-w-[96px] max-w-[172px] xl:max-w-[190px] px-2 py-1.5 text-base"
                            >
                              {ALL_CATEGORIES.map((cat) => (
                                <option key={cat} value={cat}>
                                  {cat}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-1">
                            <button
                              type="button"
                              title={tx.type === "credit" ? "Change to debit" : "Change to credit"}
                              onClick={() =>
                                updateTransaction(tx.id, {
                                  type:
                                    tx.type === "credit" ? "debit" : "credit",
                                })
                              }
                              className={`sf-btn whitespace-nowrap rounded-md px-2.5 py-1 text-sm font-semibold ${
                                tx.type === "credit"
                                  ? "bg-emerald-50 text-emerald-800"
                                  : "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {tx.type === "credit" ? "Credit" : "Debit"}
                            </button>
                          </td>
                          <td className="py-2 px-1 text-right">
                            <div className="sf-edit sf-amount font-semibold tabular-nums" title={amountLabel(tx.amount)}>
                            <span aria-hidden="true">{tx.amount.toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                            <input
                              type="number"
                              step="0.01"
                              aria-label={`Amount for ${tx.merchant}`}
                              value={tx.amount}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                updateTransaction(tx.id, {
                                  amount: Number.isFinite(val)
                                    ? Math.abs(val)
                                    : 0,
                                });
                              }}
                              className="ui-input w-full min-w-0 px-2 py-1.5 text-right text-base tabular-nums"
                            />
                            </div>
                          </td>
                          <td className="py-2 pl-2 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteTransactionRow(tx.id)}
                              aria-label={`Delete ${tx.merchant}`}
                              className="sf-btn inline-flex size-9 items-center justify-center rounded-md text-slate-500 hover:bg-rose-50 hover:text-rose-800"
                            >
                              <Trash2 className="size-4" />
                            </button>
                          </td>
                        </tr>
                      ))}
                      {isCustomUnpaid && filteredTransactions.length > 5 && (
                          <tr>
                            <td colSpan={6} className="p-3">
                              <div className="rounded-lg bg-slate-50 p-3">
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                  <p className="text-sm text-slate-700">Showing 5 of {filteredTransactions.length} matching rows. Totals include the entire ledger.</p>
                                  <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                                    <button
                                      type="button"
                                      disabled={directCheckoutLoading === "business"}
                                      onClick={() =>
                                        void startDirectCheckout("business", "table_row_lock")
                                      }
                                      className="sf-btn min-h-10 rounded-lg border border-slate-200 bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-slate-200 cursor-pointer"
                                    >
                                      {directCheckoutLoading === "business"
                                        ? "Opening..."
                                        : "Firm Pilot · $199"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={directCheckoutLoading === "pro"}
                                      onClick={() =>
                                        void startDirectCheckout("pro", "table_row_lock")
                                      }
                                      className="sf-btn min-h-10 rounded-lg bg-[#0066cc] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0058b3] cursor-pointer"
                                    >
                                      {directCheckoutLoading === "pro"
                                        ? "Opening..."
                                        : "Unlock full export · $29 →"}
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                      )}
                    </tbody>
                  </table>
                  {!filteredTransactions.length && (
                    <p className="mx-auto p-5 text-center text-sm text-slate-600">
                      {filtering ? "No transactions match." : "No transactions left. Add a row or run extraction again."}
                      {filtering && <button type="button" className="sf-btn ml-2 font-medium text-blue-700" onClick={clearFilters}>Clear filters</button>}
                    </p>
                  )}
                </div>
                <div className="mt-4 border-t border-slate-200 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <h3 id="ledger-exports" tabIndex={-1} className="font-semibold">Export ledger</h3>
                    {isCustomUnpaid && (
                      <button type="button" disabled={directCheckoutLoading === "pro"}
                        onClick={() => void startDirectCheckout("pro", "workbench_bar")}
                        className="sf-btn text-sm font-semibold text-slate-800 hover:underline disabled:opacity-60">
                        {directCheckoutLoading === "pro" ? "Opening…" : "Unlock exports · $29"}
                      </button>
                    )}
                  </div>
                  <p className="mt-1 flex max-w-none items-start gap-1.5 text-[13px] text-slate-600">
                    {isCustomUnpaid && rowCount > 0 && <LockKeyhole className="mt-0.5 size-3.5 shrink-0" />}
                    <span>
                      {!rowCount ? "Add a transaction to export." : isCustomUnpaid
                        ? `${csvPreview ? "Free CSV: first 5 rows. " : ""}Full exports require a one-time license.`
                        : "Excel includes transactions and reconciliation on separate sheets."}
                      {filtering && " Filters only change this view."}
                    </span>
                  </p>
                  <div className="sf-exports mt-3 flex flex-wrap items-center gap-2">
                    {csvPreview && csvButton}
                    <button type="button" disabled={!rowCount} onClick={handleExportExcel}
                      className={`sf-btn ${csvPreview ? "" : "sf-primary"}`}>
                      {isCustomUnpaid ? <LockKeyhole className="size-4" /> : <FileSpreadsheet className="size-4" />}
                      Export Excel (.xlsx)
                    </button>
                    {!csvPreview && csvButton}
                    <button type="button" disabled={!rowCount} onClick={handleExportQuickBooks} className="sf-btn">QuickBooks</button>
                    <button type="button" disabled={!rowCount} onClick={handleExportXero} className="sf-btn">Xero</button>
                    <button type="button" disabled={!rowCount} onClick={handleExportJson} className="sf-btn">JSON</button>
                    <button type="button" disabled={!rowCount} onClick={handleCopyJson}
                      aria-label="Copy JSON to clipboard" title="Copy JSON to clipboard" className="sf-btn">
                      {copiedJson ? <Check className="size-4 text-emerald-800" /> : <Copy className="size-4" />}
                    </button>
                  </div>
                  <p role="status" className="mt-2 text-sm text-slate-700 empty:mt-0">{exportNotice}</p>
                </div>
                </>}
              </div>
            </div>
          </div>
        </section>

        {/* 深空黑馆藏视觉与高速票据印刷机实拍流（下沉至品牌历史背书层，不阻挡首屏用工具） */}
        <section className="bg-[#0a0b0e] py-16 text-[#f5f5f7] lg:py-22">
          <div className="sf-wrap">
            <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12">
              <figure
                data-reveal
                style={{ "--delay": "0ms" } as React.CSSProperties}
                className="flex flex-col justify-between lg:col-span-7"
              >
                <div className="overflow-hidden rounded-xl bg-[#141720]">
                  <Image
                    src="/assets/blythe-house-ledger-room-1924.jpg"
                    alt="Clerks reconciling bound bank ledgers at the Post Office Savings Bank in Blythe House, London, 1924"
                    width={1920}
                    height={1440}
                    loading="lazy"
                    unoptimized
                    className="sf-archival-img aspect-[4/3] w-full"
                  />
                </div>
                <figcaption className="mt-4 flex flex-wrap items-baseline justify-between gap-2 text-sm text-[#a0a6b5]">
                  <span>
                    Post Office Savings Bank ledger hall, Blythe House, London,
                    1924.
                  </span>
                  <span className="tabular-nums text-[#f5f5f7]">
                    Archive photograph
                  </span>
                </figcaption>
              </figure>

              <div
                data-reveal
                style={{ "--delay": "90ms" } as React.CSSProperties}
                className="flex flex-col justify-between gap-6 lg:col-span-5"
              >
                <div>
                  <div className="overflow-hidden rounded-xl bg-[#141720]">
                    <video
                      ref={pressVideoRef}
                      src="/assets/the-910-ton-printing-presses-at-the.webm"
                      poster="/assets/the-910-ton-printing-presses-at-the-poster.jpg"
                      width={854}
                      height={480}
                      muted
                      loop
                      playsInline
                      preload="metadata"
                      className="aspect-video w-full object-cover"
                    />
                  </div>
                  <div className="mt-4 flex flex-wrap items-baseline justify-between gap-2 text-sm text-[#a0a6b5]">
                    <span>Printing presses at the Las Vegas Review-Journal.</span>
                  </div>
                </div>
                <div className="border-t border-white/20 pt-5">
                  <div className="text-xl font-semibold">Opening balance + credits − debits</div>
                  <p className="mt-2 text-[#bfc6d1]">Compare this result with the closing balance on the bank statement. A match checks the arithmetic, not the accuracy of every entry.</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* =====================================================================
            CHAPTER 3: HOW IT WORKS & ARCHIVAL PROOF - ARCHITECTURAL STONE (#e4e3df)
            Blueprint: "Stages as one bar" + Museum Collection Gallery
            ===================================================================== */}
        <section
          id="how-it-works"
          className="bg-[#e4e3df] py-16 text-[#141413] lg:py-24"
        >
          <div className="sf-wrap">
            <div
              data-reveal
              className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end"
            >
              <div>
                <h2 className="sf-head text-[#141413]">
                  How the balance check works
                </h2>
                <p className="sf-lead mt-4 text-[#4a4944]">
                  Check the original dates and amounts, then compare the calculated and reported balances. Edits update the difference as you work.
                </p>
              </div>
              <a
                href="#workbench"
                className="sf-btn inline-flex min-h-11 items-center gap-2 self-start rounded-lg bg-[#141413] px-5 py-2.5 text-sm font-semibold text-[#f5f5f7] lg:self-auto"
              >
                <span>Open workspace</span>
                <ArrowUpRight className="size-4" />
              </a>
            </div>

            {/* Blueprint: Stages as one bar (single full-width proportional bar) */}
            <div
              data-ui="pipeline-bar"
              data-reveal
              style={{ "--delay": "90ms" } as React.CSSProperties}
              className="mt-10 grid grid-cols-1 overflow-hidden rounded-xl lg:grid-cols-12"
            >
              {PIPELINE_STAGES.map((stage) => (
                <div
                  key={stage.stepWord}
                  className={`flex flex-col justify-between p-6 ${stage.shareClass} ${stage.bgClass}`}
                >
                  <div className="flex items-center justify-between gap-2 text-sm opacity-80">
                    <span className="font-medium">{stage.stepWord}</span>
                  </div>
                  <div className="mt-6">
                    <div className="text-base font-semibold">{stage.title}</div>
                    <p className="mt-2 text-sm leading-relaxed opacity-90">
                      {stage.detail}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            {/* Archival Financial Ledger & Engraving Gallery (4 Museum Plates, flush edges) */}
            <div
              id="archival-proof"
              data-reveal
              style={{ "--delay": "150ms" } as React.CSSProperties}
              className="mt-16 grid grid-cols-1 gap-8 lg:mt-24 lg:grid-cols-12"
            >
              {ARCHIVAL_PLATES.map((plate, idx) => (
                <figure
                  key={plate.src}
                  data-reveal
                  style={
                    { "--delay": `${idx * 70}ms` } as React.CSSProperties
                  }
                  className={`flex flex-col justify-between ${plate.spanClass}`}
                >
                  <div className="overflow-hidden rounded-xl bg-[#141413]">
                    <Image
                      src={plate.src}
                      alt={plate.alt}
                      width={plate.width}
                      height={plate.height}
                      loading="lazy"
                      unoptimized
                      className={`sf-archival-img w-full ${plate.aspectClass}`}
                    />
                  </div>
                  <figcaption className="mt-4">
                    <div className="text-base font-semibold text-[#141413]">
                      {plate.title}
                    </div>
                    <p className="mt-1 text-sm text-[#4a4944]">
                      {plate.caption}
                    </p>
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        </section>

        {/* =====================================================================
            CHAPTER 4: PRICING - CRISP PAPER (#ffffff)
            Blueprint: "Plans that step up" (Bottom-aligned ascending columns, no SVGs)
            ===================================================================== */}
        <section
          id="pricing"
          className="bg-[#ffffff] py-16 text-[#111215] lg:py-24"
        >
          <div className="sf-wrap">
            <div
              data-reveal
              className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end"
            >
              <div>
                <h2 className="sf-head text-[#111215]">Plans and pricing</h2>
                <p className="mt-3 text-base text-[#494b52]">
                  Try a statement before you pay. Full exports are a one-time purchase. Firms can also request a separate onboarding pilot.
                </p>
              </div>

              <div className="inline-flex items-center gap-2 rounded-xl bg-[#f5f5f7] px-4 py-2.5 text-sm font-medium text-[#111215]">
                <ShieldCheck className="size-4 text-[#0066cc]" />
                <span>Checkout by Creem.io</span>
              </div>
            </div>

            <div className="mt-10 grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
              {/* Tier 1: Starter */}
              <div
                data-reveal
                style={{ "--delay": "0ms" } as React.CSSProperties}
                className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl bg-[#f5f5f7] text-[#111215] lg:col-span-4"
              >
                <div className="p-8">
                  <div className="text-base font-semibold">Free Preview</div>
                  <div className="mt-3 flex items-baseline gap-1.5">
                    <span className="sf-lead font-semibold tabular-nums">
                      $0
                    </span>
                    <span className="text-sm text-[#494b52]">no signup</span>
                  </div>
                  <p className="mt-3 text-sm text-[#494b52]">
                    Try a sample or compare a statement with your original file.
                  </p>
                  <ul className="mt-6 space-y-2.5 text-sm text-[#111215]">
                    <li>2 free cloud runs for single text documents</li>
                    <li>Local text extraction, one file at a time</li>
                    <li>Closing balance comparison</li>
                    <li>5-row CSV preview for longer ledgers · full sample exports</li>
                  </ul>
                </div>

                <a
                  href="#workbench"
                  className="sf-btn flex min-h-16 w-full items-center justify-between bg-[#e2e2e8] px-8 text-base font-semibold text-[#111215]"
                >
                  <span>Try Free Studio</span>
                  <span className="tabular-nums">Free</span>
                </a>
              </div>

              {/* Tier 2: Full export license */}
              <div
                data-reveal
                style={{ "--delay": "90ms" } as React.CSSProperties}
                className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl bg-[#151921] text-[#f5f5f7] lg:col-span-4"
              >
                <div className="p-8">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base font-semibold text-white">
                      Full export license
                    </span>
                    <span className="rounded-md bg-[#0066cc] px-2.5 py-1 text-sm font-semibold text-white">
                      One time
                    </span>
                  </div>
                  <div className="mt-3 flex items-baseline gap-1.5">
                    <span className="sf-lead font-semibold tabular-nums text-white">
                      $29
                    </span>
                    <span className="text-sm text-[#a0a6b5]">one-time</span>
                  </div>
                  <p className="mt-3 text-sm text-[#a0a6b5]">
                    A lifetime license for full exports. Review one text statement locally or choose cloud processing for batches and scans.
                  </p>
                  <ul className="mt-6 space-y-2.5 text-sm text-[#e2e6f0]">
                    <li>Unlimited batch PDF conversion via Cloud AI</li>
                    <li>Optional cloud OCR sends page images to the model provider</li>
                    <li>Excel workbook · QuickBooks and Xero CSV</li>
                    <li>No monthly subscription</li>
                  </ul>
                </div>

                <button
                  type="button"
                  disabled={directCheckoutLoading === "pro"}
                  onClick={() => void startDirectCheckout("pro", "pricing_card")}
                  className="sf-btn flex min-h-16 w-full items-center justify-between bg-[#0066cc] px-8 text-base font-semibold text-white hover:bg-[#0058b3] disabled:opacity-60 cursor-pointer"
                >
                  <span>{directCheckoutLoading === "pro" ? "Opening Checkout..." : "Unlock full export"}</span>
                  <span className="tabular-nums">$29 once</span>
                </button>
              </div>

              {/* Tier 3: Boutique Firm Pilot ($199) */}
              <div
                data-reveal
                style={{ "--delay": "180ms" } as React.CSSProperties}
                className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl bg-[#0a0b0e] text-[#f5f5f7] lg:col-span-4"
              >
                <div className="p-8">
                  <div className="text-base font-semibold text-white">
                    Bookkeeping Firm Pilot
                  </div>
                  <div className="mt-3 flex items-baseline gap-1.5">
                    <span className="sf-lead font-semibold tabular-nums text-white">
                      $199
                    </span>
                    <span className="text-sm text-[#a0a6b5]">one-time pilot</span>
                  </div>
                  <p className="mt-3 text-sm text-[#a0a6b5]">
                    A guided 14-day pilot for 1–3 client books. Discuss the layout, column mapping and timing before you start.
                  </p>
                  <ul className="mt-6 space-y-2.5 text-sm text-[#e2e6f0]">
                    <li>Unlimited team seats during the pilot</li>
                    <li>Bank template tuning</li>
                    <li>Custom column requests reviewed with your team</li>
                    <li>Private deployment assessed separately</li>
                  </ul>
                </div>

                <button
                  type="button"
                  disabled={directCheckoutLoading === "business"}
                  onClick={() => void startDirectCheckout("business", "pricing_card")}
                  className="sf-btn flex min-h-16 w-full items-center justify-between bg-[#1d2230] px-8 text-base font-semibold text-white hover:bg-[#0066cc] disabled:opacity-60 cursor-pointer"
                >
                  <span>{directCheckoutLoading === "business" ? "Opening Checkout..." : "Start Firm Pilot"}</span>
                  <span className="tabular-nums">$199</span>
                </button>
              </div>
            </div>

            <StatementExample />

            <div className="mt-10 rounded-2xl border border-[#2a3142] bg-[#141720] p-6 sm:p-8">
              <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
                <div className="lg:col-span-7">
                  <div className="text-xs font-semibold uppercase tracking-wider text-[#66b3ff]">
                    For bookkeeping teams
                  </div>
                  <h3 className="mt-1.5 text-xl font-semibold text-white">
                    Will your layout work?
                  </h3>
                  <p className="mt-2 text-sm text-[#a0a6b5]">
                    Start with the bank name and the columns you need. No file is required. If you attach one, use synthetic rows or a redacted sample. Submitting sends your email, request, file name and a text excerpt or scan details to our team.
                  </p>
                </div>

                <form
                  onSubmit={handlePrePilotLeadSubmit}
                  className="rounded-xl border border-white/10 bg-[#0e1118] p-4 lg:col-span-5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-white">
                    <span>Request a sample review</span>
                    <label className="inline-flex items-center gap-1 rounded-md border border-[#0066cc]/50 bg-[#0066cc]/15 px-2 py-1 text-[11px] font-medium text-[#8cc4ff] hover:bg-[#0066cc]/25 cursor-pointer">
                      <Upload className="size-3" />
                      <span>{pilotSampleFile ? "Change file" : "Attach example"}</span>
                      <input
                        type="file"
                        accept=".pdf,.csv,.txt"
                        onChange={handlePilotSampleAttach}
                        className="hidden"
                      />
                    </label>
                  </div>
                  {pilotSampleFile && (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-300 truncate">
                      Ready to send: {pilotSampleFile.name}
                    </div>
                  )}
                  <input
                    type="email"
                    required
                    value={pilotLeadEmail}
                    onChange={(e) => setPilotLeadEmail(e.target.value)}
                    placeholder="partner@yourcpafirm.com"
                    aria-label="Firm work email"
                    className="block min-h-11 w-full rounded-lg border border-white/15 bg-[#161b26] px-3 py-2 text-base text-white placeholder:text-[#7c8498] focus:border-[#0066cc] focus:outline-none sm:text-sm"
                  />
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      required
                      value={pilotLeadBank}
                      onChange={(e) => setPilotLeadBank(e.target.value)}
                      placeholder="e.g. Wells Fargo / Barclays → QBO"
                      aria-label="Target bank and accounting format"
                      className="block min-h-11 min-w-0 flex-1 rounded-lg border border-white/15 bg-[#161b26] px-3 py-2 text-base text-white placeholder:text-[#7c8498] focus:border-[#0066cc] focus:outline-none sm:text-sm"
                    />
                    <button
                      type="submit"
                      disabled={pilotLeadLoading}
                      className="sf-btn min-h-11 shrink-0 rounded-lg bg-[#0066cc] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0058b3] disabled:opacity-60 cursor-pointer"
                    >
                      {pilotLeadLoading ? "Sending..." : "Request review →"}
                    </button>
                  </div>
                  {pilotLeadMsg && (
                    <p className="text-xs font-medium text-emerald-400">
                      {pilotLeadMsg}
                    </p>
                  )}
                </form>
              </div>

              <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="rounded-xl border border-[#242a38] bg-[#0e1118] p-5">
                  <div className="text-xs font-mono text-[#34d399]">
                    FIRM PILOT
                  </div>
                  <div className="mt-1 text-2xl font-bold tabular-nums text-white">
                    $199{" "}
                    <span className="text-xs font-normal text-[#8b92a5]">
                      one-time
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-medium text-white">
                    14-Day Boutique Firm Pilot
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[#9ca3b5]">
                    Use a redacted example to agree on template tuning and check the exported columns in your accounting software.
                  </p>
                </div>

                <div className="rounded-xl border border-[#0066cc] bg-[#0e1118] p-5">
                  <div className="text-xs font-mono text-[#66b3ff]">
                    PRIVATE DEPLOYMENT
                  </div>
                  <div className="mt-1 text-2xl font-bold tabular-nums text-white">
                    $999{" "}
                    <span className="text-xs font-normal text-[#8b92a5]">
                      one-time license
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-medium text-white">
                    Self-hosting assessment
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[#9ca3b5]">
                    Confirm deployment requirements before purchase. Test offline tasks with networking disabled. Cloud OCR and external model calls require a connection and send data outside your environment.
                  </p>
                </div>

                <div className="rounded-xl border border-[#242a38] bg-[#0e1118] p-5">
                  <div className="text-xs font-mono text-[#a0a6b5]">
                    CUSTOM PROJECT
                  </div>
                  <div className="mt-1 text-2xl font-bold tabular-nums text-white">
                    $2,500+{" "}
                    <span className="text-xs font-normal text-[#8b92a5]">
                      custom
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-medium text-white">
                    Integration assessment
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[#9ca3b5]">
                    Describe the destination system and required fields. Integration feasibility, support and delivery dates need separate confirmation.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* =====================================================================
            CHAPTER 5: FAQ - DEEP SLATE (#151921)
            Blueprint: "Accordion of filled tiles"
            ===================================================================== */}
        <section
          id="faq"
          className="bg-[#151921] py-16 text-[#f5f5f7] lg:py-24"
        >
          <div className="sf-wrap">
            <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12">
              <div data-reveal className="lg:col-span-4">
                <h2 className="sf-head text-white">Common questions.</h2>
                <p className="mt-4 text-base text-[#a0a6b5]">
                  What the balance check covers, when data leaves your device and how to review an export.
                </p>
              </div>

              <div
                data-reveal
                style={{ "--delay": "90ms" } as React.CSSProperties}
                className="space-y-2 lg:col-span-8"
              >
                {FAQ_ITEMS.map((item, idx) => (
                  <details
                    key={item.q}
                    name="sf-faq"
                    open={idx === 0}
                    className="group rounded-xl bg-[#1e2430] p-6 text-[#f5f5f7] transition-colors open:bg-[#0066cc] open:text-white"
                  >
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-semibold">
                      <span>{item.q}</span>
                      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#0a0b0e]/25 text-base tabular-nums">
                        +
                      </span>
                    </summary>
                    <p className="mt-3 max-w-xl text-base leading-relaxed opacity-90">
                      {item.a}
                    </p>
                  </details>
                ))}
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* =====================================================================
          CHAPTER 6: FOOTER - OBSIDIAN INK (#0a0b0e)
          Blueprint: "The mark, built large" + Archival Credits
          ===================================================================== */}
      <footer className="overflow-x-clip bg-[#0a0b0e] py-16 text-[#f5f5f7] lg:py-24">
        <div className="sf-wrap">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <div className="text-base font-semibold text-white">
                StatementFlow Financial Engineering
              </div>
              <p className="mt-2 text-sm text-[#a0a6b5]">
                Review transactions and compare balances before importing a statement into your accounting software.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-6 text-sm sm:grid-cols-3 lg:col-span-6">
              <div className="space-y-2">
                <div className="font-semibold text-white">Studio</div>
                <ul className="space-y-1 text-[#a0a6b5]">
                  <li>
                    <a
                      href="#workbench"
                      className="inline-flex min-h-8 items-center hover:text-white"
                    >
                      Live Workbench
                    </a>
                  </li>
                  <li>
                    <a
                      href="#how-it-works"
                      className="inline-flex min-h-8 items-center hover:text-white"
                    >
                      Verification Bar
                    </a>
                  </li>
                  <li>
                    <a
                      href="#archival-proof"
                      className="inline-flex min-h-8 items-center hover:text-white"
                    >
                      Financial history gallery
                    </a>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => setRestoreModalOpen(true)}
                      className="inline-flex min-h-8 items-center text-[#66b3ff] hover:text-white cursor-pointer"
                    >
                      Restore Purchased License
                    </button>
                  </li>
                  <li>
                    <a
                      href="mailto:hello@statementflow.win?subject=StatementFlow%20Accounting%20Partner%20Inquiry"
                      className="inline-flex min-h-8 items-center hover:text-white"
                    >
                      Partnership inquiries
                    </a>
                  </li>
                </ul>
              </div>

              <div className="space-y-2">
                <div className="font-semibold text-white">Exports</div>
                <ul className="space-y-1 text-[#a0a6b5]">
                  <li>
                    <button
                      type="button"
                      disabled={!ledgerReady}
                      onClick={handleExportExcel}
                      className="inline-flex min-h-8 items-center hover:text-white"
                    >
                      Native Excel (.xlsx)
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      disabled={!ledgerReady}
                      onClick={handleExportQuickBooks}
                      className="inline-flex min-h-8 items-center hover:text-white cursor-pointer"
                    >
                      QuickBooks UTF-8 CSV
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      disabled={!ledgerReady}
                      onClick={handleExportJson}
                      className="inline-flex min-h-8 items-center hover:text-white"
                    >
                      Audit Schema JSON
                    </button>
                  </li>
                </ul>
              </div>

              <div className="space-y-2">
                <div className="font-semibold text-white">Billing & API</div>
                <ul className="space-y-1 text-[#a0a6b5]">
                  <li>
                    <button
                      type="button"
                      onClick={() => setAiModalOpen(true)}
                      className="inline-flex min-h-8 items-center hover:text-white"
                    >
                      OpenAI / DeepSeek Setup
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => setCheckoutPlan("pro")}
                      className="inline-flex min-h-8 items-center hover:text-white"
                    >
                      Creem.io MoR
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => setCheckoutPlan("business")}
                      className="inline-flex min-h-8 items-center hover:text-white"
                    >
                      14-day Firm Pilot
                    </button>
                  </li>
                </ul>
              </div>
            </div>
          </div>

          {/* Programmatic SEO 银行与发票转换器内链矩阵（默认展示 Top 16，其余折叠以兼顾 SEO 内链与页面整洁） */}
          <div className="mt-12">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="text-base font-semibold text-white">
                Bank and platform guides
              </div>
              <span className="text-xs text-[#8b92a5]">
                Local text extraction · optional cloud OCR
              </span>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
              {PSEO_BANK_ENTRIES.slice(0, 16).map((bank) => (
                <Link
                  key={bank.slug}
                  href={`/convert/${bank.slug}`}
                  className="inline-flex min-h-10 items-center justify-between rounded-lg bg-[#151921] px-3.5 py-2 text-sm text-[#c5cad6] hover:bg-[#0066cc] hover:text-white"
                >
                  <span>{bank.shortName}</span>
                  <span className="tabular-nums opacity-75">
                    {bank.defaultCurrency}
                  </span>
                </Link>
              ))}
            </div>
            {PSEO_BANK_ENTRIES.length > 16 && (
              <details className="mt-4 rounded-xl border border-[#222733] bg-[#101319] p-4">
                <summary className="cursor-pointer select-none text-sm font-medium text-[#c5cad6] hover:text-white">
                  Browse all {PSEO_BANK_ENTRIES.length} guides
                </summary>
                <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                  {PSEO_BANK_ENTRIES.slice(16).map((bank) => (
                    <Link
                      key={bank.slug}
                      href={`/convert/${bank.slug}`}
                      className="inline-flex min-h-9 items-center justify-between rounded-md bg-[#151921] px-3 py-1.5 text-xs text-[#c5cad6] hover:bg-[#0066cc] hover:text-white"
                    >
                      <span className="truncate pr-2">{bank.shortName}</span>
                      <span className="shrink-0 tabular-nums opacity-70">
                        {bank.defaultCurrency}
                      </span>
                    </Link>
                  ))}
                </div>
              </details>
            )}
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-white/10 pt-6 text-sm text-[#c7ccd9]">
            <span className="font-mono text-xs uppercase tracking-widest text-[#8b92a5]">
              Free Browser-Local Tools:
            </span>
            <a
              href="/tools/quickbooks-csv-fixer"
              className="underline decoration-white/30 underline-offset-4 hover:text-white hover:decoration-white"
            >
              QuickBooks &amp; Xero CSV Import Fixer
            </a>
            <a
              href="/tools/ofx-qbo-to-csv"
              className="underline decoration-white/30 underline-offset-4 hover:text-white hover:decoration-white"
            >
              OFX / QFX / QBO to CSV Converter
            </a>
            <span className="text-white/20">·</span>
            <a
              href="/privacy"
              className="underline decoration-white/30 underline-offset-4 hover:text-white hover:decoration-white"
            >
              Privacy Policy
            </a>
            <a
              href="/terms"
              className="underline decoration-white/30 underline-offset-4 hover:text-white hover:decoration-white"
            >
              Terms of Use
            </a>
          </div>

          <div className="credits mt-10 max-w-2xl text-sm leading-7 text-[#8b92a5]">
            Media credits:{" "}
            <a
              href="https://commons.wikimedia.org/wiki/File:Blythe_House_ledger_room_1924.JPG"
              className="inline-block py-1 underline hover:text-white"
            >
              &ldquo;Blythe House ledger room 1924&rdquo;
            </a>{" "}
            by Post Office Savings Bank (UK), public domain, via Wikimedia
            Commons ·{" "}
            <a
              href="https://www.metmuseum.org/art/collection/search/339836"
              className="inline-block py-1 underline hover:text-white"
            >
              &ldquo;Specimen Sheet of Bank Note Engraving&rdquo;
            </a>{" "}
            by Asher Brown Durand, ca. 1828, public domain (CC0), via The
            Metropolitan Museum of Art ·{" "}
            <a
              href="https://www.metmuseum.org/art/collection/search/339833"
              className="inline-block py-1 underline hover:text-white"
            >
              &ldquo;$1000 Bill for The Greenwich Bank, The City of New
              York&rdquo;
            </a>{" "}
            by Asher Brown Durand, ca. 1828, public domain (CC0), via The
            Metropolitan Museum of Art ·{" "}
            <a
              href="https://www.metmuseum.org/art/collection/search/339851"
              className="inline-block py-1 underline hover:text-white"
            >
              &ldquo;First Merchant&apos;s Exchange, New York: plan of main
              floor&rdquo;
            </a>{" "}
            by Alexander Jackson Davis, probably 1826, public domain (CC0), via
            The Metropolitan Museum of Art ·{" "}
            <a
              href="https://commons.wikimedia.org/wiki/File:New_York_Stock_Exchange,_New_York,_New_York_LCCN2011632356.tif"
              className="inline-block py-1 underline hover:text-white"
            >
              &ldquo;New York Stock Exchange, New York, New York
              LCCN2011632356&rdquo;
            </a>{" "}
            by Carol M. Highsmith, public domain, via Wikimedia Commons ·{" "}
            <a
              href="https://commons.wikimedia.org/wiki/File:The_910_ton_printing_presses_at_the_Las_Vegas_Review-Journal_were_the_largest_in_the_world_when_installed_in_2000.webm"
              className="inline-block py-1 underline hover:text-white"
            >
              &ldquo;The 910 ton printing presses at the Las Vegas
              Review-Journal&rdquo;
            </a>{" "}
            by Harrison Keely,{" "}
            <a
              href="https://creativecommons.org/licenses/by/4.0"
              className="inline-block py-1 underline hover:text-white"
            >
              CC BY 4.0
            </a>
            , via Wikimedia Commons
          </div>
        </div>
      </footer>

      {/* 弹窗组件 */}
      <AISettingsModal
        open={aiModalOpen}
        config={aiConfig}
        onClose={() => setAiModalOpen(false)}
        onSave={saveAiConfig}
      />

      {checkoutPlan && (
        <CheckoutModal
          open={Boolean(checkoutPlan)}
          plan={checkoutPlan}
          gateway={gateway}
          unlockReason={checkoutReason}
          onClose={() => {
            setCheckoutPlan(null);
            setCheckoutReason("");
          }}
          onSuccessActivate={handleActivatePlan}
          onOpenRestore={() => setRestoreModalOpen(true)}
        />
      )}

      <RestoreLicenseModal
        open={restoreModalOpen}
        onClose={() => setRestoreModalOpen(false)}
        onRestored={handleActivatePlan}
      />
    </div>
  );
}
