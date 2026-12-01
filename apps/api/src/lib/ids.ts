// Hierarchical IDs: restaurant number → Restaurant ID (SG883456) → outlet number → staff IDs (881001, counter 881000).
import { randomInt } from "node:crypto";
import type { Tx } from "../db.ts";
import { conflict } from "./http.ts";

/** Restaurant ID for a new restaurant: initials + restaurant number + 4 random digits, stored lowercase. */
export async function assignRestaurantId(tx: Tx, tenantId: string): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const rand = String(randomInt(10000)).padStart(4, "0");
    const { rows } = await tx.query(
      `update tenants t set slug = lower(restaurant_initials(t.name) || t.tenant_no::text || $2)
        where t.id = $1 and not exists (select 1 from tenants x where x.slug = lower(restaurant_initials(t.name) || t.tenant_no::text || $2))
        returning slug`,
      [tenantId, rand],
    );
    if (rows[0]) return rows[0].slug;
  }
  throw conflict("Could not generate a Restaurant ID. Try again.");
}

/** Next outlet number in the restaurant (1, 2, 3 …). Caller holds the tenant's outlet lock. */
export async function nextOutletNo(tx: Tx, tenantId: string): Promise<number> {
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`outlet_no:${tenantId}`]);
  const { rows } = await tx.query("select coalesce(max(outlet_no), 0) + 1 as n from outlets where tenant_id = $1", [tenantId]);
  return Number(rows[0].n);
}

/** Prefix for staff IDs at an outlet: restaurant number + outlet number, e.g. "881". */
async function staffPrefix(tx: Tx, outletId: string): Promise<string> {
  const { rows } = await tx.query(
    "select t.tenant_no::text || o.outlet_no::text as p from outlets o join tenants t on t.id = o.tenant_id where o.id = $1",
    [outletId],
  );
  return rows[0].p;
}

/** The outlet's counter ID: prefix + 000, e.g. 881000. */
export async function counterCode(tx: Tx, outletId: string): Promise<string> {
  return `${await staffPrefix(tx, outletId)}000`;
}

/** Next waiter ID at an outlet: prefix + 001, 002 … 999. */
export async function nextWaiterCode(tx: Tx, outletId: string): Promise<string> {
  const prefix = await staffPrefix(tx, outletId);
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`staff_code:${prefix}`]);
  // Staff IDs are unique across all restaurants, so look at every user with this prefix (needs no tenant context).
  const { rows } = await tx.query(
    `select coalesce(max(right(staff_code, 3)::int), 0) + 1 as n from users
      where staff_code like $1 and length(staff_code) = $2 and right(staff_code, 3) <> '000'`,
    [`${prefix}%`, prefix.length + 3],
  );
  const n = Number(rows[0].n);
  if (n > 999) throw conflict("This outlet has reached 999 waiter IDs");
  return `${prefix}${String(n).padStart(3, "0")}`;
}
