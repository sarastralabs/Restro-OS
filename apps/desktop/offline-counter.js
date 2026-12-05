// The offline counter: take orders, send KOTs, print bills and take cash, card or UPI payments while the internet is
// down. Everything goes through window.restroOffline (the app's main process), which saves and prints.
/* global restroOffline */
"use strict";

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "onclick" || k === "oninput" || k === "onchange") e[k] = v;
    else if (k === "class") e.className = v;
    else if (v !== false && v !== null && v !== undefined) e.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid.nodeType ? kid : String(kid));
  return e;
};
const inr = (n) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(Number(n) || 0);
const TYPE = { dine_in: "Table", takeaway: "Takeaway", delivery: "Delivery" };

let snap = null;
let orders = [];
let status = {};
let current = null; // clientId
let cat = "all";
let note = null; // { tone, text }

function setNote(tone, text) { note = { tone, text }; renderTicket(); }
function channelPrice(item, type) {
  const special = type === "dine_in" ? undefined : item.channel_prices && item.channel_prices[type];
  return special !== undefined && special !== null ? Number(special) : Number(item.price);
}
function categoryOpen(c) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: snap.outlet.timezone || "Asia/Kolkata", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  const dow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday];
  if (Array.isArray(c.available_days) && !c.available_days.map(Number).includes(dow)) return false;
  if (!c.available_from) return true;
  const t = `${parts.hour}:${parts.minute}`, f = c.available_from.slice(0, 5), to = c.available_to.slice(0, 5);
  return f <= to ? t >= f && t < to : t >= f || t < to;
}
const order = () => orders.find((o) => o.clientId === current) || null;

async function load() {
  const s = await restroOffline.state();
  snap = s.snapshot; orders = s.orders; status = s.status;
  render();
}

async function act(fn, ok) {
  try {
    const r = await fn();
    await load();
    // ok: a message (or a function of the result giving one): a string, or { tone, text }.
    if (ok) {
      const m = typeof ok === "function" ? ok(r) : ok;
      if (typeof m === "string") setNote("ok", m); else setNote(m.tone || "ok", m.text);
    }
    return r;
  } catch (e) {
    setNote("err", e.message);
    return null;
  }
}

function printNote(p, what) {
  if (!p) return { tone: "ok", text: `${what}.` };
  if (p.errors && p.errors.length) return { tone: "err", text: `${what}, but printing failed: ${p.errors.join("; ")}` };
  if (!p.printed) return { tone: "warn", text: `${what}. No printer is set up for it on this computer.` };
  return { tone: "ok", text: `${what} and printed.` };
}

function renderHeader() {
  $("outlet").textContent = snap ? `${snap.restaurant.name} · ${snap.outlet.name}` : "";
  const back = status.reachable;
  $("pill").textContent = back ? "BACK ONLINE" : "OFFLINE";
  $("pill").className = `pill ${back ? "back" : "off"}`;
  const left = orders.filter((o) => !o.synced);
  $("banner").textContent = back
    ? status.uploading ? "Connection is back. Uploading orders…" : left.length ? "Connection is back. Finish what you're typing, then return to Restro OS: the rest uploads then." : "Connection is back. Everything is uploaded."
    : `Orders are saved on this computer and upload when the internet is back. Menu as of ${snap ? new Date(snap.fetchedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—"}.`;
  $("pending").textContent = `${left.length} to upload`;
  $("return").disabled = !back || status.uploading;
}

function renderOrders() {
  const sel = $("table");
  if (!sel.options.length && snap) {
    for (const t of snap.tables) sel.append(el("option", { value: t.id }, `${t.area && t.area !== "Main" ? `${t.area} · ` : ""}${t.name}`));
  }
  const list = $("orders");
  list.replaceChildren();
  if (!orders.length) list.append(el("p", { class: "muted" }, "None yet."));
  for (const o of orders) {
    const badge = o.synced ? el("span", { class: "badge" }, "uploaded") : o.syncError ? el("span", { class: "badge err", title: o.syncError }, "not uploaded") : el("span", { class: `badge ${o.status}` }, o.status);
    list.append(el("button", { class: `order${o.clientId === current ? " sel" : ""}`, onclick: () => { current = o.clientId; note = null; render(); } },
      el("div", { class: "row" }, el("strong", {}, `#${o.ref}`), badge),
      el("div", { class: "row muted" }, el("span", {}, o.tableName ? `Table ${o.tableName}` : TYPE[o.type] + (o.customerName ? ` · ${o.customerName}` : "")), el("span", {}, inr(o.totals.total)))));
  }
}

