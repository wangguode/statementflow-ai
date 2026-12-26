/**
 * StatementFlow AI Cloudflare Workers 边缘入口（安全限流 + D1 漏斗与订单持久化版）：
 * 1. POST /api/extract         — 双层速率限制 + 同源保护 + 千问文本/视觉平账提取
 * 2. POST /api/checkout        — 直连 Creem.io 实时收银（$29 Pro / $199 Firm Pilot）
 * 3. GET  /api/verify-checkout — 核验 Creem 结账单并幂等写入 D1 sf_orders
 * 4. POST /api/webhook         — 校验 Creem HMAC-SHA256 签名并写入 D1 sf_orders
 * 5. POST /api/event & GET /api/stats — 隐私友好匿名转化漏斗持久化与聚合看板
 */

interface D1Prepared {
  bind: (...args: unknown[]) => {
    run: () => Promise<unknown>;
    first: <T = Record<string, unknown>>() => Promise<T | null>;
    all: <T = Record<string, unknown>>() => Promise<{ results?: T[] }>;
  };
  run: () => Promise<unknown>;
  all: <T = Record<string, unknown>>() => Promise<{ results?: T[] }>;
}

interface Env {
  ASSETS: {
    fetch: (request: Request) => Promise<Response>;
  };
  DB?: {
    prepare: (sql: string) => D1Prepared;
  };
  CREEM_API_KEY?: string;
  CREEM_PRODUCT_ID_PRO?: string;
  CREEM_PRODUCT_ID_BUSINESS?: string;
  CREEM_WEBHOOK_SECRET?: string;
  ADMIN_API_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_MODEL?: string;
}

const PLAN_METADATA = {
  pro: {
    name: "StatementFlow AI Pro",
    oneTimeUsd: 29,
    description: "One-time lifetime unlock: unlimited batch PDFs, Vision OCR & QuickBooks/Xero CSV",
  },
  business: {
    name: "StatementFlow Firm Pilot",
    oneTimeUsd: 199,
    description: "14-day boutique bookkeeping firm pilot with unlimited seats & custom bank tuning",
  },
} as const;

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Content-Security-Policy": "frame-ancestors 'self'",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

// 边缘内存双窗口速率限制器（防恶意脚本刷空大模型 API 余额）
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkEdgeRateLimit(ip: string, scope: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  if (rateBuckets.size > 4000) {
    for (const [k, v] of rateBuckets) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }
  const key = `${scope}:${ip}`;
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) return false;
  bucket.count += 1;
  return true;
}

function getClientIp(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "0.0.0.0"
  );
}

let schemaReady = false;
async function ensureSfTables(env: Env): Promise<void> {
  if (schemaReady || !env.DB) return;
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sf_funnel_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event TEXT NOT NULL,
        country TEXT NOT NULL DEFAULT 'XX',
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sf_orders (
        order_id TEXT PRIMARY KEY,
        order_ref TEXT NOT NULL DEFAULT '',
        customer_email TEXT NOT NULL DEFAULT '',
        plan TEXT NOT NULL DEFAULT 'pro',
        amount_usd INTEGER NOT NULL DEFAULT 29,
        status TEXT NOT NULL DEFAULT 'completed',
        restore_token TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    try {
      await env.DB.prepare(
        `ALTER TABLE sf_orders ADD COLUMN order_ref TEXT NOT NULL DEFAULT ''`
      ).run();
    } catch {
      // 列已存在时安全忽略
    }
    try {
      await env.DB.prepare(
        `ALTER TABLE sf_orders ADD COLUMN restore_token TEXT NOT NULL DEFAULT ''`
      ).run();
    } catch {
      // 列已存在时安全忽略
    }
    try {
      await env.DB.prepare(
        `ALTER TABLE sf_orders ADD COLUMN email_sent INTEGER NOT NULL DEFAULT 0`
      ).run();
    } catch {
      // 列已存在时安全忽略
    }
    try {
      await env.DB.prepare(
        `ALTER TABLE sf_orders ADD COLUMN founder_notified INTEGER NOT NULL DEFAULT 0`
      ).run();
    } catch {
      // 列已存在时安全忽略
    }
    try {
      await env.DB.prepare(
        `ALTER TABLE sf_orders ADD COLUMN claimed_at TEXT NOT NULL DEFAULT ''`
      ).run();
    } catch {
      // 列已存在时安全忽略
    }
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS email_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_label TEXT NOT NULL DEFAULT 'StatementFlow AI',
        to_email TEXT NOT NULL,
        subject TEXT NOT NULL,
        body_text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        sent_at TEXT NOT NULL DEFAULT ''
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sf_pilot_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_email TEXT NOT NULL DEFAULT '',
        bank_name TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sf_leads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        work_email TEXT NOT NULL DEFAULT '',
        firm_or_bank TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT 'XX',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS sf_free_ip_usage (
        ip_hash TEXT PRIMARY KEY,
        runs INTEGER NOT NULL DEFAULT 0,
        last_batch_id TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    try {
      await env.DB.prepare(
        `ALTER TABLE sf_free_ip_usage ADD COLUMN last_batch_id TEXT NOT NULL DEFAULT ''`
      ).run();
    } catch {
      // 列已存在时安全忽略
    }
    schemaReady = true;
  } catch {
    // 降级不阻塞主流程
  }
}

// Creem 结账创建防护：仅允许 statementflow.win / www.statementflow.win 的 Origin/Referer，按 IP 收紧限流，并记录每次成功创建的结账会话。
const SF_CHECKOUT_ORIGINS = ["https://statementflow.win", "https://www.statementflow.win"];
const SF_CHECKOUT_RATE_PER_MINUTE = 6;

function sfCheckoutOriginAllowed(request: Request): boolean {
  const origin = (request.headers.get("Origin") || "").trim();
  const check = (value: string): boolean => {
    if (SF_CHECKOUT_ORIGINS.includes(value)) return true;
    try {
      const u = new URL(value);
      return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
    } catch {
      return false;
    }
  };
  if (origin) return check(origin);
  const referer = (request.headers.get("Referer") || "").trim();
  if (!referer) return false;
  try {
    return check(new URL(referer).origin);
  } catch {
    return false;
  }
}

function classifySfCheckoutUa(ua: string): string {
  const u = ua.toLowerCase();
  if (!u) return "unknown";
  if (u.includes("googlebot") || u.includes("google-inspectiontool") || u.includes("googleother")) return "googlebot";
  if (u.includes("bingbot") || u.includes("bingpreview")) return "bingbot";
  if (/(bot|crawl|spider|slurp|curl|wget|python-requests|python-urllib|httpclient|headless|axios|node-fetch|go-http)/.test(u)) return "bot";
  return "browser";
}

async function logSfCheckoutSessionCreated(env: Env, request: Request, plan: string, hasEmail: boolean): Promise<void> {
  const country = (request.headers.get("cf-ipcountry") || "XX").slice(0, 8);
  const uaClass = classifySfCheckoutUa(request.headers.get("User-Agent") || "");
  const meta = JSON.stringify({ site: "statementflow", plan, ua_class: uaClass, has_email: hasEmail }).slice(0, 480);
  console.log(JSON.stringify({ event: "checkout_session_created", site: "statementflow", plan, country, ua_class: uaClass, has_email: hasEmail }));
  if (!env.DB) return;
  try {
    await ensureSfTables(env);
    await env.DB.prepare(
      "INSERT INTO sf_funnel_events (event, country, meta_json) VALUES ('checkout_session_created', ?1, ?2)"
    )
      .bind(country, meta)
      .run();
  } catch {
    // 日志失败不影响结账
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
    },
  });
}

/**
 * 严格校验用户自定义 AI Base URL，阻断 SSRF 与私网/云元数据探测
 */
