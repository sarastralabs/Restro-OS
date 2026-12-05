// Thermal printers per outlet, the print queue, and the desktop print agent.
//
// /printers         owner/manager (printers.manage): set up printers, test print.
// /print/...        staff: reprint a KOT or bill, see and retry failed prints.
// /print/agent/...  the desktop app's print agent, signed in with its device token (x-device-token), not a user.
import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import type { Permission } from "@ros/shared";
import { withContext, withoutContext } from "../db.ts";
import { assertOutlet, can, requireAuth, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { deviceFromToken, type DeviceInfo } from "../lib/devices.ts";
import { badRequest, conflict, forbidden, notFound, unauthorized } from "../lib/http.ts";
import { getOrderDetail } from "../lib/orders.ts";
import { hasBillPrinter, queueBill, queueKot, queueTest, type Printer } from "../lib/printing.ts";
import { publish } from "../realtime.ts";

export const printersRouter = Router();
export const printRouter = Router();
/** Mounted at /print/agent, ahead of /print: signed in with the device token, not a user session. */
export const printAgentRouter = Router();
printersRouter.use(requireAuth, requireTenantUser);
printRouter.use(requireAuth, requireTenantUser);

function requireAny(...perms: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) throw unauthorized();
    if (!perms.some((p) => can(req.auth!, p))) throw forbidden();
    next();
  };
}

const outletQuery = z.object({ outletId: z.string().uuid() });
const station = z.string().regex(/^[a-z][a-z_]{1,20}$/, "Stations are lower-case words, e.g. kitchen, tandoor, bar");

const printerInput = z.object({
  name: z.string().trim().min(1).max(60),
  connection: z.enum(["network", "system"]),
  host: z.string().trim().regex(/^[A-Za-z0-9.-]{1,253}$/, "Enter the printer's IP address, e.g. 192.168.1.50").optional().nullable(),
  port: z.number().int().min(1).max(65535).default(9100),
  systemName: z.string().trim().min(1).max(200).optional().nullable(),
  deviceId: z.string().uuid().optional().nullable(),
  paperWidth: z.union([z.literal(58), z.literal(80)]).default(80),
  stations: z.array(station).max(20).default([]),
  printsBills: z.boolean().default(false),
  copies: z.number().int().min(1).max(3).default(1),
  isActive: z.boolean().default(true),
});

/** Checks the connection fields fit together, and that the chosen computer belongs to the outlet. */
async function checkPrinter(tx: any, outletId: string, p: z.infer<typeof printerInput>) {
  if (p.connection === "network" && !p.host) throw badRequest("Enter the printer's IP address");
  if (p.connection === "system") {
    if (!p.deviceId) throw badRequest("Choose the computer the printer is connected to");
    if (!p.systemName) throw badRequest("Choose the printer as it is installed on that computer");
  }
  if (p.deviceId) {
    const d = (await tx.query("select 1 from desktop_devices where id = $1 and outlet_id = $2 and revoked_at is null and activated_at is not null", [p.deviceId, outletId])).rows[0];
    if (!d) throw badRequest("That computer is not set up at this outlet");
  }
  if (!p.stations.length && !p.printsBills) throw badRequest("Choose what this printer prints: KOTs for a station, bills, or both");
}

const PRINTER_COLS = `p.id, p.outlet_id, p.name, p.connection, p.host, p.port, p.system_name, p.device_id, p.paper_width, p.stations,
  p.prints_bills, p.copies, p.is_active, p.created_at, d.label as device_label, d.agent_seen_at as device_seen_at`;

/** The outlet's printers, its desktop computers (with the printers installed on each) and its kitchen stations. */
printersRouter.get("/", requireAny("printers.manage"), async (req, res) => {
  const { outletId } = outletQuery.parse(req.query);
  const auth = req.auth!;
  assertOutlet(auth, outletId);
  const data = await withContext(auth.db, async (tx) => ({
    printers: (await tx.query(`select ${PRINTER_COLS} from printers p left join desktop_devices d on d.id = p.device_id where p.outlet_id = $1 order by p.created_at`, [outletId])).rows,
    computers: (await tx.query(
      `select id, label, agent_seen_at, system_printers from desktop_devices
        where outlet_id = $1 and activated_at is not null and revoked_at is null order by created_at`,
      [outletId],
    )).rows,
    stations: (await tx.query<{ station: string }>(
      "select distinct station from menu_items where tenant_id = (select tenant_id from outlets where id = $1) order by station",
      [outletId],
    )).rows.map((r) => r.station),
  }));
  res.json(data);
});

