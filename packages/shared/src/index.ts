// Roles and permissions shared by the API and every client app.

export const ROLES = ["super_admin", "owner", "manager", "cashier", "waiter", "kitchen"] as const;
export type Role = (typeof ROLES)[number];

/** Roles that belong to a restaurant (tenant). super_admin is platform-only. */
export const TENANT_ROLES = ["owner", "manager", "cashier", "waiter", "kitchen"] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

/** Roles that work on the floor/kitchen and sign in with an outlet PIN. */
export const STAFF_ROLES = ["cashier", "waiter", "kitchen"] as const;

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: "Super Admin",
  owner: "Owner",
  manager: "Manager",
  cashier: "Cashier",
  waiter: "Waiter",
  kitchen: "Kitchen",
};

export const PERMISSIONS = [
  "platform.tenants.manage",
  "outlets.view",
  "outlets.manage",
  "tables.manage",
  "users.view",
  "users.manage",
  "menu.view",
  "menu.manage",
  "orders.take",
  "orders.void",
  "billing.collect",
  "billing.discount",
  "kds.view",
  "reports.view",
  "audit.view",
  "settings.manage",
  "cash.manage",
  "day.close",
  "day.reopen",
  "printers.manage",
  "feedback.manage",
  "staff.manage",
  "staff.clock",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const TENANT_ALL = PERMISSIONS.filter((p) => !p.startsWith("platform."));

export const ROLE_DEFAULT_PERMISSIONS: Record<Role, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  owner: TENANT_ALL,
  manager: [
    "outlets.view",
    "tables.manage",
    "users.view",
    "users.manage",
    "menu.view",
    "menu.manage",
    "orders.take",
    "orders.void",
    "billing.collect",
    "billing.discount",
    "kds.view",
    "reports.view",
    "audit.view",
    "cash.manage",
    "day.close",
    "printers.manage",
    "feedback.manage",
    "staff.manage",
    "staff.clock",
  ],
  cashier: ["outlets.view", "menu.view", "orders.take", "billing.collect", "kds.view", "cash.manage", "day.close", "staff.clock"],
  waiter: ["outlets.view", "menu.view", "orders.take"],
  kitchen: ["outlets.view", "menu.view", "kds.view"],
};

/**
 * Which app each PIN role signs in on. The web browser has no PIN sign-in at all (owners and managers use email).
 * - mobile: the waiter app
 * - desktop: the outlet's counter app; only the outlet's counter PIN (set by the owner) signs in
 */
export const PIN_DEVICES = ["mobile", "desktop"] as const;
export type PinDevice = (typeof PIN_DEVICES)[number];
export const PIN_ROLES_BY_DEVICE: Record<PinDevice, readonly Role[]> = {
  mobile: ["waiter"],
  // The outlet's counter PIN opens the Counter; its kitchen PIN (when the outlet has a kitchen screen) the Kitchen screen.
  desktop: ["cashier", "kitchen"],
};

/** Where each role lands after sign-in on the web app. */
export const ROLE_HOME: Record<Role, string> = {
  super_admin: "/admin",
  owner: "/dashboard",
  manager: "/dashboard",
  cashier: "/pos",
  waiter: "/waiter",
  kitchen: "/kds",
};

// Plans, features and limits -----------------------------------------------------------

