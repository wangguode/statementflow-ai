import type { Metadata } from "next";
import OfxConverterClient from "./client";

const title =
  "OFX, QFX & QBO to CSV Converter (Local file processing) | StatementFlow";
const description =
  "Convert Quicken .QFX, QuickBooks Web Connect .QBO, and .OFX bank files into clean CSV, QuickBooks 3-column CSV, or Xero 5-column CSV directly in your browser. Check transaction dates, amounts and counts before export.";

export const metadata: Metadata = {
  title,
  description,
  alternates: {
    canonical: "/tools/ofx-qbo-to-csv",
  },
  openGraph: {
    title,
    description,
    url: "/tools/ofx-qbo-to-csv",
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

export default function OfxQboToCsvPage() {
  return <OfxConverterClient />;
}
