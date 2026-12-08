import { SubNav } from "@/components/subnav";
import { requireAdmin } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: { default: "Administration", template: "%s · Administration" } };

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  await requireAdmin();
  const supabase = await createClient();
  const [{ count: disputes }, { count: regs }, { count: appeals }] = await Promise.all([
    supabase.from("match_disputes").select("id", { count: "exact", head: true }).eq("status", "open"),
    supabase.from("tournament_registrations").select("id", { count: "exact", head: true }).eq("status", "pending"),
    supabase.from("sanction_appeals").select("id", { count: "exact", head: true }).is("answered_at", null),
  ]);
  return (
    <>
      <SubNav label="Administration" items={[
        { href: "/admin", label: "Tableau de bord" },
        { href: "/admin/tournoi", label: "Éditions", group: "Édition et équipes" },
        { href: "/admin/inscriptions", label: "Inscriptions", group: "Édition et équipes", badge: regs ?? 0 },
        { href: "/admin/equipes", label: "Équipes", group: "Édition et équipes" },
        { href: "/admin/joueurs", label: "Joueurs", group: "Édition et équipes" },
        { href: "/admin/agences", label: "Agences", group: "Édition et équipes" },
        { href: "/admin/poules", label: "Poules", group: "Phase de jeu" },
        { href: "/admin/playoffs", label: "Playoffs", group: "Phase de jeu" },
        { href: "/admin/matchs", label: "Matchs", group: "Phase de jeu" },
        { href: "/admin/cartes", label: "Cartes et veto", group: "Phase de jeu" },
        { href: "/admin/serveurs", label: "Serveurs", group: "Phase de jeu" },
        { href: "/admin/litiges", label: "Litiges", group: "Arbitrage", badge: disputes ?? 0 },
        { href: "/admin/discipline", label: "Discipline", group: "Arbitrage", badge: appeals ?? 0 },
        { href: "/admin/reglement", label: "Règlement", group: "Arbitrage" },
        { href: "/admin/notifications", label: "Notifications", group: "Réglages" },
        { href: "/admin/journal", label: "Journal", group: "Réglages" },
        { href: "/admin/site", label: "Site", group: "Réglages" },
        { href: "/admin/discord", label: "Discord", group: "Réglages" },
      ]} />
      {children}
    </>
  );
}
