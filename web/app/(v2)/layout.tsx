import type { Metadata, Viewport } from "next";
import { fontVars } from "@/app/fonts";
import TabBar from "@/components/v2/TabBar";
import { SITE_NAME } from "@/lib/site";
import "./v2.css";

export const metadata: Metadata = {
  title: SITE_NAME,
  description: "What Congress trades, from public STOCK Act disclosures.",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: SITE_NAME, statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#070A12" };

export default function V2Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`v2 ${fontVars}`}>
      <main className="v-main">{children}</main>
      <TabBar />
    </div>
  );
}
