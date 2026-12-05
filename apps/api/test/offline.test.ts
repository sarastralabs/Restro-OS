// Offline mode: the desktop counter's own pricing, serving hours and tickets match the server's; the snapshot; and
// the whole round trip with the desktop's real store and sync modules: orders taken offline (KOTs, bills in the
// computer's own invoice series, payments, cancels) upload once, keep what the guest paid, note what's worth a look,
// never print again, pause QR ordering while the counter is offline, and hold day close until they're uploaded.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { computeTotals as serverTotals, priceForChannel as serverChannelPrice } from "@ros/shared";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";
import { billTicket as serverBill, kotTicket as serverKot } from "../src/lib/printing.ts";

const require = createRequire(import.meta.url);
const pricing = require("../../desktop/offline/pricing.cjs");
const escpos = require("../../desktop/offline/escpos.cjs");
const { createStore } = require("../../desktop/offline/store.cjs");
const sync = require("../../desktop/offline/sync.cjs");

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let owner = "";
let spiceId = "";
let kor = "";
let qrToken = "";
let tableId = "";
const SUPER = { tenantId: null, isSuperAdmin: true } as const;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const devices: { id: string; token: string }[] = [];
const dirs: string[] = [];

async function call(path: string, init: { method?: string; token?: string; device?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...(init.device ? { "x-device-token": init.device } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function newComputer(label: string) {
  const code = randomBytes(4).toString("hex").toUpperCase().replace(/[01IOL]/g, "A");
  const setup = `${code.slice(0, 4)}-${code.slice(4)}`;
  await withContext(SUPER, (tx) => tx.query(
    "insert into desktop_devices (tenant_id, outlet_id, label, setup_code_hash, setup_expires_at) values ($1, $2, $3, $4, now() + interval '1 hour')",
    [spiceId, kor, label, sha(setup)]));
  const r = await call("/devices/activate", { method: "POST", body: { code: setup, label } });
  const id = (await withContext(SUPER, (tx) => tx.query("select id from desktop_devices where token_hash = $1", [sha(r.body.deviceToken)]))).rows[0].id;
  const d = { id, token: r.body.deviceToken as string };
  devices.push(d);
  return d;
}

function newStore(now?: () => Date) {
  const dir = mkdtempSync(join(tmpdir(), "restro-offline-"));
  dirs.push(dir);
  return createStore(dir, now ? { now } : {});
}

async function resetOutlet() {
  await withContext(SUPER, async (tx) => {
    await tx.query("delete from orders where outlet_id = $1", [kor]);
    await tx.query("delete from outlet_counters where outlet_id = $1", [kor]);
    await tx.query("delete from business_days where outlet_id = $1", [kor]);
    await tx.query("delete from printers where outlet_id = $1", [kor]);
    await tx.query("delete from desktop_devices where label like 'offline-test-%'");
  });
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const o = (await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } })).body;
  owner = o.token; spiceId = o.user.tenantId;
  kor = (await call("/outlets", { token: owner })).body.outlets.find((x: any) => x.code === "BLR-KOR").id;
  const t = (await call(`/tables?outletId=${kor}`, { token: owner })).body.tables;
  qrToken = t[0].qr_token; tableId = t[1].id;
  await resetOutlet();
});

after(async () => {
  await resetOutlet();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  server.close();
  await pool.end();
});

