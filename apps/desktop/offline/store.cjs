// The offline counter's data: the outlet snapshot and the orders taken offline, saved on this computer.
// - Files are written through the given seal/open functions (the app passes the OS keychain encryption) and replaced
//   atomically, so a power cut never leaves half a file.
// - Numbers never repeat on this computer: orders D1-12, KOTs D1-K7 (running), invoices per business day in the
//   computer's own series, e.g. BLR-IND/261205/D1-0003.
// - An order that has been uploaded is locked here: the server has it now.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { computeTotals, priceLine, categoryOpen, round2 } = require("./pricing.cjs");

function createStore(dir, { seal = (s) => Buffer.from(s, "utf8"), open = (b) => b.toString("utf8"), now = () => new Date() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (name) => path.join(dir, name);
  const read = (name, fallback) => {
    try { return JSON.parse(open(fs.readFileSync(file(name)))); } catch { return fallback; }
  };
  const write = (name, value) => {
    const tmp = file(`${name}.tmp`);
    fs.writeFileSync(tmp, seal(JSON.stringify(value)));
    fs.renameSync(tmp, file(name));
  };

  let snapshot = read("snapshot.dat", null);
  let state = read("orders.dat", { counters: {}, orders: [] });
  if (!state.counters) state.counters = {};
  const save = () => write("orders.dat", state);
  /** This computer's counters for its offline series: a re-registered computer (new series) starts again at 1, so
   *  each series runs in order without gaps (as GST invoice series must). */
  const counters = () => {
    const key = String(snapshot.series);
    state.counters[key] = state.counters[key] || { orders: 0, kots: 0, invoices: {} };
    return state.counters[key];
  };

  const find = (clientId) => {
    const o = state.orders.find((x) => x.clientId === clientId);
    if (!o) throw new Error("Order not found");
    return o;
  };
  const editable = (o) => {
    if (o.synced) throw new Error("This order has been uploaded; continue it in Restro OS once you're back online.");
    if (o.status === "paid" || o.status === "cancelled") throw new Error("This order is closed.");
  };
  const recalc = (o) => {
    o.totals = computeTotals(o.items.filter((i) => !i.voided), o.discountPct, o.type, snapshot.outlet.serviceChargePct);
  };
  const itemById = (id) => {
    for (const c of snapshot.menu) for (const i of c.items) if (i.id === id) return { item: i, category: c };
    return null;
  };

  return {
    hasSnapshot: () => !!snapshot,
    snapshot: () => snapshot,
    /** Saves a fresh snapshot. Numbers carry on past the highest the server has seen from this computer, so a
     *  reinstalled or reset computer never reuses an order, KOT or invoice number. */
    setSnapshot(s) {
      snapshot = s;
      write("snapshot.dat", s);
      const used = s.used || { orders: 0, kots: 0, invoices: {} };
      const c = counters();
      c.orders = Math.max(c.orders, used.orders || 0);
      c.kots = Math.max(c.kots, used.kots || 0);
      for (const [day, n] of Object.entries(used.invoices || {})) c.invoices[day] = Math.max(c.invoices[day] || 0, n);
      save();
    },
    orders: () => state.orders,
    /** Orders still to upload. */
    pending: () => state.orders.filter((o) => !o.synced),

    /** Whether a dish can be ordered offline now, and why not. */
    availability(item, category) {
      if (item.is_combo) return { ok: false, why: "Combos need the internet" };
      if (!item.is_available) return { ok: false, why: "Out of stock" };
      if (!categoryOpen(category, snapshot.outlet.timezone, now())) return { ok: false, why: `Served ${category.available_from}–${category.available_to}` };
      return { ok: true };
    },

    createOrder({ type, tableId = null, guests = null, customerName = null }) {
      if (!snapshot) throw new Error("This computer has no copy of the menu yet");
      if (type === "dine_in") {
        if (!tableId) throw new Error("Pick a table");
        if (state.orders.some((o) => o.tableId === tableId && !o.synced && (o.status === "open" || o.status === "billed"))) throw new Error("That table already has an order here");
      }
      const c = counters();
      c.orders += 1;
      const table = tableId ? snapshot.tables.find((t) => t.id === tableId) : null;
      const o = {
        clientId: crypto.randomUUID(), ref: `D${snapshot.series}-${c.orders}`, type, tableId, tableName: table ? table.name : null,
        guests, customerName, createdAt: now().toISOString(), businessDay: snapshot.businessDay, discountPct: 0,
        items: [], kots: [], totals: computeTotals([], 0, type, snapshot.outlet.serviceChargePct), status: "open",
        invoiceNo: null, billedAt: null, closedAt: null, payments: [], synced: false, syncError: null, serverOrderNo: null,
      };
      state.orders.unshift(o);
      save();
      return o;
    },

    addItem(clientId, { itemId, variantId, addonIds, qty = 1, notes }) {
      const o = find(clientId);
      editable(o);
      if (o.status !== "open") throw new Error("The bill is printed; add items after the connection is back");
      const found = itemById(itemId);
      if (!found) throw new Error("That dish isn't on the menu");
      const why = this.availability(found.item, found.category);
      if (!why.ok) throw new Error(`${found.item.name}: ${why.why}`);
      const line = priceLine(found.item, { variantId, addonIds, qty, notes }, o.type);
      // The same dish, size and add-ons not yet sent: just more of it.
      const same = o.items.find((i) => !i.kotRef && !i.voided && i.itemId === line.itemId && i.variantId === line.variantId
        && JSON.stringify(i.addons.map((a) => a.id).sort()) === JSON.stringify(line.addons.map((a) => a.id).sort()) && (i.notes || null) === line.notes);
      if (same) same.qty = Math.min(99, same.qty + qty);
      else o.items.push({ ...line, lineId: crypto.randomUUID(), kotRef: null, voided: false });
      recalc(o);
      save();
      return o;
    },

    /** Changes the quantity of a dish not yet sent to the kitchen (0 removes it). */
    setQty(clientId, lineId, qty) {
      const o = find(clientId);
      editable(o);
      const l = o.items.find((i) => i.lineId === lineId);
      if (!l) throw new Error("Not on this order");
      if (l.kotRef) throw new Error("Already with the kitchen: a manager can void it once you're back online");
      if (qty <= 0) o.items = o.items.filter((i) => i !== l); else l.qty = Math.min(99, qty);
      recalc(o);
      save();
      return o;
    },

    /** Puts every unsent dish on one KOT per station. Returns the new KOTs with their dishes, for printing. */
    sendToKitchen(clientId) {
      const o = find(clientId);
      editable(o);
      const unsent = o.items.filter((i) => !i.kotRef && !i.voided);
      if (!unsent.length) throw new Error("Nothing new to send");
      const kots = [];
      for (const station of [...new Set(unsent.map((i) => i.station))].sort()) {
        const c = counters();
        c.kots += 1;
        const k = { ref: `D${snapshot.series}-K${c.kots}`, station, createdAt: now().toISOString() };
        for (const i of unsent.filter((x) => x.station === station)) i.kotRef = k.ref;
        o.kots.push(k);
        kots.push({ ...k, lines: o.items.filter((x) => x.kotRef === k.ref) });
      }
      save();
      return { order: o, kots };
    },

    /** Freezes the order for payment and gives it an invoice number in this computer's series. */
    bill(clientId) {
      const o = find(clientId);
      editable(o);
      if (o.status !== "open") throw new Error("Already billed");
      if (!o.items.some((i) => !i.voided)) throw new Error("There is nothing to bill");
      const day = o.businessDay;
      const c = counters();
      c.invoices[day] = (c.invoices[day] || 0) + 1;
      o.invoiceNo = `${snapshot.outlet.code}/${day.replaceAll("-", "").slice(2)}/D${snapshot.series}-${String(c.invoices[day]).padStart(4, "0")}`;
      o.status = "billed";
      o.billedAt = now().toISOString();
      recalc(o);
      save();
      return o;
    },

    /** Records a payment; cash over the amount due gives change (only what's due is recorded). */
    pay(clientId, { method, amount, tip = 0 }) {
      const o = find(clientId);
      editable(o);
      if (o.status !== "billed") throw new Error("Print the bill first");
      if (!["cash", "card", "upi"].includes(method)) throw new Error("Cash, card or UPI only while offline");
      const due = round2(o.totals.total - o.payments.reduce((s, p) => s + p.amount, 0));
      const given = Number(amount);
      if (!(given > 0)) throw new Error("Enter the amount");
      if (method !== "cash" && given > due + 0.001) throw new Error(`Only ₹${due} is due`);
      const applied = round2(Math.min(given, due));
      o.payments.push({ method, amount: applied, tip: round2(Number(tip) || 0), createdAt: now().toISOString(), reference: null });
      const paid = round2(o.payments.reduce((s, p) => s + p.amount, 0));
      if (paid >= o.totals.total - 0.001) { o.status = "paid"; o.closedAt = now().toISOString(); }
      save();
      return { order: o, change: method === "cash" ? round2(Math.max(0, given - due)) : 0 };
    },

    cancel(clientId, reason) {
      const o = find(clientId);
      editable(o);
      if (o.payments.length) throw new Error("Payments were taken: it can't be cancelled offline");
      if (!reason || reason.trim().length < 2) throw new Error("Say why");
      o.status = "cancelled";
      o.cancelReason = reason.trim();
      o.closedAt = now().toISOString();
      for (const i of o.items) if (!i.voided) { i.voided = true; i.voidReason = reason.trim(); }
      save();
      return o;
    },

    /** What the server receives for an order. */
    toUpload(o) {
      const { synced, syncError, serverOrderNo, tableName, ...rest } = o;
      return { ...rest, items: o.items.map(({ lineId, ...i }) => i) };
    },
    markUploaded(clientId, result) {
      const o = state.orders.find((x) => x.clientId === clientId);
      if (!o) return;
      if (result.status === "created" || result.status === "duplicate") {
        o.synced = true; o.syncError = null; o.serverOrderNo = result.orderNo ?? o.serverOrderNo; o.issues = result.issues || [];
      } else {
        o.syncError = result.error || "Not accepted";
      }
      save();
    },
    /** Uploaded orders older than 7 days are dropped from this computer. */
    prune() {
      const cutoff = now().getTime() - 7 * 86400000;
      const before = state.orders.length;
      state.orders = state.orders.filter((o) => !o.synced || new Date(o.createdAt).getTime() > cutoff);
      if (state.orders.length !== before) save();
    },
  };
}

module.exports = { createStore };
