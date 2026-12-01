"use client";

import QRCode from "qrcode";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useOutlet } from "@/lib/outlet";
import { Button, Card, ErrorNote, Field, Input, Select } from "../ui";

interface Table { id: string; name: string; area: string; seats: number; qr_token: string; is_active: boolean }

export function TablesTab({ canManageOutlet, qrEnabled }: { canManageOutlet: boolean; qrEnabled: boolean }) {
  const { outlets, outlet, outletId, setOutletId, reload: reloadOutlets } = useOutlet();
  const [tables, setTables] = useState<Table[]>([]);
  const [qrs, setQrs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  const load = useCallback(async () => {
    if (!outletId) return;
    try {
      const r = await api<{ tables: Table[] }>(`/tables?outletId=${outletId}`);
      setTables(r.tables);
      const entries = await Promise.all(r.tables.map(async (t) => [t.id, await QRCode.toDataURL(`${origin}/t/${t.qr_token}`, { margin: 1, width: 240 })] as const));
      setQrs(Object.fromEntries(entries));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId, origin]);
  useEffect(() => { load(); }, [load]);

  async function bulk(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      await api("/tables/bulk", { method: "POST", body: { outletId, prefix: f.prefix, from: Number(f.from), to: Number(f.to), area: f.area, seats: Number(f.seats) } });
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function saveSettings(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      await api(`/outlets/${outletId}`, { method: "PATCH", body: { serviceChargePct: Number(f.sc), qrOrderMode: f.mode } });
      await reloadOutlets();
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-60"><Select value={outletId ?? ""} onChange={(e) => setOutletId(e.target.value)}>{outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></div>
        {qrEnabled && <Button variant="secondary" disabled={!tables.length} onClick={() => { setPrinting(true); setTimeout(() => { window.print(); setPrinting(false); }, 100); }}>Print all QR codes</Button>}
      </div>
      <ErrorNote message={error} />

      <div className="grid gap-4 md:grid-cols-2">
        {!qrEnabled && <p className="rounded-lg bg-stone-100 p-3 text-sm text-stone-600 md:col-span-2">QR table ordering is not included in your plan. Tables still work for counter and waiter orders.</p>}
        {outlet && canManageOutlet && qrEnabled && (
          <Card title="Ordering settings">
            <form key={outlet.id + outlet.qr_order_mode + outlet.service_charge_pct} onSubmit={saveSettings} className="space-y-3">
              <Field label="Guest QR orders">
                <Select name="mode" defaultValue={outlet.qr_order_mode}>
                  <option value="approve">Staff approve first (recommended)</option>
                  <option value="auto">Send straight to the kitchen</option>
                </Select>
              </Field>
              <Field label="Service charge on dine-in (%)" hint="Optional in India; guests may ask to remove it">
                <Input name="sc" type="number" min={0} max={20} step="0.5" defaultValue={Number(outlet.service_charge_pct)} />
              </Field>
              <Button type="submit">Save</Button>
            </form>
          </Card>
        )}
        <Card title="Add tables">
          <form onSubmit={bulk} className="grid grid-cols-2 gap-3">
            <Field label="Prefix"><Input name="prefix" defaultValue="T" required /></Field>
            <Field label="Area"><Input name="area" defaultValue="Main" required /></Field>
            <Field label="From number"><Input name="from" type="number" min={1} defaultValue={tables.length + 1} required /></Field>
            <Field label="To number"><Input name="to" type="number" min={1} defaultValue={tables.length + 4} required /></Field>
            <Field label="Seats"><Input name="seats" type="number" min={1} max={50} defaultValue={4} required /></Field>
            <div className="flex items-end"><Button type="submit" className="w-full">Create tables</Button></div>
          </form>
        </Card>
      </div>

      <div id={printing ? "qr-sheet" : undefined} className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {tables.map((t) => (
          <div key={t.id} className={`flex flex-col items-center rounded-xl border border-stone-200 bg-white p-3 text-center shadow-sm ${t.is_active ? "" : "opacity-50"} break-inside-avoid`}>
            <div className="text-xs text-stone-500">{outlet?.name}</div>
            <div className="text-lg font-semibold">Table {t.name}</div>
            {qrEnabled && qrs[t.id] && <img src={qrs[t.id]} alt={`QR code for table ${t.name}`} className="my-2 h-36 w-36" />}
            {qrEnabled ? <div className="text-xs text-stone-500">Scan to see the menu & order</div> : <div className="text-xs text-stone-500">{t.seats} seats · {t.area}</div>}
            <div className="mt-2 flex gap-1 print:hidden">
              {qrEnabled && <a className="rounded-md px-2 py-1 text-xs font-medium text-brand-700 hover:bg-brand-50" href={`/t/${t.qr_token}`} target="_blank" rel="noreferrer">Open</a>}
              {qrEnabled && <button
                className="rounded-md px-2 py-1 text-xs text-stone-600 hover:bg-stone-100"
                onClick={async () => {
                  if (!confirm(`Make a new QR code for ${t.name}? The old printed code will stop working.`)) return;
                  await api(`/tables/${t.id}`, { method: "PATCH", body: { regenerateQr: true } });
                  load();
                }}
              >
                New code
              </button>}
              <button className="rounded-md px-2 py-1 text-xs text-stone-600 hover:bg-stone-100" onClick={async () => { await api(`/tables/${t.id}`, { method: "PATCH", body: { isActive: !t.is_active } }); load(); }}>
                {t.is_active ? "Disable" : "Enable"}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
