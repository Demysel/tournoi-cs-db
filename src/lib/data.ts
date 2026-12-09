import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "./supabase/server";
import type { Appeal, Decision, DecisionEvent } from "./discipline";
import type { Member, TeamStat } from "./stats";
import type { Agency, Group, Match, Profile, Registration, Round, Rules, Settings, Slot, Standing, Team, Tournament } from "./types";

export type Viewer = {
  userId: string;
  profile: Profile;
  isAdmin: boolean; // droits d'administration actifs (session de moins de 12 h)
  isSuperadmin: boolean;
  adminExpired: boolean; // administrateur dont la session a plus de 12 h : se reconnecter
  teamId: string | null; // équipe dans l'édition courante
  isCaptain: boolean;
  unread: number;
};

/** Utilisateur connecté (ou null), lu une seule fois par requête. */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) return null;
  const edition = (await getTournament())?.tournament.id ?? "00000000-0000-0000-0000-000000000000";
  const [{ data: profile }, { data: member }, { count }, { data: admin }] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", userId).maybeSingle<Profile>(),
    supabase.from("team_members").select("team_id, teams(captain_id)").eq("profile_id", userId).eq("tournament_id", edition).maybeSingle(),
    supabase.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", userId).is("read_at", null),
    supabase.rpc("is_admin"),
  ]);
  if (!profile) return null;
  const team = member?.teams as unknown as { captain_id: string | null } | null;
  const adminRole = profile.role !== "player" && profile.is_active;
  return {
    userId,
    profile,
    isAdmin: admin === true,
    isSuperadmin: admin === true && profile.role === "superadmin",
    adminExpired: adminRole && admin !== true,
    teamId: member?.team_id ?? null,
    isCaptain: team?.captain_id === userId,
    unread: count ?? 0,
  };
});

export async function requireViewer(next = "/espace") {
  const v = await getViewer();
  if (!v) redirect(`/connexion?suite=${encodeURIComponent(next)}`);
  return v;
}

export async function requireAdmin() {
  const v = await requireViewer("/admin");
  if (!v.isAdmin) redirect(v.adminExpired ? "/espace?admin=expire" : "/espace");
  return v;
}

/** Paramètre « ?edition=identifiant » des pages publiques (consultation des anciennes éditions). */
export async function editionOf(searchParams: Promise<Record<string, string | string[] | undefined>>) {
  const e = (await searchParams).edition;
  return typeof e === "string" && /^[a-z0-9-]{1,60}$/.test(e) ? e : undefined;
}

/**
 * Édition affichée : celle dont l'identifiant court est donné (consultation des anciennes éditions),
 * sinon l'édition courante, même règle que la base (private.current_tournament) : non archivée,
 * non terminée, déjà ouverte plutôt qu'« à venir », la plus récente.
 */
export const getTournament = cache(async (slug?: string): Promise<{ tournament: Tournament; settings: Settings } | null> => {
  const supabase = await createClient();
  const { data } = await supabase
    .from("tournaments")
    .select("*, tournament_settings(*)")
    .order("created_at", { ascending: false })
    .limit(200);
  if (!data?.length) return null;
  const rank = (t: Tournament) => (t.archived_at ? 4 : 0) + (t.status === "finished" ? 2 : 0) + (t.status === "upcoming" ? 1 : 0);
  const pick = (slug && data.find((t) => t.slug === slug)) || [...data].sort((a, b) => rank(a) - rank(b))[0];
  const { tournament_settings, ...tournament } = pick;
  const settings = (Array.isArray(tournament_settings) ? tournament_settings[0] : tournament_settings) as Settings;
  return { tournament: tournament as Tournament, settings };
});

export const getTeams = cache(async (): Promise<Map<string, Team>> => {
  const supabase = await createClient();
  const { data } = await supabase.from("teams").select("*, agencies(name)");
  return new Map((data ?? []).map(({ agencies, ...t }: Team & { agencies: { name: string } | null }) => [t.id, { ...t, agency: agencies?.name ?? null }]));
});

export const getAgencies = cache(async (): Promise<Agency[]> => {
  const supabase = await createClient();
  const { data } = await supabase.from("agencies").select("*").order("name");
  return data ?? [];
});

/** Choix d'agence : agences actives, plus celle déjà rattachée (une agence désactivée reste à qui l'a). */
export const agencyOptions = (agencies: Agency[], keep?: string | null) =>
  agencies.filter((a) => a.is_active || a.id === keep).map((a) => ({ value: a.id, label: a.name }));

