// Demo sales history for Spice Garden: 13 months of paid orders (both outlets), so the Monthly dashboard,
// the PDF and the monthly email have something to show. Local development and demos only.
//
//   pnpm db:seed:history            adds the history (the 13 months before the current month)
//   pnpm db:seed:history --remove   removes it again (only rows this script wrote: notes = 'demo-history')
//
// Deterministic: the same run always writes the same orders. Busier at weekends and at dinner, growing month on month.
import pg from "pg";

const ownerUrl = process.env.OWNER_DATABASE_URL;
if (!ownerUrl) throw new Error("OWNER_DATABASE_URL is required");
const TAG = "demo-history";
const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();

try {
  if (process.argv.includes("--remove")) {
    const o = await client.query("delete from orders where notes = $1", [TAG]);
    const d = await client.query("delete from business_days where notes = $1", [TAG]);
    console.log(`removed ${o.rowCount} demo orders and ${d.rowCount} demo business days`);
  } else {
    const tenant = (await client.query("select id from tenants where slug = 'sg883456'")).rows[0];
    if (!tenant) throw new Error("Run pnpm db:seed first (Spice Garden not found)");
    if ((await client.query("select 1 from orders where notes = $1 limit 1", [TAG])).rows[0]) {
      throw new Error("Demo history is already there. Remove it first with --remove.");
    }
    const outlets = (await client.query("select id, code, outlet_no from outlets where tenant_id = $1 and is_active order by outlet_no", [tenant.id])).rows;
    const items = (await client.query(
      "select id, name, price, station, food_type from menu_items where tenant_id = $1 and is_active and not is_combo order by name", [tenant.id],
    )).rows.map((i) => ({ ...i, price: Number(i.price) }));
    const tables = new Map<string, string[]>();
    for (const o of outlets) tables.set(o.id, (await client.query("select id from dining_tables where outlet_id = $1 and is_active order by name", [o.id])).rows.map((r) => r.id));

    // Small seeded random generator (mulberry32), so every run is the same.
    let seed = 20261;
    const rnd = () => {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
    // Some dishes sell far more than others; a few barely sell.
    const weight = items.map((_, i) => (i % 7 === 3 ? 0.08 : 1 + ((i * 37) % 11) / 3));
    const pickItem = () => {
      let r = rnd() * weight.reduce((s, w) => s + w, 0);
      for (let i = 0; i < items.length; i++) { r -= weight[i]; if (r <= 0) return items[i]; }
      return items[0];
    };

    const now = new Date();
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)); // last day of the previous month
    const start = new Date(Date.UTC(end.getUTCFullYear() - 1, end.getUTCMonth(), 1)); // 13 months
    const totalDays = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    let orders = 0;
    await client.query("begin");
    for (let d = 0; d < totalDays; d++) {
      const date = new Date(start.getTime() + d * 86400000);
      const day = date.toISOString().slice(0, 10);
      const dow = (date.getUTCDay() + 6) % 7; // 0 = Monday
      const growth = 0.75 + (d / totalDays) * 0.5;
      for (const outlet of outlets) {
        if (dow === 0 && outlet.outlet_no === 2 && d % 3 === 0) continue; // Koramangala shuts some Mondays
        const base = outlet.outlet_no === 1 ? 26 : 16;
        const n = Math.round(base * growth * [0.8, 0.75, 0.8, 0.9, 1.15, 1.45, 1.3][dow] * (0.85 + rnd() * 0.3));
        await client.query(
          `insert into business_days (tenant_id, outlet_id, day, status, opened_at, closed_at, notes)
           values ($1, $2, $3::date, 'closed', ($3::date + time '11:00') at time zone 'Asia/Kolkata', ($3::date + time '23:30') at time zone 'Asia/Kolkata', $4)
           on conflict (outlet_id, day) do nothing`,
          [tenant.id, outlet.id, day, TAG],
        );
        for (let k = 0; k < n; k++) {
          const dinner = rnd() < 0.62;
          const hour = dinner ? 19 + Math.floor(rnd() * 4) : 12 + Math.floor(rnd() * 3);
          const minute = Math.floor(rnd() * 60);
          const typeRoll = rnd();
          const type = typeRoll < 0.62 ? "dine_in" : typeRoll < 0.84 ? "takeaway" : "delivery";
          const source = type === "dine_in" ? (rnd() < 0.3 ? "qr" : "waiter") : "pos";
          const guests = type === "dine_in" ? 1 + Math.floor(rnd() * 5) : null;
          const lines = Array.from({ length: type === "dine_in" ? 2 + Math.floor(rnd() * 4) : 1 + Math.floor(rnd() * 3) }, () => ({ item: pickItem(), qty: 1 + Math.floor(rnd() * 2) }));
          const subtotal = lines.reduce((s, l) => s + l.item.price * l.qty, 0);
          const discount = rnd() < 0.08 ? Math.round(subtotal * 0.1) : 0;
          const tax = Math.round((subtotal - discount) * 0.05 * 100) / 100;
          const raw = subtotal - discount + tax;
          const total = Math.round(raw);
          const created = `${day} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
          const stay = type === "dine_in" ? 35 + Math.floor(rnd() * 50) : 10;
          const cancelled = rnd() < 0.015;
          const o = (await client.query(
            `insert into orders (tenant_id, outlet_id, order_no, business_day, type, source, table_id, status, guests, subtotal, discount,
                                 discount_pct, tax_total, round_off, total, paid_total, notes, created_at, billed_at, closed_at, invoice_no)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
                     ($18::timestamp at time zone 'Asia/Kolkata'), ($18::timestamp at time zone 'Asia/Kolkata') + make_interval(mins => $19 - 5),
                     ($18::timestamp at time zone 'Asia/Kolkata') + make_interval(mins => $19), $20)
             returning id`,
            [tenant.id, outlet.id, 5000 + k, day, type, source, type === "dine_in" ? pick(tables.get(outlet.id)!) : null, cancelled ? "cancelled" : "paid",
              guests, subtotal, discount, discount ? 10 : 0, tax, Math.round((total - raw) * 100) / 100, total, cancelled ? 0 : total, TAG,
              created, stay, `${outlet.code}/${day.replaceAll("-", "").slice(2)}/D${String(k + 1).padStart(3, "0")}`],
          )).rows[0];
          for (const l of lines) {
            await client.query(
              `insert into order_items (tenant_id, order_id, item_id, name, qty, unit_price, tax_rate, station, food_type, status)
               values ($1,$2,$3,$4,$5,$6,5,$7,$8,$9)`,
              [tenant.id, o.id, l.item.id, l.item.name, l.qty, l.item.price, l.item.station, l.item.food_type, cancelled ? "void" : "served"],
            );
          }
          if (!cancelled) {
            const m = rnd();
            const method = m < 0.45 ? "upi" : m < 0.75 ? "cash" : m < 0.92 ? "card" : "online";
            await client.query("insert into payments (tenant_id, outlet_id, order_id, method, amount, status, created_at) values ($1,$2,$3,$4,$5,'captured', now())",
              [tenant.id, outlet.id, o.id, method, total]);
          }
          orders++;
        }
      }
    }
    // The seeded menu is newer than this history: date it back so its dishes count as "on the menu" in the reports.
    await client.query("update menu_items set created_at = least(created_at, $2::date) where tenant_id = $1", [tenant.id, start.toISOString().slice(0, 10)]);
    await client.query("commit");
    console.log(`added ${orders} demo orders from ${start.toISOString().slice(0, 10)} to ${end.toISOString().slice(0, 10)} (remove with --remove)`);
  }
} catch (e) {
  await client.query("rollback").catch(() => {});
  throw e;
} finally {
  await client.end();
}
