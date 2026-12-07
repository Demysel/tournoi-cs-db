import Link from "next/link";
import { AlertTriangle, ArrowRight, Clock } from "lucide-react";
import { Badge, Glass, LinkButton, PageHeader, Stat } from "@/components/ui";
import { getBoard, getTeams, getTournament, matchLabel } from "@/lib/data";
import { ALERT, MATCH_STATUS, TOURNAMENT_STATUS, formatDateTime, isPast } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { MatchStatus } from "@/lib/types";

export default async function AdminPage() {
  const supabase = await createClient();
  const [current, teams, { count: players }, { count: disputes }] = await Promise.all([
    getTournament(), getTeams(),
    supabase.from("profiles").select("id", { count: "exact", head: true }),
    supabase.from("match_disputes").select("id", { count: "exact", head: true }).eq("status", "open"),
  ]);
  if (!current) {
    return (
      <>
        <PageHeader eyebrow="Administration" title="Tableau de bord" />
        <Glass className="p-8">
          <p className="mb-4">Aucun tournoi n&apos;existe encore.</p>
          <LinkButton href="/admin/tournoi">Créer le tournoi</LinkButton>
        </Glass>
      </>
    );
  }
  const { tournament: t } = current;
  const [board, { data: alertRows }, { count: rosterReqs }] = await Promise.all([
    getBoard(t.id),
    supabase.rpc("admin_match_alerts", { p_tournament: t.id }),
    supabase.from("roster_requests").select("id", { count: "exact", head: true }).eq("tournament_id", t.id).eq("status", "pending"),
  ]);
  const real = board.matches.filter((m) => !m.is_bye && m.team_a_id && m.team_b_id);
  const byStatus = new Map<MatchStatus, number>();
  for (const m of real) byStatus.set(m.status, (byStatus.get(m.status) ?? 0) + 1);
  const alerts = (alertRows ?? []) as { match_id: string; kind: string; since: string }[];
  const watched = [...new Set(alerts.map((x) => x.match_id))].map((id) => real.find((m) => m.id === id)).filter((m) => !!m);
  const pendingRegs = board.registrations.filter((r) => r.status === "pending").length;
  const done = real.filter((m) => ["completed", "forfeit"].includes(m.status)).length;
  const next = real.filter((m) => m.status === "scheduled" && m.scheduled_at && !isPast(m.scheduled_at))
    .sort((a, b) => a.scheduled_at!.localeCompare(b.scheduled_at!)).slice(0, 6);
  const editionTeams = [...teams.values()].filter((x) => x.tournament_id === t.id).length;
  const pct = real.length ? Math.round((done / real.length) * 100) : 0;

  return (
    <>
      <PageHeader eyebrow="Administration" title="Tableau de bord">
        <span className="flex flex-wrap items-center gap-2">{t.name} <Badge tone="accent">{TOURNAMENT_STATUS[t.status]}</Badge></span>
      </PageHeader>
      <div className="mb-10 grid grid-cols-2 gap-8 border-y border-line py-8 md:grid-cols-5">
        <Stat value={players ?? 0} label="Comptes" />
        <Stat value={editionTeams} label="Équipes de l'édition" />
        <Stat value={board.registrations.filter((r) => r.status === "approved").length} label="Inscrites" />
        <Stat value={done} label={`Matchs joués / ${real.length}`} />
        <Stat value={disputes ?? 0} label="Litiges ouverts" />
      </div>

      <Glass className="mb-6 p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Avancement</h2>
          <span className="text-sm text-dim">{t.phase === "playoffs" ? "Phase finale" : t.phase === "groups" ? "Phase de poules" : "Avant la compétition"} · {pct} % des matchs joués</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-white/5" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Matchs joués">
          <div className="h-full rounded-full bg-charge" style={{ width: `${pct}%` }} />
        </div>
        <nav className="mt-5 flex flex-wrap gap-2 text-sm" aria-label="Raccourcis">
          {[["/admin/tournoi", "Éditions"], ["/admin/inscriptions", "Inscriptions"], ["/admin/poules", t.phase ? "Poules" : "Tirage au sort"], ["/admin/playoffs", "Playoffs"],
            ["/admin/matchs?statut=surveiller", "Matchs à surveiller"], ["/admin/litiges", "Litiges"], ["/admin/notifications", "Annonce"], ["/admin/journal", "Journal"]].map(([href, label]) => (
            <Link key={href} href={href} className="rounded-full px-3 py-1.5 text-dim ring-1 ring-white/10 hover:text-ink">{label}</Link>
          ))}
        </nav>
      </Glass>

      <div className="grid gap-6 lg:grid-cols-2">
        <Glass className="p-6">
          <h2 className="mb-4 text-lg font-semibold">À traiter</h2>
          <ul className="grid gap-2 text-sm">
            <Todo href="/admin/inscriptions" n={pendingRegs} text="inscription(s) en attente de validation" />
            <Todo href="/admin/litiges" n={disputes ?? 0} text="litige(s) ouvert(s)" />
            <Todo href="/admin/matchs?statut=result_pending" n={byStatus.get("result_pending") ?? 0} text="résultat(s) en attente de confirmation" />
            <Todo href="/admin/matchs?statut=proposal_pending" n={byStatus.get("proposal_pending") ?? 0} text="proposition(s) de date sans réponse" />
            <Todo href="/admin/matchs?statut=postponed" n={byStatus.get("postponed") ?? 0} text="match(s) reporté(s) sans nouvelle date" />
            <Todo href="/admin/matchs?statut=replay_needed" n={byStatus.get("replay_needed") ?? 0} text="départage(s) à jouer après un match nul" />
            <Todo href="/admin/equipes" n={rosterReqs ?? 0} text="demande(s) de changement d'effectif" />
          </ul>
        </Glass>
        <Glass className="p-6">
          <h2 className="mb-4 text-lg font-semibold">Matchs par statut</h2>
          {real.length === 0 ? <p className="text-sm text-dim">Aucun match pour l&apos;instant.</p> : (
            <ul className="grid grid-cols-2 gap-2 text-sm">
              {[...byStatus].map(([k, n]) => (
                <li key={k}><Link href={`/admin/matchs?statut=${k}`} className="flex justify-between rounded-lg bg-white/[0.03] px-3 py-2 hover:bg-white/[0.06]"><span>{MATCH_STATUS[k]}</span><span className="tabular">{n}</span></Link></li>
              ))}
            </ul>
          )}
        </Glass>
        <Glass className="p-6">
          <h2 className="mb-4 text-lg font-semibold">Prochains matchs</h2>
          {next.length === 0 ? <p className="text-sm text-dim">Aucun match programmé.</p> : (
            <ul className="grid gap-2 text-sm">
              {next.map((m) => (
                <li key={m.id}>
                  <Link href={`/admin/matchs?match=${m.id}`} className="flex flex-wrap justify-between gap-2 rounded-xl bg-white/[0.03] px-4 py-3 hover:bg-white/[0.06]">
                    <span>{teams.get(m.team_a_id!)?.name} – {teams.get(m.team_b_id!)?.name}</span>
                    <span className="text-dim">{formatDateTime(m.scheduled_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Glass>
        <Glass className="p-6">
          <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold"><Clock className="size-5 text-charge" /> À surveiller <span className="text-dim">({watched.length})</span></h2>
          {watched.length === 0 ? <p className="text-sm text-dim">Aucun match en retard, bloqué ou sans réponse.</p> : (
            <ul className="grid gap-2">
              {watched.slice(0, 12).map((m) => (
                <li key={m.id}>
                  <Link href={`/admin/matchs?match=${m.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-charge/8 px-4 py-3 text-sm ring-1 ring-charge/25 hover:bg-charge/12">
                    <span>{teams.get(m.team_a_id!)?.name} – {teams.get(m.team_b_id!)?.name} <span className="text-dim">· {matchLabel(m, board)}</span></span>
                    <span className="text-dim">{alerts.filter((x) => x.match_id === m.id).map((x) => ALERT[x.kind] ?? x.kind).join(" · ")}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Glass>
      </div>
    </>
  );
}

function Todo({ href, n, text }: { href: string; n: number; text: string }) {
  return (
    <li>
      <Link href={href} className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-4 py-3 hover:bg-white/[0.06]">
        <span className="flex items-center gap-3">
          {n > 0 ? <AlertTriangle className="size-4 text-charge" /> : <span className="size-4" />}
          <span><strong className="tabular">{n}</strong> {text}</span>
        </span>
        <ArrowRight className="size-4 text-dim" />
      </Link>
    </li>
  );
}
