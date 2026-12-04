"use client";

import { useCallback, useEffect, useState } from "react";
import { formatINR, type SessionUser } from "@ros/shared";
import { api } from "@/lib/api";
import { useOutlet } from "@/lib/outlet";
import { Badge, Button, Card, ErrorNote, Field, Input, Select, Stat, formatDate } from "../ui";

interface DayRow {
  id: string; day: string; status: "open" | "closed"; opened_at: string; closed_at: string | null;
  cash_expected: string | null; cash_counted: string | null; cash_difference: string | null;
  reopened_count: number; closed_by_name: string | null; orders: number; sales: string | null;
  cash_tolerance: string | null; stale_days: number;
}
interface Methods { cash: number; upi: number; card: number; online: number }
interface Report {
  day: {
    id: string; day: string; status: "open" | "closed"; opened_at: string; closed_at: string | null; closed_by_name: string | null;
    outlet_name: string; outlet_code: string; tenant_name: string; opening_float: string; notes: string | null; reopened_count: number;
    cash_expected: string | null; cash_counted: string | null; cash_difference: string | null; cash_tolerance: string | null; counted: Partial<Methods>;
  };
  // Money is null on an open day for people who cannot see reports (the count is blind).
  sales: { orders: number; gross_sales: string | null; discounts: string | null; service_charge: string | null; tax: string | null; round_off: string | null; net_sales: string | null; tips: string | null; cancelled: number };
  byType: { type: string; source: string; orders: number; sales: string | null }[];
  voids: { name: string; qty: number; void_reason: string; voided_by: string | null }[];
  totals: { byMethod: Omit<Methods, "cash"> & { cash: number | null }; cashIn: number; cashOut: number; openingFloat: number; cashExpected: number | null };
  frozen: { expected: Methods; counted: Partial<Methods> } | null;
  shifts: { id: string; cashier_name: string; opening_float: string; started_at: string; ended_at: string | null; expected_cash: string | null; counted_cash: string | null; difference: string | null; handed_over_to: string | null }[];
  entries: { id: string; kind: "in" | "out"; amount: string; reason: string; created_at: string; created_by_name: string | null }[];
  paymentsAfterClose: number;
  /** Counts refused for being outside the allowed difference without a note. */
  refusedCounts: number;
}

/** A rupee amount, or a dash when it is hidden. */
const inr = (v: string | number | null) => (v === null ? "—" : formatINR(v));

const METHODS: { key: keyof Methods; label: string }[] = [
  { key: "cash", label: "Cash" }, { key: "upi", label: "UPI" }, { key: "card", label: "Card" }, { key: "online", label: "Online (Razorpay)" },
];

