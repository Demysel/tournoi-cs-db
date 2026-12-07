// Serveurs de jeu CS2 (MatchZy) : configuration servie au serveur, événements reçus, droits. Données fictives.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeUser, matchesOf, ok, registerTeams, sql, uid, type User } from "./helpers";

let admin: User;
let agency: string;
let siteBefore: string | null;

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  agency = await makeAgency(admin);
  siteBefore = (await sql<{ site_url: string | null }>("select site_url from private.app_config"))[0]?.site_url ?? null;
});
afterAll(async () => {
  await sql("update private.app_config set site_url = $1", [siteBefore]);
  await closeSql();
});

type Step = { team: "A" | "B" | null; action: string };
/** Édition lancée en BO3, une poule de 3 équipes, veto activé (côtés au choix). */
async function edition() {
  const tag = uid();
  const pool = Array.from({ length: 7 }, (_, i) => `Carte${i + 1}-${tag}`);
  for (const name of pool) await ok(admin.db, "admin_save_map", { p_id: null, p_name: name, p_pm_available: true });
  const t = await makeOpenTournament(admin, { group_format: "bo3" });
  const teams = await registerTeams(admin, t, agency, 3);
  await drawAndLaunch(admin, t, [teams.map((x) => x.teamId)]);
  await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_enabled: true, map_pool: pool } });
  const caps = new Map(teams.map((x) => [x.teamId, x.captain]));
  return { t, pool, teams, caps, matches: await matchesOf(t, "groups") };
}
/** Veto complet : chaque capitaine prend la première carte restante et le côté CT. */
async function runVeto(match: string, caps: Map<string, User>) {
  const veto = await ok<string>(admin.db, "start_veto", { p_match: match });
  for (;;) {
    const [v] = await sql<{ status: string; plan: Step[]; team_a: string; team_b: string }>("select * from public.vetoes where id = $1", [veto]);
    if (v.status !== "in_progress") return;
    const [{ n }] = await sql<{ n: number }>("select coalesce(max(step), 0)::int + 1 as n from public.veto_actions where veto_id = $1 and step is not null", [veto]);
    const s = v.plan[n - 1];
    const who = caps.get(s.team === "A" ? v.team_a : v.team_b)!;
    if (s.action === "side") await ok(who.db, "veto_act", { p_veto: veto, p_step: n, p_side: "CT" });
    else await ok(who.db, "veto_act", { p_veto: veto, p_step: n, p_map: (await sql<{ r: string[] }>("select private.veto_remaining($1) as r", [veto]))[0].r[0] });
  }
}
const serverRow = async (match: string) =>
  (await sql<{ no: number; token: string; status: string; last_error: string | null }>("select * from private.match_servers where match_id = $1", [match]))[0];
const steamIds = async (team: string) =>
  (await sql<{ s: string }>("select pp.steam_id64 s from public.team_members tm join public.profile_private pp on pp.id = tm.profile_id where tm.team_id = $1", [team])).map((x) => x.s);
const players = (ids: string[], kills: number) => ids.map((steamid) => ({ steamid, name: "Pseudo en jeu", stats: { kills, deaths: 10, assists: 3, damage: 2000, headshot_kills: 5, rounds_played: 20, mvp: 2 } }));

