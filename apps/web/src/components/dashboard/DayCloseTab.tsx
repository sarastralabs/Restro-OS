"use client";

import { useCallback, useEffect, useState } from "react";
import { formatINR, type SessionUser } from "@ros/shared";
import { api } from "@/lib/api";
import { useOutlet } from "@/lib/outlet";
import { Badge, Button, Card, ErrorNote, Select, Stat, formatDate } from "../ui";

interface DayRow {
  id: string; day: string; status: "open" | "closed"; opened_at: string; closed_at: string | null;
  cash_expected: string | null; cash_counted: string | null; cash_difference: string | null;
  reopened_count: number; closed_by_name: string | null; orders: number; sales: string;
}
interface Methods { cash: number; upi: number; card: number; online: number }
interface Report {
  day: {
    id: string; day: string; status: "open" | "closed"; opened_at: string; closed_at: string | null; closed_by_name: string | null;
    outlet_name: string; outlet_code: string; tenant_name: string; opening_float: string; notes: string | null; reopened_count: number;
    cash_expected: string | null; cash_counted: string | null; cash_difference: string | null; counted: Partial<Methods>;
  };
  sales: { orders: number; gross_sales: string; discounts: string; service_charge: string; tax: string; round_off: string; net_sales: string; tips: string; cancelled: number };
  byType: { type: string; source: string; orders: number; sales: string }[];
  voids: { name: string; qty: number; void_reason: string; voided_by: string | null }[];
  totals: { byMethod: Methods; cashIn: number; cashOut: number; openingFloat: number; cashExpected: number };
  frozen: { expected: Methods; counted: Partial<Methods> } | null;
  shifts: { id: string; cashier_name: string; opening_float: string; started_at: string; ended_at: string | null; expected_cash: string | null; counted_cash: string | null; difference: string | null; handed_over_to: string | null }[];
  entries: { id: string; kind: "in" | "out"; amount: string; reason: string; created_at: string; created_by_name: string | null }[];
  paymentsAfterClose: number;
}

const METHODS: { key: keyof Methods; label: string }[] = [
  { key: "cash", label: "Cash" }, { key: "upi", label: "UPI" }, { key: "card", label: "Card" }, { key: "online", label: "Online (Razorpay)" },
];

function Diff({ value }: { value: number | string | null }) {
  if (value === null || value === undefined) return <span className="text-stone-400">—</span>;
  const n = Number(value);
  if (Math.abs(n) < 0.005) return <Badge tone="green">Matches</Badge>;
  return <Badge tone={n < 0 ? "red" : "amber"}>{n < 0 ? "Short" : "Over"} {formatINR(Math.abs(n))}</Badge>;
}

