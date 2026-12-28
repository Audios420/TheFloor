// How context flags read on a trade. Kept in plain words, and each says what it can't show.
import { day } from "@/lib/format";

export interface TradeFlag { kind: string; detail: Record<string, any> }

export const FLAG_LABEL: Record<string, string> = {
  held_past_election: "Held past election",
};

/** One sentence for a flag, for the line under a trade. */
export function flagText(f: TradeFlag): string {
  const d = f.detail || {};
  switch (f.kind) {
    case "held_past_election": {
      const pace = d.usual !== null && d.usual !== undefined ? ` (they usually take ${d.usual})` : " (past the 45-day deadline)";
      return `Traded before their ${day(d.election)} election and disclosed ${d.lag} days later, after the vote${pace}.`;
    }
    default:
      return FLAG_LABEL[f.kind] || f.kind;
  }
}

export const FLAGS_NOTE = "Flags mark timing worth a look, not proof of inside knowledge. They don't change the Floor Score.";

/** Whose account a trade was in, for anything other than the member's own. */
export const OWNER_LABEL: Record<string, string> = { Spouse: "Spouse's account", Joint: "Joint account", Dependent: "Child's account" };
