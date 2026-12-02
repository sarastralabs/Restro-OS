"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ALLERGENS, DIET_TAGS, SPICE_LABELS, WEEKDAYS, allergenLabel, dietTagLabel, formatINR, type ChannelPrices } from "@ros/shared";
import { API_BASE, api } from "@/lib/api";
import { shrinkImage } from "@/lib/images";
import { useOutlet } from "@/lib/outlet";
import { servingLabel, type MenuCategory, type MenuItem } from "@/lib/types";
import { FoodDot, Sheet } from "../menu";
import { ComboEditor, type ComboGroupDraft } from "./ComboEditor";
import { DishPicker } from "./DishPicker";
import { Badge, Button, Card, ErrorNote, Field, Input, Select } from "../ui";

export function MenuTab({ canManage }: { canManage: boolean }) {
  const { outlets, outletId, setOutletId } = useOutlet();
  const [menu, setMenu] = useState<MenuCategory[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<MenuItem | "new" | null>(null);
  const [hoursFor, setHoursFor] = useState<MenuCategory | null>(null);
  const [suggestFor, setSuggestFor] = useState<MenuCategory | null>(null);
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

      {menu.map((c) => {
        const hours = servingLabel(c);
        return (
          <Card
            key={c.id}
            title={`${c.name} · ${c.items.length}`}
            action={(
              <div className="flex flex-wrap items-center justify-end gap-2">
                {hours ? <Badge tone={c.open_now ? "green" : "stone"}>{c.open_now ? "Serving now" : "Not now"} · {hours}</Badge> : <Badge>All day</Badge>}
                {canManage && (
                  <>
                    <Button variant="ghost" onClick={() => setHoursFor(c)}>Hours</Button>
                    <Button variant="ghost" onClick={() => setSuggestFor(c)}>
                      Suggestions{c.suggest_ids?.length ? ` (${c.suggest_ids.length})` : ""}
                    </Button>
                    <Button variant="ghost" onClick={async () => { await api(`/menu/categories/${c.id}`, { method: "PATCH", body: { isActive: !c.is_active } }); load(); }}>
                      {c.is_active ? "Hide category" : "Show category"}
                    </Button>
                  </>
                )}
              </div>
            )}
            className={c.is_active ? "" : "opacity-60"}
          >
            <div className="-m-5 divide-y divide-stone-100">
              {c.items.map((i) => (
                <div key={i.id} className={`flex items-center justify-between gap-3 px-5 py-2.5 ${i.is_active ? "" : "opacity-50"}`}>
                  <div className="flex min-w-0 items-center gap-2">
                    {i.photo_url ? <img src={API_BASE + i.photo_url} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" /> : <FoodDot type={i.food_type} />}
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{i.name}</div>
                      <div className="text-xs text-stone-500">
                        {i.variants.length ? i.variants.map((v) => `${v.name} ${formatINR(v.price)}`).join(" · ") : formatINR(i.price)}
                        {" · "}GST {Number(i.tax_rate)}% · <span className="capitalize">{i.station}</span>
                        {i.addons.length > 0 && ` · ${i.addons.length} add-ons`}
                      </div>
                      {i.is_combo && (
                        <div className="text-xs text-brand-700">
                          Combo: {i.combo_groups?.map((g) => (g.options.length === 1 && g.min === 1 ? g.options[0].name : `${g.name} (pick ${g.min === g.max ? g.min : `${g.min}–${g.max}`})`)).join(" + ")}
                        </div>
                      )}
                      <ChannelPriceNote item={i} />
                      <DishTags item={i} />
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
        );
      })}
      {menu.length === 0 && <p className="rounded-xl border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500">Start by adding a category, e.g. Starters.</p>}

      {editing && <ItemEditor item={editing === "new" ? null : editing} categories={menu} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {hoursFor && <HoursSheet category={hoursFor} onClose={() => setHoursFor(null)} onSaved={() => { setHoursFor(null); load(); }} />}
      {suggestFor && <CategorySuggestSheet category={suggestFor} menu={menu} onClose={() => setSuggestFor(null)} onSaved={() => { setSuggestFor(null); load(); }} />}
    </div>
  );
}

/** "Takeaway ₹270 · Delivery ₹290" when a dish (or any size) has channel prices. */
function ChannelPriceNote({ item }: { item: MenuItem }) {
  const parts: string[] = [];
  const add = (label: string, cp: ChannelPrices | undefined) => {
    const p = [cp?.takeaway !== undefined ? `Takeaway ${formatINR(cp.takeaway)}` : null, cp?.delivery !== undefined ? `Delivery ${formatINR(cp.delivery)}` : null].filter(Boolean);
    if (p.length) parts.push(label ? `${label}: ${p.join(", ")}` : p.join(" · "));
  };
  if (item.variants.length) item.variants.forEach((v) => add(v.name, v.channel_prices));
  else add("", item.channel_prices);
  if (!parts.length) return null;
  return <div className="text-xs text-brand-700">{parts.join(" · ")}</div>;
}

type PriceRow = { name: string; price: string; takeaway: string; delivery: string };

const toChannelPrices = (r: { takeaway: string; delivery: string }) => ({
  takeaway: r.takeaway === "" ? null : Number(r.takeaway),
  delivery: r.delivery === "" ? null : Number(r.delivery),
});
const fromChannelPrices = (cp: ChannelPrices | undefined) => ({
  takeaway: cp?.takeaway !== undefined ? String(cp.takeaway) : "",
  delivery: cp?.delivery !== undefined ? String(cp.delivery) : "",
});

function ItemEditor({ item, categories, onClose, onSaved }: { item: MenuItem | null; categories: MenuCategory[]; onClose: () => void; onSaved: () => void }) {
  const [variants, setVariants] = useState<PriceRow[]>(
    item?.variants.map((v) => ({ name: v.name, price: v.price, ...fromChannelPrices(v.channel_prices) })) ?? [],
  );
  const [base, setBase] = useState(fromChannelPrices(item?.channel_prices));
  const [addons, setAddons] = useState(item?.addons.map((a) => ({ name: a.name, price: a.price })) ?? []);
  const [allergens, setAllergens] = useState<string[]>(item?.allergens ?? []);
  const [dietTags, setDietTags] = useState<string[]>(item?.diet_tags ?? []);
  const [spice, setSpice] = useState(item?.spice_level ?? 0);
  const [suggest, setSuggest] = useState<string[]>(item?.suggest_ids ?? []);
  const initialCombo: ComboGroupDraft[] = (item?.combo_groups ?? []).map((g) => ({
    name: g.name, min: g.min, max: g.max,
    options: g.options.map((o) => ({ itemId: o.item_id, extra: Number(o.extra_price) ? String(Number(o.extra_price)) : "" })),
  }));
  const [combo, setCombo] = useState<ComboGroupDraft[]>(initialCombo);
  const isCombo = combo.length > 0;
  // Photo: a new one waiting to upload (data URL), "remove", or unchanged (null).
  const [photo, setPhoto] = useState<string | "remove" | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const shownPhoto = photo === "remove" ? null : photo ?? (item?.photo_url ? API_BASE + item.photo_url : null);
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
      channelPrices: toChannelPrices(base),
      allergens,
      dietTags,
      spiceLevel: spice,
      // A combo has no sizes (its choice groups take their place).
      variants: isCombo ? [] : variants.filter((v) => v.name.trim()).map((v) => ({ name: v.name, price: Number(v.price), channelPrices: toChannelPrices(v) })),
      addons: addons.filter((a) => a.name.trim()).map((a) => ({ name: a.name, price: Number(a.price) })),
    };
    const groups = combo
      .filter((g) => g.options.length)
      .map((g) => ({ name: g.name.trim() || "Choice", min: g.min, max: g.max, options: g.options.map((o) => ({ itemId: o.itemId, extraPrice: Number(o.extra) || 0 })) }));
    if (combo.some((g) => g.options.length && g.options.length < g.max)) {
      setError("Each combo group needs at least as many dishes as guests can pick.");
      return;
    }
    try {
      const saved = await api<{ item: { id: string } }>(item ? `/menu/items/${item.id}` : "/menu/items", { method: item ? "PATCH" : "POST", body });
      const id = item?.id ?? saved.item.id;
      if (photo === "remove") await api(`/menu/items/${id}/photo`, { method: "DELETE" });
      else if (photo) await api(`/menu/items/${id}/photo`, { method: "PUT", body: { imageBase64: photo } });
      if (JSON.stringify(combo) !== JSON.stringify(initialCombo)) {
        await api(`/menu/items/${id}/combo`, { method: "PUT", body: { groups } });
      }
      if (JSON.stringify(suggest) !== JSON.stringify(item?.suggest_ids ?? [])) {
        await api(`/menu/items/${id}/suggestions`, { method: "PUT", body: { itemIds: suggest } });
      }
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const priceInput = (value: string, onChange: (v: string) => void, label: string, placeholder = "₹") => (
    <Input type="number" min={0} step="0.01" placeholder={placeholder} value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} />
  );

  return (
    <Sheet title={item ? `Edit ${item.name}` : "New dish"} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <Field label="Name"><Input name="name" required defaultValue={item?.name} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category">
            <Select name="categoryId" defaultValue={item?.category_id ?? categories[0]?.id}>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          </Field>
          <Field label="Price (₹, before GST)" hint={isCombo ? "Combo price (dine-in)" : "Dine-in price"}><Input name="price" type="number" min={0} step="0.01" required defaultValue={item?.base_price} /></Field>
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
          <div className="mb-1 text-sm font-medium">Photo</div>
          <div className="flex items-center gap-3">
            {shownPhoto ? <img src={shownPhoto} alt="Dish photo" className="h-20 w-20 rounded-lg object-cover ring-1 ring-stone-200" /> : <div className="grid h-20 w-20 place-items-center rounded-lg bg-stone-100 text-xs text-stone-400">No photo</div>}
            <div className="space-y-1">
              <input type="file" accept="image/png,image/jpeg,image/webp" className="text-sm" aria-label="Choose dish photo"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setPhotoBusy(true);
                  setError(null);
                  try { setPhoto(await shrinkImage(file)); } catch (err) { setError((err as Error).message); } finally { setPhotoBusy(false); }
                }} />
              {shownPhoto && <Button type="button" variant="ghost" onClick={() => setPhoto(item?.photo_url ? "remove" : null)}>Remove photo</Button>}
              <p className="text-xs text-stone-500">Shrunk automatically before upload. Shown on the QR menu and staff apps.</p>
            </div>
          </div>
        </div>

        <ChipPicker label="Contains (allergens)" options={ALLERGENS} value={allergens} onChange={setAllergens} tone="amber" />
        <ChipPicker label="Diet & highlights" options={DIET_TAGS} value={dietTags} onChange={setDietTags} tone="green" />
        <div>
          <div className="mb-1 text-sm font-medium">Goes well with <span className="font-normal text-stone-500">(suggested to guests and staff when this dish is added)</span></div>
          <DishPicker menu={categories} value={suggest} onChange={setSuggest} exclude={item ? [item.id] : []} />
        </div>
        <Field label="Spice level">
          <Select value={String(spice)} onChange={(e) => setSpice(Number(e.target.value))}>
            {SPICE_LABELS.map((l, n) => <option key={n} value={n}>{"🌶".repeat(n)} {l}</option>)}
          </Select>
        </Field>

        {variants.length === 0 && (
          <div>
            <div className="mb-1 text-sm font-medium">Channel prices <span className="font-normal text-stone-500">(leave empty to use the normal price)</span></div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Takeaway">{priceInput(base.takeaway, (v) => setBase({ ...base, takeaway: v }), "Takeaway price", "Same")}</Field>
              <Field label="Delivery">{priceInput(base.delivery, (v) => setBase({ ...base, delivery: v }), "Delivery price", "Same")}</Field>
            </div>
          </div>
        )}

        <div>
          <div className="mb-1 text-sm font-medium">Combo / set meal <span className="font-normal text-stone-500">(one price for a set of dishes, e.g. Thali = 1 curry + 2 breads + dessert)</span></div>
          {variants.length > 0 ? (
            <p className="text-xs text-stone-500">Remove the sizes below to make this dish a combo.</p>
          ) : (
            <ComboEditor menu={categories} comboId={item?.id ?? null} value={combo} onChange={setCombo} />
          )}
        </div>

        {!isCombo && <div>
          <div className="mb-1 text-sm font-medium">Sizes <span className="font-normal text-stone-500">(replace the price, e.g. Half / Full)</span></div>
          {variants.length > 0 && (
            <div className="mb-1 grid grid-cols-[1fr_5.5rem_5.5rem_5.5rem_2rem] gap-2 text-xs text-stone-500">
              <span>Size</span><span>Dine-in</span><span>Takeaway</span><span>Delivery</span><span />
            </div>
          )}
          <div className="space-y-1.5">
            {variants.map((r, idx) => {
              const set = (patch: Partial<PriceRow>) => setVariants(variants.map((x, j) => (j === idx ? { ...x, ...patch } : x)));
              return (
                <div key={idx} className="grid grid-cols-[1fr_5.5rem_5.5rem_5.5rem_2rem] gap-2">
                  <Input placeholder="Size name" value={r.name} onChange={(e) => set({ name: e.target.value })} />
                  {priceInput(r.price, (v) => set({ price: v }), `${r.name || "Size"} dine-in price`)}
                  {priceInput(r.takeaway, (v) => set({ takeaway: v }), `${r.name || "Size"} takeaway price`, "Same")}
                  {priceInput(r.delivery, (v) => set({ delivery: v }), `${r.name || "Size"} delivery price`, "Same")}
                  <Button type="button" variant="ghost" onClick={() => setVariants(variants.filter((_, j) => j !== idx))}>×</Button>
                </div>
              );
            })}
            <Button type="button" variant="ghost" onClick={() => setVariants([...variants, { name: "", price: "", takeaway: "", delivery: "" }])}>+ Add size</Button>
          </div>
        </div>}

        <div>
          <div className="mb-1 text-sm font-medium">Add-ons</div>
          <div className="space-y-1.5">
            {addons.map((r, idx) => (
              <div key={idx} className="flex gap-2">
                <Input placeholder="Add-on name" value={r.name} onChange={(e) => setAddons(addons.map((x, j) => (j === idx ? { ...x, name: e.target.value } : x)))} />
                <div className="w-28">{priceInput(r.price, (v) => setAddons(addons.map((x, j) => (j === idx ? { ...x, price: v } : x))), `${r.name || "Add-on"} price`)}</div>
                <Button type="button" variant="ghost" onClick={() => setAddons(addons.filter((_, j) => j !== idx))}>×</Button>
              </div>
            ))}
            <Button type="button" variant="ghost" onClick={() => setAddons([...addons, { name: "", price: "" }])}>+ Add</Button>
          </div>
        </div>
        <ErrorNote message={error} />
        <Button type="submit" className="w-full" disabled={photoBusy}>{photoBusy ? "Preparing photo…" : "Save"}</Button>
      </form>
    </Sheet>
  );
}

function ChipPicker({ label, options, value, onChange, tone }: {
  label: string; options: readonly { key: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; tone: "amber" | "green";
}) {
  const on = tone === "amber" ? "border-amber-400 bg-amber-50 text-amber-900" : "border-green-500 bg-green-50 text-green-800";
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const active = value.includes(o.key);
          return (
            <button key={o.key} type="button" aria-pressed={active}
              onClick={() => onChange(active ? value.filter((v) => v !== o.key) : [...value, o.key])}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium ${active ? on : "border-stone-200 text-stone-600"}`}>
              {o.label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Small tag line under a dish: diet tags, spice and allergens. */
function DishTags({ item }: { item: MenuItem }) {
  const parts = [
    ...(item.diet_tags ?? []).map(dietTagLabel),
    item.spice_level ? "🌶".repeat(item.spice_level) : null,
    item.allergens?.length ? `Contains: ${item.allergens.map(allergenLabel).join(", ")}` : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <div className="text-xs text-stone-500">{parts.join(" · ")}</div>;
}

/** When a category is served: all day, or between two times on chosen days (outlet's local time). */
function HoursSheet({ category, onClose, onSaved }: { category: MenuCategory; onClose: () => void; onSaved: () => void }) {
  const [allDay, setAllDay] = useState(!category.available_from);
  const [from, setFrom] = useState(category.available_from ?? "07:00");
  const [to, setTo] = useState(category.available_to ?? "11:00");
  const [days, setDays] = useState<number[]>(category.available_days ?? [1, 2, 3, 4, 5, 6, 7]);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    try {
      await api(`/menu/categories/${category.id}`, {
        method: "PATCH",
        body: {
          availableFrom: allDay ? null : from,
          availableTo: allDay ? null : to,
          availableDays: days.length === 7 ? null : days,
        },
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Sheet title={`When is ${category.name} served?`} onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          {[true, false].map((v) => (
            <button key={String(v)} type="button" onClick={() => setAllDay(v)}
              className={`rounded-lg border py-2 text-sm font-medium ${allDay === v ? "border-brand-500 bg-brand-50 text-brand-700" : "border-stone-200"}`}>
              {v ? "All day" : "Set hours"}
            </button>
          ))}
        </div>
        {!allDay && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="From"><Input type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="To" hint={from > to ? "Runs past midnight" : undefined}><Input type="time" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        )}
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-stone-700">Days</legend>
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAYS.map((d) => {
              const on = days.includes(d.n);
              return (
                <button key={d.n} type="button" aria-pressed={on}
                  onClick={() => setDays(on ? days.filter((x) => x !== d.n) : [...days, d.n].sort())}
                  className={`w-12 rounded-lg border py-1.5 text-sm ${on ? "border-brand-500 bg-brand-50 font-medium text-brand-700" : "border-stone-200 text-stone-500"}`}>
                  {d.short}
                </button>
              );
            })}
          </div>
        </fieldset>
        <p className="text-xs text-stone-500">Uses each outlet's local time. Outside these hours the dishes are hidden from the QR menu and can't be ordered.</p>
        <ErrorNote message={error} />
        <Button className="w-full" disabled={days.length === 0} onClick={save}>Save</Button>
      </div>
    </Sheet>
  );
}

/** Suggestions for every dish in a category, e.g. drinks with all main courses. A dish's own suggestions come first. */
function CategorySuggestSheet({ category, menu, onClose, onSaved }: { category: MenuCategory; menu: MenuCategory[]; onClose: () => void; onSaved: () => void }) {
  const [ids, setIds] = useState<string[]>(category.suggest_ids ?? []);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet title={`Suggest with every ${category.name} dish`} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-stone-500">
          Shown as "Goes well with" when a guest or staff member adds any dish from {category.name}. A dish's own suggestions are shown first. Up to 4 are shown at a time.
        </p>
        <DishPicker menu={menu} value={ids} onChange={setIds} />
        <ErrorNote message={error} />
        <Button
          className="w-full"
          onClick={async () => {
            try {
              await api(`/menu/categories/${category.id}/suggestions`, { method: "PUT", body: { itemIds: ids } });
              onSaved();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          Save
        </Button>
      </div>
    </Sheet>
  );
}
