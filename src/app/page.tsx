import type { Metadata } from "next";
import { FAQ_ITEMS } from "@/components/statement-copy";
import { StatementWorkbench } from "@/components/statement-workbench";

export const metadata: Metadata = {
  alternates: {
    canonical: "/",
  },
};

const HOME_FAQ_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ_ITEMS.map(({ q, a }) => ({
    "@type": "Question",
    name: q,
    acceptedAnswer: { "@type": "Answer", text: a },
  })),
};

export default function HomePage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(HOME_FAQ_JSON_LD) }}
      />
      <StatementWorkbench />
    </>
  );
}