describe("the desktop's copies match the server", () => {
  it("totals, on 2000 random orders", () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let k = 0; k < 2000; k++) {
      const lines = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => ({
        qty: 1 + Math.floor(rnd() * 5), unitPrice: Math.round(rnd() * 900 * 100) / 100, taxRate: [0, 5, 12, 18, 28][Math.floor(rnd() * 5)],
        addons: rnd() < 0.3 ? [{ price: Math.round(rnd() * 80) }] : [],
      }));
      const pct = rnd() < 0.3 ? Math.round(rnd() * 25) : 0;
      const type = (["dine_in", "takeaway", "delivery"] as const)[Math.floor(rnd() * 3)];
      const sc = rnd() < 0.5 ? 10 : 0;
      assert.deepEqual(pricing.computeTotals(lines, pct, type, sc), serverTotals(lines, pct, type, sc), `case ${k}`);
    }
    for (const ch of ["dine_in", "takeaway", "delivery"] as const) {
      for (const cp of [null, {}, { takeaway: 130 }, { delivery: 140, takeaway: 0 }]) {
        assert.equal(pricing.priceForChannel(120, cp, ch), serverChannelPrice(120, cp as any, ch));
      }
    }
  });

  it("serving hours, against the database's own check", async () => {
    let seed = 5;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const hm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const nowMin = (() => { const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()); return Number(p[0].value) * 60 + Number(p[2].value); })();
    for (let k = 0; k < 200; k++) {
      const from = Math.floor(rnd() * 1440), to = Math.floor(rnd() * 1440);
      if (Math.abs(from - nowMin) <= 1 || Math.abs(to - nowMin) <= 1 || from === to) continue; // not on a minute boundary
      const days = rnd() < 0.5 ? null : [1, 2, 3, 4, 5, 6, 7].filter(() => rnd() < 0.5);
      const cat = { available_from: hm(from), available_to: hm(to), available_days: days };
      const db = (await withContext(SUPER, (tx) => tx.query("select menu_category_open($1::time, $2::time, $3::smallint[], 'Asia/Kolkata') as o", [cat.available_from, cat.available_to, days]))).rows[0].o;
      assert.equal(pricing.categoryOpen(cat, "Asia/Kolkata"), db, `case ${k}: ${JSON.stringify(cat)}`);
    }
    assert.equal(pricing.categoryOpen({ available_from: null }, "Asia/Kolkata"), true);
  });

  it("KOTs and bills, byte for byte", () => {
    const k = { kot_no: "D2-K7", station: "tandoor", created_at: new Date("2026-03-04T14:05:00Z"), order_no: "D2-31", type: "dine_in", table_name: "T4", guests: 3,
      customer_name: "Priya", order_notes: null, by_name: "Offline counter", source: "pos", timezone: "Asia/Kolkata" };
    const lines = [{ qty: 2, name: "Butter Naan", variant_name: null, addons: [], combo: [], notes: "well done" }, { qty: 1, name: "Paneer Tikka", variant_name: "Full", addons: [{ name: "Mint chutney", price: 10 }], combo: [], notes: null }];
    for (const w of [58, 80] as const) {
      assert.ok(escpos.kotTicket(w, k, lines).equals(serverKot(w, k as any, lines as any)), `KOT ${w} mm`);
    }
    const bill = {
      tenant_name: "Spice Garden", outlet_name: "Spice Garden Koramangala", outlet_address: "80 Feet Rd", outlet_gstin: "29ABCDE1234F1Z5", invoice_no: "BLR-KOR/260304/D2-0003",
      order_no: "D2-31", table_name: "T4", type: "dine_in", billed_at: "2026-03-04T15:00:00Z", created_at: "2026-03-04T14:00:00Z", customer_name: null,
      items: [{ status: "new", qty: 2, name: "Butter Naan", unit_price: "60", addons: [], variant_name: null, combo: [] }, { status: "void", qty: 1, name: "Chaas", unit_price: "70", addons: [], variant_name: null, combo: [] },
        { status: "new", qty: 1, name: "Paneer Tikka", unit_price: "280", addons: [{ name: "Mint chutney", price: 10 }], variant_name: "Full", combo: [] }],
      subtotal: "410", discount: "0", discount_pct: "0", service_charge: "41", tax_total: "20.5", round_off: "0.5", total: "472", payments: [{ status: "captured", method: "cash", amount: "472" }], tip_total: "0", status: "paid", feedback_on: false,
    };
    for (const w of [58, 80] as const) {
      assert.ok(escpos.billTicket(w, bill, "Asia/Kolkata").equals(serverBill(w, bill, "Asia/Kolkata")), `bill ${w} mm`);
    }
  });
});

