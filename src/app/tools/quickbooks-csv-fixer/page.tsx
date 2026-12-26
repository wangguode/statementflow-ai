import type { Metadata } from "next";
import CsvFixerClient from "./client";

const title =
  "QuickBooks & Xero CSV Import Fixer — Clean Bank CSV Errors Locally | StatementFlow";
const description =
  "Review bank CSV files in your browser. Check dates and debit signs, combine columns and preview up to 20 export rows free for QuickBooks or Xero.";

export const metadata: Metadata = {
  title,
  description,
  alternates: {
    canonical: "/tools/quickbooks-csv-fixer",
  },
  openGraph: {
    title,
    description,
    url: "/tools/quickbooks-csv-fixer",
    type: "website",
  },
  twitter: {
    card: "summary",
    title,
    description,
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function QuickBooksCsvFixerPage() {
  return <CsvFixerClient />;
}
