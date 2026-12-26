import { parseOfxContent } from "./ofx-parser";

const MAX_BYTES = 5 * 1024 * 1024;

export async function readStatement(file: File) {
  if (
    !/\.(ofx|qbo|qfx|xml|txt)$/i.test(file.name) ||
    !file.size ||
    file.size > MAX_BYTES
  ) {
    throw Error("Select one non-empty OFX, QFX or QBO file up to 5 MB.");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
  } catch {
    throw Error(
      "Could not read this file. Export a UTF-8 copy from your bank and try again.",
    );
  }
  return checkedStatement(text);
}

// Reject the entire file instead of silently omitting a row or rounding a value.
export function checkedStatement(text: string) {
  if (
    text.length > MAX_BYTES ||
    (text.match(/<OFX>/gi) || []).length !== 1 ||
    (text.match(/<\/OFX>/gi) || []).length !== 1 ||
    !/<\/OFX>\s*$/i.test(text) ||
    /\0|\uFFFD/.test(text)
  ) {
    throw Error(
      "Choose a complete OFX, QFX or QBO statement encoded in UTF-8.",
    );
  }
  if (/<\?xml/i.test(text) && typeof DOMParser !== "undefined") {
    const xml = new DOMParser().parseFromString(text, "application/xml");
    if (xml.querySelector("parsererror"))
      throw Error("The XML document is incomplete or malformed.");
  }
  const currency = text.match(/<CURDEF>\s*([A-Z]{3})\s*(?=<|$)/i)?.[1];
  const lists = [
    ...text.matchAll(/<BANKTRANLIST>([\s\S]*?)<\/BANKTRANLIST>/gi),
  ];
  if (
    lists.length !== 1 ||
    (text.match(/<\/BANKTRANLIST>/gi) || []).length !== 1 ||
    (text.match(/<BANKTRANLIST>/gi) || []).length !== 1 ||
    (text.match(/<CURDEF>/gi) || []).length !== 1 ||
    (text.match(/<ACCTID>/gi) || []).length > 1 ||
    !currency ||
    /<(?:CURRENCY|ORIGCURRENCY|INVBANKTRAN|STMTTRNP)>/i.test(text)
  ) {
    throw Error(
      "Use a single account with one transaction list and one currency.",
    );
  }
  const blocks = lists[0][1].split(/<STMTTRN>/i).slice(1);
  if (
    !blocks.length ||
    blocks.length > 5000 ||
    (text.match(/<TRNAMT>/gi) || []).length !== blocks.length ||
    blocks.length !== (text.match(/<STMTTRN\b/gi) || []).length
  ) {
    throw Error("Expected 1–5,000 bank transactions in one list.");
  }
  const closed = /<\?xml|<\/STMTTRN>/i.test(text);
  const expected: { iso: string; cents: number }[] = [];
  const ids = new Set<string>();
  let credits = 0,
    debits = 0;
  for (const [i, block] of blocks.entries()) {
    if (
      (closed &&
        (!/<\/STMTTRN>\s*$/i.test(block) ||
          (block.match(/<\/STMTTRN>/gi) || []).length !== 1)) ||
      (block.match(/<FITID>/gi) || []).length > 1
    ) {
      throw Error(`Transaction ${i + 1}: check the record boundary and ID.`);
    }
    const money = block.match(
      /<TRNAMT>\s*([+-]?\d{1,10}(?:\.\d{1,2}0*)?)\s*(?=<|$)/i,
    );
    const date = block.match(
      /<DTPOSTED>\s*(\d{4})(\d{2})(\d{2})(?:\d{6}(?:\.\d+)?)?(?:\[[^\]<]*\])?\s*(?=<|$)/i,
    );
    const iso = date && `${date[1]}-${date[2]}-${date[3]}`;
    if (
      !money ||
      (block.match(/<TRNAMT>/gi) || []).length !== 1 ||
      !iso ||
      (block.match(/<DTPOSTED>/gi) || []).length !== 1 ||
      !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0, 10) !== iso
    ) {
      throw Error(
        `Transaction ${i + 1}: check the posting date and amount (up to two decimal places).`,
      );
    }
    const [whole, fraction = ""] = money[1].replace(/^[+-]/, "").split(".");
    const cents =
      (Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2))) *
      (money[1].startsWith("-") ? -1 : 1);
    expected.push({ iso, cents });
    if (cents < 0) debits -= cents;
    else credits += cents;
  }
  const parsed = parseOfxContent(text);
  if (
    parsed.transactions.length !== blocks.length ||
    parsed.currency !== currency ||
    parsed.netFlow !== (credits - debits) / 100 ||
    parsed.totalCredits !== credits / 100 ||
    parsed.totalDebits !== debits / 100
  ) {
    throw Error(
      "Row count, currency or totals differ from the source. No CSV was created.",
    );
  }
  for (const [i, row] of parsed.transactions.entries()) {
    if (
      row.dateIso !== expected[i].iso ||
      row.amount !== expected[i].cents / 100
    )
      throw Error(
        `Transaction ${i + 1}: date or amount differs from the source.`,
      );
    if (row.fitId && ids.has(row.fitId))
      throw Error(
        `Transaction ${i + 1}: duplicate transaction ID. Check the source.`,
      );
    if (row.fitId) ids.add(row.fitId);
    for (const value of [
      row.name,
      row.memo,
      row.checkNum,
      row.fitId,
      row.type,
    ]) {
      if (
        /^[=+@-]/.test(value.trimStart()) &&
        !/^[+-]?\d+(\.\d+)?$/.test(value)
      ) {
        throw Error(
          `Transaction ${i + 1}: a text field could be read as a spreadsheet formula.`,
        );
      }
    }
  }
  return parsed;
}
