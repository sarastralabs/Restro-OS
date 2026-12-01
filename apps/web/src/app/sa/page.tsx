"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { SessionUser } from "@ros/shared";
import { AppShell } from "@/components/AppShell";
import { Overview } from "@/components/admin/Overview";
import { Plans } from "@/components/admin/Plans";
import { RestaurantDetail } from "@/components/admin/RestaurantDetail";
import { Restaurants } from "@/components/admin/Restaurants";
import { Button, ErrorNote, Field, Input, Logo } from "@/components/ui";
import { api, saveSession } from "@/lib/api";

const ADMIN_ROLES = ["super_admin" as const];

/** Platform console. Only reachable through the secret ADMIN_PATH URL (see src/proxy.ts). */
export default function AdminPage() {
  return (
    <AppShell roles={ADMIN_ROLES} wide signedOut={(onSignedIn) => <PlatformLogin onSignedIn={onSignedIn} />}>
      {() => <AdminConsole />}
    </AppShell>
  );
}

type View = { name: "overview" } | { name: "restaurants" } | { name: "restaurant"; id: string } | { name: "plans" };

/** Sections live in the URL hash (#restaurants, #restaurant/<id>, #plans) so the secret path stays the only route. */
function parseHash(): View {
  const h = typeof window === "undefined" ? "" : window.location.hash.slice(1);
  if (h === "restaurants") return { name: "restaurants" };
  if (h === "plans") return { name: "plans" };
  const m = h.match(/^restaurant\/([0-9a-f-]{36})$/);
  if (m) return { name: "restaurant", id: m[1] };
  return { name: "overview" };
}

function AdminConsole() {
  const [view, setView] = useState<View>({ name: "overview" });
  useEffect(() => {
    const sync = () => setView(parseHash());
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const nav = [
    { hash: "", label: "Overview", active: view.name === "overview", icon: "◫" },
    { hash: "restaurants", label: "Restaurants", active: view.name === "restaurants" || view.name === "restaurant", icon: "🍽" },
    { hash: "plans", label: "Plans & features", active: view.name === "plans", icon: "⚙" },
  ];

  return (
    <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
      <aside className="lg:sticky lg:top-20 lg:self-start">
        <nav className="flex gap-1 overflow-x-auto lg:flex-col" aria-label="Platform sections">
          {nav.map((n) => (
            <a
              key={n.label}
              href={`#${n.hash}`}
              className={`flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium ${n.active ? "bg-stone-900 text-white" : "text-stone-600 hover:bg-stone-100"}`}
            >
              <span aria-hidden className="w-4 text-center">{n.icon}</span>
              {n.label}
            </a>
          ))}
        </nav>
      </aside>
      <section className="min-w-0">
        {view.name === "overview" && <Overview />}
        {view.name === "restaurants" && <Restaurants />}
        {view.name === "restaurant" && <RestaurantDetail id={view.id} />}
        {view.name === "plans" && <Plans />}
      </section>
    </div>
  );
}

function PlatformLogin({ onSignedIn }: { onSignedIn: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const form = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const res = await api<{ token: string; user: SessionUser }>("/auth/platform/login", { method: "POST", body: form });
      saveSession(res.token, res.user);
      onSignedIn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-screen place-items-center bg-stone-900 p-6">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <Logo />
        <h1 className="mt-6 text-xl font-semibold">Platform sign in</h1>
        <form onSubmit={submit} className="mt-5 space-y-4">
          <Field label="Email"><Input name="email" type="email" autoComplete="username" required /></Field>
          <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
          <ErrorNote message={error} />
          <Button type="submit" disabled={busy} className="w-full">{busy ? "Signing in…" : "Sign in"}</Button>
        </form>
      </div>
    </div>
  );
}
