"use client";

/** This computer's outlet registration in the desktop app. */
export interface DesktopDevice {
  deviceToken: string;
  restaurant: { slug: string; name: string };
  /** counterCode: the outlet's Counter ID, e.g. 881000 (restaurant 88, outlet 1). */
  outlet: { code: string; name: string; counterCode?: string | null };
}

/** Set by the Restro OS desktop app's preload script (apps/desktop/preload.cjs). Absent in a normal browser. */
interface DesktopBridge {
  isDesktop: true;
  version: string;
  platform: string;
  getDevice?: () => Promise<DesktopDevice | null>;
  /** Tell the app this computer was removed in the dashboard: it forgets the registration and shows setup. */
  deviceInvalid?: () => void;
  /** Window title and taskbar icon; null = back to Restro OS. */
  setBranding?: (b: { name: string; logoUrl: string | null } | null) => void;
}

declare global {
  interface Window {
    restroDesktop?: DesktopBridge;
  }
}

export function isDesktopApp(): boolean {
  return typeof window !== "undefined" && window.restroDesktop?.isDesktop === true;
}

export async function getDesktopDevice(): Promise<DesktopDevice | null> {
  if (!isDesktopApp() || !window.restroDesktop?.getDevice) return null;
  return (await window.restroDesktop.getDevice()) ?? null;
}

export function reportDeviceInvalid() {
  window.restroDesktop?.deviceInvalid?.();
}

/** API messages that mean this computer is no longer registered. */
export const isDeviceGoneError = (message: string) => /not set up for Restro OS|has been removed from Restro OS/i.test(message);

export function setDesktopBranding(b: { name: string; logoUrl: string | null } | null) {
  if (typeof window !== "undefined") window.restroDesktop?.setBranding?.(b);
}
