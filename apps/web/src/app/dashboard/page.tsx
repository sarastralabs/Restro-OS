"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  MANAGEABLE_ROLES,
  ROLE_LABELS,
  STAFF_ROLES,
  TENANT_ROLES,
  type FeatureKey,
  type Permission,
  type SessionUser,
  type TenantRole,
} from "@ros/shared";
import { AppShell } from "@/components/AppShell";
import { MenuTab } from "@/components/dashboard/MenuTab";
import { PaymentsTab } from "@/components/dashboard/PaymentsTab";
import { AppsTab } from "@/components/dashboard/AppsTab";
import { DayCloseTab } from "@/components/dashboard/DayCloseTab";
import { MonthlyTab } from "@/components/dashboard/MonthlyTab";
import { FeedbackTab } from "@/components/dashboard/FeedbackTab";
import { TeamTab } from "@/components/dashboard/TeamTab";
import { useLive } from "@/lib/live";
import { PrintersTab } from "@/components/dashboard/PrintersTab";
import { LiveTab } from "@/components/dashboard/LiveTab";
import { ReportsTab } from "@/components/dashboard/ReportsTab";
import { TablesTab } from "@/components/dashboard/TablesTab";
import { Badge, Button, Card, ErrorNote, Field, Input, Select, formatDate } from "@/components/ui";
import { api } from "@/lib/api";

interface Outlet {
  id: string; name: string; code: string; city: string | null; is_active: boolean; has_counter_pin?: boolean; outlet_no?: number; counter_code?: string | null;
  kitchen_screen?: boolean; has_kitchen_pin?: boolean;
}
interface StaffRow {
  id: string; name: string; email: string | null; role: TenantRole; is_active: boolean;
  has_pin: boolean; outlet_ids: string[]; last_login_at: string | null; staff_code: string | null;
}
interface RoleRow { role: TenantRole; permissions: Permission[]; customised: boolean }
interface LogRow { id: number; action: string; entity: string | null; actor_name: string | null; actor_role: string | null; created_at: string; meta: object }

const TENANT_ROLE_LIST = [...TENANT_ROLES];
type Tab = "live" | "reports" | "monthly" | "feedback" | "dayclose" | "menu" | "tables" | "payments" | "printers" | "apps" | "outlets" | "staff" | "team" | "roles" | "activity";

export default function DashboardPage() {
  return <AppShell roles={TENANT_ROLE_LIST}>{(user) => <Dashboard user={user} />}</AppShell>;
}

