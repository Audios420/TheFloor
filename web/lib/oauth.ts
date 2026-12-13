// OAuth 2.1 authorization server for the MCP endpoint (MCP authorization spec, 2025-06-18):
// dynamic client registration, authorization code + PKCE (S256), refresh-token rotation.
// The consent screen sits behind the normal app login, so only the app's one user can approve a client.
import { createHash, randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { one, pool } from "./db";

export const ACCESS_TTL = 60 * 60; // 1 hour
export const REFRESH_TTL = 60 * 60 * 24 * 90; // 90 days
export const CODE_TTL = 5 * 60;

export function baseUrl(req: NextRequest): string {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, "");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || req.nextUrl.host;
  const proto = req.headers.get("x-forwarded-proto") || req.nextUrl.protocol.replace(":", "");
  return `${proto}://${host}`;
}
export const resourceUrl = (req: NextRequest) => baseUrl(req) + "/api/mcp";

export const newToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const pkceS256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
};
export const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store", ...extra } });
export const oauthError = (error: string, description: string, status = 400) =>
  json({ error, error_description: description }, status);
export const preflight = () => new NextResponse(null, { status: 204, headers: CORS });

/** https anywhere, or plain http only to this machine (desktop clients with a loopback callback). */
export function allowedRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

export async function getClient(clientId: string) {
  if (!clientId) return null;
  return one<{ client_id: string; client_name: string | null; redirect_uris: string[] }>(
    "SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = $1", [clientId]);
}

export async function issueTokens(clientId: string, resource: string | null) {
  const access = newToken();
  const refresh = newToken();
  await pool.query("DELETE FROM oauth_tokens WHERE expires_at < now()");
  await pool.query(
    `INSERT INTO oauth_tokens (token_hash, kind, client_id, resource, expires_at) VALUES
       ($1, 'access', $3, $4, now() + make_interval(secs => $5)),
       ($2, 'refresh', $3, $4, now() + make_interval(secs => $6))`,
    [sha256(access), sha256(refresh), clientId, resource, ACCESS_TTL, REFRESH_TTL]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope: "read" };
}

/** True when the bearer token is a live OAuth access token issued for this MCP endpoint. */
export async function validAccessToken(token: string, resource: string): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const r = await one<{ resource: string | null }>(
    "SELECT resource FROM oauth_tokens WHERE token_hash = $1 AND kind = 'access' AND expires_at > now()", [sha256(token)]);
  return !!r && (!r.resource || r.resource === resource);
}

export interface AuthRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  resource: string | null;
}

/** Checks an authorization request. `redirect` is set once redirect_uri is trusted, so later errors go back to the client. */
export async function checkAuthorize(p: URLSearchParams, expectedResource: string):
  Promise<{ ok: AuthRequest } | { error: string; redirect?: string }> {
  const client = await getClient(p.get("client_id") || "");
  if (!client) return { error: "Unknown client. Remove the connector and add it again." };
  const redirectUri = p.get("redirect_uri") || (client.redirect_uris.length === 1 ? client.redirect_uris[0] : "");
  if (!client.redirect_uris.includes(redirectUri)) return { error: "This redirect address was not registered by the client." };
  const state = p.get("state") || "";
  const back = (error: string, description: string) => {
    const u = new URL(redirectUri);
    u.searchParams.set("error", error);
    u.searchParams.set("error_description", description);
    if (state) u.searchParams.set("state", state);
    return { error: description, redirect: u.toString() };
  };
  if (p.get("response_type") !== "code") return back("unsupported_response_type", "response_type must be code");
  const challenge = p.get("code_challenge") || "";
  if (p.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
    return back("invalid_request", "PKCE with S256 is required");
  const resource = p.get("resource");
  if (resource && resource.replace(/\/+$/, "") !== expectedResource) return back("invalid_target", "Unknown resource");
  return { ok: { clientId: client.client_id, clientName: client.client_name || "An MCP client", redirectUri, state, codeChallenge: challenge, resource: resource ? expectedResource : null } };
}

export async function issueCode(a: AuthRequest): Promise<string> {
  const code = newToken();
  await pool.query("DELETE FROM oauth_codes WHERE expires_at < now()");
  await pool.query(
    `INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, code_challenge, resource, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
    [sha256(code), a.clientId, a.redirectUri, a.codeChallenge, a.resource, CODE_TTL]);
  return code;
}
