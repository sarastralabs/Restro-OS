// Staff management.
// /staff/clock...   the staff clock on the counter (staff.clock): a person types their own PIN to clock in or out,
//                   see their week and ask for leave. Every action sends the PIN again; nothing stays signed in.
// /staff/...        owners and managers (staff.manage): people, roster, attendance, leave, tips, performance, payroll.
import { Router, type Request } from "express";
import { z } from "zod";
import { withContext, type Tx } from "../db.ts";
import { assertOutlet, requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { requireFeature } from "../lib/entitlements.ts";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../lib/http.ts";
import { pinLookup } from "../lib/security.ts";
import { leaveDays, loadSettings, outletPeople, round2, shareTips, splitOvertime, workedDays } from "../lib/staff.ts";

export const staffRouter = Router();
staffRouter.use(requireAuth, requireTenantUser, requireFeature("staff"));

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const uuid = z.string().uuid();
const range = z.object({ outletId: uuid.optional(), from: day, to: day }).refine((r) => r.from <= r.to, "'from' must be before 'to'")
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86400000 <= 370, "Pick at most a year");

/** One outlet (checked) or every outlet the caller works at. */
function outletsFor(auth: NonNullable<Request["auth"]>, outletId?: string) {
  if (outletId) {
    assertOutlet(auth, outletId);
    return [outletId];
  }
  return auth.outletIds;
}

// Staff clock ----------------------------------------------------------------------------------

const clockFailures = new Map<string, { count: number; until: number }>();
const LOCK_AFTER = 8;
const LOCK_MS = 15 * 60 * 1000;

/**
 * The person whose PIN this is, if they work at the outlet. Too many wrong PINs lock this screen for 15 minutes.
 * A wrong PIN is 422 and a lockout 429, never 401: 401 would mean the counter's own session is invalid and sign it out.
 */
async function identify(req: Request, tx: Tx, outletId: string, pin: string) {
  const auth = req.auth!;
  const key = `${auth.id}:${outletId}`;
  const f = clockFailures.get(key);
  if (f && f.count >= LOCK_AFTER && f.until > Date.now()) throw new HttpError(429, "Too many wrong PINs. Try again in 15 minutes or ask your manager.", "pin_locked");
  const u = (await tx.query(
    `select u.id, u.name, u.role, u.staff_code from users u
      where u.tenant_id = $1 and u.pin_lookup = $2 and u.is_active and u.counter_outlet_id is null and u.kitchen_outlet_id is null
        and (u.role = 'owner' or exists (select 1 from user_outlets uo where uo.user_id = u.id and uo.outlet_id = $3))`,
    [auth.tenantId, pinLookup(auth.tenantId!, pin), outletId],
  )).rows[0];
  if (!u) {
    const fresh = !f || f.until < Date.now();
    clockFailures.set(key, { count: fresh ? 1 : f!.count + 1, until: Date.now() + LOCK_MS });
    throw new HttpError(422, "That PIN doesn't match anyone working at this outlet.", "wrong_pin");
  }
  clockFailures.delete(key);
  return u as { id: string; name: string; role: string; staff_code: string | null };
}

const clockBase = z.object({ outletId: uuid, pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits") });

/** The counter's clock: the outlet is the counter's own, or one the signed-in manager works at. */
function clockOutlet(req: Request, outletId: string) {
  const auth = req.auth!;
  if (auth.sessionOutletId && auth.sessionOutletId !== outletId) throw forbidden("This counter is set up for another outlet");
  assertOutlet(auth, outletId);
}

/** What a person sees after typing their PIN: whether they're clocked in, this week's shifts and their leave. */
async function personView(tx: Tx, person: { id: string; name: string; role: string }, outletId: string) {
  const tz = (await tx.query("select timezone from outlets where id = $1", [outletId])).rows[0].timezone as string;
  const today = (await tx.query<{ d: string }>("select (now() at time zone $1)::date::text as d", [tz])).rows[0].d;
  const open = (await tx.query(
    "select e.id, e.clock_in, e.outlet_id, o.name as outlet from time_entries e join outlets o on o.id = e.outlet_id where e.user_id = $1 and e.clock_out is null",
    [person.id],
  )).rows[0] ?? null;
  const week = (await tx.query(
    `select s.day::text as day, to_char(s.starts, 'HH24:MI') as starts, to_char(s.ends, 'HH24:MI') as ends, s.note, o.name as outlet
       from shifts s join outlets o on o.id = s.outlet_id
      where s.user_id = $1 and s.day between $2::date and $2::date + 6 order by s.day, s.starts`,
    [person.id, today],
  )).rows;
  const leave = (await tx.query(
    `select id, kind, from_day::text as from_day, to_day::text as to_day, half_day, status, decision_note
       from leave_requests where user_id = $1 and to_day >= $2::date - 30 order by from_day desc limit 10`,
    [person.id, today],
  )).rows;
  const hoursToday = (await tx.query<{ h: string }>(
    `select coalesce(sum(extract(epoch from (coalesce(clock_out, now()) - clock_in)) / 3600), 0) as h
       from time_entries where user_id = $1 and (clock_in at time zone $2)::date = $3::date`,
    [person.id, tz, today],
  )).rows[0].h;
  return { person: { id: person.id, name: person.name, role: person.role }, today, open, week, leave, hoursToday: round2(Number(hoursToday)) };
}

staffRouter.post("/clock/identify", requirePermission("staff.clock"), async (req, res) => {
  const input = clockBase.parse(req.body);
  clockOutlet(req, input.outletId);
  const auth = req.auth!;
  const view = await withContext(auth.db, async (tx) => personView(tx, await identify(req, tx, input.outletId, input.pin), input.outletId));
  res.json(view);
});

staffRouter.post("/clock", requirePermission("staff.clock"), async (req, res) => {
  const input = clockBase.extend({ action: z.enum(["in", "out"]) }).parse(req.body);
  clockOutlet(req, input.outletId);
  const auth = req.auth!;
  const view = await withContext(auth.db, async (tx) => {
    const p = await identify(req, tx, input.outletId, input.pin);
    await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`clock:${p.id}`]);
    const open = (await tx.query("select id, outlet_id, clock_in from time_entries where user_id = $1 and clock_out is null", [p.id])).rows[0];
    if (input.action === "in") {
      if (open) throw conflict(open.outlet_id === input.outletId ? "You're already clocked in." : "You're still clocked in at another outlet. Clock out there first, or ask your manager.");
      const e = (await tx.query(
        "insert into time_entries (tenant_id, outlet_id, user_id, clock_in, source) values ($1,$2,$3, now(), 'pin') returning id",
        [auth.tenantId, input.outletId, p.id],
      )).rows[0];
      await audit(tx, req, { action: "staff.clock_in", entity: "time_entry", entityId: e.id, outletId: input.outletId, meta: { person: p.name } });
    } else {
      if (!open) throw conflict("You're not clocked in.");
      if (open.outlet_id !== input.outletId) throw conflict("You clocked in at another outlet. Clock out there, or ask your manager.");
      // A clock-out more than 24 hours later can't be right: the manager fixes it in Attendance.
      if (Date.now() - new Date(open.clock_in).getTime() > 24 * 3600 * 1000) throw conflict("This clock-in is more than 24 hours old. Ask your manager to correct it.");
      await tx.query("update time_entries set clock_out = now() where id = $1", [open.id]);
      await audit(tx, req, { action: "staff.clock_out", entity: "time_entry", entityId: open.id, outletId: input.outletId, meta: { person: p.name } });
    }
    return personView(tx, p, input.outletId);
  });
  res.json(view);
});

