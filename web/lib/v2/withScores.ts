// Adds Floor Scores to rows that carry a member slug (Feed rows have no member id).
import { q } from "../db";
import { scoreAll, type ScoreContext } from "./score";

export async function withScores(rows: any[], ctx: ScoreContext) {
  if (!rows.length) return [];
  const slugs = [...new Set(rows.map((r) => r.slug))];
  const ids = await q<{ id: number; slug: string }>(`SELECT id, slug FROM members WHERE slug = ANY($1::text[])`, [slugs]);
  const bySlug = new Map(ids.map((r) => [r.slug, r.id]));
  return scoreAll(rows.map((r) => ({ ...r, member_id: bySlug.get(r.slug) ?? 0 })), ctx);
}
