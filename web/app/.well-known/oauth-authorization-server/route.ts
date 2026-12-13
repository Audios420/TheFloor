// RFC 8414 authorization server metadata.
import { NextRequest } from "next/server";
import { baseUrl, json, preflight } from "@/lib/oauth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const b = baseUrl(req);
  return json({
    issuer: b,
    authorization_endpoint: b + "/oauth/authorize",
    token_endpoint: b + "/oauth/token",
    registration_endpoint: b + "/oauth/register",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["read"],
  });
}
export const OPTIONS = preflight;
