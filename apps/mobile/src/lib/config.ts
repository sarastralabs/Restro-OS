// API address. On a phone, localhost is the phone itself: set EXPO_PUBLIC_API_URL to the PC's LAN address
// in .env (e.g. http://192.168.1.20:4100) or to the hosted API in production.
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4100").replace(/\/$/, "");

export const colors = {
  brand: "#ea580c",
  brandDark: "#c2410c",
  brandSoft: "#fff7ed",
  ink: "#1c1917",
  muted: "#78716c",
  line: "#e7e5e4",
  bg: "#fafaf9",
  card: "#ffffff",
  green: "#15803d",
  greenSoft: "#f0fdf4",
  amber: "#d97706",
  amberSoft: "#fffbeb",
  red: "#dc2626",
};

export const inr = (n: number | string) => `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
