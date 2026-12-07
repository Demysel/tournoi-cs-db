"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "./ui";

type Item = { href: string; label: string; badge?: number; group?: string };

const Badge = ({ n }: { n?: number }) =>
  n ? <span className="tabular rounded-full bg-charge px-1.5 text-[10px] font-bold text-black">{n}</span> : null;

/** Onglets d'une section (Mon espace, Administration). Les pages d'un même `group` forment un onglet, détaillé dessous. */
export function SubNav({ items, label }: { items: Item[]; label: string }) {
  const path = usePathname();
  const root = items[0]?.href;
  const isActive = (it: Item) => (it.href === root ? path === root : path.startsWith(it.href));
  const groups: { label: string; items: Item[] }[] = [];
  for (const it of items) {
    const last = groups.at(-1);
    if (it.group && last?.label === it.group) last.items.push(it);
    else groups.push({ label: it.group ?? it.label, items: [it] });
  }
  const current = groups.find((g) => g.items.some(isActive));

  return (
    <nav aria-label={label} className="mb-10 space-y-2">
      <div>
        {/* Téléphone : les onglets passent à la ligne et se partagent la largeur, sans défilement caché. */}
        <ul className="glass flex flex-wrap gap-1 !rounded-3xl p-1 md:inline-flex md:!rounded-full">
          {groups.map((g) => {
            const active = g === current;
            const single = g.items.length === 1;
            return (
              <li key={g.label} className="flex-auto md:flex-none">
                <Link href={g.items[0].href} aria-current={active && single ? "page" : undefined}
                  className={cx("flex items-center justify-center gap-2 rounded-full px-4 py-2 text-sm transition", active ? "bg-white/10 text-ink" : "text-dim hover:bg-white/5 hover:text-ink")}>
                  {g.label}
                  <Badge n={g.items.reduce((s, it) => s + (it.badge ?? 0), 0)} />
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
      {current && current.items.length > 1 && (
        <div>
          <ul aria-label={current.label} className="flex flex-wrap gap-x-1 pl-2">
            {current.items.map((it) => {
              const active = isActive(it);
              return (
                <li key={it.href}>
                  <Link href={it.href} aria-current={active ? "page" : undefined}
                    className={cx("relative flex items-center gap-2 px-3 py-2 text-sm transition",
                      active ? "text-ink after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-charge" : "text-dim hover:text-ink")}>
                    {it.label}
                    <Badge n={it.badge} />
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </nav>
  );
}
