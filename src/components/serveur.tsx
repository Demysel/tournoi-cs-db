// Serveur de jeu CS2 (MatchZy) d'un match : gestion (administration), accès (équipes), statistiques des joueurs.
import { lookup } from "node:dns/promises";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, Notice, buttonClass } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export type MatchServer = {
  status: "assigned" | "live" | "finished"; label: string; host: string; port: number; loaded: boolean;
  server_id?: string; tv_port?: number | null; last_error?: string | null; live_maps?: Record<string, { map: string; a: number; b: number }>; load?: string;
  dathost?: boolean; loaded_at?: string | null; load_tries?: number; load_error?: string | null;
};
const STATUS = { assigned: "En attente des joueurs", live: "Partie en cours", finished: "Résultat transmis" } as const;

const loadBox = (load: string) => (
  <div>
    <p className="mb-1 text-dim">À coller dans la console du serveur (RCON) pour charger le match :</p>
    <code className="block select-all break-all rounded-xl bg-black/30 px-4 py-3 text-xs ring-1 ring-white/10">{load}</code>
  </div>
);

/** Bloc de la fiche admin d'un match : attribuer un serveur, commande de chargement, état, libérer. */
export async function AdminServerPanel({ matchId }: { matchId: string }) {
  const supabase = await createClient();
  const [{ data: srv }, { data: servers }, { data: busy }] = await Promise.all([
    supabase.rpc("match_server", { p_match: matchId }),
    supabase.from("game_servers").select("id, label, host, port").order("label"),
    supabase.rpc("admin_busy_servers"),
  ]);
  const s = srv as MatchServer | null;
  const taken = new Map(((busy ?? []) as { server_id: string; match_id: string }[]).map((b) => [b.server_id, b.match_id]));
  const maps = Object.entries(s?.live_maps ?? {}).sort(([x], [y]) => Number(x) - Number(y));
  return (
    <div className="mt-8 border-t border-line pt-6">
      <h3 className="mb-3 font-semibold">Serveur de jeu</h3>
      {s && (
        <div className="mb-4 grid gap-3 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <Badge tone={s.status === "live" ? "accent" : s.status === "finished" ? "good" : "muted"}>{STATUS[s.status]}</Badge>
            <span>{s.label} · <code className="select-all">{s.host}:{s.port}</code></span>
          </p>
          {s.status === "assigned" && (
            <p className="text-dim">
              {s.loaded_at ? `Match chargé sur le serveur le ${formatDateTime(s.loaded_at)}.`
                : s.dathost ? `Chargement automatique par DatHost : ${s.load_tries ? `essai ${s.load_tries} sur 5` : "au prochain passage (chaque minute)"}${s.load_error ? ` · ${s.load_error}` : ""}.`
                : "Match pas encore chargé : collez la commande ci-dessous dans la console du serveur."}
            </p>
          )}
          {s.status !== "finished" && s.load && (s.dathost ? <details><summary className="cursor-pointer text-dim">Commande de chargement (secours)</summary>{loadBox(s.load)}</details> : loadBox(s.load))}
          {maps.length > 0 && <p className="text-dim">Scores reçus : {maps.map(([, m]) => `${m.map} ${m.a}-${m.b}`).join(", ")}</p>}
          {s.last_error && <Notice tone="bad">{s.last_error}</Notice>}
          {s.status !== "finished" && (
            <RpcButton fn="admin_release_server" args={{ p_match: matchId }} label="Libérer le serveur" variant="danger" className="h-9 justify-self-start px-3"
              success="Serveur libéré." confirm="Libérer ce serveur ? La commande actuelle ne marchera plus ; une nouvelle attribution en donne une nouvelle." />
          )}
        </div>
      )}
      {(!s || s.status === "finished") && (
        (servers ?? []).length === 0 ? <p className="text-sm text-dim">Aucun serveur déclaré (Phase de jeu → Serveurs).</p> : (
          <RpcForm fn="admin_assign_server" fixed={{ p_match: matchId }} submit="Attribuer le serveur" success="Serveur attribué."
            className="sm:grid-cols-1"
            fields={[{ name: "p_server", label: "Serveur", type: "select", required: true,
              options: (servers ?? []).map((g) => ({ value: g.id, label: `${g.label} (${g.host}:${g.port})${taken.has(g.id) ? " — occupé" : ""}` })),
              hint: "Le veto des cartes doit être terminé : le serveur joue ses cartes et ses côtés, avec prolongations. Un serveur piloté par DatHost est attribué seul 15 min avant l'heure du match." }]} />
        )
      )}
    </div>
  );
}

