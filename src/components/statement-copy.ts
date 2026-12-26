// The visible FAQs and their structured data share the same answers.
export const LOCAL_FAQ = {
  q: "Where does my statement go?",
  a: "Local reads one statement with selectable text in your browser. Bank guides use temporary browser storage to pass text to the workspace. Saving recent results and source text on this device is optional. Cloud AI OCR sends text or page images to the extraction service and model provider when you run it.",
};

export const CLOUD_FAQ = {
  q: "Can I use a scan or merge several files?",
  a: "Scans, photos and batch merging require Cloud AI OCR. Use a paid license or configure your own compatible provider key. The two free managed cloud runs are for single text documents. If you need to stay local, use a text PDF or paste the rows instead.",
};

export const BALANCE_FAQ = {
  q: "What does a zero difference tell me?",
  a: "Opening balance plus credits minus debits matches the closing balance entered. Two errors can cancel out. Check each page, the signs and any estimated balances against the original. This check does not match transactions to your general ledger.",
};

export const FAQ_ITEMS = [
  BALANCE_FAQ,
  LOCAL_FAQ,
  CLOUD_FAQ,
  {
    q: "What can I export for free?",
    a: "Open an unedited sample to download the full workbook or CSV. For your own statement or an edited sample, you can download the first five CSV rows if there are more than five. Shorter ledgers and those with exactly five rows are preview-only in the workspace. The separate CSV Fixer and OFX converter allow up to 20 rows per free export. The $29 one-time license unlocks full exports.",
  },
  {
    q: "How do I check an export before importing it?",
    a: "Compare the Transactions and Reconciliation sheets in Excel. For QuickBooks or Xero, preview the CSV in your accounting software. Check the date format, column mapping and signs on a deposit and a withdrawal before confirming the import.",
  },
  {
    q: "Is private deployment the same as Local mode?",
    a: "No. Local describes how the hosted workspace reads a document. Private deployment needs a separate assessment. If you require offline operation, specify which functions must work with the network disconnected. External model calls require connectivity and send data outside your environment.",
  },
  {
    q: "What if my bank format doesn’t parse correctly?",
    a: "If StatementFlow cannot accurately parse your bank statement format, email hello@statementflow.win with your order ID within 14 days of purchase for a full refund or free custom bank template tuning. See the Terms of Use for details.",
  },
];
