"use client";
// GSAP motion helpers, ported from the approved mockup. Everything is skipped under prefers-reduced-motion.
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

let registered = false;
export function G(): typeof gsap | null {
  if (typeof window === "undefined") return null;
  // Register before the reduced-motion check: ScrollTrigger also drives the Feed's infinite scroll, which runs either way.
  if (!registered) {
    gsap.registerPlugin(ScrollTrigger);
    registered = true;
  }
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
  return gsap;
}

export { gsap, ScrollTrigger };

/** Staggered rise-in for list rows and cards. */
export function stag(nodes: ArrayLike<Element> | Element[] | null | undefined) {
  const g = G();
  if (!g || !nodes || !nodes.length) return;
  g.fromTo(nodes, { y: 14, opacity: 0 }, { y: 0, opacity: 1, duration: 0.45, stagger: 0.04, ease: "power3.out", clearProps: "transform,opacity" });
}

/** Reveal elements as they scroll into view inside a scrolling screen. */
export function revealOnScroll(nodes: Element[], scroller: Element | null) {
  const g = G();
  if (!g || !nodes.length || !scroller) return () => {};
  g.set(nodes, { opacity: 0, y: 18 });
  const triggers = ScrollTrigger.batch(nodes, {
    scroller,
    start: "top bottom-=20",
    once: true,
    onEnter: (batch) => g.to(batch, { opacity: 1, y: 0, duration: 0.45, stagger: 0.05, ease: "power3.out", clearProps: "transform,opacity" }),
  });
  return () => triggers.forEach((t) => t.kill());
}

type CountEl = HTMLElement & { _tw?: gsap.core.Tween | null; _txt?: string };

/** Count a number up from zero, keeping its prefix and suffix ("$4.2M", "+21.4%", "29 days"). */
export function countUp(el: Element | null) {
  const g = G();
  if (!g || !el) return;
  const e = el as CountEl;
  if (e._tw) {
    e._tw.kill();
    e.textContent = e._txt || e.textContent;
  }
  const t = e.textContent || "";
  const m = t.match(/^(\D*?)(\d[\d,]*(?:\.\d+)?)(.*)$/);
  if (!m) return;
  const to = parseFloat(m[2].replace(/,/g, ""));
  const dec = (m[2].split(".")[1] || "").length;
  const comma = m[2].indexOf(",") > -1;
  const o = { v: 0 };
  e._txt = t;
  e._tw = g.to(o, {
    v: to, duration: 1.1, ease: "power2.out",
    onUpdate: () => {
      e.textContent = m[1] + (comma ? o.v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }) : o.v.toFixed(dec)) + m[3];
    },
    onComplete: () => { e.textContent = t; e._tw = null; },
  });
}

export function counts(root: Element | null) {
  if (!root || !G()) return;
  root.querySelectorAll(".x-tile b, .x-big, .x-price").forEach(countUp);
}

/** Chart lines draw in from the left. */
export function drawIn(el: Element | null) {
  const g = G();
  if (!g || !el) return;
  g.fromTo(el, { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)", duration: 1.2, ease: "power2.inOut", clearProps: "clipPath" });
}