function renderMenu() {
  const o = order();
  const cats = $("cats");
  cats.replaceChildren(el("button", { class: cat === "all" ? "on" : "", onclick: () => { cat = "all"; renderMenu(); } }, "All"));
  for (const c of snap.menu) cats.append(el("button", { class: cat === c.id ? "on" : "", onclick: () => { cat = c.id; renderMenu(); } }, c.name));
  const q = $("search").value.trim().toLowerCase();
  const grid = $("menu");
  grid.replaceChildren();
  const type = o ? o.type : "dine_in";
  for (const c of snap.menu) {
    if (cat !== "all" && cat !== c.id) continue;
    const open = categoryOpen(c);
    for (const i of c.items) {
      if (q && !i.name.toLowerCase().includes(q)) continue;
      const why = i.is_combo ? "Needs the internet" : !i.is_available ? "Out of stock" : !open ? `Served ${c.available_from}–${c.available_to}` : null;
      const price = i.variants && i.variants.length ? `from ${inr(Math.min(...i.variants.map((v) => channelPrice(v, type))))}` : inr(channelPrice(i, type));
      grid.append(el("button", { class: "dish", disabled: !!why || !o || o.status !== "open" || o.synced, title: why || undefined, onclick: () => pick(i) },
        el("strong", {}, i.name), el("small", {}, why || price)));
    }
  }
  if (!o) grid.prepend(el("p", { class: "muted", style: "grid-column:1/-1" }, "Start or pick an order on the left to add dishes."));
}

function pick(item) {
  const o = order();
  if (!o) return;
  if (!(item.variants && item.variants.length) && !(item.addons && item.addons.length)) {
    act(() => restroOffline.add(o.clientId, { itemId: item.id, qty: 1 }));
    return;
  }
  const f = $("optForm");
  f.replaceChildren(el("strong", {}, item.name));
  if (item.variants && item.variants.length) {
    f.append(el("div", { class: "muted" }, "Size"));
    item.variants.forEach((v, n) => f.append(el("label", { class: "opt" }, el("input", { type: "radio", name: "variant", value: v.id, checked: n === 0 }), `${v.name} · ${inr(channelPrice(v, o.type))}`)));
  }
  if (item.addons && item.addons.length) {
    f.append(el("div", { class: "muted" }, "Add-ons"));
    for (const a of item.addons) f.append(el("label", { class: "opt" }, el("input", { type: "checkbox", name: "addon", value: a.id }), `${a.name} · +${inr(a.price)}`));
  }
  f.append(el("input", { name: "notes", placeholder: "Note for the kitchen (optional)", maxlength: "200" }));
  f.append(el("div", { class: "row" }, el("button", { value: "cancel", type: "submit" }, "Cancel"), el("button", { value: "add", type: "submit", class: "primary" }, "Add")));
  const dlg = $("options");
  dlg.onclose = () => {
    if (dlg.returnValue !== "add") return;
    const data = new FormData(f);
    act(() => restroOffline.add(o.clientId, { itemId: item.id, qty: 1, variantId: data.get("variant") || undefined, addonIds: data.getAll("addon"), notes: data.get("notes") || undefined }));
  };
  dlg.returnValue = "";
  dlg.showModal();
}

