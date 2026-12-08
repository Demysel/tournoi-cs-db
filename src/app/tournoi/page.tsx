import type { Metadata } from "next";
import { PrintBar } from "@/components/print";
import Markdown from "react-markdown";
import { NoTournament } from "@/components/none";
import { Badge, Glass, LinkButton, PageHeader } from "@/components/ui";
import { getBoard, getTournament, editionOf } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import { FORMAT, TOURNAMENT_STATUS, formatDateTime, plural } from "@/lib/format";

export const metadata: Metadata = { title: "Le tournoi" };

export default async function TournoiPage({ searchParams }: PageProps<"/tournoi">) {
  const edition = await editionOf(searchParams);
  const current = await getTournament(edition);
  if (!current) return <><PageHeader eyebrow="Le tournoi" title="Présentation" /><NoTournament /></>;
  const { tournament: t, settings: s } = current;
  const [board, { data: onServer }] = await Promise.all([getBoard(t.id), (await createClient()).rpc("servers_auto")]);
  const approved = board.registrations.filter((r) => r.status === "approved").length;

  const steps = [
    { title: "Inscriptions", text: `Du ${formatDateTime(t.registration_opens_at)} au ${formatDateTime(t.registration_closes_at)}. Le capitaine inscrit son équipe complète (${plural(s.starters, "titulaire")}, jusqu'à ${plural(s.max_substitutes, "remplaçant")}) et accepte le règlement ; l'organisation valide.` },
    { title: "Phase de poules", text: `Poules d'environ ${s.group_size} équipes tirées au sort, chaque équipe rencontre toutes les autres une fois, en ${FORMAT[s.group_format]}. Victoire ${plural(s.points_win, "point")}, défaite ${plural(s.points_loss, "point")}, pas de match nul.${s.group_deadline ? ` Matchs à jouer avant le ${formatDateTime(s.group_deadline)}.` : ""}` },
    { title: "Playoffs", text: `Les ${s.qualifiers_per_group} premières de chaque poule se qualifient. Élimination directe en ${FORMAT[s.playoff_format]}, finale en ${FORMAT[s.final_format]}${s.third_place_match ? ", avec un match pour la 3e place" : ""}. Si le nombre de qualifiés ne remplit pas l'arbre, les meilleures têtes de série sont exemptées du premier tour.${s.playoff_deadline ? ` Fin de la phase : ${formatDateTime(s.playoff_deadline)}.` : ""}` },
  ];

  return (
    <>
      <PrintBar edition={t.name} document="Présentation de l'édition" />
      <PageHeader eyebrow="Le tournoi" title={t.name}>
        <div className="flex flex-wrap items-center gap-2"><Badge tone="accent">{TOURNAMENT_STATUS[t.status]}</Badge>{t.tagline && <span>{t.tagline}</span>}</div>
      </PageHeader>

      {t.description && <Glass className="prose-rules mb-12 p-6 md:p-8"><Markdown>{t.description}</Markdown></Glass>}

      <h2 className="display mb-6 text-4xl">Déroulement</h2>
      <ol className="mb-14 grid gap-4 md:grid-cols-3">
        {steps.map((st, i) => (
          <li key={st.title}>
            <Glass className="h-full p-6">
              <p className="eyebrow mb-3 text-charge">Étape {i + 1}</p>
              <h3 className="display mb-3 text-3xl">{st.title}</h3>
              <p className="text-sm leading-relaxed text-dim">{st.text}</p>
            </Glass>
          </li>
        ))}
      </ol>

      <h2 className="display mb-6 text-4xl">En pratique</h2>
      <Glass className="mb-10 p-6 md:p-8">
        <dl className="grid gap-x-10 gap-y-5 sm:grid-cols-2">
          <Item k="Équipes acceptées" v={`${approved}${s.max_teams ? ` sur ${s.max_teams} places` : ""}`} />
          <Item k="Composition" v={`${plural(s.starters, "titulaire")} + ${plural(s.max_substitutes, "remplaçant")} au plus`} />
          <Item k="Agences" v={s.require_same_agency ? "Tous les joueurs d'une équipe viennent de la même agence" : "Équipes multi-agences autorisées"} />
          {s.max_teams_per_agency && <Item k="Limite par agence" v={plural(s.max_teams_per_agency, "équipe")} />}
          <Item k="Planification" v="Libre : les capitaines s'accordent sur un créneau depuis la page du match ; en BO3 et BO5, toutes les cartes se jouent à la suite sur ce créneau" />
          <Item k="Résultats" v={onServer
            ? "Transmis automatiquement par le serveur de jeu ; l'organisation tranche en cas de litige"
            : "Déclarés par un capitaine, confirmés par l'adversaire ; l'organisation tranche en cas de litige"} />
          <Item k="Forfait" v={`Victoire ${s.forfeit_score}–0 sur chaque carte nécessaire`} />
          <Item k="Fuseau horaire" v="Toutes les heures sont celles de Paris" />
        </dl>
      </Glass>
      <div className="flex flex-wrap gap-3">
        <LinkButton href="/reglement">Lire le règlement</LinkButton>
        <LinkButton href="/equipes" variant="glass">Équipes inscrites</LinkButton>
      </div>
    </>
  );
}

function Item({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="eyebrow mb-1">{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}
