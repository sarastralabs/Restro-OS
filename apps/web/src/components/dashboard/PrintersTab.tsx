"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { useOutlet } from "@/lib/outlet";
import { Badge, Button, Card, ErrorNote, Field, Input, Select, Toggle, formatDate } from "../ui";

interface Printer {
  id: string; name: string; connection: "network" | "system"; host: string | null; port: number; system_name: string | null;
  device_id: string | null; device_label: string | null; device_seen_at: string | null; paper_width: 58 | 80; stations: string[];
  prints_bills: boolean; copies: number; is_active: boolean;
}
interface Computer { id: string; label: string | null; agent_seen_at: string | null; system_printers: string[] }
interface Job { id: string; kind: string; title: string; status: "pending" | "printing" | "done" | "failed"; error: string | null; created_at: string; printed_at: string | null; printer_name: string }

const JOB_STATUS = {
  pending: { tone: "amber", text: "Waiting" },
  printing: { tone: "amber", text: "Printing" },
  done: { tone: "green", text: "Printed" },
  failed: { tone: "red", text: "Failed" },
} as const;

/** A computer's print agent counts as running if it checked in within the last minute. */
const online = (seen: string | null) => !!seen && Date.now() - new Date(seen).getTime() < 60_000;
const computerName = (c: { label: string | null } | undefined) => c?.label || "Unnamed computer";

