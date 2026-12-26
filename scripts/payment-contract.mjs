// node scripts/payment-contract.mjs (Node 24+). No server, .env, network or disk DB.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const origin = "http://localhost:3000";
const checkouts = "https://test-api.creem.io/v1/checkouts";
const flush = "https://pulse.statementflow.win/api/internal/flush-outbox";
const email = "buyer@example.invalid";
const checkoutId = "ch_syntheticCheckout001";
const orderId = "ord_syntheticOrder001";
const checkoutUrl = `https://checkout.example.invalid/${checkoutId}`;
const products = { pro: "prod_syntheticPro", business: "prod_syntheticFirm" };

// This standalone process never falls through to a real fetch, even during import.
let intercept;
globalThis.fetch = async (input, init) => {
  assert.ok(intercept, "fetch outside fixture");
  return intercept(new Request(input, init));
};

// D1's numbered placeholders may repeat. Bind each by name, not by occurrence.
function memoryD1(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      function bind(...args) {
        const params = Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v]));
        return {
          run: async () => ({ success: true, meta: stmt.run(params) }),
          first: async () => stmt.get(params) ?? null,
          all: async () => ({ results: stmt.all(params) }),
        };
      }
      return { bind, ...bind() };
    },
  };
}

let sequence = 0;
async function fixture(t, plan = "pro") {
  const db = new DatabaseSync(":memory:");
  const failures = [];
  t.after(() => {
    intercept = undefined;
    db.close();
    // The Worker deliberately catches some transport errors. Don't hide mock failures.
    assert.deepEqual(failures, [], "unexpected outbound request or bad Creem payload");
  });
  function blocked() {
    failures.push("unexpected fetch");
    throw new Error("unexpected fetch blocked");
  }
  const env = {
    DB: memoryD1(db), ASSETS: { fetch: blocked },
    CREEM_API_KEY: "creem_test_synthetic", CREEM_WEBHOOK_SECRET: "synthetic-hmac-key",
    CREEM_PRODUCT_ID_PRO: products.pro, CREEM_PRODUCT_ID_BUSINESS: products.business,
  };
  const amount = plan === "pro" ? 2900 : 19900;
  const product = { id: products[plan], object: "product", price: amount, currency: "USD", billing_type: "onetime" };
  const customer = { id: "cust_syntheticBuyer", object: "customer", email };
  const order = {
    id: orderId, object: "order", status: "paid", amount, currency: "USD",
    product: product.id, customer: customer.id, transaction: "tran_syntheticPayment",
  };
  let transactionResponse = { id: order.transaction, order: order.id, status: "refunded", mode: "test" };
  let searchResult = { items: [{ ...transactionResponse, type: "payment" }], pagination: { total_records: 1 } };
  let checkout;
  intercept = async (req) => {
    if (req.url === flush && req.method === "POST") return new Response(null, { status: 204 });
    try {
      assert.equal(req.headers.get("x-api-key"), env.CREEM_API_KEY);
      if (req.url === checkouts && req.method === "POST") {
        assert.equal(checkout, undefined, "duplicate checkout creation");
        const body = await req.json();
        assert.equal(body.product_id, product.id);
        assert.equal(body.customer.email, email);
        assert.equal(body.metadata.plan, plan);
        assert.ok(body.request_id);
        const success = new URL(body.success_url);
        assert.equal(success.origin, origin);
        assert.equal(success.searchParams.get("checkout"), "success");
        assert.equal(success.searchParams.get("plan"), plan);
        checkout = {
          id: checkoutId, object: "checkout", mode: "test", status: "pending",
          request_id: body.request_id, metadata: body.metadata, success_url: body.success_url,
          checkout_url: checkoutUrl, product, customer,
        };
        return Response.json(checkout);
      }
      assert.equal(req.method, "GET");
      if (req.url === `https://test-api.creem.io/v1/transactions/search?order_id=${orderId}`) {
        assert.equal(req.redirect, "manual");
        return searchResult ? Response.json(searchResult) : new Response(null, { status: 503 });
      }
      if (req.url === `https://test-api.creem.io/v1/transactions?transaction_id=${order.transaction}`) {
        return transactionResponse ? Response.json(transactionResponse) : new Response(null, { status: 503 });
      }
      assert.equal(req.url, `${checkouts}?checkout_id=${checkoutId}`);
      return Response.json(checkout);
    } catch (error) {
      failures.push(error.message);
      throw error;
    }
  };

  // Separate module instances isolate schemaReady and rate buckets across cases.
  const { default: worker } = await import(`../worker.ts?payment-contract=${++sequence}`);
  async function api(path, body, headers = {}) {
    const request = new Request(origin + "/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const response = await worker.fetch(request, env);
    return { code: response.status, data: await response.json() };
  }
  const created = await api("checkout", { plan, email });
  assert.equal(created.code, 200);
  assert.equal(created.data.mode, "live_redirect");
  assert.equal(created.data.checkoutUrl, checkoutUrl);
  assert.ok(checkout);
  const orders = () => db.prepare("SELECT * FROM sf_orders").all();
  const mail = () => db.prepare("SELECT to_email, body_text FROM email_outbox ORDER BY id").all();
  assert.equal(orders().length, 0);
  assert.equal(mail().length, 0);

  const completed = { ...checkout, status: "completed", order };
  const expired = { ...checkout, status: "expired" };
  // Expanded refund fixture: the refund ID differs from both checkout and order IDs.
  const refund = {
    id: "ref_syntheticRefund", object: "refund", status: "succeeded",
    refund_amount: amount, refund_currency: "USD", order: { ...order, status: "refunded" },
    transaction: { id: order.transaction, object: "transaction", order: order.id, amount, currency: "USD", status: "refunded" },
    checkout: completed, customer,
  };
  // Re-delivery must be byte-for-byte identical, including event ID and timestamp.
  const createdAt = Date.now();
  function notify(eventType, object, valid = true) {
    const raw = JSON.stringify({ id: `evt_${object.id}_${object.status}`, eventType, created_at: createdAt, object });
    const signature = createHmac("sha256", env.CREEM_WEBHOOK_SECRET).update(raw).digest("hex");
    return api("webhook", valid ? raw : raw + " ", { "creem-signature": signature });
  }
  async function verify(snapshot = completed) {
    checkout = snapshot;
    // A local terminal-state guard may legitimately skip the provider lookup.
    return api(`verify-checkout?checkout_id=${checkoutId}`);
  }
  function paid() {
    const rows = orders();
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.order_id, checkoutId);
    assert.equal(row.order_ref, orderId);
    assert.equal(row.customer_email, email);
    assert.equal(row.plan, plan);
    assert.equal(row.amount_usd, amount / 100);
    assert.equal(row.status, "completed");
    assert.ok(row.restore_token);
    const messages = mail();
    assert.equal(messages.length, 2, "one customer and one founder outbox entry");
    const buyer = messages.filter((m) => m.to_email === email);
    assert.equal(buyer.length, 1);
    assert.ok(buyer[0].body_text.includes(`restore_token=${row.restore_token}`));
    return row.restore_token;
  }
  return {
    db, orders, mail, paid, verify,
    lookup: (result) => { searchResult = result; },
    checkout: (response) => { checkout = response; },
    transaction: (response) => { transactionResponse = response; },
    event: notify, completed,
    complete: (valid) => notify("checkout.completed", completed, valid),
    refund: (fields = {}) => notify("refund.created", { ...refund, ...fields }),
    expire: () => notify("checkout.expired", expired),
    verifyExpired: () => verify(expired),
    restore: (body) => api("license/restore", body),
  };
}

