"use client";

// Team: roster, attendance, leave, tip pooling, performance, payroll and staff settings (owners and managers).
import { useCallback, useEffect, useRef, useState } from "react";
import { formatINR, type SessionUser } from "@ros/shared";
import { API_BASE, api, getSession } from "@/lib/api";
import { useOutlet } from "@/lib/outlet";
import { Badge, Button, Card, ErrorNote, Field, Input, Select, formatDate } from "../ui";

type View = "roster" | "attendance" | "leave" | "tips" | "performance" | "payroll" | "settings";
const ROLE = { manager: "Manager", cashier: "Cashier", waiter: "Waiter", kitchen: "Kitchen", owner: "Owner" } as Record<string, string>;
const KIND = { casual: "Casual", sick: "Sick", earned: "Earned", unpaid: "Unpaid" } as Record<string, string>;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const ist = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const mondayOf = (iso: string) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));
const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
/** A datetime-local value (this computer's time) from an ISO time, and back. */
const toLocalInput = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const fromLocalInput = (v: string) => new Date(v).toISOString();
/** Hours without trailing zeros: 4.5 h, 8 h, 2.25 h. */
const hrs = (n: number) => `${parseFloat(n.toFixed(2))} h`;

/** The latest answer only: switching filters quickly never shows an older, slower response. */
function useLatest<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try {
      const d = await api<T>(path);
      if (n === seq.current) { setData(d); setError(null); }
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  return { data, error, reload: load, setError };
}