function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyCreemSignature(
  rawBody: string,
  signature: string,
  secret: string
): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBytes = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
  const expectedHex = Array.from(new Uint8Array(sigBytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return timingSafeEqualHex(signature.toLowerCase(), expectedHex);
}

// Only a test key selects the isolated API. No client-controlled base URL.
function creemApi(key: string): string {
  return key.startsWith("creem_test_") ? "https://test-api.creem.io/v1" : "https://api.creem.io/v1";
}

async function handleCheckout(request: Request, env: Env): Promise<Response> {
  if (!sfCheckoutOriginAllowed(request)) {
    return jsonResponse({ error: "Checkout requests must come from statementflow.win." }, 403);
  }
  const ip = getClientIp(request);
  if (!checkEdgeRateLimit(ip, "checkout", SF_CHECKOUT_RATE_PER_MINUTE, 60_000)) {
    return jsonResponse({ error: "Too many checkout requests. Please wait a moment." }, 429);
  }
  try {
    const body = (await request.json()) as {
      plan?: string;
      email?: string;
      gateway?: string;
    };
    const plan = body.plan === "business" ? "business" : "pro";
    const customerEmail = body.email?.trim() || "";
    const meta = PLAN_METADATA[plan];
    const reqOrigin = new URL(request.url).origin;
    const origin =
      /^https:\/\/([a-z0-9-]+\.)?statementflow\.win$/i.test(reqOrigin) ||
      /^http:\/\/localhost:\d+$/i.test(reqOrigin)
        ? reqOrigin
        : "https://statementflow.win";

    const creemApiKey = env.CREEM_API_KEY?.trim();
    let productId =
      plan === "business"
        ? env.CREEM_PRODUCT_ID_BUSINESS?.trim()
        : env.CREEM_PRODUCT_ID_PRO?.trim();

    if (env.DB) {
      try {
        await ensureSfTables(env);
        if (customerEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
          const country = (request.headers.get("cf-ipcountry") || "XX").slice(0, 8);
          await env.DB.prepare(
            `INSERT INTO sf_leads (work_email, firm_or_bank, notes, country) VALUES (?1, ?2, ?3, ?4)`
          )
            .bind(customerEmail.toLowerCase(), "Checkout Modal", `[Checkout Initiated: ${plan}]`, country)
            .run();
        }
        const overrideRow = await env.DB.prepare(
          `SELECT product_id FROM creem_sku_overrides WHERE app_key = 'sf' AND plan_key = ?1 LIMIT 1`
        )
          .bind(plan)
          .first<{ product_id: string }>();
        if (overrideRow?.product_id) {
          productId = overrideRow.product_id;
        }
      } catch {
        // 表尚未初始化时安全降级读取环境变量
      }
    }

    if (plan === "business" && !productId) {
      return jsonResponse({
        mode: "concierge_invoice",
        gateway: "Direct B2B Invoice",
        plan,
        planName: meta.name,
        amountUsd: meta.oneTimeUsd,
        description: meta.description,
        contactEmail: "hello@statementflow.win",
      });
    }

    if (creemApiKey && productId) {
      const creemPayload: Record<string, unknown> = {
        product_id: productId,
        success_url: `${origin}/?checkout=success&plan=${plan}`,
        request_id: `sf_${plan}_${Date.now()}`,
        metadata: { plan },
      };
      if (customerEmail) {
        creemPayload.customer = { email: customerEmail };
      }

      const creemRes = await fetch(`${creemApi(creemApiKey)}/checkouts`, {
        redirect: "manual",
        method: "POST",
        headers: {
          "x-api-key": creemApiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(creemPayload),
      });

      if (creemRes.ok) {
        const data = (await creemRes.json()) as { checkout_url?: string };
        if (data.checkout_url) {
          await logSfCheckoutSessionCreated(env, request, plan, Boolean(customerEmail));
          return jsonResponse({
            mode: "live_redirect",
            gateway: "Creem.io",
            checkoutUrl: data.checkout_url,
          });
        }
      }
    }

    return jsonResponse(
      {
        error:
          "Checkout gateway temporarily unavailable. Please retry in a few seconds or email hello@statementflow.win.",
      },
      502
    );
  } catch {
    return jsonResponse({ error: "Unable to initialize checkout session." }, 500);
  }
}

async function timingSafeEqualSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ua = new Uint8Array(ha);
  const ub = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ua.length; i += 1) {
    diff |= ua[i] ^ ub[i];
  }
  return diff === 0;
}

function isAllowedSfOriginOrReferer(rawHeader: string): boolean {
  try {
    const u = new URL(rawHeader);
    const h = u.hostname.toLowerCase();
    return (
      h === "statementflow.win" ||
      h.endsWith(".statementflow.win") ||
      h === "localhost" ||
      h === "127.0.0.1"
    );
  } catch {
    return false;
  }
}

type CreemReference = string | { id?: string };

function creemId(value?: CreemReference): string {
  return String(typeof value === "string" ? value : value?.id || "").trim();
}

type CreemPayment = {
  id?: string; mode?: string; type?: string; status?: string; order?: CreemReference;
  amount_paid?: number; refunded_amount?: number; amount_refunded?: number;
};

function isPartialRefund(status?: string) {
  return status === "partially_refunded" || status === "partialRefund";
}

function inconsistentRefund(payment: CreemPayment) {
  if (payment.status !== "refunded" || payment.amount_paid == null) return false;
  return [payment.refunded_amount, payment.amount_refunded].some(
    (total) => total != null && (!Number.isSafeInteger(total) || total <= 0 || total !== payment.amount_paid)
  );
}

// A successful refund can be a partial installment. Resolve the original payment,
// not the refund's own ID, the last installment amount or a customer's email.
async function lookupPayment(key: string, order: string, checkout: string, transaction: string) {
  const mode = key.startsWith("creem_test_") ? "test" : "prod";
  const signal = AbortSignal.timeout(5000);
  async function read<T>(path: string): Promise<T> {
    const res = await fetch(`${creemApi(key)}/${path}`, {
      headers: { "x-api-key": key }, redirect: "manual", signal,
    });
    if (!res.ok) throw new Error("Payment lookup unavailable");
    return await res.json() as T;
  }
  if (checkout) {
    const session = await read<{ id?: string; mode?: string; order?: string | {
      id?: string; mode?: string; transaction?: CreemReference;
    } }>(`checkouts?checkout_id=${encodeURIComponent(checkout)}`);
    const ref = creemId(session.order);
    if (session.id !== checkout || session.mode !== mode || !ref.startsWith("ord_") || (order && ref !== order)) return;
    order = ref;
    if (typeof session.order === "object" && session.order) {
      if (session.order.mode && session.order.mode !== mode) return;
      const tx = creemId(session.order.transaction);
      if (transaction && tx && transaction !== tx) return;
      transaction ||= tx;
    }
  }
  let payment: CreemPayment;
  if (transaction) {
    payment = await read<CreemPayment>(`transactions?transaction_id=${encodeURIComponent(transaction)}`);
    if (payment.id !== transaction) return;
  } else {
    if (!order.startsWith("ord_")) return;
    const result = await read<{ items?: CreemPayment[]; pagination?: { total_records?: number } }>(
      `transactions/search?order_id=${encodeURIComponent(order)}`
    );
    if (!Array.isArray(result.items) || result.items.length !== 1 || result.pagination?.total_records !== 1) return;
    payment = result.items[0];
    if (!creemId(payment) || payment.type !== "payment") return;
  }
  const resolved = creemId(payment.order);
  if (payment.mode !== mode || !resolved.startsWith("ord_") || (order && order !== resolved)) return;
  if (payment.type && payment.type !== "payment") return;
  return { order: resolved, status: payment.status, inconsistent: inconsistentRefund(payment) };
}

// ?1 is the checkout (or the only known order ID), ?2 the provider order reference.
// Never match unrelated payments on an empty reference or a shared customer email.
const SF_ORDER_MATCH = `order_id IN (?1, NULLIF(?2, ''))
  OR (order_ref != '' AND order_ref IN (?1, ?2))`;
const SF_CANONICAL_ORDER = `SELECT order_id FROM sf_orders WHERE ${SF_ORDER_MATCH}
  ORDER BY (status = 'refunded') DESC, (order_id = ?1) DESC LIMIT 1`;

async function recordPaidOrder(
  db: NonNullable<Env["DB"]>,
  orderId: string,
  orderRef: string,
  email: string,
  plan: string,
  amountUsd: number,
  source: "webhook" | "claim"
) {
  // Resolve aliases, guard the transition and claim once in the same SQLite write.
  // A rejected UPSERT returns no row: never issue a fallback token or send mail.
  return db.prepare(
    `INSERT INTO sf_orders
       (order_id, order_ref, customer_email, plan, amount_usd, status, restore_token, claimed_at)
     VALUES (COALESCE((${SF_CANONICAL_ORDER}), ?1), ?2, ?3, ?4, ?5, 'completed', ?6,
             CASE WHEN ?7 = 1 THEN datetime('now') ELSE '' END)
     ON CONFLICT(order_id) DO UPDATE SET
       order_ref = COALESCE(NULLIF(?2, ''), sf_orders.order_ref),
       customer_email = COALESCE(NULLIF(?3, ''), sf_orders.customer_email),
       restore_token = COALESCE(NULLIF(sf_orders.restore_token, ''), excluded.restore_token),
       claimed_at = COALESCE(NULLIF(sf_orders.claimed_at, ''), excluded.claimed_at)
     WHERE sf_orders.status = 'completed'
       AND (?7 = 0 OR datetime(COALESCE(NULLIF(sf_orders.claimed_at, ''), sf_orders.created_at))
                       > datetime('now', '-15 minutes'))
     RETURNING order_id, restore_token, email_sent, founder_notified, customer_email`
  )
    .bind(
      orderId, orderRef, email, plan, amountUsd,
      `sf_lic_${crypto.randomUUID().replace(/-/g, "")}`,
      source === "claim" ? 1 : 0
    )
    .first<{
      order_id: string;
      restore_token: string;
      email_sent: number;
      founder_notified: number;
      customer_email: string;
    }>();
}

