// Razorpay online payments. Each restaurant uses its own Razorpay account; keys are stored encrypted.
// Flow: create a Razorpay order for the amount due -> guest pays in Razorpay Checkout ->
// we verify the signature (browser callback) and/or receive the webhook -> capture is idempotent.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Tx } from "../db.ts";
import { HttpError } from "./http.ts";
import { round2 } from "./orders.ts";

function encKey(): Buffer {
  const hex = process.env.PAYMENTS_ENC_KEY ?? "";
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new HttpError(500, "Payments are not configured on the server (PAYMENTS_ENC_KEY)", "config");
  return Buffer.from(hex, "hex");
}

/** AES-256-GCM; output = iv.tag.ciphertext (base64url). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
}

export function decryptSecret(enc: string): string {
  const [iv, tag, data] = enc.split(".").map((p) => Buffer.from(p, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", encKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

export const hmacHex = (secret: string, payload: string | Buffer) => createHmac("sha256", secret).update(payload).digest("hex");

export interface RazorpayCreds { keyId: string; keySecret: string; webhookSecret: string | null }

/** The tenant's Razorpay credentials, or null when online payment is off. Call inside the tenant's context. */
export async function loadCreds(tx: Tx): Promise<RazorpayCreds | null> {
  const row = (await tx.query("select key_id, key_secret_enc, webhook_secret_enc from tenant_payment_settings where is_enabled")).rows[0];
  if (!row) return null;
  return {
    keyId: row.key_id,
    keySecret: decryptSecret(row.key_secret_enc),
    webhookSecret: row.webhook_secret_enc ? decryptSecret(row.webhook_secret_enc) : null,
  };
}

const apiBase = () => process.env.RAZORPAY_API_BASE ?? "https://api.razorpay.com";

async function razorpay<T>(creds: RazorpayCreds, method: string, path: string, body?: object): Promise<T> {
  const res = await fetch(`${apiBase()}/v1${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: { description?: string } };
  if (!res.ok) {
    const msg = data?.error?.description ?? `Razorpay returned ${res.status}`;
    // 401 from Razorpay = wrong keys: an owner setup problem, not the guest's.
    throw new HttpError(502, res.status === 401 ? "Online payment is misconfigured. Please pay at the counter." : msg, "payment_provider");
  }
  return data as T;
}

/** Checks the keys work by listing one order. */
export async function testCreds(creds: RazorpayCreds) {
  await razorpay(creds, "GET", "/orders?count=1");
}

export async function createProviderOrder(creds: RazorpayCreds, amountPaise: number, receipt: string, notes: Record<string, string>) {
  return razorpay<{ id: string; amount: number; currency: string; status: string }>(creds, "POST", "/orders", {
    amount: amountPaise,
    currency: "INR",
    receipt: receipt.slice(0, 40),
    notes,
  });
}

export async function fetchProviderPayment(creds: RazorpayCreds, paymentId: string) {
  return razorpay<{ id: string; order_id: string; status: string; amount: number; method: string }>(creds, "GET", `/payments/${paymentId}`);
}

/**
 * Marks a pending online payment captured and applies it to the order. Safe to call twice
 * (browser callback and webhook both arrive); the second call is a no-op.
 * Returns the order id, or null when nothing changed.
 */
export async function capturePayment(tx: Tx, providerOrderId: string, providerPaymentId: string, paidPaise: number) {
  const p = (await tx.query("select * from payments where provider_order_id = $1 for update", [providerOrderId])).rows[0];
  if (!p) throw new HttpError(404, "Payment not found", "not_found");
  const unchanged = { orderId: p.order_id as string, outletId: p.outlet_id as string, tableId: null as string | null, changed: false };
  if (p.status === "captured") return unchanged;

  const expectedPaise = Math.round((Number(p.amount) + Number(p.tip)) * 100);
  if (paidPaise !== expectedPaise) {
    // Recorded (not thrown) so the note survives; staff reconcile it from the Razorpay dashboard.
    await tx.query("update payments set status = 'failed', failure_reason = $2 where id = $1", [p.id, `amount mismatch: ${paidPaise} vs ${expectedPaise}`]);
    return { ...unchanged, mismatch: true };
  }

  const o = (await tx.query("select * from orders where id = $1 for update", [p.order_id])).rows[0];
  const due = round2(Number(o.total) - Number(o.paid_total));
  // If the bill already got paid at the counter meanwhile, keep the money as a tip-free overpayment record for refund.
  const applied = Math.min(Number(p.amount), Math.max(due, 0));
  await tx.query(
    `update payments set status = 'captured', provider_payment_id = $2, captured_at = now(),
            failure_reason = case when $3 < amount then 'overpaid: refund ' || (amount - $3)::text else null end
      where id = $1`,
    [p.id, providerPaymentId, applied],
  );
  const paid = round2(Number(o.paid_total) + applied);
  const closed = paid >= Number(o.total) - 0.001;
  await tx.query(
    `update orders set paid_total = $2, tip_total = tip_total + $3,
            status = case when $4 then 'paid' else status end, closed_at = case when $4 then now() else closed_at end
      where id = $1`,
    [o.id, paid, Number(p.tip), closed],
  );
  if (closed) {
    await tx.query("update order_items set status = 'served' where order_id = $1 and status in ('new', 'preparing', 'ready')", [o.id]);
    if (o.table_id) await tx.query("update service_requests set status = 'done', resolved_at = now() where table_id = $1 and status = 'open'", [o.table_id]);
  }
  await tx.query(
    `insert into audit_logs (tenant_id, outlet_id, action, entity, entity_id, meta)
     values ($1, $2, 'order.payment_online', 'order', $3, $4)`,
    [o.tenant_id, o.outlet_id, o.id, JSON.stringify({ providerOrderId, providerPaymentId, amount: applied, tip: Number(p.tip), closed })],
  );
  // The guest's money has really moved, so a payment that arrives after the day was closed is still recorded
  // (refusing it would leave paid money unrecorded and make Razorpay retry). It is flagged for the owner instead.
  const closedDay = (await tx.query(
    "select 1 from business_days b where b.outlet_id = $1 and b.day = $2 and b.status = 'closed'",
    [o.outlet_id, o.business_day],
  )).rows[0];
  if (closedDay) {
    await tx.query(
      `insert into audit_logs (tenant_id, outlet_id, action, entity, entity_id, meta)
       values ($1, $2, 'order.payment_after_day_close', 'order', $3, $4)`,
      [o.tenant_id, o.outlet_id, o.id, JSON.stringify({ providerOrderId, providerPaymentId, amount: Number(p.amount), tip: Number(p.tip) })],
    );
  }
  return { orderId: o.id as string, outletId: o.outlet_id as string, tableId: o.table_id as string | null, changed: true };
}
