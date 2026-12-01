"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatINR, type Branding } from "@ros/shared";
import { CartList, FoodDot, OptionsSheet, Sheet, newCartLine, toLineInput } from "@/components/menu";
import { Button, ErrorNote, Input } from "@/components/ui";
import { API_BASE, api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { openCheckout } from "@/lib/razorpay";
import type { CartLine, MenuCategory, MenuItem } from "@/lib/types";
import { cartLinePrice } from "@/lib/types";

interface GuestOrderItem { id: string; name: string; variant: string | null; addons: { name: string; price: number }[]; qty: number; unit_price: string; status: string }
interface GuestData {
  info: { restaurant: string; outlet: string; address: string | null; table_name: string; qr_order_mode: "auto" | "approve"; service_charge_pct: string };
  menu: MenuCategory[];
  order: null | { id: string; order_no: number; status: string; subtotal: string; discount: string; service_charge: string; tax_total: string; round_off: string; total: string; paid_total: string; items: GuestOrderItem[] };
  openRequests: string[];
  onlinePay: boolean;
  /** false = view-only menu: waiters take every order. */
  guestOrdering: boolean;
  branding: Branding | null;
}

const STATUS_TEXT: Record<string, string> = {
  pending: "Waiting for staff to confirm",
  new: "Sent to kitchen",
  preparing: "Being cooked",
  ready: "Ready — on its way",
  served: "Served",
};

export default function GuestMenuPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<GuestData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [choosing, setChoosing] = useState<MenuItem | null>(null);
  const [view, setView] = useState<"menu" | "cart" | "order">("menu");
  const [vegOnly, setVegOnly] = useState(false);
  const [q, setQ] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState(false);
  const [paidThanks, setPaidThanks] = useState(false);

  async function payOnline(tip: number) {
    setPaying(false);
    setBusy(true);
    try {
      const start = await api<{ keyId: string; providerOrderId: string; amountPaise: number; name: string; description: string }>(
        `/public/t/${token}/pay`, { method: "POST", body: { tip } },
      );
      const result = await openCheckout(start);
      if (!result) {
        flash("Payment cancelled. You can try again or pay at the counter.");
        return;
      }
      await api(`/public/t/${token}/pay/verify`, { method: "POST", body: result });
      setPaidThanks(true);
      load();
    } catch (e) {
      flash((e as Error).message);
      load();
    } finally {
      setBusy(false);
    }
  }

  const load = useCallback(async () => {
    try {
      setData(await api<GuestData>(`/public/t/${token}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);
  useLive(() => load(), { qrToken: token });

  const flash = (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 2500); };

  const add = (item: MenuItem) => {
    if (item.variants.length || item.addons.length) return setChoosing(item);
    setCart((c) => {
      const same = c.find((l) => l.item.id === item.id && !l.variant && !l.addons.length && !l.notes);
      return same ? c.map((l) => (l === same ? { ...l, qty: l.qty + 1 } : l)) : [...c, newCartLine(item, null, [])];
    });
  };
  const countInCart = (id: string) => cart.filter((l) => l.item.id === id).reduce((s, l) => s + l.qty, 0);

  async function placeOrder() {
    setBusy(true);
    try {
      const r = await api<{ needsApproval: boolean }>(`/public/t/${token}/orders`, { method: "POST", body: { items: cart.map(toLineInput) } });
      setCart([]);
      setView("order");
      flash(r.needsApproval ? "Order placed! Staff will confirm it shortly." : "Order sent to the kitchen!");
      load();
    } catch (e) {
      flash((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function request(type: "call_waiter" | "bill" | "water") {
    try {
      await api(`/public/t/${token}/requests`, { method: "POST", body: { type } });
      flash(type === "bill" ? "We'll bring your bill." : type === "water" ? "Water is on its way." : "A waiter is coming.");
      load();
    } catch (e) {
      flash((e as Error).message);
    }
  }

  const categories = useMemo(() => {
    const query = q.trim().toLowerCase();
    return (data?.menu ?? [])
      .map((c) => ({ ...c, items: c.items.filter((i) => (!vegOnly || i.food_type === "veg") && (!query || i.name.toLowerCase().includes(query))) }))
      .filter((c) => c.items.length);
  }, [data, vegOnly, q]);

  if (error) return <div className="grid min-h-screen place-items-center p-6 text-center"><div><div className="text-4xl">🍽️</div><p className="mt-3 text-stone-600">{error}</p></div></div>;
  if (!data) return <div className="p-10 text-center text-sm text-stone-500">Loading menu…</div>;

  const cartTotal = cart.reduce((s, l) => s + cartLinePrice(l), 0);
  const cartCount = cart.reduce((s, l) => s + l.qty, 0);
  const order = data.order;

  return (
    <div className="mx-auto min-h-screen max-w-lg bg-stone-50 pb-28">
      <header className="sticky top-0 z-10 bg-white/95 px-4 pb-3 pt-4 shadow-sm backdrop-blur">
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2">
              {data.branding?.logoUrl && <img src={API_BASE + data.branding.logoUrl} alt="" className="h-8 w-8 rounded-lg object-cover" />}
              <h1 className="text-lg font-semibold leading-tight">{data.branding?.displayName || data.info.restaurant}</h1>
            </div>
            <p className="text-xs text-stone-500">{data.info.outlet} · Table {data.info.table_name}</p>
          </div>
          <div className="flex gap-1.5">
            <button onClick={() => request("call_waiter")} disabled={data.openRequests.includes("call_waiter")} className="rounded-full bg-stone-100 px-3 py-1.5 text-xs font-medium disabled:opacity-50">
              {data.openRequests.includes("call_waiter") ? "Waiter coming" : "🔔 Call waiter"}
            </button>
          </div>
        </div>
        <div className="mt-3 flex gap-2">
          {(["menu", "order"] as const).map((v) => (
            <button key={v} onClick={() => setView(v)} className={`flex-1 rounded-lg py-1.5 text-sm font-medium ${view === v || (v === "menu" && view === "cart") ? "bg-stone-900 text-white" : "bg-stone-100"}`}>
              {v === "menu" ? "Menu" : `My order${order ? ` · ${formatINR(order.total)}` : ""}`}
            </button>
          ))}
        </div>
      </header>

      {view !== "order" && (
        <main className="px-4 pt-3">
          {!data.guestOrdering && (
            <div className="mb-3 flex items-center justify-between gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
              <span>Browse the menu. Your waiter will take your order.</span>
              <button
                onClick={() => request("call_waiter")}
                disabled={data.openRequests.includes("call_waiter")}
                className="shrink-0 rounded-lg bg-white px-3 py-1.5 font-medium ring-1 ring-amber-300 disabled:opacity-60"
              >
                {data.openRequests.includes("call_waiter") ? "Waiter coming" : "Call waiter"}
              </button>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
            <label className="flex shrink-0 items-center gap-1.5 text-sm">
              <input type="checkbox" className="accent-green-600" checked={vegOnly} onChange={(e) => setVegOnly(e.target.checked)} /> Veg only
            </label>
          </div>
          <nav className="sticky top-[104px] z-[5] -mx-4 mt-3 flex gap-1.5 overflow-x-auto bg-stone-50 px-4 py-2">
            {categories.map((c) => (
              <a key={c.id} href={`#c-${c.id}`} className="shrink-0 rounded-full bg-white px-3 py-1 text-sm ring-1 ring-stone-200">{c.name}</a>
            ))}
          </nav>
          {categories.map((c) => (
            <section key={c.id} id={`c-${c.id}`} className="scroll-mt-40 pt-3">
              <h2 className="mb-2 text-base font-semibold">{c.name}</h2>
              <div className="divide-y divide-stone-200 rounded-xl bg-white px-3 shadow-sm ring-1 ring-stone-100">
                {c.items.map((i) => {
                  const n = countInCart(i.id);
                  return (
                    <div key={i.id} className="flex items-start justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5"><FoodDot type={i.food_type} /><span className="font-medium">{i.name}</span></div>
                        <div className="mt-0.5 text-sm tabular-nums">
                          {i.variants.length ? `from ${formatINR(Math.min(...i.variants.map((v) => Number(v.price))))}` : formatINR(i.price)}
                        </div>
                        {i.description && <p className="mt-1 text-xs text-stone-500">{i.description}</p>}
                      </div>
                      {!data.guestOrdering ? (
                        i.is_available ? null : <span className="shrink-0 text-xs font-medium text-stone-400">Sold out</span>
                      ) : i.is_available ? (
                        <button onClick={() => add(i)} className="shrink-0 rounded-lg border border-green-600 bg-white px-4 py-1.5 text-sm font-semibold text-green-700 shadow-sm">
                          {n ? `${n} added +` : "ADD"}
                        </button>
                      ) : (
                        <span className="shrink-0 text-xs font-medium text-stone-400">Sold out</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
          <p className="py-6 text-center text-xs text-stone-400">Prices exclude GST{Number(data.info.service_charge_pct) > 0 ? ` and ${Number(data.info.service_charge_pct)}% service charge` : ""}.</p>
        </main>
      )}

      {view === "order" && (
        <main className="space-y-3 px-4 pt-4">
          {paidThanks && !order ? (
            <div className="rounded-xl bg-white p-8 text-center shadow-sm">
              <div className="text-4xl">✅</div>
              <p className="mt-2 text-lg font-semibold">Payment received</p>
              <p className="mt-1 text-sm text-stone-500">Thank you for dining with {data.info.restaurant}! Your receipt is with the staff.</p>
            </div>
          ) : !order ? (
            <p className="rounded-xl bg-white p-8 text-center text-sm text-stone-500 shadow-sm">You haven't ordered yet.</p>
          ) : (
            <>
              <div className="rounded-xl bg-white p-4 shadow-sm">
                <div className="mb-2 text-sm text-stone-500">Order #{order.order_no}</div>
                <ul className="divide-y divide-stone-100">
                  {order.items.map((i) => (
                    <li key={i.id} className="flex justify-between gap-2 py-2 text-sm">
                      <div>
                        <div className="font-medium">{i.qty} × {i.name}{i.variant ? ` (${i.variant})` : ""}</div>
                        <div className={`text-xs ${i.status === "ready" ? "text-green-700" : i.status === "pending" ? "text-amber-700" : "text-stone-500"}`}>{STATUS_TEXT[i.status]}</div>
                      </div>
                      <span className="tabular-nums">{formatINR(i.qty * (Number(i.unit_price) + i.addons.reduce((s, a) => s + Number(a.price), 0)))}</span>
                    </li>
                  ))}
                </ul>
                {Number(order.total) > 0 && (
                  <div className="mt-3 space-y-0.5 border-t border-stone-100 pt-3 text-sm">
                    <Row label="Subtotal" value={order.subtotal} />
                    {Number(order.discount) > 0 && <Row label="Discount" value={-Number(order.discount)} />}
                    {Number(order.service_charge) > 0 && <Row label="Service charge" value={order.service_charge} />}
                    <Row label="GST" value={order.tax_total} />
                    {Number(order.round_off) !== 0 && <Row label="Round off" value={order.round_off} />}
                    <Row label="Total" value={order.total} strong />
                  </div>
                )}
              </div>
              {data.onlinePay && Number(order.total) > Number(order.paid_total) && (
                order.items.some((i) => i.status === "pending") ? (
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-center text-sm text-amber-800">You can pay online once staff confirm your latest items.</p>
                ) : (
                  <Button className="w-full bg-green-700 py-3 hover:bg-green-800" disabled={busy} onClick={() => setPaying(true)}>
                    {busy ? "Opening payment…" : `Pay online · ${formatINR(Number(order.total) - Number(order.paid_total))}`}
                  </Button>
                )
              )}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={() => request("water")} disabled={data.openRequests.includes("water")}>💧 Water</Button>
                <Button onClick={() => request("bill")} disabled={data.openRequests.includes("bill") || order.status !== "open" && order.status !== "billed"}>
                  {data.openRequests.includes("bill") ? "Bill requested" : "🧾 Ask for bill"}
                </Button>
              </div>
              <Button variant="ghost" className="w-full" onClick={() => setView("menu")}>{data.guestOrdering ? "+ Order more" : "Back to menu"}</Button>
            </>
          )}
        </main>
      )}

      {cartCount > 0 && view !== "order" && (
        <div className="fixed inset-x-0 bottom-0 z-20 mx-auto max-w-lg p-3">
          <button onClick={() => setView("cart")} className="flex w-full items-center justify-between rounded-xl bg-green-700 px-4 py-3.5 text-white shadow-lg">
            <span className="text-sm font-medium">{cartCount} item{cartCount > 1 ? "s" : ""} · {formatINR(cartTotal)}</span>
            <span className="font-semibold">View cart →</span>
          </button>
        </div>
      )}

      {view === "cart" && (
        <Sheet title="Your cart" onClose={() => setView("menu")}>
          <CartList lines={cart} onChange={(l) => { setCart(l); if (!l.length) setView("menu"); }} />
          <p className="mt-2 text-xs text-stone-500">
            {data.info.qr_order_mode === "approve" ? "Staff will confirm your order before it goes to the kitchen." : "Your order goes straight to the kitchen."}
          </p>
          <Button className="mt-4 w-full bg-green-700 py-3 hover:bg-green-800" disabled={busy} onClick={placeOrder}>Place order · {formatINR(cartTotal)}</Button>
        </Sheet>
      )}

      {paying && order && (
        <TipSheet due={Number(order.total) - Number(order.paid_total)} onClose={() => setPaying(false)} onPay={payOnline} />
      )}

      {choosing && <OptionsSheet item={choosing} onClose={() => setChoosing(null)} onConfirm={(l) => { setCart((c) => [...c, l]); setChoosing(null); }} />}

      {toast && (
        <div className="fixed inset-x-0 top-4 z-50 mx-auto w-fit max-w-[90%] rounded-full bg-stone-900 px-4 py-2 text-sm text-white shadow-lg" role="status">{toast}</div>
      )}
      <ErrorNote message={null} />
    </div>
  );
}

function TipSheet({ due, onClose, onPay }: { due: number; onClose: () => void; onPay: (tip: number) => void }) {
  const options = [0, 5, 10].map((pct) => ({ pct, amount: Math.round((due * pct) / 100) }));
  const [tip, setTip] = useState(0);
  const [custom, setCustom] = useState("");
  const chosen = custom ? Math.max(0, Math.round(Number(custom) || 0)) : tip;
  return (
    <Sheet title="Add a tip for the staff?" onClose={onClose}>
      <div className="grid grid-cols-3 gap-2">
        {options.map((o) => (
          <button
            key={o.pct}
            onClick={() => { setTip(o.amount); setCustom(""); }}
            className={`rounded-lg border py-2.5 text-sm ${!custom && tip === o.amount ? "border-green-600 bg-green-50 font-semibold text-green-800" : "border-stone-200"}`}
          >
            {o.pct ? `${o.pct}% · ${formatINR(o.amount)}` : "No tip"}
          </button>
        ))}
      </div>
      <div className="mt-3"><Input type="number" min={0} inputMode="numeric" placeholder="Other amount (₹)" value={custom} onChange={(e) => setCustom(e.target.value)} /></div>
      <Button className="mt-4 w-full bg-green-700 py-3 hover:bg-green-800" onClick={() => onPay(chosen)}>
        Pay {formatINR(due + chosen)}
      </Button>
      <p className="mt-2 text-center text-xs text-stone-500">Secured by Razorpay · UPI, cards, wallets</p>
    </Sheet>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string | number; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? "pt-1 text-base font-semibold" : "text-stone-600"}`}>
      <span>{label}</span><span className="tabular-nums">{formatINR(value)}</span>
    </div>
  );
}