function Dashboard({ user }: { user: SessionUser }) {
  const can = (p: Permission) => user.permissions.includes(p);
  const feature = (f: FeatureKey) => !!user.entitlements?.features[f];
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: "live", label: "Live tables", show: can("orders.take") },
    { id: "reports", label: "Reports", show: can("reports.view") },
    { id: "monthly", label: "Monthly", show: can("reports.view") && feature("reports") },
    { id: "feedback", label: "Feedback", show: can("feedback.manage") && feature("feedback") },
    { id: "dayclose", label: "Day close", show: (user.role === "owner" || user.role === "manager") && feature("day_close") && (can("day.close") || can("reports.view")) },
    { id: "menu", label: "Menu", show: can("menu.view") },
    { id: "tables", label: feature("qr_ordering") ? "Tables & QR" : "Tables", show: can("tables.manage") },
    { id: "payments", label: "Payments", show: can("settings.manage") && feature("online_payments") },
    { id: "printers", label: "Printers", show: can("printers.manage") && feature("desktop_app") },
    { id: "apps", label: "Apps", show: (user.role === "owner" || user.role === "manager") && (feature("desktop_app") || feature("waiter_app")) },
    { id: "outlets", label: "Outlets", show: can("outlets.view") },
    { id: "staff", label: "Staff", show: can("users.view") },
    { id: "team", label: "Team", show: can("staff.manage") && feature("staff") },
    { id: "roles", label: "Roles & permissions", show: user.role === "owner" },
    { id: "activity", label: "Activity log", show: can("audit.view") },
  ];
  const visible = tabs.filter((t) => t.show);
  const [tab, setTab] = useState<Tab | undefined>(visible[0]?.id);
  // Low ratings waiting for a manager: shown on the Feedback tab from anywhere in the dashboard, live.
  const watchFeedback = can("feedback.manage") && feature("feedback");
  const [openAlerts, setOpenAlerts] = useState(0);
  const loadAlerts = useCallback(() => {
    if (!watchFeedback) return;
    api<{ open: number }>("/feedback/alerts/count").then((r) => setOpenAlerts(r.open)).catch(() => {});
  }, [watchFeedback]);
  useEffect(() => { loadAlerts(); }, [loadAlerts]);
  useLive((e) => { if (e.kind === "feedback") loadAlerts(); });

  if (!visible.length) return <StationPlaceholder user={user} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{user.tenantName}</h1>
        <p className="text-sm text-stone-500">
          {user.role === "owner" ? "All outlets" : `${user.outletIds.length} outlet${user.outletIds.length === 1 ? "" : "s"}`} · signed in as {ROLE_LABELS[user.role]}{user.tenantSlug ? <> · Restaurant ID <span className="font-mono font-medium text-stone-700">{user.tenantSlug.toUpperCase()}</span></> : null}
        </p>
      </div>
      <nav className="flex gap-1 overflow-x-auto border-b border-stone-200">
        {visible.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium ${tab === t.id ? "border-brand-600 text-brand-700" : "border-transparent text-stone-500 hover:text-stone-800"}`}
          >
            {t.label}
            {t.id === "feedback" && openAlerts > 0 && (
              <span className="ml-1.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[11px] font-semibold text-white" aria-label={`${openAlerts} low ratings to follow up`}>{openAlerts}</span>
            )}
          </button>
        ))}
      </nav>
      {tab === "live" && <LiveTab />}
      {tab === "reports" && <ReportsTab />}
      {tab === "monthly" && <MonthlyTab user={user} />}
      {tab === "feedback" && <FeedbackTab onAlertsChange={loadAlerts} />}
      {tab === "dayclose" && <DayCloseTab user={user} />}
      {tab === "menu" && <MenuTab canManage={can("menu.manage")} />}
      {tab === "tables" && <TablesTab canManageOutlet={can("outlets.manage")} qrEnabled={feature("qr_ordering")} />}
      {tab === "printers" && <PrintersTab />}
      {tab === "apps" && <AppsTab user={user} />}
      {tab === "payments" && <PaymentsTab />}
      {tab === "outlets" && <OutletsTab canManage={can("outlets.manage")} kitchenAllowed={feature("kitchen_display")} />}
      {tab === "staff" && <StaffTab user={user} />}
      {tab === "team" && <TeamTab user={user} />}
      {tab === "roles" && <RolesTab />}
      {tab === "activity" && <ActivityTab />}
    </div>
  );
}

function StationPlaceholder({ user }: { user: SessionUser }) {
  const station = { cashier: "POS billing", waiter: "Waiter app", kitchen: "Kitchen display" }[user.role as "cashier"] ?? "Station";
  return (
    <Card>
      <div className="py-10 text-center">
        <h1 className="text-xl font-semibold">Hi {user.name}</h1>
        <p className="mt-2 text-stone-500">You're signed in to {user.tenantName}. The {station} screen arrives in Phase 1.</p>
      </div>
    </Card>
  );
}

function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await api<T>(path));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [path]);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, setError, reload };
}

// Outlets ---------------------------------------------------------------------------
function OutletsTab({ canManage, kitchenAllowed }: { canManage: boolean; kitchenAllowed: boolean }) {
  const { data, error, setError, reload } = useLoad<{ outlets: Outlet[] }>("/outlets");
  const [adding, setAdding] = useState(false);

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      await api("/outlets", { method: "POST", body: { name: f.name, code: f.code, city: f.city || undefined, phone: f.phone || undefined } });
      setAdding(false);
      setError(null);
      reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function setKitchenScreen(o: Outlet, on: boolean) {
    try {
      await api(`/outlets/${o.id}`, { method: "PATCH", body: { kitchenScreen: on } });
      setError(null);
      reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function toggle(o: Outlet) {
    try {
      await api(`/outlets/${o.id}`, { method: "PATCH", body: { isActive: !o.is_active } });
      reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="space-y-4">
      <ErrorNote message={error} />
      {canManage && (
        <div className="flex justify-end">
          <Button onClick={() => setAdding((v) => !v)}>{adding ? "Close" : "+ Add outlet"}</Button>
        </div>
      )}
      {adding && (
        <Card title="New outlet">
          <form onSubmit={add} className="grid gap-4 md:grid-cols-5 md:items-end">
            <Field label="Name"><Input name="name" required /></Field>
            <Field label="Code"><Input name="code" required className="uppercase" /></Field>
            <Field label="City"><Input name="city" /></Field>
            <Field label="Phone"><Input name="phone" /></Field>
            <Button type="submit">Create</Button>
          </form>
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {data?.outlets.map((o) => (
          <Card key={o.id}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="font-semibold">{o.name}</div>
                <div className="mt-0.5 text-sm text-stone-500">Outlet {o.outlet_no} · {o.city ?? "—"}</div>
              </div>
              <Badge tone={o.is_active ? "green" : "stone"}>{o.is_active ? "Open" : "Closed"}</Badge>
            </div>
            <div className="mt-4 flex items-center justify-between">
              <span className="rounded bg-stone-100 px-2 py-0.5 font-mono text-xs">{o.code}</span>
              {canManage && <Button variant="ghost" onClick={() => toggle(o)}>{o.is_active ? "Deactivate" : "Activate"}</Button>}
            </div>
            {canManage && <OutletPin kind="counter" outlet={o} onSaved={reload} />}
            {canManage && kitchenAllowed && (
              <div className="mt-4 border-t border-stone-100 pt-3">
                <label className="flex items-start justify-between gap-3 text-sm">
                  <span>
                    <span className="block font-medium">Kitchen screen</span>
                    <span className="block text-xs text-stone-500">
                      {o.kitchen_screen ? "Cooks mark dishes Cooking and Ready on the kitchen screen; waiters mark Served." : "Off: orders go to the kitchen and waiters mark dishes Served."}
                    </span>
                  </span>
                  <input type="checkbox" className="mt-1 h-4 w-4 accent-brand-600" checked={!!o.kitchen_screen}
                    onChange={(e) => setKitchenScreen(o, e.target.checked)} aria-label={`Kitchen screen at ${o.name}`} />
                </label>
                {o.kitchen_screen && <OutletPin kind="kitchen" outlet={o} onSaved={reload} />}
              </div>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}

/** The PIN that signs in this outlet's desktop counter app. */
/** The outlet's counter PIN (opens the Counter in the desktop app) or kitchen PIN (opens the Kitchen screen). */
function OutletPin({ kind, outlet, onSaved }: { kind: "counter" | "kitchen"; outlet: Outlet; onSaved: () => void }) {
  const isSet = kind === "counter" ? outlet.has_counter_pin : outlet.has_kitchen_pin;
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/outlets/${outlet.id}/${kind}-pin`, { method: "PUT", body: { pin } });
      setEditing(false);
      setPin("");
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className={kind === "counter" ? "mt-4 border-t border-stone-100 pt-3" : "mt-3"}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <div>
          <div className="font-medium">{kind === "counter" ? "Counter PIN" : "Kitchen PIN"}</div>
          <div className="text-xs text-stone-500">
            {kind === "counter"
              ? <>Opens the Counter in the desktop app{outlet.counter_code ? <> · Counter ID <span className="font-mono">{outlet.counter_code}</span></> : null}</>
              : "Opens the Kitchen screen in the desktop app (same installer)"}
          </div>
        </div>
        {!editing && (
          <div className="flex items-center gap-2">
            {saved ? <Badge tone="green">Saved</Badge> : isSet ? <Badge tone="green">Set</Badge> : <Badge tone="amber">Not set</Badge>}
            <Button variant="secondary" onClick={() => setEditing(true)}>{isSet ? "Change" : "Set PIN"}</Button>
          </div>
        )}
      </div>
      {editing && (
        <form onSubmit={save} className="mt-2 flex items-center gap-2">
          <Input
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            pattern="\d{4,6}"
            maxLength={6}
            required
            placeholder="4–6 digits"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            aria-label={`${kind === "counter" ? "Counter" : "Kitchen"} PIN for ${outlet.name}`}
          />
          <Button type="submit">Save</Button>
          <Button type="button" variant="ghost" onClick={() => { setEditing(false); setPin(""); setError(null); }}>Cancel</Button>
        </form>
      )}
      <ErrorNote message={error} />
    </div>
  );
}

