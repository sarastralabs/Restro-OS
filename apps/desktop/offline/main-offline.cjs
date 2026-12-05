// Offline mode in the desktop app's main process.
// - Keeps the outlet snapshot fresh while online (on start, then every 5 minutes).
// - Checks the server every 5 seconds. Two misses in a row (or the page failing to load) and the window switches to
//   the offline counter, if this computer has a snapshot.
// - Back online: closed orders (paid or cancelled) upload at once; open ones when the cashier taps "Return to
//   Restro OS", so an order being typed is never locked from under them.
// - Prints KOTs and bills on this computer's printers (same layouts as online).
const path = require("node:path");
const { createStore } = require("./store.cjs");
const sync = require("./sync.cjs");
const { kotTicket, billTicket } = require("./escpos.cjs");
const { sendJob } = require("../printing.cjs");

const PAGE = path.join(__dirname, "..", "offline-counter.html");
const CHECK_MS = 5000;
const SNAPSHOT_MS = 5 * 60 * 1000;

function setupOffline({ app, ipcMain, safeStorage, getWindow, apiUrl, loadDevice, onlineStart, log = console }) {
  const enc = safeStorage.isEncryptionAvailable();
  const store = createStore(path.join(app.getPath("userData"), "offline"), {
    seal: (s) => (enc ? safeStorage.encryptString(s) : Buffer.from(s, "utf8")),
    open: (b) => (enc ? safeStorage.decryptString(b) : b.toString("utf8")),
  });
  const workDir = path.join(app.getPath("userData"), "print");
  let mode = "online";
  let reachable = true;
  let misses = 0;
  let lastSnapshot = 0;
  let uploading = false;
  let lastUpload = null;

  const token = () => loadDevice()?.deviceToken ?? null;
  const isOfflinePage = (url) => {
    try {
      return url.startsWith("file:") && path.resolve(decodeURIComponent(new URL(url).pathname).replace(/^\/([A-Za-z]:)/, "$1")) === path.resolve(PAGE);
    } catch {
      return false;
    }
  };
  const status = () => ({
    mode, reachable, pending: store.pending().length, lastUpload,
    snapshotAt: store.snapshot()?.fetchedAt ?? null, uploading,
  });
  const notify = () => {
    const w = getWindow();
    if (w && !w.isDestroyed() && isOfflinePage(w.webContents.getURL())) w.webContents.send("offline:status", status());
  };

  async function refresh() {
    if (!token()) return;
    try {
      await sync.refreshSnapshot(apiUrl, token(), store);
      lastSnapshot = Date.now();
    } catch (e) {
      log.warn?.(`[offline] snapshot: ${e.message}`);
    }
  }

  /** Uploads orders still on this computer. `closedOnly`: paid and cancelled ones, leaving running orders here. */
  async function upload({ closedOnly = false } = {}) {
    if (uploading || !token() || !store.pending().length) return lastUpload;
    uploading = true;
    notify();
    try {
      // closedOnly: running orders stay on this computer for this round (read fresh each time, never a frozen list).
      const held = (o) => closedOnly && (o.status === "open" || o.status === "billed");
      const subset = { ...store, pending: () => store.pending().filter((o) => !held(o)) };
      lastUpload = { ...(await sync.upload(apiUrl, token(), subset)), at: new Date().toISOString() };
      // Day close relies on this: report every order still here, including running ones held back.
      await sync.reportStatus(apiUrl, token(), store).catch(() => {});
    } catch (e) {
      lastUpload = { error: e.message, at: new Date().toISOString() };
    } finally {
      uploading = false;
      notify();
    }
    return lastUpload;
  }

  function goOffline() {
    const w = getWindow();
    if (!w || w.isDestroyed() || !store.hasSnapshot() || !token()) return false;
    mode = "offline";
    w.loadFile(PAGE);
    return true;
  }

  async function check() {
    const ok = await sync.reachable(apiUrl);
    reachable = ok;
    if (ok) {
      misses = 0;
      if (mode === "online") {
        if (Date.now() - lastSnapshot > SNAPSHOT_MS) await refresh();
        if (store.pending().length) await upload();
        sync.reportStatus(apiUrl, token(), store).catch(() => {});
      } else {
        await upload({ closedOnly: true });
      }
    } else {
      misses += 1;
      if (mode === "online" && misses >= 2) goOffline();
    }
    notify();
  }

  // Printing ---------------------------------------------------------------------------------------

  const printersFor = (target) => (store.snapshot()?.printers ?? []).filter((p) => (target.station ? p.stations.includes(target.station) : p.printsBills));
  async function print(target, render) {
    const printers = printersFor(target);
    if (!printers.length) return { printed: 0, errors: [] };
    const errors = [];
    for (const p of printers) {
      const one = render(p.paperWidth);
      const data = Buffer.concat(Array.from({ length: p.copies || 1 }, () => one)).toString("base64");
      try {
        await sendJob({ data, printer: { connection: p.connection, host: p.host, port: p.port, systemName: p.systemName } }, { workDir, timeoutMs: 4000, retryDelayMs: 1000 });
      } catch (e) {
        errors.push(`${p.name}: ${e.message}`);
      }
    }
    return { printed: printers.length - errors.length, errors };
  }
  const lineOf = (i) => ({ qty: i.qty, name: i.name, variant_name: i.variantName, addons: i.addons, combo: [], notes: i.notes });
  async function printKots(order, kots) {
    const s = store.snapshot();
    const results = [];
    for (const k of kots) {
      results.push(await print({ station: k.station }, (w) => kotTicket(w, {
        kot_no: k.ref, station: k.station, created_at: k.createdAt, order_no: order.ref, type: order.type, table_name: order.tableName,
        guests: order.guests, customer_name: order.customerName, order_notes: null, by_name: "Offline counter", source: "pos", timezone: s.outlet.timezone,
      }, k.lines.map(lineOf))));
    }
    return { printed: results.reduce((a, r) => a + r.printed, 0), errors: results.flatMap((r) => r.errors) };
  }
  function printBill(order, opts = {}) {
    const s = store.snapshot();
    const t = order.totals;
    return print({ bills: true }, (w) => billTicket(w, {
      tenant_name: s.restaurant.name, outlet_name: s.outlet.name, outlet_address: s.outlet.address, outlet_gstin: s.outlet.gstin,
      invoice_no: order.invoiceNo, order_no: order.ref, table_name: order.tableName, type: order.type, billed_at: order.billedAt, created_at: order.createdAt,
      customer_name: order.customerName,
      items: order.items.map((i) => ({ status: i.voided ? "void" : "new", qty: i.qty, name: i.name, unit_price: i.unitPrice, addons: i.addons, variant_name: i.variantName, combo: [] })),
      subtotal: t.subtotal, discount: t.discount, discount_pct: order.discountPct, service_charge: t.serviceCharge, tax_total: t.tax, round_off: t.roundOff, total: t.total,
      payments: order.payments.map((p) => ({ status: "captured", method: p.method, amount: p.amount })), tip_total: order.payments.reduce((a, p) => a + (p.tip || 0), 0), status: order.status,
    }, s.outlet.timezone, opts));
  }

  // The offline counter page talks only through these, and only from its own file.
  const handle = (channel, fn) => ipcMain.handle(channel, async (event, ...args) => {
    if (!isOfflinePage(event.senderFrame.url)) throw new Error("Not allowed");
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  handle("offline:state", () => ({ snapshot: store.snapshot(), orders: store.orders(), status: status() }));
  handle("offline:create", (input) => store.createOrder(input));
  handle("offline:add", (clientId, line) => store.addItem(clientId, line));
  handle("offline:qty", (clientId, lineId, qty) => store.setQty(clientId, lineId, qty));
  handle("offline:send", async (clientId) => {
    const r = store.sendToKitchen(clientId);
    return { order: r.order, print: await printKots(r.order, r.kots) };
  });
  handle("offline:bill", async (clientId) => {
    const o = store.bill(clientId);
    return { order: o, print: await printBill(o) };
  });
  handle("offline:reprint-bill", async (clientId) => {
    const o = store.orders().find((x) => x.clientId === clientId);
    if (!o || !o.invoiceNo) throw new Error("Print the bill first");
    return { print: await printBill(o, { duplicate: true }) };
  });
  handle("offline:pay", (clientId, payment) => store.pay(clientId, payment));
  handle("offline:cancel", (clientId, reason) => store.cancel(clientId, reason));
  handle("offline:return", async () => {
    if (!(await sync.reachable(apiUrl))) throw new Error("Still no connection to Restro OS");
    const r = await upload();
    const stuck = store.pending().length;
    mode = "online";
    misses = 0;
    onlineStart();
    return { upload: r, stuck };
  });

  setInterval(() => check().catch((e) => log.warn?.(`[offline] check: ${e.message}`)), CHECK_MS);
  refresh();
  store.prune();

  return {
    store,
    /** The web page couldn't load: offline counter if possible; false to show the plain "can't connect" page. */
    onLoadFailed: () => goOffline(),
    status,
  };
}

module.exports = { setupOffline };
