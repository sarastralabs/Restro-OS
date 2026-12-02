"use client";

import { useMemo, useState } from "react";
import { allergenLabel, formatINR, type FoodType, type OrderType } from "@ros/shared";
import { API_BASE } from "@/lib/api";
import type { CartLine, ComboOption, ComboPart, MenuAddon, MenuCategory, MenuItem, MenuVariant } from "@/lib/types";
import { cartLinePrice, comboSummary, isFixedGroup, itemPrice, needsOptions, servingLabel } from "@/lib/types";
import { Button, Input } from "./ui";

export function FoodDot({ type }: { type: FoodType | null }) {
  const color = type === "non_veg" ? "border-red-600 after:bg-red-600" : type === "egg" ? "border-amber-500 after:bg-amber-500" : "border-green-600 after:bg-green-600";
  const label = type === "non_veg" ? "Non-veg" : type === "egg" ? "Contains egg" : "Veg";
  return (
    <span
      title={label}
      aria-label={label}
      className={`relative inline-block h-3.5 w-3.5 shrink-0 rounded-[3px] border-2 after:absolute after:inset-[2px] after:rounded-full ${color}`}
    />
  );
}

let keySeq = 0;
export const newCartLine = (item: MenuItem, variant: MenuVariant | null, addons: MenuAddon[], qty = 1, notes = ""): CartLine => ({
  key: `l${++keySeq}`, item, variant, addons, qty, notes,
});

/** Searchable menu grid. Items with sizes or add-ons open an options sheet first. */
export function MenuPicker({ menu, onAdd, compact = false, channel = "dine_in" }: {
  menu: MenuCategory[];
  onAdd: (line: CartLine) => void;
  compact?: boolean;
  /** Order type: prices shown for takeaway/delivery use their own channel price. */
  channel?: OrderType;
}) {
  const [cat, setCat] = useState<string>("all");
  const [q, setQ] = useState("");
  const [choosing, setChoosing] = useState<MenuItem | null>(null);

  // Categories outside their serving hours stay listed but can't be ordered (e.g. Breakfast after 11:00).
  const closed = useMemo(() => new Map(menu.filter((c) => !c.open_now).map((c) => [c.id, servingLabel(c)])), [menu]);

  const items = useMemo(() => {
    const all = menu.flatMap((c) => c.items.filter((i) => i.is_active));
    const query = q.trim().toLowerCase();
    return all.filter((i) => (cat === "all" || i.category_id === cat) && (!query || i.name.toLowerCase().includes(query)));
  }, [menu, cat, q]);

  function pick(item: MenuItem) {
    if (!item.is_available || closed.has(item.category_id)) return;
    if (needsOptions(item)) setChoosing(item);
    else onAdd(newCartLine(item, null, []));
  }

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <Input placeholder="Search dishes" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {[{ id: "all", name: "All" }, ...menu].map((c) => (
          <button
            key={c.id}
            onClick={() => setCat(c.id)}
            className={`shrink-0 rounded-full px-3 py-1 text-sm font-medium ${cat === c.id ? "bg-stone-900 text-white" : "bg-white text-stone-700 ring-1 ring-stone-200"}`}
          >
            {c.name}
          </button>
        ))}
      </div>
      <div className={`grid gap-2 overflow-y-auto ${compact ? "grid-cols-1" : "grid-cols-2 xl:grid-cols-3"}`}>
        {items.map((i) => {
          const notNow = closed.has(i.category_id);
          return (
            <button
              key={i.id}
              onClick={() => pick(i)}
              disabled={!i.is_available || notNow}
              className="flex items-start justify-between gap-2 rounded-lg border border-stone-200 bg-white p-3 text-left transition hover:border-brand-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="flex items-start gap-2">
                {i.photo_url
                  ? <img src={API_BASE + i.photo_url} alt="" loading="lazy" className="h-10 w-10 shrink-0 rounded-md object-cover" />
                  : <span className="mt-1"><FoodDot type={i.food_type} /></span>}
                <span>
                  <span className="block text-sm font-medium leading-snug">{i.name}</span>
                  {i.allergens?.length ? <span className="block text-[11px] text-amber-700">Contains {i.allergens.map(allergenLabel).join(", ").toLowerCase()}</span> : null}
                  {notNow ? (
                    <span className="text-xs font-medium text-stone-500">Not served now · {closed.get(i.category_id)}</span>
                  ) : !i.is_available ? (
                    <span className="text-xs font-medium text-red-600">Sold out</span>
                  ) : needsOptions(i) && (
                    <span className="text-xs text-stone-500">{i.is_combo ? `Combo · ${i.combo_groups?.map((g) => g.name).join(" + ")}` : i.variants.length ? i.variants.map((v) => v.name).join(" / ") : "Add-ons"}</span>
                  )}
                </span>
              </span>
              <span className="shrink-0 text-sm tabular-nums text-stone-700">
                {formatINR(i.variants.length ? Math.min(...i.variants.map((v) => itemPrice(i, v, channel))) : itemPrice(i, null, channel))}
              </span>
            </button>
          );
        })}
        {items.length === 0 && <p className="col-span-full py-6 text-center text-sm text-stone-500">No dishes match.</p>}
      </div>
      {choosing && (
        <OptionsSheet
          item={choosing}
          channel={channel}
          onClose={() => setChoosing(null)}
          onConfirm={(line) => { onAdd(line); setChoosing(null); }}
        />
      )}
    </div>
  );
}

