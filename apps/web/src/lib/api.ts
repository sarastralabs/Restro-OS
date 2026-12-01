"use client";

import { ROLE_HOME, type SessionUser } from "@ros/shared";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";
const TOKEN_KEY = "ros.token";
const USER_KEY = "ros.user";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function getSession(): { token: string; user: SessionUser } | null {
  if (typeof window === "undefined") return null;
  const token = localStorage.getItem(TOKEN_KEY);
  const user = localStorage.getItem(USER_KEY);
  if (!token || !user) return null;
  try {
    return { token, user: JSON.parse(user) as SessionUser };
  } catch {
    return null;
  }
}

const RESTAURANT_KEY = "ros.restaurant";

export function saveSession(token: string, user: SessionUser) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
  // Remember which restaurant this device signs in to, so sign-out returns to its login page.
  if (user.tenantSlug) localStorage.setItem(RESTAURANT_KEY, user.tenantSlug);
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

/** Restaurant screens only. The Super Admin console lives at a secret URL that the app never stores or links to. */
export function homeFor(user: SessionUser): string {
  return ROLE_HOME[user.role];
}

/** Where a restaurant user signs in: their restaurant's own page if this device knows it. */
export function signInPath(): string {
  const slug = typeof window === "undefined" ? null : localStorage.getItem(RESTAURANT_KEY);
  return slug ? `/r/${slug}` : "/login";
}

export function rememberRestaurant(slug: string) {
  localStorage.setItem(RESTAURANT_KEY, slug);
}

/** A stored session that belongs on restaurant screens (not the platform console). */
export function getRestaurantSession() {
  const s = getSession();
  return s && s.user.role !== "super_admin" ? s : null;
}

export const API_BASE = API_URL;

export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const session = getSession();
  const res = await fetch(API_URL + path, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(session ? { authorization: `Bearer ${session.token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => ({}));
  // Session expired or revoked: back to the right sign-in page (not for a wrong password on a login form).
  if (res.status === 401 && session && !path.startsWith("/auth/")) {
    clearSession();
    if (session.user.role === "super_admin") window.location.reload();
    else window.location.href = signInPath();
  }
  if (!res.ok) {
    const issue = data?.issues?.[0];
    const detail = issue ? `${issue.path?.join(".") || "input"}: ${issue.message}` : null;
    throw new ApiError(res.status, detail ?? data?.error ?? "Request failed");
  }
  return data as T;
}