/** Accès au serveur pour les deux équipes (et l'administration, en spectateur). */
export async function JoinServer({ s, admin }: { s: MatchServer; admin: boolean }) {
  if (s.status === "finished") return null;
  const addr = `${s.host}:${s.port}`;
  // Essais réels : Steam n'accepte que l'adresse IP (pas le nom d'hôte), et seul steam://run/730//+connect rejoint aussi
  // quand CS2 est fermé (steam://connect ne fait alors que lancer le jeu).
  const ip = await lookup(s.host, { family: 4 }).then((r) => r.address, () => s.host);
  return (
    <Glass className="p-6 md:p-8 lg:col-span-2">
      <h2 className="display mb-1 text-3xl">Serveur de jeu</h2>
      <p className="mb-5 text-sm text-dim">
        Le serveur est réglé par le site : joueurs inscrits seulement, cartes et côtés du veto, prolongations jusqu&apos;au vainqueur.
        Le score et les statistiques remontent seuls à la fin. Tapez <code>.ready</code> dans le chat une fois toute l&apos;équipe connectée.
        {admin && " Les administrateurs ayant lié leur compte Steam entrent en spectateurs."}
      </p>
      {s.loaded ? (
        <>
          <div className="flex flex-wrap items-center gap-4">
            {/* Pas de mot de passe dans le lien : CS2 ne rejoignait pas avec (essai réel) ; MatchZy expulse qui n'est pas inscrit. */}
            <a href={`steam://run/730//+connect%20${ip}:${s.port}`} className={buttonClass()}>Rejoindre la partie</a>
            <Badge tone={s.status === "live" ? "accent" : "muted"}>{STATUS[s.status]}</Badge>
          </div>
          <p className="mt-4 text-sm text-dim">
            Le bouton ouvre Steam puis CS2 sur le serveur. Si le jeu ne rejoint pas : console de CS2,{" "}
            <code className="select-all text-ink">connect {addr}</code>
          </p>
        </>
      ) : (
        <p className="text-sm text-dim">Serveur réservé : le match s&apos;y charge, le bouton pour rejoindre apparaît dans un instant (rechargez la page).</p>
      )}
      {admin && s.tv_port && (
        <p className="mt-2 text-sm text-dim">CSTV (retransmission, avec délai) : <code className="select-all text-ink">connect {s.host}:{s.tv_port}</code></p>
      )}
    </Glass>
  );
}

type Stat = { map_number: number; team_id: string | null; player_name: string; kills: number; deaths: number; assists: number;
  damage: number; headshot_kills: number; rounds_played: number; mvp: number };

/** Statistiques par carte transmises par le serveur (publiques quand le match est terminé ; RLS). */
export async function PlayerStats({ matchId, maps, teams }: { matchId: string; maps: { map: string | null }[]; teams: Map<string, string> }) {
  const supabase = await createClient();
  const { data } = await supabase.from("match_player_stats").select("*").eq("match_id", matchId)
    .order("map_number").order("kills", { ascending: false });
  const rows = (data ?? []) as Stat[];
  if (rows.length === 0) return null;
  const nums = [...new Set(rows.map((r) => r.map_number))];
  return (
    <section className="mb-10">
      <h2 className="display mb-4 text-3xl">Statistiques des joueurs</h2>
      <div className="grid gap-4">
        {nums.map((n) => (
          <Glass key={n} className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <caption className="px-4 pt-4 text-left font-semibold">{maps[n]?.map ?? `Carte ${n + 1}`}</caption>
              <thead><tr className="eyebrow border-b border-line text-left [&>th]:px-4 [&>th]:py-3 [&>th]:font-normal">
                <th>Joueur</th><th>Équipe</th><th>K</th><th>D</th><th>A</th><th title="Dégâts par manche">ADR</th><th title="Éliminations à la tête">HS %</th><th>MVP</th>
              </tr></thead>
              <tbody className="tabular">
                {rows.filter((r) => r.map_number === n).map((r, i) => (
                  <tr key={i} className="border-b border-line/60 last:border-0 [&>td]:px-4 [&>td]:py-2">
                    <td className="font-medium">{r.player_name}</td>
                    <td className="text-dim">{teams.get(r.team_id ?? "") ?? ""}</td>
                    <td>{r.kills}</td><td>{r.deaths}</td><td>{r.assists}</td>
                    <td>{r.rounds_played ? Math.round(r.damage / r.rounds_played) : "–"}</td>
                    <td>{r.kills ? Math.round((100 * r.headshot_kills) / r.kills) : 0}</td>
                    <td>{r.mvp}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Glass>
        ))}
      </div>
    </section>
  );
}