const leaveInput = z.object({
  kind: z.enum(["casual", "sick", "earned", "unpaid"]),
  fromDay: day,
  toDay: day,
  halfDay: z.boolean().default(false),
  reason: z.string().trim().max(300).optional(),
}).refine((l) => l.fromDay <= l.toDay, "The last day can't be before the first").refine((l) => !l.halfDay || l.fromDay === l.toDay, "A half day is a single day")
  .refine((l) => (Date.parse(l.toDay) - Date.parse(l.fromDay)) / 86400000 <= 60, "Ask for at most 60 days at once");

async function createLeave(tx: Tx, req: Request, userId: string, l: z.infer<typeof leaveInput>, approvedBy?: string) {
  const overlap = (await tx.query(
    "select 1 from leave_requests where user_id = $1 and status in ('pending', 'approved') and from_day <= $3::date and to_day >= $2::date",
    [userId, l.fromDay, l.toDay],
  )).rows[0];
  if (overlap) throw conflict("There is already leave asked for or approved on those days.");
  const r = (await tx.query(
    `insert into leave_requests (tenant_id, user_id, kind, from_day, to_day, half_day, reason, status, decided_by, decided_at, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9, case when $9::uuid is null then null else now() end, $10) returning *`,
    [req.auth!.tenantId, userId, l.kind, l.fromDay, l.toDay, l.halfDay, l.reason || null, approvedBy ? "approved" : "pending", approvedBy ?? null, req.auth!.id],
  )).rows[0];
  await audit(tx, req, { action: "staff.leave_request", entity: "leave_request", entityId: r.id, meta: { userId, kind: l.kind, from: l.fromDay, to: l.toDay, approved: !!approvedBy } });
  return r;
}

staffRouter.post("/clock/leave", requirePermission("staff.clock"), async (req, res) => {
  const base = clockBase.parse(req.body);
  const l = leaveInput.parse(req.body);
  clockOutlet(req, base.outletId);
  const auth = req.auth!;
  const view = await withContext(auth.db, async (tx) => {
    const p = await identify(req, tx, base.outletId, base.pin);
    await createLeave(tx, req, p.id, l);
    return personView(tx, p, base.outletId);
  });
  res.status(201).json(view);
});

staffRouter.post("/clock/leave/:id/cancel", requirePermission("staff.clock"), async (req, res) => {
  const id = uuid.parse(req.params.id);
  const base = clockBase.parse(req.body);
  clockOutlet(req, base.outletId);
  const auth = req.auth!;
  const view = await withContext(auth.db, async (tx) => {
    const p = await identify(req, tx, base.outletId, base.pin);
    const r = (await tx.query("update leave_requests set status = 'cancelled' where id = $1 and user_id = $2 and status = 'pending' returning id", [id, p.id])).rows[0];
    if (!r) throw conflict("Only your own leave that is still waiting can be cancelled.");
    await audit(tx, req, { action: "staff.leave_cancel", entity: "leave_request", entityId: id, meta: { person: p.name } });
    return personView(tx, p, base.outletId);
  });
  res.json(view);
});

// Managers -------------------------------------------------------------------------------------

const manage = requirePermission("staff.manage");

