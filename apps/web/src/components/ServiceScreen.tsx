"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatINR, type SessionUser } from "@ros/shared";
import { api } from "@/lib/api";
import { beep, useLive } from "@/lib/live";
import { useOutlet } from "@/lib/outlet";
import { usePrintStatus } from "@/lib/printing";
import type { Floor, FloorTable, MenuCategory } from "@/lib/types";
import { REQUEST_LABEL } from "@/lib/types";
import { DayClosePanel } from "./DayClosePanel";
import { OrderWorkspace, type Target } from "./OrderWorkspace";
import { PrintProblems } from "./PrintProblems";
import { StaffClock } from "./StaffClock";
import { Badge, Button, ErrorNote, Select } from "./ui";

/**
 * Two views of the same live floor:
 * - Floor (waiter): tap a table, order, add more later, mark served, ask the counter for the bill.
 * - Counter (cashier): takes takeaway / delivery itself; sees every table live and handles its bill and payment.
 */
export function ServiceScreen({ user, mode }: { user: SessionUser; mode: "pos" | "waiter" }) {
  const { outlets, outlet, outletId, setOutletId, error: outletError } = useOutlet();
  const [floor, setFloor] = useState<Floor | null>(null);
  const [menu, setMenu] = useState<MenuCategory[]>([]);
  const [target, setTarget] = useState<Target | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showDay, setShowDay] = useState(false);
  const [showClock, setShowClock] = useState(false);
  const canClock = (user.permissions as string[]).includes("staff.clock") && !!user.entitlements?.features.staff;
  const canDayClose = (user.permissions as string[]).some((p) => p === "day.close" || p === "cash.manage");
  const [staleDay, setStaleDay] = useState<{ day: string; days: number } | null>(null);
  // Thermal printers: the counter watches for prints that failed or that no computer picked up.
  const { status: printStatus, reload: reloadPrint } = usePrintStatus(outletId, { watch: mode === "pos" });
  const lastRequests = useRef<number>(0);

  const loadFloor = useCallback(async () => {
    if (!outletId) return;
    try {
      const f = await api<Floor>(`/orders/floor?outletId=${outletId}`);
      // Counter: beep for bill requests and ready takeaway food. Floor: guest calls and food that just became ready.
      const attention = mode === "pos"
        ? f.requests.filter((r) => r.type === "bill").length + f.counter.reduce((s, o) => s + o.ready_items, 0)
        : f.requests.length + f.tables.reduce((s, t) => s + t.ready_items, 0);
      if (attention > lastRequests.current) beep();
      lastRequests.current = attention;
      setFloor(f);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId, mode]);

  const loadMenu = useCallback(async () => {
    if (!outletId) return;
    const r = await api<{ categories: MenuCategory[] }>(`/menu?outletId=${outletId}`);
    setMenu(r.categories);
  }, [outletId]);

  useEffect(() => { loadFloor(); loadMenu(); }, [loadFloor, loadMenu]);

  // A business day nobody closed keeps taking new bills on its old date; warn the counter.
  const loadStale = useCallback(async () => {
    if (!outletId || mode !== "pos" || !canDayClose) return;
    try {
      const d = await api<{ day: { day: string } | null; staleDays?: number }>(`/day/current?outletId=${outletId}`);
      setStaleDay(d.day && (d.staleDays ?? 0) > 0 ? { day: d.day.day, days: d.staleDays! } : null);
    } catch {
      setStaleDay(null);
    }
  }, [outletId, mode, canDayClose]);
  useEffect(() => { loadStale(); }, [loadStale]);

  useLive((e) => {
    if (e.outletId && e.outletId !== outletId) return;
    if (e.kind === "menu") loadMenu();
    loadFloor();
    loadStale();
    setRefreshKey((k) => k + 1);
  });

  if (!outletId) return <ErrorNote message={outletError ?? "You are not assigned to an outlet yet."} />;

  if (showClock && outletId) return <StaffClock outletId={outletId} onBack={() => setShowClock(false)} />;
  if (showDay) return <DayClosePanel user={user} outletId={outletId} onBack={() => { setShowDay(false); loadFloor(); }} />;

  if (target) {
    return (
      <OrderWorkspace
        user={user}
        outletId={outletId}
        target={target}
        menu={menu}
        kitchenScreen={!!floor?.outlet.kitchen_screen}
        printing={printStatus ? { billPrinter: printStatus.billPrinter, printers: printStatus.printers } : undefined}
        mode={mode}
        refreshKey={refreshKey}
        onClose={() => { setTarget(null); loadFloor(); }}
        onOpened={(orderId) => setTarget({ kind: "order", orderId })}
      />
    );
  }

  const areas = [...new Set(floor?.tables.map((t) => t.area))];
  // The counter only acts on bill requests; guest calls for a waiter or water are for the floor.
  const requests = (floor?.requests ?? []).filter((r) => mode === "waiter" || r.type === "bill");

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold">{mode === "pos" ? "Counter" : "Floor"}</h1>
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
            {canClock && <Button variant="secondary" onClick={() => setShowClock(true)}>Staff clock</Button>}
            {canDayClose && <Button variant="secondary" onClick={() => setShowDay(true)}>Day close</Button>}
          </div>
        )}
      </div>

      <ErrorNote message={error} />

      {mode === "pos" && printStatus && <PrintProblems problems={printStatus.problems} onChange={reloadPrint} />}

      {staleDay && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200" role="alert">
          <span>Business day <b>{staleDay.day}</b> is still open from {staleDay.days} day{staleDay.days === 1 ? "" : "s"} ago, so new bills are counted on it. Close it to start a fresh day.</span>
          <Button variant="secondary" onClick={() => setShowDay(true)}>Close it</Button>
        </div>
      )}

      {requests.length > 0 && (
        <div className="space-y-2">
          {requests.map((r) => {
            const orderId = floor!.tables.find((t) => t.id === r.table_id)?.order_id;
            return (
              <div key={r.id} className="flex items-center justify-between rounded-xl bg-amber-50 px-4 py-3 ring-1 ring-amber-200">
                <span className="text-sm">
                  <span className="font-semibold">Table {r.table_name}</span> · {r.type === "bill" ? "Bill requested" : REQUEST_LABEL[r.type]}
                  <span className="text-stone-500"> · {minutesAgo(r.created_at)}</span>
                </span>
                {r.type === "bill" ? (
                  mode === "pos" && orderId
                    ? <Button onClick={() => setTarget({ kind: "order", orderId })}>Open bill</Button>
                    : <span className="text-xs text-stone-500">Counter notified</span>
                ) : (
                  <Button variant="secondary" onClick={async () => { await api(`/orders/requests/${r.id}/resolve`, { method: "POST" }); loadFloor(); }}>Done</Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {mode === "pos" && (
        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500">Takeaway & delivery</h2>
          {floor && floor.counter.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {floor.counter.map((o) => (
                <button key={o.id} onClick={() => setTarget({ kind: "order", orderId: o.id })} className="rounded-xl border border-stone-200 bg-white p-3 text-left shadow-sm hover:border-brand-500">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">#{o.order_no} · {o.type === "takeaway" ? "Takeaway" : "Delivery"}</span>
                    <KitchenBadge ready={o.ready_items} kitchen={o.kitchen_items} cooking={o.cooking_items} served={o.served_items} />
                  </div>
                  <div className="mt-1 text-sm text-stone-500">{o.customer_name ?? "Walk-in"} · {formatINR(o.total)}{o.status === "billed" ? " · bill printed" : ""}</div>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-stone-500">No open takeaway or delivery orders. Start one with + Takeaway or + Delivery.</p>
          )}
        </section>
      )}

      {mode === "pos" && floor && floor.tables.length > 0 && (
        <div className="border-t border-stone-200 pt-4">
          <h2 className="text-base font-semibold">Tables</h2>
          <p className="text-sm text-stone-500">Live from the waiters. Tap a busy table for its bill.</p>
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
                // The counter doesn't seat or order for tables: a free table has nothing to open there.
                onClick={t.order_id ? () => setTarget({ kind: "order", orderId: t.order_id! })
                  : mode === "waiter" ? () => setTarget({ kind: "new", type: "dine_in", tableId: t.id, tableName: t.name }) : undefined}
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

      <Legend kitchenScreen={!!floor?.outlet.kitchen_screen} />
    </div>
  );
}

function TableTile({ table: t, onClick }: { table: FloorTable; onClick?: () => void }) {
  const state = !t.order_id ? "free" : t.order_status === "billed" ? "billed" : t.bill_requested ? "asked" : "busy";
  const styles = {
    free: "bg-white border-stone-200 text-stone-700",
    busy: "bg-brand-50 border-brand-500 text-brand-700",
    asked: "bg-amber-50 border-amber-500 text-amber-800",
    billed: "bg-green-50 border-green-500 text-green-800",
  }[state];
  return (
    <button onClick={onClick} disabled={!onClick} className={`relative flex aspect-square flex-col items-center justify-center rounded-xl border-2 p-2 shadow-sm transition enabled:hover:shadow disabled:cursor-default ${styles}`}>
      {t.order_id && (
        <span className="absolute right-1.5 top-1.5"><KitchenBadge ready={t.ready_items} kitchen={t.kitchen_items} cooking={t.cooking_items} served={t.served_items} compact /></span>
      )}
      <span className="text-lg font-semibold">{t.name}</span>
      {t.order_id ? (
        <>
          <span className="text-xs tabular-nums">{formatINR(t.total ?? 0)}</span>
          <span className="max-w-full truncate text-[11px] opacity-70">
            {state === "asked" ? "Bill requested" : state === "billed" ? "Bill printed" : [t.waiter_name?.split(" ")[0], minutesAgo(t.order_started!)].filter(Boolean).join(" · ")}
          </span>
        </>
      ) : (
        <span className="text-xs text-stone-400">{t.seats} seats</span>
      )}
    </button>
  );
}

/** Where the food is: "2 ready" (green) first, then "3 cooking" / "3 in kitchen" (amber), else "Served". */
export function KitchenBadge({ ready, kitchen, cooking = 0, served, compact = false }: { ready: number; kitchen: number; cooking?: number; served: number; compact?: boolean }) {
  const pill = `rounded-full font-bold text-white ${compact ? "px-1.5 text-[10px]" : "px-2 py-0.5 text-xs"}`;
  if (ready > 0) return <span className={`${pill} bg-green-600`}>{ready} ready</span>;
  if (kitchen > 0) return <span className={`${pill} bg-amber-500`}>{kitchen} {cooking === kitchen ? "cooking" : "in kitchen"}</span>;
  if (served > 0) return <span className={`${pill} bg-stone-500`}>Served</span>;
  return null;
}

function Legend({ kitchenScreen }: { kitchenScreen: boolean }) {
  return (
    <div className="flex flex-wrap gap-4 text-xs text-stone-500">
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border-2 border-stone-200 bg-white" /> Free</span>
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border-2 border-brand-500 bg-brand-50" /> Ordering / eating</span>
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border-2 border-amber-500 bg-amber-50" /> Bill requested</span>
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border-2 border-green-500 bg-green-50" /> Bill printed</span>
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-amber-500" /> In kitchen</span>
      {kitchenScreen && <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-green-600" /> Ready to serve</span>}
      <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-stone-500" /> All served</span>
      <span>Tables free up once the bill is paid.</span>
    </div>
  );
}

export function minutesAgo(iso: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
