import Link from "next/link";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, PageHeader } from "@/components/ui";
import { getAgencies, getStats, getTeams } from "@/lib/data";
import { aggregate } from "@/lib/stats";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Agences" };

/** Référentiel des agences : informations, désactivation, joueurs rattachés, équipes par édition, statistiques. */
export default async function AdminAgencesPage() {
  const supabase = await createClient();
  const [agencies, teams, { rows, members }, { data: profiles }, { data: eds }] = await Promise.all([
    getAgencies(), getTeams(), getStats(),
    supabase.from("profiles").select("id, steam_name, agency_id, is_active").order("steam_name"),
    supabase.from("tournaments").select("id, name"),
  ]);
  const edition = new Map((eds ?? []).map((e) => [e.id, e.name as string]));
  const stats = new Map(aggregate(rows, new Map([...teams.values()].map((t) => [t.id, t.agency_id])), members).agencies.map((a) => [a.agency_id, a]));

  return (
    <>
      <PageHeader eyebrow="Administration" title="Agences">
        Liste proposée aux joueurs à l&apos;inscription et aux équipes. Une agence désactivée n&apos;est plus proposée ; les joueurs et équipes
        déjà rattachés la gardent. Le rattachement d&apos;un joueur se modifie dans <Link href="/admin/joueurs" className="text-charge">Joueurs</Link>.
        Statistiques détaillées : <Link href="/statistiques" className="text-charge">Statistiques et Hall of Fame</Link>.
      </PageHeader>
      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Glass className="p-6">
          {agencies.length === 0 && <p className="text-dim">Aucune agence : ajoutez-en avant d&apos;ouvrir les inscriptions.</p>}
          <ul className="grid gap-4">
            {agencies.map((a) => {
              const players = (profiles ?? []).filter((p) => p.agency_id === a.id);
              const own = [...teams.values()].filter((t) => t.agency_id === a.id);
              const s = stats.get(a.id);
              return (
                <li key={a.id} aria-label={`Agence ${a.name}`} className="grid gap-3 rounded-xl bg-white/[0.03] p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-semibold">{a.name}</h2>
                    {!a.is_active && <Badge tone="muted">Désactivée</Badge>}
                    <span className="text-sm text-dim">
                      {s ? `${s.editions} édition(s) · ${s.titles} titre(s) · ${s.finals} finale(s) · ${s.played} rencontre(s) jouée(s), ${s.wins} victoire(s)` : "Aucune rencontre validée"}
                    </span>
                  </div>
                  <details className="text-sm">
                    <summary className="cursor-pointer text-dim">Modifier le nom, la ville, les informations</summary>
                    <RpcForm fn="admin_upsert_agency" fixed={{ p_id: a.id }} submit="Enregistrer" success="Agence mise à jour." className="mt-3 sm:grid-cols-2"
                      fields={[
                        { name: "p_name", label: "Nom", required: true, defaultValue: a.name },
                        { name: "p_city", label: "Ville ou localisation", defaultValue: a.city },
                        { name: "p_info", label: "Informations complémentaires", type: "textarea", defaultValue: a.info, wide: true },
                      ]} />
                  </details>
                  <details className="text-sm">
                    <summary className="cursor-pointer text-dim">Joueurs rattachés ({players.length})</summary>
                    <p className="mt-2">{players.length === 0 ? "Aucun." : players.map((p) => p.steam_name + (p.is_active ? "" : " (compte désactivé)")).join(", ")}</p>
                  </details>
                  <details className="text-sm">
                    <summary className="cursor-pointer text-dim">Équipes ({own.length})</summary>
                    <ul className="mt-2 grid gap-1">
                      {own.map((t) => <li key={t.id}><Link href={`/equipes/${t.id}`} className="hover:text-charge">{t.name}</Link> <span className="text-dim">· {edition.get(t.tournament_id)}</span></li>)}
                    </ul>
                  </details>
                  <div className="flex flex-wrap gap-2">
                    <RpcButton fn="admin_set_agency_active" args={{ p_id: a.id, p_active: !a.is_active }} variant="ghost" className="h-9 px-3"
                      label={a.is_active ? "Désactiver" : "Réactiver"} success={a.is_active ? "Agence désactivée." : "Agence réactivée."}
                      confirm={a.is_active ? `Désactiver « ${a.name} » ? Elle ne sera plus proposée ; les rattachements existants sont conservés.` : undefined} />
                    <RpcButton fn="admin_delete_agency" args={{ p_id: a.id }} label="Supprimer" variant="ghost" className="h-9 px-3 text-bad"
                      confirm={`Supprimer l'agence « ${a.name} » ? Impossible si des joueurs ou des équipes y sont rattachés.`} />
                  </div>
                </li>
              );
            })}
          </ul>
        </Glass>
        <Glass className="h-fit p-6">
          <h2 className="mb-5 text-lg font-semibold">Ajouter une agence</h2>
          <RpcForm fn="admin_upsert_agency" fixed={{ p_id: null }} submit="Ajouter" success="Agence ajoutée." resetOnSuccess className="sm:grid-cols-1"
            fields={[
              { name: "p_name", label: "Nom", required: true },
              { name: "p_city", label: "Ville ou localisation (facultatif)" },
              { name: "p_info", label: "Informations complémentaires (facultatif)", type: "textarea" },
            ]} />
        </Glass>
      </div>
    </>
  );
}
