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
        { href: "/admin/tournoi", label: "Éditions" },
        { href: "/admin/inscriptions", label: "Inscriptions", badge: regs ?? 0 },
        { href: "/admin/equipes", label: "Équipes" },
        { href: "/admin/joueurs", label: "Joueurs" },
        { href: "/admin/agences", label: "Agences" },
        { href: "/admin/poules", label: "Poules" },
        { href: "/admin/playoffs", label: "Playoffs" },
        { href: "/admin/matchs", label: "Matchs" },
        { href: "/admin/cartes", label: "Cartes et veto" },
        { href: "/admin/litiges", label: "Litiges", badge: disputes ?? 0 },
        { href: "/admin/discipline", label: "Discipline", badge: appeals ?? 0 },
        { href: "/admin/reglement", label: "Règlement" },
        { href: "/admin/notifications", label: "Notifications" },
        { href: "/admin/journal", label: "Journal" },
        { href: "/admin/site", label: "Site" },
      ]} />
      {children}
    </>
  );
}
