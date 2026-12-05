"use client";

import { useEffect, useState } from "react";
import { formatINR, type OrderType, type Permission, type SessionUser } from "@ros/shared";
import { api } from "@/lib/api";
import type { CartLine, MenuCategory, Order, OrderItem } from "@/lib/types";
import { cartLinePrice, itemPrice, lineTotal, needsOptions, suggestionsFor, type MenuItem } from "@/lib/types";
import { CartList, ComboLines, FoodDot, MenuPicker, newCartLine, OptionsSheet, Sheet, toLineInput } from "./menu";
import { Badge, Button, ErrorNote, Field, Input } from "./ui";

export type Target =
  | { kind: "order"; orderId: string }
  | { kind: "new"; type: "dine_in"; tableId: string; tableName: string }
  | { kind: "new"; type: "takeaway" | "delivery" };

const STATUS_TONE = { pending: "amber", new: "amber", preparing: "brand", ready: "green", served: "stone", void: "red" } as const;
const STATUS_LABEL = { pending: "In kitchen", new: "In kitchen", preparing: "Cooking", ready: "Ready", served: "Served", void: "Void" } as const;

/**
 * One order. On the floor (waiter): menu + ticket, send to kitchen, add more later, serve, ask for the bill.
 * At the counter: takeaway / delivery orders in full; for a table, its bill only (discount, print, payment).
 */
