// Razorpay online payments against a local fake of the Razorpay API (no network, no real keys).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool } from "../src/db.ts";

const KEY_ID = "rzp_test_MockKey123";
const KEY_SECRET = "mock_key_secret_123";
const WEBHOOK_SECRET = "mock_webhook_secret_123";
// Razorpay payment ids are unique in the database, so every run uses fresh ones.
const RUN = Date.now().toString(36);

let base = "";
let server: Server;
let fake: Server;
const createdOrders: { id: string; amount: number }[] = [];
let owner = "";
let outletId = "";
let menu: any[] = [];

before(async () => {
  // Fake Razorpay: checks Basic auth, creates orders.
  fake = createServer((req, res) => {
    const auth = Buffer.from((req.headers.authorization ?? "").replace("Basic ", ""), "base64").toString();
    res.setHeader("content-type", "application/json");
    if (auth !== `${KEY_ID}:${KEY_SECRET}`) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: { description: "Authentication failed" } }));
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.method === "GET" && req.url?.startsWith("/v1/orders")) return res.end(JSON.stringify({ items: [] }));
      if (req.method === "POST" && req.url === "/v1/orders") {
        const { amount } = JSON.parse(body);
        const order = { id: `order_${Math.random().toString(36).slice(2, 16)}`, amount, currency: "INR", status: "created" };
        createdOrders.push(order);
        return res.end(JSON.stringify(order));
      }
      res.statusCode = 404;
      res.end("{}");
    });
  }).listen(0);
  await new Promise((r) => fake.once("listening", r));
  process.env.RAZORPAY_API_BASE = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  owner = (await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } })).body.token;
  outletId = (await call("/outlets", { token: owner })).body.outlets.find((o: any) => o.code === "BLR-IND").id;
  menu = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
});

after(async () => {
  // Remove the fake keys so the demo restaurant does not offer online payment against them.
  await call("/settings/payments", { method: "DELETE", token: owner });
  // If a test failed midway, don't leave its table occupied in the demo data.
  for (const id of createdOrderIds) {
    const o = (await call(`/orders/${id}`, { token: owner })).body.order;
    if (o && (o.status === "open" || o.status === "billed") && Number(o.paid_total) === 0) {
      await call(`/orders/${id}/cancel`, { method: "POST", token: owner, body: { reason: "test cleanup" } });
    }
  }
  server.close();
  fake.close();
  await pool.end();
});

