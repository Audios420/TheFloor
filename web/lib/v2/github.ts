// The newest commit on main, read from GitHub's public API: one request at most every 5 minutes, no key.
// A failure is remembered as a failure, never as "up to date" (lib/v2/versionCore.ts).
import type { Latest } from "./versionCore";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TTL = 5 * 60 * 1000;
let cache: { at: number; latest: Latest | null; error: boolean } | null = null;

export function repo(): string | null {
  const r = (process.env.GITHUB_REPO || "Audios420/TheFloor").trim();
  return REPO.test(r) ? r : null;
}

export async function latestMain(force = false): Promise<{ latest: Latest | null; error: boolean }> {
  if (cache && !force && Date.now() - cache.at < TTL) return cache;
  const r = repo();
  let out: { latest: Latest | null; error: boolean } = { latest: null, error: true };
  if (r) {
    try {
      const res = await fetch(`https://api.github.com/repos/${r}/commits/main`, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "TheFloor" },
        signal: AbortSignal.timeout(6000), cache: "no-store",
      });
      if (res.ok) {
        const j = await res.json();
        const sha = typeof j?.sha === "string" && /^[0-9a-f]{40}$/.test(j.sha) ? j.sha : null;
        if (sha) out = {
          latest: { sha, message: String(j?.commit?.message || "").split("\n")[0].slice(0, 140), date: String(j?.commit?.committer?.date || "") },
          error: false,
        };
      }
    } catch { /* unreachable: stays an error */ }
  }
  // A failure is kept for a minute only, so a retry soon after can succeed.
  cache = { ...out, at: out.error ? Date.now() - TTL + 60_000 : Date.now() };
  return out;
}