/** A person the manager may act on: active staff at one of the manager's outlets. */
async function assertPerson(tx: Tx, req: Request, userId: string, outletId?: string) {
  const auth = req.auth!;
  const u = (await tx.query(
    `select u.id, u.name, u.role, coalesce((select array_agg(outlet_id) from user_outlets where user_id = u.id), '{}') as outlet_ids
       from users u where u.id = $1 and u.tenant_id = $2 and u.counter_outlet_id is null and u.kitchen_outlet_id is null`,
    [userId, auth.tenantId],
  )).rows[0];
  if (!u) throw notFound("Staff member not found");
  if (u.role === "owner" && auth.role !== "owner") throw forbidden();
  const theirs: string[] = u.outlet_ids;
  if (outletId && !theirs.includes(outletId) && u.role !== "owner") throw badRequest(`${u.name} doesn't work at this outlet`);
  if (auth.role !== "owner" && !theirs.some((o) => auth.outletIds.includes(o))) throw forbidden("They don't work at your outlets");
  return u as { id: string; name: string; role: string; outlet_ids: string[] };
}

staffRouter.get("/people", manage, async (req, res) => {
  const { outletId } = z.object({ outletId: uuid }).parse(req.query);
  const auth = req.auth!;
  assertOutlet(auth, outletId);
  const data = await withContext(auth.db, async (tx) => {
    const people = await outletPeople(tx, outletId);
    const open = (await tx.query("select user_id, clock_in, outlet_id from time_entries where clock_out is null and user_id = any($1::uuid[])", [people.map((p) => p.id)])).rows;
    return people.map((p) => ({ ...p, hourly_rate: p.hourly_rate === null ? null : Number(p.hourly_rate), clockedIn: open.find((o) => o.user_id === p.id) ?? null }));
  });
  res.json({ people: data });
});

staffRouter.put("/people/:id/rate", manage, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { hourlyRate } = z.object({ hourlyRate: z.number().min(0).max(100_000).nullable() }).parse(req.body);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const p = await assertPerson(tx, req, id);
    await tx.query("update users set hourly_rate = $2 where id = $1", [id, hourlyRate]);
    await audit(tx, req, { action: "staff.rate", entity: "user", entityId: id, meta: { person: p.name, hourlyRate } });
  });
  res.json({ hourlyRate });
});

// Roster

const shiftInput = z.object({ id: uuid.optional(), outletId: uuid, userId: uuid, day, starts: time, ends: time, note: z.string().trim().max(100).optional() })
  .refine((s) => s.starts !== s.ends, "A shift needs a start and an end");

/** Minutes [start, end) of a shift on its day; one ending at or before its start runs past midnight. */
const span = (starts: string, ends: string) => {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const a = m(starts);
  let b = m(ends);
  if (b <= a) b += 24 * 60;
  return [a, b] as const;
};

staffRouter.get("/roster", manage, async (req, res) => {
  const q = z.object({ outletId: uuid, week: day }).parse(req.query);
  const auth = req.auth!;
  assertOutlet(auth, q.outletId);
  const data = await withContext(auth.db, async (tx) => {
    const people = await outletPeople(tx, q.outletId);
    const shifts = (await tx.query(
      `select s.id, s.user_id, s.day::text as day, to_char(s.starts, 'HH24:MI') as starts, to_char(s.ends, 'HH24:MI') as ends, s.note
         from shifts s where s.outlet_id = $1 and s.day between $2::date and $2::date + 6 order by s.day, s.starts`,
      [q.outletId, q.week],
    )).rows;
    const leave = (await tx.query(
      `select l.id, l.user_id, l.kind, l.from_day::text as from_day, l.to_day::text as to_day, l.half_day, l.status
         from leave_requests l where l.user_id = any($1::uuid[]) and l.status in ('approved', 'pending')
          and l.from_day <= $2::date + 6 and l.to_day >= $2::date`,
      [people.map((p) => p.id), q.week],
    )).rows;
    return { people: people.map((p) => ({ id: p.id, name: p.name, role: p.role })), shifts, leave };
  });
  res.json(data);
});

staffRouter.put("/roster/shift", manage, async (req, res) => {
  const s = shiftInput.parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, s.outletId);
  const shift = await withContext(auth.db, async (tx) => {
    const p = await assertPerson(tx, req, s.userId, s.outletId);
    const onLeave = (await tx.query(
      "select kind from leave_requests where user_id = $1 and status = 'approved' and not half_day and $2::date between from_day and to_day", [s.userId, s.day],
    )).rows[0];
    if (onLeave) throw conflict(`${p.name} is on approved leave that day.`);
    // No overlapping shifts for one person (at any outlet), counting shifts that run past midnight.
    const [a, b] = span(s.starts, s.ends);
    const others = (await tx.query(
      `select s.day::text as day, to_char(s.starts, 'HH24:MI') as starts, to_char(s.ends, 'HH24:MI') as ends from shifts s
        where s.user_id = $1 and s.day between $2::date - 1 and $2::date + 1 and ($3::uuid is null or s.id <> $3)`,
      [s.userId, s.day, s.id ?? null],
    )).rows;
    for (const o of others) {
      const shiftDays = (Date.parse(o.day) - Date.parse(s.day)) / 86400000;
      const [c, d] = span(o.starts, o.ends);
      if (a < d + shiftDays * 1440 && c + shiftDays * 1440 < b) throw conflict(`${p.name} already has a shift then (${o.day} ${o.starts}–${o.ends}).`);
    }
    const row = s.id
      ? (await tx.query(
          `update shifts set user_id = $2, day = $3, starts = $4, ends = $5, note = $6 where id = $1 and outlet_id = $7
           returning id, user_id, day::text as day, to_char(starts, 'HH24:MI') as starts, to_char(ends, 'HH24:MI') as ends, note`,
          [s.id, s.userId, s.day, s.starts, s.ends, s.note || null, s.outletId],
        )).rows[0]
      : (await tx.query(
          `insert into shifts (tenant_id, outlet_id, user_id, day, starts, ends, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)
           returning id, user_id, day::text as day, to_char(starts, 'HH24:MI') as starts, to_char(ends, 'HH24:MI') as ends, note`,
          [auth.tenantId, s.outletId, s.userId, s.day, s.starts, s.ends, s.note || null, auth.id],
        )).rows[0];
    if (!row) throw notFound("Shift not found");
    return row;
  });
  res.json({ shift });
});

