"use client";

import { PRODUCT_BRAND, type Branding } from "@ros/shared";
import { API_BASE } from "./api";

type Shade = 50 | 100 | 500 | 600 | 700;

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toHex = (rgb: number[]) => "#" + rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);

/** Tailwind-style shades from one brand colour (600 = the colour itself). */
export function brandPalette(hex: string): Record<Shade, string> {
  const base = /^#[0-9a-f]{6}$/i.test(hex) ? hexToRgb(hex) : hexToRgb(PRODUCT_BRAND.primaryColor);
  const white = [255, 255, 255];
  const black = [0, 0, 0];
  return {
    50: toHex(mix(base, white, 0.92)),
    100: toHex(mix(base, white, 0.82)),
    500: toHex(mix(base, white, 0.12)),
    600: toHex(base),
    700: toHex(mix(base, black, 0.18)),
  };
}

/** Recolours the whole app (Tailwind's brand-* utilities read these CSS variables). null = product colours. */
export function applyBrandColors(branding: Branding | null | undefined) {
  const root = document.documentElement;
  const shades: Shade[] = [50, 100, 500, 600, 700];
  if (!branding?.primaryColor) {
    for (const s of shades) root.style.removeProperty(`--color-brand-${s}`);
    return;
  }
  const p = brandPalette(branding.primaryColor);
  for (const s of shades) root.style.setProperty(`--color-brand-${s}`, p[s]);
}

export const logoSrc = (branding: Branding | null | undefined) => (branding?.logoUrl ? API_BASE + branding.logoUrl : null);
