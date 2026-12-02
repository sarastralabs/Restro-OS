"use client";

import { useMemo, useState } from "react";
import { formatINR } from "@ros/shared";
import type { MenuCategory } from "@/lib/types";
import { FoodDot } from "../menu";
import { Input } from "../ui";

/** Choose up to `max` dishes, in order (first chosen = shown first). */
export function DishPicker({ menu, value, onChange, exclude = [], max = 6 }: {
  menu: MenuCategory[];
  value: string[];
  onChange: (ids: string[]) => void;
  exclude?: string[];
  max?: number;
}) {
  const [q, setQ] = useState("");
  const all = useMemo(() => menu.flatMap((c) => c.items.map((i) => ({ ...i, category: c.name }))), [menu]);
  const byId = new Map(all.map((i) => [i.id, i]));
  const query = q.trim().toLowerCase();
  const list = all.filter((i) => !exclude.includes(i.id) && !value.includes(i.id) && (!query || i.name.toLowerCase().includes(query) || i.category.toLowerCase().includes(query)));

  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <ol className="flex flex-wrap gap-1.5">
          {value.map((id, n) => (
            <li key={id} className="flex items-center gap-1 rounded-full bg-brand-50 py-1 pl-2.5 pr-1 text-xs font-medium text-brand-700 ring-1 ring-brand-100">
              {n + 1}. {byId.get(id)?.name ?? "Removed dish"}
              <button type="button" aria-label={`Remove ${byId.get(id)?.name ?? "dish"}`} onClick={() => onChange(value.filter((x) => x !== id))}
                className="grid h-5 w-5 place-items-center rounded-full hover:bg-brand-100">×</button>
            </li>
          ))}
        </ol>
      )}
      {value.length < max ? (
        <>
          <Input placeholder="Search dishes to suggest" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="max-h-44 overflow-y-auto rounded-lg border border-stone-200">
            {list.slice(0, 40).map((i) => (
              <button key={i.id} type="button" onClick={() => onChange([...value, i.id])}
                className="flex w-full items-center justify-between gap-2 border-b border-stone-100 px-3 py-1.5 text-left text-sm last:border-0 hover:bg-stone-50">
                <span className="flex items-center gap-2"><FoodDot type={i.food_type} />{i.name}<span className="text-xs text-stone-400">{i.category}</span></span>
                <span className="text-xs tabular-nums text-stone-500">{formatINR(i.variants.length ? Math.min(...i.variants.map((v) => Number(v.price))) : i.price)}</span>
              </button>
            ))}
            {list.length === 0 && <p className="px-3 py-3 text-center text-xs text-stone-500">No dishes match.</p>}
          </div>
        </>
      ) : (
        <p className="text-xs text-stone-500">Up to {max} suggestions. Remove one to pick another.</p>
      )}
    </div>
  );
}
