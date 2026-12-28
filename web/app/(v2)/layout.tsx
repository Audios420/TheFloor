import type { Metadata, Viewport } from "next";
import { Instrument_Serif, Inter, JetBrains_Mono } from "next/font/google";
import TabBar from "@/components/v2/TabBar";
import "./v2.css";

// Fonts are downloaded at build time and served from this app, so no request goes to Google from a visitor.
const serif = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--f-serif", display: "swap" });
const sans = Inter({ subsets: ["latin"], variable: "--f-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["500"], variable: "--f-mono", display: "swap" });

export const metadata: Metadata = {
  title: "TheFloor",
  description: "What Congress trades, from public STOCK Act disclosures.",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "TheFloor", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#070A12" };

export default function V2Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`v2 ${serif.variable} ${sans.variable} ${mono.variable}`}>
      <main className="v-main">{children}</main>
      <TabBar />
    </div>
  );
}
