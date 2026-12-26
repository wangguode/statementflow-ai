import type { Metadata } from "next";
import "./globals.css";

const title = "Bank statements to Excel or CSV | StatementFlow AI";
const description =
  "Read a text PDF locally, check the closing balance and review rows before exporting to Excel, QuickBooks or Xero. Scans require optional cloud OCR.";

export const metadata: Metadata = {
  metadataBase: new URL("https://statementflow.win"),
  title,
  description,
  openGraph: {
    title,
    description,
    url: "https://statementflow.win",
    siteName: "StatementFlow AI",
    type: "website",
  },
  twitter: { card: "summary", title, description },
  robots: {
    index: true,
    follow: true,
  },
};

const APP_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "StatementFlow AI",
  url: "https://statementflow.win",
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web",
  description,
  offers: [
    {
      "@type": "Offer",
      name: "Free Preview",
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
      name: "Boutique Bookkeeping Firm Pilot",
      price: "199.00",
      priceCurrency: "USD",
    },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="js" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Stack+Sans+Headline:wght@500;600&family=Stack+Sans+Text:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(APP_JSON_LD) }}
        />
        <script src="https://pulse.statementflow.win/api/pixel.js" defer />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
