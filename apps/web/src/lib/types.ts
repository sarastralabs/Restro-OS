import { priceForChannel, type ChannelPrices, type FoodType, type ItemStatus, type OrderStatus, type OrderType, type PaymentMethod } from "@ros/shared";

export interface MenuVariant { id: string; name: string; price: string; channel_prices?: ChannelPrices }
export interface MenuAddon { id: string; name: string; price: string }
export interface MenuItem {
  id: string;
  category_id: string;
  name: string;
  description: string | null;
  price: string;
  base_price: string;
  tax_rate: string;
  food_type: FoodType;
  station: string;
  image_url: string | null;
  is_active: boolean;
  is_available: boolean;
  sort_order: number;
  /** Takeaway / delivery prices; missing = normal price. */
  channel_prices?: ChannelPrices;
  /** API path of the dish photo (prefix with API_BASE), or null. */
  photo_url?: string | null;
  allergens?: string[];
  diet_tags?: string[];
  spice_level?: number;
  /** Owner's "goes well with" for this dish, and the combined list to show (dish first, then its category). */
  suggest_ids?: string[];
  suggestions?: string[];
  /** Combo / set meal: its price covers one pick (or more) from each group. */
  is_combo?: boolean;
  combo_groups?: ComboGroup[];
  variants: MenuVariant[];
  addons: MenuAddon[];
}
export interface ComboOption { item_id: string; name: string; food_type: FoodType; extra_price: string; is_available: boolean }
export interface ComboGroup { id: string; name: string; min: number; max: number; options: ComboOption[] }
/** One dish inside a combo line, as stored on the order. */
export interface ComboPart { group: string; item_id: string; name: string; extra: number; food_type: FoodType }

export interface MenuCategory {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
  /** Serving hours "HH:MM" (both null = all day) and ISO weekdays 1–7 (null = every day). */
  available_from: string | null;
  available_to: string | null;
  available_days: number[] | null;
  /** Being served right now at the outlet the menu was loaded for. */
  open_now: boolean;
  /** Suggested with every dish in this category. */
  suggest_ids?: string[];
  items: MenuItem[];
}

/** Price of a dish or size for an order type. */
export const itemPrice = (item: MenuItem, variant: MenuVariant | null, channel: OrderType = "dine_in") =>
  variant ? priceForChannel(variant.price, variant.channel_prices, channel) : priceForChannel(item.price, item.channel_prices, channel);

/** "07:00–11:00, Mon–Fri" style label; null = all day, every day. */
export function servingLabel(c: Pick<MenuCategory, "available_from" | "available_to" | "available_days">): string | null {
  const days = c.available_days?.length && c.available_days.length < 7
    ? c.available_days.map((d) => ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][d - 1]).join(", ")
    : null;
  const hours = c.available_from ? `${c.available_from}–${c.available_to}` : null;
  return [hours, days].filter(Boolean).join(", ") || null;
}

export interface OrderItem {
  id: string;
  item_id: string;
  name: string;
  variant_name: string | null;
  addons: { id: string; name: string; price: number }[];
  qty: number;
  unit_price: string;
  tax_rate: string;
  station: string;
  food_type: FoodType | null;
  notes: string | null;
  status: ItemStatus;
  kot_no: number | null;
  kot_id: string | null;
  source: string;
  void_reason: string | null;
  combo?: ComboPart[];
}

export interface Payment { id: string; method: PaymentMethod; amount: string; tip: string; reference: string | null; created_at: string }

export interface Order {
  id: string;
  outlet_id: string;
  /** Guest feedback is on at this outlet: the bill carries a link to rate the visit. */
  feedback_on?: boolean;
  feedback_token?: string;
  /** Taken on a counter computer while offline: its offline number, and anything noted when it was uploaded. */
  offline_ref?: string | null;
  offline_issues?: string[] | null;
  order_no: number;
  type: OrderType;
  source: string;
  status: OrderStatus;
  table_id: string | null;
  table_name: string | null;
  guests: number | null;
  customer_name: string | null;
  /** The waiter or the guest asked the counter for the bill. */
  bill_requested?: boolean;
  customer_phone: string | null;
  waiter_name: string | null;
  invoice_no: string | null;
  discount_pct: string;
  subtotal: string;
  discount: string;
  service_charge: string;
  tax_total: string;
  round_off: string;
  total: string;
  paid_total: string;
  tip_total: string;
  created_at: string;
  billed_at: string | null;
  outlet_name: string;
  outlet_code: string;
  outlet_gstin: string | null;
  outlet_address: string | null;
  tenant_name: string;
  items: OrderItem[];
  payments: Payment[];
}

