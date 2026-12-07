import Link from "next/link";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, Notice, PageHeader } from "@/components/ui";
import { getViewer } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Serveurs" };

type Server = { id: string; label: string; host: string; port: number; tv_port: number | null };
type MapRow = { id: string; name: string; server_name: string | null };
const defaultServerName = (name: string) => `de_${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`; // même règle que private.map_server_name

/** Serveurs CS2 (plugin MatchZy) déclarés par l'organisation et nom des cartes sur ces serveurs. */
export default async function AdminServeursPage() {
  const supabase = await createClient();
  const [{ data: servers }, { data: busy }, { data: maps }, { data: hz }, viewer] = await Promise.all([
    supabase.from("game_servers").select("*").order("label"),
    supabase.rpc("admin_busy_servers"),
    supabase.from("maps").select("id, name, server_name").order("name"),
    supabase.rpc("admin_hetzner_state"),
    getViewer(),
  ]);
  const h = (hz ?? { token: false, gslt: 0, check: null, locations: null }) as { token: boolean; gslt: number; check: string | null; locations: string[] | null };
  const taken = new Map(((busy ?? []) as { server_id: string; match_id: string; status: string }[]).map((b) => [b.server_id, b]));

  return (
    <>
      <PageHeader eyebrow="Administration" title="Serveurs">
        Serveurs CS2 avec le plugin MatchZy. Attribuez un serveur à un match depuis <Link href="/admin/matchs" className="text-charge">Matchs</Link>{" "}
        (veto terminé), puis collez la commande affichée dans la console du serveur : il lit le match sur le site et y renvoie le score
        et les statistiques. Une machine par match ou une machine à plusieurs ports : un serveur = une adresse et un port.
      </PageHeader>
      <Glass className="mb-6 p-6 md:p-8">
        <h2 className="mb-2 text-lg font-semibold">Hetzner Cloud et jetons Steam</h2>
        <p className="mb-6 text-sm text-dim">
          Pour lancer les machines chez Hetzner : jeton API du projet (Hetzner Console → projet → Sécurité → Jetons API, lecture et écriture)
          et un jeton de serveur Steam par serveur lancé en même temps (steamcommunity.com/dev/managegameservers, application 730).
          Rangés chiffrés dans Supabase, jamais réaffichés.
        </p>
        <dl className="mb-6 grid gap-2 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-dim">Jeton API Hetzner</dt>
          <dd className="flex flex-wrap items-center gap-2">
            {h.token ? <Badge tone="good">Enregistré dans le coffre</Badge> : <Badge tone="bad">Absent</Badge>}
            {h.check === "ok" && <Badge tone="good">Essai réussi</Badge>}
            {h.check === "pending" && <span className="text-dim">Essai en cours : rechargez la page.</span>}
            {h.locations && <span className="text-dim">Emplacements accessibles : {h.locations.join(", ")}</span>}
          </dd>
          <dt className="text-dim">Jetons Steam (GSLT)</dt>
          <dd>{h.gslt ? <Badge tone="good">{h.gslt} enregistré{h.gslt > 1 ? "s" : ""}</Badge> : <Badge tone="bad">Aucun</Badge>}</dd>
        </dl>
        {h.check && !["ok", "pending"].includes(h.check) && <div className="mb-6"><Notice tone="bad">{h.check}</Notice></div>}
        {viewer?.isSuperadmin ? (
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="grid content-start gap-3">
              <RpcForm fn="admin_set_hetzner_token" submit={h.token ? "Remplacer le jeton" : "Enregistrer le jeton"} success="Jeton enregistré dans le coffre." resetOnSuccess
                className="sm:grid-cols-1" fields={[{ name: "p_token", label: "Jeton API Hetzner", type: "password", required: true }]} />
              {h.token && <RpcButton fn="admin_check_hetzner" args={{}} label="Essayer le jeton" variant="ghost" className="justify-self-start"
                success="Essai envoyé à Hetzner : rechargez la page dans quelques secondes." />}
            </div>
            <RpcForm fn="admin_set_gslt_tokens" submit={h.gslt ? "Remplacer les jetons" : "Enregistrer les jetons"} success="Jetons enregistrés dans le coffre." resetOnSuccess
              className="sm:grid-cols-1" fields={[{ name: "p_tokens", label: "Jetons Steam, un par ligne", type: "textarea", required: true,
                hint: "Remplace la liste entière. 4 jetons pour 4 matchs en même temps." }]} />
          </div>
        ) : <p className="text-sm text-dim">Les jetons se saisissent par le super-administrateur.</p>}
      </Glass>
      <div className="grid gap-6 lg:grid-cols-2">
        <Glass className="p-6 md:p-8">
          <h2 className="mb-4 text-lg font-semibold">Serveurs déclarés</h2>
          <RpcForm fn="admin_save_game_server" fixed={{ p_id: null }} submit="Ajouter le serveur" success="Serveur ajouté." resetOnSuccess
            fields={[
              { name: "p_label", label: "Nom", required: true, placeholder: "Ex. : Serveur 1" },
              { name: "p_host", label: "Adresse (IP ou nom d'hôte)", required: true, placeholder: "Ex. : 203.0.113.10" },
              { name: "p_port", label: "Port du jeu", type: "number", required: true, defaultValue: 27015, min: 1, max: 65535 },
              { name: "p_tv_port", label: "Port CSTV (facultatif)", type: "number", min: 1, max: 65535, hint: "Pour suivre ou retransmettre la partie." },
            ]} />
          {(servers ?? []).length === 0 ? <p className="mt-6 text-sm text-dim">Aucun serveur déclaré.</p> : (
            <ul className="mt-6 grid gap-2">
              {((servers ?? []) as Server[]).map((g) => {
                const b = taken.get(g.id);
                return (
                  <li key={g.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-white/[0.03] px-4 py-3 text-sm">
                    <span className="font-medium">{g.label}</span>
                    <code className="text-dim">{g.host}:{g.port}{g.tv_port ? ` · CSTV ${g.tv_port}` : ""}</code>
                    {b ? <Link href={`/admin/matchs?match=${b.match_id}`}><Badge tone="accent">{b.status === "live" ? "Partie en cours" : "Attribué"}</Badge></Link>
                      : <Badge tone="good">Libre</Badge>}
                    <span className="ml-auto">
                      <RpcButton fn="admin_delete_game_server" args={{ p_id: g.id }} label="Supprimer" variant="danger" className="h-9 px-3" success="Serveur supprimé."
                        confirm={`Supprimer ${g.label} ? Refusé s'il est attribué à un match.`} />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Glass>
        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 text-lg font-semibold">Nom des cartes sur le serveur</h2>
          <p className="mb-6 text-sm text-dim">Vide = nom proposé (« de_ » suivi du nom). À changer pour une carte qui ne suit pas cette règle (cs_office…).</p>
          {(maps ?? []).length === 0 ? <p className="text-sm text-dim">Aucune carte au catalogue.</p> : (
            <ul className="grid gap-3">
              {((maps ?? []) as MapRow[]).map((m) => (
                <li key={m.id}>
                  <RpcForm fn="admin_set_map_server_name" fixed={{ p_id: m.id }} submit="Enregistrer" success="Nom enregistré." className="items-end sm:grid-cols-[1fr_auto]"
                    fields={[{ name: "p_server_name", label: m.name, defaultValue: m.server_name, placeholder: defaultServerName(m.name) }]} />
                </li>
              ))}
            </ul>
          )}
        </Glass>
      </div>
    </>
  );
}