for (const plan of ["pro", "business"]) {
  test(`${plan}: checkout → verify → signed completion, one order and one notification pair`, async (t) => {
    const f = await fixture(t, plan);
    const { code, data } = await f.verify();
    assert.equal(code, 200);
    assert.equal(data.verified, true);
    assert.equal(data.plan, plan);
    assert.equal(data.email, email);
    assert.equal(data.restoreToken, f.paid());
    assert.equal((await f.complete()).code, 200);
    assert.equal(f.paid(), data.restoreToken);
  });
}

test("signed webhook first: reject modified body, accept duplicate exactly once", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.complete(false)).code, 401);
  assert.equal(f.orders().length, 0);
  assert.equal(f.mail().length, 0);
  assert.equal((await f.complete()).code, 200);
  const token = f.paid();
  assert.equal((await f.complete()).code, 200);
  assert.equal(f.paid(), token);
  assert.equal((await f.verify()).data.restoreToken, token);
  assert.equal(f.paid(), token);
});

test("restore by token, full order/checkout reference, or local outbox link", async (t) => {
  const f = await fixture(t);
  await f.complete();
  const token = f.paid();
  for (const body of [{ token }, { email, orderRef: orderId }, { email, orderRef: checkoutId }]) {
    const { code, data } = await f.restore(body);
    assert.equal(code, 200);
    assert.equal(data.restored, true);
    assert.equal(data.restoreToken, token);
    assert.equal(data.plan, "pro");
  }
  const link = await f.restore({ email });
  assert.equal(link.code, 200);
  assert.equal(link.data.restored, false);
  assert.ok(!link.data.restoreToken);
  assert.equal(f.mail().length, 3);
  assert.equal(f.mail()[2].to_email, email);
  assert.ok(f.mail()[2].body_text.includes(`restore_token=${token}`));
});

