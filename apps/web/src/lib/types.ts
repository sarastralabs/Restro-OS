import type { FoodType, ItemStatus, OrderStatus, OrderType, PaymentMethod } from "@ros/shared";

export interface MenuVariant { id: string; name: string; price: string }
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
  variants: MenuVariant[];
  addons: MenuAddon[];
}
export interface MenuCategory { id: string; name: string; sort_order: number; is_active: boolean; items: MenuItem[] }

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
  source: string;
  void_reason: string | null;
}

export interface Payment { id: string; method: PaymentMethod; amount: string; tip: string; reference: string | null; created_at: string }

export interface Order {
  id: string;
  outlet_id: string;
  order_no: number;
  type: OrderType;
  source: string;
  status: OrderStatus;
  table_id: string | null;
  table_name: string | null;
  guests: number | null;
  customer_name: string | null;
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
  pending_items: number;
  ready_items: number;
}

export interface Floor {
  outlet: { id: string; name: string; code: string; service_charge_pct: string; qr_order_mode: string };
  tables: FloorTable[];
  counter: { id: string; order_no: number; type: OrderType; status: OrderStatus; total: string; customer_name: string | null; created_at: string; ready_items: number }[];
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
}

export const cartLinePrice = (l: CartLine) =>
  (Number(l.variant?.price ?? l.item.price) + l.addons.reduce((s, a) => s + Number(a.price), 0)) * l.qty;

export const lineTotal = (i: OrderItem) =>
  i.qty * (Number(i.unit_price) + i.addons.reduce((s, a) => s + Number(a.price), 0));

export const REQUEST_LABEL = { call_waiter: "Calling waiter", bill: "Wants the bill", water: "Wants water" } as const;
