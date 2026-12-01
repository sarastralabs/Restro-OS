"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { FEATURES, LIMITS, ROLE_LABELS, type FeatureKey, type LimitKey, type Role } from "@ros/shared";
import { API_BASE, api } from "@/lib/api";
import { brandPalette } from "@/lib/branding";
import { Badge, Button, Card, ErrorNote, Field, Input, Select, Toggle, UsageBar, formatDate } from "../ui";
import type { Plan, TenantDetail } from "./types";

type Tab = "plan" | "branding" | "outlets" | "account";

export function RestaurantDetail({ id }: { id: string }) {
  const [data, setData] = useState<TenantDetail | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [tab, setTab] = useState<Tab>("plan");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, p] = await Promise.all([api<TenantDetail>(`/admin/tenants/${id}`), api<{ plans: Plan[] }>("/admin/plans")]);
      setData(d);
      setPlans(p.plans);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const flash = (msg: string) => { setSaved(msg); setTimeout(() => setSaved(null), 2000); };

  async function run(fn: () => Promise<unknown>, msg = "Saved") {
    try {
      await fn();
      await load();
      flash(msg);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!data) return error ? <ErrorNote message={error} /> : <p className="text-sm text-stone-500">Loading…</p>;
  const t = data.tenant;

  return (
    <div className="space-y-5">
      <a href="#restaurants" className="text-sm text-stone-500 hover:text-stone-800">← All restaurants</a>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold">{t.name}</h1>
            <Badge tone={t.status === "active" ? "green" : "red"}>{t.status}</Badge>
          </div>
          <p className="text-sm text-stone-500">
            {data.effective.planName} plan · joined {formatDate(t.created_at)} ·{" "}
            <a className="text-brand-700 hover:underline" href={`/r/${t.slug.toUpperCase()}`} target="_blank" rel="noreferrer">Restaurant ID {t.slug.toUpperCase()}</a> · no. {t.tenant_no}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {saved && <span className="text-sm font-medium text-green-700" role="status">✓ {saved}</span>}
          <Button
            variant={t.status === "active" ? "danger" : "secondary"}
            onClick={() => {
              const next = t.status === "active" ? "suspended" : "active";
              if (next === "suspended" && !confirm(`Suspend ${t.name}? Everyone at the restaurant is signed out and cannot sign in.`)) return;
              run(() => api(`/admin/tenants/${id}`, { method: "PATCH", body: { status: next } }), next === "suspended" ? "Suspended" : "Reactivated");
            }}
          >
            {t.status === "active" ? "Suspend" : "Reactivate"}
          </Button>
        </div>
      </div>
      <ErrorNote message={error} />

      <nav className="flex gap-1 border-b border-stone-200">
        {([["plan", "Plan & features"], ["branding", "Branding"], ["outlets", "Outlets & staff"], ["account", "Account"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === k ? "border-brand-600 text-brand-700" : "border-transparent text-stone-500 hover:text-stone-800"}`}>
            {label}
          </button>
        ))}
      </nav>

      {tab === "plan" && <PlanTab data={data} plans={plans} run={run} />}
      {tab === "branding" && <BrandingTab data={data} run={run} />}
      {tab === "outlets" && <OutletsTab data={data} />}
      {tab === "account" && <AccountTab data={data} run={run} />}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, msg?: string) => Promise<void>;

function PlanTab({ data, plans, run }: { data: TenantDetail; plans: Plan[]; run: Run }) {
  const id = data.tenant.id;
  const setFeature = (k: FeatureKey, v: boolean) =>
    run(() => api(`/admin/tenants/${id}/overrides`, { method: "PUT", body: { features: { [k]: v === data.plan.features[k] ? null : v } } }));
  const setLimit = (k: LimitKey, v: number | null) =>
    run(() => api(`/admin/tenants/${id}/overrides`, { method: "PUT", body: { limits: { [k]: v === data.plan.limits[k] ? null : v } } }));
  const usage: Record<LimitKey, number> = { max_outlets: data.usage.outlets, max_staff: data.usage.staff, max_tables: data.usage.maxTablesInOutlet };

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
      <div className="space-y-5">
        <Card title="Features" action={<span className="text-xs text-stone-500">Switches apply immediately</span>}>
          <ul className="-my-2 divide-y divide-stone-100">
            {FEATURES.map((f) => {
              const on = data.effective.features[f.key];
              const custom = data.tenant.feature_overrides[f.key] !== undefined;
              return (
                <li key={f.key} className="flex items-center justify-between gap-4 py-3">
                  <div>
                    <div className="flex items-center gap-2 text-sm font-medium">
                      {f.label}
                      {custom ? <Badge tone="amber">custom</Badge> : <span className="text-xs font-normal text-stone-400">from plan</span>}
                    </div>
                    <p className="text-xs text-stone-500">{f.description}</p>
                    {custom && (
                      <button className="mt-0.5 text-xs text-brand-700 hover:underline" onClick={() => setFeature(f.key, data.plan.features[f.key])}>
                        Reset to plan ({data.plan.features[f.key] ? "on" : "off"})
                      </button>
                    )}
                  </div>
                  <Toggle checked={on} label={f.label} onChange={(v) => setFeature(f.key, v)} />
                </li>
              );
            })}
          </ul>
        </Card>

        <Card title="Limits">
          <ul className="-my-2 divide-y divide-stone-100">
            {LIMITS.map((l) => (
              <LimitRow
                key={l.key}
                label={l.label}
                description={l.description}
                value={data.effective.limits[l.key]}
                planValue={data.plan.limits[l.key]}
                custom={data.tenant.limit_overrides[l.key] !== undefined}
                onSave={(v) => setLimit(l.key, v)}
              />
            ))}
          </ul>
        </Card>
      </div>

      <div className="space-y-5">
        <Card title="Plan">
          <Field label="Current plan" hint="Changing plan keeps the custom switches above.">
            <Select value={data.tenant.plan} onChange={(e) => run(() => api(`/admin/tenants/${id}`, { method: "PATCH", body: { plan: e.target.value } }), "Plan changed")}>
              {plans.filter((p) => p.is_active || p.code === data.tenant.plan).map((p) => (
                <option key={p.code} value={p.code}>{p.name} · ₹{Number(p.price_monthly)}/mo</option>
              ))}
            </Select>
          </Field>
        </Card>
        <Card title="Usage">
          <div className="space-y-4">
            {LIMITS.map((l) => (
              <UsageBar key={l.key} label={l.key === "max_tables" ? "Tables (busiest outlet)" : l.label} used={usage[l.key]} max={data.effective.limits[l.key]} />
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

function LimitRow({ label, description, value, planValue, custom, onSave }: {
  label: string; description: string; value: number; planValue: number; custom: boolean; onSave: (v: number | null) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const changed = Number(draft) !== value && draft !== "";
  return (
    <li className="flex items-center justify-between gap-4 py-3">
      <div>
        <div className="flex items-center gap-2 text-sm font-medium">
          {label}
          {custom ? <Badge tone="amber">custom</Badge> : <span className="text-xs font-normal text-stone-400">from plan</span>}
        </div>
        <p className="text-xs text-stone-500">{description} · plan allows {planValue}</p>
        {custom && <button className="mt-0.5 text-xs text-brand-700 hover:underline" onClick={() => onSave(null)}>Reset to plan ({planValue})</button>}
      </div>
      <div className="flex items-center gap-2">
        <div className="w-24"><Input type="number" min={0} max={100000} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={label} /></div>
        <Button variant="secondary" disabled={!changed} onClick={() => onSave(Number(draft))}>Save</Button>
      </div>
    </li>
  );
}

function BrandingTab({ data, run }: { data: TenantDetail; run: Run }) {
  const b = data.branding;
  const [name, setName] = useState(b?.display_name ?? data.tenant.name);
  const [color, setColor] = useState(b?.primary_color ?? "#ea580c");
  const [logo, setLogo] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const enabled = data.effective.features.custom_branding;
  const currentLogo = b?.has_logo && enabled ? `${API_BASE}/public/branding/${data.tenant.slug}/logo?v=${b.version}` : null;
  const shownLogo = logo ?? currentLogo;
  const palette = brandPalette(color);

  function pickFile(file: File | undefined) {
    setFileError(null);
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return setFileError("Use a PNG, JPEG or WebP image.");
    if (file.size > 300_000) return setFileError("The logo must be 300 KB or smaller.");
    const reader = new FileReader();
    reader.onload = () => setLogo(String(reader.result));
    reader.readAsDataURL(file);
  }

  function save(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      await api(`/admin/tenants/${data.tenant.id}/branding`, {
        method: "PUT",
        body: { displayName: name.trim() || null, primaryColor: color, ...(logo ? { logoBase64: logo } : {}) },
      });
      setLogo(null);
    }, "Branding saved");
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_400px]">
      <Card title="Branding">
        {!enabled && (
          <div className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
            Custom branding is off for this restaurant, so they still see Restro OS branding. You can prepare it here and switch it on under Plan & features.
          </div>
        )}
        <form onSubmit={save} className="space-y-4">
          <Field label="Name shown in the apps" hint="Shown after staff sign in, and on the guest QR menu">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          </Field>
          <Field label="Brand colour">
            <div className="flex items-center gap-3">
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-10 w-14 cursor-pointer rounded border border-stone-300" aria-label="Brand colour" />
              <div className="w-32"><Input value={color} onChange={(e) => setColor(e.target.value.toLowerCase())} pattern="#[0-9a-fA-F]{6}" /></div>
            </div>
          </Field>
          <Field label="Logo" hint="Square PNG, JPEG or WebP, up to 300 KB. Shown in the dashboard, desktop app title bar and waiter app.">
            <div className="flex items-center gap-3">
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => pickFile(e.target.files?.[0])} className="text-sm" />
              {b?.has_logo && (
                <Button type="button" variant="ghost" onClick={() => run(() => api(`/admin/tenants/${data.tenant.id}/branding`, { method: "PUT", body: { logoBase64: null } }), "Logo removed")}>
                  Remove logo
                </Button>
              )}
            </div>
          </Field>
          <ErrorNote message={fileError} />
          <Button type="submit">Save branding</Button>
        </form>
      </Card>

      <Card title="Preview">
        <div className="overflow-hidden rounded-xl border border-stone-200">
          <div className="flex items-center gap-2 border-b border-stone-200 bg-white px-4 py-3">
            {shownLogo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={shownLogo} alt="" className="h-8 w-8 rounded-lg object-cover" />
            ) : (
              <div className="grid h-8 w-8 place-items-center rounded-lg text-sm font-bold text-white" style={{ background: palette[600] }}>{(name || "R")[0]}</div>
            )}
            <span className="font-semibold">{name || data.tenant.name}</span>
            <span className="ml-auto rounded-md px-2 py-1 text-xs font-medium text-white" style={{ background: palette[600] }}>Counter</span>
          </div>
          <div className="space-y-3 bg-stone-50 p-4">
            <div className="grid grid-cols-3 gap-2">
              {["T1", "T2", "T3"].map((x, i) => (
                <div key={x} className="grid aspect-square place-items-center rounded-lg border-2 text-sm font-semibold"
                  style={i === 1 ? { borderColor: palette[500], background: palette[50], color: palette[700] } : { borderColor: "#e7e5e4", background: "#fff" }}>
                  {x}
                </div>
              ))}
            </div>
            <button type="button" className="w-full rounded-lg py-2 text-sm font-medium text-white" style={{ background: palette[600] }}>Send to kitchen</button>
          </div>
        </div>
        <p className="mt-3 text-xs text-stone-500">Sign-in screens always show Restro OS. The restaurant's branding appears after staff sign in.</p>
      </Card>
    </div>
  );
}

function OutletsTab({ data }: { data: TenantDetail }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title={`Outlets · ${data.outlets.length}`}>
        <ul className="-my-2 divide-y divide-stone-100">
          {data.outlets.map((o) => (
            <li key={o.id} className="flex items-center justify-between py-2.5 text-sm">
              <div><div className="font-medium">{o.name}</div><div className="text-xs text-stone-500">Outlet {o.outlet_no} · {o.code} · {o.city ?? "—"} · {o.tables} tables</div></div>
              <Badge tone={o.is_active ? "green" : "stone"}>{o.is_active ? "Open" : "Closed"}</Badge>
            </li>
          ))}
        </ul>
      </Card>
      <Card title={`Staff · ${data.usage.staff} active`}>
        <ul className="-my-2 divide-y divide-stone-100">
          {data.users.map((u) => (
            <li key={u.id} className={`flex items-center justify-between py-2.5 text-sm ${u.is_active ? "" : "opacity-50"}`}>
              <div><div className="font-medium">{u.name}</div><div className="text-xs text-stone-500">{u.staff_code ? `ID ${u.staff_code} · ` : ""}{u.email ?? "PIN only"} · last sign-in {formatDate(u.last_login_at)}</div></div>
              <Badge>{ROLE_LABELS[u.role as Role] ?? u.role}</Badge>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function AccountTab({ data, run }: { data: TenantDetail; run: Run }) {
  const t = data.tenant;
  return (
    <Card title="Account details">
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
          run(() => api(`/admin/tenants/${t.id}`, { method: "PATCH", body: { name: f.name, gstin: f.gstin || undefined, contactEmail: f.contactEmail || undefined, contactPhone: f.contactPhone || undefined } }));
        }}
      >
        <Field label="Restaurant name"><Input name="name" defaultValue={t.name} required /></Field>
        <Field label="Restaurant ID" hint={`Restaurant number ${t.tenant_no}. Cannot be changed: staff IDs start with it`}><Input value={t.slug.toUpperCase()} disabled className="font-mono" /></Field>
        <Field label="GSTIN"><Input name="gstin" defaultValue={t.gstin ?? ""} /></Field>
        <Field label="Contact email"><Input name="contactEmail" type="email" defaultValue={t.contact_email ?? ""} /></Field>
        <Field label="Contact phone"><Input name="contactPhone" defaultValue={t.contact_phone ?? ""} /></Field>
        <div className="flex items-end"><Button type="submit">Save</Button></div>
      </form>
    </Card>
  );
}