async function refunded(t) {
  const f = await fixture(t);
  assert.equal((await f.complete()).code, 200);
  const token = f.paid();
  assert.equal((await f.refund()).code, 200);
  assert.deepEqual(f.orders().map((r) => r.status), ["refunded"]);
  return { ...f, token };
}

test("full refund revokes both restore paths and suppresses new activation mail", async (t) => {
  const f = await refunded(t);
  for (const body of [{ token: f.token }, { email, orderRef: orderId }]) {
    const { code, data } = await f.restore(body);
    assert.equal(code, 404);
    assert.equal(data.restored, false);
    assert.ok(!data.restoreToken);
  }
  await f.restore({ email });
  assert.equal(f.mail().length, 2);
});

for (const action of ["complete", "verify"]) {
  test(`refund stays terminal after stale ${action} callback`, async (t) => {
    const f = await refunded(t);
    const { code, data } = await f[action]();
    if (action === "complete") {
      assert.equal(code, 200);
      assert.equal(data.ignored, true);
    } else {
      assert.equal(code, 410);
      assert.equal(data.status, "refunded");
      assert.equal(data.verified, false);
      assert.ok(!data.email);
    }
    const restored = await f.restore({ token: f.token });
    assert.equal(restored.code, 404);
    assert.deepEqual({
      statuses: f.orders().map((r) => r.status), verified: !!data.verified,
      issuedToken: !!data.restoreToken, restored: restored.data.restored, outbox: f.mail().length,
    }, { statuses: ["refunded"], verified: false, issuedToken: false, restored: false, outbox: 2 });
  });
}

