import type { OwnRow, RecordRow, TradeCounts } from "./v2/trackCore";

export type Party = "D" | "R" | "I" | null;
export type Chamber = "House" | "Senate";

export interface MemberLite {
  slug: string;
  full_name: string;
  party: Party;
  state: string | null;
  chamber: Chamber;
}

export interface Trade extends MemberLite {
  id: number;
  ticker: string | null;
  asset: string;
  company: string | null;
  type: "buy" | "sell" | "exchange";
  owner: string;
  amount_low: number | null;
  amount_high: number | null;
  trade_date: string | null;
  disclosure_date: string | null;
  filing_lag_days: number | null;
  source_url: string;
  /** "ocr" when the trade was read from a scanned paper filing (may contain reading errors). */
  source?: "efile" | "ocr";
  /** Option trades: "call", "put", or "option" when the kind can't be read. */
  option_kind?: "call" | "put" | "option" | null;
  /** % since the trade date (what the member got). */
  chg: number | null;
  /** % since the disclosure date (what a follower could get), and SPY over the same days. */
  chg_disc?: number | null;
  spy_disc?: number | null;
  /** The stock's sector is overseen by one of the member's committees. */
  committee_hit?: boolean;
  /** Unusual-trade reasons (recent buys only). */
  unusual?: string[] | null;
  /** Feed only: the member's disclosed trades (all time) and estimated 1-year return, %. */
  member_trades?: number | null;
  member_ret?: number | null;
}

export interface Series { d: string[]; m: number[]; s: number[] }

export interface Profile {
  trades_12m: number;
  trades_total: number;
  avg_lag: number | null;
  late_12m: number;
  ret: Record<string, number | null>;
  spy: Record<string, number | null>;
  chart: Record<string, Series>;
  holdings: { ticker: string; name: string; pct: number; sector: string }[];
  sectors: [string, number][];
  sector_basis: "holdings" | "trades" | null;
  est_low: number | null;
  est_high: number | null;
  overlap: { pct: number; n: number; total: number; sectors: string[] } | null;
  history: {
    id: number; ticker: string | null; asset: string; type: Trade["type"]; owner: string; low: number | null; high: number | null;
    traded: string | null; disclosed: string | null; lag: number | null; url: string; chg: number | null; chg_disc?: number | null; option?: "call" | "put" | "option" | null; name: string | null;
    source?: "efile" | "ocr";
  }[];
  as_of: string | null;
}

export interface MemberDetail extends MemberLite {
  id: number;
  district: number | null;
  in_office: boolean;
  bioguide: string | null;
  committees: { id: string; name: string; role: string | null; sectors: string[] }[];
  family?: { owner: string; trades: number; buys?: number; stock_buys?: number; volume: number | null; measured: number; vs_spy: number | null; latest: string | null }[];
  flagged?: any[];
  following: boolean;
  bell: boolean;
  /** How their stock buys did when copied on the disclosure date, per horizon (days). */
  track: (RecordRow & { shrunk: number | null })[];
  /** How the same buys did for the member, counted from the day they bought. Shown apart, and never part of the grade. */
  own: OwnRow[];
  /** All their trades by kind, for saying why something can't be measured. */
  counts: TradeCounts;
  profile: Profile | null;
  profile_error?: string;
}
