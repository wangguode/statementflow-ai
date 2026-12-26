// Run after `npm run build`. Browser requests resolve to out/ or local stubs only.
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../worker.ts";
const dir = process.env.SF_EVIDENCE || "screenshots/product-check";
await mkdir(dir, { recursive: true });
const origin = "https://statementflow.test";
const tags = {
  utm_source: "launchpulse",
  utm_medium: "directory",
  utm_campaign: "statementflow-win",
  utm_content: "producthunt",
};
const tool = origin + "/tools/ofx-qbo-to-csv";
const valid = await readFile(
  new URL("./fixtures/synthetic.ofx", import.meta.url),
  "utf8",
);
const file = (data, name = "private-synthetic.ofx") => ({
  name,
  mimeType: "application/octet-stream",
  buffer: Buffer.from(data),
});
const rows = (n) =>
  `<OFX><CURDEF>USD<BANKTRANLIST>${Array.from({ length: n }, (_, i) => `<STMTTRN><DTPOSTED>20261201<TRNAMT>${i % 2 ? "-1.25" : "2.50"}<FITID>${i}<NAME>Paper ${i}</STMTTRN>`).join("")}</BANKTRANLIST></OFX>`;
const browser = await chromium.launch(
  process.env.SF_CHROME ? { channel: "chrome" } : {},
);
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  reducedMotion: "reduce",
  serviceWorkers: "block",
});
const events = [],
  unexpected = [],
  errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(5500);
