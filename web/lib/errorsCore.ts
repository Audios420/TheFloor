// What to tell someone when a page or a button fails: what happened, in plain words, and what to do about it.
// No imports, so web/tests can load this file with Node.

export type ErrorKind = "offline" | "timeout" | "missing" | "denied" | "busy" | "server" | "input";

/** A failed request. `kind` picks the help text; `message` is the server's own sentence, or a plain one. */
export class ApiError extends Error {
  kind: ErrorKind;
  status: number;
  constructor(kind: ErrorKind, message: string, status = 0) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
  }
}

export function kindOf(status: number): ErrorKind {
  if (status === 404) return "missing";
  if (status === 401 || status === 403) return "denied";
  if (status === 429 || status === 502 || status === 503 || status === 504) return "busy";
  return status >= 500 ? "server" : "input";
}

const PLAIN: Record<ErrorKind, string> = {
  offline: "Couldn't reach the site.",
  timeout: "The site took too long to answer.",
  missing: "That isn't here.",
  denied: "This account can't open that.",
  busy: "The site is busy or restarting.",
  server: "Something went wrong on the site.",
  input: "That didn't work.",
};
const HELP: Record<ErrorKind, string> = {
  offline: "Check your connection. This page tries again by itself when you're back online.",
  timeout: "It may be busy with a data sync. Wait a minute, then try again.",
  missing: "The link may be old, or there may be no disclosed trades for it.",
  denied: "Sign in with the owner's account, or ask the owner.",
  busy: "It usually comes back within a minute or two.",
  server: "Nothing you did caused this. Try again, and if it keeps failing, check Data and updates in Settings.",
  input: "Check what you entered and try again.",
};

/** The error for an answer that isn't OK. A server's crash text never reaches the page. */
export function fromStatus(status: number, said?: unknown): ApiError {
  const kind = kindOf(status);
  const own = typeof said === "string" && said.trim() && (status < 500 || status === 503) ? said.trim() : "";
  return new ApiError(kind, own || PLAIN[kind], status);
}
/** The error for a request that got no answer at all. */
export function fromFailure(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  const name = (e as { name?: string } | null)?.name;
  const kind: ErrorKind = name === "TimeoutError" || name === "AbortError" ? "timeout" : "offline";
  return new ApiError(kind, PLAIN[kind]);
}

export interface Help { title: string; text: string; retry: boolean }
/** Title, advice and whether trying again can help. */
export function helpFor(e: ApiError): Help {
  return { title: e.message, text: HELP[e.kind], retry: e.kind !== "missing" && e.kind !== "denied" };
}

/** Help for a screen that crashed. The site updates itself, so a page left open can ask for a file that's gone. */
export function crashHelp(e: { name?: string; message?: string } | null | undefined): { title: string; text: string; reload: boolean } {
  const stale = e?.name === "ChunkLoadError" || /loading (css )?chunk|dynamically imported module|importing a module script failed/i.test(e?.message || "");
  return stale
    ? { title: "The site was updated", text: "This page was open during the update, so part of it is out of date. Reload to get the new version.", reload: true }
    : { title: "Something went wrong here", text: "The fault is in the site, not in anything you did, and your accounts and alerts are unchanged. Try again, or carry on from another screen.", reload: false };
}