/** Closed and open business days with the printable day-end report; owners can reopen the latest closed day. */
export function DayCloseTab({ user }: { user: SessionUser }) {
  const { outlets, outletId, setOutletId, error: outletError } = useOutlet();
  const [days, setDays] = useState<DayRow[]>([]);
  const [reportId, setReportId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!outletId) return;
    try {
      setDays((await api<{ days: DayRow[] }>(`/day?outletId=${outletId}`)).days);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId]);
  useEffect(() => { load(); }, [load]);

  if (reportId) {
    const latestId = days[0]?.id;
    return <ReportView id={reportId} user={user} isLatest={reportId === latestId} onBack={() => { setReportId(null); load(); }} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-64">
          <Select value={outletId ?? ""} onChange={(e) => setOutletId(e.target.value)} aria-label="Outlet">
            {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        </div>
        <p className="text-sm text-stone-500">Days close at the counter under Counter → Day close.</p>
      </div>
      <ErrorNote message={error ?? outletError} />
      <Card title="Business days">
        {days.length === 0 ? (
          <p className="py-6 text-center text-sm text-stone-500">No business days yet. A day opens with the first order.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-stone-500">
                  <th className="pb-2">Day</th><th className="pb-2">Status</th><th className="pb-2 text-right">Orders</th><th className="pb-2 text-right">Sales</th>
                  <th className="pb-2 text-right">Cash expected</th><th className="pb-2 text-right">Cash counted</th><th className="pb-2 text-right">Difference</th><th className="pb-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {days.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 font-medium">{d.day}</td>
                    <td className="py-2">
                      {d.status === "open" ? <Badge tone="amber">Open</Badge> : <Badge tone="stone">Closed</Badge>}
                      {d.reopened_count > 0 && <span className="ml-1 text-xs text-stone-500">reopened {d.reopened_count}×</span>}
                    </td>
                    <td className="py-2 text-right tabular-nums">{d.orders}</td>
                    <td className="py-2 text-right tabular-nums">{formatINR(d.sales)}</td>
                    <td className="py-2 text-right tabular-nums">{d.cash_expected === null ? "—" : formatINR(d.cash_expected)}</td>
                    <td className="py-2 text-right tabular-nums">{d.cash_counted === null ? "—" : formatINR(d.cash_counted)}</td>
                    <td className="py-2 text-right"><Diff value={d.status === "closed" ? d.cash_difference : null} /></td>
                    <td className="py-2 text-right"><Button variant="secondary" onClick={() => setReportId(d.id)}>Report</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function ReportView({ id, user, isLatest, onBack }: { id: string; user: SessionUser; isLatest: boolean; onBack: () => void }) {
  const [r, setR] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setR(await api<Report>(`/day/${id}/report`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  async function reopen() {
    const reason = window.prompt("Why is this day being reopened? (shown in the activity log)");
    if (!reason || reason.trim().length < 3) return;
    setBusy(true);
    try {
      await api(`/day/${id}/reopen`, { method: "POST", body: { reason: reason.trim() } });
      setError(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!r) return <div className="space-y-4"><Button variant="secondary" onClick={onBack}>← Back</Button><ErrorNote message={error} /></div>;

  const closed = r.day.status === "closed";
  const expected = closed && r.frozen ? r.frozen.expected : r.totals.byMethod;
  const counted = closed ? r.day.counted : {};
  const s = r.sales;
  const canReopen = closed && isLatest && (user.permissions as string[]).includes("day.reopen");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Button variant="secondary" onClick={onBack}>← Back to days</Button>
        <div className="flex gap-2">
          {canReopen && <Button variant="danger" disabled={busy} onClick={reopen}>Reopen day</Button>}
          <Button onClick={() => window.print()}>Print report</Button>
        </div>
      </div>
      <ErrorNote message={error} />

      <div id="day-report" className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold">Day-end report · {r.day.day}</h2>
          <p className="text-sm text-stone-500">
            {r.day.tenant_name} · {r.day.outlet_name} · {closed ? <>closed {formatDate(r.day.closed_at)} by {r.day.closed_by_name ?? "—"}</> : <Badge tone="amber">Still open · live figures</Badge>}
            {r.day.reopened_count > 0 && <> · reopened {r.day.reopened_count}×</>}
          </p>
        </div>

        {r.paymentsAfterClose > 0 && closed && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
            {r.paymentsAfterClose} online payment{r.paymentsAfterClose === 1 ? "" : "s"} arrived after this day was closed. See the Activity log (order.payment_after_day_close).
          </p>
        )}

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Net sales (incl. GST)" value={formatINR(s.net_sales)} />
          <Stat label="Paid orders" value={s.orders} />
          <Stat label="GST collected" value={formatINR(s.tax)} />
          <Stat label="Cancelled orders" value={s.cancelled} />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Sales">
            <dl className="space-y-1 text-sm">
              {[
                ["Gross (before discount, tax)", formatINR(s.gross_sales)],
                ["Discounts", `−${formatINR(s.discounts)}`],
                ["Service charge", formatINR(s.service_charge)],
                ["CGST", formatINR(Number(s.tax) / 2)],
                ["SGST", formatINR(Number(s.tax) / 2)],
                ["Round off", formatINR(s.round_off)],
                ["Tips", formatINR(s.tips)],
              ].map(([k, v]) => <div key={k} className="flex justify-between"><dt className="text-stone-500">{k}</dt><dd className="tabular-nums">{v}</dd></div>)}
            </dl>
          </Card>

          <Card title="Payment methods">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs uppercase tracking-wide text-stone-500"><th className="pb-2">Method</th><th className="pb-2 text-right">System</th><th className="pb-2 text-right">Counted</th></tr></thead>
              <tbody className="divide-y divide-stone-100">
                {METHODS.map((m) => (
                  <tr key={m.key}>
                    <td className="py-1.5">{m.label}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatINR(expected[m.key])}</td>
                    <td className="py-1.5 text-right tabular-nums">{closed && counted[m.key] !== undefined ? formatINR(counted[m.key]!) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>

        <Card title="Cash reconciliation">
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-stone-500">Opening float</dt><dd className="tabular-nums">{formatINR(r.totals.openingFloat)}</dd></div>
            <div className="flex justify-between"><dt className="text-stone-500">Cash sales</dt><dd className="tabular-nums">{formatINR(expected.cash)}</dd></div>
            <div className="flex justify-between"><dt className="text-stone-500">Cash in</dt><dd className="tabular-nums">+{formatINR(r.totals.cashIn)}</dd></div>
            <div className="flex justify-between"><dt className="text-stone-500">Cash out</dt><dd className="tabular-nums">−{formatINR(r.totals.cashOut)}</dd></div>
            <div className="flex justify-between font-semibold"><dt>Expected in drawer</dt><dd className="tabular-nums">{formatINR(closed && r.day.cash_expected !== null ? r.day.cash_expected : r.totals.cashExpected)}</dd></div>
            {closed && (
              <>
                <div className="flex justify-between font-semibold"><dt>Counted</dt><dd className="tabular-nums">{formatINR(r.day.cash_counted ?? 0)}</dd></div>
                <div className="flex items-center justify-between"><dt className="text-stone-500">Difference</dt><dd><Diff value={r.day.cash_difference} /></dd></div>
              </>
            )}
          </dl>
          {r.day.notes && <p className="mt-3 text-sm text-stone-600">Notes: {r.day.notes}</p>}
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Shifts">
            {r.shifts.length === 0 ? <p className="text-sm text-stone-500">No shifts recorded.</p> : (
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs uppercase tracking-wide text-stone-500"><th className="pb-2">Cashier</th><th className="pb-2 text-right">Float</th><th className="pb-2 text-right">Counted</th><th className="pb-2 text-right">Diff</th></tr></thead>
                <tbody className="divide-y divide-stone-100">
                  {r.shifts.map((sh) => (
                    <tr key={sh.id}>
                      <td className="py-1.5">{sh.cashier_name}<div className="text-xs text-stone-500">{formatDate(sh.started_at)}{sh.handed_over_to ? ` → ${sh.handed_over_to}` : ""}</div></td>
                      <td className="py-1.5 text-right tabular-nums">{formatINR(sh.opening_float)}</td>
                      <td className="py-1.5 text-right tabular-nums">{sh.counted_cash === null ? "running" : formatINR(sh.counted_cash)}</td>
                      <td className="py-1.5 text-right"><Diff value={sh.difference} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Card title="Cash in and out">
            {r.entries.length === 0 ? <p className="text-sm text-stone-500">No entries.</p> : (
              <ul className="divide-y divide-stone-100 text-sm">
                {r.entries.map((e) => (
                  <li key={e.id} className="flex justify-between py-1.5"><span>{e.reason} <span className="text-stone-500">· {e.created_by_name ?? "—"}</span></span><span className="tabular-nums">{e.kind === "out" ? "−" : "+"}{formatINR(e.amount)}</span></li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="By channel">
            {r.byType.length === 0 ? <p className="text-sm text-stone-500">No paid orders.</p> : (
              <ul className="divide-y divide-stone-100 text-sm">
                {r.byType.map((t) => <li key={`${t.type}-${t.source}`} className="flex justify-between py-1.5"><span>{t.type.replace("_", "-")} · {t.source.toUpperCase()}</span><span className="tabular-nums">{t.orders} · {formatINR(t.sales)}</span></li>)}
              </ul>
            )}
          </Card>
          <Card title="Voided after sending to kitchen">
            {r.voids.length === 0 ? <p className="text-sm text-stone-500">None.</p> : (
              <ul className="divide-y divide-stone-100 text-sm">
                {r.voids.map((v, i) => <li key={i} className="flex justify-between py-1.5"><span>{v.qty} × {v.name} <span className="text-stone-500">· {v.void_reason}</span></span><span className="text-stone-500">{v.voided_by ?? "—"}</span></li>)}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