await page.addInitScript(() =>
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (text) => {
        if (window.failCopy) throw new Error();
        window.lastCopy = text;
      },
    },
  }),
);
await page.route("**/*", async (route) => {
  const req = route.request(),
    url = new URL(req.url()),
    path = url.pathname;
  if (url.origin !== origin) return route.abort();
  if (path === "/api/event") {
    events.push(req.postDataJSON());
    return route.fulfill({ json: { ok: true } });
  }
  if (req.method() === "HEAD" && !path.startsWith("/api/"))
    return route.fulfill({ status: 200, body: "" });
  if (path.startsWith("/api/") || req.method() !== "GET") {
    unexpected.push(req.method() + " " + path);
    return route.abort();
  }
  const f =
    path === "/"
      ? "index.html"
      : path === "/tools/ofx-qbo-to-csv"
        ? "tools/ofx-qbo-to-csv.html"
        : path.slice(1);
  try {
    return await route.fulfill({ path: join("out", f) });
  } catch {
    return route.fulfill({ status: 404, body: "" });
  }
});
const btn = (name) => page.getByRole("button", { name, exact: true }).first();
const upload = page.locator("input[type=file]").first();
const shot = async (name) => {
  await page.screenshot({
    path: join(dir, name + ".png"),
    animations: "disabled",
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
};
const download = async (name) => {
  const wait = page.waitForEvent("download");
  await btn(name).click();
  return (await readFile(await (await wait).path(), "utf8"))
    .replace(/^\uFEFF/, "")
    .split("\r\n");
};
try {
  await page.goto(origin + "/?" + new URLSearchParams(tags));
  await expect.poll(() => events.length).toBeGreaterThan(0);
  await page.goto(tool);
  await expect
    .poll(() => events.some((e) => e.meta.surface === "tool_ofx_qbo"))
    .toBe(true);
  await expect(btn("Download CSV")).toHaveCount(0);
  await btn("Try a sample").click();
  await expect(page.locator("tbody tr")).toHaveCount(5);
  await btn("Copy CSV").click();
  await btn("Clear statement").click();
  assert.ok(!events.some((e) => e.event.startsWith("ofx_")));
  await upload.setInputFiles(file(valid));
  await expect(page.locator("tbody tr")).toHaveCount(4);
  for (const s of ["3,300.00", "925.50", "2,374.50"])
    await expect(page.getByText(s, { exact: true })).toBeVisible();
  for (const width of [1440, 1280, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await shot(`ofx-${width}`);
  }
  for (const [fmt, col] of [
    ["QuickBooks", 2],
    ["Xero", 1],
    ["Standard CSV", 4],
  ]) {
    await page.getByRole("radio", { name: new RegExp(fmt) }).check();
    const csv = await download("Download CSV");
    assert.equal(csv.length, 5);
    ["2500.00", "-125.50", "800.00", "-800.00"].forEach((amount, i) => {
      const cells = csv[i + 1].split(",");
      assert.equal(cells[col], amount);
      const day = `0${i + 1}`;
      assert.equal(
        cells[0],
        col === 2
          ? `12/${day}/2026`
          : col === 1
            ? `${day}/12/2026`
            : `2026-12-${day}`,
      );
    });
    assert.match(csv[2], /Paper & Ink/);
  }
  await expect
    .poll(() => events.filter((e) => e.event === "ofx_export_request").length)
    .toBe(3);
  for (const e of events.filter((e) => e.event.startsWith("ofx_"))) {
    for (const [key, value] of Object.entries(tags))
      assert.equal(e.meta[key], value);
  }
  console.log(
    "PASS initial empty, sample excluded, cross-page campaign and placement, source rows and 3 downloads, desktop 1024/1280/1440",
  );
  const rejected = [
    valid.replace("20261202", "20260230"),
    valid.replace("125.50", "125.501"),
    valid.replace("<FITID>2", "<FITID>1"),
    valid.replace("<TRNAMT>2500.00</TRNAMT>", ""),
    valid.replace("2500.00</TRNAMT>", "2500.00</TRNAMT><TRNAMT>12</TRNAMT>"),
    valid.replace(
      "20261201</DTPOSTED>",
      "20261201</DTPOSTED><DTPOSTED>20261201</DTPOSTED>",
    ),
    valid.replace("</STMTTRN>", ""),
    valid.replace("Example Studio", " =test"),
    valid.replace("<CURDEF>", "<ACCTID>1</ACCTID><ACCTID>2</ACCTID><CURDEF>"),
    valid.replace("<CURDEF>", "<CURDEF>EUR</CURDEF><CURDEF>"),
    valid.replace("</OFX>", ""),
    rows(5001),
    Buffer.from([255, 254]),
    Buffer.alloc(5 * 1024 * 1024 + 1),
    "",
  ];
  for (const [i, bad] of rejected.entries()) {
    if (i && (await btn("Clear statement").count())) {
      await btn("Clear statement").click();
      await expect(page.locator("p[role=alert]")).toHaveCount(0);
    }
    await upload.setInputFiles(file(bad));
    await expect(page.locator("p[role=alert]")).toBeVisible();
    await expect(page.locator("tbody tr")).toHaveCount(0);
    await expect(btn("Download CSV")).toHaveCount(0);
  }
  await upload.setInputFiles(
    file(
      valid
        .replace("Example Studio", "Studio, &quot;A&quot;")
        .replace("2500.00", "0.00")
        .replace("20261201", "20261130"),
      "retry.qfx",
    ),
  );
  const retry = await download("Download CSV");
  assert.match(
    retry[1],
    /^2026-11-30,CREDIT,"Studio, ""A""",Design services,0.00,/,
  );
  await upload.setInputFiles(file(rows(5000), "large.qbo"));
  await expect(page.locator("tbody tr")).toHaveCount(50);
  await btn("Next").click();
  await expect(page.locator("tbody tr").first()).toContainText("Paper 50");
  assert.equal((await download("Download 20 rows")).length, 21);
  await btn("Copy preview").click();
  assert.equal(
    await page.evaluate(() => window.lastCopy.split("\r\n").length),
    21,
  );
  await page.evaluate(() => {
    window.failCopy = true;
  });
  await btn("Copy preview").click();
  await expect(page.getByText(/Clipboard unavailable/)).toBeVisible();
  await page.getByRole("button", { name: /Choose or drop/ }).evaluate((el) => {
    const dataTransfer = new DataTransfer();
    for (const name of ["a.ofx", "b.ofx"])
      dataTransfer.items.add(new File(["x"], name));
    el.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer }));
  });
  await expect(page.locator("p[role=alert]")).toContainText("one statement");
  await expect(page.locator("tbody tr")).toHaveCount(0);
  console.log(
    `PASS ${rejected.length} rejected inputs, QFX retry, escaped quote and comma, zero, month boundary, 5000 SGML rows, pagination, preview, clipboard failure, multiple file rejection`,
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(origin + "/#workbench");
  const raw = page.locator("#raw-statement-stream"),
    ledger = page.locator("[data-ui=ledger-panel]");
  const run = async (text) => {
    await raw.fill(text);
    await btn("Run Extraction").click();
  };
  const history = () =>
    page.evaluate(() =>
      localStorage.getItem("statementflow_recent_ledgers_v1"),
    );
  await expect(raw).toHaveValue("");
  await run("no recognizable transactions");
  await expect(ledger).toContainText("Nothing was uploaded");
  const tx = "2026-12-01 Deposit +45.00\n2026-12-02 Groceries -10.25";
  const balance = `Opening Balance 100.00\n${tx}\nClosing Balance 134.75`;
  await run(balance);
  await expect(ledger).toContainText("Equation Balanced");
  await expect(ledger).toContainText("2 rows");
  assert.equal(await history(), null);
  await page.locator("#workbench").evaluate((el) => el.scrollIntoView());
  await page.waitForTimeout(600);
  await shot("workbench");
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 960 });
    await shot("workbench-" + width);
    assert.ok(
      await page
        .locator("header")
        .first()
        .evaluate(
          (el) => el.scrollWidth <= el.clientWidth && el.offsetHeight < 70,
        ),
    );
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await run(tx);
  await expect(ledger).toContainText("Balances estimated");
  await run(
    "Opening Balance 100.00\n2026-12-01 Deposit 45.00 145.00\n2026-12-02 Groceries 10.25 134.75",
  );
  await expect(ledger).toContainText("Calculated $134.75");
  await run(tx.replace("2026-12-02", "2026-02-30"));
  await expect(ledger).toContainText("Nothing was uploaded");
  await page.getByLabel("Save future results", { exact: false }).check();
  await run(balance);
  await expect.poll(history).toContain("Groceries");
  await raw.fill("new source");
  await expect(btn("Native Excel (.xlsx)")).toBeDisabled();
  await expect(ledger).not.toContainText("Groceries");
  const multi = page.locator("input[type=file][multiple]").first();
  for (const extra of [file("", "empty.txt"), file("image", "scan.png")]) {
    await multi.setInputFiles([file(balance, "test.txt"), extra]);
    await expect(ledger).toContainText("Nothing imported");
    await expect(raw).toHaveValue("");
  }
  await multi.setInputFiles(
    file("2026-12-01,Deposit,+45.00\n2026-12-02,Groceries,-10.25", "test.csv"),
  );
  await expect(raw).toHaveValue(/Groceries/);
  await btn("Run Extraction").click();
  await expect(ledger).toContainText("2 rows");
  await expect(ledger).toContainText("$34.75");
  const pdfPage = await browser.newPage();
  await pdfPage.setContent(`<pre>${balance}</pre>`);
  const pdf = await pdfPage.pdf();
  await pdfPage.close();
  await multi.setInputFiles({
    name: "synthetic.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });
  await expect(raw).toHaveValue(/Groceries/);
  await btn("Run Extraction").click();
  await expect(ledger).toContainText("Equation Balanced");
  await expect(ledger).toContainText("2 rows");
  await expect(ledger).toContainText("$134.75");
  await btn("Samples").click();
  await expect(page.locator("[data-ui=sample-switcher]")).toBeVisible();
  await btn("Paste text").click();
  await expect(raw).toHaveValue("");
  await expect(page.locator("[data-ui=sample-switcher]")).toHaveCount(0);
  // 带已保存记录的复访也必须正确水合，不能只验证首次空白工作区。
  await page.reload();
  await expect(btn("Clear Local Vault")).toBeVisible();
  await expect.poll(history).toContain("Groceries");
  assert.deepEqual(errors, []);
  console.log("PASS returning workspace restores local history without page errors");
  const eventIndex = events.length;
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new Error("disabled");
      },
    });
  });
  await page.goto(tool + "?" + new URLSearchParams(tags));
  await expect
    .poll(() =>
      events
        .slice(eventIndex)
        .some(
          (e) =>
            e.meta.utm_content === "producthunt" &&
            e.meta.surface === "tool_ofx_qbo",
        ),
    )
    .toBe(true);
  console.log(
    "PASS local PDF.js browser-generated PDF, sample switching, placement when session storage is disabled",
  );
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  assert.doesNotMatch(
    JSON.stringify(events),
    /Groceries|private-synthetic|Example Studio|Paper & Ink|Design services|test\.csv|2500\.00/,
  );
  console.log(
    "PASS local text/CSV, signed and running balances, invalid date, inferred flag, opt-in history, stale exports, mixed scans, empty files, no cloud calls or statement contents in events",
  );
  const db = new DatabaseSync(":memory:");
  const calls = [];
  const DB = {
    prepare(sql) {
      calls.push(sql);
      const stmt = db.prepare(sql);
      return {
        run: async () => stmt.run(),
        bind: (...args) => ({ run: async () => stmt.run(...args) }),
      };
    },
  };
  const payload = events.find((e) => e.event === "ofx_export_request");
  payload.meta.fileName = "never store";
  payload.meta.other = "x".repeat(800);
  const response = await worker.fetch(
    new Request(origin + "/api/event", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
    { DB },
  );
  assert.equal(response.status, 200);
  const data = JSON.parse(
    db.prepare("SELECT meta_json FROM sf_funnel_events").get().meta_json,
  );
  assert.equal(data.utm_content, "producthunt");
  assert.ok(!data.fileName && !data.other);
  for (const placement of ["community-site", "private@example.test"]) {
    const result = await worker.fetch(
      new Request(origin + "/api/event", {
        method: "POST",
        body: JSON.stringify({
          event: "page_view",
          meta: { ...tags, utm_content: placement },
        }),
      }),
      { DB },
    );
    assert.equal(result.status, 200);
  }
  assert.ok(!calls.some((sql) => /\b(?:UPDATE|FROM) outreach_logs/i.test(sql)));
  db.exec(
    "INSERT INTO sf_funnel_events(event,meta_json) VALUES ('page_view','{')",
  );
  const report = db
    .prepare(
      await readFile(new URL("./channel-report.sql", import.meta.url), "utf8"),
    )
    .all();
  assert.equal(report.length, 3);
  assert.equal(
    report.find((r) => r.placement === "producthunt").ofx_export_requests,
    1,
  );
  assert.equal(report.find((r) => r.placement === "community-site").views, 1);
  assert.equal(report.find((r) => r.placement === "(unspecified)").views, 1);
  db.close();
  console.log(
    "PASS local Worker + SQLite, metadata filtering, no outreach lookup, same channel / different placements, 28-day event report",
  );
} finally {
  await browser.close();
}
