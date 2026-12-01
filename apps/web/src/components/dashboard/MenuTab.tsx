"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { formatINR } from "@ros/shared";
import { api } from "@/lib/api";
import { useOutlet } from "@/lib/outlet";
import type { MenuCategory, MenuItem } from "@/lib/types";
import { FoodDot, Sheet } from "../menu";
import { Badge, Button, Card, ErrorNote, Field, Input, Select } from "../ui";

export function MenuTab({ canManage }: { canManage: boolean }) {
  const { outlets, outletId, setOutletId } = useOutlet();
  const [menu, setMenu] = useState<MenuCategory[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<MenuItem | "new" | null>(null);
  const [newCat, setNewCat] = useState("");

  const load = useCallback(async () => {
    if (!outletId) return;
    try {
      setMenu((await api<{ categories: MenuCategory[] }>(`/menu?outletId=${outletId}`)).categories);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId]);
  useEffect(() => { load(); }, [load]);

  async function toggleAvailable(i: MenuItem) {
    try {
      await api("/menu/availability", { method: "PUT", body: { outletId, itemId: i.id, isAvailable: !i.is_available } });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function addCategory(e: FormEvent) {
    e.preventDefault();
    if (!newCat.trim()) return;
    try {
      await api("/menu/categories", { method: "POST", body: { name: newCat, sortOrder: menu.length } });
      setNewCat("");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-stone-600">
          Stock and prices for
          <div className="w-56"><Select value={outletId ?? ""} onChange={(e) => setOutletId(e.target.value)}>{outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></div>
        </div>
        {canManage && (
          <div className="flex gap-2">
            <form onSubmit={addCategory} className="flex gap-2">
              <Input placeholder="New category" value={newCat} onChange={(e) => setNewCat(e.target.value)} />
              <Button variant="secondary" type="submit">Add</Button>
            </form>
            <Button onClick={() => setEditing("new")} disabled={!menu.length}>+ Add dish</Button>
          </div>
        )}
      </div>
      <ErrorNote message={error} />

      {menu.map((c) => (
        <Card key={c.id} title={`${c.name} · ${c.items.length}`} action={canManage ? (
          <Button variant="ghost" onClick={async () => { await api(`/menu/categories/${c.id}`, { method: "PATCH", body: { isActive: !c.is_active } }); load(); }}>
            {c.is_active ? "Hide category" : "Show category"}
          </Button>
        ) : undefined} className={c.is_active ? "" : "opacity-60"}>
          <div className="-m-5 divide-y divide-stone-100">
            {c.items.map((i) => (
              <div key={i.id} className={`flex items-center justify-between gap-3 px-5 py-2.5 ${i.is_active ? "" : "opacity-50"}`}>
                <div className="flex min-w-0 items-center gap-2">
                  <FoodDot type={i.food_type} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{i.name}</div>
                    <div className="text-xs text-stone-500">
                      {i.variants.length ? i.variants.map((v) => `${v.name} ${formatINR(v.price)}`).join(" · ") : formatINR(i.price)}
                      {" · "}GST {Number(i.tax_rate)}% · <span className="capitalize">{i.station}</span>
                      {i.addons.length > 0 && ` · ${i.addons.length} add-ons`}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {!i.is_active && <Badge>Hidden</Badge>}
                  <button
                    onClick={() => toggleAvailable(i)}
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${i.is_available ? "bg-green-50 text-green-700 ring-green-200" : "bg-red-50 text-red-700 ring-red-200"}`}
                    title="Toggle stock at this outlet"
                  >
                    {i.is_available ? "In stock" : "Sold out"}
                  </button>
                  {canManage && <Button variant="ghost" onClick={() => setEditing(i)}>Edit</Button>}
                </div>
              </div>
            ))}
            {c.items.length === 0 && <p className="px-5 py-4 text-sm text-stone-500">No dishes yet.</p>}
          </div>
        </Card>
      ))}
      {menu.length === 0 && <p className="rounded-xl border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500">Start by adding a category, e.g. Starters.</p>}

      {editing && <ItemEditor item={editing === "new" ? null : editing} categories={menu} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

function ItemEditor({ item, categories, onClose, onSaved }: { item: MenuItem | null; categories: MenuCategory[]; onClose: () => void; onSaved: () => void }) {
  const [variants, setVariants] = useState(item?.variants.map((v) => ({ name: v.name, price: v.price })) ?? []);
  const [addons, setAddons] = useState(item?.addons.map((a) => ({ name: a.name, price: a.price })) ?? []);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const body = {
      categoryId: f.categoryId,
      name: f.name,
      description: f.description || null,
      price: Number(f.price),
      taxRate: Number(f.taxRate),
      foodType: f.foodType,
      station: f.station,
      isActive: f.isActive === "on",
      variants: variants.filter((v) => v.name.trim()).map((v) => ({ name: v.name, price: Number(v.price) })),
      addons: addons.filter((a) => a.name.trim()).map((a) => ({ name: a.name, price: Number(a.price) })),
    };
    try {
      await api(item ? `/menu/items/${item.id}` : "/menu/items", { method: item ? "PATCH" : "POST", body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const optionRows = (rows: { name: string; price: string }[], set: (r: { name: string; price: string }[]) => void, placeholder: string) => (
    <div className="space-y-1.5">
      {rows.map((r, idx) => (
        <div key={idx} className="flex gap-2">
          <Input placeholder={placeholder} value={r.name} onChange={(e) => set(rows.map((x, j) => (j === idx ? { ...x, name: e.target.value } : x)))} />
          <div className="w-28"><Input type="number" min={0} step="0.01" placeholder="₹" value={r.price} onChange={(e) => set(rows.map((x, j) => (j === idx ? { ...x, price: e.target.value } : x)))} /></div>
          <Button type="button" variant="ghost" onClick={() => set(rows.filter((_, j) => j !== idx))}>×</Button>
        </div>
      ))}
      <Button type="button" variant="ghost" onClick={() => set([...rows, { name: "", price: "" }])}>+ Add</Button>
    </div>
  );

  return (
    <Sheet title={item ? `Edit ${item.name}` : "New dish"} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <Field label="Name"><Input name="name" required defaultValue={item?.name} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category">
            <Select name="categoryId" defaultValue={item?.category_id ?? categories[0]?.id}>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          </Field>
          <Field label="Price (₹, before GST)"><Input name="price" type="number" min={0} step="0.01" required defaultValue={item?.base_price} /></Field>
          <Field label="Type">
            <Select name="foodType" defaultValue={item?.food_type ?? "veg"}><option value="veg">Veg</option><option value="non_veg">Non-veg</option><option value="egg">Egg</option></Select>
          </Field>
          <Field label="GST rate">
            <Select name="taxRate" defaultValue={String(Number(item?.tax_rate ?? 5))}>{[0, 5, 12, 18, 28].map((r) => <option key={r} value={r}>{r}%</option>)}</Select>
          </Field>
          <Field label="Kitchen station" hint="Tickets route here, e.g. kitchen, tandoor, bar">
            <Input name="station" required pattern="[a-z][a-z_]{1,20}" defaultValue={item?.station ?? "kitchen"} />
          </Field>
          <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" name="isActive" defaultChecked={item?.is_active ?? true} className="accent-brand-600" /> Show on menu</label>
        </div>
        <Field label="Description"><Input name="description" defaultValue={item?.description ?? ""} /></Field>
        <div>
          <div className="mb-1 text-sm font-medium">Sizes <span className="font-normal text-stone-500">(replace the price, e.g. Half / Full)</span></div>
          {optionRows(variants, setVariants, "Size name")}
        </div>
        <div>
          <div className="mb-1 text-sm font-medium">Add-ons</div>
          {optionRows(addons, setAddons, "Add-on name")}
        </div>
        <ErrorNote message={error} />
        <Button type="submit" className="w-full">Save</Button>
      </form>
    </Sheet>
  );
}