// Staff -----------------------------------------------------------------------------
function StaffTab({ user }: { user: SessionUser }) {
  const staff = useLoad<{ users: StaffRow[] }>("/users");
  const outlets = useLoad<{ outlets: Outlet[] }>("/outlets");
  const [adding, setAdding] = useState(false);
  const manageable = MANAGEABLE_ROLES[user.role].filter((r) => r !== "kitchen" || user.entitlements?.features.kitchen_display);
  const canManage = user.permissions.includes("users.manage") && manageable.length > 0;
  const outletName = (id: string) => outlets.data?.outlets.find((o) => o.id === id)?.code ?? "other";

  async function toggleActive(s: StaffRow) {
    try {
      await api(`/users/${s.id}`, { method: "PATCH", body: { isActive: !s.is_active } });
      staff.reload();
    } catch (err) {
      staff.setError((err as Error).message);
    }
  }

  return (
    <div className="space-y-4">
      <ErrorNote message={staff.error} />
      {canManage && (
        <div className="flex justify-end">
          <Button onClick={() => setAdding((v) => !v)}>{adding ? "Close" : "+ Add staff"}</Button>
        </div>
      )}
      {adding && outlets.data && (
        <StaffForm roles={manageable} outlets={outlets.data.outlets} onDone={() => { setAdding(false); staff.reload(); }} />
      )}
      <Card>
        <div className="-m-5 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="px-5 py-2.5">Name</th>
                <th className="px-5 py-2.5">Role</th>
                <th className="px-5 py-2.5">Sign-in</th>
                <th className="px-5 py-2.5">Outlets</th>
                <th className="px-5 py-2.5">Last sign-in</th>
                <th className="px-5 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {staff.data?.users.map((s) => (
                <tr key={s.id} className={s.is_active ? "" : "opacity-50"}>
                  <td className="px-5 py-3 font-medium">{s.name}</td>
                  <td className="px-5 py-3"><Badge tone={s.role === "owner" ? "brand" : "stone"}>{ROLE_LABELS[s.role]}</Badge></td>
                  <td className="px-5 py-3 text-stone-600">{s.staff_code && <span className="mr-1.5 rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs text-stone-800" title="Waiter ID for the waiter app">{s.staff_code}</span>}{[s.email, s.has_pin ? "PIN" : null].filter(Boolean).join(" · ")}</td>
                  <td className="px-5 py-3 text-stone-600">{s.role === "owner" ? "All" : s.outlet_ids.map(outletName).join(", ") || "—"}</td>
                  <td className="px-5 py-3 text-stone-600">{formatDate(s.last_login_at)}</td>
                  <td className="px-5 py-3 text-right">
                    {canManage && s.id !== user.id && manageable.includes(s.role) && (
                      <Button variant="ghost" onClick={() => toggleActive(s)}>{s.is_active ? "Deactivate" : "Reactivate"}</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function StaffForm({ roles, outlets, onDone }: { roles: readonly TenantRole[]; outlets: Outlet[]; onDone: () => void }) {
  const [role, setRole] = useState<TenantRole>(roles.includes("waiter") ? "waiter" : roles[0]);
  const [selected, setSelected] = useState<string[]>(outlets.length === 1 ? [outlets[0].id] : []);
  const [error, setError] = useState<string | null>(null);
  const isStaff = (STAFF_ROLES as readonly string[]).includes(role);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      await api("/users", {
        method: "POST",
        body: {
          name: f.name, role, phone: f.phone || undefined,
          email: f.email || undefined, password: f.password || undefined, pin: f.pin || undefined,
          outletIds: role === "owner" ? [] : selected,
        },
      });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card title="New staff member">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Name"><Input name="name" required /></Field>
          <Field label="Role">
            <Select value={role} onChange={(e) => setRole(e.target.value as TenantRole)}>
              {roles.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </Select>
          </Field>
          <Field label="Phone"><Input name="phone" /></Field>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {isStaff ? (
            <Field label="PIN" hint="4–6 digits, unique in your restaurant">
              <Input name="pin" inputMode="numeric" pattern="\d{4,6}" maxLength={6} required />
            </Field>
          ) : (
            <>
              <Field label="Email"><Input name="email" type="email" required /></Field>
              <Field label="Temporary password" hint="At least 8 characters"><Input name="password" type="password" minLength={8} required /></Field>
              <Field label="PIN (optional)" hint="For signing in at the POS"><Input name="pin" inputMode="numeric" pattern="\d{4,6}" maxLength={6} /></Field>
            </>
          )}
        </div>
        {role !== "owner" && (
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-stone-700">{role === "waiter" ? "Works at (one outlet: the Waiter ID is made from it)" : "Works at"}</legend>
            <div className="flex flex-wrap gap-2">
              {outlets.map((o) => (
                <label key={o.id} className={`cursor-pointer rounded-lg border px-3 py-1.5 text-sm ${selected.includes(o.id) ? "border-brand-500 bg-brand-50" : "border-stone-300"}`}>
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={selected.includes(o.id)}
                    onChange={(e) => setSelected((s) => (role === "waiter" ? (e.target.checked ? [o.id] : []) : e.target.checked ? [...s, o.id] : s.filter((x) => x !== o.id)))}
                  />
                  {o.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <ErrorNote message={error} />
        <div className="flex justify-end"><Button type="submit">Add</Button></div>
      </form>
    </Card>
  );
}

// Roles -----------------------------------------------------------------------------
function RolesTab() {
  const { data, error, setError, reload } = useLoad<{ roles: RoleRow[]; available: Permission[] }>("/roles");
  const [draft, setDraft] = useState<Record<string, Permission[]>>({});

  async function save(role: TenantRole, reset = false) {
    try {
      await api(`/roles/${role}`, { method: "PUT", body: reset ? { reset: true } : { permissions: draft[role] } });
      setDraft((d) => { const { [role]: _, ...rest } = d; return rest; });
      reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!data) return <ErrorNote message={error} />;
  const editable = data.roles.filter((r) => r.role !== "owner");

  return (
    <Card title="What each role can do" action={<span className="text-xs text-stone-500">Owners always have full access</span>}>
      <ErrorNote message={error} />
      <div className="-m-5 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
            <tr>
              <th className="px-5 py-2.5">Permission</th>
              {editable.map((r) => (
                <th key={r.role} className="px-3 py-2.5 text-center">
                  {ROLE_LABELS[r.role]}
                  {r.customised && <div className="font-normal normal-case text-brand-700">custom</div>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {data.available.map((p) => (
              <tr key={p}>
                <td className="px-5 py-2 font-mono text-xs">{p}</td>
                {editable.map((r) => {
                  const current = draft[r.role] ?? r.permissions;
                  return (
                    <td key={r.role} className="px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        aria-label={`${ROLE_LABELS[r.role]}: ${p}`}
                        className="h-4 w-4 accent-brand-600"
                        checked={current.includes(p)}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, [r.role]: e.target.checked ? [...current, p] : current.filter((x) => x !== p) }))
                        }
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <td className="px-5 py-3" />
              {editable.map((r) => (
                <td key={r.role} className="px-3 py-3 text-center">
                  {draft[r.role] ? (
                    <Button onClick={() => save(r.role)}>Save</Button>
                  ) : r.customised ? (
                    <Button variant="ghost" onClick={() => save(r.role, true)}>Reset</Button>
                  ) : null}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// Activity --------------------------------------------------------------------------
function ActivityTab() {
  const { data, error } = useLoad<{ logs: LogRow[] }>("/audit-logs?limit=100");
  return (
    <Card title="Recent activity">
      <ErrorNote message={error} />
      <ul className="-my-2 divide-y divide-stone-100">
        {data?.logs.map((l) => (
          <li key={l.id} className="flex items-center justify-between py-2.5 text-sm">
            <div>
              <span className="font-medium">{l.actor_name ?? "System"}</span>
              <span className="text-stone-500"> · {l.action.replace(".", " ").replace("_", " ")}</span>
            </div>
            <span className="text-stone-500">{formatDate(l.created_at)}</span>
          </li>
        ))}
        {data && data.logs.length === 0 && <li className="py-6 text-center text-stone-500">No activity yet.</li>}
      </ul>
    </Card>
  );
}
