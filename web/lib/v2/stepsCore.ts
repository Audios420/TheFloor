// Lines for the Data sync panel in Settings when a step that reads an outside site failed or was skipped on the last
// sync (kv 'steps', written by the worker). No imports, so web/tests can load it.
// The raw error text never leaves here: it can hold a request's address, and with it an API key.

export interface Step { state?: string; at?: string; since?: string; why?: string; error?: string }

// In the order they're listed; `mid` is the name inside a sentence.
const NAMES: [key: string, name: string, mid: string][] = [
  ["insiders", "Insider purchases and earnings dates", "insider purchases and earnings dates"],
  ["calls", "Shareholder calls", "shareholder calls"],
  ["financials", "Company finances", "company finances"],
  ["hearings", "Committee hearings", "committee hearings"],
  ["donors", "Company PAC gifts", "company PAC gifts"],
  ["lobbying", "Lobbying reports", "lobbying reports"],
  ["contracts", "Government contracts", "government contracts"],
];

/** The setting behind each kind of skip. */
const MISSING: [why: string, text: string][] = [
  ["data_key", "the free api.data.gov key (DATA_GOV_API_KEY) isn't set on the server"],
  ["sec_contact", "the contact name and email the SEC asks for (SEC_USER_AGENT) aren't set on the server"],
];

const FAILED = " didn't load on the last sync";

/** "A", "A and b", "A, b and c": the first name starts the sentence. */
function join(steps: typeof NAMES): string {
  const words = steps.map(([, name, mid], i) => (i ? mid : name));
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** "Dec 28" where the owner is (the site's syncs run on Phoenix time), or null for a missing or odd timestamp. */
function phoenixDay(at: unknown): string | null {
  const t = typeof at === "string" ? Date.parse(at) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toLocaleDateString("en-US", { timeZone: "America/Phoenix", month: "short", day: "numeric" });
}

/** One line per missing setting, naming the steps that share it, then one per failed step. "ok" and "off" say nothing. */
export function stepLines(steps: unknown): string[] {
  if (!steps || typeof steps !== "object" || Array.isArray(steps)) return [];
  const all = steps as Record<string, Step | null | undefined>;
  const having = (test: (s: Step) => boolean) => NAMES.filter(([k]) => {
    const s = all[k];
    return !!s && typeof s === "object" && test(s);
  });
  const out: string[] = [];
  for (const [why, text] of MISSING) {
    const hit = having((s) => s.state === "skipped" && s.why === why);
    if (hit.length) out.push(`${join(hit)} are skipped: ${text}.`);
  }
  // A reason this version doesn't know: still say it was skipped.
  const other = having((s) => s.state === "skipped" && s.why !== "off" && !MISSING.some(([w]) => w === s.why));
  if (other.length) out.push(`${join(other)} were skipped on the last sync.`);
  for (const [key, name] of having((s) => s.state === "error")) {
    const since = phoenixDay(all[key]!.since);
    out.push(`${name}${FAILED}${since ? `, failing since ${since}` : ""}. The next sync tries again.`);
  }
  return out;
}

/** Whether a line from stepLines is a failure (shown in red) rather than a skip. */
export function isFailedLine(line: string): boolean {
  return line.includes(FAILED);
}
