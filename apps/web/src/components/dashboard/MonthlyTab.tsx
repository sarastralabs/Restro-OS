"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatINR, type SessionUser } from "@ros/shared";
import { API_BASE, api, getSession } from "@/lib/api";
import { useOutlet } from "@/lib/outlet";
import { BarList, ColumnChart, DailyLines, DataTable, Delta, Heatmap, Legend, VIZ } from "../charts";
import { Badge, Button, Card, ErrorNote, Field, Input, Select, Toggle, formatDate } from "../ui";

interface Period { label: string; from: string; to: string; days: number }
interface Totals { netSales: number; orders: number; avgBill: number; perCover: number; guests: number; discounts: number; tax: number; cancelled: number }
interface Report {
  month: string; partial: boolean; throughDay: number;
  periods: { cur: Period; prev: Period; ly: Period };
  outlets: { id: string; name: string }[];
  totals: { cur: Totals; prev: Totals; ly: Totals };
  daily: { day: number; sales: number | null; orders: number | null; prevSales: number | null }[];
  trend: { month: string; label: string; sales: number; orders: number }[];
  byOutlet: { id: string; name: string; sales: number; orders: number; avgBill: number; prevSales: number; lySales: number; turnover: number | null; avgDiningMinutes: number | null; tables: number; tradingDays: number }[];
  byChannel: { type: string; sales: number; orders: number; prevSales: number; lySales: number }[];
  bySource: { source: string; orders: number; sales: number }[];
  byPayment: { method: string; amount: number; count: number; prevAmount: number; lyAmount: number }[];
  bestDishes: { name: string; qty: number; sales: number; prevQty: number }[];
  worstDishes: { name: string; qty: number; sales: number; category: string | null }[];
  heatmap: { dow: number; hour: number; orders: number; sales: number }[];
  byWeekday: { dow: number; sales: number; orders: number; days: number; avgSales: number }[];
}

