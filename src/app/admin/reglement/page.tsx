import { RulesEditor } from "@/components/rules-editor";
import { Glass, PageHeader } from "@/components/ui";
import { getTournament } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Rules } from "@/lib/types";

export const metadata = { title: "Règlement" };

export default async function AdminReglementPage() {
  const current = await getTournament();
  if (!current) return <PageHeader eyebrow="Administration" title="Règlement">Créez d&apos;abord un tournoi.</PageHeader>;
  const supabase = await createClient();
  const { data } = await supabase.from("rules").select("*").eq("tournament_id", current.tournament.id).order("version", { ascending: false });
  const rules = (data ?? []) as Rules[];
  const draft = rules.find((r) => r.status === "draft");
  const published = rules.filter((r) => r.status === "published");
  const base = draft ?? published[0];
  return (
    <>
      <PageHeader eyebrow="Administration" title="Règlement">
        {published[0] ? `Version publiée : ${published[0].version} (${formatDateTime(published[0].published_at)}).` : "Aucune version publiée."}{" "}
        {draft ? `Brouillon modifié le ${formatDateTime(draft.updated_at)}.` : "Pas de brouillon : enregistrer en crée un à partir de la version publiée."}
      </PageHeader>
      <Glass className="p-6 md:p-8">
        <RulesEditor key={base?.id ?? "new"} tournamentId={current.tournament.id} initial={base?.sections ?? []} hasDraft={!!draft} />
      </Glass>
    </>
  );
}
