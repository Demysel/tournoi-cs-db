import type { Metadata } from "next";
import { PrintBar } from "@/components/print";
import { Swords } from "lucide-react";
import { MatchCard } from "@/components/competition";
import { NoTournament } from "@/components/none";
import { Empty, PageHeader } from "@/components/ui";
import { getBoard, getTeams, getTournament, matchLabel, editionOf } from "@/lib/data";

export const metadata: Metadata = { title: "Résultats" };

export default async function ResultatsPage({ searchParams }: PageProps<"/resultats">) {
  const edition = await editionOf(searchParams);
  const current = await getTournament(edition);
  if (!current) return <><PageHeader eyebrow="Résultats" title="Résultats" /><NoTournament /></>;
  const [board, teams] = await Promise.all([getBoard(current.tournament.id), getTeams()]);
  const done = board.matches
    .filter((m) => !m.is_bye && (m.status === "completed" || m.status === "forfeit"))
    .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""));
  return (
    <>
      <PrintBar edition={current.tournament.name} document="Résultats" />
      <PageHeader eyebrow={current.tournament.name} title="Résultats">
        Seuls les résultats confirmés par les deux équipes ou par l&apos;organisation sont affichés et comptent au classement.
      </PageHeader>
      {done.length === 0 ? (
        <Empty icon={<Swords className="size-8" />} title="Aucun résultat pour l'instant" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{done.map((m) => <MatchCard key={m.id} m={m} teams={teams} label={matchLabel(m, board)} />)}</div>
      )}
    </>
  );
}
