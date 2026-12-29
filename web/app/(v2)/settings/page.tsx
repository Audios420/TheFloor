"use client";
// Settings, opened from the gear on the You screen: alert rules and delivery, Data and updates (Sync now, step times,
// the background scan reader, the Senate trades file and the site's version against GitHub, owner only), and the account (password, users for the owner, sign out). The You screen keeps
// what people check often: alerts, paper trading, following and watching.
import Link from "next/link";
import SyncNow from "@/components/v2/SyncNow";
import SiteVersion from "@/components/v2/SiteVersion";
import SenateFile from "@/components/v2/SenateFile";
import { ChangePassword, Delivery, Users } from "@/components/v2/Settings";
import { api } from "@/lib/api";
import { forget, useAction, useData, usePageTitle } from "@/components/v2/data";
import { ErrorLine, Footer, LoadError, Section, Skeleton } from "@/components/v2/ui";

interface Alerts {
  rules: { rule: string; enabled: boolean; threshold: number | null }[];
  settings: { in_app: boolean; email: boolean } | null;
  smtp: boolean;
}

// Two short groups instead of one long list: what kind of trade, then timing flags.
const RULE_GROUPS: { title: string; note?: string; rules: [string, string, string][] }[] = [
  { title: "Trades", rules: [
    ["high_score", "High Floor Score", "A buy scores at or above your level (beta score)"],
    ["cluster", "New cluster buy", "3 or more members buy the same stock within 30 days"],
    ["top_trader", "Top trader buys", "Members in the top 20% when copied for 90 days"],
    ["watch_exit", "Watchlist exits", "2 or more members sell a stock you watch within 30 days"],
    ["big_trade", "Big trades", "Any trade over $100K"],
    ["committee_sector", "Committee sector", "Trades in sectors a member's committee oversees"],
    ["late_filing", "Late filings", "Filed more than 45 days after the trade"],
  ] },
  { title: "Timing flags", note: "Flags mark timing worth a look, not proof of inside knowledge.", rules: [
    ["flag_hearing", "Before a hearing", "A trade before their committee's hearing that names the company"],
    ["flag_insider", "Insiders bought too", "Company insiders bought the same stock within 30 days"],
    ["flag_election", "Held past election", "Disclosed after an election they were on the ballot for"],
  ] },
];
const LEVELS = [60, 70, 80, 90];

export default function SettingsPage() {
  const a = useData<Alerts>("/api/alerts");
  const me = useData<{ username: string; owner: boolean }>("/api/me");
  usePageTitle("Settings");
  const { error: actErr, run } = useAction();
  const refresh = () => { forget("/api/alerts"); a.reload(); };
  const setRule = (rule: string, enabled: boolean, threshold?: number) => run(async () => {
    await api("/api/rules", { json: { rule, enabled, threshold } }); refresh();
  });
  const signOut = () => run(async () => { await api("/api/logout", { method: "POST" }); location.href = "/login"; });
  const on = a.data ? a.data.rules.filter((r) => r.enabled).length : null;
  const jump = [["alerts", "Alerts"], ...(me.data?.owner ? [["data", "Data and updates"]] : []), ["account", "Account"]];
  return (
    <>
      <div className="v-row" style={{ justifyContent: "space-between", marginTop: 0 }}>
        <Link href="/you" className="v-back">‹ You</Link>
      </div>
      <header className="v-head">
        <p className="v-eyebrow">{me.data ? `Signed in as ${me.data.username}` : "Your floor"}</p>
        <h1 className="v-title">Settings</h1>
      </header>
      <nav className="v-opts v-jump" aria-label="Settings sections">
        {jump.map(([id, label]) => <a key={id} href={`#${id}`} className="v-opt">{label}</a>)}
      </nav>
      <ErrorLine error={actErr} />
      <LoadError of={[a]} />
      <div className="v-two">
      <div id="alerts" className="v-anchor">
        <Section title={on === null ? "Alerts" : `Alerts · ${on} of ${RULE_GROUPS.reduce((n, g) => n + g.rules.length, 0)} on`}>
          {!a.data ? !a.error && <div className="v-list"><Skeleton n={3} h={56} /></div> : RULE_GROUPS.map((g) => (
            <div key={g.title} style={{ marginBottom: 14 }}>
              <p className="v-sub">{g.title}</p>
              <div className="v-list">
                {g.rules.map(([id, label, hint]) => {
                  const r = a.data!.rules.find((x) => x.rule === id);
                  const enabled = !!r?.enabled;
                  return (
                    <div key={id} className="v-card v-li">
                      <div className="v-li__main"><b>{label}</b><small>{hint}</small>
                        {id === "high_score" && enabled && (
                          <span className="v-opts" style={{ marginTop: 6 }}>
                            {LEVELS.map((lv) => (
                              <button key={lv} type="button" className={`v-opt${(r?.threshold ?? 70) === lv ? " is-on" : ""}`} aria-pressed={(r?.threshold ?? 70) === lv} onClick={() => setRule(id, true, lv)}>{lv}+</button>
                            ))}
                          </span>
                        )}
                      </div>
                      <button type="button" role="switch" aria-checked={enabled} aria-label={label} className={`v-switch${enabled ? " is-on" : ""}`} onClick={() => setRule(id, !enabled, id === "high_score" ? (r?.threshold ?? 70) : undefined)}><i /></button>
                    </div>
                  );
                })}
              </div>
              {g.note && <p className="v-note" style={{ margin: "8px 20px 0" }}>{g.note}</p>}
            </div>
          ))}
          {a.data && <><p className="v-sub">Delivery</p><div className="v-list"><Delivery settings={a.data.settings} smtp={a.data.smtp} onChange={refresh} /></div></>}
        </Section>
      </div>

      <div>
      {me.data?.owner && (
        <div id="data" className="v-anchor">
          <Section title="Data and updates"><SyncNow /><div style={{ marginTop: 12 }}><SenateFile /></div><div style={{ marginTop: 12 }}><SiteVersion /></div></Section>
        </div>
      )}

      <div id="account" className="v-anchor">
        <Section title="Account">
          <div className="v-list">
            <ChangePassword />
            {me.data?.owner && <Users />}
            <button type="button" className="v-card v-li" onClick={signOut} style={{ textAlign: "left", width: "100%" }}><div className="v-li__main"><b>Sign out</b></div></button>
          </div>
        </Section>
      </div>
      </div>
      </div>
      <Footer />
    </>
  );
}