staffRouter.delete("/roster/shift/:id", manage, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const r = (await tx.query("delete from shifts where id = $1 returning outlet_id", [id])).rows[0];
    if (!r) throw notFound("Shift not found");
    assertOutlet(auth, r.outlet_id);
  });
  res.json({ ok: true });
});

/** Copies a week's shifts to another week. Shifts that would clash, or fall on approved leave, are skipped and listed. */
staffRouter.post("/roster/copy", manage, async (req, res) => {
  const input = z.object({ outletId: uuid, fromWeek: day, toWeek: day }).parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const result = await withContext(auth.db, async (tx) => {
    const src = (await tx.query(
      `select s.user_id, u.name, (s.day + ($3::date - $2::date))::text as day, to_char(s.starts, 'HH24:MI') as starts, to_char(s.ends, 'HH24:MI') as ends, s.note
         from shifts s join users u on u.id = s.user_id
        where s.outlet_id = $1 and s.day between $2::date and $2::date + 6 and u.is_active order by s.day, s.starts`,
      [input.outletId, input.fromWeek, input.toWeek],
    )).rows;
    let copied = 0;
    const skipped: string[] = [];
    for (const s of src) {
      const clash = (await tx.query(
        `select 1 from shifts where user_id = $1 and day = $2::date
          union all select 1 from leave_requests where user_id = $1 and status = 'approved' and not half_day and $2::date between from_day and to_day`,
        [s.user_id, s.day],
      )).rows[0];
      if (clash) { skipped.push(`${s.name} ${s.day}`); continue; }
      await tx.query("insert into shifts (tenant_id, outlet_id, user_id, day, starts, ends, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)",
        [auth.tenantId, input.outletId, s.user_id, s.day, s.starts, s.ends, s.note, auth.id]);
      copied++;
    }
    await audit(tx, req, { action: "staff.roster_copy", entity: "outlet", entityId: input.outletId, outletId: input.outletId, meta: { from: input.fromWeek, to: input.toWeek, copied, skipped: skipped.length } });
    return { copied, skipped };
  });
  res.json(result);
});

// Attendance

/** Time entries with hours, the matching roster shift, and lateness (more than 10 minutes after the shift start). */
staffRouter.get("/attendance", manage, async (req, res) => {
  const q = range.parse(req.query);
  const auth = req.auth!;
  const ids = outletsFor(auth, q.outletId);
  const data = await withContext(auth.db, async (tx) => {
    const entries = (await tx.query(
      `select e.id, e.user_id, u.name, u.role, e.outlet_id, o.name as outlet, e.clock_in, e.clock_out, e.source, e.note, e.edited_at, ed.name as edited_by,
              (e.clock_in at time zone o.timezone)::date::text as day,
              round((extract(epoch from (coalesce(e.clock_out, now()) - e.clock_in)) / 3600)::numeric, 2) as hours,
              (select to_char(s.starts, 'HH24:MI') from shifts s where s.user_id = e.user_id and s.outlet_id = e.outlet_id
                  and s.day = (e.clock_in at time zone o.timezone)::date order by s.starts limit 1) as shift_starts,
              (select round(extract(epoch from ((e.clock_in at time zone o.timezone) - (s.day + s.starts))) / 60)
                 from shifts s where s.user_id = e.user_id and s.outlet_id = e.outlet_id
                  and s.day = (e.clock_in at time zone o.timezone)::date order by s.starts limit 1)::int as late_minutes
         from time_entries e join users u on u.id = e.user_id join outlets o on o.id = e.outlet_id left join users ed on ed.id = e.edited_by
        where e.outlet_id = any($1::uuid[]) and (e.clock_in at time zone o.timezone)::date between $2::date and $3::date
        order by e.clock_in desc limit 1000`,
      [ids, q.from, q.to],
    )).rows.map((e) => ({ ...e, hours: Number(e.hours), late: e.late_minutes !== null && e.late_minutes > 10, missingClockOut: !e.clock_out && Date.now() - new Date(e.clock_in).getTime() > 16 * 3600 * 1000 }));
    // Rostered but never clocked in (shifts that have ended).
    const noShows = (await tx.query(
      `select s.id, s.user_id, u.name, s.day::text as day, to_char(s.starts, 'HH24:MI') as starts, to_char(s.ends, 'HH24:MI') as ends, o.name as outlet
         from shifts s join users u on u.id = s.user_id join outlets o on o.id = s.outlet_id
        where s.outlet_id = any($1::uuid[]) and s.day between $2::date and $3::date and s.day < (now() at time zone o.timezone)::date
          and not exists (select 1 from time_entries e where e.user_id = s.user_id and (e.clock_in at time zone o.timezone)::date = s.day)
          and not exists (select 1 from leave_requests l where l.user_id = s.user_id and l.status = 'approved' and s.day between l.from_day and l.to_day)
        order by s.day desc, u.name limit 200`,
      [ids, q.from, q.to],
    )).rows;
    const settings = await loadSettings(tx, auth.tenantId!);
    const totals = splitOvertime(await workedDays(tx, ids, q.from, q.to), settings.overtimeAfterHours);
    const byPerson = [...totals.entries()].map(([userId, t]) => ({ userId, name: entries.find((e) => e.user_id === userId)?.name ?? "", ...t,
      late: entries.filter((e) => e.user_id === userId && e.late).length })).sort((a, b) => b.hours - a.hours);
    return { entries, noShows, byPerson, overtimeAfterHours: settings.overtimeAfterHours };
  });
  res.json(data);
});