export const FEATURES = [
  { key: "qr_ordering", label: "QR table menu", description: "Guests scan the table QR to see the menu, call a waiter and ask for the bill" },
  { key: "guest_ordering", label: "Guests order from QR", description: "Guests place orders themselves from the QR menu. Off = view-only menu; waiters take every order" },
  { key: "online_payments", label: "Online payments", description: "Guests pay the bill from their phone with Razorpay" },
  { key: "kitchen_display", label: "Kitchen display", description: "Live kitchen tickets by station" },
  { key: "waiter_app", label: "Waiter mobile app", description: "Waiters take orders on their phones (PIN sign-in)" },
  { key: "desktop_app", label: "Desktop app", description: "Counter and kitchen app for Windows/Mac (PIN sign-in)" },
  { key: "reports", label: "Reports", description: "Sales, tax, top dishes and payment reports" },
  { key: "custom_branding", label: "Custom branding", description: "Restaurant's own logo, name and colour after sign-in" },
  { key: "day_close", label: "Day close", description: "Cash count, shift handover, cash-in/out entries and a locked business day with a day-end report" },
  { key: "staff", label: "Staff management", description: "Rosters, clock in/out with PIN, attendance, leave, tip pooling, staff performance and payroll export" },
  { key: "feedback", label: "Guest feedback", description: "Guests rate food, service and ambience after paying; low ratings alert the manager" },
] as const;
export type FeatureKey = (typeof FEATURES)[number]["key"];
export const FEATURE_KEYS = FEATURES.map((f) => f.key) as FeatureKey[];

export const LIMITS = [
  { key: "max_outlets", label: "Outlets", description: "Branches the restaurant can open" },
  { key: "max_staff", label: "Staff accounts", description: "Owners, managers, cashiers, waiters and kitchen staff together" },
  { key: "max_tables", label: "Tables per outlet", description: "Tables (and QR codes) per outlet" },
] as const;
export type LimitKey = (typeof LIMITS)[number]["key"];
export const LIMIT_KEYS = LIMITS.map((l) => l.key) as LimitKey[];

export type Features = Record<FeatureKey, boolean>;
export type Limits = Record<LimitKey, number>;

export interface Entitlements {
  plan: string;
  planName: string;
  features: Features;
  limits: Limits;
}

export interface Branding {
  displayName: string;
  primaryColor: string;
  /** Path on the API (e.g. /public/branding/spice-garden/logo?v=3), or null. */
  logoUrl: string | null;
}

export const PRODUCT_BRAND = { displayName: "Restro OS", primaryColor: "#ea580c" } as const;

// Orders -------------------------------------------------------------------------------

export type OrderType = "dine_in" | "takeaway" | "delivery";

/** Channels that can have their own price. Dine-in always uses the dish's normal price. */
export const PRICE_CHANNELS = ["takeaway", "delivery"] as const;
export type PriceChannel = (typeof PRICE_CHANNELS)[number];
export type ChannelPrices = Partial<Record<PriceChannel, number>>;
export const CHANNEL_LABELS: Record<OrderType, string> = { dine_in: "Dine-in", takeaway: "Takeaway", delivery: "Delivery" };

/** Price for an order type: the channel's own price if set, else the normal price. */
export function priceForChannel(normal: number | string, channelPrices: ChannelPrices | null | undefined, channel: OrderType): number {
  const special = channel === "dine_in" ? undefined : channelPrices?.[channel];
  return special !== undefined && special !== null ? Number(special) : Number(normal);
}

/** Allergens a dish can contain (shown to guests; they can hide dishes with them). */
export const ALLERGENS = [
  { key: "nuts", label: "Tree nuts" },
  { key: "peanuts", label: "Peanuts" },
  { key: "dairy", label: "Dairy" },
  { key: "gluten", label: "Gluten" },
  { key: "egg", label: "Egg" },
  { key: "soy", label: "Soy" },
  { key: "shellfish", label: "Shellfish" },
  { key: "sesame", label: "Sesame" },
  { key: "mustard", label: "Mustard" },
] as const;
export type Allergen = (typeof ALLERGENS)[number]["key"];
export const ALLERGEN_KEYS = ALLERGENS.map((a) => a.key) as Allergen[];

export const DIET_TAGS = [
  { key: "jain", label: "Jain" },
  { key: "vegan", label: "Vegan" },
  { key: "chefs_special", label: "Chef's special" },
  { key: "new", label: "New" },
] as const;
export type DietTag = (typeof DIET_TAGS)[number]["key"];
export const DIET_TAG_KEYS = DIET_TAGS.map((t) => t.key) as DietTag[];

