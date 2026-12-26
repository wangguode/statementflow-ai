import React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowUpRight } from "lucide-react";
import { PSEO_BANK_ENTRIES, findPseoBankBySlug } from "@/lib/pseo-banks";
import type { PseoBankEntry } from "@/lib/pseo-banks";
import { FAQ_ITEMS } from "@/components/statement-copy";
import { StatementExample } from "@/components/statement-example";
import { BankQuickDropzone } from "@/components/bank-quick-dropzone";
import { WorkspaceBankLink } from "@/components/workspace-bank-link";

interface PageProps {
  params: Promise<{ slug: string }>;
}

const exportChecks = {
  "Excel (.xlsx)": "Open Transactions and compare the rows with your source. Use Reconciliation to check the opening and closing balances when available.",
  CSV: "Check the signed amount against the debit and credit columns. Map either the signed amount or the separate columns, not both.",
  "QuickBooks CSV": "Preview Date, Description and Amount. Check that month and day are in the right order and withdrawals have a minus sign.",
  "Xero CSV": "Preview *Date, *Amount, Payee, Description and Reference. Check the date order and the signs on money in and money out.",
};

function guideCopy(bank: PseoBankEntry) {
  const destination = bank.slug.startsWith("pdf-to-") || bank.slug.endsWith("-csv-converter");
  const invoice = bank.slug.includes("invoice");
  const heading = destination
    ? `Prepare a CSV for ${bank.institutionName}`
    : `${bank.institutionName} ${invoice ? "invoice" : "statement"} to ${bank.targetFormat}`;
  const description = destination
    ? `Start with a text statement. Compare the CSV with the import template in ${bank.institutionName} before you map the columns. This is a file export, not a live connection.`
    : invoice
      ? "Try a text invoice and compare the date, line items, taxes and total with the original. A statement balance check cannot validate an invoice."
      : `Try one ${bank.institutionName} statement with selectable text. Review dates, amounts and balances before exporting to ${bank.targetFormat}. Layouts vary by account and statement period.`;
  return { heading, description };
}

export async function generateStaticParams() {
  return PSEO_BANK_ENTRIES.map((entry) => ({
    slug: entry.slug,
  }));
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const bank = findPseoBankBySlug(slug);
  if (!bank) {
    return {
      title: "Converter Not Found | StatementFlow",
    };
  }

  const { heading, description } = guideCopy(bank);
  const title = `${heading} | StatementFlow`;

  return {
    title,
    description,
    alternates: {
      canonical: `/convert/${bank.slug}`,
    },
    openGraph: {
      title,
      description,
      type: "website",
      url: `/convert/${bank.slug}`,
    },
    twitter: {
      card: "summary",
      title,
      description,
    },
  };
}

