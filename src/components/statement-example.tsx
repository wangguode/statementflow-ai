import Link from "next/link";
import { ArrowUpRight, Download } from "lucide-react";

// Plain-text counterpart of the split-row fixture in statement-pages.test.mjs.
const example = `--- PDF page 1 ---
Opening Balance 100.00
Date Description Amount Balance
2026-12-01 Deposit 45.00 145.00
2026-12-02 Groceries
Page 1 of 2
--- PDF page 2 ---
Page 2 of 2
Date Description Amount Balance
10.25 134.75
2026-12-03 Card 5.00 129.75
Closing Balance 129.75`;

export function StatementExample() {
  return (
    <section id="example" aria-labelledby="example-title" className="mt-10 grid scroll-mt-20 items-center gap-8 rounded-2xl border border-slate-200 bg-slate-50 p-5 sm:p-8 lg:grid-cols-2 lg:p-10">
      <div>
        <p className="text-xs font-semibold tracking-widest text-blue-700 uppercase">Local example · Synthetic data</p>
        <h3 id="example-title" className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">One transaction, two pages</h3>
        <p className="mt-3 max-w-lg text-base leading-relaxed text-slate-700">
          The first page ends with “Groceries”. Its amount, 10.25, starts the next page. Try the text file in the workspace: choose <strong>Upload file</strong>, keep <strong>Local</strong> selected and run extraction.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-semibold">
          <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(example)}`} download="split-row.txt" className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-white hover:bg-[#0058b3]">
            <Download className="size-4" /> Download example (.txt)
          </a>
          <Link href="/#workbench" className="inline-flex min-h-11 items-center gap-1 text-blue-800 hover:underline">Open workspace <ArrowUpRight className="size-4" /></Link>
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white text-sm text-slate-900 shadow-sm tabular-nums">
        <div className="flex flex-wrap justify-between gap-1 px-4 py-4 font-semibold"><span>Expected result</span><span>Opening 100.00</span></div>
        <table className="w-full text-left text-xs sm:text-sm">
          <thead className="bg-slate-100 text-slate-600">
            <tr className="[&>th]:px-2 [&>th]:py-2 [&>th]:font-medium"><th className="hidden sm:table-cell">Date</th><th>Entry</th><th className="text-right">Amount</th><th className="text-right">Balance</th></tr>
          </thead>
          <tbody>
            {[["Dec 1", "Deposit", "+45.00", "145.00"], ["Dec 2", "Groceries", "−10.25", "134.75"], ["Dec 3", "Card", "−5.00", "129.75"]].map(([date, label, amount, balance]) => (
              <tr key={date} className="border-b border-slate-100 even:bg-blue-50 even:text-blue-900 [&>td]:px-2 [&>td]:py-3">
                <td className="hidden sm:table-cell">{date}</td><td>{label}</td><td className="text-right">{amount}</td><td className="text-right">{balance}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap justify-between gap-2 px-4 py-4 font-semibold"><span>Closing 129.75</span><span className="text-emerald-800">Difference 0.00</span></div>
        <p className="px-4 pb-4 text-xs leading-relaxed text-slate-600">Change only 10.25 to 11.25 in the file and try again. Extraction stops because the amount no longer matches the change in balance.</p>
      </div>
    </section>
  );
}