describe("serveurs de jeu", () => {
  it("déclaration réservée à l'administration, adresse et port vérifiés, pas de doublon", async () => {
    const player = await makeUser();
    const host = `srv-${uid()}.example.test`;
    expect(await ko(player.db, "admin_save_game_server", { p_id: null, p_label: "Serveur", p_host: host, p_port: 27015 })).toMatch(/administration/);
    expect(await ko(admin.db, "admin_save_game_server", { p_id: null, p_label: "Serveur", p_host: `http://${host}`, p_port: 27015 })).toMatch(/sans « http/);
    expect(await ko(admin.db, "admin_save_game_server", { p_id: null, p_label: "Serveur", p_host: host, p_port: 70000 })).toMatch(/Port invalide/);
    const id = await ok<string>(admin.db, "admin_save_game_server", { p_id: null, p_label: "Serveur", p_host: host, p_port: 27015, p_tv_port: 27020 });
    expect(await ko(admin.db, "admin_save_game_server", { p_id: null, p_label: "Copie", p_host: host.toUpperCase(), p_port: 27015 })).toMatch(/déjà déclaré/);
    expect((await player.db.from("game_servers").select("id").eq("id", id)).data).toEqual([]);
    await ok(admin.db, "admin_delete_game_server", { p_id: id });
  });

  it("attribution, configuration MatchZy, accès des équipes, événements jusqu'au résultat", async () => {
    const { pool, caps, matches } = await edition();
    const [m, m2] = matches;
    const capA = caps.get(m.team_a_id)!;
    const srv = await ok<string>(admin.db, "admin_save_game_server", { p_id: null, p_label: "Match 1", p_host: `srv-${uid()}.example.test`, p_port: 27015, p_tv_port: 27020 });

    await sql("update private.app_config set site_url = null");
    await runVeto(m.id, caps);
    expect(await ko(admin.db, "admin_assign_server", { p_match: m.id, p_server: srv })).toMatch(/adresse du site/);
    await sql("update private.app_config set site_url = 'https://tournoi.example.test'");
    expect(await ko(admin.db, "admin_assign_server", { p_match: m2.id, p_server: srv })).toMatch(/veto des cartes/);
    expect(await ko(capA.db, "admin_assign_server", { p_match: m.id, p_server: srv })).toMatch(/administration/);
    await ok(admin.db, "admin_assign_server", { p_match: m.id, p_server: srv });
    await runVeto(m2.id, caps);
    expect(await ko(admin.db, "admin_assign_server", { p_match: m2.id, p_server: srv })).toMatch(/déjà attribué/);

    // Équipes : adresse et mot de passe ; jamais la commande avec le jeton. Les autres : rien.
    const { no, token } = await serverRow(m.id);
    const seen = await ok<Record<string, unknown>>(capA.db, "match_server", { p_match: m.id });
    expect(seen).toMatchObject({ port: 27015, status: "assigned" });
    expect(seen.password).toMatch(/^[0-9a-f]{10}$/);
    expect(JSON.stringify(seen)).not.toContain(token);
    expect(await ok(caps.get(m2.team_a_id === m.team_a_id || m2.team_a_id === m.team_b_id ? m2.team_b_id : m2.team_a_id)!.db, "match_server", { p_match: m.id })).toBeNull();
    expect(await ok(anon(), "match_server", { p_match: m.id }).catch((e) => String(e))).toMatch(/permission|denied|refus/i);
    const adm = await ok<{ load: string; tv_port: number }>(admin.db, "match_server", { p_match: m.id });
    expect(adm.load).toBe(`matchzy_loadmatch_url "https://tournoi.example.test/api/cs2/matchs/${no}" "Authorization" "Bearer ${token}"`);
    expect(adm.tv_port).toBe(27020);

    // Configuration lue par le serveur (clé publique + jeton).
    const pub = anon();
    expect(await ok(pub, "server_match_config", { p_no: no, p_token: "faux" })).toBeNull();
    const cfg = await ok<Record<string, any>>(pub, "server_match_config", { p_no: no, p_token: token }); // eslint-disable-line @typescript-eslint/no-explicit-any
    const idsA = await steamIds(m.team_a_id), idsB = await steamIds(m.team_b_id);
    const plan = (await sql<{ map: string; side: string | null; team_id: string | null }>(
      `select p.map, s.side, s.team_id from public.vetoes v join public.veto_actions p on p.veto_id = v.id and p.kind in ('pick', 'decider')
       left join public.veto_actions s on s.veto_id = v.id and s.kind = 'side' and s.map = p.map where v.match_id = $1 order by p.step`, [m.id]));
    expect(cfg).toMatchObject({ matchid: no, num_maps: 3, skip_veto: true, clinch_series: true, players_per_team: 5 });
    expect(cfg.team1.id).toBe(m.team_a_id);
    expect(Object.keys(cfg.team1.players).sort()).toEqual([...idsA].sort());
    expect(Object.keys(cfg.team2.players).sort()).toEqual([...idsB].sort());
    expect(cfg.maplist).toEqual(plan.map((p) => `de_${p.map.toLowerCase().replace(/[^a-z0-9]/g, "")}`));
    expect(cfg.map_sides).toEqual(plan.map((p) => (p.side ? `${p.team_id === m.team_a_id ? "team1" : "team2"}_${p.side.toLowerCase()}` : "knife")));
    expect(cfg.cvars).toMatchObject({ sv_password: seen.password, mp_overtime_enable: "1", matchzy_remote_log_url: "https://tournoi.example.test/api/cs2/evenements",
      matchzy_remote_log_header_key: "Authorization", matchzy_remote_log_header_value: `Bearer ${token}` });
    expect(pool).toContain(plan[0].map);

    // Nom technique saisi pour une carte.
    const [{ id: mapId }] = await sql<{ id: string }>("select id from public.maps where name = $1", [plan[0].map]);
    expect(await ko(admin.db, "admin_set_map_server_name", { p_id: mapId, p_server_name: "de mirage" })).toMatch(/minuscules/);
    await ok(admin.db, "admin_set_map_server_name", { p_id: mapId, p_server_name: "workshop_mirage" });
    expect((await ok<{ maplist: string[] }>(pub, "server_match_config", { p_no: no, p_token: token })).maplist[0]).toBe("workshop_mirage");

    // Événements : faux jeton refusé ; début ; deux cartes ; fin de série.
    expect(await ok(pub, "server_event", { p_no: no, p_token: "faux", p_event: { event: "going_live" } })).toBe(false);
    expect(await ok(pub, "server_event", { p_no: no, p_token: token, p_event: { event: "going_live", matchid: no, map_number: 0 } })).toBe(true);
    expect((await sql<{ status: string }>("select status from public.matches where id = $1", [m.id]))[0].status).toBe("in_progress");
    for (const [n, a, b] of [[0, 13, 7], [1, 16, 14]]) {
      await ok(pub, "server_event", { p_no: no, p_token: token, p_event: { event: "map_result", matchid: no, map_number: n,
        team1: { score: a, starting_side: "ct", players: players(idsA, 20) }, team2: { score: b, starting_side: "t", players: players(idsB, 12) },
        winner: { side: "ct", team: "team1" } } });
    }
    expect((await pub.from("match_player_stats").select("id").eq("match_id", m.id)).data).toEqual([]); // pas encore publié
    expect((await capA.db.from("match_player_stats").select("id").eq("match_id", m.id)).data).toHaveLength(2 * (idsA.length + idsB.length));
    await ok(pub, "server_event", { p_no: no, p_token: token, p_event: { event: "series_end", matchid: no, team1_series_score: 2, team2_series_score: 0, winner: { side: "ct", team: "team1" } } });

    const [done] = await sql<{ status: string; score_a: number; score_b: number; winner_id: string; maps: { map: string; a: number; b: number; side_a: string }[] }>(
      "select status, score_a, score_b, winner_id, maps from public.matches where id = $1", [m.id]);
    expect(done).toMatchObject({ status: "completed", score_a: 2, score_b: 0, winner_id: m.team_a_id });
    expect(done.maps).toEqual([{ map: plan[0].map, a: 13, b: 7, side_a: "CT" }, { map: plan[1].map, a: 16, b: 14, side_a: "CT" }]);
    expect((await sql<{ status: string; team_id: string | null }>("select status, team_id from public.match_results where match_id = $1", [m.id])))
      .toEqual([{ status: "confirmed", team_id: null }]);
    const stats = (await pub.from("match_player_stats").select("player_name, kills, profile_id").eq("match_id", m.id)).data!;
    expect(stats).toHaveLength(2 * (idsA.length + idsB.length));
    expect(stats.every((x) => x.profile_id && x.player_name !== "Pseudo en jeu")).toBe(true); // pseudo du site, compte relié
    expect((await serverRow(m.id)).status).toBe("finished");
    expect((await sql("select 1 from public.audit_logs where action = 'result.server' and entity_id = $1", [m.id]))).toHaveLength(1);

    // Doublon ignoré ; le serveur est libre pour le match suivant.
    expect(await ok(pub, "server_event", { p_no: no, p_token: token, p_event: { event: "series_end", matchid: no } })).toBe(true);
    expect(await ok(pub, "server_match_config", { p_no: no, p_token: token })).toBeNull();
    await ok(admin.db, "admin_assign_server", { p_match: m2.id, p_server: srv });
    expect(await ko(admin.db, "admin_release_server", { p_match: m.id })).toMatch(/Aucun serveur/);
  });

  it("litige : le résultat du serveur n'est pas appliqué, l'administration est prévenue", async () => {
    const { caps, matches } = await edition();
    const [m] = matches;
    await sql("update private.app_config set site_url = 'https://tournoi.example.test'");
    await runVeto(m.id, caps);
    const srv = await ok<string>(admin.db, "admin_save_game_server", { p_id: null, p_label: "Match 2", p_host: `srv-${uid()}.example.test`, p_port: 27016 });
    await ok(admin.db, "admin_assign_server", { p_match: m.id, p_server: srv });
    const { no, token } = await serverRow(m.id);
    const pub = anon();
    for (const n of [0, 1]) {
      await ok(pub, "server_event", { p_no: no, p_token: token, p_event: { event: "map_result", map_number: n, team1: { score: 13 }, team2: { score: 3 } } });
    }
    await ok(caps.get(m.team_b_id)!.db, "open_dispute", { p_match: m.id, p_kind: "behaviour", p_reason: "Comportement à examiner." });
    await sql("update public.matches set status = 'disputed' where id = $1", [m.id]);
    expect(await ok(pub, "server_event", { p_no: no, p_token: token, p_event: { event: "series_end" } })).toBe(true);
    expect((await sql<{ status: string }>("select status from public.matches where id = $1", [m.id]))[0].status).toBe("disputed");
    const row = await serverRow(m.id);
    expect(row).toMatchObject({ status: "finished" });
    expect(row.last_error).toMatch(/en litige/);
    expect(await sql("select 1 from public.notifications where user_id = $1 and kind = 'server' and match_id = $2", [admin.id, m.id])).toHaveLength(1);
    expect(await sql("select 1 from public.match_results where match_id = $1", [m.id])).toHaveLength(0);
  });
});

