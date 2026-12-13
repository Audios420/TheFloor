// MCP server (Streamable HTTP, stateless, JSON responses).
// Auth: "Authorization: Bearer <token>", where the token is MCP_TOKEN from .env (Claude Code etc.)
// or an OAuth access token from /oauth/token (claude.ai custom connectors).
import { NextRequest, NextResponse } from "next/server";
import { PROMPTS, TOOLS } from "@/lib/mcp";
import { baseUrl, resourceUrl, validAccessToken } from "@/lib/oauth";

export const dynamic = "force-dynamic";
const PROTOCOL = "2025-06-18";

function staticToken(got: string): boolean {
  const want = process.env.MCP_TOKEN || "";
  if (want.length < 24 || got.length !== want.length) return false;
  let r = 0;
  for (let i = 0; i < want.length; i++) r |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return r === 0;
}

async function authed(req: NextRequest): Promise<boolean> {
  const got = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!got) return false;
  return staticToken(got) || validAccessToken(got, resourceUrl(req));
}

const unauthorized = (req: NextRequest) => NextResponse.json(fail(null, -32001, "Unauthorized"), {
  status: 401,
  headers: { "WWW-Authenticate": `Bearer resource_metadata="${baseUrl(req)}/.well-known/oauth-protected-resource/api/mcp"` },
});

const ok = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function handle(msg: any): Promise<object | null> {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(msg?.id, -32600, "Invalid request");
  const isNote = msg.id === undefined;
  switch (msg.method) {
    case "initialize":
      return ok(msg.id, {
        protocolVersion: msg.params?.protocolVersion || PROTOCOL,
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: { name: "floor-report", version: "1.0.0" },
        instructions: "Congressional stock trades from public STOCK Act disclosures (House Clerk + Senate eFD, since 2024). " +
          "Returns and portfolio values are estimates from disclosed amount ranges. Not investment advice. " +
          "To analyze a member or find opportunities, call analyze_member (and cluster_buys for what several members bought together) and follow its instructions.",
      });
    case "ping":
      return ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) });
    case "prompts/list":
      return ok(msg.id, { prompts: PROMPTS.map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: args })) });
    case "prompts/get": {
      const p = PROMPTS.find((x) => x.name === msg.params?.name);
      if (!p) return fail(msg.id, -32602, `Unknown prompt: ${msg.params?.name}`);
      const args = (msg.params?.arguments || {}) as Record<string, string>;
      return ok(msg.id, { description: p.description, messages: [{ role: "user", content: { type: "text", text: p.text(args) } }] });
    }
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
      try {
        const data = await tool.run(msg.params?.arguments || {});
        return ok(msg.id, { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
      } catch (e) {
        return ok(msg.id, { content: [{ type: "text", text: String((e as Error).message || e) }], isError: true });
      }
    }
    default:
      return isNote ? null : fail(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

export async function POST(req: NextRequest) {
  if (!(await authed(req))) return unauthorized(req);
  const body = await req.json().catch(() => null);
  if (body === null) return NextResponse.json(fail(null, -32700, "Parse error"), { status: 400 });
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(handle))).filter(Boolean);
    return out.length ? NextResponse.json(out) : new NextResponse(null, { status: 202 });
  }
  const r = await handle(body);
  return r ? NextResponse.json(r) : new NextResponse(null, { status: 202 });
}

// No server-initiated stream and no sessions.
export async function GET() { return new NextResponse(null, { status: 405, headers: { Allow: "POST" } }); }
export async function DELETE() { return new NextResponse(null, { status: 405, headers: { Allow: "POST" } }); }
