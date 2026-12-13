import { NextResponse } from "next/server";
import { currentUser } from "@/lib/users";

export const dynamic = "force-dynamic";

/** Who is signed in, and whether they're the owner (the owner sees the Users section). */
export async function GET() {
  const me = await currentUser();
  return NextResponse.json({ username: me.username, owner: me.owner });
}