async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const rawBody = await request.text();
  const signature = request.headers.get("creem-signature") || "";
  const secret = env.CREEM_WEBHOOK_SECRET?.trim() || "";

  if (!signature || !secret) {
    return jsonResponse({ error: "Webhook secret or signature header not configured." }, 400);
  }

  const valid = await verifyCreemSignature(rawBody, signature, secret);
  if (!valid) {
    return jsonResponse({ error: "Invalid webhook signature" }, 401);
  }

  let event: {
    eventType?: string;
    event_type?: string;
    type?: string;
    id?: string;
    object?: {
      id?: string;
      customer?: { email?: string } | string;
      customer_email?: string;
      metadata?: { plan?: string; email?: string };
      object?: string;
      checkout?: string | { id?: string; order?: CreemReference };
      status?: string;
      mode?: string;
      transaction?: string | CreemPayment;
      order?: { id?: string; amount?: number; status?: string } | string;
      amount?: number;
    };
  };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "Invalid webhook JSON payload" }, 400);
  }

  const evt = String(event.eventType || event.event_type || event.type || "").trim().toLowerCase();
  if (!evt) {
    return jsonResponse({ received: true, ignored: true, reason: "missing_event_type" });
  }

  if (!env.DB) return jsonResponse({ error: "Order storage unavailable" }, 503);
  await ensureSfTables(env);
  try {
    const obj = event.object || {};
    const test = env.CREEM_API_KEY?.trim().startsWith("creem_test_");
    if (obj.mode && obj.mode !== (test ? "test" : "prod")) {
      return jsonResponse({ error: "Unexpected payment environment" }, 400);
    }
    const orderId = creemId(obj);
    const references = [
      creemId(obj.order),
      creemId(typeof obj.transaction === "object" ? obj.transaction?.order : undefined),
      creemId(typeof obj.checkout === "object" ? obj.checkout?.order : undefined),
    ].filter(Boolean);
    let orderRef = references[0] || "";
    const email = String(
      (typeof obj.customer === "object" ? obj.customer?.email : "") ||
        obj.customer_email ||
        obj.metadata?.email ||
        ""
    )
      .trim()
      .toLowerCase();
    const plan = obj.metadata?.plan === "business" ? "business" : "pro";
    const rawCents =
      (typeof obj.order === "object" ? obj.order?.amount : undefined) ||
      obj.amount ||
      (plan === "business" ? 19900 : 2900);
    const amountUsd = Math.round(rawCents / 100);

    const isRefund = evt === "refund.created";
    const isDispute = evt === "dispute.created";
    const isPositivePaid = evt === "checkout.completed" && obj.status === "completed" &&
      obj.object === "checkout" && orderId && orderRef &&
      typeof obj.order === "object" && obj.order?.status === "paid";
    if (isRefund || isDispute) {
      const tx = typeof obj.transaction === "object" ? obj.transaction : undefined;
      if (isRefund && (obj.status !== "succeeded" || isPartialRefund(tx?.status))) {
        return jsonResponse({ received: true, ignored: true });
      }
      const txId = creemId(obj.transaction);
      const checkoutId = creemId(obj.checkout);
      const retry = () => jsonResponse({ error: "Transaction not confirmed" }, 503);
      if (new Set(references).size > 1 || (tx?.mode && tx.mode !== (test ? "test" : "prod"))) return retry();
      if (!orderRef && !checkoutId && !txId) return jsonResponse({ error: "Missing payment reference" }, 400);
      const stalePayment = tx?.status === "paid" && Boolean(txId);
      if (isRefund && tx && (inconsistentRefund(tx) || (tx.status && tx.status !== "refunded" && !stalePayment))) return retry();
      const needLookup = isRefund ? stalePayment || !tx?.status || !orderRef : txId && !orderRef && !checkoutId;
      if (needLookup) {
        const key = env.CREEM_API_KEY?.trim();
        if (!key) return retry();
        try {
          const payment = await lookupPayment(key, orderRef, checkoutId, txId);
          if (!payment || payment.inconsistent) return retry();
          if (isRefund && isPartialRefund(payment.status)) return jsonResponse({ received: true, ignored: true });
          if (payment.status !== (isRefund ? "refunded" : "chargeback")) return retry();
          orderRef = payment.order;
        } catch { return retry(); }
      }
      // A refund's own ID is not a checkout ID. Persist a terminal row even if
      // completion hasn't arrived yet; revoke every matching legacy alias too.
      const paymentId = checkoutId || orderRef;
      if (!paymentId) return jsonResponse({ error: "Missing payment reference" }, 400);
      await env.DB.prepare(
        `INSERT INTO sf_orders (order_id, order_ref, status, plan, amount_usd)
         SELECT order_id, ?2, 'refunded', ?3, ?4 FROM sf_orders WHERE ${SF_ORDER_MATCH}
         UNION ALL
         SELECT ?1, ?2, 'refunded', ?3, ?4 WHERE NOT EXISTS
           (SELECT 1 FROM sf_orders WHERE ${SF_ORDER_MATCH})
         ON CONFLICT(order_id) DO UPDATE SET status = 'refunded',
           order_ref = COALESCE(NULLIF(sf_orders.order_ref, ''), excluded.order_ref)`
      )
        .bind(paymentId, orderRef, plan, amountUsd)
        .run();
    } else if (isPositivePaid) {
      const saved = await recordPaidOrder(env.DB, orderId, orderRef, email, plan, amountUsd, "webhook");
      if (!saved) return jsonResponse({ received: true, ignored: true, eventType: evt });
      const canonicalOrderId = saved.order_id;
      const activeToken = saved.restore_token;
      const effectiveEmail = saved.customer_email;
      const activateUrl = `https://statementflow.win/?restore_token=${encodeURIComponent(activeToken)}`;

      if (effectiveEmail && Number(saved.email_sent || 0) === 0) {
        const sentCustomer = await sendSfEmail(env, {
          to: effectiveEmail,
          subject:
            plan === "business"
              ? "Your StatementFlow Firm Pilot ($199) License & Team Activation Link"
              : "Your StatementFlow AI Pro ($29) Lifetime License & Multi-Device Link",
          text: [
            "Thank you for choosing StatementFlow AI!",
            "",
            `Plan Unlocked: ${plan === "business" ? "14-Day Boutique Firm Pilot (Unlimited Team Seats)" : "StatementFlow AI Pro (Lifetime Unlimited)"}`,
            `Order Reference: ${orderRef || canonicalOrderId}`,
            "",
            "Bookmark or share this 1-click activation link to unlock StatementFlow on any browser, new computer, or team workstation:",
            activateUrl,
            "",
            plan === "business"
              ? "Firm Pilot Concierge: Reply directly to this email (hello@statementflow.win) with any tricky scanned or regional bank PDFs and we will tune custom QBO/Xero presets within 24 hours."
              : "Need help at any time? Simply reply to this email (hello@statementflow.win).",
            "",
            "— StatementFlow Financial Engineering",
          ].join("\n"),
        });
        if (sentCustomer) {
          await env.DB.prepare(`UPDATE sf_orders SET email_sent = 1 WHERE order_id = ?1`)
            .bind(canonicalOrderId)
            .run();
        }
      }

      if (Number(saved.founder_notified || 0) === 0) {
        const sentFounder = await sendSfEmail(env, {
          to: "hello@statementflow.win",
          subject: `💰 [StatementFlow Paid] $${amountUsd} (${plan.toUpperCase()}) from ${effectiveEmail || "customer"}`,
          text: [
            `New Paid Order on StatementFlow AI!`,
            `- Order ID: ${canonicalOrderId}${orderRef ? ` (${orderRef})` : ""}`,
            `- Customer: ${effectiveEmail || "(pending email)"}`,
            `- Plan: ${plan.toUpperCase()} ($${amountUsd})`,
            `- Activation Link: ${activateUrl}`,
          ].join("\n"),
        });
        if (sentFounder) {
          await env.DB.prepare(`UPDATE sf_orders SET founder_notified = 1 WHERE order_id = ?1`)
            .bind(canonicalOrderId)
            .run();
        }
      }
    }
  } catch {
    return jsonResponse({ error: "Temporary database error while recording webhook" }, 500);
  }

  return jsonResponse({
    received: true,
    provider: "creem",
    eventType: evt,
  });
}

