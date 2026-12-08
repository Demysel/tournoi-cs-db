import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BellRing, Shield, Users } from "lucide-react";
import { MatchCard } from "@/components/competition";
import { DecisionCard } from "@/components/discipline";
import { RpcButton } from "@/components/rpc";
import { Badge, Empty, Glass, LinkButton, Notice, PageHeader, TeamMark } from "@/components/ui";
import { getBoard, getDecisions, getMyInvitations, getRosters, getTeams, getTournament, matchLabel, requireViewer } from "@/lib/data";
import { canAppeal, decisionStatus } from "@/lib/discipline";
import { TOURNAMENT_STATUS, formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Notification, Proposal, Result } from "@/lib/types";

export const metadata: Metadata = { title: "Mon espace" };

export default async function EspacePage() {
  const v = await requireViewer();
  const supabase = await createClient();
  const [teams, rosters, current, invitations, { data: notifs }, { data: memberships }] = await Promise.all([
    getTeams(), getRosters(), getTournament(), getMyInvitations(v.userId),
    supabase.from("notifications").select("*").eq("user_id", v.userId).is("read_at", null).order("created_at", { ascending: false }).limit(5),
    supabase.from("team_members").select("team_id").eq("profile_id", v.userId),
  ]);
  // Décisions qui me visent, moi ou l'une de mes équipes (toutes éditions) ; un administrateur ne voit ici que les siennes.
  const myTeams = (memberships ?? []).map((x) => x.team_id as string);
  const dec = await getDecisions(`profile_id.eq.${v.userId}${myTeams.length ? `,team_id.in.(${myTeams.join(",")})` : ""}`);
  const suspension = dec.decisions.find((d) => d.kind === "suspension" && d.profile_id === v.userId && decisionStatus(d).label.startsWith("En vigueur"));
  const team = v.teamId ? teams.get(v.teamId) : null;
  const board = current ? await getBoard(current.tournament.id) : null;
  const mine = (board?.matches ?? []).filter((m) => !m.is_bye && team && (m.team_a_id === team.id || m.team_b_id === team.id));
  const open = mine.filter((m) => m.team_a_id && m.team_b_id && !["completed", "forfeit"].includes(m.status));
  const reg = team && board?.registrations.find((r) => r.team_id === team.id && r.status !== "withdrawn");

  // Ce qui attend une réponse de l'équipe (vu par tous les membres, actionnable par le capitaine)
  const ids = open.map((m) => m.id);
  const [{ data: props }, { data: results }] = ids.length
    ? await Promise.all([
        supabase.from("match_scheduling_proposals").select("*").in("match_id", ids).eq("status", "pending"),
        supabase.from("match_results").select("*").in("match_id", ids).eq("status", "pending"),
      ])
    : [{ data: [] }, { data: [] }];
  const todo = [
    ...((props ?? []) as Proposal[]).filter((p) => p.team_id !== team?.id).map((p) => ({ match: p.match_id, text: p.kind === "postpone" ? "Demande de report à examiner" : `Créneau proposé : ${formatDateTime(p.slot_at)}` })),
    ...((results ?? []) as Result[]).filter((r) => r.team_id !== team?.id).map((r) => ({ match: r.match_id, text: "Résultat déclaré par l'adversaire : à confirmer ou contester" })),
    ...open.filter((m) => m.status === "to_schedule").map((m) => ({ match: m.id, text: "Match à planifier : proposez un créneau" })),
    ...open.filter((m) => m.status === "replay_needed").map((m) => ({ match: m.id, text: "Match nul : planifiez la partie de départage" })),
  ];

  return (
    <>
      <PageHeader eyebrow="Mon espace" title={`Salut ${v.profile.steam_name}`}>
        {v.isAdmin && <Link href="/admin" className="inline-flex items-center gap-1.5 text-charge"><Shield className="size-4" /> Accéder à l&apos;administration</Link>}
      </PageHeader>

      {suspension && (
        <div className="mb-6">
          <Notice tone="bad">
            <strong>Vous êtes suspendu {suspension.ends_at ? `jusqu'au ${formatDateTime(suspension.ends_at)}` : "jusqu'à levée par l'administration"}</strong> :
            vous ne pouvez ni rejoindre ni changer d&apos;équipe, ni agir comme capitaine (créneaux, résultats, veto). Vous pouvez transférer le capitanat.{" "}
            <a href="#discipline" className="underline">Voir la décision</a>
          </Notice>
        </div>
      )}

      {invitations.length > 0 && (
        <Glass className="mb-6 p-6">
          <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold"><Users className="size-5 text-charge" /> Invitations reçues</h2>
          <ul className="grid gap-2">
            {invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-4 py-3">
                <strong>{i.team_name}</strong>
                <span className="flex gap-2">
                  <RpcButton fn="respond_invitation" args={{ p_invitation: i.id, p_accept: true }} label="Rejoindre" variant="primary" />
                  <RpcButton fn="respond_invitation" args={{ p_invitation: i.id, p_accept: false }} label="Refuser" variant="ghost" />
                </span>
              </li>
            ))}
          </ul>
        </Glass>
      )}

      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        <div className="grid content-start gap-6">
          {team ? (
            <Glass className="flex flex-wrap items-center gap-5 p-6">
              <TeamMark name={team.name} logo={team.logo_url} side="a" size={64} />
              <div className="min-w-0 flex-1">
                <p className="eyebrow mb-1">{v.isCaptain ? "Capitaine de" : "Membre de"}</p>
                <p className="display truncate text-4xl">{team.name}</p>
                <p className="mt-1 text-sm text-dim">
                  {rosters.get(team.id)?.length ?? 0} joueurs · {reg ? { approved: "inscrite au tournoi", pending: "inscription en attente", rejected: "inscription refusée", withdrawn: "" }[reg.status] : "non inscrite"}
                </p>
              </div>
              <LinkButton href="/espace/equipe" variant="glass">Gérer <ArrowRight className="size-4" /></LinkButton>
            </Glass>
          ) : (
            <Empty icon={<Users className="size-8" />} title="Vous n'avez pas encore d'équipe" action={<LinkButton href="/espace/equipe">Créer ou rejoindre une équipe</LinkButton>}>
              Il faut {current?.settings.starters ?? 5} titulaires pour inscrire une équipe au tournoi.
            </Empty>
          )}

          {team && todo.length > 0 && (
            <Glass className="p-6">
              <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold"><BellRing className="size-5 text-charge" /> À faire {v.isCaptain ? "" : "(par votre capitaine)"}</h2>
              <ul className="grid gap-2">
                {todo.map((t, i) => {
                  const m = mine.find((x) => x.id === t.match)!;
                  const opp = teams.get((m.team_a_id === team.id ? m.team_b_id : m.team_a_id) ?? "");
                  return (
                    <li key={i}>
                      <Link href={`/matchs/${t.match}`} className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-4 py-3 hover:bg-white/[0.06]">
                        <span><span className="block font-medium">contre {opp?.name}</span><span className="text-sm text-dim">{t.text}</span></span>
                        <ArrowRight className="size-4 shrink-0 text-dim" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Glass>
          )}

          {team && open.length > 0 && board && (
            <section>
              <h2 className="display mb-4 text-3xl">Mes matchs</h2>
              <div className="grid gap-3 sm:grid-cols-2">{open.map((m) => <MatchCard key={m.id} m={m} teams={teams} label={matchLabel(m, board)} />)}</div>
            </section>
          )}

          {dec.decisions.length > 0 && (
            <section id="discipline" className="grid scroll-mt-24 gap-4">
              <h2 className="display text-3xl">Décisions disciplinaires</h2>
              {dec.decisions.map((d) => {
                const m = d.match_id && board?.matches.find((x) => x.id === d.match_id);
                return (
                  <DecisionCard key={d.id} d={d} appeal={dec.appealOf.get(d.id)} events={dec.eventsOf(d.id)} names={dec.names} mode="player"
                    match={m ? { id: m.id, label: matchLabel(m, board!) } : d.match_id ? { id: d.match_id, label: "voir le match" } : null}
                    appealable={canAppeal(d, dec.appealOf.get(d.id), v.userId, dec.captainOf(v.userId))} />
                );
              })}
            </section>
          )}
        </div>

        <div className="grid content-start gap-6">
          {current && (
            <Glass className="p-6">
              <p className="eyebrow mb-2">Tournoi</p>
              <p className="display text-3xl">{current.tournament.name}</p>
              <Badge tone="accent" className="mt-3">{TOURNAMENT_STATUS[current.tournament.status]}</Badge>
            </Glass>
          )}
          <Glass className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold">Nouvelles notifications</h2>
              <Link href="/espace/notifications" className="text-sm text-dim hover:text-ink">Tout voir →</Link>
            </div>
            {(notifs ?? []).length === 0 ? <p className="text-sm text-dim">Rien de nouveau.</p> : (
              <ul className="grid gap-3">
                {((notifs ?? []) as Notification[]).map((n) => (
                  <li key={n.id} className="text-sm">
                    <p className="font-medium">{n.title}</p>
                    <p className="text-xs text-faint">{formatDateTime(n.created_at)}</p>
                  </li>
                ))}
              </ul>
            )}
          </Glass>
        </div>
      </div>
    </>
  );
}
