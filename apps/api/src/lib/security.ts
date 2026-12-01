import { createHmac } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { isRole, type Role } from "@ros/shared";
import { env } from "../env.ts";
import { unauthorized } from "./http.ts";

export const hashPassword = (password: string) => bcrypt.hash(password, 12);
export const verifyPassword = (password: string, hash: string) => bcrypt.compare(password, hash);

/** Deterministic PIN fingerprint, unique per tenant, unusable without PIN_SECRET. */
export function pinLookup(tenantId: string, pin: string): string {
  return createHmac("sha256", env.pinSecret).update(`${tenantId}:${pin}`).digest("hex");
}

export interface TokenClaims {
  sub: string;
  tid: string | null;
  role: Role;
  /** Outlet the session is locked to (PIN sessions on a shared device). */
  oid?: string;
  /** Desktop app device the session was started on; revoking the device ends the session. */
  did?: string;
  kind: "password" | "pin";
}

const ISSUER = "restaurant-os";

export function signToken(claims: TokenClaims): string {
  const expiresIn = claims.kind === "pin" ? "16h" : "12h";
  return jwt.sign(claims, env.jwtSecret, { algorithm: "HS256", expiresIn, issuer: ISSUER });
}

export function verifyToken(token: string): TokenClaims {
  try {
    const decoded = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"], issuer: ISSUER });
    if (typeof decoded !== "object" || !decoded || !isRole((decoded as TokenClaims).role)) throw new Error("bad claims");
    return decoded as TokenClaims;
  } catch {
    throw unauthorized("Session expired, please sign in again");
  }
}
