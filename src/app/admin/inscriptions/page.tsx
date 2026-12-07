import Link from "next/link";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, PageHeader, TeamMark } from "@/components/ui";
import { getAgencies, getBoard, getRosters, getTeams, getTournament } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import type { Registration } from "@/lib/types";

export const metadata = { title: "Inscriptions" };

const LABEL: Record<Registration["status"], [string, "accent" | "good" | "bad" | "muted"]> = {
  pending: ["En attente", "accent"], approved: ["Validée", "good"], rejected: ["Refusée", "bad"], withdrawn: ["Retirée", "muted"],
};

export default async function AdminInscriptionsPage() {
  const current = await getTournament();
  if (!current) return <PageHeader eyebrow="Administration" title="Inscriptions">Créez d&apos;abord un tournoi.</PageHeader>;
  const { tournament: t, settings: s } = current;
  const [board, teams, rosters, agencies] = await Promise.all([getBoard(t.id), getTeams(), getRosters(), getAgencies()]);
  const agency = new Map(agencies.map((a) => [a.id, a.name]));
  const order = { pending: 0, approved: 1, rejected: 2, withdrawn: 3 };
  const regs = [...board.registrations].sort((a, b) => order[a.status] - order[b.status] || a.created_at.localeCompare(b.created_at));
  const engaged = new Set(board.registrations.filter((r) => r.status !== "withdrawn").map((r) => r.team_id));
  const free = [...teams.values()].filter((x) => x.tournament_id === t.id && !engaged.has(x.id)).sort((a, b) => a.name.localeCompare(b.name, "fr"));
  const approved = regs.filter((r) => r.status === "approved").length;

  return (
    <>
      <PageHeader eyebrow="Administration" title="Inscriptions">
        {approved} équipe{approved > 1 ? "s" : ""} validée{approved > 1 ? "s" : ""}{s.max_teams ? ` sur ${s.max_teams}` : ""}. Une équipe validée apparaît publiquement comme inscrite.
      </PageHeader>
      <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
        <div className="grid content-start gap-3">
          {regs.length === 0 && <Glass className="p-6 text-dim">Aucune inscription pour l&apos;instant.</Glass>}
          {regs.map((r) => {
            const team = teams.get(r.team_id);
            const roster = rosters.get(r.team_id) ?? [];
            return (
              <Glass key={r.id} className="p-5">
                <div className="flex flex-wrap items-center gap-4">
                  <TeamMark name={team?.name} logo={team?.logo_url} size={44} />
                  <div className="min-w-0 flex-1">
                    <Link href={`/admin/equipes#${r.team_id}`} className="font-semibold hover:text-charge">{team?.name}</Link>
                    <p className="text-sm text-dim">
                      {team?.agency_id ? agency.get(team.agency_id) : "Sans agence"} · {roster.filter((x) => x.role === "starter").length} titulaires, {roster.filter((x) => x.role === "substitute").length} remplaçants · {formatDateTime(r.created_at)}
                    </p>
                    {r.note && <p className="mt-1 text-sm text-dim">Note : {r.note}</p>}
                  </div>
                  <Badge tone={LABEL[r.status][1]}>{LABEL[r.status][0]}</Badge>
                </div>
                <p className="mt-3 text-xs text-faint">{roster.map((x) => x.steam_name).join(" · ")}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {r.status === "pending" && (
                    <>
                      <RpcButton fn="admin_decide_registration" args={{ p_registration: r.id, p_approve: true, p_note: null }} label="Valider" variant="primary" success="Inscription validée." />
                      <details className="w-full">
                        <summary className="cursor-pointer text-sm text-bad">Refuser…</summary>
                        <div className="mt-3">
                          <RpcForm fn="admin_decide_registration" fixed={{ p_registration: r.id, p_approve: false }} submit="Refuser l'inscription" className="sm:grid-cols-1"
                            fields={[{ name: "p_note", label: "Motif (transmis au capitaine)", required: true }]} />
                        </div>
                      </details>
                    </>
                  )}
                  {r.status === "rejected" && (
                    <RpcButton fn="admin_decide_registration" args={{ p_registration: r.id, p_approve: true, p_note: null }} label="Valider finalement" />
                  )}
                  {(r.status === "approved" || r.status === "pending") && (
                    <details className="w-full">
                      <summary className="cursor-pointer text-sm text-dim">Désinscrire l&apos;équipe…</summary>
                      <div className="mt-3">
                        <RpcForm fn="admin_remove_registration" fixed={{ p_registration: r.id }} submit="Désinscrire" className="sm:grid-cols-1"
                          confirm="Désinscrire cette équipe ? Si la compétition a commencé, ses matchs restants seront perdus par forfait."
                          success="Équipe désinscrite."
                          fields={[{ name: "p_reason", label: "Motif", required: true }]} />
                      </div>
                    </details>
                  )}
                </div>
              </Glass>
            );
          })}
        </div>
        <Glass className="h-fit p-6">
          <h2 className="mb-2 text-lg font-semibold">Inscrire une équipe manuellement</h2>
          <p className="mb-5 text-sm text-dim">L&apos;inscription est validée directement, sans acceptation du règlement par le capitaine.</p>
          {free.length === 0 ? <p className="text-sm text-dim">Toutes les équipes sont déjà inscrites.</p> : (
            <RpcForm fn="admin_add_registration" fixed={{ p_tournament: t.id }} submit="Inscrire" success="Équipe inscrite." className="sm:grid-cols-1"
              fields={[{ name: "p_team", label: "Équipe", type: "select", required: true, options: free.map((x) => ({ value: x.id, label: x.name })) }]} />
          )}
        </Glass>
      </div>
    </>
  );
}
