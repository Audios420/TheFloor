import { NextRequest, NextResponse } from "next/server";
import { checkKey, deleteKey, keyStatus, saveKey } from "@/lib/ai";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await keyStatus());
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const key = String(body.key || "").trim();
  if (!/^sk-ant-[A-Za-z0-9_\-]{20,300}$/.test(key)) {
    return NextResponse.json({ error: "That doesn't look like an Anthropic API key (it starts with sk-ant-)." }, { status: 400 });
  }
  const problem = await checkKey(key);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  await saveKey(key);
  return NextResponse.json(await keyStatus());
}

export async function DELETE() {
  await deleteKey();
  return NextResponse.json(await keyStatus());
}