/** A closed day whose cash difference was further off than the allowed difference in force at close. */
function outsideLimit(diff: string | null, tolerance: string | null) {
  return diff !== null && tolerance !== null && Math.abs(Number(diff)) > Number(tolerance);
}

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
      {days.some((d) => d.stale_days > 0) && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200" role="alert">
          A business day was left open: new bills are still being counted on {days.find((d) => d.stale_days > 0)!.day}. Close it at the counter under Day close.
        </p>
      )}
      {outletId && (user.permissions as string[]).includes("settings.manage") && <ToleranceCard outletId={outletId} />}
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
                      {d.status === "open" ? <Badge tone="amber">{d.stale_days > 0 ? `Open · ${d.stale_days} day${d.stale_days === 1 ? "" : "s"} old` : "Open"}</Badge> : <Badge tone="stone">Closed</Badge>}
                      {d.reopened_count > 0 && <span className="ml-1 text-xs text-stone-500">reopened {d.reopened_count}×</span>}
                    </td>
                    <td className="py-2 text-right tabular-nums">{d.orders}</td>
                    <td className="py-2 text-right tabular-nums">{inr(d.sales)}</td>
                    <td className="py-2 text-right tabular-nums">{d.cash_expected === null ? "—" : formatINR(d.cash_expected)}</td>
                    <td className="py-2 text-right tabular-nums">{d.cash_counted === null ? "—" : formatINR(d.cash_counted)}</td>
                    <td className="py-2 text-right">
                      <Diff value={d.status === "closed" ? d.cash_difference : null} />
                      {d.status === "closed" && outsideLimit(d.cash_difference, d.cash_tolerance) && <div className="mt-0.5 text-xs text-red-700">outside allowed {formatINR(d.cash_tolerance!)}</div>}
                    </td>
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

        {r.refusedCounts > 0 && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
            {r.refusedCounts} cash count{r.refusedCounts === 1 ? " was" : "s were"} refused for being outside the allowed difference without a note. See the Activity log (day.count_refused).
          </p>
        )}

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Net sales (incl. GST)" value={inr(s.net_sales)} />
          <Stat label="Paid orders" value={s.orders} />
          <Stat label="GST collected" value={inr(s.tax)} />
          <Stat label="Cancelled orders" value={s.cancelled} />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Sales">
            <dl className="space-y-1 text-sm">
              {[
                ["Gross (before discount, tax)", inr(s.gross_sales)],
                ["Discounts", s.discounts === null ? "—" : `−${formatINR(s.discounts)}`],
                ["Service charge", inr(s.service_charge)],
                ["CGST", s.tax === null ? "—" : formatINR(Number(s.tax) / 2)],
                ["SGST", s.tax === null ? "—" : formatINR(Number(s.tax) / 2)],
                ["Round off", inr(s.round_off)],
                ["Tips", inr(s.tips)],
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
                    <td className="py-1.5 text-right tabular-nums">{expected[m.key] === null ? "—" : formatINR(expected[m.key]!)}</td>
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
            <div className="flex justify-between"><dt className="text-stone-500">Cash sales</dt><dd className="tabular-nums">{expected.cash === null ? "—" : formatINR(expected.cash)}</dd></div>
            <div className="flex justify-between"><dt className="text-stone-500">Cash in</dt><dd className="tabular-nums">+{formatINR(r.totals.cashIn)}</dd></div>
            <div className="flex justify-between"><dt className="text-stone-500">Cash out</dt><dd className="tabular-nums">−{formatINR(r.totals.cashOut)}</dd></div>
            <div className="flex justify-between font-semibold"><dt>Expected in drawer</dt><dd className="tabular-nums">{closed && r.day.cash_expected !== null ? formatINR(r.day.cash_expected) : r.totals.cashExpected === null ? "—" : formatINR(r.totals.cashExpected)}</dd></div>
            {closed && (
              <>
                <div className="flex justify-between font-semibold"><dt>Counted</dt><dd className="tabular-nums">{formatINR(r.day.cash_counted ?? 0)}</dd></div>
                <div className="flex items-center justify-between"><dt className="text-stone-500">Difference</dt><dd><Diff value={r.day.cash_difference} /></dd></div>
                {r.day.cash_tolerance !== null && (
                  <div className="flex items-center justify-between"><dt className="text-stone-500">Allowed difference</dt><dd className="tabular-nums">{formatINR(r.day.cash_tolerance)} {outsideLimit(r.day.cash_difference, r.day.cash_tolerance) && <Badge tone="red">Outside limit</Badge>}</dd></div>
                )}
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
                {r.byType.map((t) => <li key={`${t.type}-${t.source}`} className="flex justify-between py-1.5"><span>{t.type.replace("_", "-")} · {t.source.toUpperCase()}</span><span className="tabular-nums">{t.orders} · {inr(t.sales)}</span></li>)}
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

function ToleranceCard({ outletId }: { outletId: string }) {
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setSaved(null);
    api<{ cashTolerance: number }>(`/day/settings?outletId=${outletId}`).then((r) => setValue(String(r.cashTolerance))).catch((e) => setError((e as Error).message));
  }, [outletId]);
  async function save() {
    setError(null);
    try {
      const r = await api<{ cashTolerance: number }>("/day/settings", { method: "PUT", body: { outletId, cashTolerance: Number(value) } });
      setValue(String(r.cashTolerance));
      setSaved(`Saved: counts within ${formatINR(r.cashTolerance)} of the system need no note.`);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Card title="Allowed cash difference">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-48"><Field label="Amount (₹)" hint="A cash count further off than this needs a note."><Input type="number" min="0" step="1" value={value} onChange={(e) => setValue(e.target.value)} /></Field></div>
        <Button onClick={save} disabled={value.trim() === "" || Number(value) < 0}>Save</Button>
      </div>
      {saved && <p className="mt-2 text-sm text-green-700">{saved}</p>}
      <ErrorNote message={error} />
    </Card>
  );
}
