import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Crown } from "lucide-react";
import { MatchCard } from "@/components/competition";
import { Badge, Glass, PageHeader, PlayerAvatar, SectionTitle, TeamMark } from "@/components/ui";
import { getAgencies, getBoard, getRosters, getSuspended, getTeams, getTournament, matchLabel } from "@/lib/data";
import { formatDate } from "@/lib/format";

const UUID = /^[0-9a-f-]{36}$/i;

export async function generateMetadata({ params }: PageProps<"/equipes/[id]">): Promise<Metadata> {
  const { id } = await params;
  const team = UUID.test(id) ? (await getTeams()).get(id) : undefined;
  return { title: team?.name ?? "Équipe" };
}

export default async function EquipePage({ params }: PageProps<"/equipes/[id]">) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [teams, agencies, rosters, current] = await Promise.all([getTeams(), getAgencies(), getRosters(), getTournament()]);
  const team = teams.get(id);
  if (!team) notFound();
  const roster = rosters.get(id) ?? [];
  const agency = agencies.find((a) => a.id === team.agency_id);
  const board = current ? await getBoard(current.tournament.id) : null;
  const matches = board?.matches.filter((m) => !m.is_bye && (m.team_a_id === id || m.team_b_id === id)) ?? [];
  const reg = board?.registrations.find((r) => r.team_id === id);
  const standing = board?.standings.find((s) => s.team_id === id);
  const group = standing && board?.groups.find((g) => g.id === standing.group_id);
  const starters = roster.filter((r) => r.role === "starter");
  const subs = roster.filter((r) => r.role === "substitute");
  const suspended = await getSuspended(roster.map((r) => r.profile_id));

  return (
    <>
      <div className="mb-10 flex flex-col gap-6 sm:flex-row sm:items-center [&>header]:mb-0">
        <TeamMark name={team.name} logo={team.logo_url} side="a" size={112} />
        <PageHeader eyebrow={agency ? `Agence ${agency.name}` : "Équipe"} title={team.name}>
          <div className="flex flex-wrap gap-2">
            {team.tag && <Badge>{team.tag}</Badge>}
            {reg?.status === "approved" && <Badge tone="good">Inscrite à {current!.tournament.name}</Badge>}
            {reg?.status === "pending" && <Badge tone="accent">Inscription en attente de validation</Badge>}
            {group && standing && <Badge tone="steel">{group.name} · {standing.rank}e · {standing.points} pts</Badge>}
            <span className="text-sm">Créée le {formatDate(team.created_at)}</span>
          </div>
        </PageHeader>
      </div>

      <div className="grid gap-10 lg:grid-cols-[1fr_1.4fr]">
        <section>
          <SectionTitle>Effectif</SectionTitle>
          <Glass className="divide-y divide-line">
            {roster.length === 0 && <p className="p-5 text-dim">Aucun joueur.</p>}
            {[...starters, ...subs].map((p) => (
              <div key={p.profile_id} className="flex items-center gap-3 px-5 py-3">
                <PlayerAvatar name={p.steam_name} url={p.avatar_url} size={36} />
                <span className="flex-1 truncate font-medium">{p.steam_name}</span>
                {team.captain_id === p.profile_id && <Badge tone="accent"><Crown className="size-3" /> Capitaine</Badge>}
                {suspended.has(p.profile_id) && <Badge tone="bad">Suspendu</Badge>}
                <Badge tone={p.role === "starter" ? "steel" : "muted"}>{p.role === "starter" ? "Titulaire" : "Remplaçant"}</Badge>
              </div>
            ))}
          </Glass>
        </section>
        <section>
          <SectionTitle>Matchs</SectionTitle>
          {matches.length ? (
            <div className="grid gap-3 sm:grid-cols-2">{matches.map((m) => <MatchCard key={m.id} m={m} teams={teams} label={matchLabel(m, board!)} />)}</div>
          ) : (
            <p className="text-dim">Aucun match pour l&apos;instant.</p>
          )}
        </section>
      </div>
    </>
  );
}