export function OptionsSheet({ item, onClose, onConfirm, channel = "dine_in" }: { item: MenuItem; onClose: () => void; onConfirm: (l: CartLine) => void; channel?: OrderType }) {
  const [variant, setVariant] = useState<MenuVariant | null>(item.variants[0] ?? null);
  const [addons, setAddons] = useState<MenuAddon[]>([]);
  const [qty, setQty] = useState(1);
  const groups = item.combo_groups ?? [];
  // Combo picks per group; fixed parts are picked from the start.
  const [picks, setPicks] = useState<Record<string, ComboOption[]>>(() =>
    Object.fromEntries(groups.map((g) => [g.id, isFixedGroup(g) ? [g.options[0]] : []])));
  const missing = groups.find((g) => (picks[g.id]?.length ?? 0) < g.min);
  const preview: CartLine = {
    ...newCartLine(item, variant, addons, qty),
    ...(groups.length ? { combo: groups.map((g) => ({ groupId: g.id, options: picks[g.id] ?? [] })) } : {}),
  };
  function toggle(g: (typeof groups)[number], o: ComboOption) {
    setPicks((p) => {
      const cur = p[g.id] ?? [];
      if (cur.some((x) => x.item_id === o.item_id)) return { ...p, [g.id]: cur.filter((x) => x.item_id !== o.item_id) };
      if (g.max === 1) return { ...p, [g.id]: [o] };
      return cur.length >= g.max ? p : { ...p, [g.id]: [...cur, o] };
    });
  }

  return (
    <Sheet onClose={onClose} title={item.name}>
      {item.photo_url && <img src={API_BASE + item.photo_url} alt={item.name} className="-mt-1 mb-3 h-40 w-full rounded-xl object-cover" />}
      {item.description && <p className="-mt-2 mb-2 text-sm text-stone-500">{item.description}</p>}
      {item.allergens?.length ? <p className="mb-3 text-xs text-amber-800">Contains: {item.allergens.map(allergenLabel).join(", ")}</p> : null}
      {item.variants.length > 0 && (
        <fieldset className="mb-4">
          <legend className="mb-2 text-sm font-medium">Size</legend>
          <div className="space-y-1.5">
            {item.variants.map((v) => (
              <label key={v.id} className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-sm ${variant?.id === v.id ? "border-brand-500 bg-brand-50" : "border-stone-200"}`}>
                <span className="flex items-center gap-2">
                  <input type="radio" name="variant" className="accent-brand-600" checked={variant?.id === v.id} onChange={() => setVariant(v)} />
                  {v.name}
                </span>
                <span className="tabular-nums">{formatINR(itemPrice(item, v, channel))}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {groups.map((g) => {
        if (isFixedGroup(g)) return <p key={g.id} className="mb-3 text-sm"><span className="text-stone-500">{g.name}:</span> {g.options[0].name} <span className="text-xs text-stone-500">(included)</span></p>;
        const chosen = picks[g.id] ?? [];
        return (
          <fieldset key={g.id} className="mb-4">
            <legend className="mb-2 text-sm font-medium">
              {g.name} <span className="font-normal text-stone-500">· {g.min === g.max ? `pick ${g.max}` : g.min === 0 ? `up to ${g.max}, optional` : `pick ${g.min}–${g.max}`}</span>
            </legend>
            <div className="space-y-1.5">
              {g.options.map((o) => {
                const on = chosen.some((x) => x.item_id === o.item_id);
                const full = !on && g.max > 1 && chosen.length >= g.max;
                return (
                  <label key={o.item_id} className={`flex items-center justify-between rounded-lg border px-3 py-2 text-sm ${on ? "border-brand-500 bg-brand-50" : "border-stone-200"} ${!o.is_available || full ? "opacity-50" : "cursor-pointer"}`}>
                    <span className="flex items-center gap-2">
                      <input type={g.max === 1 ? "radio" : "checkbox"} name={`combo-${g.id}`} className="accent-brand-600" checked={on}
                        disabled={!o.is_available || full} onChange={() => toggle(g, o)} />
                      <FoodDot type={o.food_type} />{o.name}
                    </span>
                    <span className="text-xs tabular-nums text-stone-500">{!o.is_available ? "Sold out" : Number(o.extra_price) ? `+ ${formatINR(o.extra_price)}` : ""}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        );
      })}
      {item.addons.length > 0 && (
        <fieldset className="mb-4">
          <legend className="mb-2 text-sm font-medium">Add-ons</legend>
          <div className="space-y-1.5">
            {item.addons.map((a) => {
              const on = addons.some((x) => x.id === a.id);
              return (
                <label key={a.id} className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-sm ${on ? "border-brand-500 bg-brand-50" : "border-stone-200"}`}>
                  <span className="flex items-center gap-2">
                    <input type="checkbox" className="accent-brand-600" checked={on} onChange={() => setAddons((s) => (on ? s.filter((x) => x.id !== a.id) : [...s, a]))} />
                    {a.name}
                  </span>
                  <span className="tabular-nums">+ {formatINR(a.price)}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      <div className="flex items-center justify-between gap-3">
        <QtyStepper value={qty} onChange={setQty} />
        <Button onClick={() => onConfirm(preview)} disabled={!!missing} className="flex-1">
          {missing ? `Choose ${missing.name.toLowerCase()}` : `Add · ${formatINR(cartLinePrice(preview, channel))}`}
        </Button>
      </div>
    </Sheet>
  );
}

export function QtyStepper({ value, onChange, min = 1 }: { value: number; onChange: (n: number) => void; min?: number }) {
  return (
    <div className="inline-flex items-center rounded-lg border border-stone-300 bg-white">
      <button type="button" aria-label="Less" className="px-2.5 py-1.5 text-stone-600 hover:bg-stone-100" onClick={() => onChange(Math.max(min, value - 1))}>−</button>
      <span className="min-w-7 text-center text-sm font-medium tabular-nums">{value}</span>
      <button type="button" aria-label="More" className="px-2.5 py-1.5 text-stone-600 hover:bg-stone-100" onClick={() => onChange(Math.min(99, value + 1))}>+</button>
    </div>
  );
}

/** Bottom sheet on phones, centred dialog on larger screens. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-label={title}
        className="max-h-[90vh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl sm:max-w-md sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <h3 className="text-lg font-semibold">{title}</h3>
          <button aria-label="Close" onClick={onClose} className="rounded-md px-2 text-xl leading-none text-stone-500 hover:bg-stone-100">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Lines being built before they are sent. */
export function CartList({ lines, onChange, channel = "dine_in" }: { lines: CartLine[]; onChange: (lines: CartLine[]) => void; channel?: OrderType }) {
  if (!lines.length) return null;
  return (
    <ul className="divide-y divide-stone-100">
      {lines.map((l) => (
        <li key={l.key} className="py-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <span className="mt-1"><FoodDot type={l.item.food_type} /></span>
              <div>
                <div className="text-sm font-medium">{l.item.name}{l.variant && <span className="text-stone-500"> · {l.variant.name}</span>}</div>
                {l.combo && <div className="text-xs text-stone-500">{comboSummary(l.combo.flatMap((g) => g.options))}</div>}
                {l.addons.length > 0 && <div className="text-xs text-stone-500">+ {l.addons.map((a) => a.name).join(", ")}</div>}
              </div>
            </div>
            <span className="text-sm tabular-nums">{formatINR(cartLinePrice(l, channel))}</span>
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <QtyStepper value={l.qty} min={0} onChange={(n) => onChange(n === 0 ? lines.filter((x) => x.key !== l.key) : lines.map((x) => (x.key === l.key ? { ...x, qty: n } : x)))} />
            <input
              placeholder="Note for kitchen"
              value={l.notes}
              maxLength={200}
              onChange={(e) => onChange(lines.map((x) => (x.key === l.key ? { ...x, notes: e.target.value } : x)))}
              className="min-w-0 flex-1 rounded-md border border-stone-200 px-2 py-1 text-xs outline-none focus:border-brand-500"
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export const toLineInput = (l: CartLine) => ({
  itemId: l.item.id,
  variantId: l.variant?.id,
  addonIds: l.addons.map((a) => a.id),
  qty: l.qty,
  notes: l.notes.trim() || undefined,
  upsellOf: l.upsellOf,
  combo: l.combo?.map((g) => ({ groupId: g.groupId, itemIds: g.options.map((o) => o.item_id) })),
});

/** "Curry: Dal Makhani · Breads: Naan, Roti" under an ordered combo line. */
export function ComboLines({ parts, className = "text-xs text-stone-500" }: { parts?: ComboPart[]; className?: string }) {
  if (!parts?.length) return null;
  const byGroup = new Map<string, string[]>();
  for (const p of parts) byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), p.name]);
  return <div className={className}>{[...byGroup].map(([g, names]) => `${g}: ${names.join(", ")}`).join(" · ")}</div>;
}
