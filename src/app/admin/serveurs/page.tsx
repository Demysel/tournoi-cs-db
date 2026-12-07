import Link from "next/link";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, PageHeader } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Serveurs" };

type Server = { id: string; label: string; host: string; port: number; tv_port: number | null; dathost: boolean };
type MapRow = { id: string; name: string; server_name: string | null };
const defaultServerName = (name: string) => `de_${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`; // même règle que private.map_server_name

/** Serveurs CS2 (plugin MatchZy) déclarés par l'organisation et nom des cartes sur ces serveurs. */
export default async function AdminServeursPage() {
  const supabase = await createClient();
  const [{ data: servers }, { data: busy }, { data: maps }, { data: queue }] = await Promise.all([
    supabase.from("game_servers").select("*").order("label"),
    supabase.rpc("admin_busy_servers"),
    supabase.from("maps").select("id, name, server_name").order("name"),
    supabase.rpc("admin_server_queue"),
  ]);
  const taken = new Map(((busy ?? []) as { server_id: string; match_id: string; status: string }[]).map((b) => [b.server_id, b]));

  return (
    <>
      <PageHeader eyebrow="Administration" title="Serveurs">
        Serveurs CS2 avec le plugin MatchZy : le serveur lit le match sur le site et y renvoie le score et les statistiques. Un serveur
        piloté par DatHost est attribué seul 15 minutes avant l&apos;heure du match (veto terminé) et le match y est chargé sans rien
        coller ; sans serveur libre, le match attend le premier qui se libère. Sinon : attribution depuis{" "}
        <Link href="/admin/matchs" className="text-charge">Matchs</Link> et commande à coller dans la console du serveur.
      </PageHeader>
      <div className="grid gap-6 lg:grid-cols-2">
        <Glass className="p-6 md:p-8">
          <h2 className="mb-4 text-lg font-semibold">Serveurs déclarés</h2>
          <RpcForm fn="admin_save_game_server" fixed={{ p_id: null }} submit="Ajouter le serveur" success="Serveur ajouté." resetOnSuccess
            fields={[
              { name: "p_label", label: "Nom", required: true, placeholder: "Ex. : Serveur 1" },
              { name: "p_host", label: "Adresse (IP ou nom d'hôte)", required: true, placeholder: "Ex. : 203.0.113.10" },
              { name: "p_port", label: "Port du jeu", type: "number", required: true, defaultValue: 27015, min: 1, max: 65535 },
              { name: "p_tv_port", label: "Port CSTV (facultatif)", type: "number", min: 1, max: 65535, hint: "Pour suivre ou retransmettre la partie." },
              { name: "p_dathost", label: "Piloté par DatHost (attribution et chargement automatiques)", type: "checkbox", defaultValue: true, wide: true },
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
                    {g.dathost && <Badge tone="muted">Automatique</Badge>}
                    <span className="ml-auto flex gap-2">
                      <RpcButton fn="admin_save_game_server" args={{ p_id: g.id, p_label: g.label, p_host: g.host, p_port: g.port, p_tv_port: g.tv_port, p_dathost: !g.dathost }}
                        label={g.dathost ? "Passer en manuel" : "Piloter par DatHost"} variant="ghost" className="h-9 px-3"
                        success={g.dathost ? "Serveur en attribution manuelle." : "Serveur piloté par DatHost."} />
                      <RpcButton fn="admin_delete_game_server" args={{ p_id: g.id }} label="Supprimer" variant="danger" className="h-9 px-3" success="Serveur supprimé."
                        confirm={`Supprimer ${g.label} ? Refusé s'il est attribué à un match.`} />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {(queue ?? []).length > 0 && (
            <div className="mt-6">
              <h3 className="mb-2 font-semibold">En attente d&apos;un serveur libre</h3>
              <ol className="grid gap-1 text-sm">
                {((queue ?? []) as { match_id: string; label: string; scheduled_at: string }[]).map((q) => (
                  <li key={q.match_id}><Link href={`/admin/matchs?match=${q.match_id}`} className="text-charge">{q.label}</Link>
                    <span className="text-dim"> · {formatDateTime(q.scheduled_at)}</span></li>
                ))}
              </ol>
            </div>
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
