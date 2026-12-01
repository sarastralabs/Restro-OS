// Razorpay webhook: the source of truth when the guest closes the browser before our callback.
// Configure in Razorpay Dashboard → Webhooks: URL <api>/webhooks/razorpay, events payment.captured + payment.failed.
import express, { Router } from "express";
import { withContext, withoutContext } from "../db.ts";
import { capturePayment, hmacHex, loadCreds, safeEqualHex } from "../lib/payments.ts";
import { publish } from "../realtime.ts";

export const webhooksRouter = Router();

webhooksRouter.post("/razorpay", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
  const raw = req.body as Buffer;
  const signature = req.header("x-razorpay-signature") ?? "";
  let event: { event?: string; payload?: { payment?: { entity?: { id: string; order_id: string; amount: number; status: string; error_description?: string } } } };
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "Invalid JSON" });
  }
  const payment = event.payload?.payment?.entity;
  if (!payment?.order_id) return res.json({ ignored: true });

  const tenantId = await withoutContext(async (tx) =>
    (await tx.query<{ t: string | null }>("select payment_tenant_by_provider_order($1) as t", [payment.order_id])).rows[0]?.t ?? null,
  );
  // Not one of ours (or another app on the same Razorpay account): acknowledge so Razorpay stops retrying.
  if (!tenantId) return res.json({ ignored: true });

  const db = { tenantId, isSuperAdmin: false };
  const result = await withContext(db, async (tx) => {
    const creds = await loadCreds(tx);
    if (!creds?.webhookSecret || !signature || !safeEqualHex(hmacHex(creds.webhookSecret, raw), signature)) {
      return { status: 401 as const };
    }
    if (event.event === "payment.captured") {
      return { status: 200 as const, capture: await capturePayment(tx, payment.order_id, payment.id, payment.amount) };
    }
    if (event.event === "payment.failed") {
      await tx.query(
        "update payments set failure_reason = $2 where provider_order_id = $1 and status = 'pending'",
        [payment.order_id, payment.error_description?.slice(0, 200) ?? "failed"],
      );
    }
    return { status: 200 as const };
  });

  if (result.status === 401) return res.status(401).json({ error: "Bad signature" });
  const c = result.capture;
  if (c?.changed) publish({ kind: "order", outletId: c.outletId, orderId: c.orderId, tableId: c.tableId ?? undefined });
  res.json({ ok: true });
});
