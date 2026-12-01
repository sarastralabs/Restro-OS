import { createContext, useContext, type ReactNode } from "react";
import { API_URL, colors } from "./config";

/** Restaurant branding as delivered by the API after sign-in (null = Restro OS). */
export interface Branding { displayName: string; primaryColor: string; logoUrl: string | null }

export interface Theme {
  brand: string;
  brandDark: string;
  brandSoft: string;
  name: string;
  logoUri: string | null;
}

export const PRODUCT_THEME: Theme = { brand: colors.brand, brandDark: colors.brandDark, brandSoft: colors.brandSoft, name: "Restro OS", logoUri: null };

const hex = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0");
function shade(color: string, toward: number, t: number) {
  const v = parseInt(color.slice(1), 16);
  const rgb = [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  return "#" + rgb.map((c) => hex(c + (toward - c) * t)).join("");
}

/** Sign-in screens use PRODUCT_THEME; after sign-in the restaurant's branding, if its plan includes it. */
export function themeFor(branding: Branding | null | undefined, restaurantName?: string | null): Theme {
  if (!branding) return PRODUCT_THEME;
  const c = /^#[0-9a-f]{6}$/i.test(branding.primaryColor) ? branding.primaryColor : colors.brand;
  return {
    brand: c,
    brandDark: shade(c, 0, 0.2),
    brandSoft: shade(c, 255, 0.92),
    name: branding.displayName || restaurantName || "Restro OS",
    logoUri: branding.logoUrl ? API_URL + branding.logoUrl : null,
  };
}

const ThemeContext = createContext<Theme>(PRODUCT_THEME);
export const ThemeProvider = ({ theme, children }: { theme: Theme; children: ReactNode }) => (
  <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>
);
export const useTheme = () => useContext(ThemeContext);
