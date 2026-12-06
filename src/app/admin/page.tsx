import Link from "next/link";
import { AlertTriangle, ArrowRight, Clock } from "lucide-react";
import { Badge, Glass, LinkButton, PageHeader, Stat } from "@/components/ui";
import { getBoard, getTeams, getTournament, matchLabel } from "@/lib/data";
import { MATCH_STATUS, TOURNAMENT_STATUS, formatDateTime, isPast } from "@/lib/format";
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
  const { tournament: t, settings: s } = current;
  const board = await getBoard(t.id);
  const real = board.matches.filter((m) => !m.is_bye && m.team_a_id && m.team_b_id);
  const byStatus = new Map<MatchStatus, number>();
  for (const m of real) byStatus.set(m.status, (byStatus.get(m.status) ?? 0) + 1);
  const deadlineOf = (m: (typeof real)[number]) => board.rounds.find((r) => r.id === m.round_id)?.deadline ?? (m.phase === "groups" ? s.group_deadline : s.playoff_deadline);
  const overdue = real.filter((m) => !["completed", "forfeit"].includes(m.status) && isPast(deadlineOf(m)));
  const pendingRegs = board.registrations.filter((r) => r.status === "pending").length;

  return (
    <>
      <PageHeader eyebrow="Administration" title="Tableau de bord">
        <span className="flex flex-wrap items-center gap-2">{t.name} <Badge tone="accent">{TOURNAMENT_STATUS[t.status]}</Badge></span>
      </PageHeader>
      <div className="mb-10 grid grid-cols-2 gap-8 border-y border-line py-8 md:grid-cols-5">
        <Stat value={players ?? 0} label="Comptes" />
        <Stat value={teams.size} label="Équipes" />
        <Stat value={board.registrations.filter((r) => r.status === "approved").length} label="Inscrites" />
        <Stat value={real.filter((m) => ["completed", "forfeit"].includes(m.status)).length} label={`Matchs joués / ${real.length}`} />
        <Stat value={disputes ?? 0} label="Litiges ouverts" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Glass className="p-6">
          <h2 className="mb-4 text-lg font-semibold">À traiter</h2>
          <ul className="grid gap-2 text-sm">
            <Todo href="/admin/inscriptions" n={pendingRegs} text="inscription(s) en attente de validation" />
            <Todo href="/admin/litiges" n={disputes ?? 0} text="litige(s) ouvert(s)" />
            <Todo href="/admin/matchs?statut=result_pending" n={byStatus.get("result_pending") ?? 0} text="résultat(s) en attente de confirmation" />
            <Todo href="/admin/matchs?statut=proposal_pending" n={byStatus.get("proposal_pending") ?? 0} text="proposition(s) de date sans réponse" />
            <Todo href="/admin/matchs?statut=postponed" n={byStatus.get("postponed") ?? 0} text="match(s) reporté(s) sans nouvelle date" />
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
        <Glass className="p-6 lg:col-span-2">
          <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold"><Clock className="size-5 text-bad" /> Matchs en retard <span className="text-dim">({overdue.length})</span></h2>
          {overdue.length === 0 ? <p className="text-sm text-dim">Aucun match n&apos;a dépassé sa date limite.</p> : (
            <ul className="grid gap-2">
              {overdue.map((m) => (
                <li key={m.id}>
                  <Link href={`/admin/matchs?match=${m.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-bad/8 px-4 py-3 ring-1 ring-bad/25 hover:bg-bad/12">
                    <span>{teams.get(m.team_a_id!)?.name} – {teams.get(m.team_b_id!)?.name} <span className="text-sm text-dim">· {matchLabel(m, board)}</span></span>
                    <span className="text-sm text-dim">limite {formatDateTime(deadlineOf(m))} · {MATCH_STATUS[m.status]}</span>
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
