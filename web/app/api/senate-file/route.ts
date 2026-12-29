// Senate trades file (Settings > Data and updates, owner only; middleware enforces that). The Senate's disclosure site
// refuses the server, so the owner uploads a CSV of Senate trades from their phone. This route never fetches anything:
// POST check reads only the text the owner sent, stores it with a quick check (status 'preview'), and confirm marks it
// for the worker (worker/floor/senate_file.py, every minute), which does the import and writes note, result and
// kv 'senate_file'. GET reports the latest upload, the last file loaded and the Senate source's state.
import { NextRequest, NextResponse } from "next/server";
import { one, q } from "@/lib/db";
import { currentUser } from "@/lib/users";
import { fromThisSite } from "@/lib/paper";
import { check } from "@/lib/v2/senateCsvCore";
import { senateFile, sources } from "@/lib/v2/sources";

export const dynamic = "force-dynamic";

// 3 MB: the real file is about 0.6 MB, and Next can fail on request bodies over about 4 MB.
const MAX_BYTES = 3 * 1024 * 1024;
// The file arrives inside JSON, where quotes and line breaks take two characters each.
const MAX_BODY = 8 * 1024 * 1024;

const COLS = `id, filename, uploaded_at, status, preview, note, result, confirmed_at, finished_at`;

async function status() {
  const [upload, file, src] = await Promise.all([
    one(`SELECT ${COLS} FROM senate_uploads ORDER BY id DESC LIMIT 1`),
    senateFile(),
    sources(),
  ]);
  // Without the source's raw error text; the page only needs whether it refused.
  const st = src.Senate;
  return { upload, senate_file: file, source: st ? { ok: st.ok, refused: !!st.refused } : null };
}

const fail = (error: string, code = 400, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status: code });

export async function GET() {
  return NextResponse.json(await status());
}

export async function POST(req: NextRequest) {
  if (!fromThisSite(req)) return fail("Not from this site.", 403);
  if (Number(req.headers.get("content-length") || 0) > MAX_BODY) return fail("That file is over 3 MB.", 413);
  const raw = await req.text();
  if (raw.length > MAX_BODY) return fail("That file is over 3 MB.", 413);
  let body: any;
  try { body = JSON.parse(raw); } catch { return fail("Couldn't read the request."); }
  const action = body?.action;

  if (action === "check") {
    const text = typeof body.text === "string" ? body.text : "";
    if (!text.trim()) return fail("That file is empty.");
    if (Buffer.byteLength(text, "utf8") > MAX_BYTES) return fail("That file is over 3 MB.", 413);
    const filename = String(body.filename ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120) || null;
    const ids = await q<{ source_id: string }>(`SELECT source_id FROM filings WHERE chamber = 'Senate' AND status <> 'error'`);
    const preview = check(text, new Set(ids.map((r) => r.source_id)));
    if (preview.missing_columns.length) return fail("This file is missing columns.", 422, { preview });
    if (!preview.readable) return fail("None of the rows in this file could be read.", 422, { preview });
    const me = await currentUser();
    // One preview at a time: an older one still waiting is dropped, and its text cleared.
    await one(
      `WITH dropped AS (UPDATE senate_uploads SET status = 'dropped', content = '' WHERE status = 'preview')
       INSERT INTO senate_uploads (uploaded_by, filename, content, preview, status) VALUES ($1, $2, $3, $4, 'preview') RETURNING id`,
      [me.username, filename, text, JSON.stringify(preview)]);
    return NextResponse.json(await status());
  }

  if (action === "confirm" || action === "cancel") {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return fail("Which upload?");
    const row = action === "confirm"
      // A failed import keeps its file, so it can be confirmed again (Try again).
      ? await one(`UPDATE senate_uploads SET status = 'confirmed', confirmed_at = now(), note = NULL
                   WHERE id = $1 AND status IN ('preview', 'failed') AND content <> '' RETURNING id`, [id])
      : await one(`UPDATE senate_uploads SET status = 'dropped', content = '' WHERE id = $1 AND status = 'preview' RETURNING id`, [id]);
    if (!row) return fail(action === "confirm" ? "That file can't be added now. Check it again." : "That file is no longer waiting.", 409, await status());
    return NextResponse.json(await status());
  }

  return fail("Unknown action.");
}
