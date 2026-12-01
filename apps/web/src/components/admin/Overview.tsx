"use client";

import { useEffect, useState } from "react";
import { formatINR } from "@ros/shared";
import { api } from "@/lib/api";
import { Card, ErrorNote, Stat } from "../ui";

interface Stats {
  tenants: number; active_tenants: number; suspended_tenants: number; new_tenants_30d: number;
  outlets: number; users: number; mrr: string; orders_24h: number; gmv_24h: string;
  byPlan: { code: string; name: string; tenants: number }[];
}

export function Overview() {
  const [s, setS] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<Stats>("/admin/stats").then(setS).catch((e) => setError(e.message)); }, []);

  const total = Math.max(1, s?.tenants ?? 1);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Overview</h1>
        <p className="text-sm text-stone-500">The whole platform at a glance.</p>
      </div>
      <ErrorNote message={error} />
      {s && (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <Stat label="Active restaurants" value={`${s.active_tenants} / ${s.tenants}`} />
            <Stat label="Monthly recurring revenue" value={formatINR(s.mrr)} />
            <Stat label="Orders, last 24 h" value={s.orders_24h} />
            <Stat label="Restaurant sales, last 24 h" value={formatINR(s.gmv_24h)} />
            <Stat label="Outlets" value={s.outlets} />
            <Stat label="Staff accounts" value={s.users} />
            <Stat label="New restaurants, 30 days" value={s.new_tenants_30d} />
            <Stat label="Suspended" value={s.suspended_tenants} />
          </div>
          <Card title="Restaurants by plan">
            <div className="space-y-3">
              {s.byPlan.map((p) => (
                <div key={p.code} className="grid grid-cols-[140px_1fr_40px] items-center gap-3 text-sm">
                  <span className="font-medium">{p.name}</span>
                  <div className="h-2.5 rounded-full bg-stone-100">
                    <div className="h-2.5 rounded-full bg-brand-500" style={{ width: `${(p.tenants / total) * 100}%` }} />
                  </div>
                  <span className="text-right tabular-nums text-stone-600">{p.tenants}</span>
                </div>
              ))}
            </div>
            <p className="mt-4 text-xs text-stone-500">
              Revenue is the sum of plan prices for active restaurants. It is not invoiced yet.
            </p>
          </Card>
        </>
      )}
    </div>
  );
}
