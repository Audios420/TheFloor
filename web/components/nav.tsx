"use client";
// One full-screen app: tabs crossfade, member and stock pages push and pop (iOS-style), driven by GSAP.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { G } from "@/lib/motion";

export const TABS = ["feed", "signals", "leaders", "stocks", "alerts", "paper"] as const;
export type TabId = (typeof TABS)[number];
export type ScreenId = TabId | "member" | "stock";

type Listener = (id: ScreenId) => void;

export interface MirrorDraft { slug: string; name: string }

interface NavCtx {
  stack: ScreenId[];
  tab: TabId;
  memberSlug: string | null;
  stockTicker: string | null;
  mirrorDraft: MirrorDraft | null;
  setMirrorDraft: (d: MirrorDraft | null) => void;
  switchTab: (t: TabId) => void;
  openMember: (slug: string) => void;
  openStock: (ticker: string) => void;
  back: () => void;
  onShow: (fn: Listener) => () => void;
  ready: boolean;
  setReady: (b: boolean) => void;
  unread: number;
  setUnread: (n: number) => void;
}

const Ctx = createContext<NavCtx | null>(null);
export const useNav = () => useContext(Ctx)!;

/** Run `fn` each time screen `id` is shown. */
export function useOnShow(id: ScreenId, fn: () => void) {
  const nav = useNav();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => nav.onShow((s) => { if (s === id) ref.current(); }), [nav, id]);
}

const $ = (id: string) => document.getElementById(id) as HTMLElement | null;
const TITLES: Record<ScreenId, string> = {
  feed: "Feed", signals: "Signals", leaders: "Leaderboard", stocks: "Stocks", alerts: "Alerts", paper: "Portfolio", member: "Member", stock: "Stock",
};

