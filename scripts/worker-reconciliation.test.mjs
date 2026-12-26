import assert from "node:assert/strict";
import test from "node:test";
import worker from "../worker.ts";

// Exercise the Worker in memory; only the model response is simulated.
async function reconcile(t, documentType, openingBalance, closingBalance, amounts) {
  const transactions = amounts.map((value) => ({
    type: value < 0 ? "debit" : "credit",
    amount: Math.abs(value),
  }));
  const content = JSON.stringify({ documentType, openingBalance, closingBalance, transactions });
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content } }] })
  );
  const request = new Request("http://localhost/api/extract", {
    method: "POST",
    headers: { origin: "http://localhost", "x-sf-client": "workbench", "Content-Type": "application/json" },
    body: JSON.stringify({ rawText: "Synthetic reconciliation fixture" }),
  });
  const response = await worker.fetch(request, { AI_API_KEY: "local-mock" });
  assert.equal(response.status, 200);
  return (await response.json()).result.reconciliation;
}

// Same debit amounts as the invoice and receipt presets in src/lib/samples.ts.
for (const [type, total, items] of [
  ["saas_invoice", 1149.18, [-480, -360, -215.5, -93.68]],
  ["vat_receipt", 2692.99, [-2099, -489.5, -89.99, -14.5]],
]) {
  test(`${type}: payable is positive but cash flow remains negative`, async (t) => {
    const summary = await reconcile(t, type, 0, total, items);
    assert.equal(summary.calculatedClosing, total);
    assert.equal(summary.netCashflow, -total);
    assert.equal(summary.discrepancy, 0);
    assert.equal(summary.isBalanced, true);
  });
}

test("invoice: a one-cent shortfall is not balanced", async (t) => {
  const summary = await reconcile(t, "invoice", 0, 9.99, [-7.65, -2.35]);
  assert.equal(summary.discrepancy, -0.01);
  assert.equal(summary.isBalanced, false);
});

for (const [type, opening, closing, items] of [
  ["bank_statement", 0, -10, [-10]],
  ["receipt", 15, 5, [-10]],
  ["invoice", 0, 5, [15, -10]],
]) {
  test(`${type}: retain the balance formula for opening ${opening} and items ${items}`, async (t) => {
    const summary = await reconcile(t, type, opening, closing, items);
    assert.equal(summary.calculatedClosing, closing);
    assert.equal(summary.isBalanced, true);
  });
}
