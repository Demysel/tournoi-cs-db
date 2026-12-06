import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, Notice, PageHeader } from "@/components/ui";
import { getTournament } from "@/lib/data";
import { FORMAT, TOURNAMENT_STATUS, formatDate, toParisInput } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Tournament, TournamentStatus } from "@/lib/types";

export const metadata = { title: "Tournoi" };

const FORMATS = Object.entries(FORMAT).map(([value, label]) => ({ value, label }));
// Statuts réglables à la main ; « en cours » et « terminé » découlent du lancement des poules et de la finale.
const MANUAL: TournamentStatus[] = ["upcoming", "registration_open", "registration_closed", "preparation", "finished"];

export default async function AdminTournoiPage() {
  const current = await getTournament();
  const supabase = await createClient();
  const { data: all } = await supabase.from("tournaments").select("*").order("created_at", { ascending: false });

  const create = (
    <Glass className="p-6 md:p-8">
      <h2 className="mb-2 text-lg font-semibold">Créer une édition</h2>
      <p className="mb-6 text-sm text-dim">Un modèle de règlement est créé en brouillon : adaptez-le puis publiez-le avant d&apos;ouvrir les inscriptions.</p>
      <RpcForm fn="admin_create_tournament" submit="Créer le tournoi" success="Tournoi créé." resetOnSuccess
        fields={[
          { name: "p_name", label: "Nom", required: true, placeholder: "Coupe CS2 inter-agences 2027" },
          { name: "p_slug", label: "Identifiant court", required: true, placeholder: "coupe-2027", hint: "Minuscules, chiffres et tirets." },
          { name: "p_tagline", label: "Accroche (facultatif)", wide: true },
          { name: "p_description", label: "Présentation (Markdown, facultatif)", type: "textarea" },
        ]} />
    </Glass>
  );
  if (!current) return <><PageHeader eyebrow="Administration" title="Tournoi" />{create}</>;
  const { tournament: t, settings: s } = current;
  const locked = t.phase !== null;

  return (
    <>
      <PageHeader eyebrow="Administration" title={t.name}>
        <span className="flex flex-wrap items-center gap-2">Édition en cours de gestion <Badge tone="accent">{TOURNAMENT_STATUS[t.status]}</Badge></span>
      </PageHeader>
      <div className="grid gap-6">
        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 text-lg font-semibold">Statut</h2>
          <p className="mb-5 text-sm text-dim">Les poules et l&apos;arbre font passer le tournoi « en cours » ; la finale terminée le passe « terminé ».</p>
          <div className="flex flex-wrap gap-2">
            {MANUAL.filter((st) => st !== t.status).map((st) => (
              <RpcButton key={st} fn="admin_set_tournament_status" args={{ p_tournament: t.id, p_status: st }} label={`→ ${TOURNAMENT_STATUS[st]}`}
                confirm={`Passer le tournoi au statut « ${TOURNAMENT_STATUS[st]} » ?${st === "registration_open" ? " Tous les joueurs seront notifiés." : ""}`} success="Statut mis à jour." />
            ))}
          </div>
        </Glass>

        <Glass className="p-6 md:p-8">
          <h2 className="mb-6 text-lg font-semibold">Informations et dates (heure de Paris)</h2>
          <RpcForm fn="admin_update_tournament" fixed={{ p_tournament: t.id }} submit="Enregistrer" success="Tournoi mis à jour."
            fields={[
              { name: "p_name", label: "Nom", required: true, defaultValue: t.name },
              { name: "p_tagline", label: "Accroche", defaultValue: t.tagline },
              { name: "p_registration_opens_at", label: "Ouverture des inscriptions", type: "datetime-local", defaultValue: toParisInput(t.registration_opens_at) },
              { name: "p_registration_closes_at", label: "Clôture des inscriptions", type: "datetime-local", defaultValue: toParisInput(t.registration_closes_at) },
              { name: "p_starts_at", label: "Début du tournoi", type: "datetime-local", defaultValue: toParisInput(t.starts_at) },
              { name: "p_ends_at", label: "Fin prévue", type: "datetime-local", defaultValue: toParisInput(t.ends_at) },
              { name: "p_description", label: "Présentation (Markdown)", type: "textarea", defaultValue: t.description },
            ]} />
        </Glass>

        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 text-lg font-semibold">Format et règles de jeu</h2>
          {locked && <div className="mb-5"><Notice>La compétition a commencé : le format des phases lancées ne peut plus changer (la base le refusera).</Notice></div>}
          <RpcForm fn="admin_update_settings" asJson="p" fixed={{ p_tournament: t.id }} submit="Enregistrer les réglages" success="Réglages enregistrés." className="sm:grid-cols-3"
            fields={[
              { name: "max_teams", label: "Équipes maximum", type: "number", min: 2, defaultValue: s.max_teams, hint: "Vide = sans limite." },
              { name: "max_teams_per_agency", label: "Équipes max par agence", type: "number", min: 1, defaultValue: s.max_teams_per_agency, hint: "Vide = sans limite." },
              { name: "max_substitutes", label: "Remplaçants maximum", type: "number", min: 0, max: 5, required: true, defaultValue: s.max_substitutes },
              { name: "group_size", label: "Taille cible des poules", type: "number", min: 2, required: true, defaultValue: s.group_size },
              { name: "qualifiers_per_group", label: "Qualifiés par poule", type: "number", min: 1, required: true, defaultValue: s.qualifiers_per_group },
              { name: "forfeit_score", label: "Score d'un forfait (manches)", type: "number", min: 1, required: true, defaultValue: s.forfeit_score },
              { name: "points_win", label: "Points par victoire", type: "number", min: 0, required: true, defaultValue: s.points_win },
              { name: "points_loss", label: "Points par défaite", type: "number", min: 0, required: true, defaultValue: s.points_loss },
              { name: "group_format", label: "Format des poules", type: "select", required: true, defaultValue: s.group_format, options: FORMATS },
              { name: "playoff_format", label: "Format des playoffs", type: "select", required: true, defaultValue: s.playoff_format, options: FORMATS },
              { name: "final_format", label: "Format de la finale", type: "select", required: true, defaultValue: s.final_format, options: FORMATS },
              { name: "group_deadline", label: "Date limite des poules", type: "datetime-local", defaultValue: toParisInput(s.group_deadline) },
              { name: "playoff_deadline", label: "Date limite des playoffs", type: "datetime-local", defaultValue: toParisInput(s.playoff_deadline) },
              { name: "require_same_agency", label: "Tous les joueurs d'une équipe de la même agence", type: "checkbox", defaultValue: s.require_same_agency, wide: true },
              { name: "third_place_match", label: "Match pour la 3e place", type: "checkbox", defaultValue: s.third_place_match, wide: true },
            ]} />
        </Glass>

        {create}

        <Glass className="p-6 md:p-8">
          <h2 className="mb-4 text-lg font-semibold">Toutes les éditions</h2>
          <ul className="grid gap-2 text-sm">
            {((all ?? []) as Tournament[]).map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-4 py-3">
                <span>{x.name} <span className="text-dim">· créé le {formatDate(x.created_at)}</span></span>
                <Badge tone={x.id === t.id ? "accent" : "muted"}>{x.id === t.id ? "Édition gérée" : TOURNAMENT_STATUS[x.status]}</Badge>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-faint">L&apos;édition gérée (et affichée sur le site) est la plus récente qui n&apos;est pas terminée.</p>
        </Glass>
      </div>
    </>
  );
}