describe("Hetzner et jetons Steam", () => {
  it("super-administrateur seulement, formats vérifiés, rangés dans le coffre sans jamais être relus", async () => {
    const boss = await makeUser({ superadmin: true });
    const token = "Ab1".repeat(21) + "x"; // fictif, 64 caractères
    const gslt = ["0123456789ABCDEF0123456789ABCDEF", "fedcba9876543210fedcba9876543210"];
    expect(await ko(admin.db, "admin_set_hetzner_token", { p_token: token })).toMatch(/super-administrat/i);
    expect(await ko(boss.db, "admin_set_hetzner_token", { p_token: "trop court" })).toMatch(/Jeton non reconnu/);
    expect(await ko(boss.db, "admin_set_gslt_tokens", { p_tokens: "pas-un-jeton" })).toMatch(/Jetons non reconnus/);
    await ok(boss.db, "admin_set_hetzner_token", { p_token: token });
    expect(await ok(boss.db, "admin_set_gslt_tokens", { p_tokens: `${gslt[0]}\n${gslt[1]}, ${gslt[0]}` })).toBe(2);
    const [{ t, g }] = await sql<{ t: string; g: string }>(
      "select (select decrypted_secret from vault.decrypted_secrets where name = 'hetzner_api_token') t, (select decrypted_secret from vault.decrypted_secrets where name = 'steam_gslt_tokens') g");
    expect(t).toBe(token);
    expect(g.split(",").sort()).toEqual(gslt.map((x) => x.toUpperCase()).sort());
    const state = await ok<Record<string, unknown>>(admin.db, "admin_hetzner_state");
    expect(state).toMatchObject({ token: true, gslt: 2, check: null });
    expect(JSON.stringify(state)).not.toContain(token);
    await ok(boss.db, "admin_check_hetzner");
    const [{ url, auth }] = await sql<{ url: string; auth: string }>(
      "select url, headers ->> 'Authorization' auth from net.http_request_queue where id = (select hetzner_check_request from private.app_config)");
    expect(url).toBe("https://api.hetzner.cloud/v1/locations");
    expect(auth).toBe(`Bearer ${token}`);
    expect((await sql("select 1 from public.audit_logs where action like 'site.%' and details::text like $1", [`%${token}%`]))).toHaveLength(0);
    await sql("delete from vault.secrets where name in ('hetzner_api_token', 'steam_gslt_tokens')");
    await sql("update private.app_config set hetzner_check_request = null");
  });
});