export interface FloorTable {
  id: string;
  name: string;
  area: string;
  seats: number;
  qr_token: string;
  order_id: string | null;
  order_no: number | null;
  order_status: OrderStatus | null;
  total: string | null;
  guests: number | null;
  order_started: string | null;
  waiter_name: string | null;
  bill_requested: boolean;
  /** Dishes sent and not yet served: in the kitchen (or cooking), ready to go out, served. */
  kitchen_items: number; cooking_items: number;
  ready_items: number;
  served_items: number;
}

export interface Floor {
  /** kitchen_screen: the outlet has a kitchen screen (cooks mark Cooking / Ready); otherwise waiters mark Served. */
  outlet: { id: string; name: string; code: string; service_charge_pct: string; kitchen_screen: boolean };
  tables: FloorTable[];
  counter: { id: string; order_no: number; type: OrderType; status: OrderStatus; total: string; customer_name: string | null; created_at: string; kitchen_items: number; cooking_items: number; ready_items: number; served_items: number }[];
  requests: { id: string; type: "call_waiter" | "bill" | "water"; created_at: string; table_id: string; table_name: string }[];
}

/** A line being built on the device before it is sent. */
export interface CartLine {
  key: string;
  item: MenuItem;
  variant: MenuVariant | null;
  addons: MenuAddon[];
  qty: number;
  notes: string;
  /** Added from a suggestion for this dish (counts as an upsell). */
  upsellOf?: string;
  /** Combo picks per group. */
  combo?: { groupId: string; options: ComboOption[] }[];
}

const comboExtra = (l: CartLine) => (l.combo ?? []).reduce((s, g) => s + g.options.reduce((t, o) => t + Number(o.extra_price), 0), 0);

export const cartLinePrice = (l: CartLine, channel: OrderType = "dine_in") =>
  (itemPrice(l.item, l.variant, channel) + comboExtra(l) + l.addons.reduce((s, a) => s + Number(a.price), 0)) * l.qty;

/** Dishes with sizes, add-ons or combo choices open the options sheet before going in the cart. */
export const needsOptions = (i: MenuItem) => i.variants.length > 0 || i.addons.length > 0 || !!i.is_combo;

/** A combo group with one dish and "pick 1" is a fixed part: always included, nothing to choose. */
export const isFixedGroup = (g: ComboGroup) => g.options.length === 1 && g.min === 1 && g.max === 1;

/** "Dal Makhani, 2× Butter Naan…" summary of a combo's picks. */
export function comboSummary(parts: { name: string }[]): string {
  const counts = new Map<string, number>();
  for (const p of parts) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
  return [...counts].map(([n, c]) => (c > 1 ? `${c}× ${n}` : n)).join(", ");
}

export const lineTotal = (i: OrderItem) =>
  i.qty * (Number(i.unit_price) + i.addons.reduce((s, a) => s + Number(a.price), 0));

export const REQUEST_LABEL = { call_waiter: "Calling waiter", bill: "Wants the bill", water: "Wants water" } as const;

/**
 * Dishes to suggest for the given dishes: their suggestions, minus anything sold out, not served now,
 * hidden, or already in the order. Returns each with the dish that suggested it.
 */
export function suggestionsFor(menu: MenuCategory[], forItemIds: string[], excludeIds: string[], max = 4): { item: MenuItem; upsellOf: string }[] {
  const open = new Set(menu.filter((c) => c.open_now !== false && c.is_active !== false).map((c) => c.id));
  const byId = new Map(menu.flatMap((c) => c.items).map((i) => [i.id, i]));
  const skip = new Set([...excludeIds, ...forItemIds]);
  const out: { item: MenuItem; upsellOf: string }[] = [];
  for (const sourceId of forItemIds) {
    for (const id of byId.get(sourceId)?.suggestions ?? []) {
      const it = byId.get(id);
      if (!it || skip.has(id) || !it.is_active || !it.is_available || !open.has(it.category_id)) continue;
      skip.add(id);
      out.push({ item: it, upsellOf: sourceId });
      if (out.length >= max) return out;
    }
  }
  return out;
}
