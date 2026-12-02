// Kitchen display: tickets (KOTs) per station; cooks move items new -> preparing -> ready, waiters mark served.
// Outlets without a kitchen screen skip cooking/ready: floor staff mark dishes served straight from "in kitchen".
import { Router } from "express";
import { z } from "zod";
import { withContext } from "../db.ts";
import { assertOutlet, can, requireAuth, requireTenantUser } from "../lib/auth.ts";
import { conflict, forbidden, notFound } from "../lib/http.ts";
import type { Tx } from "../db.ts";
import { publish } from "../realtime.ts";

export const kdsRouter = Router();
kdsRouter.use(requireAuth, requireTenantUser);

/** Is the kitchen screen on for this outlet (owner's switch) and in the plan? */
export async function hasKitchenScreen(tx: Tx, outletId: string, features: Record<string, boolean> | undefined) {
  if (!features?.kitchen_display) return false;
  return !!(await tx.query("select kitchen_screen from outlets where id = $1", [outletId])).rows[0]?.kitchen_screen;
}
const SCREEN_OFF = "This outlet has no kitchen screen. Mark dishes served when they go to the table.";
const NOT_READY = "The kitchen hasn't marked this dish ready yet.";

kdsRouter.get("/", async (req, res) => {
  const auth = req.auth!;
  if (!can(auth, "kds.view") && !can(auth, "orders.take")) throw forbidden();
  const outletId = z.string().uuid().parse(req.query.outletId);
  const station = req.query.station ? z.string().regex(/^[a-z][a-z_]{1,20}$/).parse(req.query.station) : null;
  assertOutlet(auth, outletId);
  const data = await withContext(auth.db, async (tx) => {
    if (!(await hasKitchenScreen(tx, outletId, auth.entitlements?.features))) throw conflict(SCREEN_OFF);
    const tickets = (await tx.query(
      `select k.id, k.kot_no, k.station, k.created_at, o.id as order_id, o.order_no, o.type, o.notes as order_notes,
              t.name as table_name, u.name as created_by_name,
              json_agg(json_build_object('id', oi.id, 'name', oi.name, 'variant', oi.variant_name, 'addons', oi.addons, 'combo', oi.combo,
                'qty', oi.qty, 'notes', oi.notes, 'status', oi.status, 'food_type', oi.food_type) order by oi.created_at) as items
         from kots k
         join orders o on o.id = k.order_id
         left join dining_tables t on t.id = o.table_id
         left join users u on u.id = k.created_by
         join order_items oi on oi.kot_id = k.id and oi.status in ('new', 'preparing', 'ready')
        where k.outlet_id = $1 and ($2::text is null or k.station = $2) and k.created_at > now() - interval '18 hours'
          and o.status <> 'cancelled'
        group by k.id, o.id, t.name, u.name
        order by k.created_at`,
      [outletId, station],
    )).rows;
    const stations = (await tx.query("select distinct station from menu_items order by station")).rows.map((r) => r.station);
    return { tickets, stations };
  });
  res.json(data);
});

const NEXT: Record<string, string[]> = {
  // Without a kitchen screen, waiters and the counter mark dishes served straight from "in kitchen".
  new: ["preparing", "ready", "served"],
  preparing: ["ready", "new", "served"],
  ready: ["served", "preparing"],
};

kdsRouter.patch("/items/:id", async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { status } = z.object({ status: z.enum(["new", "preparing", "ready", "served"]) }).parse(req.body);
  const auth = req.auth!;
  // Cooks prepare; serving is done by floor staff.
  if (status === "served" ? !can(auth, "orders.take") : !can(auth, "kds.view")) throw forbidden();
  const row = await withContext(auth.db, async (tx) => {
    const item = (await tx.query(
      `select oi.id, oi.status, o.id as order_id, o.outlet_id, o.table_id from order_items oi join orders o on o.id = oi.order_id
        where oi.id = $1 for update of oi`,
      [id],
    )).rows[0];
    if (!item) throw notFound("Item not found");
    assertOutlet(auth, item.outlet_id);
    if (!NEXT[item.status]?.includes(status)) throw forbidden(`Cannot move an item from ${item.status} to ${status}`);
    const screen = await hasKitchenScreen(tx, item.outlet_id, auth.entitlements?.features);
    if (status !== "served" && !screen) throw conflict(SCREEN_OFF);
    // With a kitchen screen, food goes out only once the kitchen has marked it ready.
    if (status === "served" && screen && item.status !== "ready") throw conflict(NOT_READY);
    await tx.query("update order_items set status = $2 where id = $1", [id, status]);
    return item;
  });
  publish({ kind: "item", outletId: row.outlet_id, orderId: row.order_id, tableId: row.table_id ?? undefined });
  res.json({ ok: true });
});

/** Bumps a whole ticket to ready. */
kdsRouter.post("/kots/:id/bump", async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  if (!can(auth, "kds.view")) throw forbidden();
  const kot = await withContext(auth.db, async (tx) => {
    const k = (await tx.query(
      "select k.id, k.outlet_id, k.order_id, o.table_id from kots k join orders o on o.id = k.order_id where k.id = $1",
      [id],
    )).rows[0];
    if (!k) throw notFound("Ticket not found");
    assertOutlet(auth, k.outlet_id);
    if (!(await hasKitchenScreen(tx, k.outlet_id, auth.entitlements?.features))) throw conflict(SCREEN_OFF);
    await tx.query("update order_items set status = 'ready' where kot_id = $1 and status in ('new', 'preparing')", [id]);
    return k;
  });
  publish({ kind: "item", outletId: kot.outlet_id, orderId: kot.order_id, tableId: kot.table_id ?? undefined });
  res.json({ ok: true });
});
