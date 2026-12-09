// Outils des tests d'intégration : pile Supabase locale (scripts/local-stack.sh up).
// Données 100 % fictives, générées à chaque exécution.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { randomUUID } from "node:crypto";

process.loadEnvFile(".env.test.local");
const URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY_TESTS_ONLY!;

export const anon = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
const service = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

export const uid = () => randomUUID().slice(0, 8);

let pg: Client | null = null;
export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  if (!pg) {
    pg = new Client({ connectionString: process.env.LOCAL_DB_URL });
    await pg.connect();
  }
  return (await pg.query(text, params)).rows as T[];
}
export async function closeSql() {
  await pg?.end();
  pg = null;
}

export type User = { id: string; email: string; steam: string; db: SupabaseClient };

/** Crée un compte confirmé (comme après le clic sur le lien e-mail) et le connecte. */
export async function makeUser(
  opts: { steam?: string; agencyId?: string; admin?: boolean; superadmin?: boolean; email?: string } = {},
): Promise<User> {
  const tag = uid();
  const sid = `7656119${String(Math.floor(Math.random() * 1e10)).padStart(10, "0")}`; // fictif
  const email = opts.email ?? `joueur-${tag}@example.test`;
  const steam = opts.steam ?? `Joueur_${tag}`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: "MotDePasse-123",
    email_confirm: true,
    user_metadata: {
      first_name: "Prénom", last_name: `Nom${tag}`, steam_name: steam, agency_id: opts.agencyId ?? null,
    },
  });
  if (error) throw error;
  // Compte Steam lié (comme après « Lier mon compte Steam ») : obligatoire pour inscrire l'équipe et jouer.
  await sql("update public.profile_private set steam_id64 = $2, steam_profile_url = $3, steam_verified_at = now() where id = $1",
    [data.user!.id, sid, `https://steamcommunity.com/profiles/${sid}`]);
  if (opts.admin || opts.superadmin) {
    await sql("update public.profiles set role = $2 where id = $1", [data.user!.id, opts.superadmin ? "superadmin" : "admin"]);
  }
  const db = anon();
  const { error: e2 } = await db.auth.signInWithPassword({ email, password: "MotDePasse-123" });
  if (e2) throw e2;
  return { id: data.user!.id, email, steam, db };
}

/** Appel RPC qui doit réussir. */
export async function ok<T = unknown>(db: SupabaseClient, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

/** Appel RPC qui doit échouer : renvoie le message d'erreur. */
export async function ko(db: SupabaseClient, fn: string, args: Record<string, unknown> = {}): Promise<string> {
  const { error } = await db.rpc(fn, args);
  if (!error) throw new Error(`${fn} aurait dû échouer`);
  return error.message;
}

export async function makeAgency(admin: User, name = `Agence ${uid()}`) {
  return ok<string>(admin.db, "admin_upsert_agency", { p_id: null, p_name: name, p_city: "Ville" });
}

/** Équipe complète : capitaine + 4 titulaires (+ remplaçants), dans l'édition donnée (sinon l'édition courante). */
export async function makeTeam(agencyId: string, subs = 0, tournamentId?: string) {
  const captain = await makeUser({ agencyId });
  const teamId = await ok<string>(captain.db, "create_team", {
    p_name: `Team ${uid()}`, p_tag: null, p_agency_id: agencyId, p_tournament: tournamentId ?? null,
  });
  const { data: code } = await captain.db.from("team_invite_codes").select("code").eq("team_id", teamId).single();
  const players: User[] = [];
  for (let i = 0; i < 4 + subs; i++) {
    const p = await makeUser({ agencyId });
    await ok(p.db, "join_team_by_code", { p_code: code!.code });
    players.push(p);
  }
  return { teamId, captain, players, code: code!.code as string };
}

/** Tournoi ouvert aux inscriptions, règlement publié. */
export async function makeOpenTournament(admin: User, settings: Record<string, unknown> = {}) {
  const t = await ok<string>(admin.db, "admin_create_tournament", { p_name: `Tournoi ${uid()}`, p_slug: `t-${uid()}` });
  if (Object.keys(settings).length) await ok(admin.db, "admin_update_settings", { p_tournament: t, p: settings });
  await ok(admin.db, "admin_publish_rules", { p_tournament: t });
  await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "registration_open" });
  return t;
}

export async function publishedRules(db: SupabaseClient, tournamentId: string) {
  const { data } = await db.from("rules").select("id").eq("tournament_id", tournamentId).eq("status", "published")
    .order("version", { ascending: false }).limit(1).single();
  return data!.id as string;
}

/** Inscrit et valide n équipes ; renvoie les équipes. */
export async function registerTeams(admin: User, tournamentId: string, agencyId: string, n: number) {
  const rules = await publishedRules(admin.db, tournamentId);
  const teams = [];
  for (let i = 0; i < n; i++) {
    const team = await makeTeam(agencyId, 0, tournamentId);
    const reg = await ok<string>(team.captain.db, "register_team", { p_tournament: tournamentId, p_team: team.teamId, p_rules_id: rules });
    await ok(admin.db, "admin_decide_registration", { p_registration: reg, p_approve: true });
    teams.push(team);
  }
  return teams;
}

export async function matchesOf(tournamentId: string, phase?: string) {
  return sql<{ id: string; team_a_id: string; team_b_id: string; status: string; group_id: string; winner_id: string; is_bye: boolean; format: string }>(
    `select * from public.matches where tournament_id = $1 ${phase ? "and phase = $2" : ""} order by created_at`,
    phase ? [tournamentId, phase] : [tournamentId],
  );
}

export const bo1 = (a: number, b: number) => [{ map: "Mirage", a, b }];
/** Série de cartes : maps([13, 5], [13, 7]). */
export const maps = (...s: [number, number][]) => s.map(([a, b], i) => ({ map: ["Mirage", "Inferno", "Nuke", "Ancient", "Anubis"][i], a, b }));

/** Clôture, tirage au sort (remplacé par les poules données si fournies), validation, lancement. */
export async function drawAndLaunch(admin: User, t: string, groups?: string[][]) {
  await ok(admin.db, "admin_close_registrations", { p_tournament: t });
  await ok(admin.db, "admin_run_draw", { p_tournament: t });
  if (groups) {
    await ok(admin.db, "admin_edit_draw", {
      p_tournament: t, p_groups: groups.map((teams, i) => ({ name: `Poule ${"ABCD"[i]}`, teams })),
    });
  }
  await ok(admin.db, "admin_validate_draw", { p_tournament: t });
  await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "in_progress" });
}
