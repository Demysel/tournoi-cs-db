import type { Metadata } from "next";
import { PrintBar } from "@/components/print";
import { GitFork } from "lucide-react";
import { Bracket } from "@/components/competition";
import { NoTournament } from "@/components/none";
import { Empty, PageHeader } from "@/components/ui";
import { getBoard, getTeams, getTournament, editionOf } from "@/lib/data";
import { FORMAT } from "@/lib/format";

export const metadata: Metadata = { title: "Playoffs" };

export default async function PlayoffsPage({ searchParams }: PageProps<"/playoffs">) {
  const edition = await editionOf(searchParams);
  const current = await getTournament(edition);
  if (!current) return <><PageHeader eyebrow="Phase finale" title="Playoffs" /><NoTournament /></>;
  const [board, teams] = await Promise.all([getBoard(current.tournament.id), getTeams()]);
  const s = current.settings;
  return (
    <>
      <PrintBar edition={current.tournament.name} document="Tableau de la phase finale" />
      <PageHeader eyebrow="Phase finale" title="Playoffs">
        Élimination directe en {FORMAT[s.playoff_format]}, finale en {FORMAT[s.final_format]}. Le vainqueur de chaque match avance automatiquement dès que le résultat est confirmé.
      </PageHeader>
      {board.slots.length === 0 ? (
        <Empty icon={<GitFork className="size-8 rotate-90" />} title="L'arbre n'est pas encore construit">
          Il apparaît dès la validation du tirage au sort : cases « 1er Poule A », « 2e Poule B »…, remplies dès que chaque poule est terminée.
        </Empty>
      ) : (
        <Bracket rounds={board.rounds} slots={board.slots} matches={board.matches} teams={teams} groups={board.groups} />
      )}
    </>
  );
}
