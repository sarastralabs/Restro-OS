import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export const badRequest = (msg: string) => new HttpError(400, msg, "bad_request");
export const unauthorized = (msg = "Not signed in") => new HttpError(401, msg, "unauthorized");
export const forbidden = (msg = "You do not have permission to do this") => new HttpError(403, msg, "forbidden");
export const notFound = (msg = "Not found") => new HttpError(404, msg, "not_found");
export const conflict = (msg: string) => new HttpError(409, msg, "conflict");

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: "Invalid input", code: "validation", issues: err.issues });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  const pgErr = err as { code?: string; constraint?: string };
  if (pgErr?.code === "23505") {
    return res.status(409).json({ error: duplicateMessage(pgErr.constraint), code: "conflict" });
  }
  if (pgErr?.code === "42501") {
    // RLS rejected a write: treat as forbidden, never as a server error.
    return res.status(403).json({ error: "You do not have permission to do this", code: "forbidden" });
  }
  console.error(err);
  return res.status(500).json({ error: "Something went wrong", code: "internal" });
}

function duplicateMessage(constraint?: string): string {
  switch (constraint) {
    case "users_email_uq":
      return "That email is already in use";
    case "users_pin_uq":
      return "That PIN is already used by someone in this restaurant";
    case "tenants_slug_key":
      return "That restaurant URL name is taken";
    case "outlets_tenant_id_code_key":
      return "That outlet code already exists";
    default:
      return "That record already exists";
  }
}
