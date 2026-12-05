// Offline pricing for the counter: the same arithmetic as the server, so a bill printed offline matches what the
// server would have charged. The API's tests compare these functions with the server's on many random orders
// (apps/api/test/offline.test.ts), so the two can't drift apart unnoticed.

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Same as computeTotals in packages/shared: prices exclude GST; discount before tax; tax per line; service charge
 *  on dine-in only (not taxed); the total rounds to the rupee. */
function computeTotals(lines, discountPct, type, serviceChargePct) {
  const pct = Number(discountPct) / 100;
  let subtotal = 0;
  let tax = 0;
  for (const l of lines) {
    const addonTotal = (l.addons || []).reduce((s, a) => s + Number(a.price), 0);
    const gross = l.qty * (Number(l.unitPrice) + addonTotal);
    subtotal += gross;
    tax += round2(gross * (1 - pct) * Number(l.taxRate) / 100);
  }
  subtotal = round2(subtotal);
  const discount = round2(subtotal * pct);
  const serviceCharge = type === "dine_in" ? round2((subtotal - discount) * Number(serviceChargePct) / 100) : 0;
  const raw = round2(subtotal - discount + serviceCharge + tax);
  const total = Math.round(raw);
  return { subtotal, discount, serviceCharge, tax: round2(tax), roundOff: round2(total - raw), total };
}

/** Same as priceForChannel in packages/shared: takeaway/delivery may have their own price; dine-in never. */
function priceForChannel(normal, channelPrices, channel) {
  const special = channel === "dine_in" ? undefined : channelPrices && channelPrices[channel];
  return special !== undefined && special !== null ? Number(special) : Number(normal);
}

/**
 * A line as the server prices it: the item's price for this outlet (its override already applied in the snapshot),
 * or the size's price, for the order's channel; chosen add-ons at their price.
 */
function priceLine(item, { variantId, addonIds, qty, notes }, channel) {
  let unitPrice = priceForChannel(item.price, item.channel_prices, channel);
  let variantName = null;
  if (item.variants && item.variants.length) {
    const v = item.variants.find((x) => x.id === variantId);
    if (!v) throw new Error(`Choose a size for ${item.name}`);
    unitPrice = priceForChannel(v.price, v.channel_prices, channel);
    variantName = v.name;
  }
  const addons = [...new Set(addonIds || [])].map((id) => {
    const a = (item.addons || []).find((x) => x.id === id);
    if (!a) throw new Error(`Invalid add-on for ${item.name}`);
    return { id: a.id, name: a.name, price: Number(a.price) };
  });
  return {
    itemId: item.id, variantId: variantId || null, name: item.name, variantName, addons, qty,
    unitPrice, taxRate: Number(item.tax_rate), station: item.station, foodType: item.food_type, notes: notes ? String(notes).trim() || null : null,
  };
}

/**
 * Same as menu_category_open in the database: no days set = every day, a list = only those days (ISO weekdays,
 * Monday = 1; an empty list = never); a window that ends
 * before it starts runs past midnight; checked against today's weekday, in the outlet's time zone.
 */
function categoryOpen(cat, timezone, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: timezone || "Asia/Kolkata", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(now).map((p) => [p.type, p.value]));
  const isoDow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday];
  // No days set = every day; a list (even an empty one) = only those days, exactly like the database.
  if (Array.isArray(cat.available_days) && !cat.available_days.map(Number).includes(isoDow)) return false;
  if (!cat.available_from) return true;
  const t = `${parts.hour}:${parts.minute}`;
  const from = cat.available_from.slice(0, 5);
  const to = cat.available_to.slice(0, 5);
  return from <= to ? t >= from && t < to : t >= from || t < to;
}

module.exports = { computeTotals, priceForChannel, priceLine, categoryOpen, round2 };
