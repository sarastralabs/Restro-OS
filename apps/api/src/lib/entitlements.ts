// What a restaurant's plan (plus any per-restaurant overrides) allows. Checked by the API on every
// guarded action, so switching a feature off in the Super Admin console takes effect immediately.
import type { NextFunction, Request, Response } from "express";
import {
  FEATURE_KEYS, FEATURES, LIMIT_KEYS, LIMITS,
  type Branding, type Entitlements, type FeatureKey, type Features, type LimitKey, type Limits,
} from "@ros/shared";
import type { Tx } from "../db.ts";
import { HttpError, unauthorized } from "./http.ts";

export function normalizeFeatures(raw: unknown): Features {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return Object.fromEntries(FEATURE_KEYS.map((k) => [k, o[k] === true])) as Features;
}

export function normalizeLimits(raw: unknown): Limits {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return Object.fromEntries(LIMIT_KEYS.map((k) => [k, Number.isFinite(Number(o[k])) ? Math.max(0, Math.floor(Number(o[k]))) : 0])) as Limits;
}

/** Works with or without tenant context (SECURITY DEFINER), so sign-in and guest pages can use it. */
export async function loadEntitlements(tx: Tx, tenantId: string): Promise<Entitlements | null> {
  const row = (await tx.query("select * from tenant_entitlements($1)", [tenantId])).rows[0];
  if (!row) return null;
  return { plan: row.plan, planName: row.plan_name, features: normalizeFeatures(row.features), limits: normalizeLimits(row.limits) };
}

export async function loadBranding(tx: Tx, slug: string): Promise<Branding | null> {
  const b = (await tx.query("select display_name, primary_color, has_logo, version from public_branding_by_slug($1)", [slug])).rows[0];
  if (!b || (!b.display_name && !b.primary_color && !b.has_logo)) return null;
  return {
    displayName: b.display_name ?? "",
    primaryColor: b.primary_color ?? "",
    logoUrl: b.has_logo ? `/public/branding/${slug}/logo?v=${b.version}` : null,
  };
}

const featureLabel = (f: FeatureKey) => FEATURES.find((x) => x.key === f)!.label;

export class PlanError extends HttpError {
  constructor(message: string) {
    super(403, message, "plan_limit");
  }
}

export function assertFeature(ent: Entitlements | null | undefined, feature: FeatureKey) {
  if (!ent?.features[feature]) throw new PlanError(`${featureLabel(feature)} is not included in your plan. Contact Restro OS to upgrade.`);
}

/** Throws when adding `adding` more would exceed the limit. */
export function assertLimit(ent: Entitlements | null | undefined, key: LimitKey, current: number, adding = 1) {
  const max = ent?.limits[key] ?? 0;
  if (current + adding > max) {
    const label = LIMITS.find((l) => l.key === key)!.label.toLowerCase();
    throw new PlanError(`Your plan allows ${max} ${label}. You have ${current}. Contact Restro OS to upgrade.`);
  }
}

/**
 * Counts current usage under a transaction lock, then checks the limit, so two people adding at the
 * same moment cannot both slip past it. `scope` narrows the lock (e.g. one outlet for tables).
 */
export async function checkLimit(tx: Tx, ent: Entitlements | null | undefined, key: LimitKey, scope: string, countSql: string, params: unknown[], adding = 1) {
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`limit:${key}:${scope}`]);
  const current = Number((await tx.query(countSql, params)).rows[0].n);
  assertLimit(ent, key, current, adding);
}

/** Route guard for restaurant users. */
export function requireFeature(feature: FeatureKey) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) throw unauthorized();
    assertFeature(req.auth.entitlements, feature);
    next();
  };
}