async function sendSfEmail(
  env: Env,
  params: { to: string; subject: string; text: string }
): Promise<boolean> {
  if (!params.to) return false;
  const apiKey = env.RESEND_API_KEY?.trim();
  if (apiKey) {
    const rawFrom =
      env.RESEND_FROM_EMAIL?.trim() || "StatementFlow AI <hello@mail.statementflow.win>";
    const from = rawFrom.replace(/@statementflow\.win\b/i, "@mail.statementflow.win");
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          reply_to: "hello@statementflow.win",
          to: [params.to],
          subject: params.subject,
          text: params.text,
        }),
      });
      if (res.ok) return true;
    } catch {
      // fallback to shared D1 outbox
    }
  }

  // 无独立密钥时自动写入与 LaunchPulse 共享的 D1 email_outbox 并触发即时投递
  if (env.DB) {
    try {
      await ensureSfTables(env);
      await env.DB.prepare(
        `INSERT INTO email_outbox (from_label, to_email, subject, body_text, status)
         VALUES ('StatementFlow AI', ?1, ?2, ?3, 'pending')`
      )
        .bind(params.to, params.subject, params.text)
        .run();
      await fetch("https://pulse.statementflow.win/api/internal/flush-outbox", {
        method: "POST",
      }).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function handleRestoreLicense(request: Request, env: Env): Promise<Response> {
  const ip = getClientIp(request);
  if (!checkEdgeRateLimit(ip, "restore", 12, 60_000)) {
    return jsonResponse({ ok: false, error: "Too many restore attempts. Please wait 60s." }, 429);
  }
  if (!env.DB) {
    return jsonResponse({ ok: false, error: "License service unavailable." }, 503);
  }
  await ensureSfTables(env);
  try {
    const body = (await request.json()) as {
      token?: string;
      email?: string;
      orderRef?: string;
    };
    const token = (body.token || "").trim();
    const email = (body.email || "").trim().toLowerCase();
    const orderRef = (body.orderRef || "").trim();

    // 路径 1：凭加密 restore_token 直接跨设备/多席位激活
    if (token && token.length >= 10) {
      const row = await env.DB.prepare(
        `SELECT order_id, customer_email, plan FROM sf_orders
         WHERE restore_token = ?1 AND status = 'completed' LIMIT 1`
      )
        .bind(token)
        .first<{ order_id: string; customer_email: string; plan: string }>();
      if (!row) {
        return jsonResponse(
          { ok: false, restored: false, error: "Invalid or expired activation link." },
          404
        );
      }
      return jsonResponse({
        ok: true,
        restored: true,
        plan: row.plan === "business" ? "business" : "pro",
        email: row.customer_email,
        orderId: row.order_id,
        restoreToken: token,
      });
    }

    // 路径 2：凭购买邮箱 + 完整 Creem 订单号/结账单号/授权码精确双因子核验解锁（严禁子串模糊匹配防前缀枚举）
    if (email && email.includes("@") && orderRef.length > 0) {
      if (orderRef.length < 12) {
        return jsonResponse(
          {
            ok: false,
            restored: false,
            error: "Please enter the full Order/Checkout ID (or leave it blank to receive an instant email activation link).",
          },
          400
        );
      }
      const rows = await env.DB.prepare(
        `SELECT order_id, order_ref, customer_email, plan, restore_token FROM sf_orders
         WHERE LOWER(customer_email) = ?1 AND status = 'completed'`
      )
        .bind(email)
        .all<{
          order_id: string;
          order_ref?: string;
          customer_email: string;
          plan: string;
          restore_token: string;
        }>();
      const needle = orderRef.toLowerCase();
      const matched = (rows.results || []).find(
        (r) =>
          r.order_id.toLowerCase() === needle ||
          (r.order_ref && r.order_ref.toLowerCase() === needle) ||
          (r.restore_token && r.restore_token.toLowerCase() === needle)
      );
      if (!matched) {
        return jsonResponse(
          {
            ok: false,
            restored: false,
            error: "No matching active order found for this email and full order ID.",
          },
          404
        );
      }
      let issuedToken = matched.restore_token;
      if (!issuedToken) {
        issuedToken = `sf_lic_${crypto.randomUUID().replace(/-/g, "")}`;
        await env.DB.prepare(`UPDATE sf_orders SET restore_token = ?1 WHERE order_id = ?2`)
          .bind(issuedToken, matched.order_id)
          .run();
      }
      return jsonResponse({
        ok: true,
        restored: true,
        plan: matched.plan === "business" ? "business" : "pro",
        email: matched.customer_email,
        orderId: matched.order_id,
        restoreToken: issuedToken,
      });
    }

    // 路径 3：仅输入购买邮箱 -> 发送免密激活链接至本人收件箱（严格防撞库枚举）
    if (email && email.includes("@")) {
      const existing = await env.DB.prepare(
        `SELECT order_id, plan, restore_token FROM sf_orders
         WHERE customer_email = ?1 AND status = 'completed' ORDER BY created_at DESC LIMIT 1`
      )
        .bind(email)
        .first<{ order_id: string; plan: string; restore_token: string }>();
      if (existing) {
        let activeTok = existing.restore_token;
        if (!activeTok) {
          activeTok = `sf_lic_${crypto.randomUUID().replace(/-/g, "")}`;
          await env.DB.prepare(
            `UPDATE sf_orders SET restore_token = ?1 WHERE order_id = ?2`
          )
            .bind(activeTok, existing.order_id)
            .run();
        }
        const activateUrl = `https://statementflow.win/?restore_token=${encodeURIComponent(activeTok)}`;
        await sendSfEmail(env, {
          to: email,
          subject: "Your StatementFlow AI Instant Activation Link",
          text: [
            "Click the link below to restore your StatementFlow AI license on this device:",
            "",
            activateUrl,
            "",
            `Order Reference: ${existing.order_id}`,
            "",
            "— StatementFlow AI",
          ].join("\n"),
        });
      }
      return jsonResponse({
        ok: true,
        restored: false,
        magicLinkSent: true,
        message:
          "If an active paid license exists for this email, we just sent a 1-click activation link to your inbox.",
      });
    }

    return jsonResponse({ ok: false, error: "Please enter your checkout email address." }, 400);
  } catch {
    return jsonResponse({ ok: false, error: "Invalid restore request." }, 400);
  }
}

async function handleVerifyCheckout(request: Request, env: Env): Promise<Response> {
  const ip = getClientIp(request);
  if (!checkEdgeRateLimit(ip, "verify_checkout", 20, 60_000)) {
    return jsonResponse({ verified: false, error: "Too many verification requests. Please wait a moment." }, 429);
  }
  const checkoutId = new URL(request.url).searchParams.get("checkout_id")?.trim();
  const creemApiKey = env.CREEM_API_KEY?.trim();

  if (!checkoutId || !creemApiKey) {
    return jsonResponse({ verified: false, error: "Missing checkout_id or API key" }, 400);
  }

  try {
    type CreemVerifyPayload = {
      mode?: string;
      id?: string;
      status?: string;
      customer?: { email?: string } | string;
      customer_email?: string;
      order?: { id?: string; amount?: number; status?: string } | string;
      amount?: number;
      metadata?: { plan?: string; email?: string };
    };
    const fetchOnce = async (): Promise<CreemVerifyPayload | null> => {
      const r = await fetch(
        `${creemApi(creemApiKey)}/checkouts?checkout_id=${encodeURIComponent(checkoutId)}`,
        { redirect: "manual", headers: { "x-api-key": creemApiKey } }
      );
      if (!r.ok) return null;
      return (await r.json()) as CreemVerifyPayload;
    };
    let data = await fetchOnce();
    if (!data) {
      return jsonResponse({ verified: false, status: "unverified" }, 402);
    }
    if (data.status !== "completed") {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const retried = await fetchOnce();
      if (retried) data = retried;
    }
    const verified = data.status === "completed";
    const plan = data.metadata?.plan === "business" ? "business" : "pro";
    const email = String(
      (typeof data.customer === "object" ? data.customer?.email : "") ||
        data.customer_email ||
        data.metadata?.email ||
        ""
    )
      .trim()
      .toLowerCase();
    const orderRef = creemId(data.order);
    const rawCents =
      (typeof data.order === "object" ? data.order?.amount : undefined) ||
      data.amount ||
      (plan === "business" ? 19900 : 2900);
    const amountUsd = Math.round(rawCents / 100);
    let restoreToken = "";
    if (verified) {
      if (!data.id || data.id !== checkoutId || !orderRef || typeof data.order !== "object" ||
          data.order?.status !== "paid" || (data.mode && data.mode !== (creemApiKey.startsWith("creem_test_") ? "test" : "prod"))) {
        return jsonResponse({ verified: false, status: "unverified" }, 402);
      }
      if (!env.DB) return jsonResponse({ verified: false, status: "unavailable" }, 503);
      await ensureSfTables(env);
      const saved = await recordPaidOrder(env.DB, data.id, orderRef, email, plan, amountUsd, "claim");
      if (!saved) {
        const denied = await env.DB.prepare(
          `SELECT status, claimed_at FROM sf_orders WHERE order_id = (${SF_CANONICAL_ORDER})`
        ).bind(data.id, orderRef).first<{ status: string; claimed_at: string }>();
        if (!denied) return jsonResponse({ verified: false, status: "unavailable" }, 503);
        return jsonResponse({
          verified: false,
          status: denied.status === "completed" ? "claim_expired" : denied.status,
          alreadyClaimed: Boolean(denied.claimed_at),
          restoreToken: "",
          email: "",
        }, 410);
      }
      restoreToken = saved.restore_token;
      const activateUrl = `https://statementflow.win/?restore_token=${encodeURIComponent(restoreToken)}`;
      if (email && Number(saved.email_sent || 0) === 0) {
        const sentCustomer = await sendSfEmail(env, {
          to: email,
          subject:
            plan === "business"
              ? "Your StatementFlow Firm Pilot ($199) License & Team Activation Link"
              : "Your StatementFlow AI Pro ($29) Lifetime License & Multi-Device Link",
          text: [
            "Thank you for choosing StatementFlow AI!",
            "",
            `Plan Unlocked: ${plan === "business" ? "14-Day Boutique Firm Pilot (Unlimited Team Seats)" : "StatementFlow AI Pro (Lifetime Unlimited)"}`,
            `Order Reference: ${orderRef || data.id}`,
            "",
            "Bookmark or share this 1-click activation link to unlock StatementFlow on any browser, new computer, or team workstation:",
            activateUrl,
            "",
            "— StatementFlow Financial Engineering",
          ].join("\n"),
        });
        if (sentCustomer) {
          await env.DB.prepare(`UPDATE sf_orders SET email_sent = 1 WHERE order_id = ?1`)
            .bind(saved.order_id)
            .run();
        }
      }

      if (Number(saved.founder_notified || 0) === 0) {
        const sentFounder = await sendSfEmail(env, {
          to: "hello@statementflow.win",
          subject: `💰 [StatementFlow Paid] $${amountUsd} (${plan.toUpperCase()}) from ${email || "customer"}`,
          text: [
            `New Paid Order on StatementFlow AI!`,
            `- Order ID: ${data.id}${orderRef ? ` (${orderRef})` : ""}`,
            `- Customer: ${email || "(pending email)"}`,
            `- Plan: ${plan.toUpperCase()} ($${amountUsd})`,
            `- Activation Link: ${activateUrl}`,
          ].join("\n"),
        });
        if (sentFounder) {
          await env.DB.prepare(`UPDATE sf_orders SET founder_notified = 1 WHERE order_id = ?1`)
            .bind(saved.order_id)
            .run();
        }
      }
    }
    return jsonResponse({
      verified,
      status: data.status || "unknown",
      checkoutId: data.id,
      plan,
      email: restoreToken ? email : "",
      restoreToken,
      alreadyClaimed: false,
    });
  } catch {
    return jsonResponse({ verified: false, error: "Verification failed" }, 500);
  }
}

async function handleExtract(request: Request, env: Env): Promise<Response> {
  const startTime = Date.now();
  const ip = getClientIp(request);

  // 双窗口边缘限流：单 IP 每分钟最多 8 次、每小时最多 35 次，彻底阻断盗刷脚本
  if (
    !checkEdgeRateLimit(ip, "extract_min", 8, 60_000) ||
    !checkEdgeRateLimit(ip, "extract_hr", 35, 3_600_000)
  ) {
    return jsonResponse(
      { error: "Rate limit exceeded. Please wait a minute or unlock Pro / BYOK mode." },
      429
    );
  }

  try {
    const body = (await request.json()) as {
      rawText?: string;
      fileName?: string;
      pageImages?: string[];
      licenseToken?: string;
      batchId?: string;
      aiConfig?: {
        provider?: "demo" | "openai_compatible";
        apiKey?: string;
        baseUrl?: string;
        model?: string;
      };
    };

    const userProvidedKey =
      body.aiConfig?.provider === "openai_compatible"
        ? body.aiConfig.apiKey?.trim() || ""
        : "";
    const licenseToken = (body.licenseToken || "").trim();

    let hasPaidLicense = false;
    if (licenseToken.length >= 14 && env.DB) {
      await ensureSfTables(env);
      const paidRow = await env.DB.prepare(
        `SELECT order_id FROM sf_orders WHERE restore_token = ?1 AND status = 'completed' LIMIT 1`
      )
        .bind(licenseToken)
        .first<{ order_id: string }>();
      hasPaidLicense = Boolean(paidRow);
    }

    // 使用平台托管大模型密钥时，严格校验同源 Hostname 与客户端标识，阻断伪造域名（如 statementflow.win.evil.com）与无头裸脚本盗刷
    if (!userProvidedKey) {
      const originHeader = request.headers.get("origin") || request.headers.get("referer") || "";
      const clientBadge = request.headers.get("x-sf-client") || "";
      if (!originHeader || !isAllowedSfOriginOrReferer(originHeader) || clientBadge !== "workbench") {
        return jsonResponse({ error: "Direct or cross-origin API usage is not permitted." }, 403);
      }
    }

    const rawText = (body.rawText || "").trim();
    const pageImages = Array.isArray(body.pageImages)
      ? body.pageImages
          .filter(
            (img) =>
              typeof img === "string" &&
              img.startsWith("data:image/") &&
              img.length <= 3_500_000
          )
          .slice(0, 4)
      : [];
    const fileName = (body.fileName || "statement.pdf").trim().slice(0, 180);
    if ((!rawText || rawText.length < 10) && pageImages.length === 0) {
      return jsonResponse(
        { error: "Document text is empty and no scanned page images were provided." },
        400
      );
    }

    const isVisionMode = pageImages.length > 0 && rawText.length < 40;

    // 商业防白嫖硬门槛 1：扫描件多模态 Vision OCR 仅对 $29 Pro / $199 Firm 授权或 BYOK 用户开放
    if (isVisionMode && !hasPaidLicense && !userProvidedKey) {
      return jsonResponse(
        {
          error:
            "Scanned PDF & Photo Vision AI OCR requires StatementFlow Pro ($29 one-time lifetime unlock).",
          code: "PRO_REQUIRED",
        },
        402
      );
    }

    // 商业防白嫖硬门槛 2：服务端按匿名哈希 IP 限制免费托管 AI 解析次数（最多 2 份文档验真；同一份长 PDF 多分块共享 batchId 不重复扣费）
    let callerIpHash = "";
    const cleanBatchId = String(body.batchId || "").trim().slice(0, 64);
    if (!hasPaidLicense && !userProvidedKey && env.DB && ip !== "0.0.0.0") {
      await ensureSfTables(env);
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`sf_free_quota_v2:${ip}`)
      );
      callerIpHash = Array.from(new Uint8Array(digest))
        .slice(0, 16)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      const usage = await env.DB.prepare(
        `SELECT runs, last_batch_id FROM sf_free_ip_usage WHERE ip_hash = ?1 LIMIT 1`
      )
        .bind(callerIpHash)
        .first<{ runs: number; last_batch_id?: string }>();
      const isSameDocumentBatch =
        Boolean(cleanBatchId) && usage?.last_batch_id === cleanBatchId;
      if (!isSameDocumentBatch) {
        if (Number(usage?.runs || 0) >= 2) {
          return jsonResponse(
            {
              error:
                "Free Cloud AI preview limit reached (2/2 runs). Local Zero-Upload mode remains free, or unlock StatementFlow Pro ($29 once, no subscription) for unlimited Cloud AI & exports.",
              code: "PRO_REQUIRED",
            },
            402
          );
        }
        // 在请求上游大模型前原子预扣次数，防止并发多请求绕过 2 次配额
        await env.DB.prepare(
          `INSERT INTO sf_free_ip_usage (ip_hash, runs, last_batch_id, updated_at)
           VALUES (?1, 1, ?2, datetime('now'))
           ON CONFLICT(ip_hash) DO UPDATE SET runs = runs + 1, last_batch_id = ?2, updated_at = datetime('now')`
        )
          .bind(callerIpHash, cleanBatchId || `single_${Date.now()}`)
          .run();
      }
    }

    const userProvidedBaseUrl =
      body.aiConfig?.provider === "openai_compatible"
        ? body.aiConfig.baseUrl?.trim() || ""
        : "";

    if (userProvidedBaseUrl && !userProvidedKey) {
      return jsonResponse({ error: "Custom API Base URL requires your own API key." }, 400);
    }
    if (userProvidedBaseUrl && !isSafeExternalHttpsUrl(userProvidedBaseUrl)) {
      return jsonResponse(
        { error: "Custom API Base URL must be a valid public HTTPS endpoint." },
        400
      );
    }

    const effectiveKey = userProvidedKey || env.AI_API_KEY?.trim() || "";
    const effectiveBaseUrl = (
      (userProvidedKey && userProvidedBaseUrl) ||
      env.AI_BASE_URL?.trim() ||
      "https://maas.qianwenaiapi.com/compatible-mode/v1"
    ).replace(/\/+$/, "");
    const effectiveModel =
      isVisionMode && !userProvidedKey
        ? "qwen-vl-plus"
        : (
            (body.aiConfig?.provider === "openai_compatible"
              ? body.aiConfig.model?.trim()
              : "") ||
            (isVisionMode ? "gpt-4o-mini" : env.AI_MODEL?.trim() || "qwen-plus")
          ).trim();

    if (!effectiveKey) {
      return jsonResponse({ error: "Cloud AI Engine is not configured on this worker." }, 503);
    }

    const systemPrompt = `You are a deterministic financial statement extraction engine.
Return ONLY a valid JSON object matching this exact schema (no markdown fences, no prose):
{
  "documentTitle": "string",
  "documentType": "bank_statement" | "saas_invoice" | "vat_receipt",
  "institution": "string",
  "accountOrInvoiceNumber": "string",
  "statementPeriod": "string",
  "currency": "USD" | "GBP" | "EUR" | "CAD" | "AUD" | "SGD" | "HKD",
  "openingBalance": number,
  "closingBalance": number,
  "transactions": [
    {
      "id": "tx_1",
      "date": "YYYY-MM-DD",
      "description": "string",
      "merchant": "string",
      "category": "Revenue & Payouts" | "Cloud & SaaS" | "Payroll & Contractors" | "Office & Operations" | "Marketing & Ads" | "Travel & Meals" | "Taxes & Fees" | "Equipment & Hardware" | "Transfer" | "Uncategorized",
      "type": "credit" | "debit",
      "amount": number (positive),
      "signedAmount": number (+ for credit, - for debit),
      "confidence": number (0.5 to 1.0)
    }
  ]
}
Rules:
1. Extract EVERY single transaction line accurately. Never drop wrapped lines.
2. Copy balances as printed; never adjust amounts to force a match. For debit-only invoices and receipts with no opening balance, use openingBalance 0 and the printed positive grand total as closingBalance.
3. All amounts must be numeric floats rounded to 2 decimal places.`;

    const userMessageContent = isVisionMode
      ? [
          {
            type: "text",
            text: `File: ${fileName}\nExtract every transaction and opening/closing balance from these scanned bank statement page image(s) into the exact JSON schema.`,
          },
          ...pageImages.map((imgUrl) => ({
            type: "image_url",
            image_url: { url: imgUrl },
          })),
        ]
      : `File: ${fileName}\n\nStatement Text:\n${rawText.slice(0, 48000)}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 42000);

    let llmRes: Response;
    try {
      llmRes = await fetch(`${effectiveBaseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${effectiveKey}`,
        },
        body: JSON.stringify({
          model: effectiveModel,
          temperature: 0,
          ...(isVisionMode ? {} : { response_format: { type: "json_object" } }),
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userMessageContent },
          ],
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!llmRes.ok) {
      return jsonResponse({ error: `AI provider returned HTTP ${llmRes.status}` }, 502);
    }

    const llmJson = (await llmRes.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = llmJson.choices?.[0]?.message?.content?.trim() || "";
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return jsonResponse({ error: "AI returned non-JSON payload." }, 502);
    }

    const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
    const rawTxs = Array.isArray(parsed.transactions) ? parsed.transactions : [];
    const transactions = rawTxs.map((tx: Record<string, unknown>, idx: number) => {
      const type = tx.type === "credit" ? "credit" : "debit";
      const amount = Math.round(Math.abs(Number(tx.amount) || 0) * 100) / 100;
      const signedAmount = type === "credit" ? amount : -amount;
      return {
        id: String(tx.id || `tx_${idx + 1}`),
        date: String(tx.date || new Date().toISOString().slice(0, 10)),
        description: String(tx.description || "Transaction"),
        merchant: String(tx.merchant || tx.description || "Merchant"),
        category: String(tx.category || "Uncategorized"),
        type,
        amount,
        signedAmount,
        confidence: Math.min(1, Math.max(0.5, Number(tx.confidence) || 0.94)),
      };
    });

    const openingCents = Math.round((Number(parsed.openingBalance) || 0) * 100);
    const closingCents = Math.round((Number(parsed.closingBalance) || 0) * 100);
    let creditsCents = 0;
    let debitsCents = 0;
    for (const tx of transactions) {
      if (tx.type === "credit") creditsCents += Math.round(tx.amount * 100);
      else debitsCents += Math.round(tx.amount * 100);
    }
    const documentType = String(parsed.documentType || "bank_statement");
    // 与 src/lib/schema.ts 一致：零期初、纯支出的发票和收据按应付总额核对，现金流仍为负。
    const isInvoiceOrReceipt = ["saas_invoice", "vat_receipt", "invoice", "receipt"].includes(documentType);
    const calculatedClosingCents =
      isInvoiceOrReceipt && openingCents === 0 && creditsCents === 0
        ? debitsCents
        : openingCents + creditsCents - debitsCents;
    const discrepancyCents = closingCents - calculatedClosingCents;

    if (env.DB) {
      await ensureSfTables(env);
      try {
        await env.DB.prepare(
          `INSERT INTO sf_funnel_events (event, country, meta_json) VALUES (?1, ?2, ?3)`
        )
          .bind(
            Math.abs(discrepancyCents) === 0 ? "api_extract_balanced" : "api_extract_unbalanced",
            request.headers.get("cf-ipcountry") || "XX",
            JSON.stringify({ txCount: transactions.length, vision: isVisionMode, pro: hasPaidLicense })
          )
          .run();
      } catch {
        // ignore
      }
    }

    const result = {
      documentTitle: String(parsed.documentTitle || fileName),
      documentType,
      institution: String(parsed.institution || "Financial Institution"),
      accountOrInvoiceNumber: String(parsed.accountOrInvoiceNumber || "N/A"),
      statementPeriod: String(parsed.statementPeriod || "Statement Period"),
      currency: String(parsed.currency || "USD"),
      transactions,
      reconciliation: {
        openingBalance: openingCents / 100,
        closingBalance: closingCents / 100,
        totalCredits: creditsCents / 100,
        totalDebits: debitsCents / 100,
        netCashflow: (creditsCents - debitsCents) / 100,
        calculatedClosing: calculatedClosingCents / 100,
        discrepancy: discrepancyCents / 100,
        isBalanced: Math.abs(discrepancyCents) === 0,
      },
      meta: {
        modeUsed: "llm_verified",
        providerName: "StatementFlow Cloud AI",
        modelName: effectiveModel,
        latencyMs: Date.now() - startTime,
        warnings: [],
      },
    };

    return jsonResponse({ result });
  } catch {
    return jsonResponse(
      { error: "Extraction failed due to an upstream or parsing error. Please retry." },
      500
    );
  }
}

/**
 * 将携带 utm_campaign 的外联点击与高意向交互实时回写至共享 D1 outreach_logs
 */
async function syncSfOutreachAttribution(
  env: Env,
  eventName: string,
  meta?: Record<string, string | number | boolean>
): Promise<void> {
  // Public distribution is not one-to-one outreach. Never map it to an email.
  if (!env.DB || !meta || String(meta.utm_source).trim().toLowerCase() === "launchpulse") return;
  try {
    const rawCampaign = String(meta.utm_campaign || "").trim().toLowerCase().slice(0, 80);
    if (!rawCampaign) return;
    const token = rawCampaign
      .replace(/^(nov|dec|jan|feb|mar|apr|may|jun|jul|aug|sep|oct)\d{1,2}_(d\d+_)?/, "")
      .replace(/[^a-z0-9]/g, "");
    const matched = await env.DB.prepare(
      `SELECT slug, recipient_email, page_views, buyer_clicks FROM outreach_logs
       WHERE LOWER(slug) = ?1
          OR (?2 != '' AND LENGTH(?2) >= 2 AND (LOWER(slug) LIKE '%' || ?2 || '%' OR LOWER(recipient_email) LIKE '%' || ?2 || '%'))
       ORDER BY id DESC LIMIT 1`
    )
      .bind(rawCampaign, token)
      .first<{ slug: string; recipient_email: string; page_views: number; buyer_clicks: number }>();
    if (!matched?.slug) return;

    const isView = eventName === "page_view" ? 1 : 0;
    const isBuyerIntent =
      eventName !== "page_view" &&
      /^(sample_try|pdf_upload|upload_files|bank_dropzone_upload|extract_local_zero_upload|export_|paywall_hit|checkout_)/.test(
        eventName
      )
        ? 1
        : 0;
    await env.DB.prepare(
      `UPDATE outreach_logs
       SET page_views = page_views + ?1,
           buyer_clicks = buyer_clicks + ?2,
           last_event_at = datetime('now'),
           last_event_type = ?3
       WHERE slug = ?4`
    )
      .bind(isView, isBuyerIntent, `sf:${eventName}`.slice(0, 48), matched.slug)
      .run();
    if (
      matched.recipient_email &&
      ((matched.buyer_clicks === 0 && isBuyerIntent === 1) ||
        (matched.page_views === 1 && isView === 1))
    ) {
      await sendSfEmail(env, {
        to: "hello@statementflow.win",
        subject: `🔥 [StatementFlow Hot Lead Online] ${matched.recipient_email} triggered ${eventName}!`,
        text: `Bookkeeping outreach target is actively testing StatementFlow right now:\n- Firm Email: ${matched.recipient_email} (${matched.slug})\n- Action: ${eventName}\n\nReply or follow up within 15 minutes while they are reviewing statements!`,
      });
    }
  } catch {
    // 归因回写失败不影响主漏斗入库
  }
}

// Bound event data without truncating JSON mid-field. Campaigns take priority.
function serializeEventMeta(meta: Record<string, unknown> = {}): string {
  const out: Record<string, unknown> = {};
  for (const key of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "surface", "path", "format", "action", "preview", "bank", "source", "plan", "gate", "mode", "sampleId", "balanced", "count", "pages", "files", "txCount", "currency"]) {
    const value = meta?.[key];
    if (key === "utm_content" && (meta?.utm_source !== "launchpulse" ||
        typeof value !== "string" || !/^[\p{L}\p{N}_. -]{1,48}$/u.test(value))) continue;
    if (typeof value === "boolean" || typeof value === "number") out[key] = value;
    if (typeof value === "string") out[key] = value.slice(0, 100);
    if (JSON.stringify(out).length > 512) delete out[key];
  }
  return JSON.stringify(out);
}

async function handleEvent(request: Request, env: Env): Promise<Response> {
  const ip = getClientIp(request);
  if (!checkEdgeRateLimit(ip, "event", 60, 60_000)) {
    return jsonResponse({ ok: true, throttled: true });
  }
  try {
    const body = (await request.json()) as {
      event?: string;
      meta?: Record<string, string | number | boolean>;
    };
    const eventName = String(body.event || "unknown").slice(0, 48);
    const country = request.headers.get("cf-ipcountry") || "XX";
    if (env.DB) {
      await ensureSfTables(env);
      await env.DB.prepare(
        `INSERT INTO sf_funnel_events (event, country, meta_json) VALUES (?1, ?2, ?3)`
      )
        .bind(eventName, country, serializeEventMeta(body.meta))
        .run();
      await syncSfOutreachAttribution(env, eventName, body.meta);
    }
    return jsonResponse({ ok: true });
  } catch {
    return jsonResponse({ ok: false }, 400);
  }
}

async function handleStats(request: Request, env: Env): Promise<Response> {
  const ip = getClientIp(request);
  if (!checkEdgeRateLimit(ip, "admin_stats", 15, 60_000)) {
    return jsonResponse({ error: "Too many requests" }, 429);
  }
  const adminKey = env.ADMIN_API_KEY?.trim() || "";
  const provided = (request.headers.get("x-admin-key") || "").trim();
  if (!adminKey || !provided || !(await timingSafeEqualSecret(provided, adminKey))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  if (!env.DB) return jsonResponse({ ok: false, error: "DB not bound" }, 503);
  try {
    await ensureSfTables(env);
    const [funnelRes, ordersRes, leadsRes] = await Promise.all([
      env.DB.prepare(
        `SELECT event, COUNT(*) AS cnt FROM sf_funnel_events GROUP BY event ORDER BY cnt DESC`
      ).all<{ event: string; cnt: number }>(),
      env.DB.prepare(
        `SELECT plan, COUNT(*) AS orders, COALESCE(SUM(amount_usd), 0) AS revenue_usd
         FROM sf_orders WHERE status = 'completed' GROUP BY plan`
      ).all<{ plan: string; orders: number; revenue_usd: number }>(),
      env.DB.prepare(
        `SELECT id, work_email, firm_or_bank, country, created_at FROM sf_leads ORDER BY id DESC LIMIT 25`
      ).all<{ id: number; work_email: string; firm_or_bank: string; country: string; created_at: string }>(),
    ]);
    return jsonResponse({
      ok: true,
      funnel: funnelRes.results || [],
      orders: ordersRes.results || [],
      leads: leadsRes.results || [],
    });
  } catch {
    return jsonResponse({ ok: false, error: "Stats query failed" }, 500);
  }
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/health" && request.method === "GET") {
      return jsonResponse({ ok: true, service: "statementflow-ai" });
    }

    if (pathname === "/api/pre-pilot-lead" && request.method === "POST") {
      const ip = getClientIp(request);
      if (!checkEdgeRateLimit(ip, "pre_pilot_lead", 6, 60_000)) {
        return jsonResponse({ ok: false, error: "Too many requests. Please wait a minute." }, 429);
      }
      try {
        const body = (await request.json()) as {
          email?: string;
          firmOrBank?: string;
          notes?: string;
          sampleFileName?: string;
          sampleSnippet?: string;
        };
        const email = (body.email || "").trim().toLowerCase().slice(0, 120);
        const firmOrBank = (body.firmOrBank || "").trim().slice(0, 160);
        const sampleFileName = (body.sampleFileName || "").trim().slice(0, 120);
        const sampleSnippet = (body.sampleSnippet || "").trim().slice(0, 14000);
        const rawNotes = (body.notes || "").trim().slice(0, 600);
        const notes = sampleFileName
          ? `${rawNotes} [Attached: ${sampleFileName}, ${sampleSnippet.length} chars]`.slice(0, 1000)
          : rawNotes;
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return jsonResponse({ ok: false, error: "Please enter a valid work email address." }, 400);
        }
        if (!firmOrBank) {
          return jsonResponse({ ok: false, error: "Please specify your target bank or accounting software." }, 400);
        }
        const country = request.headers.get("cf-ipcountry") || "XX";
        if (env.DB) {
          await ensureSfTables(env);
          await env.DB.prepare(
            `INSERT INTO sf_leads (work_email, firm_or_bank, notes, country) VALUES (?1, ?2, ?3, ?4)`
          )
            .bind(email, firmOrBank, notes, country)
            .run();
          await env.DB.prepare(
            `INSERT INTO sf_funnel_events (event, country, meta_json) VALUES ('pre_pilot_lead', ?1, ?2)`
          )
            .bind(country, JSON.stringify({ firmOrBank, hasFile: Boolean(sampleFileName) }).slice(0, 240))
            .run();
        }
        await sendSfEmail(env, {
          to: "hello@statementflow.win",
          subject: `🎯 [StatementFlow B2B Sample Lead] ${email} (${firmOrBank})`,
          text: [
            "New Pre-Pilot 4h Sample Proof Lead on StatementFlow AI:",
            `- Work Email: ${email}`,
            `- Target Bank / ERP: ${firmOrBank}`,
            `- Country: ${country}`,
            `- Attached File: ${sampleFileName || "(none — awaiting reply)"}`,
            `- Notes: ${rawNotes || "(none)"}`,
            sampleSnippet ? `\n--- EXTRACTED SAMPLE STREAM (FIRST 14KB) ---\n${sampleSnippet}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        });
        await sendSfEmail(env, {
          to: email,
          subject: sampleFileName
            ? `Received "${sampleFileName}" — Your 4h Reconciled QBO/Xero Proof Is Queued`
            : "StatementFlow Firm Pilot — Free 4h Sample PDF Proof Ready",
          text: [
            "Hi there,",
            "",
            sampleFileName
              ? `We received your sample file (${sampleFileName}) for ${firmOrBank}. Our financial engineering team is running $0.00 cent-level verification and will email back the ready-to-import QuickBooks / Xero CSV + multi-sheet Audit Excel within 4 business hours.`
              : `We received your StatementFlow Firm Pilot pre-check request for: ${firmOrBank}. Simply reply to this email (hello@statementflow.win) with 1 redacted or tricky client bank PDF and we will return the $0.00-reconciled QBO/Xero CSV + Excel proof within 4 business hours.`,
            "",
            "Ready to unlock unlimited team seats right away? Activate the 14-day Firm Pilot anytime at https://statementflow.win/#pricing (backed by our 14-day 100% refund guarantee).",
            "",
            "— StatementFlow Financial Engineering",
          ].join("\n"),
        });
        return jsonResponse({
          ok: true,
          message: sampleFileName
            ? `Received "${sampleFileName}"! Your $0.00-reconciled QBO/Xero & Excel proof will arrive at ${email} within 4 hours.`
            : "Sample proof ticket created! Check your inbox — reply with 1 redacted PDF for a free 4h QBO/Xero proof.",
        });
      } catch {
        return jsonResponse({ ok: false, error: "Unable to submit request right now." }, 400);
      }
    }

    if (pathname === "/api/pilot-intake" && request.method === "POST") {
      const ip = getClientIp(request);
      if (!checkEdgeRateLimit(ip, "pilot_intake", 8, 60_000)) {
        return jsonResponse({ ok: false, error: "Too many submissions." }, 429);
      }
      try {
        const body = (await request.json()) as {
          email?: string;
          restoreToken?: string;
          bankName?: string;
          notes?: string;
        };
        const email = (body.email || "").trim().toLowerCase().slice(0, 120);
        const restoreToken = (body.restoreToken || "").trim().slice(0, 80);
        const bankName = (body.bankName || "").trim().slice(0, 120);
        const notes = (body.notes || "").trim().slice(0, 800);
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return jsonResponse({ ok: false, error: "Please enter a valid contact email for 24h preset delivery." }, 400);
        }
        if (!bankName) return jsonResponse({ ok: false, error: "Please enter bank/institution name." }, 400);
        if (!env.DB) return jsonResponse({ ok: false, error: "Database unavailable." }, 503);
        await ensureSfTables(env);
        const paidPilot = await env.DB.prepare(
          `SELECT order_id, customer_email FROM sf_orders
           WHERE ((?1 != '' AND restore_token = ?1) OR LOWER(customer_email) = ?2)
             AND plan = 'business' AND status = 'completed'
           LIMIT 1`
        )
          .bind(restoreToken, email)
          .first<{ order_id: string; customer_email: string }>();
        if (!paidPilot) {
          return jsonResponse(
            { ok: false, error: "Active $199 Firm Pilot license required for custom bank tuning." },
            403
          );
        }
        await env.DB.prepare(
          `INSERT INTO sf_pilot_requests (customer_email, bank_name, notes) VALUES (?1, ?2, ?3)`
        )
          .bind(email, bankName, notes)
          .run();
        await sendSfEmail(env, {
          to: "hello@statementflow.win",
          subject: `🏦 [Firm Pilot Custom Bank Request] ${bankName} (${email})`,
          text: `Order: ${paidPilot.order_id}\nContact Email: ${email}\nBank / Institution: ${bankName}\nNotes / Column Preset Request:\n${notes}`,
        });
        return jsonResponse({ ok: true });
      } catch {
        return jsonResponse({ ok: false }, 400);
      }
    }

    if (pathname === "/api/license/restore" && request.method === "POST") {
      return handleRestoreLicense(request, env);
    }

    if (pathname === "/api/event" && request.method === "POST") {
      return handleEvent(request, env);
    }

    if (pathname === "/api/stats" && request.method === "GET") {
      return handleStats(request, env);
    }

    if (pathname === "/api/extract" && request.method === "POST") {
      return handleExtract(request, env);
    }

    if (pathname === "/api/checkout" && request.method === "POST") {
      return handleCheckout(request, env);
    }

    if (pathname === "/api/verify-checkout" && request.method === "GET") {
      return handleVerifyCheckout(request, env);
    }

    if (pathname === "/api/webhook" && request.method === "POST") {
      return handleWebhook(request, env);
    }

    if (pathname === "/api/health" && (request.method === "HEAD" || request.method === "GET")) {
      return request.method === "HEAD"
        ? new Response(null, { status: 200, headers: SECURITY_HEADERS })
        : jsonResponse({ ok: true, service: "statementflow", version: "v14" });
    }

    if (pathname.startsWith("/api/")) {
      return jsonResponse({ error: "API endpoint not found" }, 404);
    }

    const assetRes = await env.ASSETS.fetch(request);
    // 智能短链兜底：将外联邮件或用户手输的 /convert/barclays-to-xero 等简写无损 302 跳转至对应银行落地页并完整保留 UTM 参数
    if (assetRes.status === 404 && pathname.startsWith("/convert/")) {
      const reqUrl = new URL(request.url);
      const rawSlug = pathname.replace(/^\/convert\/+/, "").replace(/\/+$/, "").toLowerCase();
      const BANK_SHORTHAND_MAP: Array<[RegExp, string]> = [
        [/barclays/, "barclays-uk-statement-to-csv"],
        [/commbank|commonwealth|\bcba\b/, "commbank-statement-to-xero"],
        [/\bnab\b/, "nab-bank-statement-to-xero"],
        [/natwest/, "natwest-bank-statement-to-xero"],
        [/westpac/, "westpac-statement-to-excel"],
        [/\banz\b/, "anz-australia-statement-to-csv"],
        [/lloyds/, "lloyds-bank-statement-to-csv"],
        [/hsbc/, "hsbc-commercial-statement-to-excel"],
        [/monzo/, "monzo-business-statement-to-csv"],
        [/starling/, "starling-bank-statement-to-excel"],
        [/tide/, "tide-business-statement-to-xero"],
        [/santander/, "santander-uk-statement-to-csv"],
        [/\brbs\b/, "rbs-bank-statement-to-csv"],
        [/halifax/, "halifax-bank-statement-to-excel"],
        [/revolut/, "revolut-business-to-excel"],
        [/wise/, "wise-statement-to-xero"],
        [/chase.*quickbooks|chase.*qbo/, "chase-credit-card-to-quickbooks"],
        [/chase/, "chase-bank-statement-to-excel"],
        [/bank-of-america|\bbofa\b/, "bank-of-america-to-quickbooks"],
        [/wells-fargo/, "wells-fargo-statement-to-csv"],
        [/mercury/, "mercury-bank-statement-to-csv"],
        [/relay/, "relay-financial-statement-to-quickbooks"],
        [/bluevine/, "bluevine-statement-to-quickbooks"],
        [/ramp/, "ramp-statement-to-quickbooks"],
        [/brex/, "brex-corporate-card-to-excel"],
        [/amex/, "amex-business-statement-to-excel"],
        [/citi/, "citibank-statement-to-excel"],
        [/macquarie/, "macquarie-bank-statement-to-csv"],
        [/myob/, "pdf-to-myob-csv"],
        [/sage/, "pdf-to-sage-accounting-csv"],
        [/freeagent/, "pdf-to-freeagent-csv"],
        [/xero/, "xero-bank-statement-csv-converter"],
        [/quickbooks|\bqbo\b/, "quickbooks-bank-feed-csv-converter"],
      ];
      const matched = BANK_SHORTHAND_MAP.find(([re]) => re.test(rawSlug));
      const destPath = matched ? `/convert/${matched[1]}` : "/";
      const redirectUrl = `${reqUrl.origin}${destPath}${reqUrl.search}`;
      return new Response(null, {
        status: 302,
        headers: {
          Location: redirectUrl,
          ...SECURITY_HEADERS,
        },
      });
    }

    const hdrs = new Headers(assetRes.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      hdrs.set(k, v);
    }
    return new Response(assetRes.body, { status: assetRes.status, headers: hdrs });
  },
};

export default worker;
