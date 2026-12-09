import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import Link from "next/link";
import "./globals.css";
import { Nav, Logo } from "@/components/nav";
import { getViewer } from "@/lib/data";
import { Toaster } from "@/components/rpc";
import { Suspense } from "react";
import { EditionNote } from "@/components/edition-note";
import { Notice } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { DISCORD_INVITE } from "@/lib/site";

const saira = localFont({ src: "./fonts/saira.woff2", variable: "--font-saira", weight: "100 900", display: "swap", declarations: [{ prop: "font-stretch", value: "50% 125%" }] });
const instrument = localFont({ src: "./fonts/instrument-sans.woff2", variable: "--font-instrument", weight: "400 700", display: "swap" });
const jetbrains = localFont({ src: "./fonts/jetbrains-mono.woff2", variable: "--font-jetbrains", weight: "100 800", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Tournoi CS2 inter-agences", template: "%s · Tournoi CS2 inter-agences" },
  description: "Tournoi Counter-Strike 2 entre les agences, organisé par les représentants du personnel.",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { themeColor: "#07080b", colorScheme: "dark" };

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const [viewer, { data: notice }] = await Promise.all([getViewer(), (await createClient()).rpc("site_notice")]);
  const maintenance = notice as { maintenance: boolean; message: string | null } | null;
  const me = viewer ? { name: viewer.profile.steam_name, avatar: viewer.profile.avatar_url ?? null, unread: viewer.unread, isAdmin: viewer.isAdmin } : null;
  return (
    <html lang="fr" className={`${saira.variable} ${instrument.variable} ${jetbrains.variable} antialiased`}>
      <body className="flex min-h-dvh flex-col">
        <a href="#contenu" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-charge focus:px-4 focus:py-2 focus:text-black">
          Aller au contenu
        </a>
        <div className="atmosphere" aria-hidden />
        <Nav me={me} />
        {viewer && !viewer.profile.is_active && (
          <p className="mx-auto mt-4 max-w-6xl px-4 text-sm text-bad print:hidden">Votre compte est désactivé : vous pouvez consulter le site mais plus agir. Contactez l&apos;organisation.</p>
        )}
        {viewer?.adminExpired && (
          <p className="mx-auto mt-4 max-w-6xl px-4 text-sm text-charge print:hidden">
            Votre session d&apos;administration a plus de 12 h : déconnectez-vous puis reconnectez-vous pour retrouver vos droits d&apos;administration.
          </p>
        )}
        {maintenance?.maintenance && (
          <div className="mx-auto mt-4 w-full max-w-6xl px-4 print:hidden md:px-6">
            <Notice tone="accent">
              <strong>Maintenance en cours.</strong> {maintenance.message ?? "Inscriptions, saisie des résultats et création de matchs sont suspendues."}{" "}
              Le site reste consultable ; aucune donnée n&apos;est perdue.
            </Notice>
          </div>
        )}
        <Suspense><EditionNote /></Suspense>
        <main id="contenu" className="mx-auto w-full max-w-6xl flex-1 px-4 pb-24 pt-6 md:px-6 md:pt-12">{children}</main>
        <Toaster />
        <footer className="border-t border-line print:hidden">
          <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 text-sm text-dim md:flex-row md:items-center md:justify-between md:px-6">
            <div className="flex items-center gap-3">
              <Logo className="size-6 text-ink" />
              <span>Tournoi organisé par les représentants du personnel.</span>
            </div>
            <nav aria-label="Liens secondaires" className="flex flex-wrap gap-x-5 gap-y-2">
              <Link href="/calendrier" className="hover:text-ink">Calendrier</Link>
              <Link href="/resultats" className="hover:text-ink">Résultats</Link>
              <Link href="/palmares" className="hover:text-ink">Palmarès</Link>
              <Link href="/annonces" className="hover:text-ink">Annonces</Link>
              <Link href="/reglement" className="hover:text-ink">Règlement</Link>
              <Link href="/confidentialite" className="hover:text-ink">Confidentialité</Link>
              <Link href="/mentions-legales" className="hover:text-ink">Mentions légales</Link>
              <a href={DISCORD_INVITE} target="_blank" rel="noreferrer" className="hover:text-ink">Discord</a>
            </nav>
          </div>
        </footer>
      </body>
    </html>
  );
}
