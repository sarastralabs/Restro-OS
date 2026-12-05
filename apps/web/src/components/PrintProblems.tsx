"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import type { PrintProblem } from "@/lib/printing";
import { Button } from "./ui";

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? "just now" : `${m} min ago`;
};

/** Prints that failed, or that no computer has picked up, with Retry and Dismiss. Shown at the counter. */
export function PrintProblems({ problems, onChange }: { problems: PrintProblem[]; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!problems.length) return null;

  async function act(id: string, action: "retry" | "dismiss") {
    setBusy(id);
    setError(null);
    try {
      await api(`/print/jobs/${id}/${action}`, { method: "POST" });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const stuck = problems.filter((p) => p.status !== "failed");
  return (
    <div className="space-y-2 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-900 ring-1 ring-red-200" role="alert">
      <div className="font-semibold">
        {problems.length} print{problems.length === 1 ? "" : "s"} need{problems.length === 1 ? "s" : ""} attention
      </div>
      {stuck.length > 0 && (
        <p className="text-xs text-red-800">
          Waiting prints mean no computer is printing for this outlet: check the Restro OS desktop app is open on the computer the printer is set up for.
        </p>
      )}
      <ul className="divide-y divide-red-100">
        {problems.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
            <span>
              <b>{p.title}</b> on {p.printer_name} · {ago(p.created_at)}
              <span className="block text-xs text-red-800">{p.status === "failed" ? p.error ?? "Failed" : "Not printed yet"}</span>
            </span>
            <span className="flex gap-2">
              <Button variant="secondary" disabled={busy === p.id} onClick={() => act(p.id, "retry")}>Retry</Button>
              <Button variant="ghost" disabled={busy === p.id} onClick={() => act(p.id, "dismiss")}>Dismiss</Button>
            </span>
          </li>
        ))}
      </ul>
      {error && <p className="text-xs">{error}</p>}
    </div>
  );
}
