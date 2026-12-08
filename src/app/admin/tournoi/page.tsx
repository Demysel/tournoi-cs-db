import Link from "next/link";
import { DeleteEdition } from "@/components/admin-builders";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, Notice, PageHeader } from "@/components/ui";
import { getTournament, getViewer } from "@/lib/data";
import { FORMAT, RANK_CRITERIA, TOURNAMENT_STATUS, formatDate, toParisInput } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Phase, Tournament, TournamentStatus } from "@/lib/types";

export const metadata = { title: "Éditions" };

const FORMATS = Object.entries(FORMAT).map(([value, label]) => ({ value, label }));
const CRITERIA = Object.entries(RANK_CRITERIA).map(([value, label]) => ({ value, label }));
const PHASES: [Phase, string][] = [["groups", "phase de poules"], ["playoffs", "phase finale"]];
type Summary = { approved: number; pending: number; incomplete: { team_id: string; name: string; starters: number; required: number }[] };

export default async function AdminTournoiPage({ searchParams }: PageProps<"/admin/tournoi">) {
  const { edition } = await searchParams;
  const current = await getTournament(typeof edition === "string" ? edition : undefined);
  const supabase = await createClient();
  const [{ data: all }, viewer] = await Promise.all([
    supabase.from("tournaments").select("*").order("created_at", { ascending: false }),
    getViewer(),
  ]);
  const editions = (all ?? []) as Tournament[];
  const remove = viewer?.isSuperadmin && editions.length > 0 && (
    <Glass className="p-6 md:p-8">
      <h2 className="mb-2 text-lg font-semibold">Supprimer une édition de test</h2>
      <p className="mb-6 text-sm text-dim">
        Réservé au super-administrateur, pour les éditions créées lors d&apos;essais sur le site. Irréversible : équipes, inscriptions,
        matchs, résultats, captures, logos et annonces de l&apos;édition sont effacés ; les comptes des joueurs sont conservés et la suppression
        est inscrite au journal. Pour garder une édition sans qu&apos;elle soit modifiable, archivez-la plutôt.
      </p>
      <DeleteEdition editions={editions.map((x) => ({ id: x.id, name: x.name }))} />
    </Glass>
  );

  const create = (
    <Glass className="p-6 md:p-8">
      <h2 className="mb-2 text-lg font-semibold">Créer une édition</h2>
      <p className="mb-6 text-sm text-dim">Un modèle de règlement est créé en brouillon : adaptez-le puis publiez-le avant d&apos;ouvrir les inscriptions.
        Les comptes des joueurs sont conservés d&apos;une édition à l&apos;autre ; les équipes et inscriptions sont propres à chaque édition.</p>
      <RpcForm fn="admin_create_tournament" submit="Créer l'édition" success="Édition créée." resetOnSuccess
        fields={[
          { name: "p_name", label: "Nom", required: true, placeholder: "Coupe CS2 inter-agences 2027" },
          { name: "p_slug", label: "Identifiant court", required: true, placeholder: "coupe-2027", hint: "Minuscules, chiffres et tirets." },
          { name: "p_year", label: "Année", type: "number", min: 2000, max: 2100 },
          { name: "p_tagline", label: "Accroche (facultatif)" },
          { name: "p_description", label: "Présentation (Markdown, facultatif)", type: "textarea" },
        ]} />
    </Glass>
  );
  if (!current) return <><PageHeader eyebrow="Administration" title="Éditions" /><div className="grid gap-6">{create}{remove}</div></>;
  const { tournament: t, settings: s } = current;
  const archived = !!t.archived_at;
  const started = t.status === "in_progress" || t.status === "finished";
  const summary = ["registration_closed", "preparation"].includes(t.status) && !t.phase
    ? ((await supabase.rpc("admin_registration_summary", { p_tournament: t.id })).data as Summary | null) : null;

  // Pilotage : l'administration déclenche chaque étape ; rien n'est automatique.
  const steps: { status: TournamentStatus; label: string; confirm: string }[] = [];
  if (t.status === "upcoming") steps.push({ status: "registration_open", label: "Ouvrir les inscriptions", confirm: "Ouvrir les inscriptions ? Une annonce est envoyée à tous les joueurs." });
  if (t.status === "registration_closed" && !t.phase) steps.push({ status: "registration_open", label: "Rouvrir les inscriptions", confirm: "Rouvrir les inscriptions ?" });
  if (t.phase && t.status === "preparation") steps.push({ status: "in_progress", label: "Lancer la compétition", confirm: "Lancer la compétition ? Les capitaines pourront planifier et jouer leurs matchs ; une annonce est envoyée à tous." });
  if (t.status === "in_progress") steps.push({ status: "finished", label: "Clore l'édition", confirm: "Clore l'édition ? Elle passera dans le palmarès." });
  if (!t.phase && ["registration_open", "registration_closed"].includes(t.status)) steps.push({ status: "upcoming", label: "Revenir à « inscriptions à venir »", confirm: "Repasser l'édition en « inscriptions à venir » ?" });

  return (
    <>
      <PageHeader eyebrow="Administration · Éditions" title={t.name}>
        <span className="flex flex-wrap items-center gap-2">
          {t.year && <Badge>{t.year}</Badge>}
          <Badge tone="accent">{TOURNAMENT_STATUS[t.status]}</Badge>
          {archived && <Badge tone="bad">Archivée</Badge>}
          {t.suspended_phases.map((p) => <Badge key={p} tone="bad">{PHASES.find((x) => x[0] === p)?.[1]} suspendue</Badge>)}
        </span>
      </PageHeader>
      <div className="grid gap-6">
        {archived && <Notice tone="accent">Édition archivée : elle reste consultable mais ne se modifie plus.</Notice>}

        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 text-lg font-semibold">Pilotage</h2>
          <p className="mb-5 text-sm text-dim">
            Ouverture → clôture des inscriptions → tirage au sort (onglet Poules) → validation du tirage → lancement → playoffs → clôture.
          </p>
          <div className="flex flex-wrap gap-2">
            {t.status === "registration_open" && (
              <RpcButton fn="admin_close_registrations" args={{ p_tournament: t.id }} label="Clôturer les inscriptions" variant="primary"
                confirm="Clôturer les inscriptions ? Plus aucune équipe ne pourra s'inscrire ; une annonce est envoyée à tous." success="Inscriptions clôturées." />
            )}
            {!archived && steps.map((x) => (
              <RpcButton key={x.status + x.label} fn="admin_set_tournament_status" args={{ p_tournament: t.id, p_status: x.status }}
                label={x.label} confirm={x.confirm} success="Statut mis à jour." variant={x.status === "in_progress" ? "primary" : "glass"} />
            ))}
            {t.status === "finished" && (
              <RpcButton fn="admin_archive_tournament" args={{ p_tournament: t.id, p_archived: !archived }}
                label={archived ? "Désarchiver" : "Archiver l'édition"} confirm={archived ? "Rendre l'édition à nouveau modifiable ?" : "Archiver l'édition ? Elle ne sera plus modifiable."}
                success={archived ? "Édition désarchivée." : "Édition archivée."} />
            )}
          </div>
          {summary && (
            <div className="mt-6 grid gap-3">
              <p className="text-sm">Bilan des inscriptions : <strong>{summary.approved}</strong> validée(s), <strong>{summary.pending}</strong> en attente.</p>
              {summary.pending > 0 && <Notice tone="accent">Statuez sur les inscriptions en attente (onglet <Link className="underline" href="/admin/inscriptions">Inscriptions</Link>) avant le tirage au sort.</Notice>}
              {summary.incomplete.length > 0 && (
                <Notice tone="accent">
                  Équipes incomplètes : {summary.incomplete.map((x) => `${x.name} (${x.starters}/${x.required} titulaires)`).join(", ")}.
                  Complétez-les ou retirez leur inscription avant le tirage.
                </Notice>
              )}
              {summary.pending === 0 && <p className="text-sm text-dim">Étape suivante : <Link className="text-charge underline" href="/admin/poules">tirage au sort des poules</Link>.</p>}
            </div>
          )}
        </Glass>

        {!archived && t.status === "in_progress" && (
          <Glass className="p-6 md:p-8">
            {/* Ouvert d'office quand une phase est suspendue (bouton « Reprendre ») ; replié sinon, action rare. */}
            <details open={t.suspended_phases.length > 0}>
            <summary className="cursor-pointer text-lg font-semibold">Suspendre une phase</summary>
            <p className="mb-6 mt-2 text-sm text-dim">
              Les capitaines ne peuvent plus proposer de créneau ni déclarer ou confirmer de résultat pour les matchs de la phase ;
              l&apos;administration garde la main et le salon des matchs reste ouvert. Les équipes inscrites sont prévenues (site et e-mail),
              les relances s&apos;arrêtent et rien n&apos;est supprimé. À la reprise, prolongez si besoin les dates limites (onglet Matchs).
            </p>
            <div className="grid gap-6">
              {PHASES.filter(([p]) => p === t.phase || t.suspended_phases.includes(p)).map(([p, label]) =>
                t.suspended_phases.includes(p) ? (
                  <div key={p}>
                    <RpcButton fn="admin_suspend_phase" args={{ p_tournament: t.id, p_phase: p, p_suspend: false }} variant="primary"
                      label={`Reprendre la ${label}`} confirm={`Reprendre la ${label} ? Les équipes sont prévenues.`} success="Phase reprise." />
                  </div>
                ) : (
                  <RpcForm key={p} fn="admin_suspend_phase" fixed={{ p_tournament: t.id, p_phase: p, p_suspend: true }}
                    submit={`Suspendre la ${label}`} success="Phase suspendue." confirm={`Suspendre la ${label} ? Les équipes sont prévenues.`}
                    fields={[{ name: "p_reason", label: `Motif de la suspension (${label})`, required: true, wide: true,
                      hint: "Envoyé aux équipes et inscrit au journal." }]} />
                ),
              )}
            </div>
            </details>
          </Glass>
        )}

        <Glass className="p-6 md:p-8">
          <h2 className="mb-6 text-lg font-semibold">Informations et dates (heure de Paris)</h2>
          <RpcForm fn="admin_update_tournament" fixed={{ p_tournament: t.id }} submit="Enregistrer" success="Édition mise à jour."
            fields={[
              { name: "p_name", label: "Nom", required: true, defaultValue: t.name },
              { name: "p_year", label: "Année", type: "number", min: 2000, max: 2100, defaultValue: t.year },
              { name: "p_tagline", label: "Accroche", defaultValue: t.tagline, wide: true },
              { name: "p_registration_opens_at", label: "Ouverture des inscriptions", type: "datetime-local", defaultValue: toParisInput(t.registration_opens_at) },
              { name: "p_registration_closes_at", label: "Clôture des inscriptions", type: "datetime-local", defaultValue: toParisInput(t.registration_closes_at) },
              { name: "p_starts_at", label: "Début du tournoi", type: "datetime-local", defaultValue: toParisInput(t.starts_at) },
              { name: "p_ends_at", label: "Fin prévue", type: "datetime-local", defaultValue: toParisInput(t.ends_at) },
              { name: "p_description", label: "Présentation (Markdown)", type: "textarea", defaultValue: t.description },
            ]} />
        </Glass>

        <Glass className="p-6 md:p-8">
          <details open={!started}>
          <summary className="cursor-pointer text-lg font-semibold">Format, effectifs et règles de jeu</summary>
          <div className="mb-5 mt-2">
            <Notice tone={started ? "accent" : "muted"}>
              {started
                ? "La compétition est lancée : seuls les délais (dates limites, effectifs, réponse) peuvent encore changer."
                : "Ces réglages sont publiés sur la page Règlement et figés au lancement de la compétition."}
            </Notice>
          </div>
          <RpcForm fn="admin_update_settings" asJson="p" fixed={{ p_tournament: t.id }} submit="Enregistrer les réglages" success="Réglages enregistrés." className="sm:grid-cols-3"
            fields={[
              { name: "max_teams", label: "Équipes maximum", type: "number", min: 2, defaultValue: s.max_teams, hint: "Vide = sans limite." },
              { name: "max_teams_per_agency", label: "Équipes max par agence", type: "number", min: 1, defaultValue: s.max_teams_per_agency, hint: "Vide = sans limite." },
              { name: "starters", label: "Titulaires par équipe", type: "number", min: 1, max: 10, required: true, defaultValue: s.starters },
              { name: "max_substitutes", label: "Remplaçants maximum", type: "number", min: 0, max: 5, required: true, defaultValue: s.max_substitutes },
              { name: "min_players", label: "Joueurs minimum pour jouer un match", type: "number", min: 1, max: 10, required: true, defaultValue: s.min_players },
              { name: "roster_deadline", label: "Date limite des effectifs", type: "datetime-local", defaultValue: toParisInput(s.roster_deadline), hint: "Ensuite, tout changement passe par une demande validée." },
              { name: "substitution_rules", label: "Conditions de remplacement", type: "textarea", defaultValue: s.substitution_rules },
              { name: "group_count", label: "Nombre de poules", type: "number", min: 1, defaultValue: s.group_count, hint: "Vide = calculé selon la taille cible." },
              { name: "group_size", label: "Taille cible des poules", type: "number", min: 2, required: true, defaultValue: s.group_size },
              { name: "qualifiers_per_group", label: "Qualifiés par poule", type: "number", min: 1, required: true, defaultValue: s.qualifiers_per_group },
              { name: "points_win", label: "Points par victoire", type: "number", min: 0, required: true, defaultValue: s.points_win },
              { name: "points_loss", label: "Points par défaite", type: "number", min: 0, required: true, defaultValue: s.points_loss },
              { name: "forfeit_score", label: "Score d'un forfait (manches)", type: "number", min: 1, required: true, defaultValue: s.forfeit_score },
              { name: "ranking_criteria", label: "Ordre des critères de classement", type: "order", defaultValue: s.ranking_criteria, options: CRITERIA,
                hint: "Un match nul ne compte ni comme victoire ni comme défaite ; seule la partie décisive compte." },
              { name: "group_format", label: "Format des poules", type: "select", required: true, defaultValue: s.group_format, options: FORMATS },
              { name: "playoff_format", label: "Format des playoffs", type: "select", required: true, defaultValue: s.playoff_format, options: FORMATS },
              { name: "final_format", label: "Format de la finale", type: "select", required: true, defaultValue: s.final_format, options: FORMATS },
              { name: "group_deadline", label: "Date limite des poules", type: "datetime-local", defaultValue: toParisInput(s.group_deadline) },
              { name: "playoff_deadline", label: "Date limite des playoffs", type: "datetime-local", defaultValue: toParisInput(s.playoff_deadline) },
              { name: "response_hours", label: "Délai de réponse attendu (heures)", type: "number", min: 1, max: 720, required: true, defaultValue: s.response_hours, hint: "Au-delà : relance du capitaine et alerte." },
              { name: "match_rules", label: "Paramètres de match (affichés dans le règlement)", type: "textarea", defaultValue: s.match_rules },
              { name: "require_same_agency", label: "Tous les joueurs d'une équipe de la même agence", type: "checkbox", defaultValue: s.require_same_agency, wide: true },
              { name: "third_place_match", label: "Match pour la 3e place", type: "checkbox", defaultValue: s.third_place_match, wide: true },
            ]} />
          </details>
        </Glass>

        {create}

        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 text-lg font-semibold">Dupliquer une édition</h2>
          <p className="mb-6 text-sm text-dim">Reprend les réglages (sans les dates limites) et le règlement en brouillon. Aucune équipe n&apos;est copiée.</p>
          <RpcForm fn="admin_duplicate_tournament" submit="Dupliquer" success="Édition dupliquée." resetOnSuccess
            fields={[
              { name: "p_source", label: "Édition modèle", type: "select", required: true, defaultValue: t.id, options: editions.map((x) => ({ value: x.id, label: x.name })) },
              { name: "p_name", label: "Nom de la nouvelle édition", required: true },
              { name: "p_slug", label: "Identifiant court", required: true, hint: "Minuscules, chiffres et tirets." },
              { name: "p_year", label: "Année", type: "number", min: 2000, max: 2100 },
            ]} />
        </Glass>

        <Glass className="p-6 md:p-8">
          <h2 className="mb-4 text-lg font-semibold">Toutes les éditions</h2>
          <ul className="grid gap-2 text-sm">
            {editions.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-4 py-3">
                <Link href={`/admin/tournoi?edition=${x.slug}`} className="hover:text-charge">
                  {x.name} <span className="text-dim">· {x.year ?? "année non renseignée"} · créée le {formatDate(x.created_at)}</span>
                </Link>
                <span className="flex gap-2">
                  {x.archived_at && <Badge tone="bad">Archivée</Badge>}
                  <Badge tone={x.id === t.id ? "accent" : "muted"}>{TOURNAMENT_STATUS[x.status]}</Badge>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-faint">
            L&apos;édition affichée sur le site (et gérée par les autres onglets) est la plus récente qui n&apos;est ni terminée ni archivée,
            en privilégiant celle dont les inscriptions sont ouvertes ou qui est en cours. Cliquez une édition pour modifier ses réglages ici.
          </p>
        </Glass>
        {remove}
      </div>
    </>
  );
}
