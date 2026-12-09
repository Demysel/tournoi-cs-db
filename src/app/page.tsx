import Link from "next/link";
import { ArrowRight, CalendarClock, Crown, Swords } from "lucide-react";
import { Countdown } from "@/components/countdown";
import { Bracket, MatchCard, StandingsTable } from "@/components/competition";
import { Reveal } from "@/components/reveal";
import { Badge, Empty, Glass, LinkButton, SectionTitle, Stat, TeamMark } from "@/components/ui";
import { getBoard, getRosters, getTeams, getTournament, getViewer, matchLabel, nextMilestone } from "@/lib/data";
import { TOURNAMENT_STATUS, formatDate } from "@/lib/format";

export default async function Home() {
  const [current, teams, viewer] = await Promise.all([getTournament(), getTeams(), getViewer()]);
  if (!current) {
    return (
      <section className="py-10">
        <p className="eyebrow mb-4">Tournoi Counter-Strike 2 inter-agences</p>
        <h1 className="display max-w-4xl text-6xl md:text-8xl">Le serveur est prêt. Le tournoi arrive.</h1>
        <p className="mt-6 max-w-xl text-dim">Aucune édition n&apos;est encore programmée. Créez votre compte et votre équipe dès maintenant pour être prêts à l&apos;ouverture des inscriptions.</p>
        <div className="mt-8 flex flex-wrap gap-3">
          {!viewer && <LinkButton href="/inscription">Créer mon compte</LinkButton>}
          <LinkButton href="/equipes" variant="glass">Voir les équipes</LinkButton>
        </div>
      </section>
    );
  }

  const { tournament: t } = current;
  const [board, rosters] = await Promise.all([getBoard(t.id), getRosters()]);
  const approved = board.registrations.filter((r) => r.status === "approved");
  const players = approved.reduce((n, r) => n + (rosters.get(r.team_id)?.length ?? 0), 0);
  const agencies = new Set(approved.map((r) => teams.get(r.team_id)?.agency_id).filter(Boolean)).size;
  const played = board.matches.filter((m) => !m.is_bye && (m.status === "completed" || m.status === "forfeit"));
  const upcoming = board.matches.filter((m) => !m.is_bye && m.status === "scheduled" && m.scheduled_at && new Date(m.scheduled_at) > new Date()).slice(0, 4);
  const latest = [...played].sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? "")).slice(0, 4);
  const milestone = nextMilestone(t, board.matches);
  const champion = t.champion_team_id ? teams.get(t.champion_team_id) : null;
  const playoffRounds = board.rounds.filter((r) => r.phase === "playoffs").sort((a, b) => a.number - b.number).slice(-2);

  return (
    <div className="space-y-24">
      {/* Ouverture : le nom de l'édition et le minuteur jusqu'au prochain moment clé */}
      <section className="grid items-end gap-10 lg:grid-cols-[1.25fr_1fr]">
        <div>
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <Badge tone={t.status === "registration_open" || t.status === "in_progress" ? "accent" : "muted"}>{TOURNAMENT_STATUS[t.status]}</Badge>
            {t.starts_at && <span className="eyebrow">Coup d&apos;envoi {formatDate(t.starts_at)}</span>}
          </div>
          <h1 className="display text-[clamp(3.5rem,11vw,8.5rem)]">{t.name}</h1>
          {t.tagline && <p className="mt-6 max-w-xl text-lg text-dim">{t.tagline}</p>}
          <div className="mt-8 flex flex-wrap gap-3">
            {t.status === "registration_open" && (
              <LinkButton href={viewer ? "/espace/equipe" : "/inscription"}>
                {viewer ? "Inscrire mon équipe" : "Créer mon compte"} <ArrowRight className="size-4" />
              </LinkButton>
            )}
            {t.status === "in_progress" && <LinkButton href="/calendrier">Voir le calendrier <ArrowRight className="size-4" /></LinkButton>}
            <LinkButton href="/tournoi" variant="glass">Le format du tournoi</LinkButton>
          </div>
        </div>
        <Glass className="p-6 md:p-8">
          {milestone ? (
            <Countdown target={milestone.at} label={milestone.match ? `${milestone.label} · ${teams.get(milestone.match.team_a_id ?? "")?.name ?? "à définir"} – ${teams.get(milestone.match.team_b_id ?? "")?.name ?? "à définir"}` : milestone.label} />
          ) : champion ? (
            <div className="flex items-center gap-4">
              <TeamMark name={champion.name} logo={champion.logo_url} side="a" size={64} />
              <div>
                <p className="eyebrow mb-1 flex items-center gap-1.5 text-charge"><Crown className="size-3.5" /> Champion</p>
                <p className="display text-4xl">{champion.name}</p>
              </div>
            </div>
          ) : (
            <div>
              <p className="eyebrow mb-2">Statut</p>
              <p className="display text-4xl">{TOURNAMENT_STATUS[t.status]}</p>
              <p className="mt-3 text-sm text-dim">Les prochaines dates seront annoncées par l&apos;organisation.</p>
            </div>
          )}
        </Glass>
      </section>

      <Reveal>
        <div className="grid grid-cols-2 gap-8 border-y border-line py-8 md:grid-cols-4">
          <Stat value={approved.length} label="Équipes inscrites" />
          <Stat value={players} label="Joueurs engagés" />
          <Stat value={agencies} label="Agences représentées" />
          <Stat value={played.length} label="Matchs joués" />
        </div>
      </Reveal>

      {(upcoming.length > 0 || latest.length > 0) && (
        <div className="grid gap-12 lg:grid-cols-2">
          <Reveal>
            <SectionTitle action={<Link href="/calendrier" className="text-sm text-dim hover:text-ink">Calendrier →</Link>}>Prochains matchs</SectionTitle>
            {upcoming.length ? (
              <div className="grid gap-3">{upcoming.map((m) => <MatchCard key={m.id} m={m} teams={teams} label={matchLabel(m, board)} />)}</div>
            ) : (
              <Empty icon={<CalendarClock className="size-7" />} title="Aucun match programmé">Les capitaines fixent leurs dates librement ; elles apparaîtront ici dès qu&apos;elles sont confirmées.</Empty>
            )}
          </Reveal>
          <Reveal delay={0.08}>
            <SectionTitle action={<Link href="/resultats" className="text-sm text-dim hover:text-ink">Tous les résultats →</Link>}>Derniers résultats</SectionTitle>
            {latest.length ? (
              <div className="grid gap-3">{latest.map((m) => <MatchCard key={m.id} m={m} teams={teams} label={matchLabel(m, board)} />)}</div>
            ) : (
              <Empty icon={<Swords className="size-7" />} title="Aucun résultat pour l'instant">Les scores s&apos;afficheront ici dès qu&apos;un résultat aura été confirmé par les deux capitaines.</Empty>
            )}
          </Reveal>
        </div>
      )}

      {board.groups.length > 0 && (
        <Reveal>
          <SectionTitle action={<Link href="/poules" className="text-sm text-dim hover:text-ink">Toutes les poules →</Link>}>Classements</SectionTitle>
          <div className="grid gap-4 lg:grid-cols-2">
            {board.groups.slice(0, 4).map((g) => (
              <StandingsTable key={g.id} group={g} rows={board.standings.filter((s) => s.group_id === g.id)} teams={teams} qualifiers={current.settings.qualifiers_per_group} />
            ))}
          </div>
        </Reveal>
      )}

      {playoffRounds.length > 0 && (
        <Reveal>
          <SectionTitle action={<Link href="/playoffs" className="text-sm text-dim hover:text-ink">Arbre complet →</Link>}>Phase finale</SectionTitle>
          <Bracket rounds={playoffRounds} slots={board.slots} matches={board.matches} teams={teams} groups={board.groups} />
        </Reveal>
      )}
    </div>
  );
}