const entryInput = z.object({ clockIn: z.string().datetime({ offset: true }), clockOut: z.string().datetime({ offset: true }).nullable(), note: z.string().trim().min(3, "Say why, e.g. forgot to clock out").max(200) })
  .refine((e) => !e.clockOut || Date.parse(e.clockOut) > Date.parse(e.clockIn), "Clock-out must be after clock-in")
  .refine((e) => !e.clockOut || Date.parse(e.clockOut) - Date.parse(e.clockIn) <= 24 * 3600 * 1000, "A shift can't be longer than 24 hours")
  .refine((e) => Date.parse(e.clockIn) <= Date.now() + 60_000 && (!e.clockOut || Date.parse(e.clockOut) <= Date.now() + 60_000), "Times can't be in the future");

/** Manual entry (a missed clock-in). Overlapping entries for the same person are refused. */
staffRouter.post("/attendance", manage, async (req, res) => {
  const input = entryInput.and(z.object({ userId: uuid, outletId: uuid })).parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const entry = await withContext(auth.db, async (tx) => {
    const p = await assertPerson(tx, req, input.userId, input.outletId);
    await assertNoOverlap(tx, input.userId, input.clockIn, input.clockOut, null);
    const e = (await tx.query(
      `insert into time_entries (tenant_id, outlet_id, user_id, clock_in, clock_out, source, note, edited_by, edited_at)
       values ($1,$2,$3,$4,$5,'manual',$6,$7, now()) returning id`,
      [auth.tenantId, input.outletId, input.userId, input.clockIn, input.clockOut, input.note, auth.id],
    )).rows[0];
    await audit(tx, req, { action: "staff.time_add", entity: "time_entry", entityId: e.id, outletId: input.outletId, meta: { person: p.name, clockIn: input.clockIn, clockOut: input.clockOut, note: input.note } });
    return e;
  });
  res.status(201).json({ entry });
});

async function assertNoOverlap(tx: Tx, userId: string, clockIn: string, clockOut: string | null, exceptId: string | null) {
  const clash = (await tx.query(
    `select 1 from time_entries where user_id = $1 and ($4::uuid is null or id <> $4)
        and tstzrange(clock_in, coalesce(clock_out, 'infinity')) && tstzrange($2::timestamptz, coalesce($3::timestamptz, 'infinity'))`,
    [userId, clockIn, clockOut, exceptId],
  )).rows[0];
  if (clash) throw conflict("That overlaps another time entry for this person.");
}

/** Corrects an entry (e.g. a forgotten clock-out). The note and the old times go to the activity log. */
staffRouter.patch("/attendance/:id", manage, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const input = entryInput.parse(req.body);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const e = (await tx.query("select * from time_entries where id = $1 for update", [id])).rows[0];
    if (!e) throw notFound("Time entry not found");
    assertOutlet(auth, e.outlet_id);
    await assertPerson(tx, req, e.user_id);
    await assertNoOverlap(tx, e.user_id, input.clockIn, input.clockOut, id);
    await tx.query("update time_entries set clock_in = $2, clock_out = $3, note = $4, edited_by = $5, edited_at = now() where id = $1",
      [id, input.clockIn, input.clockOut, input.note, auth.id]);
    await audit(tx, req, { action: "staff.time_edit", entity: "time_entry", entityId: id, outletId: e.outlet_id,
      meta: { before: { clockIn: e.clock_in, clockOut: e.clock_out }, after: { clockIn: input.clockIn, clockOut: input.clockOut }, note: input.note } });
  });
  res.json({ ok: true });
});

// Leave

staffRouter.get("/leave", manage, async (req, res) => {
  const q = z.object({ outletId: uuid.optional(), status: z.enum(["pending", "all"]).default("all") }).parse(req.query);
  const auth = req.auth!;
  const ids = outletsFor(auth, q.outletId);
  const rows = await withContext(auth.db, async (tx) =>
    (await tx.query(
      `select l.id, l.user_id, u.name, u.role, l.kind, l.from_day::text as from_day, l.to_day::text as to_day, l.half_day, l.reason, l.status,
              l.decision_note, l.decided_at, d.name as decided_by, l.created_at,
              case when l.half_day then 0.5 else (l.to_day - l.from_day + 1) end as days,
              (select count(*) from shifts s where s.user_id = l.user_id and s.day between l.from_day and l.to_day)::int as rostered_shifts
         from leave_requests l join users u on u.id = l.user_id left join users d on d.id = l.decided_by
        where exists (select 1 from user_outlets uo where uo.user_id = l.user_id and uo.outlet_id = any($1::uuid[]))
          and ($2 = 'all' or l.status = 'pending')
        order by (l.status = 'pending') desc, l.from_day desc limit 200`,
      [ids, q.status],
    )).rows.map((r) => ({ ...r, days: Number(r.days) })));
  res.json({ leave: rows });
});

