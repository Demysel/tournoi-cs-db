import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { BarChart3, Crown, Medal } from "lucide-react";
import { Empty, Glass, PageHeader, TeamMark } from "@/components/ui";
import { getAgencies, getStats, getTeams } from "@/lib/data";
import { aggregate, byTitles } from "@/lib/stats";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Statistiques et Hall of Fame" };

type Col<T> = { label: string; title?: string; cell: (r: T) => ReactNode; num?: boolean };

function Table<T>({ caption, cols, rows, rowKey }: { caption: string; cols: Col<T>[]; rows: T[]; rowKey: (r: T) => string }) {
  return (
    <div className="glass -mx-4 overflow-x-auto md:mx-0">
      <table className="w-full min-w-max text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="eyebrow border-b border-line text-left [&>th]:px-3 [&>th]:py-2.5 [&>th]:font-normal">
            {cols.map((c) => <th key={c.label} scope="col" title={c.title} className={c.num ? "text-right" : undefined}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className="border-b border-line/60 last:border-0 [&>td]:px-3 [&>td]:py-2.5">
              {cols.map((c) => <td key={c.label} className={c.num ? "tabular text-right" : undefined}>{c.cell(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function StatistiquesPage() {
  const supabase = await createClient();
  const [{ rows, members }, teams, agencies, { data: eds }] = await Promise.all([
    getStats(), getTeams(), getAgencies(),
    supabase.from("tournaments").select("id, name, slug, ends_at, created_at").order("created_at", { ascending: false }),
  ]);
  const agencyName = new Map(agencies.map((a) => [a.id, a.name]));
  const editions = eds ?? [];
  const edition = new Map(editions.map((e) => [e.id, e]));
  const teamAgency = new Map([...teams.values()].map((t) => [t.id, t.agency_id]));
  const { players, agencies: ag } = aggregate(rows, teamAgency, members);
  const roster = (teamId: string) => members.filter((m) => m.team_id === teamId).map((m) => m.steam_name).join(", ");

  const podium = editions.flatMap((e) => {
    const finalists = rows.filter((r) => r.tournament_id === e.id && r.finalist);
    const champ = finalists.find((r) => r.champion);
    return champ ? [{ e, champ: champ.team_id, runnerUp: finalists.find((r) => !r.champion)?.team_id }] : [];
  });
  const titled = players.filter((p) => p.titles > 0).slice(0, 10);
  const agTitled = ag.filter((a) => a.titles > 0).sort(byTitles).slice(0, 5);
  const agRepresented = [...ag].sort((a, b) => b.players - a.players || b.teams - a.teams).filter((a) => a.players > 0).slice(0, 5);
  const teamRows = [...rows].sort((a, b) =>
    (edition.get(b.tournament_id)?.created_at ?? "").localeCompare(edition.get(a.tournament_id)?.created_at ?? "")
    || Number(b.champion) - Number(a.champion) || Number(b.finalist) - Number(a.finalist) || b.wins - a.wins);
  const teamLink = (id: string) => {
    const t = teams.get(id);
    return <Link href={`/equipes/${id}`} className="flex items-center gap-2 hover:text-charge"><TeamMark name={t?.name} logo={t?.logo_url} size={22} />{t?.name ?? "Équipe"}</Link>;
  };

  if (rows.length === 0) {
    return (
      <>
        <PageHeader eyebrow="Toutes les éditions" title="Statistiques et Hall of Fame" />
        <Empty icon={<BarChart3 className="size-8" />} title="Aucune rencontre validée pour l'instant">
          Les statistiques apparaissent dès le premier résultat confirmé.
        </Empty>
      </>
    );
  }

  return (
    <>
      <PageHeader eyebrow="Toutes les éditions" title="Statistiques et Hall of Fame">
        Uniquement des résultats confirmés ou décidés par l&apos;organisation ; les forfaits sont comptés à part.
        Un joueur reçoit les participations, titres et finales de l&apos;équipe dont il était membre (aucune statistique de jeu individuelle).
      </PageHeader>

      <section aria-labelledby="hof" className="mb-12 grid gap-6">
        <h2 id="hof" className="display text-4xl">Hall of Fame</h2>
        {podium.length === 0 ? <p className="text-dim">Aucune finale disputée pour l&apos;instant.</p> : (
          <ol className="grid gap-4 md:grid-cols-2">
            {podium.map(({ e, champ, runnerUp }) => (
              <li key={e.id}>
                <Glass className="grid gap-3 p-5">
                  <p className="eyebrow">{e.name}</p>
                  <div>
                    <p className="eyebrow flex items-center gap-1 text-charge"><Crown className="size-3.5" /> Champion</p>
                    <div className="display text-2xl">{teamLink(champ)}</div>
                    <p className="text-sm text-dim">{agencyName.get(teams.get(champ)?.agency_id ?? "") ?? "Sans agence"} · {roster(champ)}</p>
                  </div>
                  {runnerUp && (
                    <div>
                      <p className="eyebrow flex items-center gap-1"><Medal className="size-3.5" /> Finaliste</p>
                      <div>{teamLink(runnerUp)}</div>
                    </div>
                  )}
                </Glass>
              </li>
            ))}
          </ol>
        )}
        <div className="grid gap-4 md:grid-cols-3">
          <Glass className="p-5">
            <h3 className="mb-3 font-semibold">Joueurs les plus titrés</h3>
            {titled.length === 0 ? <p className="text-sm text-dim">Aucun titre attribué.</p> : (
              <ol className="grid gap-1 text-sm">{titled.map((p) => (
                <li key={p.profile_id} className="flex justify-between gap-3"><span>{p.steam_name}</span><span className="tabular text-dim">{p.titles} titre{p.titles > 1 ? "s" : ""} · {p.finals} finale{p.finals > 1 ? "s" : ""}</span></li>
              ))}</ol>
            )}
          </Glass>
          <Glass className="p-5">
            <h3 className="mb-3 font-semibold">Agences les plus titrées</h3>
            {agTitled.length === 0 ? <p className="text-sm text-dim">Aucun titre attribué.</p> : (
              <ol className="grid gap-1 text-sm">{agTitled.map((a) => (
                <li key={a.agency_id} className="flex justify-between gap-3"><span>{agencyName.get(a.agency_id)}</span><span className="tabular text-dim">{a.titles} titre{a.titles > 1 ? "s" : ""}</span></li>
              ))}</ol>
            )}
          </Glass>
          <Glass className="p-5">
            <h3 className="mb-3 font-semibold">Agences les plus représentées</h3>
            <ol className="grid gap-1 text-sm">{agRepresented.map((a) => (
              <li key={a.agency_id} className="flex justify-between gap-3"><span>{agencyName.get(a.agency_id)}</span><span className="tabular text-dim">{a.players} joueur{a.players > 1 ? "s" : ""}</span></li>
            ))}</ol>
          </Glass>
        </div>
      </section>

      <section aria-labelledby="ag" className="mb-12 grid gap-4">
        <h2 id="ag" className="display text-3xl">Par agence</h2>
        <p className="text-sm text-dim">Équipes et titres selon l&apos;agence déclarée par l&apos;équipe ; joueurs selon leur agence actuelle.</p>
        <Table caption="Statistiques par agence" rowKey={(a) => a.agency_id}
          rows={[...ag].sort((a, b) => byTitles(a, b) || b.wins - a.wins)}
          cols={[
            { label: "Agence", cell: (a) => agencyName.get(a.agency_id) ?? "Agence" },
            { label: "Éditions", num: true, title: "Éditions avec au moins une équipe", cell: (a) => a.editions },
            { label: "Équipes", num: true, cell: (a) => a.teams },
            { label: "Joueurs", num: true, cell: (a) => a.players },
            { label: "Titres", num: true, cell: (a) => a.titles },
            { label: "Finales", num: true, cell: (a) => a.finals },
            { label: "J", num: true, title: "Rencontres jouées (hors forfaits)", cell: (a) => a.played },
            { label: "V", num: true, title: "Victoires", cell: (a) => a.wins },
            { label: "Nuls", num: true, title: "Parties nulles", cell: (a) => a.draws },
            { label: "Départages", num: true, title: "Parties jouées après un nul", cell: (a) => a.tiebreaks },
            { label: "Rounds", num: true, title: "Rounds gagnés", cell: (a) => a.rounds_won },
          ]} />
      </section>

      <section aria-labelledby="eq" className="mb-12 grid gap-4">
        <h2 id="eq" className="display text-3xl">Par équipe et par édition</h2>
        <Table caption="Statistiques par équipe et par édition" rowKey={(r) => r.team_id} rows={teamRows}
          cols={[
            { label: "Édition", cell: (r) => edition.get(r.tournament_id)?.name ?? "" },
            { label: "Équipe", cell: (r) => teamLink(r.team_id) },
            { label: "Résultat", cell: (r) => (r.champion ? "Champion" : r.finalist ? "Finaliste" : "") },
            { label: "J", num: true, title: "Rencontres jouées (hors forfaits)", cell: (r) => r.played },
            { label: "V", num: true, title: "Victoires", cell: (r) => r.wins },
            { label: "D", num: true, title: "Défaites", cell: (r) => r.losses },
            { label: "Nuls", num: true, title: "Parties nulles", cell: (r) => r.draws },
            { label: "Départages", num: true, title: "Parties jouées après un nul", cell: (r) => r.tiebreaks },
            { label: "Rounds", num: true, title: "Rounds gagnés – perdus", cell: (r) => `${r.rounds_won}–${r.rounds_lost}` },
            { label: "Forfaits", num: true, title: "Gagnés – perdus par forfait", cell: (r) => `${r.forfeit_wins}–${r.forfeit_losses}` },
          ]} />
      </section>

      <section aria-labelledby="jo" className="grid gap-4">
        <h2 id="jo" className="display text-3xl">Par joueur</h2>
        <Table caption="Statistiques par joueur" rowKey={(p) => p.profile_id} rows={players}
          cols={[
            { label: "Joueur", cell: (p) => p.steam_name },
            { label: "Participations", num: true, cell: (p) => p.participations },
            { label: "Titres", num: true, cell: (p) => p.titles },
            { label: "Finales", num: true, cell: (p) => p.finals },
          ]} />
      </section>
    </>
  );
}