for (const [shape, fields] of [
  ["expanded", {}],
  ["order reference only", { checkout: undefined, order: orderId, transaction: undefined }],
  ["transaction order only", { checkout: undefined, order: undefined }],
  ["checkout reference only", { checkout: checkoutId, order: undefined, transaction: undefined }],
]) {
  test(`refund arrives first (${shape}): duplicate refund, old success and lookup stay revoked`, async (t) => {
    const f = await fixture(t);
    // A completed checkout at the provider need not have reached our webhook yet.
    f.checkout(f.completed);
    assert.equal((await f.refund(fields)).code, 200);
    assert.equal((await f.refund(fields)).code, 200);
    assert.deepEqual(f.orders().map((row) => row.status), ["refunded"]);
    assert.equal((await f.complete()).code, 200);
    assert.deepEqual(f.orders().map((row) => row.status), ["refunded"]);
    const { code, data } = await f.verify();
    assert.equal(code, 410);
    assert.equal(data.verified, false);
    assert.equal(data.status, "refunded");
    assert.ok(!data.restoreToken && !data.email);
    assert.deepEqual(f.orders().map((row) => row.status), ["refunded"]);
    assert.ok(!f.orders()[0].restore_token && !f.orders()[0].claimed_at);
    assert.equal((await f.restore({ email, orderRef: orderId })).code, 404);
    assert.equal(f.mail().length, 0);
  });
}

test("a refund ID alone is not a payment reference", async (t) => {
  const f = await fixture(t);
  const result = await f.refund({ checkout: undefined, order: undefined, transaction: undefined });
  assert.equal(result.code, 400);
  assert.equal(f.orders().length, 0);
  assert.equal(f.mail().length, 0);
});

test("storage failure never turns a paid provider snapshot into a local unlock", async (t) => {
  const f = await fixture(t);
  f.db.exec("DROP TABLE sf_orders");
  const { code, data } = await f.verify();
  assert.ok(code >= 500);
  assert.equal(data.verified, false);
  assert.ok(!data.restoreToken && !data.email);
  assert.equal((await f.refund()).code, 500);
  assert.equal(f.mail().length, 0);
});

test("an unrelated refund does not block a new checkout for the same customer", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.refund({ checkout: "ch_other", order: "ord_other", transaction: { order: "ord_other", status: "refunded" } })).code, 200);
  const { code, data } = await f.verify();
  assert.equal(code, 200);
  assert.equal(data.verified, true);
  assert.ok(data.restoreToken);
  assert.deepEqual(f.orders().map((r) => r.status).sort(), ["completed", "refunded"]);
  assert.equal(f.mail().length, 2);
});

test("old unclaimed webhook order: no first claim after 15 minutes, license still restorable", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.complete()).code, 200);
  const token = f.paid();
  f.db.exec("UPDATE sf_orders SET created_at = datetime('now', '-15 minutes')");
  const { code, data } = await f.verify();
  assert.equal(code, 410);
  assert.equal(data.verified, false);
  assert.equal(data.status, "claim_expired");
  assert.ok(!data.restoreToken && !data.email);
  assert.ok(!f.orders()[0].claimed_at);
  assert.equal(f.paid(), token);
  assert.equal((await f.restore({ token })).data.restored, true);
});

test("fresh repeat verification keeps the original claim time and token", async (t) => {
  const f = await fixture(t);
  const token = (await f.verify()).data.restoreToken;
  assert.equal(token, f.paid());
  f.db.exec("UPDATE sf_orders SET claimed_at = datetime('now', '-8 minutes'), created_at = datetime('now', '-9 minutes')");
  const claimedAt = f.orders()[0].claimed_at;
  const { code, data } = await f.verify();
  assert.equal(code, 200);
  assert.equal(data.verified, true);
  assert.equal(data.restoreToken, token);
  assert.equal(f.orders()[0].claimed_at, claimedAt);
  assert.equal(f.paid(), token);
});

test("expired checkout notification and provider lookup never fulfill", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.expire()).code, 200);
  const { code, data } = await f.verifyExpired();
  assert.ok([200, 402, 410].includes(code));
  assert.equal(data.verified, false);
  assert.ok(!data.restoreToken);
  assert.equal(f.orders().some((r) => r.status === "completed"), false);
  assert.equal(f.mail().length, 0);
});

