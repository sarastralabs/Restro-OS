import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Restro OS",
  description: "One platform to run every restaurant: QR ordering, POS, kitchen, staff and reports.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
