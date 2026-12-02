"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ROLE_LABELS, type Permission, type Role, type SessionUser } from "@ros/shared";
import { api, clearSession, getSession, homeFor, saveSession, signInPath } from "@/lib/api";
import { applyBrandColors, logoSrc } from "@/lib/branding";
import { setDesktopBranding } from "@/lib/desktop";
import { DesktopNav } from "./DesktopNav";
import { Badge, Button, Logo } from "./ui";

const NAV: { href: string; label: string; show: (u: SessionUser) => boolean }[] = [
  { href: "/dashboard", label: "Dashboard", show: (u) => u.role === "owner" || u.role === "manager" },
  // The desktop app (counter PIN) runs the outlet: Counter, Floor and Live tables. The web is for the owner's other work.
  { href: "/pos", label: "Counter", show: (u) => has(u, "billing.collect") },
  { href: "/waiter", label: "Floor", show: (u) => has(u, "orders.take") },
  // Owners and managers have it as the Dashboard's first tab; the counter (desktop app) gets it in the top bar.
  { href: "/live", label: "Live tables", show: (u) => u.role === "cashier" },
  { href: "/kds", label: "Kitchen", show: (u) => has(u, "kds.view") && u.role !== "cashier" },
];
const has = (u: SessionUser, p: Permission) => u.permissions.includes(p);

/**
 * Guards a page to the given roles and renders the top bar.
 * Restaurant screens send signed-out users to their restaurant's login page; the platform console passes
 * `signedOut` to render its own login in place (it never redirects, so its secret URL stays the only way in).
 */
export function AppShell({
  roles, wide = false, signedOut, children,
}: {
  roles: Role[];
  wide?: boolean;
  signedOut?: (onSignedIn: () => void) => ReactNode;
  children: (user: SessionUser) => ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [out, setOut] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const session = getSession();
    if (!session || !roles.includes(session.user.role)) {
      if (signedOut) return setOut(true);
      const tenantSession = session && session.user.role !== "super_admin";
      return router.replace(tenantSession ? homeFor(session.user) : signInPath());
    }
    setOut(false);
    setUser(session.user);
    // Permissions can change after sign-in (owner edits roles, new features); refresh them.
    api<{ user: SessionUser }>("/auth/me")
      .then(({ user }) => {
        saveSession(session.token, user);
        setUser(user);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, attempt]);

  // After sign-in the restaurant's own branding takes over (colours, logo, name, desktop window).
  useEffect(() => {
    applyBrandColors(user?.branding);
    setDesktopBranding(user?.branding ? { name: user.branding.displayName || user.tenantName || "", logoUrl: logoSrc(user.branding) } : null);
  }, [user]);

  if (out && signedOut) return <>{signedOut(() => setAttempt((n) => n + 1))}</>;
  if (!user) return <div className="p-10 text-sm text-stone-500">Loading…</div>;
  const links = user.role === "super_admin" ? [] : NAV.filter((n) => n.show(user));
  const brandName = user.branding ? user.branding.displayName || user.tenantName : null;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-stone-200 bg-white/90 backdrop-blur print:hidden">
        <div className={`mx-auto flex items-center justify-between gap-3 px-4 py-2.5 sm:px-6 ${wide ? "" : "max-w-7xl"}`}>
          <div className="flex min-w-0 items-center gap-4">
            <DesktopNav />
            <Logo name={brandName} logoUrl={logoSrc(user.branding)} />
            {user.tenantName && !brandName && <span className="hidden truncate text-sm text-stone-500 md:inline">/ {user.tenantName}</span>}
            {links.length > 1 && (
              <nav className="hidden gap-1 sm:flex">
                {links.map((l) => (
                  <Link
                    key={l.href}
                    href={l.href}
                    className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium ${pathname === l.href ? "bg-stone-900 text-white" : "text-stone-600 hover:bg-stone-100"}`}
                  >
                    {l.label}
                  </Link>
                ))}
              </nav>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="hidden text-right sm:block">
              <div className="text-sm font-medium">{user.name}</div>
              <Badge tone={user.role === "super_admin" ? "brand" : "stone"}>{ROLE_LABELS[user.role]}</Badge>
            </div>
            <Button
              variant="ghost"
              onClick={() => {
                const wasPlatform = user.role === "super_admin";
                clearSession();
                if (signedOut || wasPlatform) {
                  setUser(null);
                  setOut(true);
                } else {
                  router.replace(signInPath());
                }
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
        {links.length > 1 && (
          <nav className="flex gap-1 overflow-x-auto px-4 pb-2 sm:hidden">
            {links.map((l) => (
              <Link key={l.href} href={l.href} className={`rounded-md px-3 py-1 text-sm font-medium ${pathname === l.href ? "bg-stone-900 text-white" : "text-stone-600"}`}>
                {l.label}
              </Link>
            ))}
          </nav>
        )}
      </header>
      <main className={`mx-auto px-4 py-5 sm:px-6 ${wide ? "" : "max-w-7xl py-8"}`}>{children(user)}</main>
    </div>
  );
}