/** Leave entered by a manager for someone (approved straight away). */
staffRouter.post("/leave", manage, async (req, res) => {
  const input = z.object({ userId: uuid }).and(leaveInput).parse(req.body);
  const auth = req.auth!;
  const r = await withContext(auth.db, async (tx) => {
    await assertPerson(tx, req, input.userId);
    return createLeave(tx, req, input.userId, input, auth.id);
  });
  res.status(201).json({ leave: r });
});

staffRouter.post("/leave/:id/decide", manage, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const input = z.object({ status: z.enum(["approved", "rejected"]), note: z.string().trim().max(300).optional() }).parse(req.body);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const l = (await tx.query("select * from leave_requests where id = $1 for update", [id])).rows[0];
    if (!l) throw notFound("Leave request not found");
    const p = await assertPerson(tx, req, l.user_id);
    if (l.user_id === auth.id) throw forbidden("Someone else must decide your own leave");
    if (l.status !== "pending") throw conflict("This request was already decided");
    if (input.status === "rejected" && !input.note) throw badRequest("Say why it's turned down");
    await tx.query("update leave_requests set status = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1", [id, input.status, auth.id, input.note || null]);
    await audit(tx, req, { action: `staff.leave_${input.status}`, entity: "leave_request", entityId: id, meta: { person: p.name, note: input.note } });
  });
  res.json({ ok: true });
});

// Tips

async function tipPreview(tx: Tx, tenantId: string, outletId: string, from: string, to: string) {
  const total = Number((await tx.query(
    "select coalesce(sum(tip_total), 0) as t from orders where outlet_id = $1 and status = 'paid' and business_day between $2::date and $3::date",
    [outletId, from, to],
  )).rows[0].t);
  const settings = await loadSettings(tx, tenantId);
  const days = await workedDays(tx, [outletId], from, to);
  const hours = new Map<string, number>();
  for (const d of days) hours.set(d.userId, round2((hours.get(d.userId) ?? 0) + d.hours));
  const people = (await tx.query<{ id: string; name: string; role: string }>("select id, name, role from users where id = any($1::uuid[])", [[...hours.keys()]])).rows;
  const shares = shareTips(total, people.map((p) => ({ userId: p.id, name: p.name, role: p.role, hours: hours.get(p.id)! })), settings.tipWeights);
  const excluded = people.filter((p) => !shares.some((s) => s.userId === p.id)).map((p) => ({ name: p.name, role: p.role, hours: hours.get(p.id)! }));
  return { total: round2(total), weights: settings.tipWeights, shares: shares.sort((a, b) => b.amount - a.amount), excluded };
}

staffRouter.get("/tips/preview", manage, async (req, res) => {
  const q = range.parse(req.query);
  const auth = req.auth!;
  if (!q.outletId) throw badRequest("Pick an outlet: tips are shared per outlet");
  assertOutlet(auth, q.outletId);
  const data = await withContext(auth.db, (tx) => tipPreview(tx, auth.tenantId!, q.outletId!, q.from, q.to));
  res.json(data);
});

/** Locks a period's shares. Periods can't overlap at an outlet. */
staffRouter.post("/tips/finalize", manage, async (req, res) => {
  const q = range.parse(req.body);
  const auth = req.auth!;
  if (!q.outletId) throw badRequest("Pick an outlet");
  assertOutlet(auth, q.outletId);
  const pool = await withContext(auth.db, async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`tips:${q.outletId}`]);
    const clash = (await tx.query("select from_day::text as f, to_day::text as t from tip_pools where outlet_id = $1 and from_day <= $3::date and to_day >= $2::date",
      [q.outletId, q.from, q.to])).rows[0];
    if (clash) throw conflict(`Tips for ${clash.f} to ${clash.t} are already shared. Pick days after that.`);
    const p = await tipPreview(tx, auth.tenantId!, q.outletId!, q.from, q.to);
    if (p.total <= 0) throw badRequest("There are no tips to share in those days");
    if (!p.shares.length) throw badRequest("Nobody who shares in tips clocked any hours in those days");
    const row = (await tx.query(
      "insert into tip_pools (tenant_id, outlet_id, from_day, to_day, total, weights, finalized_by) values ($1,$2,$3,$4,$5,$6,$7) returning id",
      [auth.tenantId, q.outletId, q.from, q.to, p.total, JSON.stringify(p.weights), auth.id],
    )).rows[0];
    for (const s of p.shares) {
      await tx.query("insert into tip_pool_shares (pool_id, tenant_id, user_id, role, hours, weight, amount) values ($1,$2,$3,$4,$5,$6,$7)",
        [row.id, auth.tenantId, s.userId, s.role, s.hours, s.weight, s.amount]);
    }
    await audit(tx, req, { action: "staff.tips_finalize", entity: "tip_pool", entityId: row.id, outletId: q.outletId, meta: { from: q.from, to: q.to, total: p.total, people: p.shares.length } });
    return { id: row.id, ...p };
  });
  res.status(201).json({ pool });
});

