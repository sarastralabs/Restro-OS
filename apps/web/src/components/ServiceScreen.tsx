"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatINR, type SessionUser } from "@ros/shared";
import { api } from "@/lib/api";
import { beep, useLive } from "@/lib/live";
import { useOutlet } from "@/lib/outlet";
import type { Floor, FloorTable, MenuCategory } from "@/lib/types";
import { REQUEST_LABEL } from "@/lib/types";
import { DayClosePanel } from "./DayClosePanel";
import { OrderWorkspace, type Target } from "./OrderWorkspace";
import { Badge, Button, ErrorNote, Select } from "./ui";

/** Floor + ordering screen shared by the POS (counter) and the waiter's phone. */
export function ServiceScreen({ user, mode }: { user: SessionUser; mode: "pos" | "waiter" }) {
  const { outlets, outlet, outletId, setOutletId, error: outletError } = useOutlet();
  const [floor, setFloor] = useState<Floor | null>(null);
  const [menu, setMenu] = useState<MenuCategory[]>([]);
  const [target, setTarget] = useState<Target | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showDay, setShowDay] = useState(false);
  const canDayClose = (user.permissions as string[]).some((p) => p === "day.close" || p === "cash.manage");
  const lastRequests = useRef<number>(0);

  const loadFloor = useCallback(async () => {
    if (!outletId) return;
    try {
      const f = await api<Floor>(`/orders/floor?outletId=${outletId}`);
      const attention = f.requests.length + f.tables.reduce((s, t) => s + t.pending_items, 0);
      if (attention > lastRequests.current) beep();
      lastRequests.current = attention;
      setFloor(f);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId]);

  const loadMenu = useCallback(async () => {
    if (!outletId) return;
    const r = await api<{ categories: MenuCategory[] }>(`/menu?outletId=${outletId}`);
    setMenu(r.categories);
  }, [outletId]);

  useEffect(() => { loadFloor(); loadMenu(); }, [loadFloor, loadMenu]);

  useLive((e) => {
    if (e.outletId && e.outletId !== outletId) return;
    if (e.kind === "menu") loadMenu();
    loadFloor();
    setRefreshKey((k) => k + 1);
  });

  if (!outletId) return <ErrorNote message={outletError ?? "You are not assigned to an outlet yet."} />;

  if (showDay) return <DayClosePanel user={user} outletId={outletId} onBack={() => { setShowDay(false); loadFloor(); }} />;

  if (target) {
    return (
      <OrderWorkspace
        user={user}
        outletId={outletId}
        target={target}
        menu={menu}
        refreshKey={refreshKey}
        onClose={() => { setTarget(null); loadFloor(); }}
        onOpened={(orderId) => setTarget({ kind: "order", orderId })}
      />
    );
  }

  const areas = [...new Set(floor?.tables.map((t) => t.area))];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold">{mode === "pos" ? "Counter" : "My floor"}</h1>
          {outlets.length > 1 ? (
            <div className="w-56">
              <Select value={outletId} onChange={(e) => setOutletId(e.target.value)} aria-label="Outlet">
                {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </Select>
            </div>
          ) : (
            <span className="text-sm text-stone-500">{outlet?.name}</span>
          )}
        </div>
        {mode === "pos" && (
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setTarget({ kind: "new", type: "takeaway" })}>+ Takeaway</Button>
            <Button variant="secondary" onClick={() => setTarget({ kind: "new", type: "delivery" })}>+ Delivery</Button>
            {canDayClose && <Button variant="secondary" onClick={() => setShowDay(true)}>Day close</Button>}
          </div>
        )}
      </div>

      <ErrorNote message={error} />

      {floor && floor.requests.length > 0 && (
        <div className="space-y-2">
          {floor.requests.map((r) => (
            <div key={r.id} className="flex items-center justify-between rounded-xl bg-amber-50 px-4 py-3 ring-1 ring-amber-200">
              <span className="text-sm">
                <span className="font-semibold">Table {r.table_name}</span> · {REQUEST_LABEL[r.type]}
                <span className="text-stone-500"> · {minutesAgo(r.created_at)}</span>
              </span>
              <Button variant="secondary" onClick={async () => { await api(`/orders/requests/${r.id}/resolve`, { method: "POST" }); loadFloor(); }}>Done</Button>
            </div>
          ))}
        </div>
      )}

      {areas.map((area) => (
        <section key={area}>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500">{area}</h2>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8">
            {floor!.tables.filter((t) => t.area === area).map((t) => (
              <TableTile
                key={t.id}
                table={t}
                onClick={() => setTarget(t.order_id ? { kind: "order", orderId: t.order_id } : { kind: "new", type: "dine_in", tableId: t.id, tableName: t.name })}
              />
            ))}
          </div>
        </section>
      ))}

      {floor && floor.tables.length === 0 && (
        <p className="rounded-xl border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500">
          No tables yet. An owner or manager can add them under Dashboard → Tables & QR.
        </p>
      )}

      {mode === "pos" && floor && floor.counter.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500">Takeaway & delivery</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {floor.counter.map((o) => (
              <button key={o.id} onClick={() => setTarget({ kind: "order", orderId: o.id })} className="rounded-xl border border-stone-200 bg-white p-3 text-left shadow-sm hover:border-brand-500">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">#{o.order_no} · {o.type === "takeaway" ? "Takeaway" : "Delivery"}</span>
                  {o.ready_items > 0 && <Badge tone="green">Ready</Badge>}
                </div>
                <div className="mt-1 text-sm text-stone-500">{o.customer_name ?? "Walk-in"} · {formatINR(o.total)}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      <Legend />
    </div>
  );
}

function TableTile({ table: t, onClick }: { table: FloorTable; onClick: () => void }) {
  const state = !t.order_id ? "free" : t.order_status === "billed" ? "billed" : "busy";
  const styles = {
    free: "bg-white border-stone-200 text-stone-700",
    busy: "bg-brand-50 border-brand-500 text-brand-700",
    billed: "bg-green-50 border-green-500 text-green-800",
  }[state];
  return (
    <button onClick={onClick} className={`relative flex aspect-square flex-col items-center justify-center rounded-xl border-2 p-2 shadow-sm transition hover:shadow ${styles}`}>
      {(t.pending_items > 0 || t.ready_items > 0) && (
        <span className={`absolute right-1.5 top-1.5 rounded-full px-1.5 text-[10px] font-bold text-white ${t.pending_items ? "bg-amber-500" : "bg-green-600"}`}>
          {t.pending_items ? `${t.pending_items} new` : `${t.ready_items} ready`}
        </span>
      )}
      <span className="text-lg font-semibold">{t.name}</span>
      {t.order_id ? (
        <>
          <span className="text-xs tabular-nums">{formatINR(t.total ?? 0)}</span>
          <span className="text-[11px] opacity-70">{minutesAgo(t.order_started!)}</span>
        </>
      ) : (
        <span className="text-xs text-stone-400">{t.seats} seats</span>
      )}
    </button>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-4 text-xs text-stone-500">
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border-2 border-stone-200 bg-white" /> Free</span>
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border-2 border-brand-500 bg-brand-50" /> Ordering / eating</span>
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border-2 border-green-500 bg-green-50" /> Bill printed</span>
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-amber-500" /> Guest QR items to accept</span>
    </div>
  );
}

export function minutesAgo(iso: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
