// RFC 7591 dynamic client registration. Public clients only (PKCE, no client secret).
// Registering grants nothing: every client still needs the app user to approve it on the consent screen.
import { NextRequest } from "next/server";
import { pool } from "@/lib/db";
import { allowedRedirect, json, newToken, oauthError, preflight } from "@/lib/oauth";

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== "object") return oauthError("invalid_client_metadata", "Body must be JSON");
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10 || !uris.every(allowedRedirect))
    return oauthError("invalid_redirect_uri", "redirect_uris must be https URLs (or http on localhost)");
  const name = typeof b.client_name === "string" ? b.client_name.slice(0, 100) : null;
  const clientId = "fr_" + newToken(16);
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM oauth_clients WHERE created_at > now() - interval '1 hour'");
  if (rows[0].n >= 30) return oauthError("temporarily_unavailable", "Too many registrations, try later", 429);
  await pool.query("INSERT INTO oauth_clients (client_id, client_name, redirect_uris) VALUES ($1, $2, $3)", [clientId, name, uris]);
  return json({
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name ?? undefined,
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, 201);
}
export const OPTIONS = preflight;