async function call(path: string, init: { method?: string; token?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...init.headers },
    body: init.raw ?? (init.body ? JSON.stringify(init.body) : undefined),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

const sign = (secret: string, payload: string) => createHmac("sha256", secret).update(payload).digest("hex");

async function seatAndOrder() {
  const floor = await call(`/orders/floor?outletId=${outletId}`, { token: owner });
  const table = floor.body.tables.filter((t: any) => !t.order_id).at(-2);
  const dal = menu.find((i) => i.name === "Dal Makhani");
  const created = await call("/orders", {
    method: "POST", token: owner,
    body: { outletId, type: "dine_in", tableId: table.id, items: [{ itemId: dal.id, qty: 2 }] },
  });
  assert.equal(created.status, 201);
  createdOrderIds.push(created.body.order.id);
  return { table, order: created.body.order };
}
const createdOrderIds: string[] = [];

describe("Razorpay online payments", () => {
  it("rejects wrong keys and never returns the secret", async () => {
    const bad = await call("/settings/payments", { method: "PUT", token: owner, body: { keyId: KEY_ID, keySecret: "wrong_secret_000" } });
    assert.equal(bad.status, 502);
    const ok = await call("/settings/payments", { method: "PUT", token: owner, body: { keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const read = await call("/settings/payments", { token: owner });
    assert.equal(read.body.settings.key_id, KEY_ID);
    assert.equal(read.body.settings.has_webhook_secret, true);
    assert.ok(!JSON.stringify(read.body).includes(KEY_SECRET));
    const stored = await pool.query("select key_secret_enc from tenant_payment_settings").catch(() => null);
    assert.equal(stored?.rows.length ?? 0, 0, "the app role cannot read payment settings without tenant context");

    const waiter = await call("/auth/pin-login", { method: "POST", body: { staffCode: "881001", pin: "1111", device: "mobile" } });
    assert.equal((await call("/settings/payments", { token: waiter.body.token })).status, 403);
  });

  it("guest pays the bill with a tip; signature is verified; repeat calls are idempotent", async () => {
    const { table, order } = await seatAndOrder();
    const guest = await call(`/public/t/${table.qr_token}`);
    assert.equal(guest.body.onlinePay, true);

    const start = await call(`/public/t/${table.qr_token}/pay`, { method: "POST", body: { tip: 20 } });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    // 2 x 260 = 520 + GST 26 + service charge 26 = 572; + 20 tip
    assert.equal(start.body.amountPaise, 59200);
    assert.equal(start.body.keyId, KEY_ID);
    assert.equal(createdOrders.at(-1)!.amount, 59200, "Razorpay order amount set by the server");

    const again = await call(`/public/t/${table.qr_token}/pay`, { method: "POST", body: { tip: 20 } });
    assert.equal(again.body.providerOrderId, start.body.providerOrderId, "retry reuses the same Razorpay order");

    const disc = await call(`/orders/${order.id}/discount`, { method: "POST", token: owner, body: { pct: 10 } });
    assert.equal(disc.status, 409, "bill is frozen while the guest pays");

    const paymentId = `pay_T${RUN}1`;
    const forged = await call(`/public/t/${table.qr_token}/pay/verify`, {
      method: "POST",
      body: { razorpay_order_id: start.body.providerOrderId, razorpay_payment_id: paymentId, razorpay_signature: sign("not-the-secret", `${start.body.providerOrderId}|${paymentId}`) },
    });
    assert.equal(forged.status, 400);

    const verify = await call(`/public/t/${table.qr_token}/pay/verify`, {
      method: "POST",
      body: { razorpay_order_id: start.body.providerOrderId, razorpay_payment_id: paymentId, razorpay_signature: sign(KEY_SECRET, `${start.body.providerOrderId}|${paymentId}`) },
    });
    assert.equal(verify.status, 200, JSON.stringify(verify.body));

    const detail = (await call(`/orders/${order.id}`, { token: owner })).body.order;
    assert.equal(detail.status, "paid");
    assert.equal(Number(detail.paid_total), 572);
    assert.equal(Number(detail.tip_total), 20);
    assert.equal(detail.payments[0].method, "online");

    // The webhook for the same payment arrives afterwards: no double counting.
    const raw = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: paymentId, order_id: start.body.providerOrderId, amount: 59200, status: "captured" } } } });
    const hook = await call("/webhooks/razorpay", { method: "POST", raw, headers: { "x-razorpay-signature": sign(WEBHOOK_SECRET, raw) } });
    assert.equal(hook.status, 200);
    const after = (await call(`/orders/${order.id}`, { token: owner })).body.order;
    assert.equal(Number(after.paid_total), 572);
    assert.equal(Number(after.tip_total), 20);
  });

  it("webhook alone settles the bill when the guest's browser never returns", async () => {
    const { table, order } = await seatAndOrder();
    const start = await call(`/public/t/${table.qr_token}/pay`, { method: "POST", body: {} });
    const payload = (sig: string, raw: string) => call("/webhooks/razorpay", { method: "POST", raw, headers: { "x-razorpay-signature": sig } });
    const raw = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: `pay_T${RUN}2`, order_id: start.body.providerOrderId, amount: start.body.amountPaise, status: "captured" } } } });

    assert.equal((await payload(sign("wrong", raw), raw)).status, 401);
    assert.equal((await payload(sign(WEBHOOK_SECRET, raw), raw)).status, 200);
    const detail = (await call(`/orders/${order.id}`, { token: owner })).body.order;
    assert.equal(detail.status, "paid");

    const floor = await call(`/orders/floor?outletId=${outletId}`, { token: owner });
    assert.ok(!floor.body.tables.find((t: any) => t.id === table.id).order_id, "table is free again");
  });

  it("a tampered amount is not accepted as payment", async () => {
    const { order, table } = await seatAndOrder();
    const start = await call(`/public/t/${table.qr_token}/pay`, { method: "POST", body: {} });
    const raw = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: `pay_T${RUN}3`, order_id: start.body.providerOrderId, amount: 100, status: "captured" } } } });
    assert.equal((await call("/webhooks/razorpay", { method: "POST", raw, headers: { "x-razorpay-signature": sign(WEBHOOK_SECRET, raw) } })).status, 200);
    const detail = (await call(`/orders/${order.id}`, { token: owner })).body.order;
    assert.equal(detail.status, "billed");
    assert.equal(Number(detail.paid_total), 0);
    // Clean up: settle at the counter.
    await call(`/orders/${order.id}/payments`, { method: "POST", token: owner, body: { method: "cash", amount: Number(detail.total) } });
  });
});
