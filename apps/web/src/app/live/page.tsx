"use client";

import { AppShell } from "@/components/AppShell";
import { LiveTab } from "@/components/dashboard/LiveTab";

// Also in the desktop app (counter PIN): every running table and takeaway order, where its food is, and its bill.
const ROLES = ["owner" as const, "manager" as const, "cashier" as const];

export default function LivePage() {
  return (
    <AppShell roles={ROLES} wide>
      {() => (
        <div className="space-y-4">
          <h1 className="text-xl font-semibold">Live tables</h1>
          <LiveTab />
        </div>
      )}
    </AppShell>
  );
}
