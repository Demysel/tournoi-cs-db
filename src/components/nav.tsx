"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Bell, Menu, Shield, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { cx } from "./ui";

export const NAV = [
  { href: "/", label: "Accueil" },
  { href: "/tournoi", label: "Le tournoi" },
  { href: "/equipes", label: "Équipes" },
  { href: "/poules", label: "Poules et classements" },
  { href: "/playoffs", label: "Playoffs" },
  { href: "/reglement", label: "Règlement" },
  { href: "/espace", label: "Mon espace" },
];
const MORE = [
  { href: "/calendrier", label: "Calendrier" },
  { href: "/resultats", label: "Résultats" },
  { href: "/palmares", label: "Palmarès" },
  { href: "/statistiques", label: "Statistiques" },
  { href: "/annonces", label: "Annonces" },
];

export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <circle cx="16" cy="16" r="11" fill="none" stroke="currentColor" strokeWidth="2" opacity=".35" />
      <path d="M16 2v7M16 23v7M2 16h7M23 16h7" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="16" cy="16" r="2.6" fill="#ffb020" />
    </svg>
  );
}

type Me = { name: string; unread: number; isAdmin: boolean } | null;

export function Nav({ me }: { me: Me }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
  }, [open]);
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));
  const items = NAV.filter((n) => n.href !== "/espace");

  return (
    <>
      <header className="sticky top-0 z-40 bg-[linear-gradient(var(--color-night)_78%,transparent)] px-3 pb-4 pt-3 print:hidden md:px-6 md:pt-4">
        <nav aria-label="Navigation principale" className="glass mx-auto flex h-14 max-w-6xl items-center gap-2 !rounded-full px-3 md:px-4">
          <Link href="/" className="flex items-center gap-2.5 rounded-full pr-2 text-ink">
            <Logo className="size-7" />
            <span className="display text-xl leading-none">CS2<span className="text-charge">·</span>Inter-agences</span>
          </Link>
          <ul className="ml-auto hidden items-center gap-0.5 lg:flex">
            {items.slice(1).map((n) => (
              <li key={n.href}>
                <Link
                  href={n.href}
                  aria-current={active(n.href) ? "page" : undefined}
                  className={cx(
                    "relative rounded-full px-3 py-2 text-sm transition-colors",
                    active(n.href) ? "text-ink" : "text-dim hover:text-ink",
                  )}
                >
                  {active(n.href) && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-full bg-white/8 ring-1 ring-white/10" />}
                  <span className="relative">{n.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="ml-auto flex items-center gap-1.5 lg:ml-3">
            {me?.isAdmin && (
              <Link href="/admin" className="hidden items-center gap-1.5 rounded-full px-3 py-2 text-sm text-charge hover:bg-charge/10 sm:flex">
                <Shield className="size-4" /> Admin
              </Link>
            )}
            {me ? (
              <>
                <Link href="/espace/notifications" aria-label={`Notifications${me.unread ? ` (${me.unread} non lues)` : ""}`} className="relative grid size-10 place-items-center rounded-full text-dim hover:bg-white/5 hover:text-ink">
                  <Bell className="size-5" />
                  {me.unread > 0 && (
                    <span className="tabular absolute right-1 top-1 grid min-w-4 place-items-center rounded-full bg-charge px-1 text-[10px] font-bold text-black">{me.unread > 99 ? "99+" : me.unread}</span>
                  )}
                </Link>
                <Link href="/espace" aria-label="Mon espace" className="grid size-10 place-items-center rounded-full bg-gradient-to-br from-charge/40 to-steel/40 text-sm font-semibold ring-1 ring-white/20">
                  {me.name.slice(0, 2).toUpperCase()}
                </Link>
              </>
            ) : (
              <Link href="/connexion" className="rounded-full bg-charge px-4 py-2 text-sm font-semibold text-black hover:bg-[#ffc04d]">Connexion</Link>
            )}
            <button type="button" onClick={() => setOpen(true)} aria-label="Ouvrir le menu" aria-expanded={open} className="grid size-10 place-items-center rounded-full text-dim hover:bg-white/5 lg:hidden">
              <Menu className="size-5" />
            </button>
          </div>
        </nav>
      </header>

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog" aria-modal="true" aria-label="Menu"
            className="fixed inset-0 z-50 overflow-y-auto bg-night/80 p-3 backdrop-blur-2xl lg:hidden"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
          >
            <div className="flex h-14 items-center justify-between px-3">
              <span className="display text-xl">Menu</span>
              <button type="button" onClick={() => setOpen(false)} aria-label="Fermer le menu" className="grid size-10 place-items-center rounded-full bg-white/5">
                <X className="size-5" />
              </button>
            </div>
            <ul className="mt-4 space-y-1 px-2">
              {[...NAV, ...(me?.isAdmin ? [{ href: "/admin", label: "Administration" }] : [])].map((n, i) => (
                <motion.li key={n.href} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.03 * i }}>
                  <Link href={n.href} onClick={() => setOpen(false)} className={cx("display block rounded-2xl px-4 py-3 text-4xl", active(n.href) ? "bg-white/8 text-ink" : "text-dim")}>
                    {n.label}
                  </Link>
                </motion.li>
              ))}
            </ul>
            <ul className="mt-6 flex flex-wrap gap-2 px-4">
              {MORE.map((n) => (
                <li key={n.href}><Link href={n.href} onClick={() => setOpen(false)} className="glass block !rounded-full px-4 py-2 text-sm">{n.label}</Link></li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
