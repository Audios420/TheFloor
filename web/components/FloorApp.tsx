"use client";
import { useEffect, useLayoutEffect, useRef } from "react";
import type React from "react";
import { G, stag } from "@/lib/motion";
import { NavProvider, TABS, useNav, type TabId } from "./nav";
import Feed from "./screens/Feed";
import Signals from "./screens/Signals";
import Leaderboard from "./screens/Leaderboard";
import Stocks from "./screens/Stocks";
import Alerts from "./screens/Alerts";
import Portfolio from "./screens/Portfolio";
import Member from "./screens/Member";
import Stock from "./screens/Stock";

const ICONS: Record<TabId, React.JSX.Element> = {
  feed: <path d="M4 6h16M4 12h16M4 18h10" />,
  signals: <><circle cx="12" cy="12" r="2" /><path d="M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2" /></>,
  leaders: <path d="M6 21V11M12 21V4M18 21v-7" />,
  stocks: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
  alerts: <><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></>,
  paper: <><path d="M12 3a9 9 0 1 0 9 9h-9Z" /><path d="M15 3.5A9 9 0 0 1 20.5 9H15Z" /></>,
};
const LABELS: Record<TabId, string> = { feed: "Feed", signals: "Signals", leaders: "Leaders", stocks: "Stocks", alerts: "Alerts", paper: "Portfolio" };

function TabBar() {
  const nav = useNav();
  return (
    <nav className="x-tabbar" aria-label="App">
      <p className="x-brand">Floor Report.</p>
      {TABS.map((t) => (
        <button key={t} type="button" aria-current={nav.tab === t ? "page" : undefined} onClick={() => nav.switchTab(t)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[t]}</svg>
          <span>{LABELS[t]}</span>
          {t === "alerts" && nav.unread > 0 && <span className="x-badge" aria-label={`${nav.unread} unread`}>{nav.unread > 99 ? "99+" : nav.unread}</span>}
        </button>
      ))}
      <p className="x-sidenote">Tracking only, no real money. Data from public STOCK Act disclosures. Not investment advice.
        <br /><br /><button type="button" className="x-src" style={{ all: "unset", cursor: "pointer", textDecoration: "underline" }}
          onClick={async () => { await fetch("/api/logout", { method: "POST" }); location.href = "/login"; }}>Sign out</button></p>
    </nav>
  );
}

/** "Floor Report." intro, about 1.5s, once per session, then the feed rises in. */
function Splash() {
  const nav = useNav();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const splash = ref.current!;
    const g = G();
    let seen = false;
    try { seen = sessionStorage.getItem("fr-splash") === "1"; sessionStorage.setItem("fr-splash", "1"); } catch {}
    const feedBody = document.querySelector("#feed .x-body");
    if (!g || seen) {
      splash.style.display = "none";
      nav.setReady(true);
      return;
    }
    splash.style.animation = "none";
    g.set(feedBody, { opacity: 0, y: 24 });
    const tl = g.timeline({ onComplete: () => { splash.style.display = "none"; } });
    tl.from(splash.querySelectorAll(".x-splash__title .x-w > span"), { yPercent: 110, duration: 0.7, stagger: 0.08, ease: "power4.out" }, 0.05)
      .from(splash.querySelectorAll(".x-splash__tag .x-w > span"), { yPercent: 110, opacity: 0, duration: 0.55, stagger: 0.1, ease: "power3.out" }, 0.35)
      .to(splash, { opacity: 0, scale: 1.04, duration: 0.38, ease: "power2.in" }, 1.15)
      .to(feedBody, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out", clearProps: "transform,opacity" }, 1.25)
      .add(() => { nav.setReady(true); stag(Array.from(document.querySelectorAll("#feed .x-trade")).slice(0, 8)); }, 1.3);
    const t = setTimeout(() => { if (tl.progress() < 1) tl.progress(1); }, 4000);
    return () => { clearTimeout(t); };
  }, []); // eslint-disable-line
  return (
    <div className="x-splash" ref={ref} aria-hidden="true">
      <p className="x-splash__title"><span className="x-w"><span>Floor</span></span> <span className="x-w"><span>Report.</span></span></p>
      <p className="x-splash__tag"><span className="x-w"><span>Every trade Congress makes.</span></span> <span className="x-w"><span style={{ color: "#fff" }}>In your pocket.</span></span></p>
    </div>
  );
}

function Shell() {
  return (
    <div className="page" id="top">
      <Splash />
      <div className="x-app" id="app">
        <TabBar />
        <main className="x-stage" id="stage">
          <Feed />
          <Signals />
          <Stocks />
          <Member />
          <Stock />
          <Leaderboard />
          <Alerts />
          <Portfolio />
        </main>
      </div>
    </div>
  );
}

export default function FloorApp() {
  return <NavProvider><Shell /></NavProvider>;
}
