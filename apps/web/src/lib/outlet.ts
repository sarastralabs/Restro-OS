"use client";

import { useEffect, useState } from "react";
import { api } from "./api";

export interface OutletInfo {
  id: string;
  name: string;
  code: string;
  city: string | null;
  is_active: boolean;
  service_charge_pct: string;
  qr_order_mode: "auto" | "approve";
  address: string | null;
  gstin: string | null;
}

const KEY = "ros.outlet";

/** The outlet this screen works on; remembered per device. */
export function useOutlet() {
  const [outlets, setOutlets] = useState<OutletInfo[]>([]);
  const [outletId, setOutletIdState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      const { outlets } = await api<{ outlets: OutletInfo[] }>("/outlets");
      const active = outlets.filter((o) => o.is_active);
      setOutlets(active);
      const saved = localStorage.getItem(KEY);
      setOutletIdState((cur) => {
        const pick = [cur, saved].find((id) => id && active.some((o) => o.id === id)) ?? active[0]?.id ?? null;
        return pick;
      });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => { reload(); }, []);

  const setOutletId = (id: string) => {
    localStorage.setItem(KEY, id);
    setOutletIdState(id);
  };

  return { outlets, outlet: outlets.find((o) => o.id === outletId) ?? null, outletId, setOutletId, error, reload };
}