export const allergenLabel = (k: string) => ALLERGENS.find((a) => a.key === k)?.label ?? k;
export const dietTagLabel = (k: string) => DIET_TAGS.find((t) => t.key === k)?.label ?? k;
export const SPICE_LABELS = ["Not spicy", "Mild", "Medium", "Hot"] as const;

export const WEEKDAYS = [
  { n: 1, short: "Mon" }, { n: 2, short: "Tue" }, { n: 3, short: "Wed" }, { n: 4, short: "Thu" },
  { n: 5, short: "Fri" }, { n: 6, short: "Sat" }, { n: 7, short: "Sun" },
] as const;
export type OrderStatus = "open" | "billed" | "paid" | "cancelled";
export type ItemStatus = "pending" | "new" | "preparing" | "ready" | "served" | "void";
export type PaymentMethod = "cash" | "upi" | "card" | "online";
export type FoodType = "veg" | "non_veg" | "egg";

export interface OrderLineInput {
  itemId: string;
  variantId?: string;
  addonIds?: string[];
  qty: number;
  notes?: string;
  /** Added from a "goes well with" suggestion for this dish (for the upsell report). */
  upsellOf?: string;
  /** For a combo: the dishes picked in each choice group. */
  combo?: ComboChoice[];
}

export interface ComboChoice { groupId: string; itemIds: string[] }

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface TotalsLine { qty: number; unitPrice: number | string; taxRate: number | string; addons?: { price: number | string }[] }
export interface OrderTotals { subtotal: number; discount: number; serviceCharge: number; tax: number; roundOff: number; total: number }

/**
 * An order's totals. Prices exclude GST; the discount applies before tax; tax is per line at the dish's rate; the
 * service charge is for dine-in only and not taxed; the total rounds to the rupee.
 * The single definition: the API bills with it, and the desktop's offline counter is tested against it.
 */
export function computeTotals(lines: TotalsLine[], discountPct: number, type: OrderType, serviceChargePct: number): OrderTotals {
  const pct = Number(discountPct) / 100;
  let subtotal = 0;
  let tax = 0;
  for (const l of lines) {
    const addonTotal = (l.addons ?? []).reduce((s, a) => s + Number(a.price), 0);
    const gross = l.qty * (Number(l.unitPrice) + addonTotal);
    subtotal += gross;
    tax += round2(gross * (1 - pct) * Number(l.taxRate) / 100);
  }
  subtotal = round2(subtotal);
  const discount = round2(subtotal * pct);
  const serviceCharge = type === "dine_in" ? round2((subtotal - discount) * Number(serviceChargePct) / 100) : 0;
  const raw = round2(subtotal - discount + serviceCharge + tax);
  const total = Math.round(raw);
  return { subtotal, discount, serviceCharge, tax: round2(tax), roundOff: round2(total - raw), total };
}

/** Realtime event pushed to staff screens (rooms per outlet) and guests (rooms per table). */
export interface LiveEvent {
  kind: "order" | "kot" | "item" | "request" | "menu" | "table" | "print" | "feedback";
  outletId: string;
  orderId?: string;
  tableId?: string;
}

export function formatINR(value: number | string): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(Number(value));
}

/** Which roles a given role may create or edit. */
export const MANAGEABLE_ROLES: Record<Role, readonly TenantRole[]> = {
  super_admin: TENANT_ROLES,
  owner: TENANT_ROLES,
  manager: STAFF_ROLES,
  cashier: [],
  waiter: [],
  kitchen: [],
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export interface SessionUser {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  tenantId: string | null;
  tenantName: string | null;
  /** Restaurant ID used in its login page URL (/r/<slug>). */
  tenantSlug: string | null;
  /** Waiter ID / counter ID, e.g. 881001 (restaurant 88, outlet 1, waiter 001). */
  staffCode?: string | null;
  outletIds: string[];
  permissions: Permission[];
  /** Restaurant users only: what their plan allows, and their branding (null = product branding). */
  entitlements?: Entitlements | null;
  branding?: Branding | null;
}
