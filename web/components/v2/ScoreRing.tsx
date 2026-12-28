import type React from "react";

/**
 * Thin gold ring around a 0-99 Floor Score (or any short label, like a grade). The arc fills from empty when the ring
 * first appears (a CSS animation from --v-c, the full circumference) and glides when the score changes later; the
 * number itself is shown at once. `small` puts a word above a smaller label (a month over a day). Reduced motion shows the filled arc straight away.
 */
export default function ScoreRing({ score, label, size = 52, title, small }: { score: number; label?: string; size?: number; title?: string; small?: string }) {
  const stroke = Math.max(2.5, size * 0.06);
  const r = size / 2 - stroke;
  const c = 2 * Math.PI * r;
  const fill = Math.max(0, Math.min(100, score));
  const arc = { "--v-c": `${c.toFixed(2)}px`, strokeDashoffset: `${(c * (1 - fill / 100)).toFixed(2)}px` } as React.CSSProperties;
  return (
    <span className="v-ring" style={{ width: size, height: size }} role="img" aria-label={title || `Floor Score ${score} of 100`} title={title}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} className="v-ring__track" strokeWidth={stroke} />
        {fill > 0 && <circle cx={size / 2} cy={size / 2} r={r} className="v-ring__arc" strokeWidth={stroke}
          strokeDasharray={c} style={arc} transform={`rotate(-90 ${size / 2} ${size / 2})`} />}
      </svg>
      {small ? <span className="v-ring__two"><small>{small}</small><b style={{ fontSize: size * 0.34 }}>{label ?? score}</b></span>
        : <b style={{ fontSize: size * (String(label ?? score).length > 3 ? 0.27 : 0.44) }}>{label ?? score}</b>}
    </span>
  );
}
