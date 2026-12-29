// Consent screen. The middleware sends signed-out visitors to /login first and brings them back here.
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { checkAuthorize } from "@/lib/oauth";
import { SITE_NAME } from "@/lib/site";

export const dynamic = "force-dynamic";
// The proxy in front (caddy/Caddyfile) sends Referrer-Policy: no-referrer, under which the browser posts this form with
// "Origin: null". same-origin keeps the real origin on the post (and still sends nothing to other sites).
export const metadata: Metadata = { referrer: "same-origin" };

const FIELDS = ["client_id", "redirect_uri", "state", "response_type", "code_challenge", "code_challenge_method", "resource", "scope"];

export default async function Authorize({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const p = new URLSearchParams();
  for (const k of FIELDS) {
    const v = sp[k];
    if (typeof v === "string") p.set(k, v);
  }
  const h = await headers();
  const base = process.env.PUBLIC_URL?.replace(/\/+$/, "") ||
    `${h.get("x-forwarded-proto") || "https"}://${h.get("x-forwarded-host") || h.get("host")}`;
  const r = await checkAuthorize(p, base + "/api/mcp");
  if ("error" in r && r.redirect) redirect(r.redirect);
  return (
    <main className="x-login">
      {"error" in r ? (
        <div>
          <h1>{SITE_NAME}</h1>
          <p className="x-err" role="alert">{r.error}</p>
        </div>
      ) : (
        <form method="post" action="/oauth/approve">
          <h1>{SITE_NAME}</h1>
          <p><b>{r.ok.clientName}</b> wants read-only access to your {SITE_NAME} data: trades, members, stocks, leaderboard and your mirrored portfolios.</p>
          <p className="x-muted">It will return to <b>{new URL(r.ok.redirectUri).host}</b>. Only allow this if you just added {SITE_NAME} as a connector there.</p>
          {FIELDS.map((k) => p.get(k) !== null && <input key={k} type="hidden" name={k} value={p.get(k)!} />)}
          <button className="x-btn x-btn--solid x-btn--wide" name="decision" value="allow">Allow</button>
          <button className="x-btn x-btn--wide" name="decision" value="deny" style={{ marginTop: 10 }}>Deny</button>
          <p className="x-legal">Data from public STOCK Act disclosures. Not investment advice.</p>
        </form>
      )}
    </main>
  );
}
