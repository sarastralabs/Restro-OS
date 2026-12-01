// Desktop app devices: one install = one outlet. Codes and tokens are random; only SHA-256 hashes are stored.
import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Tx } from "../db.ts";
import { unauthorized } from "./http.ts";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// No 0/O, 1/I/L: easy to read out and type.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** e.g. K7PQ-X9MA. */
export function newSetupCode(): string {
  const chars = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

export const normalizeSetupCode = (code: string) => {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : null;
};

export const newDeviceToken = () => randomBytes(32).toString("base64url");

export interface DeviceInfo { deviceId: string; tenantId: string; tenantSlug: string; outletId: string; outletCode: string }

/** The registered, non-revoked desktop device for a token, or a sign-in error. Works without a session. */
export async function deviceFromToken(tx: Tx, token: string): Promise<DeviceInfo> {
  const row = (await tx.query("select * from desktop_device_by_token($1)", [sha256(token)])).rows[0];
  if (!row) throw unauthorized("This computer is not set up for Restro OS any more. Ask the owner for a new setup code.");
  return { deviceId: row.device_id, tenantId: row.tenant_id, tenantSlug: row.tenant_slug, outletId: row.outlet_id, outletCode: row.outlet_code };
}
