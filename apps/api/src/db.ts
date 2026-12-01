import pg from "pg";
import { env } from "./env.ts";

export const pool = new pg.Pool({ connectionString: env.databaseUrl, max: 10 });

export interface DbContext {
  tenantId: string | null;
  isSuperAdmin: boolean;
}

export type Tx = pg.PoolClient;

/**
 * Runs fn inside a transaction with the tenant context set for Row-Level Security.
 * set_config(..., true) scopes the values to this transaction, so a pooled
 * connection never leaks one tenant's context into another request.
 */
export async function withContext<T>(ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      "select set_config('app.tenant_id', $1, true), set_config('app.is_super_admin', $2, true)",
      [ctx.tenantId ?? "", ctx.isSuperAdmin ? "true" : "false"],
    );
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Runs a query with no tenant context: only the SECURITY DEFINER auth functions return rows. */
export async function withoutContext<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withContext({ tenantId: null, isSuperAdmin: false }, fn);
}
