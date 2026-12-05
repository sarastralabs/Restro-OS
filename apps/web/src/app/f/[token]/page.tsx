"use client";

// The guest's feedback page: /f/<token>, from the QR code on the bill or the table's QR page after paying.
// Rates food, service and (eating in) ambience, optionally likes or dislikes dishes, and leaves a comment.
// Afterwards every guest can review on Google; happy guests are asked prominently.
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import type { Branding } from "@ros/shared";
import { Button, ErrorNote, Input } from "@/components/ui";
import { API_BASE, api } from "@/lib/api";
import { applyBrandColors } from "@/lib/branding";

interface Info {
  restaurant: string;
  outlet: string;
  branding: Branding | null;
  order: { orderNo: number; type: "dine_in" | "takeaway" | "delivery"; day: string; table: string | null };
  items: { itemId: string | null; name: string; qty: number }[];
  state: "open" | "done" | "not_paid" | "expired";
  googleReviewUrl: string | null;
}

const LABELS = ["", "Poor", "Not great", "Okay", "Good", "Excellent"];

function Stars({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <fieldset className="py-3">
      <legend className="mb-1.5 flex w-full items-baseline justify-between text-sm font-medium">
        <span>{label}</span>
        <span className="text-xs font-normal text-stone-500">{value ? LABELS[value] : "Tap to rate"}</span>
      </legend>
      <div className="flex gap-1" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n} star${n > 1 ? "s" : ""}`}
            onClick={() => onChange(n)}
            className={`flex h-11 flex-1 items-center justify-center rounded-lg text-2xl transition ${n <= value ? "bg-amber-50 text-amber-500" : "bg-stone-100 text-stone-300"}`}
          >
            ★
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export default function FeedbackPage() {
  const { token } = useParams<{ token: string }>();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [food, setFood] = useState(0);
  const [service, setService] = useState(0);
  const [ambience, setAmbience] = useState(0);
  const [dishes, setDishes] = useState<Record<string, boolean | undefined>>({});
  const [comment, setComment] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ happy: boolean; low: boolean; googleReviewUrl: string | null } | null>(null);

  useEffect(() => {
    api<Info>(`/public/feedback/${token}`)
      .then((d) => { setInfo(d); applyBrandColors(d.branding); })
      .catch((e) => setError((e as Error).message));
  }, [token]);

  const dineIn = info?.order.type === "dine_in";
  const ready = food > 0 && service > 0 && (!dineIn || ambience > 0);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ happy: boolean; low: boolean; googleReviewUrl: string | null }>(`/public/feedback/${token}`, {
        method: "POST",
        body: {
          food, service, ambience: dineIn ? ambience : null, comment: comment.trim() || undefined, name: name.trim() || undefined, phone: phone.trim() || undefined,
          dishes: Object.entries(dishes).filter(([, v]) => v !== undefined).map(([n, liked]) => ({ name: n, liked })),
          source: new URLSearchParams(window.location.search).get("from") === "qr" ? "qr" : "receipt",
        },
      });
      setDone(r);
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function openGoogle(url: string) {
    api(`/public/feedback/${token}/google`, { method: "POST" }).catch(() => {});
    window.open(url, "_blank", "noopener");
  }

  const title = info?.branding?.displayName || info?.restaurant;

  return (
    <div className="mx-auto min-h-screen max-w-lg bg-stone-50 px-4 pb-16 pt-6">
      {info && (
        <header className="mb-5 flex items-center gap-3">
          {info.branding?.logoUrl && <img src={API_BASE + info.branding.logoUrl} alt="" className="h-10 w-10 rounded-lg object-cover" />}
          <div>
            <h1 className="text-lg font-semibold leading-tight">{title}</h1>
            <p className="text-xs text-stone-500">{info.outlet} · {info.order.table ? `Table ${info.order.table}` : info.order.type === "takeaway" ? "Takeaway" : "Delivery"} · order #{info.order.orderNo}</p>
          </div>
        </header>
      )}

      {!info && !error && <p className="py-20 text-center text-sm text-stone-500">Loading…</p>}
      {!info && error && <div className="rounded-xl bg-white p-8 text-center shadow-sm"><p className="text-sm text-stone-600">{error}</p></div>}

      {info && done && (
        <div className="space-y-4 rounded-xl bg-white p-6 text-center shadow-sm">
          <div className="text-4xl" aria-hidden>{done.low ? "🙏" : "💛"}</div>
          {done.low ? (
            <>
              <p className="text-lg font-semibold">We're sorry it wasn't right</p>
              <p className="text-sm text-stone-600">Thank you for telling us. The manager has been told and {phone.trim() ? "may call you to put it right." : "will look into it."}</p>
            </>
          ) : (
            <>
              <p className="text-lg font-semibold">Thank you!</p>
              <p className="text-sm text-stone-600">Your feedback goes straight to the team at {title}.</p>
            </>
          )}
          {done.googleReviewUrl && (done.happy ? (
            <div className="rounded-xl bg-amber-50 p-4 ring-1 ring-amber-200">
              <p className="text-sm font-medium text-amber-900">Glad you enjoyed it! Would you share it on Google? It really helps a local restaurant.</p>
              <Button className="mt-3 w-full" onClick={() => openGoogle(done.googleReviewUrl!)}>Review us on Google</Button>
            </div>
          ) : (
            <button className="text-sm text-stone-500 underline" onClick={() => openGoogle(done.googleReviewUrl!)}>You can also review us on Google</button>
          ))}
        </div>
      )}

      {info && !done && info.state !== "open" && (
        <div className="rounded-xl bg-white p-8 text-center shadow-sm">
          <p className="text-lg font-semibold">{info.state === "done" ? "Thank you!" : info.state === "not_paid" ? "Almost there" : "This link has expired"}</p>
          <p className="mt-1 text-sm text-stone-600">
            {info.state === "done" ? "We already have your feedback for this visit." : info.state === "not_paid" ? "You can rate your visit once the bill is paid." : "Feedback is open for 7 days after a visit."}
          </p>
          {info.state === "done" && info.googleReviewUrl && (
            <button className="mt-4 text-sm text-stone-500 underline" onClick={() => openGoogle(info.googleReviewUrl!)}>Review us on Google</button>
          )}
        </div>
      )}

      {info && !done && info.state === "open" && (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready) submit(); }}>
          <div className="rounded-xl bg-white px-4 py-2 shadow-sm">
            <p className="pt-2 text-base font-semibold">How was your visit?</p>
            <Stars label="Food" value={food} onChange={setFood} />
            <Stars label="Service" value={service} onChange={setService} />
            {dineIn && <Stars label="Ambience" value={ambience} onChange={setAmbience} />}
          </div>

          {info.items.length > 0 && (
            <div className="rounded-xl bg-white p-4 shadow-sm">
              <p className="text-sm font-medium">Anything you loved, or didn't? <span className="font-normal text-stone-500">(optional)</span></p>
              <ul className="mt-2 divide-y divide-stone-100">
                {info.items.map((i) => (
                  <li key={i.name} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span className="min-w-0">{i.name}</span>
                    <span className="flex shrink-0 gap-1.5">
                      {([true, false] as const).map((liked) => (
                        <button key={String(liked)} type="button" aria-pressed={dishes[i.name] === liked} aria-label={`${liked ? "Loved" : "Didn't like"} ${i.name}`}
                          onClick={() => setDishes((d) => ({ ...d, [i.name]: d[i.name] === liked ? undefined : liked }))}
                          className={`h-9 w-11 rounded-lg text-lg ring-1 ${dishes[i.name] === liked ? (liked ? "bg-green-50 ring-green-400" : "bg-red-50 ring-red-400") : "bg-white ring-stone-200"}`}>
                          {liked ? "👍" : "👎"}
                        </button>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="space-y-3 rounded-xl bg-white p-4 shadow-sm">
            <label className="block text-sm font-medium">
              Anything to tell us? <span className="font-normal text-stone-500">(optional)</span>
              <textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} rows={3}
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-medium">Name <span className="font-normal text-stone-500">(optional)</span><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></label>
              <label className="block text-sm font-medium">Phone <span className="font-normal text-stone-500">(optional)</span><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} /></label>
            </div>
            <p className="text-xs text-stone-500">Leave your phone number if you'd like the manager to get back to you.</p>
          </div>

          <ErrorNote message={error} />
          <Button className="w-full py-3" disabled={!ready || busy}>{busy ? "Sending…" : ready ? "Send feedback" : dineIn ? "Rate food, service and ambience" : "Rate food and service"}</Button>
        </form>
      )}
    </div>
  );
}
