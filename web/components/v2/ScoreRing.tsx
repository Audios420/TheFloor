"use client";
import { useEffect, useState } from "react";

/** Thin gold ring around a 0-99 Floor Score (or any short label, like a grade). */
export default function ScoreRing({ score, label, size = 52, title }: { score: number; label?: string; size?: number; title?: string }) {
  const [shown, setShown] = useState(0);
  useEffect(() => { const t = requestAnimationFrame(() => setShown(score)); return () => cancelAnimationFrame(t); }, [score]);
  const stroke = Math.max(2.5, size * 0.06);
  const r = size / 2 - stroke;
  const c = 2 * Math.PI * r;
  return (
    <span className="v-ring" style={{ width: size, height: size }} role="img" aria-label={title || `Floor Score ${score} of 100`} title={title}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} className="v-ring__track" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} className="v-ring__arc" strokeWidth={stroke}
          strokeDasharray={c} strokeDashoffset={c * (1 - shown / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <b style={{ fontSize: size * 0.44 }}>{label ?? score}</b>
    </span>
  );
}
