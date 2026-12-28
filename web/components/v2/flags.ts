// How context flags read on a trade. Kept in plain words, and each says what it can't show.
import { day, shortMoney } from "@/lib/format";

export interface TradeFlag { kind: string; detail: Record<string, any> }

export const FLAG_LABEL: Record<string, string> = {
  held_past_election: "Held past election",
  before_hearing: "Before a hearing",
  insider_buy: "Insiders bought too",
  donor: "Company PAC donor",
  before_earnings: "Before earnings",
  lobby_rise: "Lobbying jumped",
  contract_rise: "Contracts rose after",
};

/** What each flag can't show, for the note under a list of flagged trades. */
export const FLAG_CAVEAT: Record<string, string> = {
  held_past_election: "Held past election shows timing, not intent: the law allows 45 days and late filing is common.",
  before_hearing: "Before a hearing uses today's committee seats, and hearings are usually announced a week or more ahead.",
  insider_buy: "Insiders bought too counts open-market purchases only; insiders buy for their own reasons.",
  donor: "Company PAC donor shows a relationship, not a motive: big company PACs give to hundreds of members.",
  before_earnings: "Before earnings shows timing only: earnings dates are public, and about one trade in thirteen lands in the week before one by chance.",
  lobby_rise: "Lobbying jumped matches companies by name, and lobbying is routine for big companies.",
  contract_rise: "Contracts rose after matches companies by name, and contract news often comes out before an award posts.",
};

const cycle = (c: number) => `${c - 1}–${String(c).slice(2)}`;
const titleCase = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/\b[a-z]/g, (m) => m.toUpperCase()).replace(/\bPac\b/g, "PAC") : s);

/** One sentence for a flag, for the line under a trade. */
export function flagText(f: TradeFlag): string {
  const d = f.detail || {};
  switch (f.kind) {
    case "held_past_election": {
      const pace = d.usual !== null && d.usual !== undefined ? ` (they usually take ${d.usual})` : " (past the 45-day deadline)";
      return `Traded before their ${day(d.election)} election and disclosed ${d.lag} days later, after the vote${pace}.`;
    }
    case "before_hearing": {
      const when = d.days === 0 ? "the same day as" : `${d.days} day${d.days === 1 ? "" : "s"} before`;
      const where = d.via === "witness" ? "with the company on the witness list" : "naming the company";
      return `Traded ${when} a ${d.committee || "committee"} hearing on ${day(d.hearing_date)} ${where}: "${d.title}".`;
    }
    case "insider_buy": {
      const who = d.people === 1 ? "A company insider" : `${d.people} company insiders`;
      const names = (d.names || []).join("; ");
      const value = d.value ? ` About ${shortMoney(d.value)} in all.` : "";
      return `${who} bought shares on the open market within 30 days: ${names}.${value}`;
    }
    case "donor": {
      const cycles = (d.cycles || []).map(cycle).join(" and ");
      return `${titleCase(String(d.pac || "The company's PAC"))} gave their campaign ${shortMoney(d.total)} in ${cycles}.`;
    }
    case "before_earnings":
      return `Traded ${d.days} day${d.days === 1 ? "" : "s"} before the company reported results on ${day(d.earnings_date)}.`;
    case "lobby_rise": {
      const issues = (d.issues || []).length ? ` Issues named: ${(d.issues || []).join(", ")}.` : "";
      return `The company reported ${shortMoney(d.amount)} of lobbying in ${d.quarter}, up from about ${shortMoney(d.prior)} a quarter before.${issues}`;
    }
    case "contract_rise":
      return `Federal contract awards to the company came to ${shortMoney(d.after)} from ${day(d.from)} to ${day(d.to)}, up from ${shortMoney(d.before)} in the six months before.`;
    default:
      return FLAG_LABEL[f.kind] || f.kind;
  }
}

export const FLAGS_NOTE = "Flags mark timing worth a look, not proof of inside knowledge. They don't change the Floor Score.";

/** Whose account a trade was in, for anything other than the member's own. */
export const OWNER_LABEL: Record<string, string> = { Spouse: "Spouse's account", Joint: "Joint account", Dependent: "Child's account" };
