import { Crown } from "lucide-react";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, PageHeader, TeamMark } from "@/components/ui";
import { getAgencies, getRosters, getTeams } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Équipes" };

export default async function AdminEquipesPage() {
  const supabase = await createClient();
  const [teams, rosters, agencies, { data: profiles }] = await Promise.all([
    getTeams(), getRosters(), getAgencies(), supabase.from("profiles").select("id, steam_name, is_active").order("steam_name"),
  ]);
  const inTeam = new Set([...rosters.values()].flat().map((r) => r.profile_id));
  const free = (profiles ?? []).filter((p) => !inTeam.has(p.id) && p.is_active).map((p) => ({ value: p.id as string, label: p.steam_name as string }));
  const agencyOptions = agencies.map((a) => ({ value: a.id, label: a.name }));
  const list = [...teams.values()].sort((a, b) => a.name.localeCompare(b.name, "fr"));

  return (
    <>
      <PageHeader eyebrow="Administration" title="Équipes">
        L&apos;administration peut modifier une équipe à tout moment, y compris après la clôture des inscriptions (composition, capitaine).
      </PageHeader>
      <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
        <div className="grid content-start gap-3">
          {list.length === 0 && <Glass className="p-6 text-dim">Aucune équipe.</Glass>}
          {list.map((t) => {
            const roster = rosters.get(t.id) ?? [];
            return (
              <Glass key={t.id} id={t.id} className="scroll-mt-28 p-5">
                <details>
                  <summary className="flex cursor-pointer list-none items-center gap-4">
                    <TeamMark name={t.name} logo={t.logo_url} size={40} />
                    <span className="min-w-0 flex-1">
                      <span className="font-semibold">{t.name}</span>{t.tag && <span className="ml-2 text-xs text-dim">[{t.tag}]</span>}
                      <span className="block text-sm text-dim">{roster.length} joueurs · capitaine : {roster.find((r) => r.profile_id === t.captain_id)?.steam_name ?? "aucun"}</span>
                    </span>
                    {!t.captain_id && <Badge tone="bad">Sans capitaine</Badge>}
                  </summary>
                  <div className="mt-5 grid gap-6 border-t border-line pt-5">
                    <RpcForm fn="admin_update_team" fixed={{ p_team: t.id }} submit="Enregistrer" success="Équipe mise à jour." className="sm:grid-cols-2"
                      fields={[
                        { name: "p_name", label: "Nom", required: true, defaultValue: t.name },
                        { name: "p_tag", label: "Tag", defaultValue: t.tag },
                        { name: "p_agency_id", label: "Agence", type: "select", defaultValue: t.agency_id, options: agencyOptions },
                        { name: "p_logo_url", label: "Adresse du logo", defaultValue: t.logo_url, hint: "Vide = pas de logo." },
                      ]} />
                    <div>
                      <p className="eyebrow mb-2">Effectif</p>
                      <ul className="grid gap-1">
                        {roster.map((r) => (
                          <li key={r.profile_id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-3 py-2">
                            <span className="flex items-center gap-2">{r.steam_name}{t.captain_id === r.profile_id && <Crown className="size-4 text-charge" aria-label="Capitaine" />}
                              <Badge tone={r.role === "starter" ? "steel" : "muted"}>{r.role === "starter" ? "Titulaire" : "Remplaçant"}</Badge></span>
                            <span className="flex gap-1">
                              {t.captain_id !== r.profile_id && (
                                <RpcButton fn="admin_set_captain" args={{ p_team: t.id, p_profile: r.profile_id }} label="Capitaine" variant="ghost" className="h-8 px-3"
                                  confirm={`Nommer ${r.steam_name} capitaine de ${t.name} ?`} success="Capitaine remplacé." />
                              )}
                              <RpcButton fn="admin_remove_member" args={{ p_team: t.id, p_profile: r.profile_id }} label="Retirer" variant="ghost" className="h-8 px-3 text-bad"
                                confirm={`Retirer ${r.steam_name} de ${t.name} ?`} />
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    {free.length > 0 && (
                      <RpcForm fn="admin_add_member" fixed={{ p_team: t.id }} submit="Ajouter le joueur" success="Joueur ajouté." className="sm:grid-cols-2"
                        fields={[
                          { name: "p_profile", label: "Joueur sans équipe", type: "select", required: true, options: free },
                          { name: "p_role", label: "Rôle", type: "select", options: [{ value: "starter", label: "Titulaire" }, { value: "substitute", label: "Remplaçant" }], hint: "Vide = titulaire s'il en manque." },
                        ]} />
                    )}
                    <div>
                      <RpcButton fn="admin_delete_team" args={{ p_team: t.id }} label="Supprimer l'équipe" variant="danger"
                        confirm={`Supprimer définitivement ${t.name} ? Impossible si elle a déjà disputé des matchs.`} />
                    </div>
                  </div>
                </details>
              </Glass>
            );
          })}
        </div>
        <Glass className="h-fit p-6">
          <h2 className="mb-5 text-lg font-semibold">Créer une équipe</h2>
          {free.length === 0 ? <p className="text-sm text-dim">Aucun joueur libre pour en être le capitaine.</p> : (
            <RpcForm fn="admin_create_team" submit="Créer" success="Équipe créée." resetOnSuccess className="sm:grid-cols-1"
              fields={[
                { name: "p_name", label: "Nom", required: true },
                { name: "p_tag", label: "Tag" },
                { name: "p_agency_id", label: "Agence", type: "select", required: true, options: agencyOptions },
                { name: "p_captain", label: "Capitaine", type: "select", required: true, options: free },
              ]} />
          )}
        </Glass>
      </div>
    </>
  );
}
