import Link from "next/link";
import { DeclareResult } from "@/components/match-actions";
import { RpcForm } from "@/components/rpc";
import { AdminServerPanel } from "@/components/serveur";
import { Badge, Glass, PageHeader, cx } from "@/components/ui";
import { getBoard, getTeams, getTournament, matchLabel } from "@/lib/data";
import { ALERT, MATCH_STATUS, displayStatus, formatDateTime, statusTone, toParisInput } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { MatchStatus } from "@/lib/types";
import { phasePool } from "@/lib/veto";


export const metadata = { title: "Matchs" };
const SETTABLE: MatchStatus[] = ["to_schedule", "proposal_pending", "scheduled", "in_progress", "disputed", "postponed", "replay_needed"];

export default async function AdminMatchsPage({ searchParams }: PageProps<"/admin/matchs">) {
  const sp = await searchParams;
  const current = await getTournament();
  if (!current) return <PageHeader eyebrow="Administration" title="Matchs">Créez d&apos;abord un tournoi.</PageHeader>;
  const [board, teams, { data: alertRows }] = await Promise.all([
    getBoard(current.tournament.id), getTeams(),
    (await createClient()).rpc("admin_match_alerts", { p_tournament: current.tournament.id }),
  ]);
  const alerts = (alertRows ?? []) as { match_id: string; kind: string; since: string; team_id: string | null }[];
  const alertsOf = (id: string) => alerts.filter((x) => x.match_id === id);
  const watch = sp.statut === "surveiller";
  const statut = typeof sp.statut === "string" && sp.statut in MATCH_STATUS ? (sp.statut as MatchStatus) : null;
  const phase = sp.phase === "groups" || sp.phase === "playoffs" ? sp.phase : null;
  const real = board.matches.filter((m) => !m.is_bye && m.team_a_id && m.team_b_id);
  const roundNo = new Map(board.rounds.map((r) => [r.id, r.number]));
  const groupPos = new Map(board.groups.map((g) => [g.id, g.position]));
  const list = real.filter((m) => (!statut || m.status === statut) && (!phase || m.phase === phase) && (!watch || alertsOf(m.id).length > 0))
    .sort((x, y) => x.phase.localeCompare(y.phase) || roundNo.get(x.round_id)! - roundNo.get(y.round_id)! || (groupPos.get(x.group_id ?? "") ?? 0) - (groupPos.get(y.group_id ?? "") ?? 0));
  const sel = typeof sp.match === "string" ? real.find((m) => m.id === sp.match) : undefined;
  const qs = (o: Record<string, string | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ statut: watch ? "surveiller" : statut, phase, ...o })) if (v) p.set(k, v);
    return `/admin/matchs${p.size ? `?${p}` : ""}`;
  };

  return (
    <>
      <PageHeader eyebrow="Administration" title="Matchs">Fixer une date, changer un statut, saisir ou corriger un résultat, prononcer un forfait. Heures de Paris.</PageHeader>

      {sel && (() => {
        const a = teams.get(sel.team_a_id!)!, b = teams.get(sel.team_b_id!)!;
        const done = ["completed", "forfeit"].includes(sel.status);
        return (
          <Glass className="mb-8 p-6 md:p-8">
            <div className="mb-6 flex flex-wrap items-center gap-3">
              <h2 className="display text-4xl">{a.name} <span className="text-faint">–</span> {b.name}</h2>
              <Badge tone={statusTone(sel.status)}>{displayStatus(sel)}</Badge>
              <span className="text-sm text-dim">{matchLabel(sel, board)} · {formatDateTime(sel.scheduled_at)}</span>
              <Link href={`/matchs/${sel.id}`} className="ml-auto text-sm text-charge">Propositions, captures et signalements →</Link>
            </div>
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="grid content-start gap-6">
                {!done && (
                  <RpcForm fn="admin_set_match_schedule" fixed={{ p_match: sel.id }} submit="Fixer la date" success="Date fixée, équipes notifiées." className="sm:grid-cols-1"
                    fields={[{ name: "p_slot_local", label: "Date et heure (Paris)", type: "datetime-local", required: true, defaultValue: toParisInput(sel.scheduled_at) }]} />
                )}
                {!done && (
                  <RpcForm fn="admin_extend_match" fixed={{ p_match: sel.id }} submit="Accorder la prolongation" success="Délai modifié, équipes notifiées." className="sm:grid-cols-1"
                    fields={[
                      { name: "p_deadline_local", label: "Nouvelle date limite du match (Paris)", type: "datetime-local", defaultValue: toParisInput(sel.deadline),
                        hint: "Vide = retour à la date limite de la journée ou de la phase." },
                      { name: "p_note", label: "Justification (communiquée aux équipes)", required: true },
                    ]} />
                )}
                {!done && (
                  <RpcForm fn="admin_set_match_status" fixed={{ p_match: sel.id }} submit="Changer le statut" success="Statut modifié." className="sm:grid-cols-1"
                    fields={[{ name: "p_status", label: "Statut", type: "select", required: true, defaultValue: sel.status, options: SETTABLE.map((v) => ({ value: v, label: MATCH_STATUS[v] })) }]} />
                )}
                <RpcForm fn="admin_forfeit" fixed={{ p_match: sel.id }} submit="Prononcer le forfait" className="sm:grid-cols-1"
                  confirm="Prononcer le forfait ? Le match sera terminé avec le score de forfait." success="Forfait enregistré."
                  fields={[
                    { name: "p_forfeiting_team", label: "Équipe forfait", type: "select", required: true, options: [{ value: a.id, label: a.name }, { value: b.id, label: b.name }] },
                    { name: "p_note", label: "Justification (après examen ; jamais automatique)", required: true },
                  ]} />
              </div>
              <div>
                <h3 className="mb-3 font-semibold">{done ? "Corriger le résultat" : "Décision : saisir une partie (gagnée ou nulle)"}</h3>
                <DeclareResult admin matchId={sel.id} format={sel.format} teamA={a.name} teamB={b.name} previous={sel.maps ?? undefined} pool={phasePool(current.settings, sel.phase)}
                  sides={current.settings.veto_enabled && current.settings.veto_side_rule === "choice"} />
                {!done && <AdminServerPanel matchId={sel.id} />}
              </div>
            </div>
          </Glass>
        );
      })()}

      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        {([null, "groups", "playoffs"] as const).map((p) => (
          <Link key={p ?? "all"} href={qs({ phase: p, match: null })} className={cx("rounded-full px-3 py-1.5 ring-1", phase === p ? "bg-white/10 ring-white/20" : "text-dim ring-white/10")}>
            {p === null ? "Toutes phases" : p === "groups" ? "Poules" : "Playoffs"}
          </Link>
        ))}
        <span className="mx-2 w-px bg-line" />
        <Link href={qs({ statut: null, match: null })} className={cx("rounded-full px-3 py-1.5 ring-1", !statut && !watch ? "bg-white/10 ring-white/20" : "text-dim ring-white/10")}>Tous statuts</Link>
        <Link href={qs({ statut: "surveiller", match: null })} className={cx("rounded-full px-3 py-1.5 ring-1", watch ? "bg-charge/15 ring-charge/40" : "text-charge ring-charge/30")}>
          À surveiller ({new Set(alerts.map((x) => x.match_id)).size})
        </Link>
        <form action="/admin/matchs" className="flex gap-2">
          {phase && <input type="hidden" name="phase" value={phase} />}
          <select name="statut" defaultValue={statut ?? ""} aria-label="Statut" className="h-9 rounded-full bg-black/30 px-3 ring-1 ring-inset ring-white/10">
            <option value="">Statut…</option>
            {(Object.keys(MATCH_STATUS) as MatchStatus[]).map((k) => <option key={k} value={k}>{MATCH_STATUS[k]}</option>)}
          </select>
          <button className="rounded-full px-3 text-dim ring-1 ring-white/10 hover:text-ink">Afficher</button>
        </form>
      </div>
      {/* Téléphone : une carte par match (le tableau déborde). */}
      <ul className="grid gap-2 md:hidden">
        {list.map((m) => (
          <li key={m.id}>
            <Link href={qs({ match: m.id })} className={cx("glass grid gap-1 rounded-2xl px-4 py-3 text-sm", sel?.id === m.id && "ring-1 ring-charge/40")}>
              <span className="flex items-center justify-between gap-2 font-medium">
                {teams.get(m.team_a_id!)?.name} – {teams.get(m.team_b_id!)?.name}
                <span className="tabular">{m.score_a !== null ? `${m.score_a}–${m.score_b}` : ""}</span>
              </span>
              <span className="text-dim">{matchLabel(m, board)} · {formatDateTime(m.scheduled_at)}</span>
              <span className="flex flex-wrap items-center gap-2">
                <Badge tone={statusTone(m.status)}>{displayStatus(m)}</Badge>
                {alertsOf(m.id).map((x) => <span key={x.kind} className="text-xs text-charge">{ALERT[x.kind] ?? x.kind}</span>)}
              </span>
            </Link>
          </li>
        ))}
        {list.length === 0 && <li className="text-center text-dim">Aucun match.</li>}
      </ul>
      <Glass className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[44rem] text-sm">
          <thead><tr className="eyebrow border-b border-line text-left [&>th]:px-4 [&>th]:py-3 [&>th]:font-normal"><th>Match</th><th>Phase</th><th>Date</th><th>Score</th><th>Statut</th><th /></tr></thead>
          <tbody>
            {list.map((m) => (
              <tr key={m.id} className={cx("border-b border-line/60 last:border-0 [&>td]:px-4 [&>td]:py-3", sel?.id === m.id && "bg-charge/8")}>
                <td className="font-medium">{teams.get(m.team_a_id!)?.name} – {teams.get(m.team_b_id!)?.name}</td>
                <td className="text-dim">{matchLabel(m, board)}</td>
                <td className="text-dim">{formatDateTime(m.scheduled_at)}</td>
                <td className="tabular">{m.score_a !== null ? `${m.score_a}–${m.score_b}` : ""}</td>
                <td>
                  <Badge tone={statusTone(m.status)}>{displayStatus(m)}</Badge>
                  {alertsOf(m.id).map((x) => <span key={x.kind} className="mt-1 block text-xs text-charge">{ALERT[x.kind] ?? x.kind}</span>)}
                </td>
                <td className="text-right"><Link href={qs({ match: m.id })} className="text-charge">Gérer</Link></td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-dim">Aucun match.</td></tr>}
          </tbody>
        </table>
      </Glass>
    </>
  );
}