export function TeamTab({ user }: { user: SessionUser }) {
  const { outlets } = useOutlet();
  const [outletId, setOutletId] = useState("");
  const [view, setView] = useState<View>("roster");
  const isOwner = (user.permissions as string[]).includes("settings.manage");
  useEffect(() => { if (!outletId && outlets[0]) setOutletId(outlets[0].id); }, [outlets, outletId]);
  const pending = useLatest<{ leave: { status: string }[] }>(outletId ? `/staff/leave?outletId=${outletId}&status=pending` : null);
  const pendingCount = pending.data?.leave.length ?? 0;

  const views: { id: View; label: string; show: boolean }[] = [
    { id: "roster", label: "Roster", show: true },
    { id: "attendance", label: "Attendance", show: true },
    { id: "leave", label: "Leave", show: true },
    { id: "tips", label: "Tips", show: true },
    { id: "performance", label: "Performance", show: true },
    { id: "payroll", label: "Payroll", show: true },
    { id: "settings", label: "Settings", show: true },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {views.filter((v) => v.show).map((v) => (
            <button key={v.id} onClick={() => setView(v.id)} className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${view === v.id ? "bg-stone-900 text-white" : "bg-white text-stone-700 ring-1 ring-stone-200 hover:bg-stone-50"}`}>
              {v.label}
              {v.id === "leave" && pendingCount > 0 && <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-[11px] text-white" aria-label={`${pendingCount} waiting`}>{pendingCount}</span>}
            </button>
          ))}
        </div>
        {outlets.length > 1 && (
          <div className="w-60">
            <Select value={outletId} onChange={(e) => setOutletId(e.target.value)} aria-label="Outlet">
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </div>
        )}
      </div>
      {outletId && view === "roster" && <Roster outletId={outletId} />}
      {outletId && view === "attendance" && <Attendance outletId={outletId} />}
      {outletId && view === "leave" && <Leave outletId={outletId} onChange={pending.reload} />}
      {outletId && view === "tips" && <Tips outletId={outletId} />}
      {outletId && view === "performance" && <Performance outletId={outletId} />}
      {outletId && view === "payroll" && <Payroll outletId={outletId} />}
      {view === "settings" && <Settings canEdit={isOwner} />}
    </div>
  );
}

function RangePicker({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const today = ist();
  const presets: [string, string, string][] = [
    ["This week", mondayOf(today), today],
    ["Last week", addDays(mondayOf(today), -7), addDays(mondayOf(today), -1)],
    ["This month", today.slice(0, 8) + "01", today],
    ["Last month", addDays(today.slice(0, 8) + "01", -1).slice(0, 8) + "01", addDays(today.slice(0, 8) + "01", -1)],
  ];
  return (
    <div className="flex flex-wrap items-end gap-2">
      {presets.map(([label, f, t]) => (
        <button key={label} onClick={() => onChange(f, t)} className={`rounded-full px-3 py-1.5 text-xs font-medium ring-1 ${from === f && to === t ? "bg-stone-900 text-white ring-stone-900" : "bg-white ring-stone-200"}`}>{label}</button>
      ))}
      <div className="w-36"><Input type="date" value={from} max={to} onChange={(e) => e.target.value && onChange(e.target.value, to)} aria-label="From" /></div>
      <div className="w-36"><Input type="date" value={to} min={from} onChange={(e) => e.target.value && onChange(from, e.target.value)} aria-label="To" /></div>
    </div>
  );
}

function useRange(initial: "week" | "month" = "week") {
  const today = ist();
  const [r, setR] = useState(initial === "week" ? { from: mondayOf(today), to: today } : { from: today.slice(0, 8) + "01", to: today });
  return [r, (from: string, to: string) => setR({ from, to })] as const;
}

// Roster ----------------------------------------------------------------------------------------

interface Shift { id: string; user_id: string; day: string; starts: string; ends: string; note: string | null }
interface RosterData { people: { id: string; name: string; role: string }[]; shifts: Shift[]; leave: { id: string; user_id: string; kind: string; from_day: string; to_day: string; half_day: boolean; status: string }[] }

const shiftHours = (s: { starts: string; ends: string }) => {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  let d = m(s.ends) - m(s.starts);
  if (d <= 0) d += 1440;
  return d / 60;
};

function Roster({ outletId }: { outletId: string }) {
  const [week, setWeek] = useState(mondayOf(ist()));
  const r = useLatest<RosterData>(`/staff/roster?outletId=${outletId}&week=${week}`);
  const [edit, setEdit] = useState<{ userId: string; day: string; shift?: Shift } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const today = ist();

  async function copy() {
    setNote(null);
    try {
      const res = await api<{ copied: number; skipped: string[] }>("/staff/roster/copy", { method: "POST", body: { outletId, fromWeek: addDays(week, -7), toWeek: week } });
      setNote(`Copied ${res.copied} shift${res.copied === 1 ? "" : "s"} from last week${res.skipped.length ? `. Skipped (clash or leave): ${res.skipped.join(", ")}` : "."}`);
      r.reload();
    } catch (e) {
      r.setError((e as Error).message);
    }
  }

  return (
    <Card title={`Week of ${shortDay(week)}`} action={
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => setWeek(addDays(week, -7))} aria-label="Previous week">←</Button>
        <Button variant="secondary" onClick={() => setWeek(mondayOf(today))}>This week</Button>
        <Button variant="secondary" onClick={() => setWeek(addDays(week, 7))} aria-label="Next week">→</Button>
        <Button variant="secondary" onClick={copy}>Copy last week</Button>
      </div>
    }>
      <ErrorNote message={r.error} />
      {note && <p className="mb-3 text-sm text-green-700">{note}</p>}
      {r.data && (r.data.people.length === 0 ? <p className="text-sm text-stone-500">No staff work at this outlet yet. Add them under Staff.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] table-fixed text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-stone-500">
                <th className="w-44 pb-2">Staff</th>
                {days.map((d, i) => <th key={d} className={`pb-2 ${d === today ? "text-brand-700" : ""}`}>{DAYS[i]} <span className="font-normal normal-case">{shortDay(d)}</span></th>)}
                <th className="w-16 pb-2 text-right">Hours</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {r.data.people.map((p) => {
                const mine = r.data!.shifts.filter((s) => s.user_id === p.id);
                return (
                  <tr key={p.id} className="align-top">
                    <td className="py-2 pr-2"><div className="font-medium">{p.name}</div><div className="text-xs text-stone-500">{ROLE[p.role] ?? p.role}</div></td>
                    {days.map((d) => {
                      const leave = r.data!.leave.find((l) => l.user_id === p.id && d >= l.from_day && d <= l.to_day);
                      const cell = mine.filter((s) => s.day === d);
                      return (
                        <td key={d} className="px-1 py-2">
                          <div className="flex min-h-[44px] flex-col gap-1 rounded-lg p-1 hover:bg-stone-50">
                            {leave && <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${leave.status === "approved" ? "bg-amber-100 text-amber-900" : "bg-stone-100 text-stone-600"}`}>{KIND[leave.kind]} leave{leave.half_day ? " ½" : ""}{leave.status === "pending" ? " (asked)" : ""}</span>}
                            {cell.map((s) => (
                              <button key={s.id} onClick={() => setEdit({ userId: p.id, day: d, shift: s })} className="rounded bg-brand-50 px-1.5 py-1 text-left text-xs text-brand-900 ring-1 ring-brand-200 hover:bg-brand-100" title={s.note ?? undefined}>
                                {s.starts}–{s.ends}{s.note ? " ·" : ""}
                              </button>
                            ))}
                            {!(leave?.status === "approved" && !leave.half_day) && (
                              <button onClick={() => setEdit({ userId: p.id, day: d })} className="rounded text-xs text-stone-400 hover:text-stone-700" aria-label={`Add a shift for ${p.name} on ${shortDay(d)}`}>+</button>
                            )}
                          </div>
                        </td>
                      );
                    })}
                    <td className="py-2 text-right tabular-nums">{hrs(mine.reduce((a, s) => a + shiftHours(s), 0))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {edit && r.data && (
        <ShiftEditor outletId={outletId} edit={edit} name={r.data.people.find((p) => p.id === edit.userId)?.name ?? ""} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); r.reload(); }} />
      )}
    </Card>
  );
}

