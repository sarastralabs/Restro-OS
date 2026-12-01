"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { getRestaurantSession, homeFor, signInPath } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    const session = getRestaurantSession();
    router.replace(session ? homeFor(session.user) : signInPath());
  }, [router]);
  return null;
}
