"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ALLERGENS, SPICE_LABELS, allergenLabel, dietTagLabel, formatINR, type Branding } from "@ros/shared";
import { CartList, ComboLines, FoodDot, OptionsSheet, Sheet, newCartLine, toLineInput } from "@/components/menu";
import { Button, ErrorNote, Input } from "@/components/ui";
import { API_BASE, api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { openCheckout } from "@/lib/razorpay";
import type { CartLine, ComboPart, MenuCategory, MenuItem } from "@/lib/types";
import { cartLinePrice, needsOptions, suggestionsFor } from "@/lib/types";

interface GuestOrderItem { id: string; name: string; variant: string | null; addons: { name: string; price: number }[]; qty: number; unit_price: string; status: string; combo?: ComboPart[] }
interface GuestData {
  info: { restaurant: string; outlet: string; address: string | null; table_name: string; kitchen_screen: boolean; service_charge_pct: string };
  menu: MenuCategory[];
  order: null | { id: string; order_no: number; status: string; subtotal: string; discount: string; service_charge: string; tax_total: string; round_off: string; total: string; paid_total: string; items: GuestOrderItem[] };
  openRequests: string[];
  onlinePay: boolean;
  /** The restaurant's counter is offline: ordering and paying from the phone wait. */
  paused?: boolean;
  /** The table's order was just paid: the guests can rate their visit. */
  feedback: { token: string; order_no: number } | null;
  /** false = view-only menu: waiters take every order. */
  guestOrdering: boolean;
  branding: Branding | null;
}

const STATUS_TEXT: Record<string, string> = {
  pending: "In the kitchen",
  new: "In the kitchen",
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
  const [choosingUpsell, setChoosingUpsell] = useState<string | undefined>(undefined);
  // The dish just added, for the "Goes well with" panel.
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [view, setView] = useState<"menu" | "cart" | "order">("menu");
  const [vegOnly, setVegOnly] = useState(false);
  // Guest filters: show only Jain / vegan dishes, and hide dishes containing chosen allergens.
  const [diet, setDiet] = useState<string[]>([]);
  const [avoid, setAvoid] = useState<string[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);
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

  /** upsellOf: the dish whose "goes well with" suggestion this came from. */
  const add = (item: MenuItem, upsellOf?: string) => {
    if (needsOptions(item)) {
      setChoosingUpsell(upsellOf);
      return setChoosing(item);
    }
    setCart((c) => {
      const same = c.find((l) => l.item.id === item.id && !l.variant && !l.addons.length && !l.notes && l.upsellOf === upsellOf);
      return same ? c.map((l) => (l === same ? { ...l, qty: l.qty + 1 } : l)) : [...c, { ...newCartLine(item, null, []), upsellOf }];
    });
    // After a dish (not a suggestion) is added, offer what goes well with it.
    setJustAdded(upsellOf ? null : item.id);
  };
  const countInCart = (id: string) => cart.filter((l) => l.item.id === id).reduce((s, l) => s + l.qty, 0);

  async function placeOrder() {
    setBusy(true);
    try {
      await api(`/public/t/${token}/orders`, { method: "POST", body: { items: cart.map(toLineInput) } });
      setCart([]);
      setView("order");
      flash("Order sent to the kitchen!");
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
      .map((c) => ({ ...c, items: c.items.filter((i) => (!vegOnly || i.food_type === "veg") && (!query || i.name.toLowerCase().includes(query))
        && diet.every((t) => i.diet_tags?.includes(t)) && !avoid.some((a) => i.allergens?.includes(a))) }))
      .filter((c) => c.items.length);
  }, [data, vegOnly, q, diet, avoid]);

  if (error) return <div className="grid min-h-screen place-items-center p-6 text-center"><div><div className="text-4xl">🍽️</div><p className="mt-3 text-stone-600">{error}</p></div></div>;
  if (!data) return <div className="p-10 text-center text-sm text-stone-500">Loading menu…</div>;

  const cartTotal = cart.reduce((s, l) => s + cartLinePrice(l), 0);
  const cartCount = cart.reduce((s, l) => s + l.qty, 0);
  const allItems = new Map(data.menu.flatMap((c) => c.items).map((i) => [i.id, i]));
  // "Add something to go with it?" in the cart: suggestions for what is in the cart, not already in it.
  const cartSuggestions = suggestionsFor(data.menu, cart.map((l) => l.item.id), cart.map((l) => l.item.id), 3);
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

      {data.paused && (
        <div className="mx-4 mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200" role="status">
          The restaurant's counter is offline for a moment, so ordering and paying from your phone are paused. Your waiter can take your order.
        </div>
      )}

      {data.feedback && !order && (
        <a href={`/f/${data.feedback.token}?from=qr`} className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <span><b>How was everything?</b> Rate your visit in a few taps.</span>
          <span className="shrink-0 rounded-lg bg-white px-3 py-1.5 font-medium ring-1 ring-amber-300">★ Rate</span>
        </a>
      )}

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
          <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
            {(["jain", "vegan"] as const).map((t) => (
              <button key={t} onClick={() => setDiet((d) => (d.includes(t) ? d.filter((x) => x !== t) : [...d, t]))} aria-pressed={diet.includes(t)}
                className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ring-1 ${diet.includes(t) ? "bg-green-700 text-white ring-green-700" : "bg-white text-stone-700 ring-stone-200"}`}>
                {dietTagLabel(t)}
              </button>
            ))}
            <button onClick={() => setFilterOpen(true)} aria-pressed={avoid.length > 0}
              className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ring-1 ${avoid.length ? "bg-amber-600 text-white ring-amber-600" : "bg-white text-stone-700 ring-stone-200"}`}>
              {avoid.length ? `Avoiding ${avoid.length} allergen${avoid.length > 1 ? "s" : ""}` : "Allergies?"}
            </button>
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
                        <div className="flex items-center gap-1.5">
                          <FoodDot type={i.food_type} />
                          {(i.diet_tags ?? []).filter((t) => t === "chefs_special" || t === "new").map((t) => (
                            <span key={t} className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">{dietTagLabel(t)}</span>
                          ))}
                        </div>
                        <div className="mt-0.5 font-medium">{i.name}</div>
                        <div className="mt-0.5 text-sm tabular-nums">
                          {i.variants.length ? `from ${formatINR(Math.min(...i.variants.map((v) => Number(v.price))))}` : formatINR(i.price)}
                        </div>
                        {i.description && <p className="mt-1 text-xs text-stone-500">{i.description}</p>}
                        <GuestDishTags item={i} />
                      </div>
                      <div className="flex shrink-0 flex-col items-center">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {i.photo_url && <img src={API_BASE + i.photo_url} alt={i.name} loading="lazy" className="h-24 w-24 rounded-xl object-cover" />}
                        <div className={i.photo_url ? "-mt-4" : ""}>
                          {!data.guestOrdering ? (
                            i.is_available ? null : <span className="rounded bg-white px-2 text-xs font-medium text-stone-400">Sold out</span>
                          ) : i.is_available ? (
                            <button onClick={() => add(i)} className="rounded-lg border border-green-600 bg-white px-4 py-1.5 text-sm font-semibold text-green-700 shadow-sm">
                              {n ? `${n} added +` : "ADD"}
                            </button>
                          ) : (
                            <span className="rounded bg-white px-2 text-xs font-medium text-stone-400">Sold out</span>
                          )}
                        </div>
                      </div>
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
                        <ComboLines parts={i.combo} />
                        <div className={`text-xs ${i.status === "ready" ? "text-green-700" : i.status === "new" || i.status === "preparing" ? "text-amber-700" : "text-stone-500"}`}>{STATUS_TEXT[i.status]}</div>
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
              {data.onlinePay && !data.paused && Number(order.total) > Number(order.paid_total) && (
                <Button className="w-full bg-green-700 py-3 hover:bg-green-800" disabled={busy} onClick={() => setPaying(true)}>
                  {busy ? "Opening payment…" : `Pay online · ${formatINR(Number(order.total) - Number(order.paid_total))}`}
                </Button>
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
          {justAdded && view === "menu" && (
            <SuggestStrip
              title={`Goes well with ${allItems.get(justAdded)?.name ?? "your dish"}`}
              suggestions={suggestionsFor(data.menu, [justAdded], cart.map((l) => l.item.id), 3)}
              onAdd={(s) => add(s.item, s.upsellOf)}
              onClose={() => setJustAdded(null)}
            />
          )}
          <button onClick={() => setView("cart")} className="flex w-full items-center justify-between rounded-xl bg-green-700 px-4 py-3.5 text-white shadow-lg">
            <span className="text-sm font-medium">{cartCount} item{cartCount > 1 ? "s" : ""} · {formatINR(cartTotal)}</span>
            <span className="font-semibold">View cart →</span>
          </button>
        </div>
      )}

      {view === "cart" && (
        <Sheet title="Your cart" onClose={() => setView("menu")}>
          <CartList lines={cart} onChange={(l) => { setCart(l); if (!l.length) setView("menu"); }} />
          {cartSuggestions.length > 0 && (
            <div className="mt-3">
              <SuggestStrip title="Add something to go with it?" suggestions={cartSuggestions} onAdd={(s) => add(s.item, s.upsellOf)} />
            </div>
          )}
          <p className="mt-2 text-xs text-stone-500">
            Your order goes straight to the kitchen. You can follow it under “Your order”.
          </p>
          <Button className="mt-4 w-full bg-green-700 py-3 hover:bg-green-800" disabled={busy || !!data.paused} onClick={placeOrder}>{data.paused ? "Ordering paused: ask your waiter" : `Place order · ${formatINR(cartTotal)}`}</Button>
        </Sheet>
      )}

      {paying && order && (
        <TipSheet due={Number(order.total) - Number(order.paid_total)} onClose={() => setPaying(false)} onPay={payOnline} />
      )}

      {choosing && (
        <OptionsSheet
          item={choosing}
          onClose={() => setChoosing(null)}
          onConfirm={(l) => {
            setCart((c) => [...c, { ...l, upsellOf: choosingUpsell }]);
            setJustAdded(choosingUpsell ? null : choosing.id);
            setChoosing(null);
            setChoosingUpsell(undefined);
          }}
        />
      )}

      {filterOpen && (
        <Sheet title="Hide dishes that contain" onClose={() => setFilterOpen(false)}>
          <div className="flex flex-wrap gap-2">
            {ALLERGENS.map((a) => {
              const on = avoid.includes(a.key);
              return (
                <button key={a.key} aria-pressed={on} onClick={() => setAvoid((v) => (on ? v.filter((x) => x !== a.key) : [...v, a.key]))}
                  className={`rounded-full px-3 py-1.5 text-sm ring-1 ${on ? "bg-amber-600 font-medium text-white ring-amber-600" : "bg-white text-stone-700 ring-stone-200"}`}>
                  {a.label}
                </button>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-stone-500">
            Based on what the restaurant has listed for each dish. If you have a serious allergy, please also tell your waiter.
          </p>
          <div className="mt-4 flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={() => setAvoid([])}>Clear</Button>
            <Button className="flex-1 bg-green-700 hover:bg-green-800" onClick={() => setFilterOpen(false)}>Show dishes</Button>
          </div>
        </Sheet>
      )}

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

/** "Goes well with …": one-tap add for suggested dishes. */
function SuggestStrip({ title, suggestions, onAdd, onClose }: {
  title: string;
  suggestions: { item: MenuItem; upsellOf: string }[];
  onAdd: (s: { item: MenuItem; upsellOf: string }) => void;
  onClose?: () => void;
}) {
  if (!suggestions.length) return null;
  return (
    <div className="mb-2 rounded-xl bg-white p-3 shadow-lg ring-1 ring-stone-200">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-semibold">{title}</span>
        {onClose && <button onClick={onClose} aria-label="Close suggestions" className="px-1 text-lg leading-none text-stone-400">×</button>}
      </div>
      <div className="flex gap-2 overflow-x-auto">
        {suggestions.map((s) => (
          <button key={s.item.id} onClick={() => onAdd(s)}
            className="flex w-28 shrink-0 flex-col overflow-hidden rounded-lg text-left ring-1 ring-stone-200">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {s.item.photo_url ? <img src={API_BASE + s.item.photo_url} alt="" className="h-16 w-full object-cover" /> : <div className="grid h-16 place-items-center bg-stone-50"><FoodDot type={s.item.food_type} /></div>}
            <span className="truncate px-2 pt-1 text-xs font-medium">{s.item.name}</span>
            <span className="flex items-center justify-between px-2 pb-1.5 text-xs">
              <span className="tabular-nums text-stone-600">{formatINR(s.item.variants.length ? Math.min(...s.item.variants.map((v) => Number(v.price))) : s.item.price)}</span>
              <span className="font-semibold text-green-700">+ Add</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Jain / vegan, spice level and allergens under a dish on the guest menu. */
function GuestDishTags({ item }: { item: MenuItem }) {
  const diet = (item.diet_tags ?? []).filter((t) => t === "jain" || t === "vegan").map(dietTagLabel);
  const spice = item.spice_level ? `${"🌶".repeat(item.spice_level)} ${SPICE_LABELS[item.spice_level]}` : null;
  if (!diet.length && !spice && !item.allergens?.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {diet.map((d) => <span key={d} className="rounded bg-green-50 px-1.5 py-0.5 text-[11px] font-medium text-green-800">{d}</span>)}
      {spice && <span className="rounded bg-red-50 px-1.5 py-0.5 text-[11px] text-red-700">{spice}</span>}
      {item.allergens?.length ? (
        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-900">Contains {item.allergens.map(allergenLabel).join(", ").toLowerCase()}</span>
      ) : null}
    </div>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string | number; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? "pt-1 text-base font-semibold" : "text-stone-600"}`}>
      <span>{label}</span><span className="tabular-nums">{formatINR(value)}</span>
    </div>
  );
}