test("claimed checkout after 15 minutes: no fresh unlock; original license remains active", async (t) => {
  const f = await fixture(t);
  const first = await f.verify();
  assert.equal(first.code, 200);
  assert.equal(first.data.verified, true);
  assert.equal(first.data.restoreToken, f.paid());
  assert.ok(f.orders()[0].claimed_at);
  f.db.exec("UPDATE sf_orders SET claimed_at = datetime('now', '-16 minutes'), created_at = datetime('now', '-17 minutes')");
  const { code, data } = await f.verify();
  assert.equal(code, 410);
  assert.equal(data.verified, false);
  assert.equal(data.alreadyClaimed, true);
  assert.equal(data.status, "claim_expired");
  assert.equal(f.paid(), first.data.restoreToken);
  assert.equal((await f.restore({ token: first.data.restoreToken })).data.restored, true);
  // The current client treats a successful response with verified=true as an unlock.
  assert.deepEqual({
    unlock: code === 200 && !!data.verified, issuedToken: !!data.restoreToken, disclosedEmail: !!data.email,
  }, { unlock: false, issuedToken: false, disclosedEmail: false });
});

const compact = { checkout: undefined, order: undefined, transaction: { id: 'tran_syntheticPayment', status: 'refunded' } };
for (const first of ['refund', 'complete']) {
  test(`transaction-only full refund (${first} first) resolves exact provider order`, async t => {
    const f = await fixture(t);
    if (first === 'complete') await f.complete();
    const token = f.orders()[0]?.restore_token;
    for (let i=0; i<2; i++) assert.equal((await f.refund(compact)).code, 200);
    await f.complete();
    assert.equal((await f.verify()).code, 410);
    if (token) assert.equal((await f.restore({ token })).code, 404);
    assert.deepEqual(f.orders().map(row => row.status), ['refunded']);
    assert.equal(f.mail().length, token ? 2 : 0);
  });
}
test('unresolved or inconsistent transaction requires redelivery, not a guessed revocation', async t => {
  const f = await fixture(t);
  await f.complete();
  const token = f.paid();
  const snapshot = { id: compact.transaction.id, order: orderId, mode: 'test', status: 'refunded' };
  for (const response of [null, {...snapshot, id: 'tran_different'}, {...snapshot, mode: 'prod'}, {...snapshot, order: ''}, {...snapshot, status:'paid'}]) {
    f.transaction(response);
    assert.equal((await f.refund(compact)).code, 503);
    assert.equal(f.paid(), token);
  }
  f.transaction(snapshot);
  assert.equal((await f.refund(compact)).code, 200);
  assert.equal((await f.restore({token})).code, 404);
});
test('failed, pending and partial refunds do not revoke a full license', async t => {
  const f = await fixture(t);
  await f.complete(); const token = f.paid();
  for (const patch of [{status:'failed'}, {status:'pending'}, {transaction:{status:'partially_refunded',order:orderId}}]) {
    await f.refund(patch); assert.equal(f.paid(), token);
  }
});
test('unrelated events and non-paid orders do not grant a license', async t => {
  const f = await fixture(t);
  await f.event('subscription.active', f.completed);
  await f.event('checkout.completed', {...f.completed, status:'pending'});
  await f.event('checkout.completed', {...f.completed, order:{...f.completed.order,status:'refunded'}});
  assert.equal(f.orders().length,0);assert.equal(f.mail().length,0);
});
test('a transaction ID plus a direct order still needs a confirmed full refund', async t => {
  const f = await fixture(t);
  await f.complete();
  const token = f.paid();
  const patch = {checkout:undefined, order:orderId, transaction:compact.transaction.id};
  const payment = {id:patch.transaction,mode:'test',order:orderId,status:'partially_refunded'};
  f.transaction(payment);
  assert.equal((await f.refund(patch)).code,200);
  assert.equal(f.paid(),token);
  f.transaction({...payment,status:'refunded',order:'ord_different'});
  assert.equal((await f.refund(patch)).code,503);
  assert.equal(f.paid(),token);
  f.transaction({...payment,status:'refunded'});
  assert.equal((await f.refund(patch)).code,200);
  assert.equal(f.orders()[0].status,'refunded');
});
test('a signed event with contradictory order references cannot revoke either order', async t => {
  const f=await fixture(t);
  await f.complete();
  const token=f.paid();
  assert.equal((await f.refund({order:'ord_different'})).code,503);
  assert.equal(f.paid(),token);
});

