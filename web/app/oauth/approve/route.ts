// The consent form posts here. Runs behind the login middleware; SameSite=Lax keeps the session
// cookie off cross-site posts, and the Origin check (lib/sameOrigin.ts) is a second guard.
import { NextRequest, NextResponse } from "next/server";
import { baseUrl, checkAuthorize, issueCode } from "@/lib/oauth";
import { sameOriginPost } from "@/lib/sameOrigin";

export async function POST(req: NextRequest) {
  const base = baseUrl(req);
  if (!sameOriginPost(req.headers.get("origin"), req.headers.get("sec-fetch-site"), base)) {
    return new NextResponse("Bad origin", { status: 403 });
  }
  const form = await req.formData();
  const p = new URLSearchParams();
  for (const [k, v] of form.entries()) if (typeof v === "string") p.set(k, v);
  const r = await checkAuthorize(p, base + "/api/mcp");
  if ("error" in r) {
    if (r.redirect) return NextResponse.redirect(r.redirect, 303);
    return new NextResponse(r.error, { status: 400 });
  }
  const u = new URL(r.ok.redirectUri);
  if (p.get("decision") === "allow") {
    u.searchParams.set("code", await issueCode(r.ok));
  } else {
    u.searchParams.set("error", "access_denied");
  }
  if (r.ok.state) u.searchParams.set("state", r.ok.state);
  u.searchParams.set("iss", base);
  return NextResponse.redirect(u.toString(), 303);
}
