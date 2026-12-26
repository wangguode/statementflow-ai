import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy Policy | StatementFlow AI",
  description:
    "How StatementFlow handles local files, browser storage, cloud OCR, sample submissions and billing information.",
  alternates: {
    canonical: "/privacy",
  },
  openGraph: {
    title: "Privacy Policy | StatementFlow AI",
    description:
      "How StatementFlow handles local files, browser storage, cloud OCR, sample submissions and billing information.",
    url: "/privacy",
    type: "website",
  },
  robots: { index: true, follow: true },
};

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-[#f7f5f0] text-[#161615] py-14 px-4 sm:px-6">
      <div className="max-w-3xl mx-auto space-y-8 leading-relaxed">
        <div className="space-y-2 border-b border-[#dedad0] pb-6">
          <Link href="/" className="text-xs font-mono text-[#14532d] hover:underline">
            ← Back to StatementFlow AI
          </Link>
          <h1 className="text-3xl font-semibold tracking-tight">
            Privacy Policy
          </h1>
          <p className="text-xs font-mono text-[#6b6860]">
            Effective Date: November 27, 2026 · Operator: Wang Guo (@wangguode) ·
            https://statementflow.win
          </p>
        </div>

        <section className="space-y-2.5 text-sm text-[#3d3b36]">
          <h2 className="text-base font-semibold text-[#161615]">
            1. Browser-Local Processing First
          </h2>
          <p>
            Local mode reads one statement with selectable text in your browser. The CSV
            Fixer and OFX converter also process files in the browser. These local operations
            do not send document contents to our extraction service. The hosted site still
            makes network requests, including usage events described below.
          </p>
          <p>
            Importing through a bank guide temporarily places file names and extracted text
            in browser session storage. Saving recent results and source text on this device
            is optional. Use <strong>Clear Local Vault</strong> to remove saved history.
            License details and saved AI settings, including a provider key if supplied,
            are stored separately in this browser.
          </p>
        </section>

        <section className="space-y-2.5 text-sm text-[#3d3b36]">
          <h2 className="text-base font-semibold text-[#161615]">
            2. Cloud AI OCR, sample requests &amp; private deployment
          </h2>
          <p>
            <strong>Cloud AI OCR.</strong> Running cloud extraction sends the file name and
            statement text or page images over HTTPS to our Cloudflare Worker. It forwards
            document content to the model provider for extraction. Scans and batch merging
            require this mode. If you supply a provider key, it is included in the cloud
            request. Review the provider’s data policies before sharing sensitive material.
            We do not store or log documents as part of extraction, sell them or use them
            to train AI models.
          </p>
          <p>
            <strong>Sample requests.</strong> Submitting the pilot form is separate from
            local processing. We record your email, target bank or software, country and
            request details, including any attachment name. The review email can include
            up to 14,000 characters of extracted text or scan details. Messages may be
            stored in an email queue and inbox. Use synthetic or redacted data and remove
            identifying details from the file name.
          </p>
          <p>
            <strong>Private deployment.</strong> Hosting inside a private network does not
            by itself ensure offline operation. Confirm the required workflows and test them
            with networking disabled. External model calls send data outside that network.
          </p>
        </section>

        <section className="space-y-2.5 text-sm text-[#3d3b36]">
          <h2 className="text-base font-semibold text-[#161615]">
            3. Billing &amp; Merchant of Record (Creem.io)
          </h2>
          <p>
            Online payments ($29 full export license and $199 Firm Pilot) are
            processed by our Merchant of Record, <strong>Creem.io</strong>. Credit card
            details, billing addresses, and VAT/sales tax invoices are handled directly
            by Creem.io. StatementFlow records order and license details such as
            customer email, order ID, plan, amount and payment status.
          </p>
        </section>

        <section className="space-y-2.5 text-sm text-[#3d3b36]">
          <h2 className="text-base font-semibold text-[#161615]">
            4. Product usage
          </h2>
          <p>
            We record actions such as page visits and export requests, the country provided
            by our edge service and campaign tags. Campaign tags are kept in session storage
            for navigation between tools. To count free cloud runs, we record a hash of the
            IP address, a run count and a batch identifier. These usage records do not
            require your document contents.
          </p>
        </section>
        <section className="space-y-2.5 text-sm text-[#3d3b36]">
          <h2 className="text-base font-semibold text-[#161615]">
            5. Contact &amp; Data Requests
          </h2>
          <p>
            For privacy questions, enterprise security questionnaires, or order data
            deletion requests, contact{" "}
            <a href="mailto:hello@statementflow.win" className="text-[#14532d] underline">
              hello@statementflow.win
            </a>
            .
          </p>
        </section>
      </div>
    </main>
  );
}
