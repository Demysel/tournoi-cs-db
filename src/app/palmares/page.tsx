import type { Metadata } from "next";
import { PrintBar } from "@/components/print";
import Link from "next/link";
import { Crown } from "lucide-react";
import { Empty, Glass, PageHeader, TeamMark } from "@/components/ui";
import { getTeams } from "@/lib/data";
import { formatDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Tournament } from "@/lib/types";

export const metadata: Metadata = { title: "Palmarès" };

const LINKS = [["/poules", "Poules"], ["/playoffs", "Phase finale"], ["/resultats", "Résultats"], ["/equipes", "Équipes"], ["/reglement", "Règlement"]] as const;

export default async function PalmaresPage() {
  const supabase = await createClient();
  const [{ data }, teams] = await Promise.all([
    supabase.from("tournaments").select("*").eq("status", "finished").order("ends_at", { ascending: false, nullsFirst: false }),
    getTeams(),
  ]);
  const editions = (data ?? []) as Tournament[];
  return (
    <>
      <PrintBar edition={"Toutes les éditions"} document="Palmarès" />
      <PageHeader eyebrow="Toutes les éditions" title="Palmarès" />
      {editions.length === 0 ? (
        <Empty icon={<Crown className="size-8" />} title="Aucune édition terminée">Le premier champion sera inscrit ici à l&apos;issue de la finale.</Empty>
      ) : (
        <ol className="space-y-4">
          {editions.map((t) => {
            const champ = t.champion_team_id ? teams.get(t.champion_team_id) : null;
            return (
              <li key={t.id}>
                <Glass className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center">
                  <div className="flex-1">
                    <p className="eyebrow mb-1">{t.ends_at ? formatDate(t.ends_at) : formatDate(t.updated_at)}</p>
                    <h2 className="display text-4xl">{t.name}</h2>
                    <nav aria-label={`Consulter ${t.name}`} className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-dim">
                      {LINKS.map(([href, label]) => <Link key={href} href={`${href}?edition=${t.slug}`} className="hover:text-ink">{label}</Link>)}
                    </nav>
                  </div>
                  {champ ? (
                    <Link href={`/equipes/${champ.id}`} className="flex items-center gap-4 rounded-2xl bg-charge/10 px-5 py-3 ring-1 ring-charge/30 hover:bg-charge/15">
                      <TeamMark name={champ.name} logo={champ.logo_url} side="a" size={48} />
                      <div>
                        <p className="eyebrow flex items-center gap-1 text-charge"><Crown className="size-3.5" /> Champion</p>
                        <p className="display text-2xl">{champ.name}</p>
                      </div>
                    </Link>
                  ) : <p className="text-dim">Champion non désigné</p>}
                </Glass>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