const byOrder = { order: orderId, checkout: undefined, transaction: undefined };
const byCheckout = { order: undefined, checkout: checkoutId, transaction: undefined };
const payment = { id: "tran_syntheticPayment", type: "payment", order: orderId, mode: "test", status: "refunded" };
const search = (...items) => ({ items, pagination: { total_records: items.length } });

test("refund with stale paid transaction requires provider confirmation", async (context) => {
  const store = await fixture(context);
  await store.complete();
  const token = store.paid();
  const stale = { ...payment, status: "paid", amount_paid: 2900, refunded_amount: null };
  const refund = { order: orderId, checkout: undefined, transaction: stale };
  store.transaction(stale);
  assert.equal((await store.refund(refund)).code, 503);
  assert.equal(store.paid(), token);
  store.transaction({ ...payment, amount_paid: 2900, refunded_amount: 2900 });
  assert.equal((await store.refund(refund)).code, 200);
  assert.equal((await store.restore({ token })).code, 404);
});

for (const ref of [byOrder, byCheckout]) {
  test(`bare ${ref.order ? "order" : "checkout"} refund preserves access until cumulative full refund`, async (t) => {
    const f = await fixture(t, "business");
    await f.complete();
    const token = f.paid();
    f.checkout(f.completed);
    for (const status of ["partialRefund", "partially_refunded"]) {
      f.lookup(search({ ...payment, status }));
      f.transaction({ ...payment, status });
      const partial = await f.refund({ ...ref, refund_amount: 100 });
      assert.equal(partial.code, 200);
      assert.equal(partial.data.ignored, true);
      assert.equal(f.paid(), token);
    }
    f.lookup(search(payment));
    f.transaction(payment);
    assert.equal((await f.refund({ ...ref, refund_amount: 19800 })).code, 200);
    assert.equal((await f.restore({ token })).code, 404);
    assert.equal(f.mail().length, 2);
  });
}

test("bare order: unresolved, nonunique or mismatched lookups cannot revoke", async (t) => {
  const f = await fixture(t);
  await f.complete();
  const token = f.paid();
  for (const response of [null, search(), search(payment, payment), { items:[payment], pagination:{total_records:2} },
    ...[{ id: "" }, { type: "refund" }, { mode: "prod" }, { order: "ord_other" }, { status: "paid" },
      { amount_paid: 2900, refunded_amount: 1 }].map(patch => search({ ...payment, ...patch }))]) {
    f.lookup(response);
    assert.equal((await f.refund(byOrder)).code, 503);
    assert.equal(f.paid(), token);
  }
});

test("bare checkout: verify the provider checkout, mode, order and payment together", async (t) => {
  const f = await fixture(t);
  await f.complete();
  const token = f.paid();
  for (const patch of [{ id: "ch_other" }, { mode: "prod" }, { order: undefined }, { order: "ord_other" },
    { order: { ...f.completed.order, mode: "prod" } }]) {
    f.checkout({ ...f.completed, ...patch });
    assert.equal((await f.refund({ ...byCheckout, order: orderId })).code, 503);
    assert.equal(f.paid(), token);
  }
  f.checkout(f.completed);
  f.transaction({ ...payment, order: "ord_other" });
  assert.equal((await f.refund(byCheckout)).code, 503);
  assert.equal(f.paid(), token);
});

test("unconfirmed refund arriving first does not block a subsequent payment", async (t) => {
  const f = await fixture(t);
  f.lookup(null);
  assert.equal((await f.refund(byOrder)).code, 503);
  assert.equal(f.orders().length, 0);
  await f.complete();
  f.paid();
});
