"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { Badge, Button, Card, ErrorNote, Field, Input, Select, formatDate } from "../ui";
import type { Plan, TenantRow } from "./types";

export function Restaurants() {
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [planFilter, setPlanFilter] = useState("");
  const [onboarding, setOnboarding] = useState(false);

  const load = useCallback(async () => {
    try {
      const [t, p] = await Promise.all([api<{ tenants: TenantRow[] }>("/admin/tenants"), api<{ plans: Plan[] }>("/admin/plans")]);
      setTenants(t.tenants);
      setPlans(p.plans);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const filtered = tenants.filter(
    (t) => (!planFilter || t.plan === planFilter) && `${t.name} ${t.slug} ${t.owner_email ?? ""}`.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Restaurants</h1>
          <p className="text-sm text-stone-500">{tenants.length} on the platform. Open one to change its plan, features or branding.</p>
        </div>
        <Button onClick={() => setOnboarding((v) => !v)}>{onboarding ? "Close" : "+ Onboard restaurant"}</Button>
      </div>
      <ErrorNote message={error} />
      {onboarding && <OnboardForm plans={plans.filter((p) => p.is_active)} onDone={(id) => { window.location.hash = `restaurant/${id}`; }} />}

      <div className="flex flex-wrap gap-2">
        <div className="w-72"><Input placeholder="Search name, ID or owner email" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
        <div className="w-44">
          <Select value={planFilter} onChange={(e) => setPlanFilter(e.target.value)} aria-label="Filter by plan">
            <option value="">All plans</option>
            {plans.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
          </Select>
        </div>
      </div>

      <Card>
        <div className="-m-5 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="px-5 py-2.5">Restaurant</th>
                <th className="px-5 py-2.5">Plan</th>
                <th className="px-5 py-2.5">Status</th>
                <th className="px-5 py-2.5 text-right">Outlets</th>
                <th className="px-5 py-2.5 text-right">Staff</th>
                <th className="px-5 py-2.5">Owner</th>
                <th className="px-5 py-2.5">Last order</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {filtered.map((t) => (
                <tr key={t.id} className="cursor-pointer hover:bg-stone-50" onClick={() => { window.location.hash = `restaurant/${t.id}`; }}>
                  <td className="px-5 py-3">
                    <a href={`#restaurant/${t.id}`} className="font-medium hover:underline">{t.name}</a>
                    <div className="font-mono text-xs text-stone-500">{t.slug.toUpperCase()} · no. {t.tenant_no}</div>
                  </td>
                  <td className="px-5 py-3">
                    {t.plan_name}
                    {t.has_overrides && <span className="ml-1.5"><Badge tone="amber">custom</Badge></span>}
                  </td>
                  <td className="px-5 py-3"><Badge tone={t.status === "active" ? "green" : "red"}>{t.status}</Badge></td>
                  <td className="px-5 py-3 text-right tabular-nums">{t.outlet_count}</td>
                  <td className="px-5 py-3 text-right tabular-nums">{t.user_count}</td>
                  <td className="px-5 py-3 text-stone-600">{t.owner_email ?? "—"}</td>
                  <td className="px-5 py-3 text-stone-600">{t.last_order_at ? formatDate(t.last_order_at) : "No orders yet"}</td>
                </tr>
              ))}
              {filtered.length === 0 && <tr><td colSpan={7} className="px-5 py-8 text-center text-stone-500">No restaurants found.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function OnboardForm({ plans, onDone }: { plans: Plan[]; onDone: (id: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  // Preview of the generated ID's letters; the number part is assigned on save.
  const initials = (name.match(/[A-Za-z]+/g) ?? []).slice(0, 2).map((w) => w[0].toUpperCase()).join("").padEnd(2, "X");

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const r = await api<{ tenant: { id: string } }>("/admin/tenants", {
        method: "POST",
        body: {
          name: f.name, plan: f.plan, contactPhone: f.contactPhone || undefined,
          owner: { name: f.ownerName, email: f.ownerEmail, password: f.ownerPassword },
          outlet: { name: f.outletName, code: f.outletCode, city: f.city || undefined },
        },
      });
      onDone(r.tenant.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Onboard a restaurant">
      <form onSubmit={submit} className="space-y-5">
        <fieldset className="grid gap-4 md:grid-cols-4">
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">Restaurant</legend>
          <Field label="Name">
            <Input name="name" required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Restaurant ID" hint="Generated on save: initials + restaurant number + 4 digits">
            <Input value={name ? `${initials}••••••` : ""} placeholder="e.g. SG883456" disabled className="font-mono" />
          </Field>
          <Field label="Plan">
            <Select name="plan" defaultValue={plans[0]?.code}>
              {plans.map((p) => <option key={p.code} value={p.code}>{p.name} · ₹{Number(p.price_monthly)}/mo</option>)}
            </Select>
          </Field>
          <Field label="Contact phone"><Input name="contactPhone" /></Field>
        </fieldset>
        <fieldset className="grid gap-4 md:grid-cols-3">
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">First outlet</legend>
          <Field label="Outlet name"><Input name="outletName" required /></Field>
          <Field label="Outlet code" hint="e.g. BLR-IND"><Input name="outletCode" required className="uppercase" /></Field>
          <Field label="City"><Input name="city" /></Field>
        </fieldset>
        <fieldset className="grid gap-4 md:grid-cols-3">
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">Owner login</legend>
          <Field label="Owner name"><Input name="ownerName" required /></Field>
          <Field label="Owner email"><Input name="ownerEmail" type="email" required /></Field>
          <Field label="Temporary password" hint="At least 8 characters"><Input name="ownerPassword" type="password" minLength={8} required /></Field>
        </fieldset>
        <ErrorNote message={error} />
        <div className="flex justify-end"><Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create restaurant"}</Button></div>
      </form>
    </Card>
  );
}
