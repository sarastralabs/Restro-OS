"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { LoginLayout } from "@/components/LoginLayout";
import { Button, ErrorNote, Field, Input } from "@/components/ui";
import { api, getRestaurantSession, homeFor, signInPath } from "@/lib/api";
import { getDesktopDevice } from "@/lib/desktop";

/** Finds the restaurant's own sign-in page. Staff normally bookmark /r/<restaurant-id> directly. */
export default function FindRestaurantPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const session = getRestaurantSession();
    if (session) return router.replace(homeFor(session.user));
    // A set-up desktop computer always belongs to one restaurant.
    getDesktopDevice().then((dev) => {
      if (dev) return router.replace(`/r/${dev.restaurant.slug}`);
      const known = signInPath();
      if (known !== "/login") router.replace(known);
    });
  }, [router]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const slug = String(new FormData(e.currentTarget).get("slug") ?? "").trim().toLowerCase();
    setBusy(true);
    setError(null);
    try {
      await api(`/public/restaurants/${encodeURIComponent(slug)}`);
      router.push(`/r/${slug.toUpperCase()}`);
    } catch {
      setError("We couldn't find that restaurant. Check the ID with your owner or manager.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <LoginLayout>
      <h2 className="text-2xl font-semibold">Find your restaurant</h2>
      <p className="mt-1 text-sm text-stone-500">Enter your restaurant ID to open its sign-in page.</p>
      <form onSubmit={submit} className="mt-6 space-y-4">
        <Field label="Restaurant ID" hint="For example SG883456. Your owner or Restro OS support has it.">
          <Input name="slug" required autoCapitalize="characters" autoComplete="organization" placeholder="SG883456" className="font-mono uppercase tracking-wider" pattern="[a-zA-Z0-9][a-zA-Z0-9-]{1,40}" />
        </Field>
        <ErrorNote message={error} />
        <Button type="submit" disabled={busy} className="w-full">{busy ? "Looking…" : "Continue"}</Button>
      </form>
    </LoginLayout>
  );
}