export default async function BankConverterLandingPage({ params }: PageProps) {
  const { slug } = await params;
  const bank = findPseoBankBySlug(slug);
  if (!bank) {
    notFound();
  }

  const { heading, description } = guideCopy(bank);

  // Google Rich Results 结构化数据（SoftwareApplication + FAQPage）
  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "StatementFlow AI",
      applicationCategory: "FinanceApplication",
      operatingSystem: "Web",
      offers: [
        {
          "@type": "Offer",
          name: "Free Browser-Local Preview",
          price: "0.00",
          priceCurrency: "USD",
        },
        {
          "@type": "Offer",
          name: "StatementFlow full export license",
          price: "29.00",
          priceCurrency: "USD",
        },
        {
          "@type": "Offer",
          name: "Bookkeeping Firm Pilot (Unlimited Seats)",
          price: "199.00",
          priceCurrency: "USD",
        },
      ],
      description,
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: FAQ_ITEMS.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: {
          "@type": "Answer",
          text: item.a,
        },
      })),
    },
  ];

  return (
    <div className="min-h-svh overflow-x-clip bg-[#f5f5f7] text-[#111215]">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      {/* 顶栏 */}
      <header className="sticky top-0 z-40 bg-[#f5f5f7]/95 text-[#111215]">
        <div className="sf-wrap flex min-h-16 items-center justify-between gap-4 py-3">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 text-base font-semibold tracking-tight"
          >
            <span className="inline-flex size-7 items-center justify-center rounded-md bg-[#0066cc] text-sm font-semibold text-white">
              S
            </span>
            <span>StatementFlow</span>
          </Link>

          <nav
            aria-label="Converter Navigation"
            className="hidden items-center gap-8 text-base font-medium lg:flex"
          >
            <Link href="/#workbench" className="opacity-80 hover:opacity-100">
              Workspace
            </Link>
            <Link
              href="/#how-it-works"
              className="opacity-80 hover:opacity-100"
            >
              How it works
            </Link>
            <Link href="/#pricing" className="opacity-80 hover:opacity-100">
              Plans
            </Link>
            <a href="#other-banks" className="opacity-80 hover:opacity-100">
              All guides
            </a>
          </nav>

          <WorkspaceBankLink
            bankSlug={bank.slug}
            className="sf-btn inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-[#0066cc] px-4 py-2 text-sm font-semibold text-white"
          >
            <span>Workspace</span>
            <ArrowUpRight className="size-4" />
          </WorkspaceBankLink>
        </div>
      </header>

      <main className="overflow-x-clip">
        <section className="py-12 lg:py-20">
          <div className="sf-wrap grid items-center gap-10 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-8">
              <p className="mb-4 text-xs font-semibold tracking-widest text-blue-700 uppercase">Conversion guide · {bank.targetFormat}</p>
              <h1 className="text-4xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere] sm:text-5xl lg:text-6xl">
                {heading}
              </h1>
              <p className="mt-5 max-w-2xl text-lg leading-relaxed text-slate-700">{description}</p>
              <div className="mt-7 flex flex-wrap items-center gap-5 text-sm font-semibold">
                <a href="#example" className="rounded-lg bg-[#111215] px-5 py-3 text-white hover:bg-blue-700">Try a sample statement</a>
                <Link href="/#pricing" className="text-blue-700 hover:underline">View pricing</Link>
              </div>
            </div>
            <BankQuickDropzone bankSlug={bank.slug} targetFormat={bank.targetFormat} />
          </div>
        </section>
        <section className="bg-white py-14 lg:py-20">
          <div className="sf-wrap">
            <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">Check your {bank.targetFormat} export</h2>
            <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-700">{exportChecks[bank.targetFormat]}</p>
            <StatementExample />
          </div>
        </section>

        <section className="bg-[#151921] py-16 text-[#f5f5f7] lg:py-24">
          <div className="sf-wrap">
            <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12">
              <div className="lg:col-span-4">
                <h2 className="sf-head text-white">Before you export</h2>
                <p className="mt-4 text-base text-[#a0a6b5]">
                  What runs locally, when data is sent and how to check your results.
                </p>
              </div>

              <div className="space-y-3 lg:col-span-8">
                {FAQ_ITEMS.map((faq, idx) => (
                  <details
                    key={faq.q}
                    open={idx === 0}
                    className="group rounded-xl bg-[#1e2430] p-6 text-[#f5f5f7] open:bg-[#0066cc] open:text-white"
                  >
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-semibold">
                      <span>{faq.q}</span>
                      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#0a0b0e]/25 text-base tabular-nums group-open:rotate-45">
                        +
                      </span>
                    </summary>
                    <p className="mt-3 max-w-xl text-base leading-relaxed opacity-90">
                      {faq.a}
                    </p>
                  </details>
                ))}
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer with Full Programmatic SEO Internal Link Matrix */}
      <footer
        id="other-banks"
        className="overflow-x-clip bg-[#0a0b0e] py-16 text-[#f5f5f7] lg:py-24"
      >
        <div className="sf-wrap">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-base font-semibold text-white">
              Related guides · {bank.region}
            </div>
            <span className="text-xs text-[#8b92a5]">
              {PSEO_BANK_ENTRIES.length} conversion guides
            </span>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
            {PSEO_BANK_ENTRIES.filter((item) => item.region === bank.region)
              .slice(0, 12)
              .map((item) => (
                <Link
                  key={item.slug}
                  href={`/convert/${item.slug}`}
                  className={`inline-flex min-h-11 items-center justify-between rounded-lg px-4 py-2 text-sm font-medium ${
                    item.slug === bank.slug
                      ? "bg-[#0066cc] text-white"
                      : "bg-[#151921] text-[#c5cad6] hover:text-white"
                  }`}
                >
                  <span className="truncate pr-2">{item.shortName}</span>
                  <span className="shrink-0 tabular-nums opacity-75">
                    {item.defaultCurrency}
                  </span>
                </Link>
              ))}
          </div>
          <details className="mt-4 rounded-xl border border-[#222733] bg-[#101319] p-4">
            <summary className="cursor-pointer select-none text-sm font-medium text-[#c5cad6] hover:text-white">
              View full directory of all {PSEO_BANK_ENTRIES.length} bank &
              accounting guides
            </summary>
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
              {PSEO_BANK_ENTRIES.map((item) => (
                <Link
                  key={item.slug}
                  href={`/convert/${item.slug}`}
                  className={`inline-flex min-h-9 items-center justify-between rounded-md px-3 py-1.5 text-xs ${
                    item.slug === bank.slug
                      ? "bg-[#0066cc] text-white"
                      : "bg-[#151921] text-[#c5cad6] hover:text-white"
                  }`}
                >
                  <span className="truncate pr-2">{item.shortName}</span>
                  <span className="shrink-0 tabular-nums opacity-70">
                    {item.defaultCurrency}
                  </span>
                </Link>
              ))}
            </div>
          </details>

          <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-6 text-xs text-[#8b92a5]">
            <span>StatementFlow AI · Statement conversion</span>
            <div className="flex flex-wrap items-center gap-5">
              <Link href="/" className="hover:text-white">Workspace</Link>
              <Link href="/tools/quickbooks-csv-fixer" className="hover:text-white">CSV Fixer</Link>
              <Link href="/tools/ofx-qbo-to-csv" className="hover:text-white">OFX Converter</Link>
              <Link href="/privacy" className="hover:text-white">Privacy Policy</Link>
              <Link href="/terms" className="hover:text-white">Terms of Use</Link>
            </div>
          </div>

          <div className="mt-10 flex flex-wrap items-center justify-between gap-4 text-sm text-[#8b92a5]">
            <span>
              StatementFlow AI
            </span>
            <Link
              href="/"
              className="inline-flex min-h-8 items-center text-white underline"
            >
              Back to home
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
