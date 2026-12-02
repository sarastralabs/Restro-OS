"use client";

import { useMemo, useState } from "react";
import { formatINR } from "@ros/shared";
import type { MenuCategory } from "@/lib/types";
import { FoodDot } from "../menu";
import { Button, Input } from "../ui";

export interface ComboGroupDraft { name: string; min: number; max: number; options: { itemId: string; extra: string }[] }

/** Owner's combo builder: named groups ("Curry", "Breads"), how many to choose, and the dishes (with optional extra charge). */
export function ComboEditor({ menu, comboId, value, onChange }: {
  menu: MenuCategory[];
  comboId: string | null;
  value: ComboGroupDraft[];
  onChange: (groups: ComboGroupDraft[]) => void;
}) {
  const set = (idx: number, patch: Partial<ComboGroupDraft>) => onChange(value.map((g, j) => (j === idx ? { ...g, ...patch } : g)));
  return (
    <div className="space-y-3">
      {value.map((g, idx) => {
        const fixed = g.options.length === 1 && g.min === 1 && g.max === 1;
        return (
          <div key={idx} className="space-y-2 rounded-lg border border-stone-200 p-3">
            <div className="flex items-end gap-2">
              <label className="flex-1 text-xs text-stone-500">Group name
                <Input placeholder="e.g. Curry, Breads, Drink" value={g.name} onChange={(e) => set(idx, { name: e.target.value })} />
              </label>
              <label className="w-20 text-xs text-stone-500">Pick at least
                <Input type="number" min={0} max={10} value={g.min} aria-label={`${g.name || "Group"} minimum`}
                  onChange={(e) => { const min = Math.max(0, Number(e.target.value)); set(idx, { min, max: Math.max(g.max, min, 1) }); }} />
              </label>
              <label className="w-20 text-xs text-stone-500">At most
                <Input type="number" min={1} max={10} value={g.max} aria-label={`${g.name || "Group"} maximum`}
                  onChange={(e) => { const max = Math.max(1, Number(e.target.value)); set(idx, { max, min: Math.min(g.min, max) }); }} />
              </label>
              <Button type="button" variant="ghost" aria-label={`Remove group ${g.name}`} onClick={() => onChange(value.filter((_, j) => j !== idx))}>×</Button>
            </div>
            <OptionPicker menu={menu} comboId={comboId} value={g.options} onChange={(options) => set(idx, { options })} />
            <p className="text-xs text-stone-500">
              {fixed ? "Always included (one dish, pick 1)." : g.options.length < g.max ? `Add at least ${g.max} dishes so guests can pick ${g.max}.` : `Guests pick ${g.min === g.max ? g.min : `${g.min}–${g.max}`} of ${g.options.length}.`}
            </p>
          </div>
        );
      })}
      <Button type="button" variant="ghost" onClick={() => onChange([...value, { name: "", min: 1, max: 1, options: [] }])}>
        + Add {value.length ? "another group" : "a choice group"}
      </Button>
    </div>
  );
}

function OptionPicker({ menu, comboId, value, onChange }: {
  menu: MenuCategory[]; comboId: string | null; value: ComboGroupDraft["options"]; onChange: (v: ComboGroupDraft["options"]) => void;
}) {
  const [q, setQ] = useState("");
  // Any dish except this combo, other combos and dishes with sizes (the kitchen wouldn't know which size).
  const all = useMemo(() => menu.flatMap((c) => c.items.filter((i) => i.id !== comboId && !i.is_combo && !i.variants.length).map((i) => ({ ...i, category: c.name }))), [menu, comboId]);
  const byId = new Map(all.map((i) => [i.id, i]));
  const query = q.trim().toLowerCase();
  const chosen = new Set(value.map((o) => o.itemId));
  const list = query ? all.filter((i) => !chosen.has(i.id) && (i.name.toLowerCase().includes(query) || i.category.toLowerCase().includes(query))).slice(0, 8) : [];

  return (
    <div className="space-y-1.5">
      {value.map((o, n) => {
        const dish = byId.get(o.itemId);
        return (
          <div key={o.itemId} className="flex items-center gap-2 text-sm">
            <span className="flex flex-1 items-center gap-2"><FoodDot type={dish?.food_type ?? null} />{dish?.name ?? "Removed dish"}</span>
            <label className="flex w-28 shrink-0 items-center gap-1 text-xs text-stone-500"><span className="whitespace-nowrap">+₹</span>
              <Input type="number" min={0} step="0.01" placeholder="0" value={o.extra} aria-label={`Extra charge for ${dish?.name ?? "dish"}`}
                onChange={(e) => onChange(value.map((x, j) => (j === n ? { ...x, extra: e.target.value } : x)))} />
            </label>
            <button type="button" aria-label={`Remove ${dish?.name ?? "dish"}`} onClick={() => onChange(value.filter((_, j) => j !== n))}
              className="grid h-6 w-6 place-items-center rounded-full text-stone-500 hover:bg-stone-100">×</button>
          </div>
        );
      })}
      <Input placeholder="Search a dish to add to this group" value={q} onChange={(e) => setQ(e.target.value)} />
      {list.length > 0 && (
        <div className="rounded-lg border border-stone-200">
          {list.map((i) => (
            <button key={i.id} type="button" onClick={() => { onChange([...value, { itemId: i.id, extra: "" }]); setQ(""); }}
              className="flex w-full items-center justify-between gap-2 border-b border-stone-100 px-3 py-1.5 text-left text-sm last:border-0 hover:bg-stone-50">
              <span className="flex items-center gap-2"><FoodDot type={i.food_type} />{i.name}<span className="text-xs text-stone-400">{i.category}</span></span>
              <span className="text-xs tabular-nums text-stone-500">{formatINR(i.price)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
