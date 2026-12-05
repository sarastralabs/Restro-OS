"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatINR } from "@ros/shared";
import { api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { useOutlet } from "@/lib/outlet";
import { DataTable, Legend, MultiLines, SERIES, VIZ } from "../charts";
import { Badge, Button, Card, ErrorNote, Field, Input, Select, Toggle, formatDate } from "../ui";

interface Summary {
  responses: number; paidOrders: number; responseRate: number | null;
  food: number | null; service: number | null; ambience: number | null; overall: number | null;
  happy: number; low: number; openAlerts: number; googleClicks: number;
  trend: { week: string; responses: number; food: number | null; service: number | null; ambience: number | null; overall: number | null }[];
  byWaiter: { name: string; responses: number; service: number | null; overall: number | null; low: number }[];
  byDish: { name: string; visits: number; food: number | null; liked: number; disliked: number }[];
}
interface Feedback {
  id: string; food: number; service: number; ambience: number | null; overall: string; comment: string | null; guest_name: string | null; guest_phone: string | null;
  source: "qr" | "receipt"; alert: boolean; alert_status: "open" | "resolved" | null; resolution_note: string | null; resolved_at: string | null; resolved_by_name: string | null;
  google_clicked_at: string | null; created_at: string; order_no: number; type: string; total: string; outlet: string; table_name: string | null; waiter: string | null;
  dishes: string[]; liked: string[]; disliked: string[];
}

const r1 = (v: number | null) => (v === null ? "—" : v.toFixed(1));
const Stars = ({ n, label }: { n: number | null; label: string }) =>
  n === null ? null : (
    <span className="whitespace-nowrap text-xs text-stone-600" aria-label={`${label} ${n} of 5`}>
      {label} <span className={n <= 2 ? "text-red-600" : "text-amber-500"}>{"★".repeat(n)}</span><span className="text-stone-300">{"★".repeat(5 - n)}</span>
    </span>
  );
const where = (f: Feedback) => (f.table_name ? `Table ${f.table_name}` : f.type === "takeaway" ? "Takeaway" : "Delivery");

/** Guest feedback: open low-rating alerts, scores and trends, by waiter and dish, the latest comments, and settings. */
export function FeedbackTab({ onAlertsChange }: { onAlertsChange?: () => void }) {
  const { outlets } = useOutlet();
  const [outletId, setOutletId] = useState("");
  const [days, setDays] = useState(30);
  const [filter, setFilter] = useState<"all" | "low">("all");
  const [s, setS] = useState<Summary | null>(null);
  const [alerts, setAlerts] = useState<Feedback[]>([]);
  const [list, setList] = useState<Feedback[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Long lists stay short until asked: the scores and trends must stay in view.
  const [allAlerts, setAllAlerts] = useState(false);
  const [shown, setShown] = useState(10);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const seq = ++latest.current;
    const scope = `${outletId ? `outletId=${outletId}&` : ""}days=${days}`;
    try {
      const [sum, open, recent] = await Promise.all([
        api<Summary>(`/feedback/summary?${scope}`),
        api<{ feedback: Feedback[] }>(`/feedback/list?${outletId ? `outletId=${outletId}&` : ""}filter=open&limit=50`),
        api<{ feedback: Feedback[] }>(`/feedback/list?${scope}&filter=${filter}&limit=50`),
      ]);
      if (seq !== latest.current) return;
      setS(sum); setAlerts(open.feedback); setList(recent.feedback); setError(null);
    } catch (e) {
      if (seq === latest.current) setError((e as Error).message);
    }
  }, [outletId, days, filter]);
  useEffect(() => { load(); }, [load]);
  useLive((e) => { if (e.kind === "feedback") load(); });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        {outlets.length > 1 && (
          <div className="w-60">
            <Select value={outletId} onChange={(e) => setOutletId(e.target.value)} aria-label="Outlet">
              <option value="">All outlets</option>
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </div>
        )}
        <div className="w-44">
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
            <option value={365}>Last 12 months</option>
          </Select>
        </div>
      </div>
      <ErrorNote message={error} />

      {alerts.length > 0 && (
        <Card title={`Low ratings to follow up · ${alerts.length}`}>
          <ul className="divide-y divide-stone-100">
            {(allAlerts ? alerts : alerts.slice(0, 5)).map((f) => <AlertRow key={f.id} f={f} onDone={() => { load(); onAlertsChange?.(); }} />)}
          </ul>
          {alerts.length > 5 && (
            <Button variant="ghost" className="mt-2" onClick={() => setAllAlerts((v) => !v)}>{allAlerts ? "Show the newest 5" : `Show all ${alerts.length}`}</Button>
          )}
        </Card>
      )}

      {s && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <Tile label="Overall rating" value={s.overall === null ? "—" : `${r1(s.overall)} / 5`} hint={`${s.responses} rating${s.responses === 1 ? "" : "s"}`} />
            <Tile label="Response rate" value={s.responseRate === null ? "—" : `${s.responseRate}%`} hint={`of ${s.paidOrders} paid orders`} />
            <Tile label="Happy guests" value={s.responses ? `${Math.round((s.happy / s.responses) * 100)}%` : "—"} hint="4★+ on everything" />
            <Tile label="Low ratings" value={String(s.low)} hint={`${s.openAlerts} still open`} tone={s.openAlerts ? "red" : undefined} />
            <Tile label="Google reviews" value={String(s.googleClicks)} hint="guests who went to Google" />
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <Card title="Scores">
              <ul className="space-y-3">
                {([["Food", s.food], ["Service", s.service], ["Ambience (dine-in)", s.ambience]] as const).map(([name, v]) => (
                  <li key={name} className="text-sm">
                    <div className="flex justify-between"><span>{name}</span><span className="tabular-nums">{r1(v)} / 5</span></div>
                    <div className="mt-1 h-2 rounded-full bg-stone-100"><div className="h-2 rounded-full" style={{ width: `${((v ?? 0) / 5) * 100}%`, background: VIZ.accent }} /></div>
                  </li>
                ))}
              </ul>
            </Card>
            <Card title="Weekly average, last 12 weeks" className="xl:col-span-2">
              {s.trend.length === 0 ? <p className="text-sm text-stone-500">No ratings yet.</p> : (
                <>
                  <div className="mb-2"><Legend items={[{ label: "Food", color: SERIES[0] }, { label: "Service", color: SERIES[1] }, { label: "Ambience", color: SERIES[2] }]} /></div>
                  <MultiLines
                    label="Average food, service and ambience rating by week"
                    domain={[1, 5]}
                    format={(n) => n.toFixed(Number.isInteger(n) ? 0 : 1)}
                    points={s.trend.map((t) => new Date(`${t.week}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }))}
                    series={[
                      { name: "Food", color: SERIES[0], values: s.trend.map((t) => t.food) },
                      { name: "Service", color: SERIES[1], values: s.trend.map((t) => t.service) },
                      { name: "Ambience", color: SERIES[2], values: s.trend.map((t) => t.ambience) },
                    ]}
                  />
                  <DataTable head={["Week of", "Ratings", "Food", "Service", "Ambience"]} rows={s.trend.map((t) => [t.week, t.responses, r1(t.food), r1(t.service), r1(t.ambience)])} />
                </>
              )}
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="By waiter">
              {s.byWaiter.length === 0 ? <p className="text-sm text-stone-500">No ratings for orders with a waiter yet.</p> : (
                <div className="overflow-x-auto"><table className="w-full min-w-[380px] text-sm [&_td+td]:pl-4 [&_th+th]:pl-4">
                  <thead className="text-left text-xs uppercase tracking-wide text-stone-500"><tr><th className="pb-2">Waiter</th><th className="pb-2 text-right">Ratings</th><th className="pb-2 text-right">Service</th><th className="pb-2 text-right">Overall</th><th className="pb-2 text-right">Low</th></tr></thead>
                  <tbody className="divide-y divide-stone-100">
                    {s.byWaiter.map((w) => <tr key={w.name}><td className="py-1.5">{w.name}</td><td className="py-1.5 text-right tabular-nums">{w.responses}</td><td className="py-1.5 text-right tabular-nums">{r1(w.service)}</td><td className="py-1.5 text-right tabular-nums">{r1(w.overall)}</td><td className="py-1.5 text-right tabular-nums">{w.low ? <Badge tone="red">{w.low}</Badge> : 0}</td></tr>)}
                  </tbody>
                </table></div>
              )}
            </Card>
            <Card title="By dish">
              {s.byDish.length === 0 ? <p className="text-sm text-stone-500">No ratings yet.</p> : (
                <>
                  <div className="max-h-80 overflow-auto"><table className="w-full min-w-[380px] text-sm [&_td+td]:pl-4 [&_th+th]:pl-4">
                    <thead className="sticky top-0 bg-white text-left text-xs uppercase tracking-wide text-stone-500"><tr><th className="pb-2">Dish</th><th className="pb-2 text-right">Rated visits</th><th className="pb-2 text-right">Food score</th><th className="pb-2 text-right">👍</th><th className="pb-2 text-right">👎</th></tr></thead>
                    <tbody className="divide-y divide-stone-100">
                      {[...s.byDish].sort((a, b) => b.disliked - a.disliked || (a.food ?? 5) - (b.food ?? 5) || b.visits - a.visits).map((d) => (
                        <tr key={d.name}><td className="py-1.5">{d.name}</td><td className="py-1.5 text-right tabular-nums">{d.visits}</td><td className="py-1.5 text-right tabular-nums">{r1(d.food)}</td><td className="py-1.5 text-right tabular-nums">{d.liked}</td><td className="py-1.5 text-right tabular-nums">{d.disliked ? <Badge tone="red">{d.disliked}</Badge> : 0}</td></tr>
                      ))}
                    </tbody>
                  </table></div>
                  <p className="mt-2 text-xs text-stone-500">Dishes guests disliked come first. Food score: the average food rating of the visits that included the dish.</p>
                </>
              )}
            </Card>
          </div>

          <Card title="Latest feedback" action={
            <div className="flex gap-1">
              {(["all", "low"] as const).map((f) => (
                <button key={f} onClick={() => { setFilter(f); setShown(10); }} className={`rounded-full px-3 py-1 text-xs font-medium ${filter === f ? "bg-stone-900 text-white" : "bg-stone-100"}`}>{f === "all" ? "All" : "Low only"}</button>
              ))}
            </div>
          }>
            {list.length === 0 ? <p className="text-sm text-stone-500">No feedback in this period.</p> : (
              <>
                <ul className="divide-y divide-stone-100">{list.slice(0, shown).map((f) => <FeedbackRow key={f.id} f={f} />)}</ul>
                {list.length > shown && <Button variant="ghost" className="mt-2" onClick={() => setShown((n) => n + 20)}>Show more</Button>}
              </>
            )}
          </Card>
        </>
      )}

      <FeedbackSettings />
    </div>
  );
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: "red" }) {
  return (
    <div className={`rounded-xl bg-white p-4 ring-1 ${tone === "red" ? "ring-red-200" : "ring-stone-200"}`}>
      <div className="text-xs font-medium uppercase tracking-wide text-stone-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone === "red" ? "text-red-700" : ""}`}>{value}</div>
      <div className="text-xs text-stone-500">{hint}</div>
    </div>
  );
}

function Details({ f }: { f: Feedback }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Stars n={f.food} label="Food" /><Stars n={f.service} label="Service" /><Stars n={f.ambience} label="Ambience" />
      </div>
      {f.comment && <p className="mt-1 text-sm">“{f.comment}”</p>}
      <p className="mt-1 text-xs text-stone-500">
        {f.outlet} · {where(f)} · order #{f.order_no} · {formatINR(f.total)}{f.waiter ? ` · served by ${f.waiter}` : ""} · {formatDate(f.created_at)} · via {f.source === "qr" ? "table QR" : "bill"}
        {f.google_clicked_at ? " · went to Google" : ""}
      </p>
      {(f.liked.length > 0 || f.disliked.length > 0) && (
        <div className="mt-1 flex flex-wrap gap-1">
          {f.liked.map((d) => <Badge key={`l-${d}`} tone="green">👍 {d}</Badge>)}
          {f.disliked.map((d) => <Badge key={`d-${d}`} tone="red">👎 {d}</Badge>)}
        </div>
      )}
      {(f.guest_name || f.guest_phone) && <p className="mt-1 text-xs">Guest: {[f.guest_name, f.guest_phone].filter(Boolean).join(" · ")}</p>}
    </>
  );
}

function FeedbackRow({ f }: { f: Feedback }) {
  return (
    <li className="py-3">
      <Details f={f} />
      {f.alert_status === "resolved" && <p className="mt-1 text-xs text-green-700">Resolved by {f.resolved_by_name ?? "—"}: {f.resolution_note}</p>}
      {f.alert_status === "open" && <p className="mt-1 text-xs font-medium text-red-700">Low rating, not followed up yet</p>}
    </li>
  );
}

function AlertRow({ f, onDone }: { f: Feedback; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function resolve() {
    setError(null);
    try {
      await api(`/feedback/${f.id}/resolve`, { method: "POST", body: { note } });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <li className="py-3">
      <Details f={f} />
      {!open ? (
        <Button variant="secondary" className="mt-2" onClick={() => setOpen(true)}>Mark as followed up</Button>
      ) : (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <div className="min-w-[240px] flex-1"><Field label="What was done?"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Called the guest, apologised, offered a free dessert next visit" maxLength={500} /></Field></div>
          <Button disabled={note.trim().length < 3} onClick={resolve}>Resolve</Button>
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      )}
      <ErrorNote message={error} />
    </li>
  );
}

/** Per outlet: feedback on/off and its Google review link. */
function FeedbackSettings() {
  const { outlets } = useOutlet();
  const [outletId, setOutletId] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [url, setUrl] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!outletId && outlets[0]) setOutletId(outlets[0].id); }, [outlets, outletId]);
  useEffect(() => {
    if (!outletId) return;
    setNote(null);
    api<{ enabled: boolean; googleReviewUrl: string | null }>(`/feedback/settings?outletId=${outletId}`)
      .then((r) => { setEnabled(r.enabled); setUrl(r.googleReviewUrl ?? ""); })
      .catch((e) => setError((e as Error).message));
  }, [outletId]);
  async function save(next = enabled) {
    setError(null); setNote(null);
    try {
      await api("/feedback/settings", { method: "PUT", body: { outletId, enabled: next, googleReviewUrl: url.trim() || null } });
      setEnabled(next);
      setNote("Saved.");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Card title="Feedback settings">
      <div className="grid gap-4 md:grid-cols-[16rem_1fr] md:items-end">
        {outlets.length > 1 ? (
          <Field label="Outlet">
            <Select value={outletId} onChange={(e) => setOutletId(e.target.value)}>{outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select>
          </Field>
        ) : <div />}
        <div className="flex items-center gap-3 pb-1">
          <Toggle checked={enabled} onChange={(v) => save(v)} label="Guest feedback" />
          <span className="text-sm text-stone-600">{enabled ? "On: bills and the table QR ask guests to rate their visit" : "Off: guests are not asked"}</span>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-2">
        <div className="min-w-[280px] flex-1">
          <Field label="Google review link" hint="Google Business Profile → Ask for reviews → copy the link (https://g.page/r/…). Offered to every guest after rating; happy guests are asked prominently.">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://g.page/r/…/review" />
          </Field>
        </div>
        <Button variant="secondary" onClick={() => save()}>Save link</Button>
      </div>
      {note && <p className="mt-2 text-sm text-green-700">{note}</p>}
      <ErrorNote message={error} />
    </Card>
  );
}