/** Lignes de public.team_stats() (données validées) et effectifs avec l'agence actuelle de chaque joueur. */
export const getStats = cache(async () => {
  const supabase = await createClient();
  const [{ data: rows }, { data: mem }] = await Promise.all([
    supabase.rpc("team_stats"),
    // shortcut: limité à 1000 lignes par l'API (max_rows), à paginer si les effectifs cumulés le dépassent
    supabase.from("team_members").select("team_id, profile_id, profiles(steam_name, agency_id)"),
  ]);
  const members: Member[] = (mem ?? []).map((m) => {
    const p = m.profiles as unknown as { steam_name: string; agency_id: string | null } | null;
    return { team_id: m.team_id, profile_id: m.profile_id, steam_name: p?.steam_name ?? "Joueur", agency_id: p?.agency_id ?? null };
  });
  return { rows: (rows ?? []) as TeamStat[], members };
});

export async function getMatches(tournamentId: string): Promise<Match[]> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("public_matches").eq("tournament_id", tournamentId).order("scheduled_at", { ascending: true, nullsFirst: false });
  return data ?? [];
}

/** Prochain moment clé à afficher dans le minuteur. */
export function nextMilestone(t: Tournament, matches: Match[] = []): { at: string; label: string; match?: Match } | null {
  const now = Date.now();
  const future = (iso: string | null) => iso && new Date(iso).getTime() > now;
  if (t.status === "upcoming" && future(t.registration_opens_at)) return { at: t.registration_opens_at!, label: "Ouverture des inscriptions" };
  if (t.status === "registration_open" && future(t.registration_closes_at)) return { at: t.registration_closes_at!, label: "Clôture des inscriptions" };
  if (["registration_closed", "preparation", "upcoming", "registration_open"].includes(t.status) && future(t.starts_at))
    return { at: t.starts_at!, label: "Coup d'envoi du tournoi" };
  if (t.status === "in_progress") {
    const next = matches.filter((m) => m.status === "scheduled" && future(m.scheduled_at)).sort((a, b) => a.scheduled_at!.localeCompare(b.scheduled_at!))[0];
    if (next) return { at: next.scheduled_at!, label: "Prochain match", match: next };
  }
  return null;
}

export type Board = {
  groups: Group[];
  standings: Standing[];
  rounds: Round[];
  slots: Slot[];
  matches: Match[];
  registrations: Registration[];
};

/** Tout ce qui décrit la compétition d'un tournoi (lecture publique). */
export const getBoard = cache(async (tournamentId: string): Promise<Board> => {
  const supabase = await createClient();
  const [g, s, r, b, m, reg] = await Promise.all([
    supabase.from("groups").select("*").eq("tournament_id", tournamentId).order("position"),
    supabase.from("standings").select("*").eq("tournament_id", tournamentId).order("rank"),
    supabase.from("tournament_rounds").select("*").eq("tournament_id", tournamentId).order("phase").order("number"),
    supabase.from("bracket_slots").select("*").eq("tournament_id", tournamentId).order("position"),
    supabase.rpc("public_matches").eq("tournament_id", tournamentId).order("scheduled_at", { ascending: true, nullsFirst: false }),
    supabase.rpc("public_registrations").eq("tournament_id", tournamentId).order("created_at"),
  ]);
  return {
    groups: g.data ?? [], standings: s.data ?? [], rounds: r.data ?? [], slots: b.data ?? [],
    matches: m.data ?? [], registrations: reg.data ?? [],
  };
});

/** Libellé d'un match : « Poule A · Journée 2 » ou « Demi-finales ». */
export function matchLabel(m: Match, board: Pick<Board, "groups" | "rounds" | "slots">) {
  const round = board.rounds.find((r) => r.id === m.round_id);
  if (m.phase === "groups") {
    const g = board.groups.find((x) => x.id === m.group_id);
    return [g?.name, round?.name].filter(Boolean).join(" · ");
  }
  const slot = board.slots.find((s) => s.match_id === m.id);
  return slot?.is_third_place ? "Match pour la 3e place" : round?.name ?? "Playoffs";
}

export type RosterEntry = { profile_id: string; role: "starter" | "substitute"; steam_name: string; avatar_url: string | null; joined_at: string };

/** Effectifs publics (pseudonymes Steam uniquement). */
export const getRosters = cache(async (): Promise<Map<string, RosterEntry[]>> => {
  const supabase = await createClient();
  const { data } = await supabase.from("team_members").select("team_id, profile_id, role, joined_at, profiles(steam_name, avatar_url)").order("joined_at");
  const out = new Map<string, RosterEntry[]>();
  for (const r of data ?? []) {
    const p = r.profiles as unknown as { steam_name: string; avatar_url: string | null } | null;
    const list = out.get(r.team_id) ?? [];
    list.push({ profile_id: r.profile_id, role: r.role, steam_name: p?.steam_name ?? "Joueur", avatar_url: p?.avatar_url ?? null, joined_at: r.joined_at });
    out.set(r.team_id, list);
  }
  return out;
});

