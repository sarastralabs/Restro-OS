"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatINR } from "@ros/shared";
import { api } from "@/lib/api";
import { useOutlet } from "@/lib/outlet";
import { Card, ErrorNote, Input, Select, Stat } from "../ui";

interface Summary {
  totals: { orders: number; net_sales: string; gross_sales: string; discounts: string; tax: string; service_charge: string; tips: string; guests: number; cancelled: number; running: number };
  byPayment: { method: string; count: number; amount: string }[];
  byType: { type: string; source: string; orders: number; sales: string }[];
  topItems: { name: string; qty: number; sales: string }[];
  byHour: { hour: number; orders: number; sales: string }[];
  byOutlet: { name: string; orders: number; sales: string }[];
  voids: { name: string; qty: number; void_reason: string; voided_by: string | null; updated_at: string }[];
  upsell: { lines: number; qty: number; sales: string; orders: number; top: { name: string; suggested_with: string | null; qty: number; sales: string }[] };
}

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export function ReportsTab() {
  const { outlets } = useOutlet();
  const [outletId, setOutletId] = useState("");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Only the latest request may update the screen (quick date or outlet changes).
  const latest = useRef(0);
  const load = useCallback(async () => {
    const seq = ++latest.current;
    try {
      const d = await api<Summary>(`/reports/summary?from=${from}&to=${to}${outletId ? `&outletId=${outletId}` : ""}`);
      if (seq !== latest.current) return;
      setData(d);
      setError(null);
    } catch (e) {
      if (seq === latest.current) setError((e as Error).message);
    }
  }, [from, to, outletId]);
  useEffect(() => { load(); }, [load]);

  const t = data?.totals;
  const maxHour = Math.max(1, ...(data?.byHour.map((h) => Number(h.sales)) ?? [1]));
  const avg = t && t.orders ? Number(t.net_sales) / t.orders : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-56"><Select value={outletId} onChange={(e) => setOutletId(e.target.value)} aria-label="Outlet"><option value="">All outlets</option>{outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></div>
        <div className="w-40"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /></div>
        <div className="w-40"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" /></div>
      </div>
      <ErrorNote message={error} />

      {t && (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
            <Stat label="Net sales (incl. GST)" value={formatINR(t.net_sales)} />
            <Stat label="Paid orders" value={t.orders} />
            <Stat label="Average bill" value={formatINR(avg)} />
            <Stat label="GST collected" value={formatINR(t.tax)} />
            <Stat label="Running now" value={t.running} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="Sales by hour" className="lg:col-span-2">
              {data.byHour.length ? (
                <div className="flex h-48 items-end gap-1.5">
                  {Array.from({ length: 24 }, (_, h) => data.byHour.find((x) => x.hour === h)).map((row, h) => (
                    <div key={h} className="group flex flex-1 flex-col items-center gap-1" title={row ? `${h}:00 · ${row.orders} orders · ${formatINR(row.sales)}` : `${h}:00 · no sales`}>
                      <div className="w-full rounded-t bg-brand-500/80 group-hover:bg-brand-600" style={{ height: `${row ? Math.max(4, (Number(row.sales) / maxHour) * 160) : 0}px` }} />
                      <span className="text-[10px] text-stone-400">{h % 3 === 0 ? h : ""}</span>
                    </div>
                  ))}
                </div>
              ) : <p className="py-10 text-center text-sm text-stone-500">No paid orders in this period.</p>}
            </Card>
            <Card title="Payments">
              <Table rows={data.byPayment.map((p) => [p.method.toUpperCase(), String(p.count), formatINR(p.amount)])} head={["Method", "Count", "Amount"]} />
              <dl className="mt-4 space-y-1 text-sm text-stone-600">
                <div className="flex justify-between"><dt>Gross (before discount, tax)</dt><dd className="tabular-nums">{formatINR(t.gross_sales)}</dd></div>
                <div className="flex justify-between"><dt>Discounts</dt><dd className="tabular-nums">−{formatINR(t.discounts)}</dd></div>
                <div className="flex justify-between"><dt>Service charge</dt><dd className="tabular-nums">{formatINR(t.service_charge)}</dd></div>
                <div className="flex justify-between"><dt>CGST / SGST</dt><dd className="tabular-nums">{formatINR(Number(t.tax) / 2)} each</dd></div>
                <div className="flex justify-between"><dt>Tips</dt><dd className="tabular-nums">{formatINR(t.tips)}</dd></div>
                <div className="flex justify-between"><dt>Cancelled orders</dt><dd className="tabular-nums">{t.cancelled}</dd></div>
              </dl>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="Top dishes"><Table head={["Dish", "Qty", "Sales"]} rows={data.topItems.map((i) => [i.name, String(i.qty), formatINR(i.sales)])} /></Card>
            <Card title="By channel"><Table head={["Channel", "Orders", "Sales"]} rows={data.byType.map((r) => [`${r.type.replace("_", "-")} · ${r.source.toUpperCase()}`, String(r.orders), formatINR(r.sales)])} /></Card>
            <Card title="Voided after sending to kitchen"><Table head={["Dish", "Reason", "By"]} rows={data.voids.map((v) => [`${v.qty} × ${v.name}`, v.void_reason, v.voided_by ?? "—"])} /></Card>
          </div>
          <Card title="Upsells (added from “goes well with”)">
            {data.upsell.qty > 0 ? (
              <>
                <p className="mb-3 text-sm text-stone-600">
                  <span className="font-semibold text-stone-900">{formatINR(data.upsell.sales)}</span> from {data.upsell.qty} suggested dish{data.upsell.qty > 1 ? "es" : ""} on {data.upsell.orders} order{data.upsell.orders > 1 ? "s" : ""}
                  {Number(data.totals.gross_sales) > 0 && <> · {((Number(data.upsell.sales) / Number(data.totals.gross_sales)) * 100).toFixed(1)}% of food sales</>}
                </p>
                <Table head={["Dish", "Suggested with", "Qty", "Sales"]} rows={data.upsell.top.map((u) => [u.name, u.suggested_with ?? "—", String(u.qty), formatINR(u.sales)])} />
              </>
            ) : (
              <p className="text-sm text-stone-500">No suggested dishes sold yet. Set “Goes well with” on dishes in the Menu tab.</p>
            )}
          </Card>
          {!outletId && data.byOutlet.length > 1 && (
            <Card title="By outlet"><Table head={["Outlet", "Orders", "Sales"]} rows={data.byOutlet.map((o) => [o.name, String(o.orders), formatINR(o.sales)])} /></Card>
          )}
        </>
      )}
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  if (!rows.length) return <p className="text-sm text-stone-500">Nothing yet.</p>;
  return (
    <table className="w-full text-sm">
      <thead><tr className="text-left text-xs uppercase tracking-wide text-stone-500">{head.map((h, i) => <th key={h} className={`pb-2 ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
      <tbody className="divide-y divide-stone-100">
        {rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={`py-1.5 ${j ? "text-right tabular-nums" : ""}`}>{c}</td>)}</tr>)}
      </tbody>
    </table>
  );
}
