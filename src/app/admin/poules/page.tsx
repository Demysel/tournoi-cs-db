import { DrawEditor } from "@/components/admin-builders";
import { StandingsTable } from "@/components/competition";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Glass, Notice, PageHeader } from "@/components/ui";
import { getBoard, getTeams, getTournament } from "@/lib/data";
import { formatDateTime, toParisInput } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Poules" };

export default async function AdminPoulesPage() {
  const current = await getTournament();
  if (!current) return <PageHeader eyebrow="Administration" title="Poules">Créez d&apos;abord un tournoi.</PageHeader>;
  const { tournament: t, settings: s } = current;
  const [board, teams] = await Promise.all([getBoard(t.id), getTeams()]);
  const approved = board.registrations.filter((r) => r.status === "approved").map((r) => teams.get(r.team_id)!).filter(Boolean);
  const groupOptions = board.groups.map((g) => ({ value: g.id, label: g.name }));
  const rounds = board.rounds.filter((r) => r.phase === "groups");

  if (board.groups.length === 0) {
    const ready = ["registration_closed", "preparation"].includes(t.status);
    const { data: draw } = await (await createClient()).from("draws").select("*").eq("tournament_id", t.id).maybeSingle();
    const pending = board.registrations.filter((r) => r.status === "pending").length;
    return (
      <>
        <PageHeader eyebrow="Administration" title="Tirage au sort">
          {approved.length} équipes validées · {s.group_count ? `${s.group_count} poules demandées` : `taille cible : ${s.group_size} équipes par poule`}.
          Le tirage est fait par le serveur et journalisé ; vous pouvez le relancer ou le modifier, puis le valider.
        </PageHeader>
        <div className="grid gap-6">
          {!ready && <Notice tone="accent">Clôturez d&apos;abord les inscriptions (onglet Éditions) : le tirage se fait après la clôture.</Notice>}
          {ready && pending > 0 && <Notice tone="accent">Statuez d&apos;abord sur {pending} inscription(s) en attente (onglet Inscriptions).</Notice>}
          {ready && approved.length < 2 && <Notice>Il faut au moins 2 équipes validées.</Notice>}
          {ready && pending === 0 && approved.length >= 2 && (
            <Glass className="p-6 md:p-8">
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-dim">
                  {draw ? `Tirage n° ${draw.runs} du ${formatDateTime(draw.updated_at)} — brouillon visible de l'administration seule.` : "Aucun tirage pour le moment."}
                </p>
                <RpcButton fn="admin_run_draw" args={{ p_tournament: t.id }} label={draw ? "Relancer le tirage" : "Lancer le tirage au sort"}
                  variant={draw ? "glass" : "primary"} confirm={draw ? "Relancer le tirage ? Le brouillon actuel (et vos modifications) sera remplacé." : undefined}
                  success="Tirage effectué." />
              </div>
              {draw && (
                <DrawEditor key={`${draw.runs}-${draw.updated_at}`} tournamentId={t.id} initial={draw.groups}
                  teams={approved.map((x) => ({ id: x.id, name: x.name, agencyId: x.agency_id }))} />
              )}
            </Glass>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <PageHeader eyebrow="Administration" title="Poules">
        Déplacer une équipe n&apos;est possible que si aucun résultat n&apos;existe dans les deux poules concernées (les matchs sont régénérés).
      </PageHeader>
      {t.status === "preparation" && (
        <Glass className="mb-8 flex flex-wrap items-center justify-between gap-4 p-6">
          <p className="text-sm">Tirage validé, matchs créés. Les capitaines ne peuvent planifier et jouer qu&apos;après le lancement.</p>
          <RpcButton fn="admin_set_tournament_status" args={{ p_tournament: t.id, p_status: "in_progress" }} label="Lancer la compétition" variant="primary"
            confirm="Lancer la compétition ? Une annonce est envoyée à tous les joueurs." success="Compétition lancée." />
        </Glass>
      )}
      <div className="grid gap-6 xl:grid-cols-2">
        {board.groups.map((g) => {
          const rows = board.standings.filter((x) => x.group_id === g.id);
          return (
            <div key={g.id} className="grid content-start gap-3">
              <StandingsTable group={g} rows={rows} teams={teams} qualifiers={s.qualifiers_per_group} />
              <Glass className="p-5">
                <details>
                  <summary className="cursor-pointer text-sm text-dim">Déplacer une équipe ou fixer un départage manuel</summary>
                  <div className="mt-4 grid gap-5">
                    <RpcForm fn="admin_move_group_team" submit="Déplacer" success="Équipe déplacée, matchs régénérés." className="sm:grid-cols-2"
                      confirm="Déplacer cette équipe ? Les matchs des deux poules seront régénérés."
                      fields={[
                        { name: "p_team", label: "Équipe", type: "select", required: true, options: rows.map((r) => ({ value: r.team_id, label: teams.get(r.team_id)?.name ?? "" })) },
                        { name: "p_group", label: "Vers", type: "select", required: true, options: groupOptions.filter((o) => o.value !== g.id) },
                      ]} />
                    <RpcForm fn="admin_set_tiebreak" fixed={{ p_group: g.id }} submit="Enregistrer le départage" success="Départage enregistré, classement recalculé." className="sm:grid-cols-2"
                      fields={[
                        { name: "p_team", label: "Équipe", type: "select", required: true, options: rows.map((r) => ({ value: r.team_id, label: teams.get(r.team_id)?.name ?? "" })) },
                        { name: "p_tiebreak", label: "Rang de départage", type: "number", min: 1, hint: "Utilisé en dernier critère (1 = devant). Vide = aucun." },
                      ]} />
                  </div>
                </details>
              </Glass>
            </div>
          );
        })}
      </div>

      <Glass className="mt-8 p-6 md:p-8">
        <h2 className="mb-2 text-lg font-semibold">Dates limites par journée (heure de Paris)</h2>
        <p className="mb-5 text-sm text-dim">Vide = date limite générale des poules{s.group_deadline ? "" : " (non définie)"}.</p>
        <div className="grid gap-4 md:grid-cols-2">
          {rounds.map((r) => (
            <div key={r.id} className="rounded-xl bg-white/[0.03] p-4">
              <p className="mb-3 font-medium">{r.name}</p>
              <RpcForm fn="admin_set_round_deadline" fixed={{ p_round: r.id }} submit="Enregistrer" success="Date limite enregistrée." className="sm:grid-cols-1"
                fields={[{ name: "p_deadline_local", label: "Date limite", type: "datetime-local", defaultValue: toParisInput(r.deadline) }]} />
            </div>
          ))}
        </div>
      </Glass>

      <Glass className="mt-8 border-bad/30 p-6">
        <h2 className="mb-2 text-lg font-semibold text-bad">Réinitialiser les poules</h2>
        <p className="mb-4 text-sm text-dim">Supprime les poules, leurs matchs et le classement. Impossible si l&apos;arbre des playoffs existe.</p>
        <RpcButton fn="admin_reset_groups" args={{ p_tournament: t.id }} label="Réinitialiser les poules" variant="danger"
          confirm="Supprimer toutes les poules et leurs matchs (résultats compris) ?" success="Poules réinitialisées." />
      </Glass>
    </>
  );
}
