import Link from "next/link";
import { RpcForm } from "@/components/rpc";
import { Badge, Glass, PageHeader } from "@/components/ui";
import { getTeams } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Dispute, Match, MatchMessage, Result } from "@/lib/types";

type Audit = { id: string; action: string; created_at: string; comment: string | null; before: unknown; after: unknown; match_id: string | null };

export const metadata = { title: "Litiges" };
const KIND: Record<Dispute["kind"], string> = {
  result: "Résultat contesté", no_show: "Absence de l'adversaire", forfeit_request: "Demande de forfait", unresponsive: "Équipe qui ne répond pas",
  scheduling: "Planification", behaviour: "Comportement", other: "Autre",
};

export default async function AdminLitigesPage() {
  const supabase = await createClient();
  const [teams, { data }] = await Promise.all([
    getTeams(),
    supabase.from("match_disputes").select("*, matches(*)").order("status").order("created_at", { ascending: false }).limit(100),
  ]);
  const disputes = (data ?? []) as (Dispute & { matches: Match })[];
  // Dossier de chaque match : parties déclarées, réponses, captures, salon, historique.
  const ids = [...new Set(disputes.map((d) => d.match_id))];
  const [res, ev, msg, logs] = ids.length ? await Promise.all([
    supabase.from("match_results").select("*").in("match_id", ids).order("created_at"),
    supabase.from("match_evidence").select("match_id, storage_path").in("match_id", ids),
    supabase.from("match_messages").select("*").in("match_id", ids).order("created_at"),
    supabase.from("audit_logs").select("id, action, created_at, comment, before, after, match_id").in("match_id", ids).order("created_at"),
  ]) : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }];
  const paths = (ev.data ?? []).map((e) => e.storage_path as string);
  const { data: signed } = paths.length ? await supabase.storage.from("match-evidence").createSignedUrls(paths, 900) : { data: [] };
  const url = new Map((signed ?? []).map((x, i) => [paths[i], x.signedUrl]));
  const of = <T extends { match_id: string | null }>(rows: T[] | null, id: string) => (rows ?? []).filter((r) => r.match_id === id);
  return (
    <>
      <PageHeader eyebrow="Administration" title="Litiges">
        Un match en litige n&apos;est jamais compté au classement. Après décision, il reprend son statut ; pour imposer un score, utilisez « Saisir le résultat officiel » (onglet Matchs).
      </PageHeader>
      <div className="grid gap-3">
        {disputes.length === 0 && <Glass className="p-6 text-dim">Aucun litige.</Glass>}
        {disputes.map((d) => {
          const m = d.matches;
          return (
            <Glass key={d.id} className="p-5">
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-semibold">{teams.get(m.team_a_id ?? "")?.name} – {teams.get(m.team_b_id ?? "")?.name}</span>
                <Badge tone={d.status === "open" ? "bad" : "muted"}>{d.status === "open" ? "Ouvert" : d.status === "resolved" ? "Fondé" : "Rejeté"}</Badge>
                <span className="text-sm text-dim">{KIND[d.kind]} · par {teams.get(d.team_id ?? "")?.name ?? "—"} · {formatDateTime(d.created_at)}</span>
                <span className="ml-auto flex gap-3 text-sm">
                  <Link href={`/matchs/${m.id}`} className="text-dim hover:text-ink">Voir le match et les captures</Link>
                  <Link href={`/admin/matchs?match=${m.id}`} className="text-charge">Gérer le match</Link>
                </span>
              </div>
              <p className="mt-3 whitespace-pre-line text-sm">{d.reason}</p>
              {d.resolution && <p className="mt-2 text-sm text-dim">Décision ({formatDateTime(d.resolved_at)}) : {d.resolution}</p>}
              <details className="mt-4 rounded-xl bg-white/[0.03] p-4">
                <summary className="cursor-pointer text-sm text-charge">Dossier complet</summary>
                <div className="mt-4 grid gap-5 text-sm lg:grid-cols-2">
                  <section>
                    <h3 className="mb-2 font-semibold">Parties déclarées et réponses</h3>
                    <ul className="grid gap-1.5">
                      {of(res.data as Result[], m.id).map((r) => (
                        <li key={r.id}>
                          Partie n° {r.game_no} · {r.maps.map((x) => `${x.map ?? "?"} ${x.a}-${x.b}`).join(", ")} · par {r.team_id ? teams.get(r.team_id)?.name : "l'organisation"}
                          {" · "}<Badge tone={r.status === "confirmed" ? "good" : r.status === "contested" ? "bad" : "muted"}>{r.status === "confirmed" ? "confirmée" : r.status === "contested" ? "contestée" : r.status === "pending" ? "en attente" : "remplacée"}</Badge>
                          {r.comment && <span className="block text-dim">Déclarant : « {r.comment} »</span>}
                          {r.response_comment && <span className="block text-dim">Réponse : « {r.response_comment} »</span>}
                        </li>
                      ))}
                    </ul>
                  </section>
                  <section>
                    <h3 className="mb-2 font-semibold">Captures</h3>
                    <ul className="grid grid-cols-3 gap-2">
                      {of((ev.data ?? []) as { match_id: string; storage_path: string }[], m.id).map((e) => url.get(e.storage_path) && (
                        <li key={e.storage_path}>
                          <a href={url.get(e.storage_path)!} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg ring-1 ring-white/10">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={url.get(e.storage_path)!} alt="Capture" className="aspect-video w-full object-cover" />
                          </a>
                        </li>
                      ))}
                    </ul>
                  </section>
                  <section>
                    <h3 className="mb-2 font-semibold">Salon du match</h3>
                    <ul className="grid max-h-64 gap-1 overflow-y-auto">
                      {of(msg.data as MatchMessage[], m.id).map((x) => (
                        <li key={x.id}><span className="text-dim">{formatDateTime(x.created_at)} · {x.team_id ? teams.get(x.team_id)?.name : "Organisation"} :</span> {x.is_code ? "[code de partie]" : x.body}</li>
                      ))}
                    </ul>
                  </section>
                  <section>
                    <h3 className="mb-2 font-semibold">Historique</h3>
                    <ul className="grid max-h-64 gap-1 overflow-y-auto">
                      {of(logs.data as Audit[], m.id).map((l) => (
                        <li key={l.id}><span className="text-dim">{formatDateTime(l.created_at)}</span> · {l.action}{l.comment ? ` — ${l.comment}` : ""}</li>
                      ))}
                    </ul>
                  </section>
                </div>
              </details>
              {d.status === "open" && (
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <RpcForm fn="admin_resolve_dispute" fixed={{ p_dispute: d.id, p_accept: true }} submit="Signalement fondé" className="sm:grid-cols-1" success="Litige clos."
                    fields={[{ name: "p_resolution", label: "Décision motivée, expliquée aux équipes", type: "textarea", required: true }]} />
                  <RpcForm fn="admin_resolve_dispute" fixed={{ p_dispute: d.id, p_accept: false }} submit="Rejeter le signalement" className="sm:grid-cols-1" success="Litige rejeté."
                    fields={[{ name: "p_resolution", label: "Motif du rejet", type: "textarea", required: true }]} />
                </div>
              )}
            </Glass>
          );
        })}
      </div>
    </>
  );
}
