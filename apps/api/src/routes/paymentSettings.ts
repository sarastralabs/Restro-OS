// Owner connects the restaurant's own Razorpay account. Secrets are write-only: never returned.
import { Router } from "express";
import { z } from "zod";
import { withContext } from "../db.ts";
import { requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { requireFeature } from "../lib/entitlements.ts";
import { badRequest } from "../lib/http.ts";
import { decryptSecret, encryptSecret, testCreds } from "../lib/payments.ts";

export const paymentSettingsRouter = Router();
paymentSettingsRouter.use(requireAuth, requireTenantUser, requirePermission("settings.manage"), requireFeature("online_payments"));

paymentSettingsRouter.get("/", async (req, res) => {
  const row = await withContext(req.auth!.db, async (tx) =>
    (await tx.query("select key_id, is_enabled, webhook_secret_enc is not null as has_webhook_secret, updated_at from tenant_payment_settings")).rows[0],
  );
  res.json({ settings: row ?? null, webhookPath: "/webhooks/razorpay" });
});

const schema = z.object({
  keyId: z.string().trim().regex(/^rzp_(test|live)_[A-Za-z0-9]{6,40}$/, "Key ID looks like rzp_test_… or rzp_live_…"),
  keySecret: z.string().trim().min(8).max(100).optional(),
  webhookSecret: z.string().trim().min(8).max(100).optional(),
  isEnabled: z.boolean().default(true),
});

paymentSettingsRouter.put("/", async (req, res) => {
  const input = schema.parse(req.body);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const existing = (await tx.query("select key_id, key_secret_enc from tenant_payment_settings")).rows[0];
    // Keeping the saved secret is only allowed when the key id is unchanged.
    let secret = input.keySecret;
    if (!secret) {
      if (!existing || existing.key_id !== input.keyId) throw badRequest("Enter the Key Secret");
      secret = decryptSecret(existing.key_secret_enc);
    }
    // Reject wrong keys now rather than at a guest's table.
    await testCreds({ keyId: input.keyId, keySecret: secret, webhookSecret: null });
    await tx.query(
      `insert into tenant_payment_settings (tenant_id, key_id, key_secret_enc, webhook_secret_enc, is_enabled, updated_by)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (tenant_id) do update set key_id = excluded.key_id, key_secret_enc = excluded.key_secret_enc,
         webhook_secret_enc = coalesce(excluded.webhook_secret_enc, tenant_payment_settings.webhook_secret_enc),
         is_enabled = excluded.is_enabled, updated_by = excluded.updated_by, updated_at = now()`,
      [auth.tenantId, input.keyId, encryptSecret(secret), input.webhookSecret ? encryptSecret(input.webhookSecret) : null, input.isEnabled, auth.id],
    );
    await audit(tx, req, { action: "settings.payments", entity: "tenant", entityId: auth.tenantId!,
      meta: { keyId: input.keyId, isEnabled: input.isEnabled, secretChanged: !!input.keySecret, webhookSecretChanged: !!input.webhookSecret } });
  });
  res.json({ ok: true });
});

paymentSettingsRouter.delete("/", async (req, res) => {
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    await tx.query("delete from tenant_payment_settings");
    await audit(tx, req, { action: "settings.payments_removed", entity: "tenant", entityId: auth.tenantId! });
  });
  res.json({ ok: true });
});