staffRouter.get("/tips/pools", manage, async (req, res) => {
  const { outletId } = z.object({ outletId: uuid }).parse(req.query);
  const auth = req.auth!;
  assertOutlet(auth, outletId);
  const pools = await withContext(auth.db, async (tx) =>
    (await tx.query(
      `select p.id, p.from_day::text as from_day, p.to_day::text as to_day, p.total, p.created_at, u.name as finalized_by,
              coalesce((select json_agg(json_build_object('name', su.name, 'role', s.role, 'hours', s.hours, 'amount', s.amount) order by s.amount desc)
                          from tip_pool_shares s join users su on su.id = s.user_id where s.pool_id = p.id), '[]') as shares
         from tip_pools p left join users u on u.id = p.finalized_by where p.outlet_id = $1 order by p.from_day desc limit 50`,
      [outletId],
    )).rows);
  res.json({ pools });
});

/** Undoes a finalised period (e.g. hours were corrected afterwards). Audited. */
staffRouter.delete("/tips/pools/:id", manage, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const p = (await tx.query("delete from tip_pools where id = $1 returning outlet_id, from_day::text as f, to_day::text as t, total", [id])).rows[0];
    if (!p) throw notFound("Tip period not found");
    assertOutlet(auth, p.outlet_id);
    await audit(tx, req, { action: "staff.tips_undo", entity: "tip_pool", entityId: id, outletId: p.outlet_id, meta: { from: p.f, to: p.t, total: p.total } });
  });
  res.json({ ok: true });
});

// Performance

/**
 * Per person for a period: orders they took (as waiter, or created at the counter) and their sales, average bill,
 * dishes they voided after the kitchen had them, discounts they gave (paid orders whose final discount they set, and
 * its amount), orders they cancelled, hours worked, sales per hour, and the guests' service rating for their tables.
 */
staffRouter.get("/performance", manage, async (req, res) => {
  const q = range.parse(req.query);
  const auth = req.auth!;
  const ids = outletsFor(auth, q.outletId);
  const rows = await withContext(auth.db, async (tx) => {
    const r = (await tx.query(
      `with people as (
         select distinct u.id, u.name, u.role from users u join user_outlets uo on uo.user_id = u.id
          where uo.outlet_id = any($1::uuid[]) and u.counter_outlet_id is null and u.kitchen_outlet_id is null and u.role <> 'kitchen'),
       sales as (
         select coalesce(o.waiter_id, o.created_by) as uid, count(*)::int as orders, sum(o.total) as sales
           from orders o where o.outlet_id = any($1::uuid[]) and o.status = 'paid' and o.business_day between $2::date and $3::date group by 1),
       voids as (
         select oi.voided_by as uid, count(*)::int as n, sum(oi.qty * oi.unit_price) as value
           from order_items oi join orders o on o.id = oi.order_id
          where o.outlet_id = any($1::uuid[]) and o.business_day between $2::date and $3::date and oi.status = 'void' and oi.kot_id is not null group by 1),
       -- Discounts: paid orders in the period with a discount, credited to whoever set the final discount.
       disc as (
         select uid, count(*)::int as n, sum(discount) as amount from (
           select distinct on (o.id) a.actor_user_id as uid, o.id, o.discount
             from audit_logs a join orders o on o.id::text = a.entity_id
            where a.action = 'order.discount' and o.outlet_id = any($1::uuid[]) and o.status = 'paid' and o.discount > 0
              and o.business_day between $2::date and $3::date
            order by o.id, a.created_at desc) d
          group by uid),
       -- Cancellations: cancelled orders in the period, credited to whoever cancelled them.
       canc as (
         select a.actor_user_id as uid, count(distinct o.id)::int as n
           from audit_logs a join orders o on o.id::text = a.entity_id
          where a.action = 'order.cancel' and o.outlet_id = any($1::uuid[]) and o.status = 'cancelled' and o.business_day between $2::date and $3::date
          group by 1),
       fb as (
         select f.waiter_id as uid, avg(f.service) as service, count(*)::int as ratings
           from feedback f join outlets ot on ot.id = f.outlet_id
          where f.outlet_id = any($1::uuid[]) and (f.created_at at time zone ot.timezone)::date between $2::date and $3::date group by 1)
       select p.id, p.name, p.role, coalesce(s.orders, 0) as orders, coalesce(s.sales, 0) as sales, coalesce(d.amount, 0) as discount_amount,
              coalesce(v.n, 0) as voids, coalesce(v.value, 0) as void_value, coalesce(d.n, 0) as discounts, coalesce(c.n, 0) as cancels,
              f.service, coalesce(f.ratings, 0) as ratings
         from people p left join sales s on s.uid = p.id left join voids v on v.uid = p.id left join disc d on d.uid = p.id
         left join canc c on c.uid = p.id left join fb f on f.uid = p.id`,
      [ids, q.from, q.to],
    )).rows;
    const worked = splitOvertime(await workedDays(tx, ids, q.from, q.to), 24);
    return r.map((x) => {
      const hours = worked.get(x.id)?.hours ?? 0;
      const sales = Number(x.sales);
      return {
        id: x.id, name: x.name, role: x.role, orders: x.orders, sales, avgBill: x.orders ? round2(sales / x.orders) : 0,
        voids: x.voids, voidValue: Number(x.void_value), discounts: x.discounts, discountAmount: Number(x.discount_amount), cancels: x.cancels,
        hours, salesPerHour: hours ? round2(sales / hours) : null, service: x.service === null ? null : round2(Number(x.service)), ratings: x.ratings,
      };
    }).filter((x) => x.orders || x.hours || x.voids || x.discounts || x.cancels).sort((a, b) => b.sales - a.sales);
  });
  res.json({ people: rows });
});

