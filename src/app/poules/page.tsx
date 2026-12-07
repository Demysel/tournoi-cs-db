import type { Metadata } from "next";
import { PrintBar } from "@/components/print";
import { LayoutGrid } from "lucide-react";
import { MatchCard, StandingsTable } from "@/components/competition";
import { NoTournament } from "@/components/none";
import { Empty, PageHeader } from "@/components/ui";
import { getBoard, getTeams, getTournament, editionOf } from "@/lib/data";
import { RANK_CRITERIA } from "@/lib/format";

export const metadata: Metadata = { title: "Poules et classements" };

export default async function PoulesPage({ searchParams }: PageProps<"/poules">) {
  const edition = await editionOf(searchParams);
  const current = await getTournament(edition);
  if (!current) return <><PageHeader eyebrow="Phase de poules" title="Poules et classements" /><NoTournament /></>;
  const [board, teams] = await Promise.all([getBoard(current.tournament.id), getTeams()]);
  const s = current.settings;

  return (
    <>
      <PrintBar edition={current.tournament.name} document="Poules et classements" />
      <PageHeader eyebrow="Phase de poules" title="Poules et classements">
        Victoire {s.points_win} pt{s.points_win > 1 ? "s" : ""}, défaite {s.points_loss}. Classement : {s.ranking_criteria.map((c) => RANK_CRITERIA[c]?.toLowerCase() ?? c).join(", ")}. Un match nul n&apos;est ni une victoire ni une défaite.
        Les {s.qualifiers_per_group} premières de chaque poule (surlignées) vont en playoffs.
      </PageHeader>
      {board.groups.length === 0 ? (
        <Empty icon={<LayoutGrid className="size-8" />} title="Les poules ne sont pas encore tirées">
          Elles seront constituées par l&apos;organisation après la clôture des inscriptions.
        </Empty>
      ) : (
        <div className="space-y-16">
          {board.groups.map((g) => {
            const rows = board.standings.filter((x) => x.group_id === g.id);
            const rounds = board.rounds.filter((r) => r.phase === "groups");
            const matches = board.matches.filter((m) => m.group_id === g.id && !m.is_bye);
            return (
              <section key={g.id} id={`poule-${g.position}`} className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
                <StandingsTable group={g} rows={rows} teams={teams} qualifiers={s.qualifiers_per_group} />
                <div className="space-y-5">
                  {rounds.map((r) => {
                    const ms = matches.filter((m) => m.round_id === r.id);
                    if (!ms.length) return null;
                    return (
                      <div key={r.id}>
                        <p className="eyebrow mb-2">{r.name}</p>
                        <div className="grid gap-3 sm:grid-cols-2">{ms.map((m) => <MatchCard key={m.id} m={m} teams={teams} />)}</div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