const CHANNEL: Record<string, string> = { dine_in: "Dine-in", takeaway: "Takeaway", delivery: "Delivery" };
const SOURCE: Record<string, string> = { pos: "Counter", waiter: "Waiter app", qr: "Guest QR" };
const METHOD: Record<string, string> = { cash: "Cash", upi: "UPI", card: "Card", online: "Online (Razorpay)" };
const DOW = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const thisMonth = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
/** Short rupees for axes: ₹1.2L, ₹45k. */
const short = (n: number) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(1)}Cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(1)}L` : n >= 1e3 ? `₹${Math.round(n / 1e3)}k` : `₹${Math.round(n)}`);
const inr0 = (n: number) => formatINR(Math.round(n)).replace(/\.00$/, "");

/** Month-on-month and year-on-year analytics, the PDF export and (owner) the monthly email. */
export function MonthlyTab({ user }: { user: SessionUser }) {
  const { outlets } = useOutlet();
  const [month, setMonth] = useState(thisMonth);
  const [outletId, setOutletId] = useState("");
  const [r, setR] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const isOwner = (user.permissions as string[]).includes("settings.manage");
  // Only the latest request may update the screen: switching month or outlet quickly must not let an older,
  // slower answer overwrite the newer one.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const seq = ++latest.current;
    setError(null);
    try {
      const data = await api<Report>(`/analytics/monthly?month=${month}${outletId ? `&outletId=${outletId}` : ""}`);
      if (seq === latest.current) setR(data);
    } catch (e) {
      if (seq === latest.current) setError((e as Error).message);
    }
  }, [month, outletId]);
  useEffect(() => { load(); }, [load]);

  async function downloadPdf() {
    setDownloading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/analytics/monthly.pdf?month=${month}${outletId ? `&outletId=${outletId}` : ""}`, {
        headers: { authorization: `Bearer ${getSession()?.token}` },
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Could not create the PDF");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `report-${month}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDownloading(false);
    }
  }

  const P = r?.periods;
  const t = r?.totals;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-44"><Input type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="Month" /></div>
          {outlets.length > 1 && (
            <div className="w-60">
              <Select value={outletId} onChange={(e) => setOutletId(e.target.value)} aria-label="Outlet">
                <option value="">All outlets</option>
                {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </Select>
            </div>
          )}
        </div>
        <Button variant="secondary" disabled={!r || downloading} onClick={downloadPdf}>{downloading ? "Preparing PDF…" : "Download PDF"}</Button>
      </div>
      <ErrorNote message={error} />

      {r && P && t && (
        <>
          <p className="text-sm text-stone-600">
            {r.partial ? <><Badge tone="amber">Month to date</Badge> {P.cur.label}, compared with {P.prev.label} and {P.ly.label}.</> : <>{P.cur.label}, compared with {P.prev.label} and {P.ly.label}.</>}
            {" "}Sales are paid orders on their business day, including GST.
          </p>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Kpi label="Net sales" value={inr0(t.cur.netSales)} now={t.cur.netSales} prev={t.prev.netSales} ly={t.ly.netSales} />
            <Kpi label="Paid orders" value={String(t.cur.orders)} now={t.cur.orders} prev={t.prev.orders} ly={t.ly.orders} />
            <Kpi label="Average bill" value={inr0(t.cur.avgBill)} now={t.cur.avgBill} prev={t.prev.avgBill} ly={t.ly.avgBill} />
            <Kpi label="Sales per guest (dine-in)" value={t.cur.perCover ? inr0(t.cur.perCover) : "—"} now={t.cur.perCover} prev={t.prev.perCover} ly={t.ly.perCover} />
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Card title="Net sales, last 12 months">
              <ColumnChart
                label="Net sales by month for the last 12 months"
                format={short}
                data={r.trend.map((m, i) => ({
                  key: m.month, label: m.label, value: m.sales, highlight: i === r.trend.length - 1,
                  note: `${m.orders} orders${i === 0 ? " · same month last year" : ""}${i === r.trend.length - 1 && r.partial ? " · so far" : ""}`,
                }))}
              />
              <DataTable head={["Month", "Net sales", "Orders"]} rows={r.trend.map((m) => [m.label, inr0(m.sales), m.orders])} />
            </Card>
            <Card title="Net sales by day">
              <div className="mb-2"><Legend items={[{ label: P.cur.label.replace(/^1–\d+ /, ""), color: VIZ.accent }, { label: r.periods.prev.label.replace(/^1–\d+ /, ""), color: VIZ.context }]} /></div>
              <DailyLines data={r.daily} format={short} curLabel={new Date(`${r.periods.cur.from}T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" })}
                prevLabel={new Date(`${r.periods.prev.from}T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" })} />
              <DataTable head={["Day", "This month", "Last month"]} rows={r.daily.map((d) => [d.day, d.sales === null ? "—" : inr0(d.sales), d.prevSales === null ? "—" : inr0(d.prevSales)])} />
            </Card>
          </div>

          {r.byOutlet.length > 1 && (
            <Card title="Outlets compared">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-stone-500">
                    <tr><th className="pb-2">Outlet</th><th className="pb-2">Share of sales</th><th className="pb-2 text-right">Net sales</th><th className="pb-2 text-right">vs last month</th><th className="pb-2 text-right">vs last year</th><th className="pb-2 text-right">Orders</th><th className="pb-2 text-right">Avg bill</th><th className="pb-2 text-right" title="Dine-in bills per table per trading day">Table turns/day</th><th className="pb-2 text-right" title="Seated to paid, excluding bills settled within 5 minutes">Avg dine-in time</th></tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {r.byOutlet.map((o) => {
                      const share = t.cur.netSales ? o.sales / t.cur.netSales : 0;
                      return (
                        <tr key={o.id}>
                          <td className="py-2 font-medium">{o.name}</td>
                          <td className="w-40 py-2"><div className="h-2 rounded-full bg-stone-100"><div className="h-2 rounded-full" style={{ width: `${share * 100}%`, background: VIZ.accent }} /></div><span className="text-xs text-stone-500">{Math.round(share * 100)}%</span></td>
                          <td className="py-2 text-right tabular-nums">{inr0(o.sales)}</td>
                          <td className="py-2 text-right"><Delta now={o.sales} before={o.prevSales} label="" /></td>
                          <td className="py-2 text-right"><Delta now={o.sales} before={o.lySales} label="" /></td>
                          <td className="py-2 text-right tabular-nums">{o.orders}</td>
                          <td className="py-2 text-right tabular-nums">{inr0(o.avgBill)}</td>
                          <td className="py-2 text-right tabular-nums">{o.turnover === null ? "—" : o.turnover.toFixed(2)}</td>
                          <td className="py-2 text-right tabular-nums">{o.avgDiningMinutes === null ? "—" : `${o.avgDiningMinutes} min`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
          {r.byOutlet.length === 1 && (
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <SmallStat label="Table turns per day" value={r.byOutlet[0].turnover === null ? "—" : r.byOutlet[0].turnover.toFixed(2)} hint={`${r.byOutlet[0].tables} tables · ${r.byOutlet[0].tradingDays} trading days`} />
              <SmallStat label="Average dine-in time" value={r.byOutlet[0].avgDiningMinutes === null ? "—" : `${r.byOutlet[0].avgDiningMinutes} min`} hint="Seated to paid" />
              <SmallStat label="Guests (dine-in)" value={String(t.cur.guests)} />
              <SmallStat label="Discounts given" value={inr0(t.cur.discounts)} />
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="Channels">
              <BarList format={inr0} rows={r.byChannel.map((c) => ({ label: `${CHANNEL[c.type] ?? c.type} · ${c.orders} orders`, value: c.sales, note: <Delta now={c.sales} before={c.prevSales} label="" /> }))} />
            </Card>
            <Card title="Payment methods">
              <BarList format={inr0} rows={r.byPayment.map((p) => ({ label: `${METHOD[p.method] ?? p.method} · ${p.count}`, value: p.amount, note: <Delta now={p.amount} before={p.prevAmount} label="" /> }))} />
            </Card>
            <Card title="Where orders came from">
              <BarList format={inr0} rows={r.bySource.map((s) => ({ label: `${SOURCE[s.source] ?? s.source} · ${s.orders} orders`, value: s.sales }))} />
              {!r.bySource.length && <p className="text-sm text-stone-500">No paid orders.</p>}
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Best dishes">
              {r.bestDishes.length === 0 ? <p className="text-sm text-stone-500">No dishes sold.</p> : (
                <div className="overflow-x-auto"><table className="w-full min-w-[420px] text-sm [&_td+td]:pl-4 [&_th+th]:pl-4">
                  <thead className="text-left text-xs uppercase tracking-wide text-stone-500"><tr><th className="pb-2">Dish</th><th className="pb-2 text-right">Sales</th><th className="pb-2 text-right">Qty</th><th className="pb-2 text-right">vs last month</th></tr></thead>
                  <tbody className="divide-y divide-stone-100">
                    {r.bestDishes.map((d) => <tr key={d.name}><td className="py-1.5">{d.name}</td><td className="py-1.5 text-right tabular-nums">{inr0(d.sales)}</td><td className="py-1.5 text-right tabular-nums">{d.qty}</td><td className="py-1.5 text-right"><Delta now={d.qty} before={d.prevQty} label="" /></td></tr>)}
                  </tbody>
                </table></div>
              )}
            </Card>
            <Card title="Slowest dishes">
              {r.worstDishes.length === 0 ? <p className="text-sm text-stone-500">Not enough history yet: dishes count here once they have been on the menu for 7 days.</p> : (
                <>
                  <div className="overflow-x-auto"><table className="w-full min-w-[420px] text-sm [&_td+td]:pl-4 [&_th+th]:pl-4">
                    <thead className="text-left text-xs uppercase tracking-wide text-stone-500"><tr><th className="pb-2">Dish</th><th className="pb-2">Category</th><th className="pb-2 text-right">Qty</th><th className="pb-2 text-right">Sales</th></tr></thead>
                    <tbody className="divide-y divide-stone-100">
                      {r.worstDishes.map((d) => <tr key={d.name}><td className="py-1.5">{d.name}</td><td className="py-1.5 text-stone-500">{d.category ?? "—"}</td><td className="py-1.5 text-right tabular-nums">{d.qty}{d.qty === 0 && <> <Badge tone="red">none sold</Badge></>}</td><td className="py-1.5 text-right tabular-nums">{inr0(d.sales)}</td></tr>)}
                    </tbody>
                  </table></div>
                  <p className="mt-2 text-xs text-stone-500">Dishes on the menu for at least 7 days that sold least. Worth a look: rename, re-price, promote or retire.</p>
                </>
              )}
            </Card>
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <Card title="When orders come in" className="xl:col-span-2">
              <Heatmap cells={r.heatmap} format={inr0} />
              <DataTable head={["Weekday", "Hour", "Orders", "Net sales"]} rows={r.heatmap.filter((c) => c.orders > 0).sort((a, b) => a.dow - b.dow || a.hour - b.hour).map((c) => [DOW[c.dow], `${c.hour}:00`, c.orders, inr0(c.sales)])} />
            </Card>
            <Card title="Average sales by weekday">
              <ColumnChart label="Average net sales per day, by weekday" format={short} height={180}
                data={r.byWeekday.map((d) => ({ key: String(d.dow), label: DOW[d.dow].slice(0, 3), value: d.avgSales, highlight: d.avgSales > 0 && d.avgSales === Math.max(...r.byWeekday.map((x) => x.avgSales)), note: `${d.days} ${DOW[d.dow]}${d.days === 1 ? "" : "s"} · ${inr0(d.sales)} in all` }))} />
              <DataTable head={["Weekday", "Average per day", "Days", "Net sales"]} rows={r.byWeekday.map((d) => [DOW[d.dow], inr0(d.avgSales), d.days, inr0(d.sales)])} />
            </Card>
          </div>
        </>
      )}

      {isOwner && <MonthlyEmail month={month} />}
    </div>
  );
}

function Kpi({ label, value, now, prev, ly }: { label: string; value: string; now: number; prev: number; ly: number }) {
  return (
    <div className="rounded-xl bg-white p-4 ring-1 ring-stone-200">
      <div className="text-xs font-medium uppercase tracking-wide text-stone-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold">{value}</div>
      <div className="mt-1 flex flex-col gap-0.5">
        <Delta now={now} before={prev} label="vs last month" />
        <Delta now={now} before={ly} label="vs last year" />
      </div>
    </div>
  );
}

function SmallStat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl bg-white p-4 ring-1 ring-stone-200">
      <div className="text-xs font-medium uppercase tracking-wide text-stone-500">{label}</div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
      {hint && <div className="text-xs text-stone-500">{hint}</div>}
    </div>
  );
}

interface Delivery { id: string; month: string; trigger: "auto" | "manual"; recipients: string[]; status: "sending" | "sent" | "failed" | "skipped"; error: string | null; created_at: string; sent_by: string | null }

/** Owner: the monthly report email (on/off, who gets it), sending a month now, and the log. */
function MonthlyEmail({ month }: { month: string }) {
  const [on, setOn] = useState(false);
  const [recipients, setRecipients] = useState("");
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [configured, setConfigured] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ settings: { monthly_email: boolean; recipients: string[] }; deliveries: Delivery[]; emailConfigured: boolean }>("/analytics/report-settings");
      setOn(r.settings.monthly_email);
      setRecipients(r.settings.recipients.join(", "));
      setDeliveries(r.deliveries);
      setConfigured(r.emailConfigured);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const list = () => recipients.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);

  async function save(monthlyEmail = on) {
    setBusy(true); setError(null); setNote(null);
    try {
      await api("/analytics/report-settings", { method: "PUT", body: { monthlyEmail, recipients: list() } });
      setOn(monthlyEmail);
      setNote(monthlyEmail ? "Saved. Last month's report is emailed on the 1st of every month." : "Saved. The monthly email is off.");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendNow() {
    setBusy(true); setError(null); setNote(null);
    try {
      await api("/analytics/report-settings/send", { method: "POST", body: { month, recipients: list() } });
      setNote(`The ${month} report was emailed to ${list().join(", ")}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      load();
    }
  }

  return (
    <Card title="Monthly email">
      {!configured && (
        <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          Email isn't set up on this server yet, so nothing can be sent. Your settings are saved and take effect once it is.
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
        <Field label="Send to" hint="Up to 10 email addresses, separated by commas. WhatsApp delivery is coming.">
          <Input value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="owner@restaurant.com, accounts@restaurant.com" />
        </Field>
        <div className="flex items-center gap-3 pb-1">
          <Toggle checked={on} onChange={(v) => save(v)} label="Monthly email" disabled={busy} />
          <span className="text-sm text-stone-600">{on ? "On: emailed on the 1st" : "Off"}</span>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => save()}>Save addresses</Button>
        <Button variant="secondary" disabled={busy || !configured || !list().length} onClick={sendNow}>Email the {month} report now</Button>
      </div>
      {note && <p className="mt-3 text-sm text-green-700">{note}</p>}
      <ErrorNote message={error} />
      {deliveries.length > 0 && (
        <ul className="mt-4 divide-y divide-stone-100 text-sm">
          {deliveries.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                {d.month} · {d.trigger === "auto" ? "automatic" : `sent by ${d.sent_by ?? "—"}`} · {d.recipients.join(", ")}
                <span className="block text-xs text-stone-500">{formatDate(d.created_at)}{d.error ? ` · ${d.error}` : ""}</span>
              </span>
              <Badge tone={d.status === "sent" ? "green" : d.status === "failed" ? "red" : "amber"}>{d.status === "sent" ? "Sent" : d.status === "failed" ? "Failed" : d.status === "sending" ? "Sending" : "Skipped"}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