/** Dernière version publiée du règlement. */
/** Version publiée demandée (archives), sinon la dernière. */
export async function getPublishedRules(tournamentId: string, version?: number) {
  const supabase = await createClient();
  let q = supabase.from("rules").select("*").eq("tournament_id", tournamentId).eq("status", "published");
  if (version) q = q.eq("version", version);
  const { data } = await q.order("version", { ascending: false }).limit(1).maybeSingle<Rules>();
  return data;
}

/** Versions publiées d'une édition, de la plus récente à la plus ancienne. */
export async function getRulesVersions(tournamentId: string) {
  const supabase = await createClient();
  const { data } = await supabase.from("rules").select("version, published_at, change_note").eq("tournament_id", tournamentId)
    .eq("status", "published").order("version", { ascending: false });
  return (data ?? []) as { version: number; published_at: string; change_note: string | null }[];
}

export type Invitation = { id: string; team_id: string; profile_id: string; status: string; created_at: string; team_name?: string; steam_name?: string };

/** Invitations en attente reçues par l'utilisateur connecté. */
export async function getMyInvitations(userId: string): Promise<Invitation[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("team_invitations").select("id, team_id, profile_id, status, created_at, teams(name)")
    .eq("profile_id", userId).eq("status", "pending").order("created_at", { ascending: false });
  return (data ?? []).map(({ teams, ...i }) => ({ ...i, team_name: (teams as unknown as { name: string } | null)?.name }));
}

/** Coulisses de l'équipe (membres uniquement, filtré par RLS) : code, invitations envoyées, identités. */
export async function getTeamBackstage(teamId: string) {
  const supabase = await createClient();
  const [code, sent, ids] = await Promise.all([
    supabase.from("team_invite_codes").select("code").eq("team_id", teamId).maybeSingle(),
    supabase.from("team_invitations").select("id, team_id, profile_id, status, created_at, profiles!team_invitations_profile_id_fkey(steam_name)")
      .eq("team_id", teamId).eq("status", "pending").order("created_at"),
    supabase.from("profile_private").select("id, first_name, last_name, steam_id64"),
  ]);
  const invitations: Invitation[] = (sent.data ?? []).map(({ profiles, ...i }) => ({ ...i, steam_name: (profiles as unknown as { steam_name: string } | null)?.steam_name }));
  const identities = new Map((ids.data ?? []).map((p) => [p.id as string, p as { id: string; first_name: string; last_name: string; steam_id64: string | null }]));
  return { code: (code.data?.code as string | undefined) ?? null, invitations, identities };
}

/**
 * Décisions disciplinaires lisibles (RLS : joueur visé, équipe visée, administration) correspondant au filtre
 * PostgREST `or`, avec recours, historique, noms des joueurs et équipes, et capitaines des équipes visées.
 */
export async function getDecisions(or: string) {
  const supabase = await createClient();
  const { data } = await supabase.from("sanctions").select("*").or(or).order("created_at", { ascending: false }).limit(200);
  const decisions = (data ?? []) as Decision[];
  const ids = decisions.map((d) => d.id);
  const [{ data: ap }, { data: ev }] = ids.length
    ? await Promise.all([
        supabase.from("sanction_appeals").select("*").in("sanction_id", ids),
        supabase.from("sanction_events").select("*").in("sanction_id", ids).order("id"),
      ])
    : [{ data: [] }, { data: [] }];
  const appeals = (ap ?? []) as Appeal[], events = (ev ?? []) as DecisionEvent[];
  const people = [...new Set([...decisions.flatMap((d) => [d.profile_id, d.created_by]), ...appeals.map((a) => a.filed_by), ...events.map((e) => e.actor)]
    .filter((x): x is string => !!x))];
  const teamIds = [...new Set(decisions.map((d) => d.team_id).filter((x): x is string => !!x))];
  const [{ data: pr }, { data: tm }] = await Promise.all([
    people.length ? supabase.from("profiles").select("id, steam_name").in("id", people) : Promise.resolve({ data: [] }),
    teamIds.length ? supabase.from("teams").select("id, name, captain_id").in("id", teamIds) : Promise.resolve({ data: [] }),
  ]);
  const teams = (tm ?? []) as { id: string; name: string; captain_id: string | null }[];
  return {
    decisions,
    appealOf: new Map(appeals.map((a) => [a.sanction_id, a])),
    eventsOf: (id: string) => events.filter((e) => e.sanction_id === id),
    names: new Map([...(pr ?? []).map((p) => [p.id as string, p.steam_name as string] as const), ...teams.map((t) => [t.id, t.name] as const)]),
    captainOf: (uid: string) => teams.filter((t) => t.captain_id === uid).map((t) => t.id),
  };
}

/** Joueurs suspendus parmi ceux donnés (badge « suspendu » de l'effectif, public : jamais le motif). */
export async function getSuspended(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const { data } = await (await createClient()).rpc("suspended_players", { p_ids: ids });
  return new Set((data ?? []) as string[]);
}
