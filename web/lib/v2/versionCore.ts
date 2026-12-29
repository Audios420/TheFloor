// The site's version against GitHub, and the Update now request's progress, in plain words (Settings > Site version).
// No imports, so web/tests can load it.

export interface Latest { sha: string; message: string; date: string }
export interface DeployRequest { id: number; status: string; note: string | null; force: boolean; requested_at: string; finished_at: string | null; sha: string | null }

/** Statuses the server's update script is still working through. */
export const OPEN = new Set(["pending", "checking", "waiting_sync", "building"]);

export type VersionState = "current" | "behind" | "unknown";

/** Whether the running version is the newest on main. Unknown when either side is missing: never "current" by default. */
export function compare(running: string | null, latest: Latest | null): VersionState {
  if (!running || !latest || running.length < 7) return "unknown";
  return latest.sha.toLowerCase().startsWith(running.toLowerCase()) ? "current" : "behind";
}

export function versionLine(state: VersionState, running: string | null, latest: Latest | null, githubError: boolean): string {
  if (state === "current") return "The site is on the newest version on GitHub.";
  if (state === "behind") return "A newer version is on GitHub than the one this site is running.";
  if (githubError) return `Couldn't reach GitHub just now, so I can't tell whether ${running ? "this version" : "the site"} is the newest. Try again in a minute.`;
  if (!running) return "The running version isn't known yet. It's recorded the next time the server updates itself.";
  return "Couldn't compare the versions.";
}

/**
 * A finished request about a version the site has since moved past (a later automatic update): "Updated to version
 * 85c0966." is no longer news. Kept when either version is unknown.
 */
export function outdated(r: DeployRequest, running: string | null): boolean {
  if ((r.status !== "done" && r.status !== "up_to_date") || !r.sha || !running) return false;
  const a = r.sha.toLowerCase(), b = running.toLowerCase();
  return !a.startsWith(b) && !b.startsWith(a);
}

/** One line on an Update now request: what the server is doing, or how it ended. Null when there's nothing current to say. */
export function requestLine(r: DeployRequest | null, restarting: boolean, running: string | null = null): string | null {
  if (restarting) return "The site is restarting for the update. This page reconnects on its own.";
  if (!r || outdated(r, running)) return null;
  switch (r.status) {
    case "pending": return "Asked the server. It picks this up within a minute.";
    case "checking": return r.note || "Checking GitHub for the newest version.";
    case "waiting_sync": return r.note || "Waiting for the data sync to finish. The update starts right after.";
    case "building": return r.note || "Building the new version. The site restarts for a minute or two near the end.";
    case "done": return r.note || "Updated.";
    case "up_to_date": return r.note || "Already on the newest version.";
    case "failed": return r.note || "The update failed. The previous version keeps running.";
    default: return r.note;
  }
}
