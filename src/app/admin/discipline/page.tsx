import Link from "next/link";
import { DecisionCard } from "@/components/discipline";
import { RpcForm } from "@/components/rpc";
import { Glass, Notice, PageHeader } from "@/components/ui";
import { getBoard, getDecisions, getTeams, getTournament, matchLabel } from "@/lib/data";
import { KIND_LABEL, type DecisionKind } from "@/lib/discipline";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Discipline" };

/** Décisions disciplinaires de l'édition courante (et suspensions en cours d'éditions passées), recours à examiner. */
export default async function AdminDisciplinePage() {
  const current = await getTournament();
  if (!current) return (<><PageHeader eyebrow="Administration" title="Discipline" /><Notice>Créez d&apos;abord une édition.</Notice></>);
  const t = current.tournament;
  const supabase = await createClient();
  const [board, teams, { data: players }, dec] = await Promise.all([
    getBoard(t.id), getTeams(),
    supabase.from("profiles").select("id, steam_name").eq("is_active", true).order("steam_name").limit(1000),
    getDecisions(`tournament_id.eq.${t.id},and(kind.eq.suspension,status.eq.active)`),
  ]);
  const matches = board.matches.filter((m) => !m.is_bye && m.team_a_id && m.team_b_id);
  const label = (id: string | null) => {
    const m = id ? board.matches.find((x) => x.id === id) : null;
    return m ? { id: m.id, label: matchLabel(m, board) } : id ? { id, label: "voir le match" } : null;
  };
  const pending = dec.decisions.filter((d) => { const a = dec.appealOf.get(d.id); return a && !a.outcome; });
  const others = dec.decisions.filter((d) => !pending.includes(d));
  const card = (d: (typeof dec.decisions)[number]) => (
    <DecisionCard key={d.id} d={d} appeal={dec.appealOf.get(d.id)} events={dec.eventsOf(d.id)} names={dec.names} match={label(d.match_id)} mode="admin" />
  );

  return (
    <>
      <PageHeader eyebrow="Administration" title="Discipline">
        Avertissements, sanctions sportives, forfaits, disqualifications, suspensions et exclusions de {t.name}, avec leurs recours.
        Rien n&apos;est automatique : chaque décision est motivée, notifiée et inscrite au{" "}
        <Link href="/admin/journal?action=sanction" className="text-charge">journal</Link>.
      </PageHeader>
      <div className="grid gap-8">
        {pending.length > 0 && (
          <section className="grid gap-4">
            <h2 className="text-lg font-semibold">Recours à examiner ({pending.length})</h2>
            {pending.map(card)}
          </section>
        )}

        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 text-lg font-semibold">Nouvelle décision</h2>
          <p className="mb-6 text-sm text-dim">
            L&apos;effet s&apos;applique dès l&apos;enregistrement : forfait = match choisi perdu par forfait ; disqualification = équipe retirée
            de l&apos;édition, matchs restants perdus par forfait, résultats joués conservés ; suspension = le joueur ne peut ni rejoindre ni changer
            d&apos;équipe, ni agir comme capitaine (toutes éditions, jusqu&apos;à la date de fin ou la levée) ; exclusion = joueur retiré de son équipe,
            sans équipe possible dans l&apos;édition. Recours possible pendant 7 jours (joueur visé ou capitaine de l&apos;équipe visée).
          </p>
          <RpcForm fn="admin_add_sanction" fixed={{ p_tournament: t.id }} submit="Enregistrer la décision" success="Décision enregistrée et notifiée." resetOnSuccess
            confirm="Enregistrer cette décision ? Son effet s'applique immédiatement et les personnes concernées sont notifiées."
            fields={[
              { name: "p_kind", label: "Type de décision", type: "select", required: true,
                options: (Object.keys(KIND_LABEL) as DecisionKind[]).map((k) => ({ value: k, label: KIND_LABEL[k] })) },
              { name: "p_team", label: "Équipe visée", type: "select",
                options: [...teams.values()].filter((x) => x.tournament_id === t.id).sort((a, b) => a.name.localeCompare(b.name)).map((x) => ({ value: x.id, label: x.name })),
                hint: "Avertissement, sanction sportive, forfait, disqualification." },
              { name: "p_profile", label: "Joueur visé", type: "select", options: (players ?? []).map((p) => ({ value: p.id as string, label: p.steam_name as string })),
                hint: "Avertissement, sanction sportive, suspension, exclusion (joueur seul, sans équipe)." },
              { name: "p_match", label: "Match concerné", type: "select",
                options: matches.map((m) => ({ value: m.id, label: `${matchLabel(m, board)} — ${teams.get(m.team_a_id!)?.name} contre ${teams.get(m.team_b_id!)?.name}` })),
                hint: "Obligatoire pour un forfait, facultatif sinon." },
              { name: "p_points", label: "Points retirés", type: "number", min: 1, max: 99, hint: "Retrait de points seulement (1 à 99)." },
              { name: "p_ends_at", label: "Fin de la suspension (heure de Paris)", type: "datetime-local", hint: "Suspension seulement. Vide : jusqu'à levée." },
              { name: "p_reason", label: "Motif détaillé", type: "textarea", required: true },
            ]} />
        </Glass>

        <section className="grid gap-4">
          <h2 className="text-lg font-semibold">Décisions ({others.length})</h2>
          {others.length === 0 ? <p className="text-sm text-dim">Aucune décision pour cette édition.</p> : others.map(card)}
        </section>
      </div>
    </>
  );
}
