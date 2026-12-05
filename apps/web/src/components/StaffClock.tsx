"use client";

// The staff clock on the counter: a person types their own PIN to clock in or out, see their week and ask for
// leave. Nothing stays signed in: the PIN is kept only for this screen and forgotten after 30 seconds without a tap.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { Badge, Button, Card, ErrorNote, Field, Input, Select } from "./ui";

interface View {
  person: { id: string; name: string; role: string };
  today: string;
  open: { id: string; clock_in: string; outlet_id: string; outlet: string } | null;
  week: { day: string; starts: string; ends: string; note: string | null; outlet: string }[];
  leave: { id: string; kind: string; from_day: string; to_day: string; half_day: boolean; status: string; decision_note: string | null }[];
  hoursToday: number;
}

const IDLE_MS = 30_000;
const KIND = { casual: "Casual", sick: "Sick", earned: "Earned", unpaid: "Unpaid" } as const;
const STATUS_TONE = { pending: "amber", approved: "green", rejected: "red", cancelled: "stone" } as const;
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const niceDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dayLabel = (iso: string, today: string) =>
  iso === today ? "Today" : new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export function StaffClock({ outletId, onBack }: { outletId: string; onBack: () => void }) {
  const [pin, setPin] = useState("");
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Forget the person and their PIN. */
  const reset = useCallback(() => {
    setPin(""); setView(null); setError(null); setNote(null); setLeaveOpen(false);
  }, []);

  // Any tap keeps the screen; 30 seconds without one clears it.
  const poke = useCallback(() => {
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(reset, IDLE_MS);
  }, [reset]);
  useEffect(() => { poke(); return () => { if (idle.current) clearTimeout(idle.current); }; }, [poke]);

  async function send<T>(path: string, body: object) {
    setBusy(true); setError(null); setNote(null);
    try {
      return await api<T>(path, { method: "POST", body: { outletId, pin, ...body } });
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
      poke();
    }
  }

  // The 4th digit goes straight on (a wrong PIN clears the pad).
  useEffect(() => {
    if (!view && pin.length === 4 && !busy) identify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);

  async function identify() {
    const v = await send<View>("/staff/clock/identify", {});
    if (v) setView(v); else setPin("");
  }

  async function clock(action: "in" | "out") {
    const v = await send<View>("/staff/clock", { action });
    if (!v) return;
    setView(v);
    setNote(action === "in" ? `Clocked in at ${time(new Date().toISOString())}. Have a good shift, ${v.person.name.split(" ")[0]}!` : `Clocked out. ${v.hoursToday} h today. See you next time!`);
    // Done: clear the screen for the next person a few seconds later.
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(reset, 5000);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5" onPointerDown={poke} onKeyDown={poke}>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Staff clock</h1>
          <p className="text-sm text-stone-500">Type your own PIN to clock in or out, see your shifts or ask for leave.</p>
        </div>
        <Button variant="secondary" onClick={() => { reset(); onBack(); }}>← Back to counter</Button>
      </div>

      {!view ? (
        <Card>
          <form className="mx-auto max-w-xs space-y-4 py-2" onSubmit={(e) => { e.preventDefault(); if (pin.length >= 4) identify(); }}>
            <div className="flex justify-center gap-3" aria-label={`${pin.length} digits entered`}>
              {/* PINs are 4 digits. */}
              {Array.from({ length: 4 }, (_, i) => (
                <span key={i} className={`h-3.5 w-3.5 rounded-full ${i < pin.length ? "bg-stone-900" : "bg-stone-300"}`} />
              ))}
            </div>
            <input aria-label="Your PIN" type="password" inputMode="numeric" autoComplete="off" className="sr-only" autoFocus
              value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))} />
            <div className="grid grid-cols-3 gap-2">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"].map((k) => (
                <button key={k} type="button" aria-label={k === "clear" ? "Clear" : k === "back" ? "Delete" : k}
                  onClick={() => setPin((p) => (k === "clear" ? "" : k === "back" ? p.slice(0, -1) : (p + k).slice(0, 4)))}
                  className={`h-16 rounded-xl text-xl font-medium ${k.length > 1 ? "text-sm text-stone-500 hover:bg-stone-100" : "bg-white shadow-sm ring-1 ring-stone-200 hover:bg-stone-50"}`}>
                  {k === "clear" ? "Clear" : k === "back" ? "⌫" : k}
                </button>
              ))}
            </div>
            <ErrorNote message={error} />
            <Button type="submit" className="w-full py-3" disabled={busy || pin.length < 4}>{busy ? "Checking…" : "Continue"}</Button>
          </form>
        </Card>
      ) : (
        <>
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-lg font-semibold">{view.person.name}</div>
                <div className="text-sm text-stone-500">
                  {view.open ? <>Clocked in since <b>{time(view.open.clock_in)}</b>{view.open.outlet_id !== outletId ? ` at ${view.open.outlet}` : ""} · {view.hoursToday} h today</>
                    : view.hoursToday ? `Not clocked in · ${view.hoursToday} h worked today` : "Not clocked in"}
                </div>
              </div>
              <div className="flex gap-2">
                {view.open ? (
                  <Button className="px-8 py-3 text-base" variant="danger" disabled={busy} onClick={() => clock("out")}>Clock out</Button>
                ) : (
                  <Button className="px-8 py-3 text-base" disabled={busy} onClick={() => clock("in")}>Clock in</Button>
                )}
                <Button variant="secondary" onClick={reset}>Done</Button>
              </div>
            </div>
            {note && <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800 ring-1 ring-green-200" role="status">{note}</p>}
            <ErrorNote message={error} />
          </Card>

          <div className="grid gap-5 md:grid-cols-2">
            <Card title="Your shifts this week">
              {view.week.length === 0 ? <p className="text-sm text-stone-500">No shifts planned for the next 7 days.</p> : (
                <ul className="divide-y divide-stone-100 text-sm">
                  {view.week.map((s, i) => (
                    <li key={i} className="flex justify-between py-2">
                      <span className={s.day === view.today ? "font-semibold" : ""}>{dayLabel(s.day, view.today)}</span>
                      <span className="tabular-nums">{s.starts}–{s.ends}{s.note ? <span className="text-stone-500"> · {s.note}</span> : ""}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="Your leave" action={!leaveOpen && <Button variant="secondary" onClick={() => setLeaveOpen(true)}>Ask for leave</Button>}>
              {leaveOpen && <LeaveForm busy={busy} onCancel={() => setLeaveOpen(false)} onSubmit={async (l) => {
                const v = await send<View>("/staff/clock/leave", l);
                if (v) { setView(v); setLeaveOpen(false); setNote("Leave asked for. Your manager will decide."); }
              }} />}
              {view.leave.length === 0 ? !leaveOpen && <p className="text-sm text-stone-500">No leave in the last 30 days or coming up.</p> : (
                <ul className="divide-y divide-stone-100 text-sm">
                  {view.leave.map((l) => (
                    <li key={l.id} className="flex items-center justify-between gap-2 py-2">
                      <span>
                        {KIND[l.kind as keyof typeof KIND]} · {l.from_day === l.to_day ? niceDay(l.from_day) : `${niceDay(l.from_day)} – ${niceDay(l.to_day)}`}{l.half_day ? " (half day)" : ""}
                        {l.decision_note && <span className="block text-xs text-stone-500">{l.decision_note}</span>}
                      </span>
                      <span className="flex items-center gap-2">
                        <Badge tone={STATUS_TONE[l.status as keyof typeof STATUS_TONE]}>{l.status}</Badge>
                        {l.status === "pending" && (
                          <button className="text-xs text-stone-500 hover:underline" onClick={async () => {
                            const v = await send<View>(`/staff/clock/leave/${l.id}/cancel`, {});
                            if (v) setView(v);
                          }}>Cancel</button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function LeaveForm({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: (l: object) => void; onCancel: () => void }) {
  const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const [kind, setKind] = useState("casual");
  const [from, setFrom] = useState(tomorrow);
  const [to, setTo] = useState(tomorrow);
  const [half, setHalf] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <form className="mb-4 space-y-3" onSubmit={(e) => { e.preventDefault(); onSubmit({ kind, fromDay: from, toDay: half ? from : to, halfDay: half, reason: reason.trim() || undefined }); }}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={half} onChange={(e) => setHalf(e.target.checked)} /> Half day</label>
        <Field label="From"><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }} required /></Field>
        {!half && <Field label="To"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} required /></Field>}
      </div>
      <Field label="Reason (optional)"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
      <div className="flex gap-2">
        <Button disabled={busy}>Send request</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
