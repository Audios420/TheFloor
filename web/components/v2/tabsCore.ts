// Which tab of the bottom bar a path belongs to. Kept free of imports so tests can load it directly.

export const TAB_HREFS = ["/", "/trades", "/members", "/stocks", "/you"] as const;

const MATCH: ((p: string) => boolean)[] = [
  (p) => p === "/",
  (p) => p.startsWith("/trades"),
  (p) => p.startsWith("/members") || p.startsWith("/m/"),
  (p) => p.startsWith("/stocks") || p.startsWith("/s/"),
  (p) => p.startsWith("/you") || p.startsWith("/settings"),
];

/** Index of the tab for this path, or -1 for pages that sit under no tab (a trade or filing page, paper trading). */
export function activeTab(path: string | null | undefined): number {
  const p = path || "/";
  return MATCH.findIndex((m) => m(p));
}
