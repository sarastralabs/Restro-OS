import type { Entitlements, Features, Limits } from "@ros/shared";

export interface Plan {
  code: string;
  name: string;
  description: string | null;
  price_monthly: string;
  limits: Limits;
  features: Features;
  is_active: boolean;
  sort_order: number;
  tenants: number;
}

export interface TenantRow {
  id: string;
  name: string;
  slug: string;
  tenant_no: number;
  status: "active" | "suspended";
  plan: string;
  plan_name: string;
  has_overrides: boolean;
  outlet_count: number;
  user_count: number;
  owner_email: string | null;
  created_at: string;
  last_order_at: string | null;
}

export interface TenantDetail {
  tenant: {
    id: string; name: string; slug: string; tenant_no: number; status: "active" | "suspended"; plan: string;
    gstin: string | null; contact_email: string | null; contact_phone: string | null; created_at: string;
    feature_overrides: Partial<Features>; limit_overrides: Partial<Limits>;
  };
  plan: { code: string; name: string; limits: Limits; features: Features };
  effective: Entitlements;
  usage: { outlets: number; staff: number; maxTablesInOutlet: number };
  outlets: { id: string; name: string; code: string; outlet_no: number; city: string | null; is_active: boolean; tables: number }[];
  users: { id: string; name: string; email: string | null; role: string; staff_code: string | null; is_active: boolean; last_login_at: string | null }[];
  branding: { display_name: string | null; primary_color: string | null; has_logo: boolean; version: number } | null;
}
