import type { Metadata } from "next";
import { PrintBar } from "@/components/print";
import { CalendarClock } from "lucide-react";
import { MatchCard } from "@/components/competition";
import { NoTournament } from "@/components/none";
import { Empty, PageHeader } from "@/components/ui";
import { getBoard, getTeams, getTournament, matchLabel, editionOf } from "@/lib/data";
import { TZ } from "@/lib/format";

export const metadata: Metadata = { title: "Calendrier" };
const day = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });

export default async function CalendrierPage({ searchParams }: PageProps<"/calendrier">) {
  const edition = await editionOf(searchParams);
  const current = await getTournament(edition);
  if (!current) return <><PageHeader eyebrow="Calendrier" title="Calendrier" /><NoTournament /></>;
  const [board, teams] = await Promise.all([getBoard(current.tournament.id), getTeams()]);
  const open = board.matches.filter((m) => !m.is_bye && !["completed", "forfeit"].includes(m.status) && m.team_a_id && m.team_b_id);
  const dated = open.filter((m) => m.scheduled_at && m.status !== "postponed");
  const undated = open.filter((m) => !dated.includes(m));
  const days = new Map<string, typeof dated>();
  for (const m of dated) {
    const k = day.format(new Date(m.scheduled_at!));
    days.set(k, [...(days.get(k) ?? []), m]);
  }

  return (
    <>
      <PrintBar edition={current.tournament.name} document="Calendrier" />
      <PageHeader eyebrow={current.tournament.name} title="Calendrier">
        Les capitaines fixent leurs dates librement dans les délais de chaque phase. Heures de Paris.
      </PageHeader>
      {open.length === 0 ? (
        <Empty icon={<CalendarClock className="size-8" />} title="Aucun match à venir">Les matchs apparaîtront ici dès le lancement des poules.</Empty>
      ) : (
        <div className="space-y-12">
          {[...days].map(([d, ms]) => (
            <section key={d}>
              <h2 className="display mb-4 text-3xl first-letter:uppercase">{d}</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{ms.map((m) => <MatchCard key={m.id} m={m} teams={teams} label={matchLabel(m, board)} />)}</div>
            </section>
          ))}
          {undated.length > 0 && (
            <section>
              <h2 className="display mb-4 text-3xl">Date à fixer <span className="text-dim">({undated.length})</span></h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{undated.map((m) => <MatchCard key={m.id} m={m} teams={teams} label={matchLabel(m, board)} />)}</div>
            </section>
          )}
        </div>
      )}
    </>
  );
}
