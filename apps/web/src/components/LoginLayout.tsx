import type { ReactNode } from "react";
import { Logo } from "./ui";

/** Two-panel sign-in layout shared by the restaurant finder and each restaurant's login page. */
export function LoginLayout({ heading, children }: { heading?: string; children: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-gradient-to-br from-brand-600 to-brand-700 p-12 text-white lg:flex">
        <div className="flex items-center gap-2">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-white/15 font-bold">R</div>
          <span className="text-lg font-semibold">Restro OS</span>
        </div>
        <div>
          <h1 className="text-4xl font-semibold leading-tight">{heading ?? "Every table, every order, every outlet — one system."}</h1>
          <p className="mt-4 max-w-md text-white/80">QR ordering, POS, kitchen display, staff and reports in one place.</p>
        </div>
        <span />
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden"><Logo /></div>
          {children}
        </div>
      </div>
    </div>
  );
}
