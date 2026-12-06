"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "./ui";

/** Onglets d'une section (Mon espace, Administration). */
export function SubNav({ items, label }: { items: { href: string; label: string; badge?: number }[]; label: string }) {
  const path = usePathname();
  const root = items[0]?.href;
  return (
    <nav aria-label={label} className="-mx-4 mb-10 overflow-x-auto px-4 md:mx-0 md:px-0">
      <ul className="glass inline-flex min-w-max gap-1 !rounded-[1.6rem] p-1 lg:min-w-0 lg:flex-wrap">
        {items.map((it) => {
          const active = it.href === root ? path === root : path.startsWith(it.href);
          return (
            <li key={it.href}>
              <Link href={it.href} aria-current={active ? "page" : undefined}
                className={cx("flex items-center gap-2 rounded-full px-4 py-2 text-sm transition", active ? "bg-white/10 text-ink" : "text-dim hover:text-ink")}>
                {it.label}
                {!!it.badge && <span className="tabular rounded-full bg-charge px-1.5 text-[10px] font-bold text-black">{it.badge}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
