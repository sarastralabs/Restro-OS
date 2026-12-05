"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { formatINR, type SessionUser } from "@ros/shared";
import { api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { Badge, Button, Card, ErrorNote, Field, Input, formatDate } from "./ui";

interface Totals {
  byMethod: { cash: number | null; upi: number; card: number; online: number };
  orders: number; cashIn: number; cashOut: number; openingFloat: number; cashExpected: number | null;
}
interface Shift { id: string; cashier_name: string; opening_float: string; started_at: string; ended_at: string | null; expected_cash: string | null; counted_cash: string | null; difference: string | null }
interface Entry { id: string; kind: "in" | "out"; amount: string; reason: string; created_at: string; created_by_name: string | null }
interface Blocking { id: string; order_no: number; status: string; type: string; table_name: string | null; total: string; reason: string }
interface Current {
  outlet: { id: string; name: string; code: string };
  day: { id: string; day: string; opened_at: string } | null;
  shift?: Shift | null; shifts?: Shift[]; entries?: Entry[]; totals?: Totals; blocking?: Blocking[]; staleDays?: number;
  /** Counter computers with orders taken offline and not uploaded yet: the day can't close until they are. */
  offlinePending?: { label: string | null; pending: number; offline_synced_at: string | null }[];
}
interface Closed { day: { day: string; cash_expected: string; cash_counted: string; cash_difference: string; cash_tolerance: string | null }; totals: Totals }
interface HandoverResult { ended: { expected_cash: string; counted_cash: string; difference: string; handed_over_to: string } }

const num = (v: string) => (v.trim() === "" ? NaN : Number(v));
const METHOD_LABEL = { cash: "Cash", upi: "UPI", card: "Card", online: "Online (Razorpay)" } as const;

/**
 * Day close at the counter: shifts, cash in/out, handover, and counting and closing the business day.
 * Counting is blind: what the drawer should hold is only shown after the count has been submitted.
 */
export function DayClosePanel({ user, outletId, onBack }: { user: SessionUser; outletId: string; onBack: () => void }) {
  const can = (p: string) => (user.permissions as string[]).includes(p);
  const [data, setData] = useState<Current | null>(null);
  const [closed, setClosed] = useState<Closed | null>(null);
  const [handover, setHandover] = useState<HandoverResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<Current>(`/day/current?outletId=${outletId}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId]);
  useEffect(() => { load(); }, [load]);
  useLive((e) => { if (!e.outletId || e.outletId === outletId) load(); });

  async function run(action: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await action();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold">Day close</h1>
        <p className="text-sm text-stone-500">
          {data?.outlet.name}{data?.day ? <> · business day {data.day.day} · opened {formatDate(data.day.opened_at)}</> : null}
        </p>
      </div>
      <Button variant="secondary" onClick={onBack}>← Back to counter</Button>
    </div>
  );

  if (!data) return <div className="space-y-4">{header}<ErrorNote message={error} /></div>;

  if (closed) {
    const diff = Number(closed.day.cash_difference);
    return (
      <div className="space-y-5">
        {header}
        <Card title={`Day ${closed.day.day} is closed`}>
          <CountTable totals={closed.totals} showCash />
          <p className="mt-4 text-sm">
            Cash expected {formatINR(closed.day.cash_expected)}, counted {formatINR(closed.day.cash_counted)}: <DifferenceBadge value={diff} />
          </p>
          <p className="mt-2 text-sm text-stone-500">No new bills can be added to this day. A new day opens with the next business date.</p>
        </Card>
      </div>
    );
  }

  const { day, shift, totals, entries = [], blocking = [], staleDays = 0 } = data;

  return (
    <div className="space-y-5">
      {header}
      <ErrorNote message={error} />

      {data.offlinePending && data.offlinePending.length > 0 && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900 ring-1 ring-red-200" role="alert">
          {data.offlinePending.map((c) => `${c.label ?? "A counter computer"} has ${c.pending} offline order${c.pending === 1 ? "" : "s"} not uploaded yet`).join("; ")}.
          {" "}Connect {data.offlinePending.length === 1 ? "it" : "them"} to the internet: their money isn't in today's totals, so the day can't close until then.
        </p>
      )}

      {day && staleDays > 0 && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200" role="alert">
          Business day {day.day} is still open from {staleDays} day{staleDays === 1 ? "" : "s"} ago, so new bills are still being counted on it. Count and close it below.
        </p>
      )}

      {handover && (
        <div className="flex items-start justify-between gap-3 rounded-lg bg-stone-100 px-3 py-2 text-sm">
          <span>
            Handed over to {handover.ended.handed_over_to}. Counted {formatINR(handover.ended.counted_cash)}, expected {formatINR(handover.ended.expected_cash)}:{" "}
            <DifferenceBadge value={Number(handover.ended.difference)} />
          </span>
          <button className="text-stone-500 hover:text-stone-800" onClick={() => setHandover(null)} aria-label="Dismiss">✕</button>
        </div>
      )}

      {!day || !shift ? (
        <StartShift
          busy={busy}
          defaultName={user.name}
          note={!day ? "No business day is open yet. It opens with the first shift or the first order." : "No shift is running. Start one to take cash entries and close the day."}
          onSubmit={(cashierName, openingFloat) => run(() => api("/day/shifts", { method: "POST", body: { outletId, cashierName, openingFloat } }))}
        />
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card title="Shift running" action={<Badge tone="green">Open</Badge>}>
            <dl className="space-y-1 text-sm">
              <Row label="Cashier" value={shift.cashier_name} />
              <Row label="Started" value={formatDate(shift.started_at)} />
              <Row label="Opening float" value={formatINR(shift.opening_float)} />
            </dl>
            <p className="mt-3 text-xs text-stone-500">The cash count is blind: you enter what is in the drawer first, then the system shows the difference.</p>
          </Card>

          {can("cash.manage") && (
            <CashEntryForm busy={busy} onSubmit={(kind, amount, reason) => run(() => api("/day/cash-entries", { method: "POST", body: { outletId, kind, amount, reason } }))} />
          )}

          {can("cash.manage") && (
            <HandoverForm
              busy={busy}
              onSubmit={async (countedCash, nextCashierName, notes) => {
                setError(null);
                setBusy(true);
                try {
                  setHandover(await api<HandoverResult>("/day/handover", { method: "POST", body: { outletId, countedCash, nextCashierName, notes: notes || undefined } }));
                  await load();
                  return true;
                } catch (e) {
                  setError((e as Error).message);
                  return false;
                } finally {
                  setBusy(false);
                }
              }}
            />
          )}

          {can("day.close") && totals && (
            <CloseForm
              busy={busy}
              totals={totals}
              blocking={blocking}
              onSubmit={async (counted, notes) => {
                setError(null);
                setBusy(true);
                try {
                  setClosed(await api<Closed>("/day/close", { method: "POST", body: { outletId, counted, notes: notes || undefined } }));
                  return true;
                } catch (e) {
                  setError((e as Error).message);
                  await load();
                  return false;
                } finally {
                  setBusy(false);
                }
              }}
            />
          )}
        </div>
      )}

      {day && totals && (
        <Card title="Today so far">
          <CountTable totals={totals} showCash={false} />
        </Card>
      )}

      {entries.length > 0 && (
        <Card title="Cash in and out">
          <ul className="divide-y divide-stone-100 text-sm">
            {entries.map((e) => (
              <li key={e.id} className="flex items-center justify-between py-2">
                <span>
                  <Badge tone={e.kind === "in" ? "green" : "amber"}>{e.kind === "in" ? "Cash in" : "Cash out"}</Badge>{" "}
                  {e.reason} <span className="text-stone-500">· {e.created_by_name ?? "—"} · {formatDate(e.created_at)}</span>
                </span>
                <span className="font-medium tabular-nums">{e.kind === "out" ? "−" : "+"}{formatINR(e.amount)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="flex justify-between gap-4"><dt className="text-stone-500">{label}</dt><dd className="tabular-nums">{value}</dd></div>;
}

function DifferenceBadge({ value }: { value: number }) {
  if (!Number.isFinite(value)) return null;
  if (Math.abs(value) < 0.005) return <Badge tone="green">Matches</Badge>;
  return <Badge tone={value < 0 ? "red" : "amber"}>{value < 0 ? "Short" : "Over"} by {formatINR(Math.abs(value))}</Badge>;
}

/** System totals per method. Cash and the expected drawer amount stay hidden until the count is in (showCash). */
function CountTable({ totals, showCash }: { totals: Totals; showCash: boolean }) {
  const methods = (Object.keys(METHOD_LABEL) as (keyof typeof METHOD_LABEL)[]).filter((m) => showCash || m !== "cash");
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs uppercase tracking-wide text-stone-500">
        <tr><th className="py-1.5">Payment method</th><th className="py-1.5 text-right">System total</th></tr>
      </thead>
      <tbody className="divide-y divide-stone-100">
        {methods.map((m) => (
          <tr key={m}><td className="py-1.5">{METHOD_LABEL[m]}</td><td className="py-1.5 text-right tabular-nums">{totals.byMethod[m] === null ? "—" : formatINR(totals.byMethod[m]!)}</td></tr>
        ))}
        {showCash && (
          <>
            <tr className="text-stone-500"><td className="py-1.5">Opening float · cash in · cash out</td><td className="py-1.5 text-right tabular-nums">{formatINR(totals.openingFloat)} · +{formatINR(totals.cashIn)} · −{formatINR(totals.cashOut)}</td></tr>
            <tr className="font-semibold"><td className="py-1.5">Cash expected in drawer (whole day)</td><td className="py-1.5 text-right tabular-nums">{totals.cashExpected === null ? "—" : formatINR(totals.cashExpected)}</td></tr>
          </>
        )}
      </tbody>
    </table>
  );
}

function StartShift({ busy, defaultName, note, onSubmit }: { busy: boolean; defaultName: string; note: string; onSubmit: (name: string, float: number) => void }) {
  const [name, setName] = useState(defaultName);
  const [float, setFloat] = useState("");
  function submit(e: FormEvent) {
    e.preventDefault();
    const f = num(float);
    if (Number.isFinite(f) && f >= 0) onSubmit(name.trim() || defaultName, f);
  }
  return (
    <Card title="Start a shift">
      <form onSubmit={submit} className="grid max-w-xl gap-4 sm:grid-cols-2">
        <p className="text-sm text-stone-500 sm:col-span-2">{note}</p>
        <Field label="Cashier name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required /></Field>
        <Field label="Cash in the drawer (opening float)"><Input type="number" min="0" step="0.01" value={float} onChange={(e) => setFloat(e.target.value)} placeholder="0" required /></Field>
        <div className="sm:col-span-2"><Button disabled={busy}>Start shift</Button></div>
      </form>
    </Card>
  );
}

function CashEntryForm({ busy, onSubmit }: { busy: boolean; onSubmit: (kind: "in" | "out", amount: number, reason: string) => void }) {
  const [kind, setKind] = useState<"in" | "out">("out");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  function submit(e: FormEvent) {
    e.preventDefault();
    const a = num(amount);
    if (Number.isFinite(a) && a > 0) { onSubmit(kind, a, reason.trim()); setAmount(""); setReason(""); }
  }
  return (
    <Card title="Cash in / out">
      <form onSubmit={submit} className="space-y-3">
        <div className="flex gap-2">
          <Button type="button" variant={kind === "out" ? "primary" : "secondary"} onClick={() => setKind("out")}>Cash out</Button>
          <Button type="button" variant={kind === "in" ? "primary" : "secondary"} onClick={() => setKind("in")}>Cash in</Button>
        </div>
        <Field label="Amount"><Input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
        <Field label="Reason" hint="e.g. milk, bank drop, change top-up"><Input value={reason} onChange={(e) => setReason(e.target.value)} minLength={2} maxLength={200} required /></Field>
        <Button disabled={busy}>Record</Button>
      </form>
    </Card>
  );
}

function HandoverForm({ busy, onSubmit }: { busy: boolean; onSubmit: (counted: number, next: string, notes: string) => Promise<boolean> }) {
  const [counted, setCounted] = useState("");
  const [next, setNext] = useState("");
  const [notes, setNotes] = useState("");
  const [needNote, setNeedNote] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const c = num(counted);
    if (!Number.isFinite(c) || c < 0 || !window.confirm(`Hand over to ${next.trim()} with ${formatINR(c)} counted in the drawer?`)) return;
    // The server decides whether the count is far enough off to need a note; it never reveals the expected amount.
    const ok = await onSubmit(c, next.trim(), notes.trim());
    if (ok) { setCounted(""); setNext(""); setNotes(""); setNeedNote(false); }
    else setNeedNote(true);
  }
  return (
    <Card title="Shift handover">
      <form onSubmit={submit} className="space-y-3">
        <p className="text-sm text-stone-500">Count the drawer. The next cashier starts with the counted cash.</p>
        <Field label="Cash counted"><Input type="number" min="0" step="0.01" value={counted} onChange={(e) => setCounted(e.target.value)} required /></Field>
        <Field label="Next cashier"><Input value={next} onChange={(e) => setNext(e.target.value)} maxLength={80} required /></Field>
        <Field label={needNote ? "Note (required if your count is outside the allowed difference)" : "Notes (optional)"}>
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} />
        </Field>
        <Button disabled={busy}>Hand over</Button>
      </form>
    </Card>
  );
}

function CloseForm({ busy, totals, blocking, onSubmit }: {
  busy: boolean; totals: Totals; blocking: Blocking[];
  onSubmit: (counted: { cash: number; upi?: number; card?: number }, notes: string) => Promise<boolean>;
}) {
  const [cash, setCash] = useState("");
  const [upi, setUpi] = useState("");
  const [card, setCard] = useState("");
  const [notes, setNotes] = useState("");
  const [needNote, setNeedNote] = useState(false);
  const c = num(cash);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!Number.isFinite(c) || c < 0 || blocking.length) return;
    if (!window.confirm("Close the business day? No new bills can be added to it afterwards.")) return;
    // The server asks for a note when the count is outside the allowed difference; the form stays open for it.
    const ok = await onSubmit({ cash: c, ...(Number.isFinite(num(upi)) ? { upi: num(upi) } : {}), ...(Number.isFinite(num(card)) ? { card: num(card) } : {}) }, notes.trim());
    if (!ok) setNeedNote(true);
  }
  return (
    <Card title="Count and close the day" className="lg:col-span-2">
      {blocking.length > 0 && (
        <div className="mb-4 rounded-lg bg-amber-50 p-3 text-sm ring-1 ring-amber-200">
          <p className="font-medium text-amber-900">{blocking.length} bill{blocking.length === 1 ? " is" : "s are"} still running. Settle or cancel {blocking.length === 1 ? "it" : "them"} first:</p>
          <ul className="mt-1 list-disc pl-5 text-amber-900">
            {blocking.map((b) => (
              <li key={b.id}>#{b.order_no} · {b.table_name ? `Table ${b.table_name}` : b.type === "takeaway" ? "Takeaway" : "Delivery"} · {formatINR(b.total)} · {b.reason === "unsettled" ? b.status : "online payment in progress"}</li>
            ))}
          </ul>
        </div>
      )}
      <form onSubmit={submit} className="grid gap-4 md:grid-cols-3">
        <div>
          <Field label="Cash counted" hint="Count everything in the drawer. The system shows the difference after you close."><Input type="number" min="0" step="0.01" value={cash} onChange={(e) => setCash(e.target.value)} required /></Field>
        </div>
        <div>
          <Field label="UPI total (optional)"><Input type="number" min="0" step="0.01" value={upi} onChange={(e) => setUpi(e.target.value)} /></Field>
          <p className="mt-1 text-xs text-stone-500">System: {formatINR(totals.byMethod.upi)}</p>
        </div>
        <div>
          <Field label="Card total (optional)"><Input type="number" min="0" step="0.01" value={card} onChange={(e) => setCard(e.target.value)} /></Field>
          <p className="mt-1 text-xs text-stone-500">System: {formatINR(totals.byMethod.card)}</p>
        </div>
        <div className="md:col-span-3">
          <Field label="Notes (a note is required if your count is outside the allowed difference)" hint={needNote ? "Add a note explaining the difference, then close again." : undefined}>
            <Input value={notes} onChange={(e) => { setNotes(e.target.value); setNeedNote(false); }} maxLength={500} />
          </Field>
        </div>
        <div className="md:col-span-3"><Button disabled={busy || blocking.length > 0}>Close the day</Button></div>
      </form>
    </Card>
  );
}