// Payroll

async function payrollRows(tx: Tx, tenantId: string, ids: string[], from: string, to: string) {
  const settings = await loadSettings(tx, tenantId);
  const worked = splitOvertime(await workedDays(tx, ids, from, to), settings.overtimeAfterHours);
  const people = (await tx.query<{ id: string; name: string; role: string; staff_code: string | null; hourly_rate: string | null }>(
    `select distinct u.id, u.name, u.role, u.staff_code, u.hourly_rate from users u join user_outlets uo on uo.user_id = u.id
      where uo.outlet_id = any($1::uuid[]) and u.counter_outlet_id is null and u.kitchen_outlet_id is null and u.role <> 'owner' order by u.name`,
    [ids],
  )).rows;
  const tips = new Map((await tx.query<{ user_id: string; amount: string }>(
    `select s.user_id, sum(s.amount) as amount from tip_pool_shares s join tip_pools p on p.id = s.pool_id
      where p.outlet_id = any($1::uuid[]) and p.from_day >= $2::date and p.to_day <= $3::date group by 1`,
    [ids, from, to],
  )).rows.map((r) => [r.user_id, Number(r.amount)]));
  const leave = await leaveDays(tx, people.map((p) => p.id), from, to);
  return {
    settings,
    rows: people.map((p) => {
      const w = worked.get(p.id) ?? { days: 0, hours: 0, regular: 0, overtime: 0 };
      const rate = p.hourly_rate === null ? null : Number(p.hourly_rate);
      const regularPay = rate === null ? null : round2(w.regular * rate);
      const overtimePay = rate === null ? null : round2(w.overtime * rate * settings.overtimeMultiplier);
      const t = round2(tips.get(p.id) ?? 0);
      const l = leave.get(p.id) ?? { paid: 0, unpaid: 0 };
      return {
        userId: p.id, name: p.name, role: p.role, staffCode: p.staff_code, daysWorked: w.days, hours: w.hours, regularHours: w.regular, overtimeHours: w.overtime,
        hourlyRate: rate, regularPay, overtimePay, tips: t, paidLeaveDays: l.paid, unpaidLeaveDays: l.unpaid,
        total: rate === null ? null : round2((regularPay ?? 0) + (overtimePay ?? 0) + t),
      };
    }).filter((r) => r.hours || r.tips || r.paidLeaveDays || r.unpaidLeaveDays),
  };
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Spreadsheet formula injection: a cell starting with = + - @ is shown as text.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Hours, overtime, tips and leave per person for a period; ?format=csv downloads a spreadsheet. */
staffRouter.get("/payroll", manage, async (req, res) => {
  const q = range.and(z.object({ format: z.enum(["json", "csv"]).default("json") })).parse(req.query);
  const auth = req.auth!;
  const ids = outletsFor(auth, q.outletId);
  const data = await withContext(auth.db, (tx) => payrollRows(tx, auth.tenantId!, ids, q.from, q.to));
  if (q.format === "csv") {
    const head = ["Name", "Role", "Staff ID", "Days worked", "Hours", "Regular hours", `Overtime hours (after ${data.settings.overtimeAfterHours}h/day)`, "Hourly rate",
      "Regular pay", `Overtime pay (${data.settings.overtimeMultiplier}x)`, "Tips", "Paid leave days", "Unpaid leave days", "Total"];
    const lines = [head, ...data.rows.map((r) => [r.name, r.role, r.staffCode, r.daysWorked, r.hours, r.regularHours, r.overtimeHours, r.hourlyRate,
      r.regularPay, r.overtimePay, r.tips, r.paidLeaveDays, r.unpaidLeaveDays, r.total])].map((l) => l.map(csvCell).join(","));
    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="payroll ${q.from} to ${q.to}.csv"`);
    return res.send("﻿" + lines.join("\r\n") + "\r\n");
  }
  res.json({ ...data, from: q.from, to: q.to });
});

// Settings

staffRouter.get("/settings", manage, async (req, res) => {
  const auth = req.auth!;
  res.json(await withContext(auth.db, (tx) => loadSettings(tx, auth.tenantId!)));
});

staffRouter.put("/settings", requirePermission("staff.manage", "settings.manage"), async (req, res) => {
  const input = z.object({
    overtimeAfterHours: z.number().min(1).max(24),
    overtimeMultiplier: z.number().min(1).max(5),
    tipWeights: z.object({ waiter: z.number().min(0).max(5), cashier: z.number().min(0).max(5), kitchen: z.number().min(0).max(5), manager: z.number().min(0).max(5) }),
  }).parse(req.body);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    await tx.query(
      `insert into staff_settings (tenant_id, overtime_after_hours, overtime_multiplier, tip_weights, updated_at) values ($1,$2,$3,$4, now())
       on conflict (tenant_id) do update set overtime_after_hours = $2, overtime_multiplier = $3, tip_weights = $4, updated_at = now()`,
      [auth.tenantId, input.overtimeAfterHours, input.overtimeMultiplier, JSON.stringify(input.tipWeights)],
    );
    await audit(tx, req, { action: "staff.settings", entity: "tenant", entityId: auth.tenantId!, meta: input });
  });
  res.json(input);
});

