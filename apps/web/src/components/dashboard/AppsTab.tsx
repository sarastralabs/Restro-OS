"use client";

import { useCallback, useEffect, useState } from "react";
import type { SessionUser } from "@ros/shared";
import { API_BASE, api } from "@/lib/api";
import { useOutlet } from "@/lib/outlet";
import { Badge, Button, Card, ErrorNote, Field, Input, Select, formatDate } from "../ui";

interface Installer { available: boolean; size?: number; builtAt?: string }
interface Prepared { url: string; fileName: string; setupCode: string; outlet: { name: string; code: string }; expiresInDays: number }
interface Device {
  id: string; label: string | null; status: "waiting" | "active" | "expired" | "revoked";
  outlet_name: string; outlet_code: string; activated_at: string | null; last_seen_at: string | null; created_at: string; created_by_name: string | null;
}

const STATUS = {
  waiting: { tone: "amber", text: "Waiting to be installed" },
  active: { tone: "green", text: "Active" },
  expired: { tone: "stone", text: "Code expired" },
  revoked: { tone: "red", text: "Removed" },
} as const;

/** Desktop app per outlet (counter/kitchen PC) and waiter app setup. */
export function AppsTab({ user }: { user: SessionUser }) {
  const f = user.entitlements?.features;
  const { outlets } = useOutlet();
  const [outletId, setOutletId] = useState("");
  const [label, setLabel] = useState("");
  const [installer, setInstaller] = useState<Installer | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDevices = useCallback(async () => {
    if (!f?.desktop_app) return;
    try {
      setDevices((await api<{ devices: Device[] }>("/devices")).devices);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [f?.desktop_app]);

  useEffect(() => {
    if (f?.desktop_app) api<Installer>("/downloads/desktop").then(setInstaller).catch((e) => setError(e.message));
    loadDevices();
  }, [f?.desktop_app, loadDevices]);

  useEffect(() => {
    if (!outletId && outlets[0]) setOutletId(outlets[0].id);
  }, [outlets, outletId]);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const p = await api<Prepared>("/downloads/desktop", { method: "POST", body: { outletId, label: label.trim() || undefined } });
      setPrepared(p);
      window.location.href = API_BASE + p.url;
      loadDevices();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(d: Device) {
    if (!confirm(`Remove ${d.label || "this computer"} (${d.outlet_name})? Anyone signed in on it is signed out, and it needs a new setup code to work again.`)) return;
    try {
      await api(`/devices/${d.id}`, { method: "DELETE" });
      loadDevices();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-5">
      <ErrorNote message={error} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Desktop app · counter and kitchen PC">
          {!f?.desktop_app ? (
            <p className="text-sm text-stone-500">The desktop app is not included in your plan. Contact Restro OS to add it.</p>
          ) : !installer?.available ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">The Windows installer is being prepared. Check back soon.</p>
          ) : (
            <div className="space-y-4 text-sm">
              <p className="text-stone-600">
                Each download is for <b>one outlet</b>. The computer sets itself up for that outlet when it is first opened, and only that outlet's staff can use it.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Outlet">
                  <Select value={outletId} onChange={(e) => setOutletId(e.target.value)}>
                    {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </Select>
                </Field>
                <Field label="Computer name (optional)">
                  <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Billing counter" maxLength={60} />
                </Field>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button onClick={download} disabled={busy || !outletId}>
                  ⬇ Download for {outlets.find((o) => o.id === outletId)?.name ?? "outlet"}
                </Button>
                <span className="text-xs text-stone-500">Windows · {installer.size ? `${Math.round(installer.size / 1_000_000)} MB` : ""}</span>
              </div>
              {prepared && (
                <div className="rounded-lg bg-stone-50 p-3 ring-1 ring-stone-200">
                  <div className="text-xs text-stone-500">Setup code for {prepared.outlet.name} (if the computer asks for it)</div>
                  <div className="mt-1 font-mono text-2xl font-semibold tracking-widest">{prepared.setupCode}</div>
                  <div className="mt-1 text-xs text-stone-500">
                    Works once, for {prepared.expiresInDays} days. Keep the downloaded file's name as it is: it carries this code.
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>

        <Card title="Waiter app · Android and iPhone">
          {!f?.waiter_app ? (
            <p className="text-sm text-stone-500">The waiter app is not included in your plan. Contact Restro OS to add it.</p>
          ) : (
            <div className="space-y-3 text-sm">
              <ol className="list-decimal space-y-1 pl-5 text-stone-600">
                <li>Add each waiter under <b>Staff</b> with a PIN. They get a <b>Waiter ID</b>, e.g. <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono">{(user.tenantSlug ?? "").replace(/^\D+/, "").slice(0, -4) || "88"}1001</code>.</li>
                <li>Install <b>Restro OS Waiter</b> on the waiter's phone.</li>
                <li>The waiter signs in with their Waiter ID and PIN. No other setup is needed on the phone.</li>
              </ol>
              <p className="text-xs text-stone-500">
                Waiter ID = restaurant number + outlet number + waiter number. Example: 881001 = restaurant 88, outlet 1, waiter 001.
              </p>
            </div>
          )}
        </Card>
      </div>

      {f?.desktop_app && (
        <Card title="Computers">
          {devices.length === 0 ? (
            <p className="text-sm text-stone-500">No computers yet. Download the desktop app for an outlet to add one.</p>
          ) : (
            <div className="-m-5 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
                  <tr>
                    <th className="px-5 py-2.5">Computer</th>
                    <th className="px-5 py-2.5">Outlet</th>
                    <th className="px-5 py-2.5">Status</th>
                    <th className="px-5 py-2.5">Last used</th>
                    <th className="px-5 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {devices.map((d) => (
                    <tr key={d.id} className={d.status === "revoked" || d.status === "expired" ? "opacity-60" : ""}>
                      <td className="px-5 py-3">
                        <div className="font-medium">{d.label || "Unnamed computer"}</div>
                        <div className="text-xs text-stone-500">Downloaded {formatDate(d.created_at)}{d.created_by_name ? ` by ${d.created_by_name}` : ""}</div>
                      </td>
                      <td className="px-5 py-3">{d.outlet_name}</td>
                      <td className="px-5 py-3"><Badge tone={STATUS[d.status].tone}>{STATUS[d.status].text}</Badge></td>
                      <td className="px-5 py-3 text-stone-600">{formatDate(d.last_seen_at)}</td>
                      <td className="px-5 py-3 text-right">
                        {(d.status === "active" || d.status === "waiting") && <Button variant="danger" onClick={() => revoke(d)}>Remove</Button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