describe("the snapshot", () => {
  it("needs the computer's token; gives the menu, tables, own printers, business day and a series per computer", async () => {
    assert.equal((await call("/offline/snapshot")).status, 401);
    const a = await newComputer("offline-test-a");
    const b = await newComputer("offline-test-b");
    // Printers: one tied to A, one network printer for anyone, one tied to B.
    for (const [name, deviceId] of [["A's", a.id], ["Shared", null], ["B's", b.id]] as const) {
      await call("/printers", { method: "POST", token: owner, body: { outletId: kor, name, connection: deviceId ? "system" : "network", ...(deviceId ? { systemName: "USB", deviceId } : { host: "10.0.0.5" }), stations: ["kitchen"], printsBills: true } });
    }
    const sa = await call("/offline/snapshot", { device: a.token });
    assert.equal(sa.status, 200, JSON.stringify(sa.body));
    const sb = (await call("/offline/snapshot", { device: b.token })).body;
    assert.ok(sa.body.series >= 1 && sb.series >= 1 && sa.body.series !== sb.series, "each computer its own series");
    assert.equal((await call("/offline/snapshot", { device: a.token })).body.series, sa.body.series, "and it keeps it");
    assert.equal(sa.body.outlet.code, "BLR-KOR");
    assert.ok(sa.body.menu.some((c: any) => c.items.some((i: any) => i.name === "Butter Naan")));
    assert.ok(sa.body.tables.length > 0);
    assert.deepEqual(sa.body.printers.map((p: any) => p.name).sort(), ["A's", "Shared"]);
    assert.match(sa.body.businessDay, /^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("the round trip", () => {
  let a: { id: string; token: string };
  let store: ReturnType<typeof createStore>;
  const item = (name: string) => store.snapshot().menu.flatMap((c: any) => c.items).find((i: any) => i.name === name);

  before(async () => {
    a = devices[0];
    store = newStore();
    await sync.refreshSnapshot(base, a.token, store);
  });

  it("takes orders offline: KOTs, a bill in the computer's own series, payments with change, a cancel", async () => {
    const naan = item("Butter Naan"), soda = item("Fresh Lime Soda"), coffee = item("Cold Coffee");
    // A takeaway: sizes and add-ons, sent, billed, paid in cash with change.
    const t = store.createOrder({ type: "takeaway", customerName: "Offline Priya" });
    store.addItem(t.clientId, { itemId: naan.id, qty: 2 });
    store.addItem(t.clientId, { itemId: soda.id, variantId: soda.variants[0].id });
    store.addItem(t.clientId, { itemId: coffee.id, addonIds: [coffee.addons[0].id] });
    store.addItem(t.clientId, { itemId: naan.id, qty: 1 });
    assert.equal(store.orders()[0].items.find((i: any) => i.name === "Butter Naan").qty, 3, "more of the same dish");
    const sent = store.sendToKitchen(t.clientId);
    assert.deepEqual(sent.kots.map((k: any) => k.station).sort(), ["bar", "tandoor"]);
    const billed = store.bill(t.clientId);
    assert.match(billed.invoiceNo, new RegExp(`^BLR-KOR/\\d{6}/D${store.snapshot().series}-0001$`));
    const { change, order } = store.pay(t.clientId, { method: "cash", amount: billed.totals.total + 50 });
    assert.equal(change, 50);
    assert.equal(order.status, "paid");
    // A table order left running, and a cancelled one.
    const d = store.createOrder({ type: "dine_in", tableId, guests: 2 });
    store.addItem(d.clientId, { itemId: naan.id, qty: 1 });
    store.sendToKitchen(d.clientId);
    assert.throws(() => store.setQty(d.clientId, store.orders()[0].items[0].lineId, 0), /Already with the kitchen/);
    const c = store.createOrder({ type: "delivery" });
    store.addItem(c.clientId, { itemId: naan.id, qty: 1 });
    store.cancel(c.clientId, "Customer called off");
    assert.equal(store.pending().length, 3);
  });

  it("uploads them once, keeping what the guest paid, without printing again", async () => {
    const jobsBefore = (await withContext(SUPER, (tx) => tx.query("select count(*)::int as n from print_jobs where outlet_id = $1", [kor]))).rows[0].n;
    const r = await sync.upload(base, a.token, store);
    assert.deepEqual([r.created, r.rejected ?? 0], [3, 0], JSON.stringify(r));
    assert.equal(store.pending().length, 0);
    const paidOrder = store.orders().find((o: any) => o.status === "paid");
    const row = (await withContext(SUPER, (tx) => tx.query("select * from orders where offline_ref = $1", [paidOrder.ref]))).rows[0];
    assert.deepEqual([row.status, row.invoice_no, Number(row.total), Number(row.paid_total), row.source], ["paid", paidOrder.invoiceNo, paidOrder.totals.total, paidOrder.totals.total, "pos"]);
    assert.ok(row.order_no > 0, "the server numbered it");
    const kots = (await withContext(SUPER, (tx) => tx.query("select offline_ref, station from kots where order_id = $1 order by station", [row.id]))).rows;
    assert.deepEqual(kots.map((k) => k.station), ["bar", "tandoor"]);
    assert.ok(kots.every((k) => /^D\d+-K\d+$/.test(k.offline_ref)));
    const pays = (await withContext(SUPER, (tx) => tx.query("select method, amount from payments where order_id = $1", [row.id]))).rows;
    assert.deepEqual(pays.map((p) => [p.method, Number(p.amount)]), [["cash", paidOrder.totals.total]], "only what was due; change isn't money in");
    const jobsAfter = (await withContext(SUPER, (tx) => tx.query("select count(*)::int as n from print_jobs where outlet_id = $1", [kor]))).rows[0].n;
    assert.equal(jobsAfter, jobsBefore, "printed offline already: nothing printed again");
    const open = (await withContext(SUPER, (tx) => tx.query("select status, table_id from orders where offline_device_id = $1 and type = 'dine_in'", [a.id]))).rows[0];
    assert.deepEqual([open.status, open.table_id], ["open", tableId], "a running table order carries on online");
    // The running order carries on online: it can be billed and paid at the counter.
    const online = (await withContext(SUPER, (tx) => tx.query("select id from orders where offline_device_id = $1 and type = 'dine_in'", [a.id]))).rows[0].id;
    const billed = await call(`/orders/${online}/bill`, { method: "POST", token: owner });
    assert.equal(billed.status, 200, JSON.stringify(billed.body));
  });

  it("the same order sent again is recognised, not created twice; an uploaded order is locked here", async () => {
    const paidOrder = store.orders().find((o: any) => o.status === "paid");
    const again = await call("/offline/sync", { method: "POST", device: a.token, body: { orders: [store.toUpload(paidOrder)] } });
    assert.equal(again.body.results[0].status, "duplicate");
    const n = (await withContext(SUPER, (tx) => tx.query("select count(*)::int as n from orders where offline_ref = $1", [paidOrder.ref]))).rows[0].n;
    assert.equal(n, 1);
    const running = store.orders().find((o: any) => o.type === "dine_in");
    assert.throws(() => store.addItem(running.clientId, { itemId: item("Butter Naan").id }), /uploaded/);
  });

  it("notes what's worth a look: a price changed meanwhile, a closed day, a busy table", async () => {
    const s2 = newStore();
    await sync.refreshSnapshot(base, a.token, s2);
    const naan = s2.snapshot().menu.flatMap((c: any) => c.items).find((i: any) => i.name === "Butter Naan");
    const o = s2.createOrder({ type: "dine_in", tableId, guests: 2 });
    s2.addItem(o.clientId, { itemId: naan.id, qty: 1 });
    s2.bill(o.clientId);
    // Meanwhile online: the naan's price changes at this outlet.
    await withContext(SUPER, (tx) => tx.query(
      "insert into outlet_items (tenant_id, outlet_id, item_id, price_override) values ($1, $2, $3, 75) on conflict (outlet_id, item_id) do update set price_override = 75", [spiceId, kor, naan.id]));
    try {
      const r = await sync.upload(base, a.token, s2);
      assert.equal(r.created, 1, JSON.stringify({ r, errors: s2.orders().map((x: any) => x.syncError) }));
      const issues = (await withContext(SUPER, (tx) => tx.query("select offline_issues from orders where offline_ref = $1 and offline_device_id = $2", [o.ref, a.id]))).rows[0].offline_issues;
      assert.ok(issues.some((i: string) => /Butter Naan was ₹60 offline; the menu says ₹75 now/.test(i)), JSON.stringify(issues));
      assert.ok(issues.some((i: string) => /also had order #\d+ running, so this offline order was saved without the table/.test(i)), "the running order from before is on that table");
      const moved = (await withContext(SUPER, (tx) => tx.query("select table_id, customer_name from orders where offline_ref = $1 and offline_device_id = $2", [o.ref, a.id]))).rows[0];
      assert.equal(moved.table_id, null);
      assert.match(moved.customer_name, /^Table .+ \(offline\)$/);
      const kept = (await withContext(SUPER, (tx) => tx.query("select total from orders where offline_ref = $1 and offline_device_id = $2", [o.ref, a.id]))).rows[0];
      assert.equal(Number(kept.total), o.totals.total, "the printed bill stands");
    } finally {
      await withContext(SUPER, (tx) => tx.query("update outlet_items set price_override = null where outlet_id = $1 and item_id = $2", [kor, naan.id]));
    }
  });

  it("refuses a broken order without stopping the others", async () => {
    const s3 = newStore();
    await sync.refreshSnapshot(base, a.token, s3);
    const naan = s3.snapshot().menu.flatMap((c: any) => c.items).find((i: any) => i.name === "Butter Naan");
    const good = s3.createOrder({ type: "takeaway" });
    s3.addItem(good.clientId, { itemId: naan.id });
    const bad = s3.createOrder({ type: "takeaway" });
    s3.addItem(bad.clientId, { itemId: naan.id });
    s3.bill(bad.clientId);
    s3.pay(bad.clientId, { method: "card", amount: s3.orders()[0].totals.total });
    const tampered = { ...s3.toUpload(s3.orders()[0]), payments: [{ method: "card", amount: 1, tip: 0, createdAt: new Date().toISOString() }] };
    const r = await call("/offline/sync", { method: "POST", device: a.token, body: { orders: [tampered, s3.toUpload(s3.orders()[1])] } });
    assert.deepEqual(r.body.results.map((x: any) => x.status), ["rejected", "created"]);
    assert.match(r.body.results[0].error, /payments must add up/);
  });
});

describe("two computers offline the same day", () => {
  it("never give the same invoice number", async () => {
    const b = devices[1];
    const sa = newStore(); const sb = newStore();
    await sync.refreshSnapshot(base, devices[0].token, sa);
    await sync.refreshSnapshot(base, b.token, sb);
    const pick = (s: any) => s.snapshot().menu.flatMap((c: any) => c.items).find((i: any) => i.name === "Butter Naan").id;
    const invoices: string[] = [];
    for (const s of [sa, sb, sa, sb]) {
      const o = s.createOrder({ type: "takeaway" });
      s.addItem(o.clientId, { itemId: pick(s) });
      invoices.push(s.bill(o.clientId).invoiceNo);
    }
    assert.equal(new Set(invoices).size, 4, invoices.join(", "));
    await sync.upload(base, devices[0].token, sa);
    await sync.upload(base, b.token, sb);
    const dupes = (await withContext(SUPER, (tx) => tx.query("select invoice_no, count(*) from orders where outlet_id = $1 and invoice_no is not null group by 1 having count(*) > 1", [kor]))).rows;
    assert.deepEqual(dupes, [], "no invoice number twice at the outlet, offline or online");
  });
});

describe("a computer set up again", () => {
  it("starts its new series at 0001: each series runs in order without gaps", async () => {
    const st = newStore();
    await sync.refreshSnapshot(base, devices[0].token, st);
    const naan = () => st.snapshot().menu.flatMap((c: any) => c.items).find((i: any) => i.name === "Butter Naan").id;
    const first = st.createOrder({ type: "takeaway" });
    st.addItem(first.clientId, { itemId: naan() });
    const before = st.bill(first.clientId).invoiceNo;
    // The same computer, removed and set up again: a new registration, so a new series, with the same files.
    const again = await newComputer("offline-test-again");
    await sync.refreshSnapshot(base, again.token, st);
    const o = st.createOrder({ type: "takeaway" });
    st.addItem(o.clientId, { itemId: naan() });
    const after = st.bill(o.clientId).invoiceNo;
    assert.notEqual(before.match(/\/D(\d+)-/)[1], after.match(/\/D(\d+)-/)[1], "a new series");
    assert.match(after, /-0001$/, `new series starts at 0001: ${after}`);
    assert.match(o.ref, /^D\d+-1$/);
  });
});

describe("while a counter is offline", () => {
  it("guests can't order or pay from the QR page; it's back when the counter is", async () => {
    // The outlet's computers were working an hour ago and none answers now.
    await withContext(SUPER, (tx) => tx.query("update desktop_devices set agent_seen_at = now() - interval '1 hour' where outlet_id = $1", [kor]));
    const page = (await call(`/public/t/${qrToken}`)).body;
    assert.equal(page.paused, true);
    const menu = page.menu.flatMap((c: any) => c.items);
    const order = await call(`/public/t/${qrToken}/orders`, { method: "POST", body: { items: [{ itemId: menu.find((i: any) => i.name === "Butter Naan").id, qty: 1 }] } });
    assert.equal(order.status, 409);
    assert.equal(order.body.code, "counters_offline");
    assert.equal((await call(`/public/t/${qrToken}/pay`, { method: "POST", body: { tip: 0 } })).body.code, "counters_offline");
    // A computer answers again.
    await call("/offline/status", { method: "POST", device: devices[0].token, body: { pending: 0 } });
    assert.equal((await call(`/public/t/${qrToken}`)).body.paused, false);
  });

  it("day close waits for offline orders not uploaded yet", async () => {
    await call("/offline/status", { method: "POST", device: devices[1].token, body: { pending: 2 } });
    const cur = (await call(`/day/current?outletId=${kor}`, { token: owner })).body;
    assert.equal(cur.offlinePending[0].pending, 2);
    // Settle everything so only the offline orders stand in the way.
    await withContext(SUPER, (tx) => tx.query("update orders set status = 'cancelled' where outlet_id = $1 and status in ('open', 'billed')", [kor]));
    const r = await call("/day/close", { method: "POST", token: owner, body: { outletId: kor, counted: { cash: 0 }, notes: "test" } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "offline_pending");
    assert.match(r.body.error, /offline-test-b has 2 offline orders not uploaded yet/);
    await call("/offline/status", { method: "POST", device: devices[1].token, body: { pending: 0 } });
    assert.notEqual((await call("/day/close", { method: "POST", token: owner, body: { outletId: kor, counted: { cash: 0 }, notes: "test" } })).body.code, "offline_pending");
  });

  it("a removed computer can't fetch or upload", async () => {
    const c = await newComputer("offline-test-removed");
    await call(`/devices/${c.id}`, { method: "DELETE", token: owner });
    assert.equal((await call("/offline/snapshot", { device: c.token })).status, 401);
    assert.equal((await call("/offline/sync", { method: "POST", device: c.token, body: { orders: [{}] } })).status, 401);
  });
});