printersRouter.post("/", requireAny("printers.manage"), async (req, res) => {
  const input = printerInput.extend({ outletId: z.string().uuid() }).parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const printer = await withContext(auth.db, async (tx) => {
    await checkPrinter(tx, input.outletId, input);
    const p = (await tx.query(
      `insert into printers (tenant_id, outlet_id, name, connection, host, port, system_name, device_id, paper_width, stations, prints_bills, copies, is_active)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning *`,
      [auth.tenantId, input.outletId, input.name, input.connection, input.connection === "network" ? input.host : null, input.port,
        input.connection === "system" ? input.systemName : null, input.deviceId ?? null, input.paperWidth, [...new Set(input.stations)],
        input.printsBills, input.copies, input.isActive],
    )).rows[0];
    await audit(tx, req, { action: "printer.create", entity: "printer", entityId: p.id, outletId: input.outletId, meta: { name: p.name, connection: p.connection } });
    return p;
  });
  res.status(201).json({ printer });
});

printersRouter.put("/:id", requireAny("printers.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = printerInput.parse(req.body);
  const auth = req.auth!;
  const printer = await withContext(auth.db, async (tx) => {
    const cur = (await tx.query("select outlet_id from printers where id = $1", [id])).rows[0];
    if (!cur) throw notFound("Printer not found");
    assertOutlet(auth, cur.outlet_id);
    await checkPrinter(tx, cur.outlet_id, input);
    const p = (await tx.query(
      `update printers set name = $2, connection = $3, host = $4, port = $5, system_name = $6, device_id = $7, paper_width = $8,
              stations = $9, prints_bills = $10, copies = $11, is_active = $12 where id = $1 returning *`,
      [id, input.name, input.connection, input.connection === "network" ? input.host : null, input.port,
        input.connection === "system" ? input.systemName : null, input.deviceId ?? null, input.paperWidth, [...new Set(input.stations)],
        input.printsBills, input.copies, input.isActive],
    )).rows[0];
    await audit(tx, req, { action: "printer.update", entity: "printer", entityId: id, outletId: cur.outlet_id, meta: { name: p.name } });
    return p;
  });
  res.json({ printer });
});

printersRouter.delete("/:id", requireAny("printers.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const cur = (await tx.query("delete from printers where id = $1 returning outlet_id, name", [id])).rows[0];
    if (!cur) throw notFound("Printer not found");
    assertOutlet(auth, cur.outlet_id);
    await audit(tx, req, { action: "printer.delete", entity: "printer", entityId: id, outletId: cur.outlet_id, meta: { name: cur.name } });
  });
  res.json({ ok: true });
});

/** Prints a test page. Staff at the counter may test too. */
printersRouter.post("/:id/test", requireAny("printers.manage", "billing.collect"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const jobId = await withContext(auth.db, async (tx) => {
    const p = (await tx.query<Printer>("select * from printers where id = $1", [id])).rows[0];
    if (!p) throw notFound("Printer not found");
    assertOutlet(auth, p.outlet_id);
    return queueTest(tx, p, auth.id);
  });
  res.status(201).json({ jobId });
});

// Staff ----------------------------------------------------------------------------------------

