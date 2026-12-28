/** A letter for a member's shrunk average excess return when copied (points vs the S&P 500). Beta. */
export function grade(shrunk: number | null, ranked: boolean): string {
  if (!ranked || shrunk === null) return "–";
  if (shrunk >= 4) return "A";
  if (shrunk >= 2.5) return "A−";
  if (shrunk >= 1.5) return "B+";
  if (shrunk >= 0.75) return "B";
  if (shrunk >= 0) return "B−";
  if (shrunk >= -1) return "C";
  return "D";
}

