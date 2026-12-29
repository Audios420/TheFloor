// RFC 9728 protected resource metadata for /api/mcp (served at the root and at /.well-known/oauth-protected-resource/api/mcp).
import { NextRequest } from "next/server";
import { baseUrl, json, preflight, resourceUrl } from "@/lib/oauth";
import { SITE_NAME } from "@/lib/site";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return json({
    resource: resourceUrl(req),
    authorization_servers: [baseUrl(req)],
    bearer_methods_supported: ["header"],
    scopes_supported: ["read"],
    resource_name: SITE_NAME,
  });
}
export const OPTIONS = preflight;
