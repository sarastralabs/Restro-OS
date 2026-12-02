import { useCallback, useEffect, useMemo, useState } from "react";
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Button, ErrorText, FoodDot } from "../components/ui";
import { api } from "../lib/api";
import { API_URL, colors, inr } from "../lib/config";
import { useLive } from "../lib/live";
import { useTheme } from "../lib/theme";
import type { CartLine, ComboOption, MenuAddon, MenuCategory, MenuItem, MenuVariant, Order, OrderItem } from "../lib/types";
import { allergenLabel, comboText, isFixedGroup, itemTotal, linePrice, needsOptions, suggestionsFor } from "../lib/types";
import type { OpenTarget } from "./FloorScreen";

const STATUS: Record<string, { label: string; color: string }> = {
  pending: { label: "In kitchen", color: colors.amber },
  new: { label: "In kitchen", color: colors.amber },
  preparing: { label: "Cooking", color: colors.brand },
  ready: { label: "Ready to serve", color: colors.green },
  served: { label: "Served", color: colors.muted },
};

let seq = 0;

/** One table: what's on it and where the food is, mark dishes served, add more items, ask for the bill. */
export function OrderScreen({ outletId, target, onBack }: { outletId: string; target: OpenTarget; onBack: () => void }) {
  const [orderId, setOrderId] = useState<string | null>("orderId" in target ? target.orderId : null);
  const [order, setOrder] = useState<Order | null>(null);
  const [menu, setMenu] = useState<MenuCategory[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [upsellChoosing, setUpsellChoosing] = useState<{ item: MenuItem; upsellOf: string } | null>(null);

  const loadOrder = useCallback(async () => {
    if (!orderId) return;
    try {
      const r = await api<{ order: Order }>(`/orders/${orderId}`);
      setOrder(r.order);
      // Paid or cancelled elsewhere (e.g. at the counter): nothing left to do here.
      if (r.order.status === "paid" || r.order.status === "cancelled") onBack();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [orderId, onBack]);

  useEffect(() => { loadOrder(); }, [loadOrder]);
  useEffect(() => { api<{ categories: MenuCategory[] }>(`/menu?outletId=${outletId}`).then((r) => setMenu(r.categories)).catch(() => {}); }, [outletId]);
  useLive(loadOrder);

  async function run(fn: () => Promise<{ order?: Order } | void>) {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r && r.order) setOrder(r.order);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const send = () =>
    run(async () => {
      const items = cart.map((l) => ({ itemId: l.item.id, variantId: l.variant?.id, addonIds: l.addons.map((a) => a.id), qty: l.qty, notes: l.notes.trim() || undefined, upsellOf: l.upsellOf,
        combo: l.combo?.map((g) => ({ groupId: g.groupId, itemIds: g.options.map((o) => o.item_id) })) }));
      const r = orderId
        ? await api<{ order: Order }>(`/orders/${orderId}/items`, { method: "POST", body: { items } })
        : await api<{ order: Order }>("/orders", { method: "POST", body: { outletId, type: "dine_in", tableId: "tableId" in target ? target.tableId : undefined, items } });
      setOrderId(r.order.id);
      setCart([]);
      return r;
    });

  const live = order?.items.filter((i) => i.status !== "void") ?? [];
  const inKitchen = live.filter((i) => i.status === "new" || i.status === "preparing").length;
  const ready = live.filter((i) => i.status === "ready").length;
  const cooking = live.filter((i) => i.status === "preparing").length;
  const screen = !!order?.kitchen_screen;
  const servable = screen ? ready : inKitchen + ready;
  const cartTotal = cart.reduce((s, l) => s + linePrice(l), 0);
  const isOpen = !order || order.status === "open";
  const theme = useTheme();
  // "Goes well with" for the dishes being added now, newest first; nothing already on the order.
  const suggestions = isOpen && cart.length
    ? suggestionsFor(menu, [...new Set([...cart].reverse().map((l) => l.item.id))], [...cart.map((l) => l.item.id), ...live.map((i) => i.item_id)])
    : [];
  const addUpsell = (item: MenuItem, upsellOf: string, variant: MenuVariant | null = null, addons: MenuAddon[] = [], combo?: CartLine["combo"]) =>
    setCart((c) => [...c, { key: `m${++seq}`, item, variant, addons, qty: 1, notes: "", upsellOf, combo }]);

  return (
    <View style={{ flex: 1 }}>
      <View style={st.header}>
        <Button title="‹ Tables" variant="ghost" onPress={onBack} style={{ paddingHorizontal: 4 }} />
        <View style={{ alignItems: "flex-end" }}>
          <Text style={st.title}>Table {target.tableName}</Text>
          <Text style={st.muted}>{order ? `#${order.order_no} · ${order.status === "billed" ? "Bill printed" : "Open"}` : "New order"}</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 140 }}>
        <ErrorText message={error} />

        {isOpen && inKitchen + ready > 0 && (
          <View style={st.accept}>
            <Text style={{ fontWeight: "600", color: "#92400e", marginBottom: 8 }}>
              {[
                screen && cooking ? [inKitchen - cooking ? `${inKitchen - cooking} not started` : "", `${cooking} cooking`].filter(Boolean).join(" · ") : inKitchen ? `${inKitchen} in kitchen` : "",
                ready ? `${ready} ready to serve` : "",
              ].filter(Boolean).join(" · ")}
            </Text>
            {servable > 0 && (
              <Button title={screen ? "Serve all ready" : "All served"} variant="secondary" onPress={() => run(() => api(`/orders/${orderId}/served`, { method: "POST" }))} busy={busy} />
            )}
          </View>
        )}

        {live.map((i) => (
          <ItemRow
            key={i.id}
            i={i}
            kitchenScreen={screen}
            onServe={() => run(async () => { await api(`/kds/items/${i.id}`, { method: "PATCH", body: { status: "served" } }); await loadOrder(); })}
            onReject={() => run(() => api(`/orders/${orderId}/items/${i.id}/void`, { method: "POST", body: { reason: "Cancelled by waiter" } }))}
          />
        ))}

        {cart.length > 0 && (
          <View style={[st.cart, { backgroundColor: theme.brandSoft, borderColor: theme.brand + "55" }]}>
            <Text style={[st.cartTitle, { color: theme.brandDark }]}>NEW ITEMS</Text>
            {cart.map((l) => (
              <View key={l.key} style={st.cartRow}>
                <View style={{ flex: 1 }}>
                  <Text style={st.itemName}>{l.item.name}{l.variant ? ` · ${l.variant.name}` : ""}</Text>
                  {l.combo && <Text style={st.muted}>{l.combo.flatMap((g) => g.options.map((o) => o.name)).join(", ")}</Text>}
                  {l.addons.length > 0 && <Text style={st.muted}>+ {l.addons.map((a) => a.name).join(", ")}</Text>}
                  <TextInput
                    placeholder="Note for kitchen"
                    placeholderTextColor={colors.muted}
                    value={l.notes}
                    onChangeText={(v) => setCart((c) => c.map((x) => (x.key === l.key ? { ...x, notes: v } : x)))}
                    style={st.note}
                    maxLength={200}
                  />
                </View>
                <Stepper value={l.qty} onChange={(n) => setCart((c) => (n === 0 ? c.filter((x) => x.key !== l.key) : c.map((x) => (x.key === l.key ? { ...x, qty: n } : x))))} />
              </View>
            ))}
            {suggestions.length > 0 && (
              <View style={st.suggest}>
                <Text style={st.muted}>Suggest to the table</Text>
                <View style={st.suggestRow}>
                  {suggestions.map((s) => (
                    <Pressable
                      key={s.item.id}
                      accessibilityLabel={`Add ${s.item.name}`}
                      onPress={() => (needsOptions(s.item) ? setUpsellChoosing(s) : addUpsell(s.item, s.upsellOf))}
                      style={[st.suggestChip, { borderColor: theme.brand + "66" }]}
                    >
                      <FoodDot type={s.item.food_type} />
                      <Text style={{ color: colors.ink, fontWeight: "600", fontSize: 13 }}>+ {s.item.name}</Text>
                      <Text style={st.muted}>{inr(s.item.variants[0]?.price ?? s.item.price)}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}
          </View>
        )}

        {!order && cart.length === 0 && <Text style={[st.muted, { textAlign: "center", marginTop: 40 }]}>Tap “Add items” to start this table's order.</Text>}

        {order && Number(order.total) > 0 && (
          <View style={st.totals}>
            <Row label="Subtotal" value={order.subtotal} />
            {Number(order.discount) > 0 && <Row label="Discount" value={-Number(order.discount)} />}
            {Number(order.service_charge) > 0 && <Row label="Service charge" value={order.service_charge} />}
            <Row label="GST" value={order.tax_total} />
            <Row label="Total" value={order.total} strong />
          </View>
        )}
      </ScrollView>

      <View style={st.footer}>
        {cart.length > 0 ? (
          <Button title={`Send to kitchen · ${inr(cartTotal)}`} onPress={send} busy={busy} />
        ) : isOpen ? (
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Button title="+ Add items" variant="secondary" onPress={() => setPicking(true)} style={{ flex: 1 }} />
            {order && live.length > 0 && (order.bill_requested ? (
              <View style={{ flex: 1, justifyContent: "center" }}>
                <Text style={{ textAlign: "center", color: colors.amber, fontWeight: "600" }}>Bill requested</Text>
                <Text style={[st.muted, { textAlign: "center", fontSize: 12 }]}>The counter will print it</Text>
              </View>
            ) : (
              // The waiter asks; the counter prints the bill and takes payment.
              <Button title="Request bill" onPress={() => run(() => api(`/orders/${orderId}/request-bill`, { method: "POST" }))} busy={busy} style={{ flex: 1 }} />
            ))}
          </View>
        ) : (
          <Text style={[st.muted, { textAlign: "center" }]}>Bill printed · the counter collects payment</Text>
        )}
      </View>

      <MenuPicker
        visible={picking}
        menu={menu}
        onClose={() => setPicking(false)}
        onAdd={(l) => setCart((c) => [...c, l])}
      />
      <OptionsModal
        item={upsellChoosing?.item ?? null}
        onClose={() => setUpsellChoosing(null)}
        onAdd={(v, a, combo) => { if (upsellChoosing) addUpsell(upsellChoosing.item, upsellChoosing.upsellOf, v, a, combo); setUpsellChoosing(null); }}
      />
    </View>
  );
}

function ItemRow({ i, kitchenScreen, onServe, onReject }: { i: OrderItem; kitchenScreen: boolean; onServe: () => void; onReject: () => void }) {
  const s = STATUS[i.status] ?? STATUS.new;
  return (
    <View style={st.itemRow}>
      <View style={{ paddingTop: 3 }}><FoodDot type={i.food_type} /></View>
      <View style={{ flex: 1 }}>
        <Text style={st.itemName}>{i.qty} × {i.name}{i.variant_name ? ` · ${i.variant_name}` : ""}</Text>
        {i.combo && i.combo.length > 0 && <Text style={st.muted}>{comboText(i.combo)}</Text>}
        {i.addons.length > 0 && <Text style={st.muted}>+ {i.addons.map((a) => a.name).join(", ")}</Text>}
        {i.notes ? <Text style={[st.muted, { fontStyle: "italic" }]}>“{i.notes}”</Text> : null}
        <Text style={{ color: s.color, fontSize: 12, fontWeight: "600", marginTop: 3 }}>{s.label}{i.kot_no ? ` · KOT ${i.kot_no}` : ""}</Text>
      </View>
      <View style={{ alignItems: "flex-end", gap: 6 }}>
        <Text style={{ color: colors.ink }}>{inr(itemTotal(i))}</Text>
        {(i.status === "ready" || (!kitchenScreen && (i.status === "new" || i.status === "preparing"))) && <Pressable onPress={onServe} style={st.pill}><Text style={st.pillText}>Served</Text></Pressable>}
        {/* Not started in the kitchen yet: the waiter can still cancel it (e.g. a guest's QR mistake). */}
        {i.status === "new" && <Pressable onPress={onReject}><Text style={{ color: colors.red, fontSize: 13 }}>Cancel</Text></Pressable>}
      </View>
    </View>
  );
}

function Row({ label, value, strong }: { label: string; value: number | string; strong?: boolean }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: strong ? 6 : 2 }}>
      <Text style={{ color: strong ? colors.ink : colors.muted, fontWeight: strong ? "700" : "400", fontSize: strong ? 16 : 14 }}>{label}</Text>
      <Text style={{ color: strong ? colors.ink : colors.muted, fontWeight: strong ? "700" : "400", fontSize: strong ? 16 : 14 }}>{inr(value)}</Text>
    </View>
  );
}

function Stepper({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <View style={st.stepper}>
      <Pressable accessibilityLabel="Less" onPress={() => onChange(Math.max(0, value - 1))} style={st.stepBtn}><Text style={st.stepText}>−</Text></Pressable>
      <Text style={{ minWidth: 22, textAlign: "center", fontWeight: "600", color: colors.ink }}>{value}</Text>
      <Pressable accessibilityLabel="More" onPress={() => onChange(Math.min(99, value + 1))} style={st.stepBtn}><Text style={st.stepText}>+</Text></Pressable>
    </View>
  );
}

/** Full-screen menu: search, categories, sizes and add-ons. */
function MenuPicker({ visible, menu, onClose, onAdd }: { visible: boolean; menu: MenuCategory[]; onClose: () => void; onAdd: (l: CartLine) => void }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const [choosing, setChoosing] = useState<MenuItem | null>(null);
  const [added, setAdded] = useState(0);

  // Categories outside their serving hours (e.g. Breakfast after 11:00) stay listed but can't be ordered.
  const closed = useMemo(() => new Map(menu.filter((c) => !c.open_now).map((c) => [c.id, c.available_from ? `${c.available_from}–${c.available_to}` : ""])), [menu]);
  const items = useMemo(() => {
    const query = q.trim().toLowerCase();
    return menu.flatMap((c) => c.items).filter((i) => i.is_active && (cat === "all" || i.category_id === cat) && (!query || i.name.toLowerCase().includes(query)));
  }, [menu, q, cat]);

  const add = (item: MenuItem, v: MenuVariant | null, a: MenuAddon[], combo?: CartLine["combo"]) => {
    onAdd({ key: `m${++seq}`, item, variant: v, addons: a, qty: 1, notes: "", combo });
    setAdded((n) => n + 1);
  };

  function pick(item: MenuItem) {
    if (!item.is_available || closed.has(item.category_id)) return;
    if (needsOptions(item)) setChoosing(item);
    else add(item, null, []);
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <View style={st.header}>
          <Text style={st.title}>Add items</Text>
          <Button title={added ? `Done (${added})` : "Done"} onPress={() => { setAdded(0); onClose(); }} style={{ minHeight: 40 }} />
        </View>
        <View style={{ padding: 12, gap: 10 }}>
          <TextInput placeholder="Search dishes" placeholderTextColor={colors.muted} value={q} onChangeText={setQ} style={st.search} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {[{ id: "all", name: "All" }, ...menu].map((c) => (
              <Pressable key={c.id} onPress={() => setCat(c.id)} style={[st.chip, cat === c.id && { backgroundColor: colors.ink, borderColor: colors.ink }]}>
                <Text style={{ color: cat === c.id ? "#fff" : colors.ink, fontWeight: "500" }}>{c.name}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 40, gap: 8 }}>
          {items.map((i) => (
            <Pressable key={i.id} onPress={() => pick(i)} disabled={!i.is_available || closed.has(i.category_id)} style={({ pressed }) => [st.menuItem, (!i.is_available || closed.has(i.category_id)) && { opacity: 0.45 }, pressed && { borderColor: colors.brand }]}>
              {i.photo_url ? <Image source={{ uri: API_URL + i.photo_url }} style={st.thumb} accessibilityIgnoresInvertColors /> : <FoodDot type={i.food_type} />}
              <View style={{ flex: 1 }}>
                <Text style={st.itemName}>{i.name}{i.spice_level ? " " + "🌶".repeat(i.spice_level) : ""}</Text>
                {i.allergens?.length ? <Text style={st.allergen}>Contains {i.allergens.map(allergenLabel).join(", ").toLowerCase()}</Text> : null}
                <Text style={st.muted}>{closed.has(i.category_id) ? `Not served now${closed.get(i.category_id) ? " · " + closed.get(i.category_id) : ""}` : !i.is_available ? "Sold out" : i.is_combo ? `Combo · ${i.combo_groups?.map((g) => g.name).join(" + ")}` : i.variants.length ? i.variants.map((v) => v.name).join(" / ") : i.addons.length ? "Add-ons" : ""}</Text>
              </View>
              <Text style={{ color: colors.ink }}>{inr(i.variants.length ? Math.min(...i.variants.map((v) => Number(v.price))) : i.price)}</Text>
            </Pressable>
          ))}
        </ScrollView>

        <OptionsModal item={choosing} onClose={() => setChoosing(null)} onAdd={(v, a, combo) => { if (choosing) add(choosing, v, a, combo); setChoosing(null); }} />
      </View>
    </Modal>
  );
}

/** Pick a size, add-ons, or a combo's dishes for one dish. */
function OptionsModal({ item, onClose, onAdd }: {
  item: MenuItem | null; onClose: () => void; onAdd: (v: MenuVariant | null, a: MenuAddon[], combo?: CartLine["combo"]) => void;
}) {
  const [variant, setVariant] = useState<MenuVariant | null>(null);
  const [addons, setAddons] = useState<MenuAddon[]>([]);
  const [picks, setPicks] = useState<Record<string, ComboOption[]>>({});
  const groups = item?.combo_groups ?? [];
  useEffect(() => {
    setVariant(item?.variants[0] ?? null);
    setAddons([]);
    setPicks(Object.fromEntries((item?.combo_groups ?? []).map((g) => [g.id, isFixedGroup(g) ? [g.options[0]] : []])));
  }, [item]);
  const missing = groups.find((g) => (picks[g.id]?.length ?? 0) < g.min);
  const toggle = (gid: string, max: number, o: ComboOption) => setPicks((p) => {
    const cur = p[gid] ?? [];
    if (cur.some((x) => x.item_id === o.item_id)) return { ...p, [gid]: cur.filter((x) => x.item_id !== o.item_id) };
    if (max === 1) return { ...p, [gid]: [o] };
    return cur.length >= max ? p : { ...p, [gid]: [...cur, o] };
  });
  return (
    <Modal visible={!!item} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={st.backdrop} onPress={onClose}>
        <Pressable style={st.sheet} onPress={() => {}}>
          <Text style={[st.title, { marginBottom: 12 }]}>{item?.name}</Text>
          <ScrollView style={{ maxHeight: 420 }}>
          {groups.map((g) => isFixedGroup(g) ? (
            <Text key={g.id} style={[st.muted, { marginBottom: 8 }]}>{g.name}: {g.options[0].name} (included)</Text>
          ) : (
            <View key={g.id} style={{ marginBottom: 6 }}>
              <Text style={{ fontWeight: "600", color: colors.ink, marginBottom: 6 }}>
                {g.name} <Text style={st.muted}>· {g.min === g.max ? `pick ${g.max}` : g.min === 0 ? `up to ${g.max}` : `pick ${g.min}–${g.max}`}</Text>
              </Text>
              {g.options.map((o) => {
                const on = (picks[g.id] ?? []).some((x) => x.item_id === o.item_id);
                return (
                  <Pressable key={o.item_id} disabled={!o.is_available} onPress={() => toggle(g.id, g.max, o)}
                    style={[st.option, on && st.optionOn, !o.is_available && { opacity: 0.45 }]}>
                    <Text style={{ color: colors.ink }}>{g.max === 1 ? (on ? "◉" : "○") : on ? "☑" : "☐"} {o.name}</Text>
                    <Text style={st.muted}>{!o.is_available ? "Sold out" : Number(o.extra_price) ? `+ ${inr(o.extra_price)}` : ""}</Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
          {item?.variants.map((v) => (
            <Pressable key={v.id} onPress={() => setVariant(v)} style={[st.option, variant?.id === v.id && st.optionOn]}>
              <Text style={{ color: colors.ink }}>{v.name}</Text><Text style={{ color: colors.ink }}>{inr(v.price)}</Text>
            </Pressable>
          ))}
          {item?.addons.map((a) => {
            const on = addons.some((x) => x.id === a.id);
            return (
              <Pressable key={a.id} onPress={() => setAddons((s) => (on ? s.filter((x) => x.id !== a.id) : [...s, a]))} style={[st.option, on && st.optionOn]}>
                <Text style={{ color: colors.ink }}>{on ? "☑" : "☐"} {a.name}</Text><Text style={{ color: colors.ink }}>+ {inr(a.price)}</Text>
              </Pressable>
            );
          })}
          </ScrollView>
          <Button
            title={missing ? `Choose ${missing.name.toLowerCase()}` : "Add"}
            disabled={!!missing}
            onPress={() => onAdd(variant, addons, groups.length ? groups.map((g) => ({ groupId: g.id, options: picks[g.id] ?? [] })) : undefined)}
            style={{ marginTop: 10 }}
          />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const st = StyleSheet.create({
  suggest: { marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderColor: "#fed7aa" },
  suggestRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6 },
  suggestChip: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "#fff", borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 12, paddingVertical: 10, backgroundColor: "#fff", borderBottomWidth: 1, borderColor: colors.line },
  title: { fontSize: 18, fontWeight: "700", color: colors.ink },
  muted: { color: colors.muted, fontSize: 13 },
  accept: { backgroundColor: colors.amberSoft, borderColor: "#fde68a", borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 12 },
  itemRow: { flexDirection: "row", gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.line },
  itemName: { fontSize: 15, fontWeight: "600", color: colors.ink },
  pill: { backgroundColor: colors.green, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  pillText: { color: "#fff", fontWeight: "600", fontSize: 13 },
  cart: { marginTop: 14, backgroundColor: colors.brandSoft, borderRadius: 14, padding: 12, borderWidth: 1, borderColor: "#fed7aa" },
  cartTitle: { fontSize: 11, fontWeight: "700", color: colors.brandDark, letterSpacing: 0.6, marginBottom: 4 },
  cartRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  note: { marginTop: 6, borderWidth: 1, borderColor: colors.line, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, fontSize: 13, backgroundColor: "#fff", color: colors.ink },
  stepper: { flexDirection: "row", alignItems: "center", backgroundColor: "#fff", borderRadius: 10, borderWidth: 1, borderColor: "#d6d3d1" },
  stepBtn: { paddingHorizontal: 12, paddingVertical: 8 },
  stepText: { fontSize: 18, color: colors.ink },
  totals: { marginTop: 16, backgroundColor: "#fff", borderRadius: 14, padding: 14, borderWidth: 1, borderColor: colors.line },
  footer: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 12, paddingBottom: 20, backgroundColor: "#fff", borderTopWidth: 1, borderColor: colors.line },
  search: { borderWidth: 1, borderColor: "#d6d3d1", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: "#fff", fontSize: 15, color: colors.ink },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: colors.line, backgroundColor: "#fff" },
  thumb: { width: 44, height: 44, borderRadius: 8 },
  allergen: { color: "#b45309", fontSize: 12, marginTop: 1 },
  menuItem: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#fff", borderRadius: 12, borderWidth: 1, borderColor: colors.line, padding: 14 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "flex-end" },
  sheet: { backgroundColor: "#fff", borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 32 },
  option: { flexDirection: "row", justifyContent: "space-between", borderWidth: 1.5, borderColor: colors.line, borderRadius: 12, padding: 12, marginBottom: 8 },
  optionOn: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
});
