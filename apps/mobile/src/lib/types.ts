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
}
export interface MenuCategory { id: string; name: string; items: MenuItem[] }

export interface FloorTable {
  id: string; name: string; area: string; seats: number;
  order_id: string | null; order_no: number | null; order_status: string | null; total: string | null;
  order_started: string | null; pending_items: number; ready_items: number;
}
export interface Floor {
  outlet: { id: string; name: string };
  tables: FloorTable[];
  requests: { id: string; type: "call_waiter" | "bill" | "water"; created_at: string; table_id: string; table_name: string }[];
}

export interface OrderItem {
  id: string; name: string; variant_name: string | null; addons: { name: string; price: number }[];
  qty: number; unit_price: string; status: ItemStatus; notes: string | null; kot_no: number | null; food_type: FoodType | null;
}
export interface Order {
  id: string; order_no: number; status: string; table_name: string | null; total: string; subtotal: string;
  tax_total: string; service_charge: string; discount: string; invoice_no: string | null; items: OrderItem[];
}

export interface CartLine { key: string; item: MenuItem; variant: MenuVariant | null; addons: MenuAddon[]; qty: number; notes: string }

export const linePrice = (l: CartLine) =>
  (Number(l.variant?.price ?? l.item.price) + l.addons.reduce((s, a) => s + Number(a.price), 0)) * l.qty;

export const itemTotal = (i: OrderItem) => i.qty * (Number(i.unit_price) + i.addons.reduce((s, a) => s + Number(a.price), 0));

export const REQUEST_LABEL = { call_waiter: "Calling you", bill: "Wants the bill", water: "Wants water" } as const;

export function minutesAgo(iso: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
