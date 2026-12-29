"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { TAB_HREFS, activeTab } from "./tabsCore";
import { SITE_NAME } from "@/lib/site";

const TABS = [
  { label: "Today", icon: <><path d="M3 18a9 9 0 0 1 18 0" /><path d="M7.5 18a4.5 4.5 0 0 1 9 0" /></> },
  { label: "Trades", icon: <path d="M4 6h16M4 12h16M4 18h10" /> },
  { label: "Members", icon: <path d="M6 21V11M12 21V4M18 21v-7" /> },
  { label: "Stocks", icon: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></> },
  { label: "You", icon: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></> },
];

export default function TabBar() {
  const on = activeTab(usePathname());
  return (
    <nav className="v-tabbar" aria-label="Main">
      <span className="v-tabbar__name" aria-hidden="true">{SITE_NAME}</span>
      {/* A gold mark that slides to the current tab; hidden on pages that belong to no tab. */}
      <span className={`v-tabbar__ind${on < 0 ? " is-off" : ""}`} style={{ "--tab": Math.max(0, on) } as React.CSSProperties} aria-hidden="true" />
      {TABS.map((t, i) => (
        <Link key={TAB_HREFS[i]} href={TAB_HREFS[i]} aria-current={on === i ? "page" : undefined} className={on === i ? "is-on" : undefined}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{t.icon}</svg>
          <span>{t.label}</span>
        </Link>
      ))}
    </nav>
  );
}
