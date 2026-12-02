"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionUser } from "@ros/shared";
import { AppShell } from "@/components/AppShell";
import { FoodDot } from "@/components/menu";
import { minutesAgo } from "@/components/ServiceScreen";
import { Button, ErrorNote, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { beep, useLive } from "@/lib/live";
import { useOutlet } from "@/lib/outlet";

interface TicketItem { id: string; name: string; variant: string | null; addons: { name: string }[]; combo?: { name: string }[]; qty: number; notes: string | null; status: "new" | "preparing" | "ready"; food_type: string }
interface Ticket {
  id: string; kot_no: number; station: string; created_at: string; order_id: string; order_no: number;
  type: string; order_notes: string | null; table_name: string | null; created_by_name: string | null; items: TicketItem[];
}

const ROLES = ["owner" as const, "manager" as const, "kitchen" as const, "cashier" as const];

export default function KdsPage() {
  return <AppShell roles={ROLES} wide>{(user) => <Kds user={user} />}</AppShell>;
}

function Kds({ user: _user }: { user: SessionUser }) {
  const { outlets, outletId, setOutletId } = useOutlet();
  const [station, setStation] = useState<string>(() => (typeof window === "undefined" ? "" : localStorage.getItem("ros.station") ?? ""));
  const [data, setData] = useState<{ tickets: Ticket[]; stations: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);
  const known = useRef<Set<string> | null>(null);

  const load = useCallback(async () => {
    if (!outletId) return;
    try {
      const r = await api<{ tickets: Ticket[]; stations: string[] }>(`/kds?outletId=${outletId}${station ? `&station=${station}` : ""}`);
      const ids = new Set(r.tickets.map((t) => t.id));
      if (known.current && [...ids].some((id) => !known.current!.has(id))) beep();
      known.current = ids;
      setData(r);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId, station]);

  useEffect(() => { known.current = null; load(); }, [load]);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(t); }, []);
  useLive((e) => { if (!e.outletId || e.outletId === outletId) load(); });

  async function setItem(id: string, status: string) {
    try {
      await api(`/kds/items/${id}`, { method: "PATCH", body: { status } });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function bump(id: string) {
    try {
      await api(`/kds/kots/${id}/bump`, { method: "POST" });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const tickets = (data?.tickets ?? []).filter((t) => t.items.some((i) => i.status !== "ready"));
  const ready = (data?.tickets ?? []).filter((t) => t.items.every((i) => i.status === "ready"));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Kitchen</h1>
        {outlets.length > 1 && (
          <div className="w-52"><Select value={outletId ?? ""} onChange={(e) => setOutletId(e.target.value)}>{outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></div>
        )}
        <div className="flex gap-1">
          {["", ...(data?.stations ?? [])].map((s) => (
            <button
              key={s || "all"}
              onClick={() => { setStation(s); localStorage.setItem("ros.station", s); }}
              className={`rounded-full px-3 py-1 text-sm font-medium capitalize ${station === s ? "bg-stone-900 text-white" : "bg-white ring-1 ring-stone-200"}`}
            >
              {s || "All stations"}
            </button>
          ))}
        </div>
        <span className="ml-auto text-sm text-stone-500">{tickets.length} open ticket{tickets.length === 1 ? "" : "s"} · {ready.length} waiting for pickup</span>
      </div>
      <ErrorNote message={error} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
        {tickets.map((t) => {
          const age = (Date.now() - new Date(t.created_at).getTime()) / 60000;
          const tone = age > 20 ? "border-red-500" : age > 10 ? "border-amber-500" : "border-stone-300";
          return (
            <article key={t.id} className={`flex flex-col rounded-xl border-t-4 bg-white shadow-sm ${tone}`}>
              <header className="flex items-start justify-between border-b border-stone-100 px-4 py-2.5">
                <div>
                  <div className="text-lg font-bold">{t.table_name ? `Table ${t.table_name}` : t.type === "takeaway" ? "Takeaway" : "Delivery"}</div>
                  <div className="text-xs text-stone-500">KOT {t.kot_no} · #{t.order_no} · <span className="capitalize">{t.station}</span>{t.created_by_name ? ` · ${t.created_by_name}` : " · QR"}</div>
                </div>
                <span className={`text-sm font-semibold tabular-nums ${age > 20 ? "text-red-600" : age > 10 ? "text-amber-600" : "text-stone-500"}`}>{minutesAgo(t.created_at)}</span>
              </header>
              <ul className="flex-1 divide-y divide-stone-100 px-4">
                {t.items.map((i) => (
                  <li key={i.id} className="flex items-start justify-between gap-2 py-2">
                    <button className="flex items-start gap-2 text-left" onClick={() => setItem(i.id, i.status === "new" ? "preparing" : i.status === "preparing" ? "ready" : "preparing")}>
                      <span className="mt-1.5"><FoodDot type={i.food_type as "veg"} /></span>
                      <span className={i.status === "ready" ? "text-stone-400 line-through" : ""}>
                        <span className="text-base font-semibold">{i.qty} × {i.name}</span>
                        {i.variant && <span className="text-stone-500"> ({i.variant})</span>}
                        {i.combo?.map((p, n) => <span key={n} className="block text-sm text-stone-700">· {p.name}</span>)}
                        {i.addons.length > 0 && <span className="block text-sm text-stone-600">+ {i.addons.map((a) => a.name).join(", ")}</span>}
                        {i.notes && <span className="block text-sm font-medium text-red-700">⚑ {i.notes}</span>}
                      </span>
                    </button>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${i.status === "preparing" ? "bg-brand-100 text-brand-700" : i.status === "ready" ? "bg-green-100 text-green-700" : "bg-stone-100 text-stone-600"}`}>
                      {i.status === "new" ? "New" : i.status === "preparing" ? "Cooking" : "Ready"}
                    </span>
                  </li>
                ))}
              </ul>
              {t.order_notes && <p className="px-4 pb-2 text-sm text-stone-600">Note: {t.order_notes}</p>}
              <div className="p-3"><Button className="w-full py-2.5" onClick={() => bump(t.id)}>Bump · all ready</Button></div>
            </article>
          );
        })}
      </div>
      {data && tickets.length === 0 && <p className="rounded-xl border border-dashed border-stone-300 p-12 text-center text-stone-500">No tickets. New orders appear here instantly.</p>}

      {ready.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500">Ready, waiting for pickup</h2>
          <div className="flex flex-wrap gap-2">
            {ready.map((t) => (
              <span key={t.id} className="rounded-lg bg-green-50 px-3 py-1.5 text-sm text-green-800 ring-1 ring-green-200">
                {t.table_name ? `Table ${t.table_name}` : `#${t.order_no}`} · KOT {t.kot_no}
              </span>
            ))}
          </div>
        </section>
      )}
      <p className="text-xs text-stone-500">Tap a dish to move it New → Cooking → Ready. Tickets turn amber after 10 minutes and red after 20.</p>
    </div>
  );
}