function renderTicket() {
  const t = $("ticket");
  t.replaceChildren();
  const o = order();
  if (!o) { t.append(el("p", { class: "empty" }, "No order open.")); return; }
  const locked = o.synced || o.status === "paid" || o.status === "cancelled";
  t.append(el("div", { class: "row" }, el("h2", {}, `#${o.ref} · ${o.tableName ? `Table ${o.tableName}` : TYPE[o.type]}`), el("span", { class: `badge ${o.status}` }, o.status)));
  if (o.invoiceNo) t.append(el("div", { class: "muted" }, `Bill ${o.invoiceNo}`));
  if (o.synced) t.append(el("p", { class: "note ok" }, `Uploaded${o.serverOrderNo ? ` as order #${o.serverOrderNo}` : ""}. Carry on in Restro OS.`));
  if (o.syncError) t.append(el("p", { class: "note err" }, `Not uploaded: ${o.syncError}`));
  for (const l of o.items.filter((i) => !i.voided)) {
    const extra = [l.variantName, ...l.addons.map((a) => `+ ${a.name}`), l.notes ? `“${l.notes}”` : null].filter(Boolean).join(" · ");
    const lineTotal = l.qty * (l.unitPrice + l.addons.reduce((s, a) => s + a.price, 0));
    t.append(el("div", { class: "line" },
      el("div", { class: "row" }, el("span", {}, `${l.qty} × ${l.name}`), el("span", {}, inr(lineTotal))),
      extra ? el("div", { class: "muted" }, extra) : null,
      el("div", { class: "row muted" },
        l.kotRef ? el("span", {}, `KOT ${l.kotRef}`) : !locked && o.status === "open"
          ? el("span", { class: "qty" },
            el("button", { "aria-label": `One less ${l.name}`, onclick: () => act(() => restroOffline.qty(o.clientId, l.lineId, l.qty - 1)) }, "−"),
            el("button", { "aria-label": `One more ${l.name}`, onclick: () => act(() => restroOffline.qty(o.clientId, l.lineId, l.qty + 1)) }, "+"),
            el("span", {}, "not sent"))
          : el("span", {}, "not sent"))));
  }
  if (!o.items.some((i) => !i.voided)) t.append(el("p", { class: "empty" }, "Add dishes from the menu."));
  const tot = o.totals;
  const box = el("div", { class: "totals", style: "margin-top:10px" },
    el("div", {}, el("span", {}, "Subtotal"), el("span", {}, inr(tot.subtotal))),
    tot.serviceCharge ? el("div", {}, el("span", {}, "Service charge"), el("span", {}, inr(tot.serviceCharge))) : null,
    el("div", {}, el("span", {}, "GST"), el("span", {}, inr(tot.tax))),
    tot.roundOff ? el("div", {}, el("span", {}, "Round off"), el("span", {}, inr(tot.roundOff))) : null,
    el("div", { class: "grand" }, el("span", {}, "Total"), el("span", {}, inr(tot.total))));
  t.append(box);
  if (note) t.append(el("p", { class: `note ${note.tone}`, role: "status" }, note.text));

  const actions = el("div", { class: "stack", style: "margin-top:12px" });
  if (!locked && o.status === "open") {
    const unsent = o.items.some((i) => !i.kotRef && !i.voided);
    actions.append(el("button", { class: unsent ? "primary" : "", disabled: !unsent, onclick: () => act(() => restroOffline.send(o.clientId), (r) => printNote(r.print, "Sent to the kitchen")) }, "Send to kitchen"));
    actions.append(el("button", { disabled: !o.items.some((i) => !i.voided), onclick: () => act(() => restroOffline.bill(o.clientId), (r) => printNote(r.print, `Bill ${r.order.invoiceNo}`)) }, "Print bill"));
  }
  if (!locked && o.status === "billed") {
    const due = Math.round((tot.total - o.payments.reduce((s, p) => s + p.amount, 0)) * 100) / 100;
    let method = "cash";
    const amount = el("input", { type: "number", min: "0", step: "1", value: String(due), "aria-label": "Amount received" });
    const methods = el("div", { class: "row" }, ...["cash", "card", "upi"].map((m) => el("button", { class: m === method ? "primary" : "", "data-m": m, onclick: (e) => {
      method = m;
      for (const b of methods.children) b.className = b.dataset.m === m ? "primary" : "";
      if (m !== "cash") amount.value = String(due);
      e.preventDefault();
    } }, m === "upi" ? "UPI" : m[0].toUpperCase() + m.slice(1))));
    actions.append(el("div", { class: "muted" }, `Due ${inr(due)}`), methods, amount,
      el("button", { class: "primary", onclick: () => act(() => restroOffline.pay(o.clientId, { method, amount: Number(amount.value) }), (r) => r.order.status === "paid" ? (r.change ? `Paid. Give ${inr(r.change)} change.` : "Paid.") : `Part paid; ${inr(r.order.totals.total - r.order.payments.reduce((s, p) => s + p.amount, 0))} still due.`) }, "Take payment"),
      el("button", { onclick: () => act(() => restroOffline.reprintBill(o.clientId), (r) => printNote(r.print, "Bill printed again (duplicate)")) }, "Print bill again"));
  }
  if (o.status === "paid") actions.append(el("button", { onclick: () => act(() => restroOffline.reprintBill(o.clientId), (r) => printNote(r.print, "Receipt printed (duplicate)")) }, "Print receipt"));
  if (!locked && !o.payments.length) {
    const reason = el("input", { placeholder: "Why cancel? e.g. guest left", maxlength: "200", "aria-label": "Reason to cancel" });
    actions.append(el("details", {}, el("summary", { class: "muted" }, "Cancel this order"),
      el("div", { class: "stack", style: "margin-top:6px" }, reason, el("button", { class: "danger", onclick: () => act(() => restroOffline.cancel(o.clientId, reason.value), { tone: "ok", text: "Order cancelled." }) }, "Cancel order"))));
  }
  t.append(actions);
}

function render() {
  if (!snap) { document.body.replaceChildren(el("p", { class: "empty" }, "This computer has no copy of the menu yet. Connect to the internet once to set it up.")); return; }
  renderHeader();
  renderOrders();
  renderMenu();
  renderTicket();
}

async function start(type) {
  const input = type === "dine_in" ? { type, tableId: $("table").value, guests: Number($("guests").value) || null } : { type };
  const o = await act(() => restroOffline.create(input));
  if (o) { current = o.clientId; note = null; render(); }
}

$("newTakeaway").onclick = () => start("takeaway");
$("newDelivery").onclick = () => start("delivery");
$("newTable").onclick = () => start("dine_in");
$("search").oninput = () => renderMenu();
$("return").onclick = async () => {
  $("return").disabled = true;
  $("banner").textContent = "Uploading and returning to Restro OS…";
  try {
    await restroOffline.returnOnline();
  } catch (e) {
    setNote("err", e.message);
    $("return").disabled = false;
  }
};
restroOffline.onStatus((s) => { status = s; load(); });
load();