/** Thermal printers per outlet: which station's KOTs and whether bills print on each, and the recent print log. */
export function PrintersTab() {
  const { outlets, outletId, setOutletId, error: outletError } = useOutlet();
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [computers, setComputers] = useState<Computer[]>([]);
  const [stations, setStations] = useState<string[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [editing, setEditing] = useState<Printer | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!outletId) return;
    try {
      const r = await api<{ printers: Printer[]; computers: Computer[]; stations: string[] }>(`/printers?outletId=${outletId}`);
      setPrinters(r.printers);
      setComputers(r.computers);
      setStations(r.stations);
      setJobs((await api<{ jobs: Job[] }>(`/print/jobs?outletId=${outletId}`)).jobs);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [outletId]);
  useEffect(() => { setEditing(null); load(); }, [load]);
  // Print results arrive from the desktop app; refresh the log while this tab is open.
  useEffect(() => {
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [load]);
  useLive((e) => { if (e.kind === "print" && e.outletId === outletId) load(); });

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    setNote(null);
    try {
      await fn();
      if (done) setNote(done);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {outlets.length > 1 && (
          <div className="w-64">
            <Select value={outletId ?? ""} onChange={(e) => setOutletId(e.target.value)} aria-label="Outlet">
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </div>
        )}
        {editing === null && <Button onClick={() => setEditing("new")}>+ Add printer</Button>}
      </div>
      <ErrorNote message={error ?? outletError} />
      {note && <p className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800 ring-1 ring-green-200">{note}</p>}

      {editing !== null && outletId && (
        <PrinterForm
          outletId={outletId}
          printer={editing === "new" ? null : editing}
          computers={computers}
          stations={stations}
          onCancel={() => setEditing(null)}
          onSaved={() => { setEditing(null); setNote("Printer saved. Use Test print to check it."); load(); }}
        />
      )}

      <Card title="Printers">
        {printers.length === 0 ? (
          <p className="text-sm text-stone-500">
            No printers yet. Bills and KOTs print from the browser until you add one. Thermal printers print through the Restro OS desktop app at this outlet.
          </p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {printers.map((p) => (
              <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 font-medium">
                    {p.name} {!p.is_active && <Badge>Off</Badge>}
                  </div>
                  <div className="text-sm text-stone-600">
                    {p.connection === "network"
                      ? <>Network · {p.host}:{p.port}{p.device_id ? ` · printed by ${computerName({ label: p.device_label })}` : " · any computer at this outlet"}</>
                      : <>USB / Bluetooth · “{p.system_name}” on {computerName({ label: p.device_label })}</>}
                    {" · "}{p.paper_width} mm{p.copies > 1 ? ` · ${p.copies} copies` : ""}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {p.stations.map((s) => <Badge key={s} tone="brand">KOT · {s}</Badge>)}
                    {p.prints_bills && <Badge tone="green">Bills</Badge>}
                  </div>
                  {p.device_id && !online(p.device_seen_at) && (
                    <p className="text-xs text-amber-700">Its computer is not printing right now: open the Restro OS app on {computerName({ label: p.device_label })}.</p>
                  )}
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => act(() => api(`/printers/${p.id}/test`, { method: "POST" }), `Test print sent to ${p.name}.`)}>Test print</Button>
                  <Button variant="secondary" onClick={() => setEditing(p)}>Edit</Button>
                  <Button variant="ghost" className="text-red-600" onClick={() => { if (window.confirm(`Remove the printer “${p.name}”?`)) act(() => api(`/printers/${p.id}`, { method: "DELETE" }), "Printer removed."); }}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Computers at this outlet">
        {computers.length === 0 ? (
          <p className="text-sm text-stone-500">No desktop computer is set up at this outlet yet. Set one up under Apps; it does the printing.</p>
        ) : (
          <ul className="divide-y divide-stone-100 text-sm">
            {computers.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {computerName(c)}
                  <span className="block text-xs text-stone-500">
                    Installed printers: {c.system_printers.length ? c.system_printers.join(", ") : "none reported yet"}
                  </span>
                </span>
                {online(c.agent_seen_at)
                  ? <Badge tone="green">Printing</Badge>
                  : <Badge>{c.agent_seen_at ? `Last seen ${formatDate(c.agent_seen_at)}` : "App not opened yet"}</Badge>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Recent prints">
        {jobs.length === 0 ? <p className="text-sm text-stone-500">Nothing printed yet.</p> : (
          <ul className="divide-y divide-stone-100 text-sm">
            {jobs.map((j) => (
              <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {j.title} <span className="text-stone-500">· {j.printer_name} · {formatDate(j.created_at)}</span>
                  {j.error && <span className="block text-xs text-red-700">{j.error}</span>}
                </span>
                <span className="flex items-center gap-2">
                  <Badge tone={JOB_STATUS[j.status].tone}>{JOB_STATUS[j.status].text}</Badge>
                  {j.status === "failed" && <Button variant="secondary" onClick={() => act(() => api(`/print/jobs/${j.id}/retry`, { method: "POST" }))}>Retry</Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function PrinterForm({ outletId, printer, computers, stations, onCancel, onSaved }: {
  outletId: string; printer: Printer | null; computers: Computer[]; stations: string[]; onCancel: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState(printer?.name ?? "");
  const [connection, setConnection] = useState<"network" | "system">(printer?.connection ?? "network");
  const [host, setHost] = useState(printer?.host ?? "");
  const [port, setPort] = useState(String(printer?.port ?? 9100));
  const [deviceId, setDeviceId] = useState(printer?.device_id ?? (printer ? "" : computers[0]?.id ?? ""));
  const [systemName, setSystemName] = useState(printer?.system_name ?? "");
  const [paper, setPaper] = useState<58 | 80>(printer?.paper_width ?? 80);
  const [picked, setPicked] = useState<string[]>(printer?.stations ?? []);
  const [bills, setBills] = useState(printer?.prints_bills ?? false);
  const [copies, setCopies] = useState(printer?.copies ?? 1);
  const [active, setActive] = useState(printer?.is_active ?? true);
  const [extra, setExtra] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const allStations = [...new Set([...stations, ...picked])];
  const installed = computers.find((c) => c.id === deviceId)?.system_printers ?? [];
  const toggle = (s: string) => setPicked((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const body = {
      name: name.trim(), connection, host: connection === "network" ? host.trim() : null, port: Number(port) || 9100,
      systemName: connection === "system" ? systemName.trim() : null,
      deviceId: deviceId || null, paperWidth: paper, stations: picked, printsBills: bills, copies, isActive: active,
    };
    try {
      if (printer) await api(`/printers/${printer.id}`, { method: "PUT", body });
      else await api("/printers", { method: "POST", body: { outletId, ...body } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={printer ? `Edit ${printer.name}` : "Add a printer"}>
      <form onSubmit={save} className="grid gap-4 md:grid-cols-2">
        <Field label="Name" hint="e.g. Kitchen, Bar, Billing">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
        </Field>
        <Field label="How it is connected">
          <Select value={connection} onChange={(e) => setConnection(e.target.value as "network" | "system")}>
            <option value="network">Network (LAN cable or Wi-Fi)</option>
            <option value="system">USB or Bluetooth, installed on a computer</option>
          </Select>
        </Field>

        {connection === "network" ? (
          <>
            <Field label="Printer IP address" hint="Printed on the printer's self-test page (hold FEED while switching it on).">
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.50" required />
            </Field>
            <Field label="Port" hint="Almost always 9100.">
              <Input type="number" min="1" max="65535" value={port} onChange={(e) => setPort(e.target.value)} />
            </Field>
            <Field label="Printed by" hint="Any computer that is on will print. Pick one only if the printer is on its own network.">
              <Select value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                <option value="">Any Restro OS computer at this outlet</option>
                {computers.map((c) => <option key={c.id} value={c.id}>{computerName(c)}</option>)}
              </Select>
            </Field>
          </>
        ) : (
          <>
            <Field label="Computer it is plugged into">
              <Select value={deviceId} onChange={(e) => { setDeviceId(e.target.value); setSystemName(""); }} required>
                <option value="" disabled>Choose a computer</option>
                {computers.map((c) => <option key={c.id} value={c.id}>{computerName(c)}</option>)}
              </Select>
            </Field>
            <Field
              label="Printer on that computer"
              hint={installed.length ? "As installed in Windows (or macOS). Install the printer's driver first." : "The list appears once the Restro OS app is open on that computer (it updates every 2 minutes). You can also type the name exactly."}
            >
              {installed.length ? (
                <Select value={systemName} onChange={(e) => setSystemName(e.target.value)} required>
                  <option value="" disabled>Choose a printer</option>
                  {[...new Set([...installed, ...(systemName ? [systemName] : [])])].map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
              ) : (
                <Input value={systemName} onChange={(e) => setSystemName(e.target.value)} placeholder="EPSON TM-T82" required />
              )}
            </Field>
          </>
        )}

        <Field label="Paper width">
          <Select value={paper} onChange={(e) => setPaper(Number(e.target.value) as 58 | 80)}>
            <option value={80}>80 mm (3 inch)</option>
            <option value={58}>58 mm (2 inch)</option>
          </Select>
        </Field>
        <Field label="Copies of each ticket">
          <Select value={copies} onChange={(e) => setCopies(Number(e.target.value))}>
            {[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </Field>

        <div className="space-y-2 md:col-span-2">
          <span className="block text-sm font-medium text-stone-700">What it prints</span>
          <div className="flex flex-wrap gap-2">
            {allStations.map((s) => (
              <label key={s} className={`cursor-pointer rounded-lg px-3 py-1.5 text-sm ring-1 ${picked.includes(s) ? "bg-brand-50 text-brand-800 ring-brand-300" : "ring-stone-200"}`}>
                <input type="checkbox" className="mr-1.5" checked={picked.includes(s)} onChange={() => toggle(s)} />
                KOTs for {s}
              </label>
            ))}
            <label className={`cursor-pointer rounded-lg px-3 py-1.5 text-sm ring-1 ${bills ? "bg-green-50 text-green-800 ring-green-300" : "ring-stone-200"}`}>
              <input type="checkbox" className="mr-1.5" checked={bills} onChange={(e) => setBills(e.target.checked)} />
              Bills
            </label>
          </div>
          <div className="flex items-end gap-2">
            <div className="w-56">
              <Field label="Another station" hint="Stations come from the menu (dish → kitchen station).">
                <Input value={extra} onChange={(e) => setExtra(e.target.value.toLowerCase())} placeholder="e.g. dessert" pattern="[a-z][a-z_]{1,20}" />
              </Field>
            </div>
            <Button type="button" variant="secondary" disabled={!/^[a-z][a-z_]{1,20}$/.test(extra)} onClick={() => { if (!picked.includes(extra)) setPicked([...picked, extra]); setExtra(""); }}>Add</Button>
          </div>
        </div>

        <div className="flex items-center gap-3 md:col-span-2">
          <Toggle checked={active} onChange={setActive} label="Printer on" />
          <span className="text-sm text-stone-600">{active ? "On: tickets print here" : "Off: nothing prints here"}</span>
        </div>

        <div className="md:col-span-2"><ErrorNote message={error} /></div>
        <div className="flex gap-2 md:col-span-2">
          <Button disabled={busy}>{busy ? "Saving…" : "Save printer"}</Button>
          <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}
