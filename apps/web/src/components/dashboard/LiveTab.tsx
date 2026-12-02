"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatINR } from "@ros/shared";
import { api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { useOutlet } from "@/lib/outlet";
import type { Floor } from "@/lib/types";
import { KitchenBadge, minutesAgo } from "../ServiceScreen";
import { Badge, Card, ErrorNote, Select } from "../ui";

/** Owner / manager view of what's running right now: every busy table and counter order, where its food is, and the bill. */
export function LiveTab() {
  const { outlets, outletId, setOutletId, error: outletError } = useOutlet();
  const [floor, setFloor] = useState<Floor | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!outletId) return;
    try {
      setFloor(await api<Floor>(`/orders/floor?outletId=${outletId}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId]);
  useEffect(() => { load(); }, [load]);
  useLive((e) => { if (!e.outletId || e.outletId === outletId) load(); });

  const busy = floor?.tables.filter((t) => t.order_id) ?? [];
  const free = (floor?.tables.length ?? 0) - busy.length;
  const rows = [
    ...busy.map((t) => ({ key: t.id, label: `Table ${t.name}${t.waiter_name ? ` · ${t.waiter_name}` : ""}`, asked: t.bill_requested, status: t.order_status, total: t.total, started: t.order_started, kitchen: t.kitchen_items, cooking: t.cooking_items, ready: t.ready_items, served: t.served_items })),
    ...(floor?.counter ?? []).map((o) => ({ key: o.id, asked: false, label: `#${o.order_no} · ${o.type === "takeaway" ? "Takeaway" : "Delivery"}`, status: o.status, total: o.total, started: o.created_at, kitchen: o.kitchen_items, cooking: o.cooking_items, ready: o.ready_items, served: o.served_items })),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {outlets.length > 1 ? (
          <div className="w-60">
            <Select value={outletId ?? ""} onChange={(e) => setOutletId(e.target.value)} aria-label="Outlet">
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </div>
        ) : <span />}
        <div className="flex items-center gap-3 text-sm text-stone-500">
          {floor && <span>{busy.length} busy · {free} free{floor.outlet.kitchen_screen ? " · kitchen screen on" : ""}</span>}
          <Link href="/pos" className="font-medium text-brand-700 hover:underline">Open counter →</Link>
        </div>
      </div>
      <ErrorNote message={error ?? outletError} />
      <Card>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-stone-500">No running orders right now.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-stone-500">
                <th className="pb-2">Table / order</th><th className="pb-2">Food</th><th className="pb-2">Bill</th><th className="pb-2 text-right">Total</th><th className="pb-2 text-right">Since</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className="py-2 font-medium">{r.label}</td>
                  <td className="py-2">
                    <KitchenBadge ready={r.ready} kitchen={r.kitchen} cooking={r.cooking} served={r.served} />
                    {r.kitchen + r.ready + r.served === 0 && <span className="text-xs text-stone-400">Nothing ordered yet</span>}
                  </td>
                  <td className="py-2">{r.status === "billed" ? <Badge tone="green">Bill printed</Badge> : r.asked ? <Badge tone="amber">Bill requested</Badge> : <Badge>Open</Badge>}</td>
                  <td className="py-2 text-right tabular-nums">{formatINR(r.total ?? 0)}</td>
                  <td className="py-2 text-right text-stone-500">{r.started ? minutesAgo(r.started) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <p className="text-xs text-stone-500">Updates live. A table frees up as soon as its bill is fully paid.</p>
    </div>
  );
}
