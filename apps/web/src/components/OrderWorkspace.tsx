"use client";

import { useEffect, useState } from "react";
import { formatINR, type Permission, type SessionUser } from "@ros/shared";
import { api } from "@/lib/api";
import type { CartLine, MenuCategory, Order, OrderItem } from "@/lib/types";
import { cartLinePrice, lineTotal } from "@/lib/types";
import { CartList, FoodDot, MenuPicker, Sheet, toLineInput } from "./menu";
import { Badge, Button, ErrorNote, Field, Input } from "./ui";

export type Target =
  | { kind: "order"; orderId: string }
  | { kind: "new"; type: "dine_in"; tableId: string; tableName: string }
  | { kind: "new"; type: "takeaway" | "delivery" };

const STATUS_TONE = { pending: "amber", new: "stone", preparing: "brand", ready: "green", served: "stone", void: "red" } as const;
const STATUS_LABEL = { pending: "Awaiting approval", new: "Sent", preparing: "Cooking", ready: "Ready", served: "Served", void: "Void" } as const;

/** Taking and managing one order: menu on one side, the ticket and actions on the other. */
export function OrderWorkspace({
  user, outletId, target, menu, refreshKey, onClose, onOpened,
}: {
  user: SessionUser;
  outletId: string;
  target: Target;
  menu: MenuCategory[];
  refreshKey: number;
  onClose: () => void;
  onOpened: (orderId: string) => void;
}) {
  const can = (p: Permission) => user.permissions.includes(p);
  const [order, setOrder] = useState<Order | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<null | "pay" | "discount" | "receipt" | "customer" | { void: OrderItem }>(null);
  const [mobileView, setMobileView] = useState<"menu" | "ticket">("ticket");
  const orderId = target.kind === "order" ? target.orderId : null;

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
  const pending = live.filter((i) => i.status === "pending");
  const cartTotal = cart.reduce((s, l) => s + cartLinePrice(l), 0);
  const title = order
    ? `${order.table_name ? `Table ${order.table_name}` : order.type === "takeaway" ? "Takeaway" : "Delivery"} · #${order.order_no}`
    : target.kind === "new" && target.type === "dine_in" ? `Table ${target.tableName} · new order` : `New ${target.kind === "new" ? target.type : ""}`;
  const isOpen = !order || order.status === "open";
  const due = order ? Number(order.total) - Number(order.paid_total) : 0;

  return (
    <div className="grid min-h-0 gap-4 lg:h-[calc(100vh-9rem)] lg:grid-cols-[1fr_400px]">
      {/* Mobile switcher */}
      <div className="flex gap-2 lg:hidden">
        <Button variant={mobileView === "ticket" ? "primary" : "secondary"} className="flex-1" onClick={() => setMobileView("ticket")}>
          Ticket{cart.length ? ` (${cart.length} new)` : ""}
        </Button>
        {isOpen && <Button variant={mobileView === "menu" ? "primary" : "secondary"} className="flex-1" onClick={() => setMobileView("menu")}>Add items</Button>}
      </div>

      <section className={`min-h-0 ${mobileView === "menu" ? "" : "hidden"} lg:block`}>
        {isOpen ? (
          <MenuPicker menu={menu} onAdd={(l) => { setCart((c) => [...c, l]); }} />
        ) : (
          <div className="grid h-full place-items-center rounded-xl border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500">
            The bill is printed. {can("orders.void") ? "Reopen it to add items." : "Ask a manager to reopen it to add items."}
          </div>
        )}
      </section>

      <aside className={`flex min-h-0 flex-col rounded-xl border border-stone-200 bg-white shadow-sm ${mobileView === "ticket" ? "" : "hidden"} lg:flex`}>
        <header className="flex items-center justify-between gap-2 border-b border-stone-100 px-4 py-3">
          <div>
            <h2 className="font-semibold">{title}</h2>
            {order && (
              <p className="text-xs text-stone-500">
                {order.status === "billed" ? `Bill ${order.invoice_no}` : order.status}
                {order.customer_name ? ` · ${order.customer_name}` : ""}
                {order.source === "qr" ? " · QR order" : ""}
              </p>
            )}
          </div>
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
          {pending.length > 0 && (
            <div className="my-2 rounded-lg bg-amber-50 p-3 ring-1 ring-amber-200">
              <p className="text-sm font-medium text-amber-900">Guest added {pending.length} item{pending.length > 1 ? "s" : ""} from the QR menu</p>
              <div className="mt-2 flex gap-2">
                <Button disabled={busy} onClick={() => run(() => api(`/orders/${order!.id}/approve`, { method: "POST" }))}>Accept & send to kitchen</Button>
              </div>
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
                    {i.addons.length > 0 && <div className="text-xs text-stone-500">+ {i.addons.map((a) => a.name).join(", ")}</div>}
                    {i.notes && <div className="text-xs italic text-stone-500">“{i.notes}”</div>}
                    <div className="mt-1 flex items-center gap-1.5">
                      <Badge tone={STATUS_TONE[i.status]}>{STATUS_LABEL[i.status]}</Badge>
                      {i.kot_no && <span className="text-xs text-stone-400">KOT {i.kot_no}</span>}
                      {(i.status === "ready" || i.status === "new" || i.status === "preparing") && (
                        <button className="text-xs font-medium text-brand-700 hover:underline" onClick={() => run(() => api(`/kds/items/${i.id}`, { method: "PATCH", body: { status: "served" } }).then(() => api(`/orders/${order!.id}`)))}>
                          Mark served
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="text-sm tabular-nums">{formatINR(lineTotal(i))}</span>
                  {isOpen && i.status !== "void" && (i.status === "pending" || can("orders.void")) && (
                    <button className="text-xs text-red-600 hover:underline" onClick={() => setSheet({ void: i })}>
                      {i.status === "pending" ? "Reject" : "Void"}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {cart.length > 0 && (
            <div className="mt-3 rounded-lg border border-brand-100 bg-brand-50/50 p-3">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-brand-700">New items</div>
              <CartList lines={cart} onChange={setCart} />
            </div>
          )}

          {!order && !cart.length && <p className="py-10 text-center text-sm text-stone-500">Pick dishes from the menu to start the order.</p>}
        </div>

        <footer className="space-y-2 border-t border-stone-100 px-4 py-3">
          {order && Number(order.subtotal) > 0 && <Totals order={order} />}
          <ErrorNote message={error} />
          {cart.length > 0 ? (
            <Button
              className="w-full py-3"
              disabled={busy}
              onClick={() => (target.kind === "new" && target.type !== "dine_in" ? setSheet("customer") : send())}
            >
              Send to kitchen · {formatINR(cartTotal)}
            </Button>
          ) : order && (
            <div className="grid grid-cols-2 gap-2">
              {order.status === "open" && (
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
            </div>
          )}
        </footer>
      </aside>

      {sheet === "pay" && order && <PaymentSheet order={order} onClose={() => setSheet(null)} onPaid={(o) => { setOrder(o); setSheet(o.status === "paid" ? "receipt" : null); }} />}
      {sheet === "discount" && order && <DiscountSheet order={order} onClose={() => setSheet(null)} onDone={(o) => { setOrder(o); setSheet(null); }} />}
      {sheet === "receipt" && order && <ReceiptSheet order={order} onClose={() => setSheet(null)} />}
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
      {sheet && typeof sheet === "object" && "void" in sheet && order && (
        <Sheet title={`${sheet.void.status === "pending" ? "Reject" : "Void"} ${sheet.void.name}`} onClose={() => setSheet(null)}>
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
              <Input name="reason" required minLength={2} autoFocus defaultValue={sheet.void.status === "pending" ? "Not available" : ""} />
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

/** GST bill layout that prints cleanly on an 80 mm thermal printer through the browser. */
export function ReceiptSheet({ order, onClose }: { order: Order; onClose: () => void }) {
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
            <span>{i.qty} {i.name}{i.variant_name ? ` (${i.variant_name})` : ""}{i.addons.length ? ` +${i.addons.map((a) => a.name).join(",")}` : ""}</span>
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
      </div>
      <Button className="mt-4 w-full" onClick={() => window.print()}>Print</Button>
    </Sheet>
  );
}
