"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Bell, Menu, Shield, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { cx, PlayerAvatar } from "./ui";
import { DISCORD_INVITE } from "@/lib/site";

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

/** Logo Discord (marque officielle, couleur « Blurple »). */
function DiscordLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.865-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.058a.082.082 0 0 0 .031.056 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .078-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.009c.12.1.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z" />
    </svg>
  );
}

type Me = { name: string; avatar: string | null; unread: number; isAdmin: boolean } | null;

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
            <a href={DISCORD_INVITE} target="_blank" rel="noreferrer" aria-label="Rejoindre le Discord du tournoi" title="Rejoindre le Discord du tournoi"
              className="grid size-10 place-items-center rounded-full text-[#5865F2] transition-colors hover:bg-[#5865F2]/15">
              <DiscordLogo className="size-6" />
            </a>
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
                <Link href="/espace" aria-label="Mon espace" className="rounded-full">
                  <PlayerAvatar name={me.name} url={me.avatar} size={40} />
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
