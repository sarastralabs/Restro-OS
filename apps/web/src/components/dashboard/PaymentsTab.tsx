"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { API_BASE, api } from "@/lib/api";
import { Badge, Button, Card, ErrorNote, Field, Input } from "../ui";

interface Settings { key_id: string; is_enabled: boolean; has_webhook_secret: boolean; updated_at: string }

export function PaymentsTab() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSettings((await api<{ settings: Settings | null }>("/settings/payments")).settings);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api("/settings/payments", {
        method: "PUT",
        body: { keyId: f.keyId, keySecret: f.keySecret || undefined, webhookSecret: f.webhookSecret || undefined, isEnabled: f.isEnabled === "on" },
      });
      setSaved(true);
      (e.target as HTMLFormElement).reset();
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!confirm("Disconnect Razorpay? Guests will no longer be able to pay from their phones.")) return;
    await api("/settings/payments", { method: "DELETE" });
    load();
  }

  if (!loaded) return null;
  const live = settings?.key_id.startsWith("rzp_live_");

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Card
        title="Razorpay"
        action={settings ? (
          <div className="flex items-center gap-2">
            <Badge tone={settings.is_enabled ? "green" : "stone"}>{settings.is_enabled ? "Guests can pay online" : "Off"}</Badge>
            <Badge tone={live ? "brand" : "amber"}>{live ? "Live" : "Test mode"}</Badge>
          </div>
        ) : <Badge>Not connected</Badge>}
      >
        <form key={settings?.updated_at ?? "new"} onSubmit={save} className="space-y-4">
          <Field label="Key ID" hint="Razorpay Dashboard → Account & Settings → API Keys">
            <Input name="keyId" required defaultValue={settings?.key_id ?? ""} placeholder="rzp_test_…" autoComplete="off" />
          </Field>
          <Field label="Key Secret" hint={settings ? "Saved and hidden. Leave blank to keep it." : "Shown once when you generate the key"}>
            <Input name="keySecret" type="password" autoComplete="new-password" required={!settings} placeholder={settings ? "••••••••••••" : ""} />
          </Field>
          <Field
            label="Webhook secret"
            hint={settings?.has_webhook_secret ? "Saved and hidden. Leave blank to keep it." : "Recommended: confirms payments even if the guest closes the page"}
          >
            <Input name="webhookSecret" type="password" autoComplete="new-password" placeholder={settings?.has_webhook_secret ? "••••••••••••" : ""} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="isEnabled" defaultChecked={settings?.is_enabled ?? true} className="accent-brand-600" />
            Let guests pay from the table QR menu
          </label>
          <ErrorNote message={error} />
          {saved && <p className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">Keys checked with Razorpay and saved.</p>}
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>{busy ? "Checking keys…" : settings ? "Save" : "Connect Razorpay"}</Button>
            {settings && <Button type="button" variant="danger" onClick={disconnect}>Disconnect</Button>}
          </div>
        </form>
      </Card>

      <Card title="How it works">
        <ol className="list-decimal space-y-2 pl-4 text-sm text-stone-600">
          <li>Payments go straight to your Razorpay account. Razorpay settles them to your bank.</li>
          <li>The guest taps <b>Pay online</b> on the table QR menu, picks a tip and pays by UPI, card or wallet.</li>
          <li>The bill closes automatically and the table frees up on the floor.</li>
          <li>
            For the webhook, add <code className="break-all rounded bg-stone-100 px-1 text-xs">{API_BASE}/webhooks/razorpay</code> in
            Razorpay → Webhooks with events <code className="rounded bg-stone-100 px-1 text-xs">payment.captured</code> and{" "}
            <code className="rounded bg-stone-100 px-1 text-xs">payment.failed</code>. It must be a public HTTPS address.
          </li>
          <li>Use <b>test keys</b> first. Razorpay's test mode accepts test UPI IDs and cards and moves no real money.</li>
        </ol>
      </Card>
    </div>
  );
}
