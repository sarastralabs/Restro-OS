"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { useLive } from "./live";

export interface PrintProblem {
  id: string;
  kind: "kot" | "void" | "bill" | "test";
  title: string;
  status: "pending" | "printing" | "failed";
  error: string | null;
  created_at: string;
  printer_name: string;
}

export interface PrintStatus {
  /** Bills print on a thermal printer (otherwise through the browser). */
  billPrinter: boolean;
  /** Active printers at the outlet. */
  printers: number;
  /** Failed prints, and prints waiting more than 20 seconds (no computer is printing). */
  problems: PrintProblem[];
}

/**
 * The outlet's printing state. With `watch`, it refreshes on print events and every 15 seconds,
 * so a print nobody picked up (the printing computer is off) shows up too.
 */
export function usePrintStatus(outletId: string | null | undefined, opts: { watch?: boolean } = {}) {
  const [status, setStatus] = useState<PrintStatus | null>(null);
  const load = useCallback(async () => {
    if (!outletId) return;
    try {
      setStatus(await api<PrintStatus>(`/print/status?outletId=${outletId}`));
    } catch {
      setStatus(null);
    }
  }, [outletId]);

  useEffect(() => {
    load();
    if (!opts.watch) return;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load, opts.watch]);

  useLive((e) => {
    if (opts.watch && (e.kind === "print" || e.kind === "kot" || e.kind === "order") && (!e.outletId || e.outletId === outletId)) load();
  });

  return { status, reload: load };
}