export function OrderWorkspace({
  user, outletId, target, menu, kitchenScreen = false, printing, mode = "waiter", refreshKey, onClose, onOpened,
}: {
  /** Thermal printers at the outlet: KOTs can be reprinted, and bills print on the bill printer. */
  printing?: { billPrinter: boolean; printers: number };
  /** "pos" = the counter, "waiter" = the floor. */
  mode?: "pos" | "waiter";
  user: SessionUser;
  outletId: string;
  target: Target;
  menu: MenuCategory[];
  /** The outlet has a kitchen screen: cooks mark Cooking / Ready. Without one, staff mark Served straight away. */
  kitchenScreen?: boolean;
  refreshKey: number;
  onClose: () => void;
  onOpened: (orderId: string) => void;
}) {
  const can = (p: Permission) => user.permissions.includes(p);
  const [order, setOrder] = useState<Order | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<null | "pay" | "discount" | "receipt" | "customer" | "cancel" | { void: OrderItem }>(null);
  const [mobileView, setMobileView] = useState<"menu" | "ticket">("ticket");
  const [choosingUpsell, setChoosingUpsell] = useState<{ item: MenuItem; upsellOf: string } | null>(null);
  const orderId = target.kind === "order" ? target.orderId : null;
  const [printNote, setPrintNote] = useState<string | null>(null);

  /** Reprints a KOT on its station's printer. */
  async function reprintKot(kotId: string, kotNo: number) {
    setError(null);
    try {
      await api(`/print/kots/${kotId}`, { method: "POST" });
      setPrintNote(`KOT ${kotNo} sent to the printer again`);
      setTimeout(() => setPrintNote(null), 4000);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    if (!orderId) { setOrder(null); return; }
    api<{ order: Order }>(`/orders/${orderId}`).then((r) => setOrder(r.order)).catch((e) => setError(e.message));
  }, [orderId, refreshKey]);

  async function run(fn: () => Promise<{ order: Order } | void>) {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r?.order) setOrder(r.order);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function send(extra: { customerName?: string; customerPhone?: string } = {}) {
    if (!cart.length && order) return;
    await run(async () => {
      if (!orderId) {
        const r = await api<{ order: Order }>("/orders", {
          method: "POST",
          body: {
            outletId,
            type: target.kind === "new" ? target.type : "dine_in",
            tableId: target.kind === "new" && target.type === "dine_in" ? target.tableId : undefined,
            items: cart.map(toLineInput),
            ...extra,
          },
        });
        setCart([]);
        onOpened(r.order.id);
        return r;
      }
      const r = await api<{ order: Order }>(`/orders/${orderId}/items`, { method: "POST", body: { items: cart.map(toLineInput) } });
      setCart([]);
      return r;
    });
  }

  const live = order?.items.filter((i) => i.status !== "void") ?? [];
  const inKitchen = live.filter((i) => i.status === "new" || i.status === "preparing").length;
  const cookingCount = live.filter((i) => i.status === "preparing").length;
  const readyCount = live.filter((i) => i.status === "ready").length;
  const servedCount = live.filter((i) => i.status === "served").length;
  // With a kitchen screen, only dishes the kitchen marked ready can be served.
  const servable = kitchenScreen ? readyCount : inKitchen + readyCount;
  // Prices follow the order type: takeaway and delivery can have their own price.
  const channel: OrderType = order?.type ?? (target.kind === "new" ? target.type : "dine_in");
  const cartTotal = cart.reduce((s, l) => s + cartLinePrice(l, channel), 0);
  // "Goes well with" for the dishes being added now; skip anything already on the order.
  const suggestions = (!order || order.status === "open") && cart.length
    ? suggestionsFor(menu, [...new Set([...cart].reverse().map((l) => l.item.id))], [...cart.map((l) => l.item.id), ...live.map((i) => i.item_id)], 4)
    : [];
  function addSuggestion(s: { item: MenuItem; upsellOf: string }) {
    if (needsOptions(s.item)) setChoosingUpsell(s);
    else setCart((c) => [...c, { ...newCartLine(s.item, null, []), upsellOf: s.upsellOf }]);
  }
  const title = order
    ? `${order.table_name ? `Table ${order.table_name}` : order.type === "takeaway" ? "Takeaway" : "Delivery"} · #${order.order_no}`
    : target.kind === "new" && target.type === "dine_in" ? `Table ${target.tableName} · new order` : `New ${target.kind === "new" ? target.type : ""}`;
  const isOpen = !order || order.status === "open";
  const due = order ? Number(order.total) - Number(order.paid_total) : 0;
  const atCounter = mode === "pos";
  // At the counter a table's order is its bill: dishes are added on the floor.
  const billOnly = atCounter && channel === "dine_in";
  const canAdd = isOpen && !billOnly;
  const canBill = atCounter && can("billing.collect");
  const canCancelOrder = atCounter && can("orders.void") && order && (order.status === "open" || order.status === "billed") && Number(order.paid_total) === 0;

  return (
    <div className={billOnly ? "mx-auto grid min-h-0 max-w-xl gap-4" : "grid min-h-0 gap-4 lg:h-[calc(100vh-9rem)] lg:grid-cols-[1fr_400px]"}>
      {/* Mobile switcher */}
      {!billOnly && <div className="flex gap-2 lg:hidden">
        <Button variant={mobileView === "ticket" ? "primary" : "secondary"} className="flex-1" onClick={() => setMobileView("ticket")}>
          Ticket{cart.length ? ` (${cart.length} new)` : ""}
        </Button>
        {canAdd && <Button variant={mobileView === "menu" ? "primary" : "secondary"} className="flex-1" onClick={() => setMobileView("menu")}>Add items</Button>}
      </div>}

      {!billOnly && <section className={`min-h-0 ${mobileView === "menu" ? "" : "hidden"} lg:block`}>
        {canAdd ? (
          <MenuPicker menu={menu} channel={channel} onAdd={(l) => { setCart((c) => [...c, l]); }} />
        ) : (
          <div className="grid h-full place-items-center rounded-xl border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500">
            The bill is printed. {can("orders.void") ? "Reopen it at the counter to add items." : "Ask a manager to reopen it to add items."}
          </div>
        )}
      </section>}

      <aside className={`flex min-h-0 flex-col rounded-xl border border-stone-200 bg-white shadow-sm ${billOnly || mobileView === "ticket" ? "" : "hidden"} lg:flex`}>
        <header className="flex items-center justify-between gap-2 border-b border-stone-100 px-4 py-3">
          <div>
            <h2 className="font-semibold">{title}</h2>
            {order && (
              <p className="text-xs text-stone-500">
                {order.status === "billed" ? `Bill ${order.invoice_no}` : order.status}
                {order.waiter_name && order.type === "dine_in" ? ` · ${order.waiter_name}` : ""}
                {order.customer_name ? ` · ${order.customer_name}` : ""}
                {order.source === "qr" ? " · QR order" : ""}
                {order.offline_ref ? ` · taken offline (${order.offline_ref})` : ""}
              </p>
            )}
            {order?.offline_issues && order.offline_issues.length > 0 && (
              <ul className="mt-1 space-y-0.5 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-900 ring-1 ring-amber-200" aria-label="Noted when this offline order was uploaded">
                {order.offline_issues.map((i) => <li key={i}>{i}</li>)}
              </ul>
            )}
          </div>
          <div className="flex items-center gap-2">
            {order?.bill_requested && order.status === "open" && <Badge tone="amber">Bill requested</Badge>}
            <Button variant="ghost" onClick={onClose}>Close</Button>
          </div>
        </header>
        {billOnly && order?.status === "open" && (
          <p className="border-b border-stone-100 bg-stone-50 px-4 py-2 text-xs text-stone-500">Dishes are added by the waiter on the floor. The counter prints the bill and takes payment.</p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
          {order && (inKitchen > 0 || readyCount > 0) && (
            <div className="my-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-stone-50 px-3 py-2 ring-1 ring-stone-200">
              <span className="text-sm">
                {inKitchen > 0 && (
                  <span className="font-medium text-amber-700">
                    {kitchenScreen && cookingCount > 0
                      ? [inKitchen - cookingCount ? `${inKitchen - cookingCount} not started` : "", `${cookingCount} cooking`].filter(Boolean).join(" · ")
                      : `${inKitchen} in kitchen`}
                  </span>
                )}
                {inKitchen > 0 && readyCount > 0 && " · "}
                {readyCount > 0 && <span className="font-medium text-green-700">{readyCount} ready</span>}
                {servedCount > 0 && <span className="text-stone-500"> · {servedCount} served</span>}
              </span>
              {isOpen && !billOnly && servable > 0 && (
                <Button variant="secondary" disabled={busy} onClick={() => run(() => api(`/orders/${order.id}/served`, { method: "POST" }))}>
                  {kitchenScreen ? "Serve all ready" : "All served"}
                </Button>
              )}
            </div>
          )}

          <ul className="divide-y divide-stone-100">
            {order?.items.map((i) => (
              <li key={i.id} className={`flex items-start justify-between gap-2 py-2 ${i.status === "void" ? "opacity-40 line-through" : ""}`}>
                <div className="flex items-start gap-2">
                  <span className="mt-1"><FoodDot type={i.food_type} /></span>
                  <div>
                    <div className="text-sm font-medium">
                      {i.qty} × {i.name}{i.variant_name && <span className="text-stone-500"> · {i.variant_name}</span>}
                    </div>
                    <ComboLines parts={i.combo} />
                    {i.addons.length > 0 && <div className="text-xs text-stone-500">+ {i.addons.map((a) => a.name).join(", ")}</div>}
                    {i.notes && <div className="text-xs italic text-stone-500">“{i.notes}”</div>}
                    <div className="mt-1 flex items-center gap-1.5">
                      <Badge tone={STATUS_TONE[i.status]}>{STATUS_LABEL[i.status]}</Badge>
                      {i.kot_no && (printing?.printers && i.kot_id ? (
                        <button className="text-xs text-stone-500 hover:text-brand-700 hover:underline" title="Print this KOT again" onClick={() => reprintKot(i.kot_id!, i.kot_no!)}>
                          KOT {i.kot_no} · Reprint
                        </button>
                      ) : (
                        <span className="text-xs text-stone-400">KOT {i.kot_no}</span>
                      ))}
                      {isOpen && !billOnly && (i.status === "ready" || (!kitchenScreen && (i.status === "new" || i.status === "preparing"))) && (
                        <button className="text-xs font-medium text-brand-700 hover:underline" onClick={() => run(() => api(`/kds/items/${i.id}`, { method: "PATCH", body: { status: "served" } }).then(() => api(`/orders/${order!.id}`)))}>
                          Mark served
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="text-sm tabular-nums">{formatINR(lineTotal(i))}</span>
                  {isOpen && i.status !== "void" && ((i.status === "new" && !billOnly) || can("orders.void")) && (
                    <button className="text-xs text-red-600 hover:underline" onClick={() => setSheet({ void: i })}>
                      {i.status === "new" && !can("orders.void") ? "Cancel" : "Void"}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {cart.length > 0 && (
            <div className="mt-3 rounded-lg border border-brand-100 bg-brand-50/50 p-3">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-brand-700">New items</div>
              <CartList lines={cart} onChange={setCart} channel={channel} />
              {suggestions.length > 0 && (
                <div className="mt-2 border-t border-brand-100 pt-2">
                  <div className="mb-1.5 text-xs text-stone-500">Suggest to the guest</div>
                  <div className="flex flex-wrap gap-1.5">
                    {suggestions.map((s) => (
                      <button key={s.item.id} type="button" onClick={() => addSuggestion(s)}
                        className="flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs font-medium ring-1 ring-brand-200 hover:bg-brand-50">
                        <FoodDot type={s.item.food_type} />+ {s.item.name}
                        <span className="tabular-nums text-stone-500">{formatINR(itemPrice(s.item, null, channel))}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {!order && !cart.length && <p className="py-10 text-center text-sm text-stone-500">Pick dishes from the menu to start the order.</p>}
        </div>

        <footer className="space-y-2 border-t border-stone-100 px-4 py-3">
          {order && Number(order.subtotal) > 0 && <Totals order={order} />}
          <ErrorNote message={error} />
          {printNote && <p className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800 ring-1 ring-green-200">{printNote}</p>}
          {cart.length > 0 ? (
            <Button
              className="w-full py-3"
              disabled={busy}
              onClick={() => (target.kind === "new" && target.type !== "dine_in" ? setSheet("customer") : send())}
            >
              Send to kitchen · {formatINR(cartTotal)}
            </Button>
          ) : order && !atCounter ? (
            // The floor: the waiter asks the counter for the bill; payment happens there.
            <div className="space-y-2">
              {order.status === "open" && (order.bill_requested ? (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-center text-sm text-amber-800 ring-1 ring-amber-200">Bill requested · the counter will print it</p>
              ) : (
                <Button className="w-full py-3" disabled={busy || !live.length || order.type !== "dine_in"} onClick={() => run(() => api(`/orders/${order.id}/request-bill`, { method: "POST" }))}>
                  Request bill
                </Button>
              ))}
              {order.status === "billed" && (
                <p className="rounded-lg bg-green-50 px-3 py-2 text-center text-sm text-green-800 ring-1 ring-green-200">Bill printed · {formatINR(due)} to collect at the counter</p>
              )}
              {order.status === "paid" && <Button className="w-full" onClick={onClose}>Paid · Done</Button>}
            </div>
          ) : order && (
            <div className="grid grid-cols-2 gap-2">
              {order.status === "open" && canBill && (
                <>
                  {can("billing.discount") && <Button variant="secondary" onClick={() => setSheet("discount")}>Discount</Button>}
                  <Button className={can("billing.discount") ? "" : "col-span-2"} disabled={busy || !live.length} onClick={() => run(() => api(`/orders/${order.id}/bill`, { method: "POST" }))}>
                    Print bill
                  </Button>
                </>
              )}
              {order.status === "billed" && (
                <>
                  <Button variant="secondary" onClick={() => setSheet("receipt")}>View bill</Button>
                  {can("billing.collect") ? (
                    <Button onClick={() => setSheet("pay")}>Take payment · {formatINR(due)}</Button>
                  ) : can("orders.void") ? (
                    <Button variant="secondary" onClick={() => run(() => api(`/orders/${order.id}/reopen`, { method: "POST" }))}>Reopen</Button>
                  ) : null}
                  {can("billing.collect") && can("orders.void") && Number(order.paid_total) === 0 && (
                    <Button variant="ghost" className="col-span-2" onClick={() => run(() => api(`/orders/${order.id}/reopen`, { method: "POST" }))}>Reopen bill to change items</Button>
                  )}
                </>
              )}
              {order.status === "paid" && (
                <>
                  <Button variant="secondary" onClick={() => setSheet("receipt")}>Receipt</Button>
                  <Button onClick={onClose}>Done</Button>
                </>
              )}
              {canCancelOrder && (
                <Button variant="ghost" className="col-span-2 text-red-600" onClick={() => setSheet("cancel")}>
                  {live.length ? "Cancel order" : "Cancel empty order · free the table"}
                </Button>
              )}
            </div>
          )}
        </footer>
      </aside>

      {choosingUpsell && (
        <OptionsSheet item={choosingUpsell.item} channel={channel} onClose={() => setChoosingUpsell(null)}
          onConfirm={(l) => { setCart((c) => [...c, { ...l, upsellOf: choosingUpsell.upsellOf }]); setChoosingUpsell(null); }} />
      )}
      {sheet === "pay" && order && <PaymentSheet order={order} onClose={() => setSheet(null)} onPaid={(o) => { setOrder(o); setSheet(o.status === "paid" ? "receipt" : null); }} />}
      {sheet === "discount" && order && <DiscountSheet order={order} onClose={() => setSheet(null)} onDone={(o) => { setOrder(o); setSheet(null); }} />}
      {sheet === "receipt" && order && <ReceiptSheet order={order} thermal={!!printing?.billPrinter && can("billing.collect")} onClose={() => setSheet(null)} />}
      {sheet === "customer" && (
        <Sheet title="Customer (optional)" onClose={() => setSheet(null)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
              setSheet(null);
              send({ customerName: f.name || undefined, customerPhone: f.phone || undefined });
            }}
          >
            <Field label="Name"><Input name="name" autoFocus /></Field>
            <Field label="Phone"><Input name="phone" inputMode="tel" /></Field>
            <Button type="submit" className="w-full">Send to kitchen</Button>
          </form>
        </Sheet>
      )}
      {sheet === "cancel" && order && (
        <Sheet title={`Cancel order #${order.order_no}`} onClose={() => setSheet(null)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const reason = String(new FormData(e.currentTarget).get("reason"));
              setSheet(null);
              run(async () => { await api(`/orders/${order.id}/cancel`, { method: "POST", body: { reason } }); onClose(); });
            }}
          >
            <p className="text-sm text-stone-600">Every dish is voided and {order.table_name ? `table ${order.table_name} is freed` : "the order is closed"}. Nothing is charged.</p>
            <Field label="Reason" hint="Saved in the activity log">
              <Input name="reason" required minLength={2} autoFocus placeholder="e.g. Guests left before ordering" />
            </Field>
            <Button type="submit" variant="danger" className="w-full">Cancel order</Button>
          </form>
        </Sheet>
      )}
      {sheet && typeof sheet === "object" && "void" in sheet && order && (
        <Sheet title={`Cancel ${sheet.void.name}`} onClose={() => setSheet(null)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const reason = String(new FormData(e.currentTarget).get("reason"));
              const id = sheet.void.id;
              setSheet(null);
              run(() => api(`/orders/${order.id}/items/${id}/void`, { method: "POST", body: { reason } }));
            }}
          >
            <Field label="Reason" hint="Saved in the activity log">
              <Input name="reason" required minLength={2} autoFocus placeholder="e.g. Guest ordered by mistake" />
            </Field>
            <Button type="submit" variant="danger" className="w-full">Confirm</Button>
          </form>
        </Sheet>
      )}
    </div>
  );
}

export function Totals({ order }: { order: Order }) {
  const row = (label: string, value: string | number, strong = false) => (
    <div className={`flex justify-between text-sm ${strong ? "text-base font-semibold" : "text-stone-600"}`}>
      <span>{label}</span>
      <span className="tabular-nums">{formatINR(value)}</span>
    </div>
  );
  const tax = Number(order.tax_total);
  return (
    <div className="space-y-0.5">
      {row("Subtotal", order.subtotal)}
      {Number(order.discount) > 0 && row(`Discount (${Number(order.discount_pct)}%)`, -Number(order.discount))}
      {Number(order.service_charge) > 0 && row("Service charge", order.service_charge)}
      {row("CGST", tax / 2)}
      {row("SGST", tax / 2)}
      {Number(order.round_off) !== 0 && row("Round off", order.round_off)}
      {row("Total", order.total, true)}
      {Number(order.paid_total) > 0 && row("Paid", order.paid_total)}
    </div>
  );
}

function PaymentSheet({ order, onClose, onPaid }: { order: Order; onClose: () => void; onPaid: (o: Order) => void }) {
  const due = Math.round((Number(order.total) - Number(order.paid_total)) * 100) / 100;
  const [method, setMethod] = useState<"cash" | "upi" | "card">("upi");
  const [amount, setAmount] = useState(String(due));
  const [tip, setTip] = useState("0");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [change, setChange] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  async function pay() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ order: Order; change: number }>(`/orders/${order.id}/payments`, {
        method: "POST",
        body: { method, amount: Number(amount), tip: Number(tip) || 0, reference: reference || undefined },
      });
      if (r.change > 0) {
        setChange(r.change);
        setTimeout(() => onPaid(r.order), 2500);
      } else {
        onPaid(r.order);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={`Payment · ${formatINR(due)} due`} onClose={onClose}>
      {change !== null ? (
        <div className="py-6 text-center">
          <div className="text-sm text-stone-500">Return change</div>
          <div className="text-4xl font-semibold tabular-nums">{formatINR(change)}</div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {(["upi", "cash", "card"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMethod(m)}
                className={`rounded-lg border py-3 text-sm font-medium uppercase ${method === m ? "border-brand-500 bg-brand-50 text-brand-700" : "border-stone-200"}`}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount" hint={method === "cash" ? "Enter cash received; change is shown" : "Less than due = split bill"}>
              <Input type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Field label="Tip"><Input type="number" min={0} step="1" value={tip} onChange={(e) => setTip(e.target.value)} /></Field>
          </div>
          {method !== "cash" && (
            <Field label={method === "upi" ? "UPI reference (optional)" : "Card last 4 / approval code (optional)"}>
              <Input value={reference} onChange={(e) => setReference(e.target.value)} />
            </Field>
          )}
          {method === "cash" && (
            <div className="flex flex-wrap gap-2">
              {[due, Math.ceil(due / 100) * 100, Math.ceil(due / 500) * 500, Math.ceil(due / 2000) * 2000]
                .filter((v, i, a) => a.indexOf(v) === i)
                .map((v) => (
                  <Button key={v} variant="secondary" onClick={() => setAmount(String(v))}>{formatINR(v)}</Button>
                ))}
            </div>
          )}
          <ErrorNote message={error} />
          <Button className="w-full py-3" disabled={busy || !(Number(amount) > 0)} onClick={pay}>Record payment</Button>
        </div>
      )}
    </Sheet>
  );
}

function DiscountSheet({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: (o: Order) => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet title="Discount" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
          try {
            const r = await api<{ order: Order }>(`/orders/${order.id}/discount`, { method: "POST", body: { pct: Number(f.pct), reason: f.reason || undefined } });
            onDone(r.order);
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        <div className="flex flex-wrap gap-2">
          {[0, 5, 10, 15, 20].map((p) => (
            <label key={p} className="cursor-pointer">
              <input type="radio" name="pct" value={p} defaultChecked={Number(order.discount_pct) === p} className="peer sr-only" />
              <span className="block rounded-lg border border-stone-200 px-3 py-1.5 text-sm peer-checked:border-brand-500 peer-checked:bg-brand-50">{p}%</span>
            </label>
          ))}
        </div>
        <Field label="Reason"><Input name="reason" defaultValue={order.discount_pct !== "0.00" ? "" : ""} placeholder="e.g. regular guest" /></Field>
        <ErrorNote message={error} />
        <Button type="submit" className="w-full">Apply</Button>
      </form>
    </Sheet>
  );
}

/** "Rate your visit" with a QR code to the guest's feedback page, printed at the foot of the bill. */
function FeedbackQr({ token }: { token: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const url = typeof window === "undefined" ? "" : `${window.location.origin}/f/${token}`;
  useEffect(() => {
    import("qrcode").then((QR) => QR.toDataURL(url, { margin: 1, width: 160 })).then(setSrc).catch(() => setSrc(null));
  }, [url]);
  return (
    <div className="mt-3 border-t border-dashed border-stone-400 pt-3 text-center">
      <div>How was your visit? Scan to rate us:</div>
      {src && <img src={src} alt="QR code to rate your visit" className="mx-auto my-1 h-28 w-28" />}
      <div className="break-all text-[10px]">{url}</div>
    </div>
  );
}

/** GST bill layout that prints cleanly on an 80 mm thermal printer through the browser. */
export function ReceiptSheet({ order, thermal = false, onClose }: { order: Order; thermal?: boolean; onClose: () => void }) {
  const [sent, setSent] = useState<string | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);
  /** With a bill printer, "Print" sends a duplicate to it; the browser's print stays available. */
  async function printThermal() {
    setPrintError(null);
    try {
      await api(`/print/orders/${order.id}/bill`, { method: "POST" });
      setSent("Sent to the bill printer (marked DUPLICATE).");
    } catch (e) {
      setPrintError((e as Error).message);
    }
  }
  const lines = order.items.filter((i) => i.status !== "void" && i.status !== "pending");
  return (
    <Sheet title={order.status === "paid" ? "Receipt" : "Bill"} onClose={onClose}>
      <div id="receipt" className="mx-auto max-w-[300px] font-mono text-xs leading-relaxed">
        <div className="text-center">
          <div className="text-sm font-bold">{order.tenant_name}</div>
          <div>{order.outlet_name}</div>
          {order.outlet_address && <div>{order.outlet_address}</div>}
          {order.outlet_gstin && <div>GSTIN {order.outlet_gstin}</div>}
          <div className="mt-1">TAX INVOICE</div>
        </div>
        <div className="my-2 border-t border-dashed border-stone-400" />
        <div className="flex justify-between"><span>Bill {order.invoice_no ?? "—"}</span><span>#{order.order_no}</span></div>
        <div className="flex justify-between">
          <span>{order.table_name ? `Table ${order.table_name}` : order.type}</span>
          <span>{new Date(order.billed_at ?? order.created_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}</span>
        </div>
        <div className="my-2 border-t border-dashed border-stone-400" />
        {lines.map((i) => (
          <div key={i.id} className="flex justify-between gap-2">
            <span>
              {i.qty} {i.name}{i.variant_name ? ` (${i.variant_name})` : ""}{i.addons.length ? ` +${i.addons.map((a) => a.name).join(",")}` : ""}
              <ComboLines parts={i.combo} className="pl-3 text-[11px]" />
            </span>
            <span className="tabular-nums">{lineTotal(i).toFixed(2)}</span>
          </div>
        ))}
        <div className="my-2 border-t border-dashed border-stone-400" />
        <Totals order={order} />
        {order.payments.length > 0 && (
          <>
            <div className="my-2 border-t border-dashed border-stone-400" />
            {order.payments.map((p) => (
              <div key={p.id} className="flex justify-between"><span className="uppercase">{p.method}</span><span>{Number(p.amount).toFixed(2)}</span></div>
            ))}
            {Number(order.tip_total) > 0 && <div className="flex justify-between"><span>Tip</span><span>{Number(order.tip_total).toFixed(2)}</span></div>}
          </>
        )}
        <div className="mt-3 text-center">Thank you! Visit again.</div>
        {order.feedback_on && order.feedback_token && <FeedbackQr token={order.feedback_token} />}
      </div>
      {thermal ? (
        <div className="mt-4 space-y-2">
          <Button className="w-full" onClick={printThermal}>Print on bill printer</Button>
          <Button variant="ghost" className="w-full" onClick={() => window.print()}>Print from this screen instead</Button>
          {sent && <p className="text-center text-sm text-green-700">{sent}</p>}
          <ErrorNote message={printError} />
        </div>
      ) : (
        <Button className="mt-4 w-full" onClick={() => window.print()}>Print</Button>
      )}
    </Sheet>
  );
}
