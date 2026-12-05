"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import type { SessionUser } from "@ros/shared";
import { LoginLayout } from "@/components/LoginLayout";
import { Button, ErrorNote, Field, Input, Select } from "@/components/ui";
import { api, getRestaurantSession, homeFor, rememberRestaurant, saveSession } from "@/lib/api";
import { getDesktopDevice, isDesktopApp, isDeviceGoneError, reportDeviceInvalid, type DesktopDevice } from "@/lib/desktop";

interface Restaurant { name: string; slug: string; outlets: { name: string; code: string }[] }

/** A restaurant's own sign-in page: owners and managers by email, floor and kitchen staff by PIN. */
export default function RestaurantLoginPage() {
  // Restaurant IDs (e.g. SG883456) are case-insensitive; stored lowercase.
  const slug = useParams<{ slug: string }>().slug.toLowerCase();
  const router = useRouter();
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [missing, setMissing] = useState(false);
  const [outletCode, setOutletCode] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The desktop app: the outlet's counter PIN (Counter) or kitchen PIN (Kitchen screen). In a browser: owners and managers by email.
  const [desktop, setDesktop] = useState(false);
  // In the desktop app this computer belongs to one outlet: no outlet picker, every sign-in locked to it.
  const [device, setDevice] = useState<DesktopDevice | null>(null);
  const outletKey = `ros.outlet.${slug}`;

  useEffect(() => {
    const session = getRestaurantSession();
    if (session && session.user.tenantSlug === slug) return router.replace(homeFor(session.user));
    (async () => {
      const dev = await getDesktopDevice();
      if (dev && dev.restaurant.slug !== slug) {
        router.replace(`/r/${dev.restaurant.slug}`);
        return null;
      }
      setDevice(dev);
      return api<{ restaurant: Restaurant }>(`/public/restaurants/${encodeURIComponent(slug)}`);
    })()
      .then((r) => {
        if (!r) return;
        const { restaurant } = r;
        setRestaurant(restaurant);
        rememberRestaurant(restaurant.slug);
        const saved = localStorage.getItem(outletKey);
        const codes = restaurant.outlets.map((o) => o.code);
        setOutletCode(saved && codes.includes(saved) ? saved : codes[0] ?? "");
        const onDesktop = isDesktopApp();
        setDesktop(onDesktop);
        // The shared counter/kitchen PC usually signs in with a PIN.
      })
      .catch(() => setMissing(true));
  }, [slug, router, outletKey]);

  async function signIn(path: string, body: object) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ token: string; user: SessionUser }>(path, { method: "POST", body });
      saveSession(res.token, res.user);
      router.replace(homeFor(res.user));
    } catch (err) {
      const message = (err as Error).message;
      // The owner removed this computer: the app forgets it and shows its setup screen.
      if (isDeviceGoneError(message)) return reportDeviceInvalid();
      setError(message);
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  function submitEmail(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    signIn("/auth/login", { email: f.email, password: f.password, tenantSlug: slug, deviceToken: device?.deviceToken });
  }

  function submitPin(e?: FormEvent) {
    e?.preventDefault();
    if (pin.length < 4 || busy) return;
    localStorage.setItem(outletKey, outletCode);
    signIn("/auth/pin-login", { tenantSlug: slug, outletCode: device?.outlet.code ?? outletCode, pin, device: "desktop", deviceToken: device?.deviceToken });
  }

  // The 4th digit signs in (a wrong PIN clears the pad for another try).
  useEffect(() => {
    if (pin.length === 4 && (device || outletCode)) submitPin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);

  if (missing) {
    return (
      <LoginLayout>
        <h2 className="text-2xl font-semibold">Restaurant not found</h2>
        <p className="mt-2 text-sm text-stone-500">This sign-in link is not active. Check the link with your owner or manager.</p>
        <Link href="/login" onClick={() => localStorage.removeItem("ros.restaurant")} className="mt-6 inline-block text-sm font-medium text-brand-700 hover:underline">
          Find a different restaurant
        </Link>
      </LoginLayout>
    );
  }
  if (!restaurant) return <div className="p-10 text-sm text-stone-500">Loading…</div>;

  return (
    <LoginLayout heading={restaurant.name}>
      <h2 className="text-2xl font-semibold">{restaurant.name}</h2>
      <p className="text-xs font-medium tracking-wide text-stone-400">Restaurant ID {restaurant.slug.toUpperCase()}</p>
      <p className="mt-1 text-sm text-stone-500">
        {desktop ? "Enter this outlet's counter PIN or kitchen PIN." : "Owners and managers sign in with email."}
      </p>

      {!desktop ? (
        <form key="email" onSubmit={submitEmail} className="mt-6 space-y-4">
          <Field label="Email"><Input name="email" type="email" autoComplete="username" required /></Field>
          <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
          <ErrorNote message={error} />
          <Button type="submit" disabled={busy} className="w-full">{busy ? "Signing in…" : "Sign in"}</Button>
          {!desktop && (
            <p className="text-center text-xs text-stone-500">
              Staff sign in with their PIN in the Restro OS apps: waiters on the mobile app, cashiers and kitchen on the desktop app.
            </p>
          )}
        </form>
      ) : (
        <form key="pin" onSubmit={submitPin} className="mt-6 space-y-4">
          {device ? (
            <p className="rounded-lg bg-stone-100 px-3 py-2 text-sm text-stone-700">
              This computer: <b>{device.outlet.name}</b>
              {device.outlet.counterCode && <span className="text-stone-500"> · Counter {device.outlet.counterCode}</span>}
            </p>
          ) : restaurant.outlets.length > 1 ? (
            <Field label="Outlet">
              <Select value={outletCode} onChange={(e) => setOutletCode(e.target.value)}>
                {restaurant.outlets.map((o) => <option key={o.code} value={o.code}>{o.name}</option>)}
              </Select>
            </Field>
          ) : (
            <p className="text-sm text-stone-600">{restaurant.outlets[0]?.name}</p>
          )}
          <div>
            <div className="mb-3 flex justify-center gap-3" aria-label={`${pin.length} digits entered`}>
              {/* PINs are 4 digits. */}
              {Array.from({ length: 4 }, (_, i) => (
                <span key={i} className={`h-3.5 w-3.5 rounded-full ${i < pin.length ? "bg-stone-900" : "bg-stone-300"}`} />
              ))}
            </div>
            <input
              aria-label="PIN"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              className="sr-only"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
            />
            <div className="grid grid-cols-3 gap-2">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"].map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setPin((p) => (k === "clear" ? "" : k === "back" ? p.slice(0, -1) : (p + k).slice(0, 4)))}
                  className={`h-14 rounded-xl text-lg font-medium ${k.length > 1 ? "text-sm text-stone-500 hover:bg-stone-100" : "bg-white shadow-sm ring-1 ring-stone-200 hover:bg-stone-50"}`}
                >
                  {k === "clear" ? "Clear" : k === "back" ? "⌫" : k}
                </button>
              ))}
            </div>
          </div>
          <ErrorNote message={error} />
          <Button type="submit" disabled={busy || pin.length < 4 || !(device || outletCode)} className="w-full py-3">{busy ? "Signing in…" : "Sign in"}</Button>
        </form>
      )}
    </LoginLayout>
  );
}