/** What the counter needs: whether bills print on a thermal printer, and prints that failed or are waiting too long. */
printRouter.get("/status", requireAny("orders.take", "billing.collect", "printers.manage"), async (req, res) => {
  const { outletId } = outletQuery.parse(req.query);
  const auth = req.auth!;
  assertOutlet(auth, outletId);
  const data = await withContext(auth.db, async (tx) => ({
    billPrinter: await hasBillPrinter(tx, outletId),
    printers: (await tx.query<{ n: number }>("select count(*)::int as n from printers where outlet_id = $1 and is_active", [outletId])).rows[0].n,
    // Failed in the last 12 hours, or waiting for more than 20 seconds (no computer is printing).
    problems: (await tx.query(
      `select j.id, j.kind, j.title, j.status, j.error, j.attempts, j.created_at, p.name as printer_name
         from print_jobs j join printers p on p.id = j.printer_id
        where j.outlet_id = $1 and j.created_at > now() - interval '12 hours'
          and (j.status = 'failed' or (j.status in ('pending', 'printing') and j.created_at < now() - interval '20 seconds'))
        order by j.created_at desc limit 20`,
      [outletId],
    )).rows,
  }));
  res.json(data);
});

/** Recent print jobs (dashboard). */
printRouter.get("/jobs", requireAny("printers.manage"), async (req, res) => {
  const { outletId } = outletQuery.parse(req.query);
  const auth = req.auth!;
  assertOutlet(auth, outletId);
  const jobs = await withContext(auth.db, async (tx) =>
    (await tx.query(
      `select j.id, j.kind, j.title, j.status, j.error, j.attempts, j.created_at, j.printed_at, p.name as printer_name
         from print_jobs j join printers p on p.id = j.printer_id where j.outlet_id = $1 order by j.created_at desc limit 50`,
      [outletId],
    )).rows);
  res.json({ jobs });
});

/** Sends a failed (or stuck) job to the printer again. Dismiss marks it handled without printing. */
printRouter.post("/jobs/:id/:action", requireAny("orders.take", "billing.collect", "printers.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const action = z.enum(["retry", "dismiss"]).parse(req.params.action);
  const auth = req.auth!;
  const outletId = await withContext(auth.db, async (tx) => {
    const j = (await tx.query("select outlet_id, status from print_jobs where id = $1 for update", [id])).rows[0];
    if (!j) throw notFound("Print job not found");
    assertOutlet(auth, j.outlet_id);
    if (j.status === "done") throw conflict("This was already printed");
    if (action === "retry") {
      await tx.query("update print_jobs set status = 'pending', error = null, claimed_by = null, claimed_at = null, attempts = 0, created_at = now() where id = $1", [id]);
    } else {
      await tx.query("update print_jobs set status = 'done', error = coalesce(error, '') || ' (dismissed)' where id = $1", [id]);
    }
    return j.outlet_id as string;
  });
  publish({ kind: "print", outletId });
  res.json({ ok: true });
});

/** Reprints a KOT on its station's printers, marked REPRINT. */
printRouter.post("/kots/:id", requireAny("orders.take"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const queued = await withContext(auth.db, async (tx) => {
    const k = (await tx.query("select outlet_id, kot_no, order_id from kots where id = $1", [id])).rows[0];
    if (!k) throw notFound("KOT not found");
    assertOutlet(auth, k.outlet_id);
    const n = await queueKot(tx, id, auth.id, { reprint: true });
    if (!n) throw conflict("No printer is set up for this KOT's station");
    await audit(tx, req, { action: "print.kot_reprint", entity: "kot", entityId: id, outletId: k.outlet_id, meta: { kotNo: k.kot_no } });
    return n;
  });
  res.status(201).json({ queued });
});

/** Prints the bill (or the receipt once paid) again, marked DUPLICATE. */
printRouter.post("/orders/:id/bill", requireAny("billing.collect"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const queued = await withContext(auth.db, async (tx) => {
    const o = await getOrderDetail(tx, id);
    if (!o) throw notFound("Order not found");
    assertOutlet(auth, o.outlet_id);
    if (!o.invoice_no || o.status === "open" || o.status === "cancelled") throw conflict("Print the bill first");
    const n = await queueBill(tx, o, auth.id, { duplicate: true });
    if (!n) throw conflict("No printer is set up for bills");
    await audit(tx, req, { action: "print.bill_reprint", entity: "order", entityId: id, outletId: o.outlet_id, meta: { invoiceNo: o.invoice_no } });
    return n;
  });
  res.status(201).json({ queued });
});

// Print agent (desktop app) ------------------------------------------------------------------

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      device?: DeviceInfo;
    }
  }
}

