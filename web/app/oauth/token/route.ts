// Token endpoint: authorization_code (with PKCE) and refresh_token (rotated on every use).
import { NextRequest } from "next/server";
import { one } from "@/lib/db";
import { issueTokens, oauthError, json, pkceS256, preflight, sha256 } from "@/lib/oauth";

async function params(req: NextRequest): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const b = await req.json().catch(() => ({}));
    return new URLSearchParams(Object.entries(b).map(([k, v]) => [k, String(v)]));
  }
  return new URLSearchParams(await req.text());
}

export async function POST(req: NextRequest) {
  const p = await params(req);
  const clientId = p.get("client_id") || "";
  const grant = p.get("grant_type");

  if (grant === "authorization_code") {
    const code = p.get("code") || "";
    // Single use: delete as we read it.
    const row = await one(`DELETE FROM oauth_codes WHERE code_hash = $1 RETURNING client_id, redirect_uri, code_challenge, resource,
                           expires_at > now() AS live`, [sha256(code)]);
    if (!row || !row.live) return oauthError("invalid_grant", "Code is invalid or expired");
    if (row.client_id !== clientId) return oauthError("invalid_grant", "Code was issued to another client");
    if (row.redirect_uri !== (p.get("redirect_uri") || "")) return oauthError("invalid_grant", "redirect_uri does not match");
    const verifier = p.get("code_verifier") || "";
    if (verifier.length < 43 || verifier.length > 128 || pkceS256(verifier) !== row.code_challenge)
      return oauthError("invalid_grant", "PKCE verification failed");
    const resource = p.get("resource");
    if (resource && row.resource && resource !== row.resource) return oauthError("invalid_target", "resource does not match");
    return json(await issueTokens(clientId, row.resource));
  }

  if (grant === "refresh_token") {
    const token = p.get("refresh_token") || "";
    const row = await one(`DELETE FROM oauth_tokens WHERE token_hash = $1 AND kind = 'refresh' RETURNING client_id, resource,
                           expires_at > now() AS live`, [sha256(token)]);
    if (!row || !row.live) return oauthError("invalid_grant", "Refresh token is invalid or expired");
    if (clientId && row.client_id !== clientId) return oauthError("invalid_grant", "Token was issued to another client");
    return json(await issueTokens(row.client_id, row.resource));
  }

  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}
export const OPTIONS = preflight;
