// Offline mode for the desktop counter, signed in with the computer's device token (x-device-token).
// GET  /offline/snapshot  what the computer keeps to work without the internet
// POST /offline/sync      its offline orders, uploaded when the connection is back (each order in its own transaction)
// POST /offline/status    how many orders it still has to upload (day close waits for them)
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { withContext } from "../db.ts";
import { loadEntitlements } from "../lib/entitlements.ts";
import { HttpError } from "../lib/http.ts";
import { snapshot, syncOrder, type OfflineOrder, type SyncResult } from "../lib/offline.ts";
import { publish } from "../realtime.ts";
import { requireDevice } from "./printing.ts";

export const offlineRouter = Router();
const limiter = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false });
offlineRouter.use(limiter, requireDevice);

const ctxOf = (d: NonNullable<import("express").Request["device"]>) => ({ tenantId: d.tenantId, isSuperAdmin: false });

offlineRouter.get("/snapshot", async (req, res) => {
  const d = req.device!;
  const ent = await withContext(ctxOf(d), (tx) => loadEntitlements(tx, d.tenantId));
  if (!ent?.features.desktop_app) throw new HttpError(403, "The desktop app is not included in this restaurant's plan.", "plan");
  const data = await withContext(ctxOf(d), async (tx) => {
    await tx.query("update desktop_devices set agent_seen_at = now() where id = $1", [d.deviceId]);
    return snapshot(tx, d);
  });
  res.json(data);
});

const money = z.number().min(0).max(10_000_000);
const iso = z.string().datetime({ offset: true });
const orderSchema = z.object({
  clientId: z.string().uuid(),
  ref: z.string().regex(/^D\d{1,3}-\d{1,6}$/),
  type: z.enum(["dine_in", "takeaway", "delivery"]),
  tableId: z.string().uuid().nullable().optional(),
  guests: z.number().int().min(1).max(99).nullable().optional(),
  customerName: z.string().trim().max(80).nullable().optional(),
  createdAt: iso,
  businessDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  discountPct: z.number().min(0).max(100).default(0),
  items: z.array(z.object({
    itemId: z.string().uuid().nullable(), variantId: z.string().uuid().nullable().optional(), name: z.string().min(1).max(160),
    variantName: z.string().max(80).nullable().optional(), addons: z.array(z.object({ id: z.string(), name: z.string().max(80), price: money })).max(20).default([]),
    qty: z.number().int().min(1).max(99), unitPrice: money, taxRate: z.number().min(0).max(40), station: z.string().regex(/^[a-z][a-z_]{1,20}$/),
    foodType: z.string().max(20).nullable().optional(), notes: z.string().max(200).nullable().optional(), kotRef: z.string().max(20).nullable().optional(),
    voided: z.boolean().optional(), voidReason: z.string().max(200).nullable().optional(),
  })).min(1).max(200),
  kots: z.array(z.object({ ref: z.string().max(20), station: z.string().regex(/^[a-z][a-z_]{1,20}$/), createdAt: iso })).max(100).default([]),
  totals: z.object({ subtotal: money, discount: money, serviceCharge: money, tax: money, roundOff: z.number().min(-1).max(1), total: money }),
  status: z.enum(["open", "billed", "paid", "cancelled"]),
  invoiceNo: z.string().max(60).nullable().optional(),
  billedAt: iso.nullable().optional(),
  closedAt: iso.nullable().optional(),
  cancelReason: z.string().max(200).nullable().optional(),
  payments: z.array(z.object({ method: z.enum(["cash", "card", "upi"]), amount: z.number().positive().max(10_000_000), tip: money.default(0), createdAt: iso, reference: z.string().max(60).nullable().optional() })).max(20).default([]),
}).refine((o) => o.status !== "paid" || Math.abs(o.payments.reduce((s, p) => s + p.amount, 0) - o.totals.total) < 0.01, "A paid order's payments must add up to its total")
  .refine((o) => !o.invoiceNo || o.status !== "open", "An open order has no invoice yet");

/**
 * Uploads offline orders. Each is saved on its own (one bad order doesn't stop the rest) and the same order sent
 * again is recognised. Answers per order: created (with anything worth a look), duplicate, or rejected (why).
 */
offlineRouter.post("/sync", async (req, res) => {
  const d = req.device!;
  const { orders } = z.object({ orders: z.array(z.unknown()).min(1).max(50) }).parse(req.body);
  const sc = await withContext(ctxOf(d), async (tx) => Number((await tx.query("select service_charge_pct from outlets where id = $1", [d.outletId])).rows[0].service_charge_pct));
  const results: (SyncResult | { clientId: string | null; status: "rejected"; error: string })[] = [];
  for (const raw of orders) {
    const parsed = orderSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      results.push({ clientId: (raw as { clientId?: string })?.clientId ?? null, status: "rejected", error: `${issue.path.join(".") || "order"}: ${issue.message}` });
      continue;
    }
    try {
      const r = await withContext(ctxOf(d), (tx) => syncOrder(tx, req, d, parsed.data as OfflineOrder, sc));
      results.push(r);
    } catch (e) {
      results.push({ clientId: parsed.data.clientId, status: "rejected", error: (e as Error).message.slice(0, 300) });
    }
  }
  await withContext(ctxOf(d), (tx) => tx.query("update desktop_devices set offline_synced_at = now(), agent_seen_at = now() where id = $1", [d.deviceId]));
  if (results.some((r) => r.status === "created")) publish({ kind: "order", outletId: d.outletId });
  res.json({ results });
});

offlineRouter.post("/status", async (req, res) => {
  const d = req.device!;
  const { pending } = z.object({ pending: z.number().int().min(0).max(100_000) }).parse(req.body);
  await withContext(ctxOf(d), (tx) => tx.query("update desktop_devices set offline_pending = $2, agent_seen_at = now() where id = $1", [d.deviceId, pending]));
  res.json({ ok: true });
});
