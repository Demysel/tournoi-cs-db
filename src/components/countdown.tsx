"use client";
// Élément signature : minuteur façon affichage de charge C4, jusqu'au prochain moment clé du tournoi.
import { useEffect, useState } from "react";

const pad = (n: number) => String(n).padStart(2, "0");

export function Countdown({ target, label }: { target: string; label: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0); // première valeur après l'hydratation (l'heure du serveur peut différer)
    const t = setInterval(tick, 1000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, []);
  const ms = Math.max(0, new Date(target).getTime() - (now ?? new Date(target).getTime()));
  const s = Math.floor(ms / 1000);
  const parts = [
    { v: Math.floor(s / 86400), u: "jours" },
    { v: Math.floor((s % 86400) / 3600), u: "heures" },
    { v: Math.floor((s % 3600) / 60), u: "min" },
    { v: s % 60, u: "s" },
  ];
  return (
    <div>
      <p className="eyebrow mb-3 flex items-center gap-2">
        <span className="relative inline-flex size-2">
          <span className="absolute inset-0 animate-ping rounded-full bg-charge/70" />
          <span className="relative size-2 rounded-full bg-charge" />
        </span>
        {label}
      </p>
      <div className="flex items-end gap-2 sm:gap-3" role="timer" aria-live="off" aria-label={`${label} : ${parts.map((p) => `${p.v} ${p.u}`).join(" ")}`}>
        {parts.map((p, i) => (
          <div key={p.u} className="flex items-end gap-2 sm:gap-3">
            {i > 0 && <span className="timer-digit pb-5 text-2xl opacity-60 sm:text-4xl">:</span>}
            <div className="text-center">
              <div className="timer-digit text-4xl leading-none sm:text-6xl" suppressHydrationWarning>{now === null ? "--" : pad(p.v)}</div>
              <div className="eyebrow mt-2 text-[0.6rem]">{p.u}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
