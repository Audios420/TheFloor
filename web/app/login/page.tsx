// The first page a new person sees, open to anyone. It never reads the database: the chamber and the trade card are a
// made-up example, labelled as one, so nothing private can show here.
import type { Metadata, Viewport } from "next";
import Chamber, { type Seat } from "@/components/v2/Chamber";
import ScoreRing from "@/components/v2/ScoreRing";
import { safeNext } from "@/lib/nextPath";
import { SITE_NAME } from "@/lib/site";
import LoginForm from "./LoginForm";

export const metadata: Metadata = { title: `Sign in · ${SITE_NAME}` };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#070A12" };

/** A full chamber of nobody: 100 senators' and 435 representatives' chairs, some of them lit. */
const SEATS: Seat[] = Array.from({ length: 535 }, (_, i) => {
  const x = Math.sin(i * 12.9898 + 4.1) * 43758.5453, spot = x - Math.floor(x); // the same scatter on every load
  return {
    slug: `seat-${i}`, full_name: "", state: String((i * 31) % 50).padStart(2, "0"), chamber: i < 100 ? "Senate" : "House",
    party: i % 2 ? "R" : "D", trades7: spot < 0.13 ? 1 : 0, top_score: spot < 0.02 ? 80 : null,
  };
});

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const { next } = await searchParams;
  const to = safeNext(typeof next === "string" ? next : null);
  return (
    <main className="v-main v-login">
      <div className="v-login__in">
      <header className="v-head">
        <p className="v-login__name">{SITE_NAME}</p>
        <h1 className="v-title">See what Congress is <em>trading</em></h1>
        <p className="v-login__lead">Every stock trade members disclose, scored and measured from the day it became public.</p>
      </header>
      <LoginForm next={to} />
      </div>
      <section className="v-section" aria-labelledby="inside">
        <header className="v-section__head"><h2 id="inside">What&apos;s inside</h2><span className="v-chip v-chip--plain">Example</span></header>
        <div className="v-hero" aria-hidden="true">
          <Chamber seats={SEATS} interactive={false} />
          <div className="v-legend">
            <span><i style={{ background: "var(--dem)" }} />Democrat traded</span>
            <span><i style={{ background: "var(--rep)" }} />Republican traded</span>
            <span><i style={{ background: "var(--gold)" }} />High score</span>
          </div>
        </div>
        <div className="v-stack v-login__sample">
          <div className="v-card v-trade" role="img" aria-label="An example trade card: a made-up member bought a made-up stock, Floor Score 76, up 4.2% since it was disclosed.">
            <div className="v-trade__main" aria-hidden="true">
              <ScoreRing score={76} />
              <div className="v-trade__who">
                <span className="v-trade__name">Rep. Sample Member</span>
                <span className="v-trade__party p-D">D · House</span>
                <span className="v-trade__action">Bought <span className="v-tick">ABCD</span> <span className="v-muted">$15K–$50K</span></span>
              </div>
              <div className="v-trade__ret"><b className="up">+4.2%</b><small>since disclosed</small></div>
            </div>
            <div className="v-trade__foot" aria-hidden="true">
              <span className="v-chip">Cluster buy</span><span className="v-chip">Committee sector</span><span className="v-chip">Filed fast</span>
            </div>
          </div>
        </div>
        <ul className="v-login__points">
          <li><b>The chamber:</b> which members disclosed trades this week.</li>
          <li><b>Floor Score:</b> a beta rating of each buy, with the reasons behind it.</li>
          <li><b>Track records:</b> how a member&apos;s buys did against the S&amp;P 500.</li>
          <li><b>Paper trading:</b> copy a trade with pretend money.</li>
        </ul>
      </section>
      <footer className="v-footer">
        <p>The example above is made up. Data inside is from public STOCK Act disclosures.</p>
        <p>Returns are estimates from disclosed ranges. Not investment advice.</p>
      </footer>
    </main>
  );
}
