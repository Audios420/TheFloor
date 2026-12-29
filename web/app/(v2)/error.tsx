"use client";
// Shown in place of a screen that broke. The tabs stay, so there's always a way on.
import Link from "next/link";
import { useEffect } from "react";
import { usePageTitle } from "@/components/v2/data";
import { crashHelp } from "@/lib/errorsCore";

export default function ScreenError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  usePageTitle("Something broke");
  useEffect(() => { console.error(error); }, [error]);
  const h = crashHelp(error);
  return (
    <div role="alert">
      <header className="v-head">
        <p className="v-eyebrow">This screen didn&apos;t load</p>
        <h1 className="v-title">{h.title}</h1>
      </header>
      <div className="v-pad">
        <p>{h.text}</p>
        <div className="v-fail__acts">
          <button type="button" className="v-btn v-btn--gold" onClick={() => (h.reload ? window.location.reload() : reset())}>{h.reload ? "Reload" : "Try again"}</button>
          <Link href="/" className="v-btn">Today</Link>
          <Link href="/settings#data" className="v-btn">Settings</Link>
        </div>
        {error.digest && <p className="v-note">If you report this, give the code {error.digest}.</p>}
      </div>
    </div>
  );
}
