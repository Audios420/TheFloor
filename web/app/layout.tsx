import type { Metadata, Viewport } from "next";
import { SITE_NAME } from "@/lib/site";
import "./globals.css";
import "./mockup.css";
import "./extras.css";

export const metadata: Metadata = {
  title: SITE_NAME,
  description: "What Congress trades, from public STOCK Act disclosures.",
  robots: { index: false, follow: false },
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#000000",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark">
      <body>{children}</body>
    </html>
  );
}