export function NavProvider({ children }: { children: React.ReactNode }) {
  const stackRef = useRef<ScreenId[]>(["feed"]);
  const [stack, setStack] = useState<ScreenId[]>(["feed"]);
  const [memberSlug, setMemberSlug] = useState<string | null>(null);
  const [stockTicker, setStockTicker] = useState<string | null>(null);
  const [mirrorDraft, setMirrorDraft] = useState<MirrorDraft | null>(null);
  const [ready, setReady] = useState(false);
  const [unread, setUnread] = useState(0);
  const listeners = useRef(new Set<Listener>());
  const titles = useRef<Partial<Record<ScreenId, string>>>({});

  const emit = (id: ScreenId) => listeners.current.forEach((l) => l(id));
  const commit = (s: ScreenId[]) => { stackRef.current = s; setStack(s); };
  const top = () => stackRef.current[stackRef.current.length - 1];

  const all = () => Array.from(document.querySelectorAll<HTMLElement>(".x-screen"));
  const finish = () => {
    const g = G();
    const cur = top();
    if (g) g.killTweensOf(all());
    all().forEach((s) => {
      if (g) g.set(s, { clearProps: "transform,opacity,zIndex" });
      s.classList.toggle("is-active", s.id === cur);
    });
  };

  const swap = (from: ScreenId, to: ScreenId, kind: "tab" | "push" | "pop", dir = 1) => {
    const a = $(from), b = $(to);
    if (!a || !b) return;
    b.classList.add("is-active");
    if (a === b) return;
    const g = G();
    if (!g) { a.classList.remove("is-active"); return; }
    const done = () => { a.classList.remove("is-active"); g.set([a, b], { clearProps: "transform,opacity,zIndex" }); };
    if (kind === "tab") {
      g.set(b, { zIndex: 2 });
      g.to(a, { opacity: 0, x: -16 * dir, duration: 0.2, ease: "power1.in" });
      g.fromTo(b, { opacity: 0, x: 22 * dir }, { opacity: 1, x: 0, duration: 0.36, ease: "power2.out", onComplete: done });
    } else if (kind === "push") {
      g.set(b, { zIndex: 3 }); g.set(a, { zIndex: 2 });
      g.to(a, { xPercent: -28, opacity: 0.5, duration: 0.5, ease: "power3.out" });
      g.fromTo(b, { xPercent: 100 }, { xPercent: 0, duration: 0.5, ease: "power3.out", onComplete: done });
    } else {
      g.set(a, { zIndex: 3 }); g.set(b, { zIndex: 2 });
      g.fromTo(b, { xPercent: -28, opacity: 0.5 }, { xPercent: 0, opacity: 1, duration: 0.42, ease: "power3.out" });
      g.to(a, { xPercent: 100, duration: 0.42, ease: "power3.out", onComplete: done });
    }
  };

  const switchTab = useCallback((tab: TabId) => {
    const s = stackRef.current;
    if (s.length === 1 && s[0] === tab) {
      $(tab)?.scrollTo({ top: 0, behavior: G() ? "smooth" : "auto" });
      return;
    }
    finish();
    const from = top();
    const dir = TABS.indexOf(tab) >= TABS.indexOf(s[0] as TabId) ? 1 : -1;
    commit([tab]);
    swap(from, tab, "tab", dir);
    emit(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const push = (id: ScreenId) => {
    const from = top();
    finish();
    let s = stackRef.current;
    const i = s.indexOf(id);
    if (i > -1) s = s.slice(0, i);
    const next = [...s, id];
    commit(next);
    const el = $(id);
    if (!el) return;
    const label = titles.current[from] || TITLES[from];
    const lb = el.querySelector(".x-back-label"), bk = el.querySelector<HTMLElement>(".x-back");
    if (lb) lb.textContent = label;
    if (bk) bk.setAttribute("aria-label", "Back to " + label);
    el.scrollTop = 0;
    el.classList.remove("is-scrolled");
    if (from !== id) swap(from, id, "push");
    try { history.pushState({ fr: next.length }, ""); } catch {}
    emit(id);
    if (bk) setTimeout(() => { try { bk.focus({ preventScroll: true }); } catch {} }, 60);
  };

  const pop = () => {
    if (stackRef.current.length < 2) return;
    finish();
    const s = [...stackRef.current];
    const from = s.pop()!;
    commit(s);
    swap(from, s[s.length - 1], "pop");
  };

  const openMember = useCallback((slug: string) => { setMemberSlug(slug); push("member"); }, []); // eslint-disable-line
  const openStock = useCallback((t: string) => { setStockTicker(t.toUpperCase()); push("stock"); }, []); // eslint-disable-line
  const back = useCallback(() => {
    if (stackRef.current.length < 2) return;
    if (history.state && history.state.fr) history.back();
    else pop();
  }, []); // eslint-disable-line

  useEffect(() => {
    const onPop = () => pop();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && stackRef.current.length > 1) back(); };
    window.addEventListener("popstate", onPop);
    document.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("popstate", onPop); document.removeEventListener("keydown", onKey); };
  }, []); // eslint-disable-line

  // Pushed screens set a short back-label for whatever is pushed on top of them.
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { id: ScreenId; title: string };
      titles.current[d.id] = d.title;
    };
    window.addEventListener("fr:title", h);
    return () => window.removeEventListener("fr:title", h);
  }, []);

  const value = useMemo<NavCtx>(() => ({
    stack, tab: stack[0] as TabId, memberSlug, stockTicker, mirrorDraft, setMirrorDraft,
    switchTab, openMember, openStock, back,
    onShow: (fn) => { listeners.current.add(fn); return () => { listeners.current.delete(fn); }; },
    ready, setReady, unread, setUnread,
  }), [stack, memberSlug, stockTicker, mirrorDraft, ready, unread, switchTab, openMember, openStock, back]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function setBackTitle(id: ScreenId, title: string) {
  window.dispatchEvent(new CustomEvent("fr:title", { detail: { id, title } }));
}
