import { RpcButton, RpcForm } from "@/components/rpc";
import { PrintBar } from "@/components/print";
import { Badge, Glass, PageHeader } from "@/components/ui";
import { agencyOptions, getAgencies, getTeams, getViewer } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Joueurs" };

type Player = {
  id: string; steam_name: string; agency_id: string | null; role: "player" | "admin" | "superadmin"; is_active: boolean; first_name: string | null; last_name: string | null;
  steam_id64: string | null; steam_profile_url: string | null; steam_verified: boolean; email: string; email_confirmed: boolean; last_sign_in_at: string | null; team_id: string | null; created_at: string;
};

export default async function AdminJoueursPage({ searchParams }: PageProps<"/admin/joueurs">) {
  const sp = await searchParams;
  const q = String(sp.q ?? "").trim().toLowerCase();
  const f = String(sp.f ?? ""), ag = String(sp.agence ?? "");
  const supabase = await createClient();
  const [{ data, error }, agencies, teams, viewer] = await Promise.all([supabase.rpc("admin_list_players"), getAgencies(), getTeams(), getViewer()]);
  const agency = new Map(agencies.map((a) => [a.id, a.name]));
  const all = (data ?? []) as Player[];
  const players = all.filter((p) => (!q || [p.steam_name, p.first_name, p.last_name, p.email].some((x) => x?.toLowerCase().includes(q)))
    && (!ag || (ag === "aucune" ? !p.agency_id : p.agency_id === ag))
    && (f !== "steam" || !p.steam_verified) && (f !== "equipe" || !p.team_id) && (f !== "inactifs" || !p.is_active));
  const field = "h-11 rounded-xl bg-black/30 px-3.5 ring-1 ring-inset ring-white/10 focus:outline-none focus:ring-2 focus:ring-charge/70";

  return (
    <>
      <PrintBar edition={"Toutes les éditions"} document="Joueurs (document confidentiel)" />
      <PageHeader eyebrow="Administration" title="Joueurs">{all.length} comptes. Les données personnelles affichées ici sont réservées à l&apos;organisation.
        Un compte Steam vérifié est obligatoire pour inscrire l&apos;équipe et jouer : il l&apos;est seul quand le joueur lie son compte (profil) ; sinon, saisissez son SteamID ici et vérifiez-le. Seul le super-administrateur nomme les administrateurs.</PageHeader>
      {error && <p className="mb-4 text-bad">{error.message}</p>}
      <form className="mb-6 flex flex-wrap gap-2" action="/admin/joueurs">
        <input name="q" defaultValue={q} placeholder="Rechercher (pseudo, nom, e-mail)" aria-label="Rechercher un joueur" className={`${field} w-full max-w-md`} />
        <select name="f" defaultValue={f} aria-label="Filtrer les joueurs" className={field}>
          <option value="">Tous les comptes</option>
          <option value="steam">Steam à vérifier</option>
          <option value="equipe">Sans équipe</option>
          <option value="inactifs">Comptes désactivés</option>
        </select>
        <select name="agence" defaultValue={ag} aria-label="Agence" className={field}>
          <option value="">Toutes les agences</option>
          <option value="aucune">Sans agence</option>
          {agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <button className="glass h-11 !rounded-full px-5 text-sm">Filtrer</button>
      </form>
      {players.length !== all.length && <p className="mb-3 text-sm text-dim">{players.length} compte(s) sur {all.length}.</p>}
      <div className="grid gap-3">
        {players.map((p) => (
          <Glass key={p.id} className="p-5">
            <details>
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{p.steam_name}</span>
                  <span className="ml-2 text-sm text-dim">{p.first_name} {p.last_name} · {p.email}</span>
                  <span className="block text-xs text-faint">
                    {p.agency_id ? agency.get(p.agency_id) : "Sans agence"} · {p.team_id ? teams.get(p.team_id)?.name : "Sans équipe"} · inscrit le {formatDateTime(p.created_at)} · dernière connexion {formatDateTime(p.last_sign_in_at)}
                  </span>
                </span>
                {p.role === "superadmin" && <Badge tone="accent">Super-admin</Badge>}
                {p.role === "admin" && <Badge tone="accent">Admin</Badge>}
                {p.steam_verified ? <Badge tone="good">Steam vérifié</Badge> : <Badge>Steam à vérifier</Badge>}
                {!p.email_confirmed && <Badge tone="muted">E-mail non confirmé</Badge>}
                {!p.is_active && <Badge tone="bad">Désactivé</Badge>}
              </summary>
              <div className="mt-5 grid gap-5 border-t border-line pt-5">
                <RpcForm fn="admin_update_player" fixed={{ p_profile: p.id }} submit="Enregistrer" success="Joueur mis à jour." className="sm:grid-cols-3"
                  fields={[
                    { name: "p_steam_name", label: "Pseudo Steam", required: true, defaultValue: p.steam_name },
                    { name: "p_first_name", label: "Prénom", required: true, defaultValue: p.first_name },
                    { name: "p_last_name", label: "Nom", required: true, defaultValue: p.last_name },
                    { name: "p_steam_id64", label: "SteamID64", defaultValue: p.steam_id64 },
                    { name: "p_steam_profile_url", label: "Lien du profil Steam", defaultValue: p.steam_profile_url, placeholder: "https://steamcommunity.com/profiles/…", wide: true },
                    { name: "p_agency_id", label: "Agence", type: "select", defaultValue: p.agency_id, options: agencyOptions(agencies, p.agency_id) },
                  ]} />
                <div className="flex flex-wrap gap-2">
                  <RpcButton fn="admin_set_player_active" args={{ p_profile: p.id, p_active: !p.is_active }} label={p.is_active ? "Désactiver le compte" : "Réactiver le compte"}
                    variant={p.is_active ? "danger" : "glass"} confirm={p.is_active ? `Désactiver ${p.steam_name} ? Il ne pourra plus agir sur le site.` : undefined} />
                  {p.steam_profile_url && (
                    <a href={p.steam_profile_url} target="_blank" rel="noreferrer" className="glass inline-flex h-11 items-center !rounded-full px-5 text-sm hover:bg-white/10">Ouvrir le profil Steam</a>
                  )}
                  <RpcButton fn="admin_verify_steam" args={{ p_profile: p.id, p_verified: !p.steam_verified }}
                    label={p.steam_verified ? "Annuler la vérification Steam" : "Marquer Steam vérifié"} variant="ghost"
                    confirm={p.steam_verified ? undefined : "Avez-vous vérifié à la main que le lien et le SteamID64 correspondent bien à ce joueur ?"} success="Vérification Steam enregistrée." />
                  {viewer?.isSuperadmin && p.role !== "superadmin" && (
                    <RpcButton fn="admin_set_role" args={{ p_profile: p.id, p_role: p.role === "admin" ? "player" : "admin" }}
                      label={p.role === "admin" ? "Retirer le rôle administrateur" : "Nommer administrateur"} variant="ghost"
                      confirm={p.role === "admin" ? `Retirer les droits d'administration à ${p.steam_name} ?` : `Donner les droits d'administration à ${p.steam_name} ?`} />
                  )}
                </div>
              </div>
            </details>
          </Glass>
        ))}
        {players.length === 0 && <p className="text-dim">Aucun joueur trouvé.</p>}
      </div>
    </>
  );
}