function ShiftEditor({ outletId, edit, name, onClose, onSaved }: { outletId: string; edit: { userId: string; day: string; shift?: Shift }; name: string; onClose: () => void; onSaved: () => void }) {
  const [starts, setStarts] = useState(edit.shift?.starts ?? "10:00");
  const [ends, setEnds] = useState(edit.shift?.ends ?? "18:00");
  const [note, setNote] = useState(edit.shift?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setError(null);
    try {
      await api("/staff/roster/shift", { method: "PUT", body: { id: edit.shift?.id, outletId, userId: edit.userId, day: edit.day, starts, ends, note: note.trim() || undefined } });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function remove() {
    try {
      await api(`/staff/roster/shift/${edit.shift!.id}`, { method: "DELETE" });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div className="mt-4 rounded-xl bg-stone-50 p-4 ring-1 ring-stone-200">
      <p className="mb-3 text-sm font-medium">{edit.shift ? "Change" : "Add"} {name}'s shift · {shortDay(edit.day)}</p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-32"><Field label="Starts"><Input type="time" value={starts} onChange={(e) => setStarts(e.target.value)} /></Field></div>
        <div className="w-32"><Field label="Ends" hint={ends <= starts ? "Ends the next day" : undefined}><Input type="time" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field></div>
        <div className="min-w-[180px] flex-1"><Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={100} placeholder="e.g. Opening, bar" /></Field></div>
        <Button onClick={save}>Save</Button>
        {edit.shift && <Button variant="ghost" className="text-red-600" onClick={remove}>Remove</Button>}
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
      <ErrorNote message={error} />
    </div>
  );
}

// Attendance ------------------------------------------------------------------------------------

interface Entry {
  id: string; user_id: string; name: string; role: string; outlet: string; clock_in: string; clock_out: string | null; source: string; note: string | null;
  edited_at: string | null; edited_by: string | null; day: string; hours: number; shift_starts: string | null; late_minutes: number | null; late: boolean; missingClockOut: boolean;
}
interface AttendanceData { entries: Entry[]; noShows: { id: string; name: string; day: string; starts: string; ends: string }[]; byPerson: { userId: string; name: string; days: number; hours: number; regular: number; overtime: number; late: number }[]; overtimeAfterHours: number }

function Attendance({ outletId }: { outletId: string }) {
  const [range, setRange] = useRange("week");
  const a = useLatest<AttendanceData>(`/staff/attendance?outletId=${outletId}&from=${range.from}&to=${range.to}`);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [adding, setAdding] = useState(false);
  const problems = a.data?.entries.filter((e) => e.missingClockOut) ?? [];
  return (
    <div className="space-y-4">
      <RangePicker from={range.from} to={range.to} onChange={setRange} />
      <ErrorNote message={a.error} />
      {problems.length > 0 && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900 ring-1 ring-red-200">
          {problems.length} clock-in{problems.length === 1 ? " has" : "s have"} no clock-out after 16 hours: {problems.map((p) => p.name).join(", ")}. Correct {problems.length === 1 ? "it" : "them"} below.
        </p>
      )}
      {a.data && (
        <>
          <Card title="Hours by person" action={<Button variant="secondary" onClick={() => setAdding((v) => !v)}>{adding ? "Close" : "+ Add missed time"}</Button>}>
            {adding && <EntryForm outletId={outletId} onDone={() => { setAdding(false); a.reload(); }} />}
            {a.data.byPerson.length === 0 ? <p className="text-sm text-stone-500">No finished shifts in these days.</p> : (
              <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-stone-500"><tr><th className="pb-2">Staff</th><th className="pb-2 text-right">Days</th><th className="pb-2 text-right">Hours</th><th className="pb-2 text-right">Regular</th><th className="pb-2 text-right">Overtime (after {a.data.overtimeAfterHours}h/day)</th><th className="pb-2 text-right">Late starts</th></tr></thead>
                <tbody className="divide-y divide-stone-100">
                  {a.data.byPerson.map((p) => <tr key={p.userId}><td className="py-1.5">{p.name}</td><td className="py-1.5 text-right tabular-nums">{p.days}</td><td className="py-1.5 text-right tabular-nums">{hrs(p.hours)}</td><td className="py-1.5 text-right tabular-nums">{hrs(p.regular)}</td><td className="py-1.5 text-right tabular-nums">{p.overtime ? <b>{hrs(p.overtime)}</b> : "—"}</td><td className="py-1.5 text-right">{p.late ? <Badge tone="amber">{p.late}</Badge> : "—"}</td></tr>)}
                </tbody>
              </table></div>
            )}
          </Card>
          {a.data.noShows.length > 0 && (
            <Card title={`Rostered but didn't clock in · ${a.data.noShows.length}`}>
              <ul className="divide-y divide-stone-100 text-sm">
                {a.data.noShows.map((n) => <li key={n.id} className="py-1.5">{n.name} · {shortDay(n.day)} {n.starts}–{n.ends}</li>)}
              </ul>
              <p className="mt-2 text-xs text-stone-500">If they worked but forgot to clock in, add the time above.</p>
            </Card>
          )}
          <Card title="Clock-ins">
            {a.data.entries.length === 0 ? <p className="text-sm text-stone-500">Nobody clocked in on these days.</p> : (
              <ul className="divide-y divide-stone-100 text-sm">
                {a.data.entries.map((e) => (
                  <li key={e.id} className="py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <b>{e.name}</b> · {shortDay(e.day)} · {timeOf(e.clock_in)}–{e.clock_out ? timeOf(e.clock_out) : "still in"} · {hrs(e.hours)}
                        {e.shift_starts && <span className="text-stone-500"> · shift {e.shift_starts}</span>}
                      </span>
                      <span className="flex items-center gap-1.5">
                        {e.late && <Badge tone="amber">{e.late_minutes} min late</Badge>}
                        {e.missingClockOut && <Badge tone="red">no clock-out</Badge>}
                        {e.source === "manual" && <Badge>added by manager</Badge>}
                        <Button variant="ghost" onClick={() => setEditing(editing?.id === e.id ? null : e)}>Correct</Button>
                      </span>
                    </div>
                    {e.note && <p className="text-xs text-stone-500">“{e.note}”{e.edited_by ? ` · ${e.edited_by}, ${formatDate(e.edited_at)}` : ""}</p>}
                    {editing?.id === e.id && <EntryForm outletId={outletId} entry={e} onDone={() => { setEditing(null); a.reload(); }} />}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

function EntryForm({ outletId, entry, onDone }: { outletId: string; entry?: Entry; onDone: () => void }) {
  const people = useLatest<{ people: { id: string; name: string }[] }>(entry ? null : `/staff/people?outletId=${outletId}`);
  const [userId, setUserId] = useState(entry?.user_id ?? "");
  const [clockIn, setClockIn] = useState(entry ? toLocalInput(entry.clock_in) : "");
  const [clockOut, setClockOut] = useState(entry?.clock_out ? toLocalInput(entry.clock_out) : "");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!userId && people.data?.people[0]) setUserId(people.data.people[0].id); }, [people.data, userId]);
  async function save() {
    setError(null);
    try {
      const body = { clockIn: fromLocalInput(clockIn), clockOut: clockOut ? fromLocalInput(clockOut) : null, note };
      if (entry) await api(`/staff/attendance/${entry.id}`, { method: "PATCH", body });
      else await api("/staff/attendance", { method: "POST", body: { ...body, outletId, userId } });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div className="my-3 rounded-xl bg-stone-50 p-3 ring-1 ring-stone-200">
      <div className="flex flex-wrap items-end gap-3">
        {!entry && <div className="w-48"><Field label="Staff"><Select value={userId} onChange={(e) => setUserId(e.target.value)}>{people.data?.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field></div>}
        <div className="w-52"><Field label="Clock in"><Input type="datetime-local" value={clockIn} onChange={(e) => setClockIn(e.target.value)} /></Field></div>
        <div className="w-52"><Field label="Clock out"><Input type="datetime-local" value={clockOut} onChange={(e) => setClockOut(e.target.value)} /></Field></div>
        <div className="min-w-[200px] flex-1"><Field label="Why (required)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Forgot to clock out; CCTV shows 11 pm" maxLength={200} /></Field></div>
        <Button disabled={!clockIn || note.trim().length < 3} onClick={save}>{entry ? "Save correction" : "Add time"}</Button>
      </div>
      <ErrorNote message={error} />
    </div>
  );
}

// Leave -----------------------------------------------------------------------------------------

interface LeaveRow { id: string; user_id: string; name: string; role: string; kind: string; from_day: string; to_day: string; half_day: boolean; reason: string | null; status: string; decision_note: string | null; decided_by: string | null; days: number; rostered_shifts: number }

function Leave({ outletId, onChange }: { outletId: string; onChange: () => void }) {
  const l = useLatest<{ leave: LeaveRow[] }>(`/staff/leave?outletId=${outletId}&status=all`);
  const [adding, setAdding] = useState(false);
  const pending = l.data?.leave.filter((x) => x.status === "pending") ?? [];
  const rest = l.data?.leave.filter((x) => x.status !== "pending") ?? [];
  const done = () => { l.reload(); onChange(); };
  return (
    <div className="space-y-4">
      <ErrorNote message={l.error} />
      <Card title={`Waiting for a decision · ${pending.length}`} action={<Button variant="secondary" onClick={() => setAdding((v) => !v)}>{adding ? "Close" : "+ Add leave for someone"}</Button>}>
        {adding && <LeaveEntry outletId={outletId} onDone={() => { setAdding(false); done(); }} />}
        {pending.length === 0 ? <p className="text-sm text-stone-500">Nothing waiting.</p> : (
          <ul className="divide-y divide-stone-100">{pending.map((r) => <LeaveDecision key={r.id} r={r} onDone={done} />)}</ul>
        )}
      </Card>
      <Card title="Decided">
        {rest.length === 0 ? <p className="text-sm text-stone-500">No leave yet.</p> : (
          <ul className="divide-y divide-stone-100 text-sm">
            {rest.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span><b>{r.name}</b> · {KIND[r.kind]} · {r.from_day === r.to_day ? shortDay(r.from_day) : `${shortDay(r.from_day)} – ${shortDay(r.to_day)}`} · {r.days} day{r.days === 1 ? "" : "s"}
                  {r.decision_note && <span className="block text-xs text-stone-500">“{r.decision_note}” {r.decided_by ? `· ${r.decided_by}` : ""}</span>}</span>
                <Badge tone={r.status === "approved" ? "green" : r.status === "rejected" ? "red" : "stone"}>{r.status}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function LeaveDecision({ r, onDone }: { r: LeaveRow; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function decide(status: "approved" | "rejected") {
    setError(null);
    try {
      await api(`/staff/leave/${r.id}/decide`, { method: "POST", body: { status, note: note.trim() || undefined } });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <li className="py-3">
      <div className="text-sm"><b>{r.name}</b> <span className="text-stone-500">({ROLE[r.role] ?? r.role})</span> · {KIND[r.kind]} leave · {r.from_day === r.to_day ? shortDay(r.from_day) : `${shortDay(r.from_day)} – ${shortDay(r.to_day)}`}{r.half_day ? " (half day)" : ""} · {r.days} day{r.days === 1 ? "" : "s"}</div>
      {r.reason && <p className="text-sm text-stone-600">“{r.reason}”</p>}
      {r.rostered_shifts > 0 && <p className="text-xs text-amber-700">They have {r.rostered_shifts} rostered shift{r.rostered_shifts === 1 ? "" : "s"} on those days: approving leaves them on the roster for you to reassign.</p>}
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <div className="min-w-[220px] flex-1"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note to them (required to turn it down)" maxLength={300} aria-label="Note" /></div>
        <Button onClick={() => decide("approved")}>Approve</Button>
        <Button variant="secondary" onClick={() => decide("rejected")}>Turn down</Button>
      </div>
      <ErrorNote message={error} />
    </li>
  );
}

function LeaveEntry({ outletId, onDone }: { outletId: string; onDone: () => void }) {
  const people = useLatest<{ people: { id: string; name: string }[] }>(`/staff/people?outletId=${outletId}`);
  const today = ist();
  const [userId, setUserId] = useState("");
  const [kind, setKind] = useState("sick");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!userId && people.data?.people[0]) setUserId(people.data.people[0].id); }, [people.data, userId]);
  async function save() {
    setError(null);
    try {
      await api("/staff/leave", { method: "POST", body: { userId, kind, fromDay: from, toDay: to, reason: reason.trim() || undefined } });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div className="mb-4 rounded-xl bg-stone-50 p-3 ring-1 ring-stone-200">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-48"><Field label="Staff"><Select value={userId} onChange={(e) => setUserId(e.target.value)}>{people.data?.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field></div>
        <div className="w-32"><Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field></div>
        <div className="w-40"><Field label="From"><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }} /></Field></div>
        <div className="w-40"><Field label="To"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field></div>
        <div className="min-w-[160px] flex-1"><Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field></div>
        <Button onClick={save}>Add (approved)</Button>
      </div>
      <ErrorNote message={error} />
    </div>
  );
}

// Tips ------------------------------------------------------------------------------------------

interface TipPreview { total: number; weights: Record<string, number>; shares: { userId: string; name: string; role: string; hours: number; weight: number; amount: number }[]; excluded: { name: string; role: string; hours: number }[] }

function Tips({ outletId }: { outletId: string }) {
  const [range, setRange] = useRange("week");
  const p = useLatest<TipPreview>(`/staff/tips/preview?outletId=${outletId}&from=${range.from}&to=${range.to}`);
  const pools = useLatest<{ pools: { id: string; from_day: string; to_day: string; total: string; finalized_by: string | null; created_at: string; shares: { name: string; role: string; hours: string; amount: string }[] }[] }>(`/staff/tips/pools?outletId=${outletId}`);
  const [note, setNote] = useState<string | null>(null);
  async function finalize() {
    setNote(null);
    try {
      await api("/staff/tips/finalize", { method: "POST", body: { outletId, from: range.from, to: range.to } });
      setNote("Tips shared and locked for these days. They're included in payroll.");
      pools.reload();
    } catch (e) {
      p.setError((e as Error).message);
    }
  }
  async function undo(id: string) {
    if (!window.confirm("Undo this tip share? You can share these days again afterwards.")) return;
    try {
      await api(`/staff/tips/pools/${id}`, { method: "DELETE" });
      pools.reload();
    } catch (e) {
      p.setError((e as Error).message);
    }
  }
  return (
    <div className="space-y-4">
      <RangePicker from={range.from} to={range.to} onChange={setRange} />
      <ErrorNote message={p.error} />
      {note && <p className="text-sm text-green-700">{note}</p>}
      {p.data && (
        <Card title={`Tips collected · ${formatINR(p.data.total)}`} action={<Button disabled={!p.data.total || !p.data.shares.length} onClick={finalize}>Share and lock these days</Button>}>
          <p className="mb-3 text-sm text-stone-600">Shared by hours clocked × role weight ({Object.entries(p.data.weights).map(([r, w]) => `${ROLE[r] ?? r} ${w}`).join(", ")}). Change the weights under Settings.</p>
          {p.data.shares.length === 0 ? <p className="text-sm text-stone-500">Nobody who shares in tips clocked hours in these days.</p> : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-stone-500"><tr><th className="pb-2">Staff</th><th className="pb-2">Role</th><th className="pb-2 text-right">Hours</th><th className="pb-2 text-right">Weight</th><th className="pb-2 text-right">Share</th></tr></thead>
              <tbody className="divide-y divide-stone-100">
                {p.data.shares.map((s) => <tr key={s.userId}><td className="py-1.5">{s.name}</td><td className="py-1.5 text-stone-500">{ROLE[s.role] ?? s.role}</td><td className="py-1.5 text-right tabular-nums">{hrs(s.hours)}</td><td className="py-1.5 text-right tabular-nums">{s.weight}</td><td className="py-1.5 text-right font-medium tabular-nums">{formatINR(s.amount)}</td></tr>)}
              </tbody>
            </table>
          )}
          {p.data.excluded.length > 0 && <p className="mt-2 text-xs text-stone-500">Not sharing (role weight 0): {p.data.excluded.map((e) => e.name).join(", ")}.</p>}
        </Card>
      )}
      <Card title="Shared and locked">
        {!pools.data?.pools.length ? <p className="text-sm text-stone-500">No tips shared yet.</p> : (
          <ul className="divide-y divide-stone-100 text-sm">
            {pools.data.pools.map((pl) => (
              <li key={pl.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><b>{shortDay(pl.from_day)}{pl.from_day !== pl.to_day ? ` – ${shortDay(pl.to_day)}` : ""}</b> · {formatINR(pl.total)} · by {pl.finalized_by ?? "—"}</span>
                  <Button variant="ghost" onClick={() => undo(pl.id)}>Undo</Button>
                </div>
                <p className="text-xs text-stone-500">{pl.shares.map((s) => `${s.name} ${formatINR(s.amount)}`).join(" · ")}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// Performance -----------------------------------------------------------------------------------

interface Perf { id: string; name: string; role: string; orders: number; sales: number; avgBill: number; voids: number; voidValue: number; discounts: number; discountAmount: number; cancels: number; hours: number; salesPerHour: number | null; service: number | null; ratings: number }

function Performance({ outletId }: { outletId: string }) {
  const [range, setRange] = useRange("month");
  const p = useLatest<{ people: Perf[] }>(`/staff/performance?outletId=${outletId}&from=${range.from}&to=${range.to}`);
  return (
    <div className="space-y-4">
      <RangePicker from={range.from} to={range.to} onChange={setRange} />
      <ErrorNote message={p.error} />
      <Card title="Staff performance">
        {!p.data?.people.length ? <p className="text-sm text-stone-500">Nothing recorded in these days.</p> : (
          <>
            <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-sm [&_td+td]:pl-3 [&_th+th]:pl-3">
              <thead className="text-left text-xs uppercase tracking-wide text-stone-500">
                <tr><th className="pb-2">Staff</th><th className="pb-2 text-right">Orders</th><th className="pb-2 text-right">Sales</th><th className="pb-2 text-right">Avg bill</th><th className="pb-2 text-right">Hours</th><th className="pb-2 text-right">Sales / hour</th><th className="pb-2 text-right" title="Dishes voided after the kitchen had them">Voids</th><th className="pb-2 text-right">Discounts given</th><th className="pb-2 text-right">Cancelled</th><th className="pb-2 text-right">Guest service</th></tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {p.data.people.map((x) => (
                  <tr key={x.id}>
                    <td className="py-1.5"><div className="font-medium">{x.name}</div><div className="text-xs text-stone-500">{ROLE[x.role] ?? x.role}</div></td>
                    <td className="py-1.5 text-right tabular-nums">{x.orders}</td>
                    <td className="py-1.5 text-right tabular-nums">{formatINR(Math.round(x.sales))}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.orders ? formatINR(Math.round(x.avgBill)) : "—"}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.hours ? hrs(x.hours) : "—"}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.salesPerHour === null ? "—" : formatINR(Math.round(x.salesPerHour))}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.voids ? <span title={formatINR(x.voidValue)}>{x.voids}</span> : "—"}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.discounts ? `${x.discounts} · ${formatINR(Math.round(x.discountAmount))}` : "—"}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.cancels || "—"}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.service === null ? "—" : `${x.service.toFixed(1)} ★ (${x.ratings})`}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <p className="mt-2 text-xs text-stone-500">Orders and sales: paid orders they took (waiter app) or entered (counter). Voids: dishes they voided after the kitchen had them. Discounts: paid orders whose final discount they set. Guest service: average service rating on their tables.</p>
          </>
        )}
      </Card>
    </div>
  );
}

// Payroll ---------------------------------------------------------------------------------------

interface PayRow { userId: string; name: string; role: string; staffCode: string | null; daysWorked: number; hours: number; regularHours: number; overtimeHours: number; hourlyRate: number | null; regularPay: number | null; overtimePay: number | null; tips: number; paidLeaveDays: number; unpaidLeaveDays: number; total: number | null }

function Payroll({ outletId }: { outletId: string }) {
  const [range, setRange] = useRange("month");
  const q = `outletId=${outletId}&from=${range.from}&to=${range.to}`;
  const p = useLatest<{ rows: PayRow[]; settings: { overtimeAfterHours: number; overtimeMultiplier: number } }>(`/staff/payroll?${q}`);
  const people = useLatest<{ people: { id: string; name: string; role: string; hourly_rate: number | null }[] }>(`/staff/people?outletId=${outletId}`);
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const res = await fetch(`${API_BASE}/staff/payroll?${q}&format=csv`, { headers: { authorization: `Bearer ${getSession()?.token}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Could not export");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "payroll.csv";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      p.setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const sum = (k: keyof PayRow) => (p.data?.rows ?? []).reduce((s, r) => s + (Number(r[k]) || 0), 0);
  return (
    <div className="space-y-4">
      <RangePicker from={range.from} to={range.to} onChange={setRange} />
      <ErrorNote message={p.error} />
      {p.data && (
        <Card title="Payroll" action={<Button variant="secondary" disabled={busy || !p.data.rows.length} onClick={download}>{busy ? "Exporting…" : "Download CSV"}</Button>}>
          {p.data.rows.length === 0 ? <p className="text-sm text-stone-500">No hours, tips or leave in these days.</p> : (
            <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-sm [&_td+td]:pl-3 [&_th+th]:pl-3">
              <thead className="text-left text-xs uppercase tracking-wide text-stone-500">
                <tr><th className="pb-2">Staff</th><th className="pb-2 text-right">Days</th><th className="pb-2 text-right">Regular h</th><th className="pb-2 text-right">Overtime h</th><th className="pb-2 text-right">Rate/h</th><th className="pb-2 text-right">Regular pay</th><th className="pb-2 text-right">Overtime pay ({p.data.settings.overtimeMultiplier}×)</th><th className="pb-2 text-right">Tips</th><th className="pb-2 text-right">Leave (paid / unpaid)</th><th className="pb-2 text-right">Total</th></tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {p.data.rows.map((r) => (
                  <tr key={r.userId}>
                    <td className="py-1.5"><div className="font-medium">{r.name}</div><div className="text-xs text-stone-500">{ROLE[r.role] ?? r.role}{r.staffCode ? ` · ${r.staffCode}` : ""}</div></td>
                    <td className="py-1.5 text-right tabular-nums">{r.daysWorked}</td>
                    <td className="py-1.5 text-right tabular-nums">{hrs(r.regularHours)}</td>
                    <td className="py-1.5 text-right tabular-nums">{r.overtimeHours ? <b>{hrs(r.overtimeHours)}</b> : "—"}</td>
                    <td className="py-1.5 text-right tabular-nums">{r.hourlyRate === null ? <span className="text-stone-400">not set</span> : formatINR(r.hourlyRate)}</td>
                    <td className="py-1.5 text-right tabular-nums">{r.regularPay === null ? "—" : formatINR(r.regularPay)}</td>
                    <td className="py-1.5 text-right tabular-nums">{r.overtimePay === null ? "—" : formatINR(r.overtimePay)}</td>
                    <td className="py-1.5 text-right tabular-nums">{r.tips ? formatINR(r.tips) : "—"}</td>
                    <td className="py-1.5 text-right tabular-nums">{r.paidLeaveDays || r.unpaidLeaveDays ? `${r.paidLeaveDays} / ${r.unpaidLeaveDays}` : "—"}</td>
                    <td className="py-1.5 text-right font-medium tabular-nums">{r.total === null ? "—" : formatINR(r.total)}</td>
                  </tr>
                ))}
                <tr className="font-semibold"><td className="py-2">Total</td><td /><td className="py-2 text-right tabular-nums">{hrs(sum("regularHours"))}</td><td className="py-2 text-right tabular-nums">{hrs(sum("overtimeHours"))}</td><td /><td className="py-2 text-right tabular-nums">{formatINR(sum("regularPay"))}</td><td className="py-2 text-right tabular-nums">{formatINR(sum("overtimePay"))}</td><td className="py-2 text-right tabular-nums">{formatINR(sum("tips"))}</td><td /><td className="py-2 text-right tabular-nums">{formatINR(sum("total"))}</td></tr>
              </tbody>
            </table></div>
          )}
          <p className="mt-2 text-xs text-stone-500">Overtime: hours past {p.data.settings.overtimeAfterHours} a day. Tips: shares locked under Tips. Pay is worked out only for staff with an hourly rate.</p>
        </Card>
      )}
      <Card title="Hourly rates">
        <ul className="divide-y divide-stone-100 text-sm">
          {people.data?.people.map((x) => <RateRow key={x.id} p={x} onSaved={p.reload} />)}
        </ul>
      </Card>
    </div>
  );
}

function RateRow({ p, onSaved }: { p: { id: string; name: string; role: string; hourly_rate: number | null }; onSaved: () => void }) {
  const [v, setV] = useState(p.hourly_rate === null ? "" : String(p.hourly_rate));
  const [msg, setMsg] = useState<string | null>(null);
  async function save() {
    setMsg(null);
    try {
      await api(`/staff/people/${p.id}/rate`, { method: "PUT", body: { hourlyRate: v.trim() === "" ? null : Number(v) } });
      setMsg("Saved");
      onSaved();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <span>{p.name} <span className="text-stone-500">· {ROLE[p.role] ?? p.role}</span></span>
      <span className="flex items-center gap-2">
        <span className="text-stone-500">₹</span>
        <div className="w-28"><Input type="number" min="0" step="1" value={v} onChange={(e) => setV(e.target.value)} placeholder="per hour" aria-label={`Hourly rate for ${p.name}`} /></div>
        <Button variant="secondary" onClick={save}>Save</Button>
        {msg && <span className="text-xs text-stone-500">{msg}</span>}
      </span>
    </li>
  );
}

// Settings --------------------------------------------------------------------------------------

function Settings({ canEdit }: { canEdit: boolean }) {
  const s = useLatest<{ overtimeAfterHours: number; overtimeMultiplier: number; tipWeights: Record<string, number> }>("/staff/settings");
  const [form, setForm] = useState<{ overtimeAfterHours: string; overtimeMultiplier: string; tipWeights: Record<string, string> } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (s.data) setForm({ overtimeAfterHours: String(s.data.overtimeAfterHours), overtimeMultiplier: String(s.data.overtimeMultiplier), tipWeights: Object.fromEntries(Object.entries(s.data.tipWeights).map(([k, v]) => [k, String(v)])) });
  }, [s.data]);
  async function save() {
    if (!form) return;
    setMsg(null);
    try {
      await api("/staff/settings", { method: "PUT", body: {
        overtimeAfterHours: Number(form.overtimeAfterHours), overtimeMultiplier: Number(form.overtimeMultiplier),
        tipWeights: { waiter: Number(form.tipWeights.waiter), cashier: Number(form.tipWeights.cashier), kitchen: Number(form.tipWeights.kitchen), manager: Number(form.tipWeights.manager) },
      } });
      setMsg("Saved.");
      s.reload();
    } catch (e) {
      s.setError((e as Error).message);
    }
  }
  if (!form) return <ErrorNote message={s.error} />;
  return (
    <Card title="Overtime and tips">
      {!canEdit && <p className="mb-3 text-sm text-stone-500">Only the owner can change these.</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Overtime after (hours a day)"><Input type="number" min="1" max="24" step="0.5" value={form.overtimeAfterHours} disabled={!canEdit} onChange={(e) => setForm({ ...form, overtimeAfterHours: e.target.value })} /></Field>
        <Field label="Overtime pay (× the hourly rate)" hint="Many states set 2× under the Shops & Establishments Act."><Input type="number" min="1" max="5" step="0.25" value={form.overtimeMultiplier} disabled={!canEdit} onChange={(e) => setForm({ ...form, overtimeMultiplier: e.target.value })} /></Field>
      </div>
      <p className="mb-2 mt-5 text-sm font-medium">Tip share per hour worked, by role</p>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {(["waiter", "cashier", "kitchen", "manager"] as const).map((r) => (
          <Field key={r} label={ROLE[r]}><Input type="number" min="0" max="5" step="0.25" value={form.tipWeights[r]} disabled={!canEdit} onChange={(e) => setForm({ ...form, tipWeights: { ...form.tipWeights, [r]: e.target.value } })} /></Field>
        ))}
      </div>
      <p className="mt-2 text-xs text-stone-500">An hour of a waiter at 1 earns twice a cashier's hour at 0.5. 0 = the role doesn't share in tips.</p>
      {canEdit && <Button className="mt-4" onClick={save}>Save</Button>}
      {msg && <p className="mt-2 text-sm text-green-700">{msg}</p>}
      <ErrorNote message={s.error} />
    </Card>
  );
}