const agentLimit = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false });

export async function requireDevice(req: Request, _res: Response, next: NextFunction) {
  const token = req.header("x-device-token");
  if (!token || token.length < 20 || token.length > 200) throw unauthorized("This computer is not set up for Restro OS");
  req.device = await withoutContext((tx) => deviceFromToken(tx, token));
  next();
}

const deviceCtx = (d: DeviceInfo) => ({ tenantId: d.tenantId, isSuperAdmin: false });

/** The agent reports the printers installed on this computer, so the dashboard can offer them. */
printAgentRouter.post("/hello", agentLimit, requireDevice, async (req, res) => {
  const { systemPrinters } = z.object({ systemPrinters: z.array(z.string().max(200)).max(50) }).parse(req.body);
  const d = req.device!;
  await withContext(deviceCtx(d), (tx) =>
    tx.query("update desktop_devices set system_printers = $2, agent_seen_at = now() where id = $1", [d.deviceId, JSON.stringify(systemPrinters)]));
  res.json({ ok: true });
});

/**
 * Hands the agent the next jobs for printers it drives: printers tied to this computer, and network printers at its
 * outlet tied to none. Jobs another computer claimed but never answered for a minute are handed out again (up to
 * 3 tries); jobs waiting more than 30 minutes are not printed late but marked failed, for staff to reprint if needed.
 */
printAgentRouter.post("/claim", agentLimit, requireDevice, async (req, res) => {
  const d = req.device!;
  const jobs = await withContext(deviceCtx(d), async (tx) => {
    await tx.query("update desktop_devices set agent_seen_at = now() where id = $1", [d.deviceId]);
    await tx.query(
      `update print_jobs set status = 'failed', error = case when status = 'pending' then 'Not printed within 30 minutes: no computer was printing' else 'The printing computer stopped answering' end
        where outlet_id = $1 and ((status = 'pending' and created_at < now() - interval '30 minutes')
                               or (status = 'printing' and claimed_at < now() - interval '60 seconds' and attempts >= 3))`,
      [d.outletId],
    );
    const claimed = (await tx.query(
      `with picked as (
         select j.id from print_jobs j join printers p on p.id = j.printer_id
          where j.outlet_id = $1 and p.is_active
            and (p.device_id = $2 or (p.device_id is null and p.connection = 'network'))
            and (j.status = 'pending' or (j.status = 'printing' and j.claimed_at < now() - interval '60 seconds'))
          order by j.created_at limit 10
          for update of j skip locked)
       update print_jobs j set status = 'printing', claimed_by = $2, claimed_at = now(), attempts = j.attempts + 1
         from picked where j.id = picked.id returning j.id`,
      [d.outletId, d.deviceId],
    )).rows.map((r) => r.id);
    if (!claimed.length) return [];
    return (await tx.query(
      `select j.id, j.kind, j.title, encode(j.data, 'base64') as data,
              json_build_object('id', p.id, 'name', p.name, 'connection', p.connection, 'host', p.host, 'port', p.port, 'systemName', p.system_name) as printer
         from print_jobs j join printers p on p.id = j.printer_id where j.id = any($1::uuid[]) order by j.created_at`,
      [claimed],
    )).rows;
  });
  res.json({ jobs });
});

/** The agent reports whether a job printed. */
printAgentRouter.post("/jobs/:id/result", agentLimit, requireDevice, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { ok, error } = z.object({ ok: z.boolean(), error: z.string().max(300).optional() }).parse(req.body);
  const d = req.device!;
  const updated = await withContext(deviceCtx(d), async (tx) =>
    (await tx.query(
      `update print_jobs set status = $3, error = $4, printed_at = case when $3 = 'done' then now() else printed_at end
        where id = $1 and claimed_by = $2 and status = 'printing' returning outlet_id`,
      [id, d.deviceId, ok ? "done" : "failed", ok ? null : (error || "The printer did not respond")],
    )).rows[0]);
  if (!updated) throw conflict("This job is not being printed by this computer");
  if (!ok) publish({ kind: "print", outletId: updated.outlet_id });
  res.json({ ok: true });
});
