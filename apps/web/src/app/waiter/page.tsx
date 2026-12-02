"use client";

import { AppShell } from "@/components/AppShell";
import { ServiceScreen } from "@/components/ServiceScreen";

const ROLES = ["owner" as const, "manager" as const, "waiter" as const, "cashier" as const];

export default function WaiterPage() {
  return <AppShell roles={ROLES} wide>{(user) => <ServiceScreen user={user} mode="waiter" />}</AppShell>;
}
