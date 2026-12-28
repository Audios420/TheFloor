"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/", label: "Today", match: (p: string) => p === "/", icon: <><path d="M3 18a9 9 0 0 1 18 0" /><path d="M7.5 18a4.5 4.5 0 0 1 9 0" /></> },
  { href: "/trades", label: "Trades", match: (p: string) => p.startsWith("/trades"), icon: <path d="M4 6h16M4 12h16M4 18h10" /> },
  { href: "/members", label: "Members", match: (p: string) => p.startsWith("/members") || p.startsWith("/m/"), icon: <path d="M6 21V11M12 21V4M18 21v-7" /> },
  { href: "/stocks", label: "Stocks", match: (p: string) => p.startsWith("/stocks") || p.startsWith("/s/"), icon: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></> },
  { href: "/you", label: "You", match: (p: string) => p.startsWith("/you") || p.startsWith("/settings"), icon: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></> },
];

export default function TabBar() {
  const path = usePathname() || "/";
  return (
    <nav className="v-tabbar" aria-label="TheFloor">
      {TABS.map((t) => {
        const on = t.match(path);
        return (
          <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={on ? "is-on" : undefined}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{t.icon}</svg>
            <span>{t.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
