"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { isDesktopApp } from "@/lib/desktop";

// Chromium's Navigation API (the desktop app runs Chromium); absent in some browsers.
type NavApi = { canGoBack: boolean; canGoForward: boolean; addEventListener: (t: string, f: () => void) => void; removeEventListener: (t: string, f: () => void) => void };
const navApi = () => (window as unknown as { navigation?: NavApi }).navigation;

/** Back / forward / reload for the desktop app, which has no browser toolbar. Renders nothing in a browser. */
export function DesktopNav() {
  const pathname = usePathname();
  const [show, setShow] = useState(false);
  const [can, setCan] = useState({ back: true, forward: false });

  useEffect(() => setShow(isDesktopApp()), []);
  useEffect(() => {
    const nav = navApi();
    if (!nav) return;
    // Next's router changes history inside a React insertion effect, and Chromium fires currententrychange right
    // there; React forbids state updates at that point, so read the new state just after the current work.
    let pending = false;
    const update = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        setCan((c) => (c.back === nav.canGoBack && c.forward === nav.canGoForward ? c : { back: nav.canGoBack, forward: nav.canGoForward }));
      });
    };
    update();
    nav.addEventListener("currententrychange", update);
    return () => nav.removeEventListener("currententrychange", update);
  }, [pathname]);

  if (!show) return null;
  const btn = "grid h-8 w-8 place-items-center rounded-md text-stone-600 hover:bg-stone-100 disabled:opacity-30 disabled:hover:bg-transparent";
  return (
    <div className="flex items-center gap-0.5" aria-label="Navigation">
      <button type="button" className={btn} title="Back (Alt+←)" aria-label="Back" disabled={!can.back} onClick={() => history.back()}>
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 4l-6 6 6 6" /></svg>
      </button>
      <button type="button" className={btn} title="Forward (Alt+→)" aria-label="Forward" disabled={!can.forward} onClick={() => history.forward()}>
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 4l6 6-6 6" /></svg>
      </button>
      <button type="button" className={btn} title="Reload (F5)" aria-label="Reload" onClick={() => location.reload()}>
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M16 10a6 6 0 1 1-2-4.5M16 3v4h-4" /></svg>
      </button>
    </div>
  );
}
