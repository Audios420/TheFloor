import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./mockup.css";
import "./extras.css";

export const metadata: Metadata = {
  title: "Floor Report",
  description: "Private tracker for stock trades disclosed by U.S. Senators and Representatives.",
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
