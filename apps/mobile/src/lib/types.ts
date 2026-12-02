export type FoodType = "veg" | "non_veg" | "egg";
export type ItemStatus = "pending" | "new" | "preparing" | "ready" | "served" | "void";

export interface Staff {
  id: string; name: string; role: string; tenantName: string | null; outletIds: string[];
  /** Waiter ID, e.g. 881001. */
  staffCode?: string | null;
  branding?: { displayName: string; primaryColor: string; logoUrl: string | null } | null;
}

export interface MenuVariant { id: string; name: string; price: string }
export interface MenuAddon { id: string; name: string; price: string }
export interface MenuItem {
  id: string; category_id: string; name: string; price: string; food_type: FoodType;
  is_active: boolean; is_available: boolean; variants: MenuVariant[]; addons: MenuAddon[];
  /** API path of the dish photo, allergens and spice level (0–3). */
  photo_url?: string | null; allergens?: string[]; spice_level?: number;
  /** Dishes the owner suggests with this one ("goes well with"), best first. */
  suggestions?: string[];
  /** Combo / set meal: one price for a pick (or more) from each group. */
  is_combo?: boolean; combo_groups?: ComboGroup[];
}
export interface ComboOption { item_id: string; name: string; food_type: FoodType; extra_price: string; is_available: boolean }
export interface ComboGroup { id: string; name: string; min: number; max: number; options: ComboOption[] }
export interface MenuCategory {
  id: string; name: string; items: MenuItem[];
  /** Being served right now at this outlet (time-based menus), with its hours for the label. */
  open_now: boolean; available_from: string | null; available_to: string | null;
}

export interface FloorTable {
  id: string; name: string; area: string; seats: number;
  order_id: string | null; order_no: number | null; order_status: string | null; total: string | null;
  order_started: string | null;
  waiter_name?: string | null;
  /** The waiter or the guest asked the counter for the bill. */
  bill_requested?: boolean;
  /** Dishes in the kitchen (or cooking), ready to go out, and served. */
  kitchen_items: number; cooking_items: number; ready_items: number; served_items: number;
}
export interface Floor {
  outlet: { id: string; name: string };
  tables: FloorTable[];
  requests: { id: string; type: "call_waiter" | "bill" | "water"; created_at: string; table_id: string; table_name: string }[];
}

export interface OrderItem {
  id: string; item_id: string; name: string; variant_name: string | null; addons: { name: string; price: number }[];
  qty: number; unit_price: string; status: ItemStatus; notes: string | null; kot_no: number | null; food_type: FoodType | null;
  combo?: { group: string; name: string }[];
}
export interface Order {
  id: string; order_no: number; status: string; table_name: string | null; total: string; subtotal: string;
  tax_total: string; service_charge: string; discount: string; invoice_no: string | null; items: OrderItem[];
  /** The outlet has a kitchen screen: dishes can be served only once the kitchen marks them ready. */
  kitchen_screen?: boolean;
  bill_requested?: boolean;
}

export interface CartLine {
  key: string; item: MenuItem; variant: MenuVariant | null; addons: MenuAddon[]; qty: number; notes: string;
  /** Added from a suggestion for this dish (counted as an upsell). */
  upsellOf?: string;
  /** Combo picks per group. */
  combo?: { groupId: string; options: ComboOption[] }[];
}

export const linePrice = (l: CartLine) =>
  (Number(l.variant?.price ?? l.item.price)
    + (l.combo ?? []).reduce((s, g) => s + g.options.reduce((t, o) => t + Number(o.extra_price), 0), 0)
    + l.addons.reduce((s, a) => s + Number(a.price), 0)) * l.qty;

/** Sizes, add-ons or combo choices: pick them before the dish goes in the cart. */
export const needsOptions = (i: MenuItem) => i.variants.length > 0 || i.addons.length > 0 || !!i.is_combo;
/** One dish and "pick 1": always included, nothing to choose. */
export const isFixedGroup = (g: ComboGroup) => g.options.length === 1 && g.min === 1 && g.max === 1;

/** "Curry: Dal Makhani · Breads: Naan, Roti". */
export function comboText(parts: { group: string; name: string }[]): string {
  const by = new Map<string, string[]>();
  for (const p of parts) by.set(p.group, [...(by.get(p.group) ?? []), p.name]);
  return [...by].map(([g, n]) => `${g}: ${n.join(", ")}`).join(" · ");
}

export const itemTotal = (i: OrderItem) => i.qty * (Number(i.unit_price) + i.addons.reduce((s, a) => s + Number(a.price), 0));

export const REQUEST_LABEL = { call_waiter: "Calling you", bill: "Wants the bill", water: "Wants water" } as const;

export function minutesAgo(iso: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

// Same list as packages/shared (the mobile app is a separate npm project).
const ALLERGEN_LABELS: Record<string, string> = {
  nuts: "Tree nuts", peanuts: "Peanuts", dairy: "Dairy", gluten: "Gluten", egg: "Egg",
  soy: "Soy", shellfish: "Shellfish", sesame: "Sesame", mustard: "Mustard",
};
export const allergenLabel = (k: string) => ALLERGEN_LABELS[k] ?? k;

/** Dishes to suggest for the given dishes, minus sold-out, not-served-now and already-ordered ones. */
export function suggestionsFor(menu: MenuCategory[], forItemIds: string[], excludeIds: string[], max = 3): { item: MenuItem; upsellOf: string }[] {
  const open = new Set(menu.filter((c) => c.open_now !== false).map((c) => c.id));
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
