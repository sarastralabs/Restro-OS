// Thermal printing: ESC/POS tickets, printers per station, the print queue, the desktop print agent's API, and the
// agent itself (apps/desktop/printing.cjs) against a fake network printer. Needs a migrated + seeded database.
// Works on the Koramangala outlet only and resets its orders, days, printers and test computers before and after.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type AddressInfo, type Server as NetServer } from "node:net";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";
import { EscPos, toAscii, wrap } from "../src/lib/escpos.ts";

const require = createRequire(import.meta.url);
const agent = require("../../desktop/printing.cjs") as {
  startPrintAgent: (o: any) => { stop(): void };
  sendNetwork: (host: string, port: number, data: Buffer, timeoutMs?: number) => Promise<void>;
};

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let owner = "";
let manager = "";
let managerId = "";
let counter = "";
let urban = "";
let spiceId = "";
let outletId = "";
let indiranagarId = "";
const dish: Record<string, string> = {};
// Two desktop computers at Koramangala, one at Indiranagar.
const dev = { a: { id: "", token: "" }, b: { id: "", token: "" }, other: { id: "", token: "" } };
const printer = { kitchen: "", bar: "", bills: "", usb: "" };

const SUPER = { tenantId: null, isSuperAdmin: true } as const;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function call(path: string, init: { method?: string; token?: string; device?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      ...(init.device ? { "x-device-token": init.device } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function login(email: string, password: string, tenantSlug: string) {
  const r = await call("/auth/login", { method: "POST", body: { email, password, tenantSlug } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { token: string; user: { id: string; tenantId: string } };
}

/** Registers and activates a desktop computer for an outlet, as the dashboard and installer would. */
async function newComputer(forOutlet: string, label: string) {
  const code = randomBytes(4).toString("hex").toUpperCase().replace(/[01IOL]/g, "A");
  const setup = `${code.slice(0, 4)}-${code.slice(4)}`;
  await withContext(SUPER, (tx) => tx.query(
    `insert into desktop_devices (tenant_id, outlet_id, label, setup_code_hash, setup_expires_at)
     select tenant_id, id, $2, $3, now() + interval '1 hour' from outlets where id = $1`,
    [forOutlet, label, sha(setup)],
  ));
  const r = await call("/devices/activate", { method: "POST", body: { code: setup, label } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const id = (await withContext(SUPER, (tx) => tx.query("select id from desktop_devices where token_hash = $1", [sha(r.body.deviceToken)]))).rows[0].id;
  return { id, token: r.body.deviceToken as string };
}

async function resetOutlet() {
  await withContext(SUPER, async (tx) => {
    await tx.query("delete from orders where outlet_id = $1", [outletId]);
    await tx.query("delete from outlet_counters where outlet_id = $1", [outletId]);
    await tx.query("delete from business_days where outlet_id = $1", [outletId]);
    await tx.query("delete from printers where outlet_id = any($1::uuid[])", [[outletId, indiranagarId]]);
    await tx.query("delete from desktop_devices where label like 'print-test-%'");
  });
}

const jobs = () => withContext(SUPER, async (tx) =>
  (await tx.query("select id, printer_id, kind, title, status, error, attempts, claimed_by, data from print_jobs where outlet_id = $1 order by created_at", [outletId])).rows);

const text = (data: Buffer) => data.toString("latin1");

async function order(items: { name: string; qty?: number }[], type = "takeaway") {
  const r = await call("/orders", { method: "POST", token: owner, body: { outletId, type, items: items.map((i) => ({ itemId: dish[i.name], qty: i.qty ?? 1 })) } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.order;
}

/** Marks every job done, so each test starts with an empty queue. */
const clearQueue = () => withContext(SUPER, (tx) => tx.query("update print_jobs set status = 'done' where outlet_id = $1 and status <> 'done'", [outletId]));

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const o = await login("owner@spicegarden.test", "Owner!2026", "sg883456");
  owner = o.token;
  spiceId = o.user.tenantId;
  const m = await login("manager@spicegarden.test", "Manager!2026", "sg883456");
  manager = m.token;
  managerId = m.user.id;
  urban = (await login("owner@urbanbites.test", "Owner!2026", "ub894210")).token;
  const outlets = (await call("/outlets", { token: owner })).body.outlets;
  outletId = outlets.find((x: any) => x.code === "BLR-KOR").id;
  indiranagarId = outlets.find((x: any) => x.code === "BLR-IND").id;
  const menu = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
  for (const n of ["Butter Naan", "Masala Chaas", "Dal Makhani"]) {
    dish[n] = menu.find((i: any) => i.name === n)?.id;
    assert.ok(dish[n], `seeded ${n}`);
  }
  await withContext(SUPER, (tx) => tx.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3) on conflict do nothing", [spiceId, managerId, outletId]));
  await resetOutlet();
  dev.a = await newComputer(outletId, "print-test-counter");
  dev.b = await newComputer(outletId, "print-test-kitchen");
  dev.other = await newComputer(indiranagarId, "print-test-elsewhere");
  const pin = await call("/auth/pin-login", { method: "POST", body: { device: "desktop", tenantSlug: "SG883456", pin: "6666", deviceToken: dev.a.token } });
  assert.equal(pin.status, 200, JSON.stringify(pin.body));
  counter = pin.body.token;
});

after(async () => {
  await resetOutlet();
  await withContext(SUPER, (tx) => tx.query("delete from user_outlets where user_id = $1 and outlet_id = $2", [managerId, outletId]));
  server.close();
  await pool.end();
});

describe("ESC/POS tickets", () => {
  it("reduces text to what a thermal printer prints, and wraps to the paper", () => {
    assert.equal(toAscii("₹120 · Café “Special” – naan"), "Rs.120 ? Cafe \"Special\" - naan");
    assert.deepEqual(wrap("Paneer Butter Masala with extra gravy", 16), ["Paneer Butter", "Masala with", "extra gravy"]);
    assert.deepEqual(wrap("   + Extra mint chutney on the side", 20), ["   + Extra mint", "   chutney on the", "   side"], "an indent stays on wrapped lines");
    const bytes = new EscPos(58).text("Hello").pair("Total", "Rs.100.00").cut().build();
    assert.deepEqual([...bytes.subarray(0, 2)], [0x1b, 0x40], "starts by resetting the printer");
    assert.deepEqual([...bytes.subarray(-4)], [0x1d, 0x56, 0x42, 0x00], "ends with a cut");
    assert.ok(text(bytes).includes("Total" + " ".repeat(32 - 5 - 9) + "Rs.100.00"), "a pair fills the 32 columns of 58 mm paper");
  });
});

describe("printers", () => {
  it("owners and managers set up printers; counter staff cannot", async () => {
    const kitchen = await call("/printers", { method: "POST", token: manager, body: { outletId, name: "Kitchen", connection: "network", host: "192.168.1.50", stations: ["kitchen", "tandoor"] } });
    assert.equal(kitchen.status, 201, JSON.stringify(kitchen.body));
    printer.kitchen = kitchen.body.printer.id;
    const bar = await call("/printers", { method: "POST", token: owner, body: { outletId, name: "Bar", connection: "network", host: "192.168.1.51", stations: ["bar"], paperWidth: 58, copies: 2 } });
    assert.equal(bar.status, 201, JSON.stringify(bar.body));
    printer.bar = bar.body.printer.id;
    const bills = await call("/printers", { method: "POST", token: owner, body: { outletId, name: "Billing", connection: "system", systemName: "EPSON TM-T82", deviceId: dev.a.id, printsBills: true } });
    assert.equal(bills.status, 201, JSON.stringify(bills.body));
    printer.bills = bills.body.printer.id;

    assert.equal((await call("/printers", { method: "POST", token: counter, body: { outletId, name: "X", connection: "network", host: "10.0.0.9", stations: ["bar"] } })).status, 403);
    assert.equal((await call(`/printers?outletId=${outletId}`, { token: counter })).status, 403);
  });

  it("refuses printers that cannot work", async () => {
    const bad = async (body: object) => (await call("/printers", { method: "POST", token: owner, body: { outletId, name: "Bad", ...body } })).status;
    assert.equal(await bad({ connection: "network", stations: ["bar"] }), 400, "a network printer needs an address");
    assert.equal(await bad({ connection: "network", host: "bad host!", stations: ["bar"] }), 400);
    assert.equal(await bad({ connection: "system", systemName: "USB", stations: ["bar"] }), 400, "a USB printer needs its computer");
    assert.equal(await bad({ connection: "system", systemName: "USB", deviceId: dev.other.id, stations: ["bar"] }), 400, "the computer must be at this outlet");
    assert.equal(await bad({ connection: "network", host: "10.0.0.9" }), 400, "it must print something");
    assert.equal(await bad({ connection: "network", host: "10.0.0.9", stations: ["Bar Counter"] }), 400);
  });

  it("lists the outlet's printers, computers (with installed printers) and stations", async () => {
    assert.equal((await call("/print/agent/hello", { method: "POST", device: dev.a.token, body: { systemPrinters: ["EPSON TM-T82", "Microsoft Print to PDF"] } })).status, 200);
    const r = await call(`/printers?outletId=${outletId}`, { token: owner });
    assert.equal(r.status, 200);
    assert.equal(r.body.printers.length, 3);
    const a = r.body.computers.find((c: any) => c.id === dev.a.id);
    assert.deepEqual(a.system_printers, ["EPSON TM-T82", "Microsoft Print to PDF"]);
    assert.ok(a.agent_seen_at, "the computer's print agent was seen");
    assert.ok(!r.body.computers.some((c: any) => c.id === dev.other.id), "only this outlet's computers");
    for (const s of ["kitchen", "tandoor", "bar"]) assert.ok(r.body.stations.includes(s), `station ${s} offered`);
  });
});

describe("what prints where", () => {
  it("each KOT prints on its station's printer, in that printer's paper width and copies", async () => {
    await clearQueue();
    const o = await order([{ name: "Butter Naan", qty: 2 }, { name: "Masala Chaas" }]);
    const q = (await jobs()).filter((j) => j.status === "pending");
    assert.equal(q.length, 2, "one KOT for tandoor, one for bar");
    const naan = q.find((j) => j.printer_id === printer.kitchen)!;
    const chaas = q.find((j) => j.printer_id === printer.bar)!;
    assert.equal(naan.kind, "kot");
    assert.match(text(naan.data), /KOT \d+/);
    assert.match(text(naan.data), /TANDOOR/);
    assert.match(text(naan.data), /2 x Butter Naan/);
    assert.ok(!text(naan.data).includes("Masala Chaas"), "the bar's dish is not on the tandoor KOT");
    const chaasText = text(chaas.data);
    assert.equal(chaasText.split("1 x Masala Chaas").length - 1, 2, "two copies on the bar printer");
    assert.ok(o.order_no);
  });

  it("a station with no printer prints nothing (the KOT still goes to the kitchen screen)", async () => {
    await clearQueue();
    await call(`/printers/${printer.kitchen}`, { method: "PUT", token: owner, body: { name: "Kitchen", connection: "network", host: "192.168.1.50", stations: ["tandoor"] } });
    await order([{ name: "Dal Makhani" }]);
    assert.equal((await jobs()).filter((j) => j.status === "pending").length, 0);
    await call(`/printers/${printer.kitchen}`, { method: "PUT", token: owner, body: { name: "Kitchen", connection: "network", host: "192.168.1.50", stations: ["kitchen", "tandoor"] } });
  });

  it("a switched-off printer prints nothing", async () => {
    await clearQueue();
    await call(`/printers/${printer.bar}`, { method: "PUT", token: owner, body: { name: "Bar", connection: "network", host: "192.168.1.51", stations: ["bar"], isActive: false } });
    await order([{ name: "Masala Chaas" }]);
    assert.equal((await jobs()).filter((j) => j.status === "pending").length, 0);
    await call(`/printers/${printer.bar}`, { method: "PUT", token: owner, body: { name: "Bar", connection: "network", host: "192.168.1.51", stations: ["bar"], paperWidth: 58, copies: 2 } });
  });

  it("billing prints the GST bill; printing it again is marked DUPLICATE", async () => {
    await clearQueue();
    const o = await order([{ name: "Butter Naan", qty: 3 }]);
    const billed = await call(`/orders/${o.id}/bill`, { method: "POST", token: counter });
    assert.equal(billed.status, 200, JSON.stringify(billed.body));
    const bill = (await jobs()).find((j) => j.kind === "bill" && j.status === "pending")!;
    assert.equal(bill.printer_id, printer.bills);
    const t = text(bill.data);
    assert.match(t, /TAX INVOICE/);
    assert.ok(t.includes(billed.body.order.invoice_no), "invoice number");
    assert.match(t, /3 Butter Naan/);
    assert.match(t, /CGST/);
    assert.ok(t.includes(`Rs.${Number(billed.body.order.total).toFixed(2)}`), "total");
    assert.ok(!t.includes("DUPLICATE"));

    const again = await call(`/print/orders/${o.id}/bill`, { method: "POST", token: counter });
    assert.equal(again.status, 201, JSON.stringify(again.body));
    const dup = (await jobs()).filter((j) => j.kind === "bill").at(-1)!;
    assert.match(text(dup.data), /DUPLICATE/);

    const open = await order([{ name: "Butter Naan" }]);
    assert.equal((await call(`/print/orders/${open.id}/bill`, { method: "POST", token: counter })).status, 409, "no reprint before the bill exists");
  });

  it("a KOT can be reprinted, marked REPRINT", async () => {
    await clearQueue();
    const o = await order([{ name: "Butter Naan" }]);
    const kotId = o.items[0].kot_id;
    const r = await call(`/print/kots/${kotId}`, { method: "POST", token: counter });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const q = (await jobs()).filter((j) => j.status === "pending");
    assert.equal(q.length, 2);
    assert.match(text(q[1].data), /REPRINT/);
    assert.ok(!text(q[0].data).includes("REPRINT"));
  });

  it("voiding a dish the kitchen has, or cancelling the order, prints a VOID slip for the kitchen", async () => {
    await clearQueue();
    const o = await order([{ name: "Butter Naan", qty: 2 }, { name: "Masala Chaas" }]);
    await clearQueue();
    const naanLine = o.items.find((i: any) => i.name === "Butter Naan");
    assert.equal((await call(`/orders/${o.id}/items/${naanLine.id}/void`, { method: "POST", token: owner, body: { reason: "guest changed mind" } })).status, 200);
    let q = (await jobs()).filter((j) => j.status === "pending");
    assert.equal(q.length, 1);
    assert.equal(q[0].kind, "void");
    assert.equal(q[0].printer_id, printer.kitchen);
    assert.match(text(q[0].data), /\*\*\* VOID \*\*\*/);
    assert.match(text(q[0].data), /CANCEL 2 x Butter Naan/);
    assert.match(text(q[0].data), /guest changed mind/);

    await clearQueue();
    assert.equal((await call(`/orders/${o.id}/cancel`, { method: "POST", token: owner, body: { reason: "table left" } })).status, 200);
    q = (await jobs()).filter((j) => j.status === "pending");
    assert.equal(q.length, 1, "only the chaas was still in the kitchen");
    assert.equal(q[0].printer_id, printer.bar);
    assert.match(text(q[0].data), /CANCEL 1 x Masala Chaas/);
  });

  it("a test page prints from the dashboard or the counter", async () => {
    await clearQueue();
    assert.equal((await call(`/printers/${printer.bar}/test`, { method: "POST", token: counter })).status, 201);
    const q = (await jobs()).filter((j) => j.status === "pending");
    assert.equal(q[0].kind, "test");
    assert.match(text(q[0].data), /Test print/);
  });
});

describe("the print agent's queue", () => {
  it("each computer gets only the jobs for printers it drives, and each job only once", async () => {
    await clearQueue();
    const o = await order([{ name: "Butter Naan" }]);
    await call(`/orders/${o.id}/bill`, { method: "POST", token: counter });
    // Kitchen KOT (network, any computer) + bill (USB printer on computer A).
    const b = await call("/print/agent/claim", { method: "POST", device: dev.b.token });
    assert.equal(b.status, 200);
    assert.deepEqual(b.body.jobs.map((j: any) => j.kind), ["kot"], "computer B can't reach A's USB printer");
    assert.equal(b.body.jobs[0].printer.connection, "network");
    assert.equal(b.body.jobs[0].printer.host, "192.168.1.50");
    assert.ok(Buffer.from(b.body.jobs[0].data, "base64").toString("latin1").includes("Butter Naan"));
    const a = await call("/print/agent/claim", { method: "POST", device: dev.a.token });
    assert.deepEqual(a.body.jobs.map((j: any) => j.kind), ["bill"], "the KOT was already taken by B");
    assert.equal(a.body.jobs[0].printer.systemName, "EPSON TM-T82");
    const other = await call("/print/agent/claim", { method: "POST", device: dev.other.token });
    assert.deepEqual(other.body.jobs, [], "another outlet's computer gets nothing");

    // Results: only the computer that took the job may report it.
    assert.equal((await call(`/print/agent/jobs/${b.body.jobs[0].id}/result`, { method: "POST", device: dev.a.token, body: { ok: true } })).status, 409);
    assert.equal((await call(`/print/agent/jobs/${b.body.jobs[0].id}/result`, { method: "POST", device: dev.b.token, body: { ok: true } })).status, 200);
    assert.equal((await call(`/print/agent/jobs/${a.body.jobs[0].id}/result`, { method: "POST", device: dev.a.token, body: { ok: false, error: "Printer not found on this computer: EPSON TM-T82" } })).status, 200);
    const done = await jobs();
    assert.equal(done.find((j) => j.id === b.body.jobs[0].id)!.status, "done");
    assert.equal(done.find((j) => j.id === a.body.jobs[0].id)!.status, "failed");
  });

  it("failed prints show at the counter, and can be retried or dismissed", async () => {
    const s = await call(`/print/status?outletId=${outletId}`, { token: counter });
    assert.equal(s.status, 200);
    assert.equal(s.body.billPrinter, true);
    const failed = s.body.problems.find((p: any) => p.status === "failed");
    assert.ok(failed, "the failed bill is listed");
    assert.match(failed.error, /Printer not found/);
    assert.equal(failed.printer_name, "Billing");

    assert.equal((await call(`/print/jobs/${failed.id}/retry`, { method: "POST", token: counter })).status, 200);
    const again = await call("/print/agent/claim", { method: "POST", device: dev.a.token });
    assert.deepEqual(again.body.jobs.map((j: any) => j.id), [failed.id], "a retried job is handed out again");
    await call(`/print/agent/jobs/${failed.id}/result`, { method: "POST", device: dev.a.token, body: { ok: false, error: "paper out" } });
    assert.equal((await call(`/print/jobs/${failed.id}/dismiss`, { method: "POST", token: counter })).status, 200);
    const after = await call(`/print/status?outletId=${outletId}`, { token: counter });
    assert.ok(!after.body.problems.some((p: any) => p.id === failed.id), "dismissed");
  });

  it("a job a computer took but never answered for is handed out again, up to 3 tries; stale jobs are not printed late", async () => {
    await clearQueue();
    await order([{ name: "Butter Naan" }]);
    const first = (await call("/print/agent/claim", { method: "POST", device: dev.a.token })).body.jobs[0];
    assert.ok(first);
    assert.deepEqual((await call("/print/agent/claim", { method: "POST", device: dev.b.token })).body.jobs, [], "not while A may still be printing");
    await withContext(SUPER, (tx) => tx.query("update print_jobs set claimed_at = now() - interval '2 minutes' where id = $1", [first.id]));
    const second = (await call("/print/agent/claim", { method: "POST", device: dev.b.token })).body.jobs[0];
    assert.equal(second?.id, first.id, "B takes over after a minute without an answer");
    await withContext(SUPER, (tx) => tx.query("update print_jobs set claimed_at = now() - interval '2 minutes', attempts = 3 where id = $1", [first.id]));
    assert.deepEqual((await call("/print/agent/claim", { method: "POST", device: dev.b.token })).body.jobs, []);
    let j = (await jobs()).find((x) => x.id === first.id)!;
    assert.equal(j.status, "failed");
    assert.match(j.error, /stopped answering/);

    await order([{ name: "Butter Naan" }]);
    const waiting = (await jobs()).find((x) => x.status === "pending")!;
    await withContext(SUPER, (tx) => tx.query("update print_jobs set created_at = now() - interval '31 minutes' where id = $1", [waiting.id]));
    assert.deepEqual((await call("/print/agent/claim", { method: "POST", device: dev.a.token })).body.jobs, [], "a 31-minute-old KOT is not printed late");
    j = (await jobs()).find((x) => x.id === waiting.id)!;
    assert.equal(j.status, "failed");
    assert.match(j.error, /30 minutes/);
  });

  it("a removed computer can't take jobs", async () => {
    const tmp = await newComputer(outletId, "print-test-removed");
    assert.equal((await call(`/devices/${tmp.id}`, { method: "DELETE", token: owner })).status, 200);
    assert.equal((await call("/print/agent/claim", { method: "POST", device: tmp.token })).status, 401);
    assert.equal((await call("/print/agent/claim", { method: "POST", device: "x".repeat(43) })).status, 401);
    assert.equal((await call("/print/agent/claim", { method: "POST" })).status, 401);
  });

  it("another restaurant can't see or touch this outlet's printers and prints", async () => {
    assert.equal((await call(`/printers?outletId=${outletId}`, { token: urban })).status, 403);
    assert.equal((await call(`/printers/${printer.bar}/test`, { method: "POST", token: urban })).status, 404);
    assert.equal((await call(`/printers/${printer.bar}`, { method: "DELETE", token: urban })).status, 404);
    const kot = (await withContext(SUPER, (tx) => tx.query("select id from kots where outlet_id = $1 limit 1", [outletId]))).rows[0].id;
    assert.equal((await call(`/print/kots/${kot}`, { method: "POST", token: urban })).status, 404);
  });
});

describe("the desktop print agent", () => {
  let fake: NetServer;
  let received: Buffer[] = [];

  before(async () => {
    fake = createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on("data", (c) => chunks.push(c));
      socket.on("end", () => {
        received.push(Buffer.concat(chunks));
        socket.end();
      });
    });
    await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  });
  after(() => fake.close());

  it("prints a KOT on a network printer end to end, and reports a printer it can't reach", async () => {
    await clearQueue();
    const port = (fake.address() as AddressInfo).port;
    // Point the kitchen printer at the fake printer; the bar at a port nothing listens on.
    await call(`/printers/${printer.kitchen}`, { method: "PUT", token: owner, body: { name: "Kitchen", connection: "network", host: "127.0.0.1", port, stations: ["kitchen", "tandoor"] } });
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const deadPort = (closed.address() as AddressInfo).port;
    closed.close();
    await call(`/printers/${printer.bar}`, { method: "PUT", token: owner, body: { name: "Bar", connection: "network", host: "127.0.0.1", port: deadPort, stations: ["bar"] } });
    received = [];
    const earlier = new Set((await jobs()).map((j) => j.id));
    await order([{ name: "Butter Naan", qty: 4 }, { name: "Masala Chaas" }]);
    const fresh = async () => (await jobs()).filter((j) => !earlier.has(j.id));

    const quiet = { warn: () => {}, log: () => {} };
    const run = agent.startPrintAgent({
      apiUrl: base, getDeviceToken: () => dev.b.token, listSystemPrinters: async () => ["Test USB"], log: quiet, pollMs: 100,
      sendOpts: { timeoutMs: 2000, retryDelayMs: 50 },
    });
    try {
      for (let i = 0; i < 100; i++) {
        const q = await fresh();
        if (q.filter((j) => j.status === "done" || j.status === "failed").length >= 2 && !q.some((j) => j.status === "pending" || j.status === "printing")) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      run.stop();
    }
    const q = await fresh();
    assert.equal(q.length, 2);
    const kot = q.find((j) => j.printer_id === printer.kitchen)!;
    const bar = q.find((j) => j.printer_id === printer.bar)!;
    assert.equal(kot.status, "done", kot.error);
    assert.equal(received.length, 1);
    assert.ok(received[0].equals(kot.data), "the printer received exactly the ticket's bytes");
    assert.match(received[0].toString("latin1"), /4 x Butter Naan/);
    assert.equal(bar.status, "failed");
    assert.match(bar.error, /Can't reach the printer at 127\.0\.0\.1/);
    const seen = (await withContext(SUPER, (tx) => tx.query("select system_printers from desktop_devices where id = $1", [dev.b.id]))).rows[0];
    assert.deepEqual(seen.system_printers, ["Test USB"], "the agent reported this computer's printers");
  });
});
