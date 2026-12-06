import type { ReactNode } from "react";
import { Glass } from "./ui";

/** Cadre commun des pages de connexion / inscription. */
export function AuthShell({ eyebrow, title, intro, children, wide }: { eyebrow: string; title: string; intro?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "mx-auto max-w-2xl" : "mx-auto max-w-md"}>
      <p className="eyebrow mb-3">{eyebrow}</p>
      <h1 className="display mb-4 text-5xl md:text-6xl">{title}</h1>
      {intro && <div className="mb-8 text-dim">{intro}</div>}
      <Glass className="p-6 md:p-8">{children}</Glass>
    </div>
  );
}
