import Link from "next/link";
import { RpcForm } from "@/components/rpc";
import { Badge, Glass, PageHeader } from "@/components/ui";
import { getTeams } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Dispute, Match } from "@/lib/types";

export const metadata = { title: "Litiges" };
const KIND: Record<Dispute["kind"], string> = { result: "Résultat contesté", scheduling: "Planification", no_show: "Absence de l'adversaire", behaviour: "Comportement", other: "Autre" };

export default async function AdminLitigesPage() {
  const supabase = await createClient();
  const [teams, { data }] = await Promise.all([
    getTeams(),
    supabase.from("match_disputes").select("*, matches(*)").order("status").order("created_at", { ascending: false }).limit(100),
  ]);
  const disputes = (data ?? []) as (Dispute & { matches: Match })[];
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
              {d.status === "open" && (
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <RpcForm fn="admin_resolve_dispute" fixed={{ p_dispute: d.id, p_accept: true }} submit="Signalement fondé" className="sm:grid-cols-1" success="Litige clos."
                    fields={[{ name: "p_resolution", label: "Décision expliquée aux équipes", type: "textarea", required: true }]} />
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
