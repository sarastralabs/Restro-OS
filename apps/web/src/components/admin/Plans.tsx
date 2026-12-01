"use client";

import { useCallback, useEffect, useState } from "react";
import { FEATURES, LIMITS, formatINR, type Features, type Limits } from "@ros/shared";
import { api } from "@/lib/api";
import { Badge, Button, Card, ErrorNote, Field, Input, Toggle } from "../ui";
import type { Plan } from "./types";

/** Every plan side by side: price, limits and feature switches. Changes apply to all restaurants on the plan. */
export function Plans() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      setPlans((await api<{ plans: Plan[] }>("/admin/plans")).plans);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Plans & features</h1>
          <p className="text-sm text-stone-500">Changes apply straight away to every restaurant on the plan, except where a restaurant has its own custom setting.</p>
        </div>
        <Button onClick={() => setCreating((v) => !v)}>{creating ? "Close" : "+ New plan"}</Button>
      </div>
      <ErrorNote message={error} />
      {creating && <NewPlan onDone={() => { setCreating(false); load(); }} />}
      <div className="grid gap-5 md:grid-cols-2 2xl:grid-cols-4">
        {plans.map((p) => <PlanCard key={p.code} plan={p} onSaved={load} />)}
      </div>
    </div>
  );
}

function PlanCard({ plan, onSaved }: { plan: Plan; onSaved: () => void }) {
  const [draft, setDraft] = useState(plan);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => setDraft(plan), [plan]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(plan);

  async function save() {
    setError(null);
    try {
      await api(`/admin/plans/${plan.code}`, {
        method: "PATCH",
        body: {
          name: draft.name, description: draft.description, priceMonthly: Number(draft.price_monthly),
          limits: draft.limits, features: draft.features, isActive: draft.is_active,
        },
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Card className={plan.is_active ? "" : "opacity-70"}>
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="w-full rounded-md border border-transparent px-1 text-lg font-semibold hover:border-stone-200 focus:border-brand-500 focus:outline-none"
              aria-label="Plan name"
            />
            <div className="px-1 text-xs text-stone-500">{plan.code} · {plan.tenants} restaurant{plan.tenants === 1 ? "" : "s"}</div>
          </div>
          {!plan.is_active && <Badge>Retired</Badge>}
        </div>

        <Field label="Price per month (₹)">
          <Input type="number" min={0} value={draft.price_monthly} onChange={(e) => setDraft({ ...draft, price_monthly: e.target.value })} />
        </Field>
        <Field label="Description">
          <Input value={draft.description ?? ""} onChange={(e) => setDraft({ ...draft, description: e.target.value })} maxLength={200} />
        </Field>

        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">Limits</div>
          <div className="space-y-2">
            {LIMITS.map((l) => (
              <label key={l.key} className="flex items-center justify-between gap-3 text-sm">
                <span>{l.label}</span>
                <div className="w-24">
                  <Input type="number" min={0} value={draft.limits[l.key]}
                    onChange={(e) => setDraft({ ...draft, limits: { ...draft.limits, [l.key]: Number(e.target.value) } as Limits })} />
                </div>
              </label>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">Features</div>
          <ul className="space-y-2.5">
            {FEATURES.map((f) => (
              <li key={f.key} className="flex items-center justify-between gap-3 text-sm" title={f.description}>
                <span>{f.label}</span>
                <Toggle checked={draft.features[f.key]} label={`${plan.name}: ${f.label}`}
                  onChange={(v) => setDraft({ ...draft, features: { ...draft.features, [f.key]: v } as Features })} />
              </li>
            ))}
          </ul>
        </div>

        <ErrorNote message={error} />
        <div className="flex items-center justify-between gap-2 border-t border-stone-100 pt-3">
          <button
            className="text-xs text-stone-500 hover:text-stone-800"
            onClick={() => setDraft({ ...draft, is_active: !draft.is_active })}
          >
            {draft.is_active ? "Retire plan" : "Offer plan again"}
          </button>
          <div className="flex items-center gap-2">
            {saved && <span className="text-xs font-medium text-green-700">✓ Saved</span>}
            {dirty && <Button variant="ghost" onClick={() => setDraft(plan)}>Undo</Button>}
            <Button disabled={!dirty} onClick={save}>Save</Button>
          </div>
        </div>
        <p className="text-xs text-stone-400">{formatINR(Number(draft.price_monthly))} per restaurant per month</p>
      </div>
    </Card>
  );
}

function NewPlan({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title="New plan">
      <form
        className="grid gap-4 md:grid-cols-4 md:items-end"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
          try {
            await api("/admin/plans", {
              method: "POST",
              body: {
                code: f.code, name: f.name, priceMonthly: Number(f.price),
                limits: { max_outlets: 1, max_staff: 10, max_tables: 20 },
                features: Object.fromEntries(FEATURES.map((x) => [x.key, x.key !== "custom_branding"])),
              },
            });
            onDone();
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        <Field label="Name"><Input name="name" required /></Field>
        <Field label="Code" hint="Lowercase, e.g. pro_plus"><Input name="code" required pattern="[a-z][a-z0-9_\-]{1,30}" /></Field>
        <Field label="Price per month (₹)"><Input name="price" type="number" min={0} defaultValue={0} required /></Field>
        <Button type="submit">Create, then edit below</Button>
        <div className="md:col-span-4"><ErrorNote message={error} /></div>
      </form>
    </Card>
  );
}
