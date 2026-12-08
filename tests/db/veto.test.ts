// Addendum 2, §9 : veto des cartes (pick & ban). Cartes fictives aux noms uniques à chaque exécution.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeSql, drawAndLaunch, ko, makeAgency, makeOpenTournament, makeUser, matchesOf, ok, registerTeams, sql, uid, type User,
} from "./helpers";

let admin: User;
let agency: string;

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  agency = await makeAgency(admin);
});
afterAll(closeSql);

const count = async (q: string, p: unknown[] = []) => (await sql<{ n: number }>(`select count(*)::int as n from ${q}`, p))[0].n;

/** Crée n cartes au catalogue (dans le pool Premier par défaut). */
async function makeMaps(n = 7, pm = true) {
  const tag = uid();
  const names = Array.from({ length: n }, (_, i) => `Carte${i + 1}-${tag}`);
  for (const name of names) await ok(admin.db, "admin_save_map", { p_id: null, p_name: name, p_pm_available: pm });
  return names;
}
const mapId = async (name: string) => (await sql<{ id: string }>("select id from public.maps where name = $1", [name]))[0].id;

type Step = { team: "A" | "B" | null; action: "ban" | "pick" | "decider" | "side"; of?: number };
const vetoRow = async (id: string) =>
  (await sql<{ status: string; plan: Step[]; team_a: string; team_b: string; pool: string[]; game_no: number }>(
    "select * from public.vetoes where id = $1", [id]))[0];
const nextStep = async (id: string) =>
  (await sql<{ n: number }>("select coalesce(max(step), 0)::int + 1 as n from public.veto_actions where veto_id = $1 and step is not null", [id]))[0].n;
const remaining = async (id: string) =>
  (await sql<{ r: string[] }>("select private.veto_remaining($1) as r", [id]))[0].r;
const actions = async (id: string) =>
  sql<{ step: number; kind: string; team_id: string | null; map: string | null; side: string | null; by_admin: boolean }>(
    "select step, kind, team_id, map, side, by_admin from public.veto_actions where veto_id = $1 order by id", [id]);

/** Édition lancée (2 équipes, une poule, un match) avec le veto activé sur un pool de 7 cartes. */
async function vetoEdition(format = "bo1", teamsCount = 2) {
  const pool = await makeMaps();
  const t = await makeOpenTournament(admin, { group_format: format });
  const teams = await registerTeams(admin, t, agency, teamsCount);
  await drawAndLaunch(admin, t);
  await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_enabled: true, map_pool: pool } });
  const [m] = await matchesOf(t, "groups");
  const caps = new Map(teams.map((x) => [x.teamId, x.captain]));
  return { t, m, pool, teams, caps, capA: caps.get(m.team_a_id)!, capB: caps.get(m.team_b_id)! };
}

/** Joue le veto jusqu'au bout : chaque capitaine bannit / choisit la première carte restante, côté donné. */
async function runVeto(veto: string, caps: Map<string, User>, side = "CT") {
  for (;;) {
    const v = await vetoRow(veto);
    if (v.status !== "in_progress") return;
    const step = await nextStep(veto);
    const s = v.plan[step - 1];
    const who = caps.get(s.team === "A" ? v.team_a : v.team_b)!;
    if (s.action === "side") await ok(who.db, "veto_act", { p_veto: veto, p_step: step, p_side: side });
    else await ok(who.db, "veto_act", { p_veto: veto, p_step: step, p_map: (await remaining(veto))[0] });
  }
}

describe("catalogue des cartes", () => {
  it("image d'une carte : réservée à l'administration, adresse vérifiée, retirée par une adresse vide, journalisée", async () => {
    const player = await makeUser();
    const [name] = await makeMaps(1);
    const id = await mapId(name);
    const url = "https://exemple.supabase.co/storage/v1/object/public/map-images/x.png";
    expect(await ko(player.db, "admin_set_map_image", { p_id: id, p_url: url })).toMatch(/administration/);
    expect(await ko(admin.db, "admin_set_map_image", { p_id: id, p_url: "javascript:alert(1)" })).toMatch(/invalide/);
    await ok(admin.db, "admin_set_map_image", { p_id: id, p_url: url });
    expect((await sql<{ image_url: string }>("select image_url from public.maps where id = $1", [id]))[0].image_url).toBe(url);
    await ok(admin.db, "admin_set_map_image", { p_id: id, p_url: " " });
    expect((await sql<{ image_url: string | null }>("select image_url from public.maps where id = $1", [id]))[0].image_url).toBeNull();
    expect(await count("public.audit_logs where entity_id = $1 and action = 'map.image'", [id])).toBe(2);
    // dépôt dans le bucket : refusé à un joueur
    const { error } = await player.db.storage.from("map-images").upload(`${id}/x.png`, new Blob(["x"], { type: "image/png" }), { contentType: "image/png" });
    expect(error).not.toBeNull();
    const { error: e2 } = await admin.db.storage.from("map-images").upload(`${id}/x.png`, new Blob(["x"], { type: "image/png" }), { contentType: "image/png", upsert: true });
    expect(e2).toBeNull();
  });

  it("réservé à l'administration, journalisé ; carte inconnue ou hors partie privée refusée dans un pool ; carte d'un pool non supprimable", async () => {
    const player = await makeUser();
    expect(await ko(player.db, "admin_save_map", { p_id: null, p_name: "Pirate", p_pm_available: true })).toMatch(/administration/);

    const [name] = await makeMaps(1, false);
    const id = await mapId(name);
    expect(await ko(admin.db, "admin_save_map", { p_id: null, p_name: ` ${name.toUpperCase()} `, p_pm_available: true })).toMatch(/déjà dans le catalogue/);
    expect(await ko(admin.db, "admin_save_map", { p_id: null, p_name: "x", p_pm_available: true })).toMatch(/2 à 30/);

    const t = await makeOpenTournament(admin);
    expect(await ko(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { map_pool: [name] } })).toMatch(/pas dans le pool Premier/);
    expect(await ko(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { map_pool: [`Inconnue-${uid()}`] } })).toMatch(/pas dans le catalogue/);

    await ok(admin.db, "admin_save_map", { p_id: id, p_name: null, p_pm_available: true, p_note: "Vérifié en partie privée." });
    await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { map_pool: [name.toLowerCase()] } });
    expect((await sql<{ map_pool: string[] }>("select map_pool from public.tournament_settings where tournament_id = $1", [t]))[0].map_pool)
      .toEqual([name]); // nom du catalogue
    expect(await ko(admin.db, "admin_delete_map", { p_id: id })).toMatch(/dans le pool/);
    await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { map_pool: [] } });
    await ok(admin.db, "admin_delete_map", { p_id: id });
    expect(await count("public.maps where id = $1", [id])).toBe(0);

    const log = await sql<{ action: string; before: { pm_available: boolean } | null; after: { pm_available: boolean } | null }>(
      "select action, before, after from public.audit_logs where entity_id = $1 order by created_at", [id]);
    expect(log.map((x) => x.action)).toEqual(["map.create", "map.update", "map.delete"]);
    expect([log[1].before?.pm_available, log[1].after?.pm_available]).toEqual([false, true]);
  }, 60_000);
});

describe("réglages du veto", () => {
  it("désactivé par défaut ; cohérence vérifiée à l'activation ; séquence normalisée ; journalisé", async () => {
    const t = await makeOpenTournament(admin);
    const teams = await registerTeams(admin, t, agency, 2);
    await drawAndLaunch(admin, t);
    const [m] = await matchesOf(t, "groups");
    const [s] = await sql<{ veto_enabled: boolean; veto_starter: string; veto_side_rule: string; veto_replay_starter: string }>(
      "select * from public.tournament_settings where tournament_id = $1", [t]);
    expect(s).toMatchObject({ veto_enabled: false, veto_starter: "seed", veto_side_rule: "choice", veto_replay_starter: "swap" });
    expect(await ko(teams[0].captain.db, "start_veto", { p_match: m.id })).toMatch(/pas activé/);
    expect(await ko(teams[0].captain.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_enabled: true } })).toMatch(/administration/);

    const pool = await makeMaps(5);
    expect(await ko(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_enabled: true, map_pool: pool } }))
      .toMatch(/5 carte\(s\) dans le pool pour 6 étape\(s\)/);
    expect(await ko(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_bo1: "BAN A, KICK B" } })).toMatch(/illisible/);
    const pool7 = await makeMaps(7);
    expect(await ko(admin.db, "admin_update_veto_settings", {
      p_tournament: t, p: { veto_enabled: true, map_pool: pool7, veto_bo1: "BAN A, BAN B, PICK A, BAN B, BAN A, BAN B" },
    })).toMatch(/BO1 : la séquence choisit 1 carte\(s\), il en faut 0/);

    await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { map_pool: pool, veto_bo3: "ban a ; ban b,pick a, pick b, ban a, ban b" } });
    const [after] = await sql<{ veto_sequences: Record<string, string> }>("select veto_sequences from public.tournament_settings where tournament_id = $1", [t]);
    expect(after.veto_sequences.bo3).toBe("BAN A, BAN B, PICK A, PICK B, BAN A, BAN B");
    expect(await ok<string[]>(admin.db, "admin_veto_problems", { p_tournament: t })).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Poules — BO1 : 5 carte/)]));

    await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_enabled: true, map_pool: pool7, veto_starter: "other" } });
    expect(await ok<string[]>(admin.db, "admin_veto_problems", { p_tournament: t })).toEqual([]);
    const [log] = await sql<{ before: { veto_enabled: boolean }; after: { veto_enabled: boolean; veto_starter: string } }>(
      "select before, after from public.audit_logs where action = 'veto.settings' and entity_id = $1 order by created_at desc limit 1", [t]);
    expect([log.before.veto_enabled, log.after.veto_enabled, log.after.veto_starter]).toEqual([false, true, "other"]);

    // Règle « other » : l'équipe B du calendrier commence.
    const veto = await ok<string>(teams[0].captain.db, "start_veto", { p_match: m.id });
    expect((await vetoRow(veto)).team_a).toBe(m.team_b_id);
  }, 120_000);
});

describe("veto BO1", () => {
  it("tour par tour, carte déjà bannie, mauvais tour, clics simultanés, carte restante, côté, validation des deux capitaines", async () => {
    const { m, pool, teams, capA, capB } = await vetoEdition("bo1");
    const outsider = await makeUser();
    const teammateA = teams.find((x) => x.teamId === m.team_a_id)!.players[0];

    expect(await ko(outsider.db, "start_veto", { p_match: m.id })).toMatch(/Seuls les capitaines/);
    expect(await ko(teammateA.db, "start_veto", { p_match: m.id })).toMatch(/Seuls les capitaines/);
    expect(await ko(capB.db, "start_veto", { p_match: m.id, p_starter: m.team_b_id, p_note: "Je commence." })).toMatch(/Seule l'administration/);
    const veto = await ok<string>(capB.db, "start_veto", { p_match: m.id });
    expect(await ko(capA.db, "start_veto", { p_match: m.id })).toMatch(/déjà ouvert/);

    const v = await vetoRow(veto);
    expect(v).toMatchObject({ status: "in_progress", team_a: m.team_a_id, team_b: m.team_b_id, pool, game_no: 1 });
    expect(v.plan.map((s) => `${s.action} ${s.team ?? "-"}`)).toEqual(
      ["ban A", "ban B", "ban A", "ban B", "ban A", "ban B", "decider -", "side A"]); // l'équipe qui n'a pas fait le dernier ban choisit son côté
    expect(await count("public.notifications where match_id = $1 and title = 'Veto des cartes ouvert'", [m.id])).toBe(2);

    expect(await ko(capB.db, "veto_act", { p_veto: veto, p_step: 1, p_map: pool[0] })).toMatch(/pas votre tour/);
    expect(await ko(teammateA.db, "veto_act", { p_veto: veto, p_step: 1, p_map: pool[0] })).toMatch(/Seuls les capitaines/);
    await ok(capA.db, "veto_act", { p_veto: veto, p_step: 1, p_map: pool[0] });
    expect(await ko(capB.db, "veto_act", { p_veto: veto, p_step: 2, p_map: pool[0] })).toMatch(/plus disponible/);
    expect(await ko(capB.db, "veto_act", { p_veto: veto, p_step: 1, p_map: pool[1] })).toMatch(/déjà été jouée/);
    expect(await ko(capB.db, "veto_act", { p_veto: veto, p_step: 2, p_map: `Inconnue-${uid()}` })).toMatch(/plus disponible/);

    // Deux clics simultanés sur la même étape : un seul passe.
    const both = await Promise.all([pool[1], pool[2]].map((x) => capB.db.rpc("veto_act", { p_veto: veto, p_step: 2, p_map: x })));
    expect(both.filter((r) => !r.error)).toHaveLength(1);
    expect(both.find((r) => r.error)!.error!.message).toMatch(/déjà été jouée|plus disponible/);
    expect((await actions(veto)).filter((a) => a.step === 2)).toHaveLength(1);

    for (let step = 3; step <= 6; step++) {
      const who = step % 2 ? capA : capB;
      await ok(who.db, "veto_act", { p_veto: veto, p_step: step, p_map: (await remaining(veto))[0] });
    }
    const left = await remaining(veto);
    expect(left).toHaveLength(0); // la dernière carte est jouée automatiquement
    const acts = await actions(veto);
    expect(acts[6]).toMatchObject({ step: 7, kind: "decider", team_id: null });
    const decider = acts[6].map!;
    expect(acts.slice(0, 6).map((a) => a.map)).not.toContain(decider);

    expect(await ko(capB.db, "veto_act", { p_veto: veto, p_step: 8, p_side: "CT" })).toMatch(/pas votre tour/);
    expect(await ko(capA.db, "veto_act", { p_veto: veto, p_step: 8, p_side: "Attaque" })).toMatch(/CT ou T/);
    await ok(capA.db, "veto_act", { p_veto: veto, p_step: 8, p_side: "T" });
    expect((await actions(veto))[7]).toMatchObject({ kind: "side", team_id: m.team_a_id, map: decider, side: "T" });
    expect((await vetoRow(veto)).status).toBe("done");
    expect(await ko(capA.db, "veto_act", { p_veto: veto, p_step: 9, p_side: "T" })).toMatch(/plus en cours/);

    // Lecture : joueurs du match et administration seulement.
    expect((await teammateA.db.from("veto_actions").select("id").eq("veto_id", veto)).data).toHaveLength(8);
    expect((await outsider.db.from("vetoes").select("id").eq("id", veto)).data).toHaveLength(0);

    // Validation par les deux capitaines.
    expect(await ko(teammateA.db, "veto_validate", { p_veto: veto })).toMatch(/Seuls les capitaines/);
    await ok(capA.db, "veto_validate", { p_veto: veto });
    expect(await ko(capA.db, "veto_validate", { p_veto: veto })).toMatch(/déjà validé/);
    expect((await vetoRow(veto)).status).toBe("done");
    await ok(capB.db, "veto_validate", { p_veto: veto });
    expect((await vetoRow(veto)).status).toBe("validated");
    expect(await count("public.notifications where match_id = $1 and title = 'Veto validé'", [m.id])).toBe(2);
    // texte selon le mode : serveur de jeu du site ou partie privée
    const [{ auto }] = await sql<{ auto: boolean }>("select exists (select 1 from public.game_servers where dathost) as auto");
    const [{ body }] = await sql<{ body: string }>("select body from public.notifications where match_id = $1 and title = 'Veto validé' limit 1", [m.id]);
    expect(body).toMatch(auto ? /serveur de jeu chargera/ : /Créez la partie privée/);

    // Côté de départ obtenu enregistré avec le résultat ; carte hors pool refusée.
    expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: [{ map: decider, a: 13, b: 5, side_a: "X" }] })).toMatch(/Côté invalide/);
    expect(await ko(capA.db, "declare_result", { p_match: m.id, p_maps: [{ map: "Mirage", a: 13, b: 5 }] })).toMatch(/pool/);
    const res = await ok<string>(capA.db, "declare_result", { p_match: m.id, p_maps: [{ map: decider, a: 13, b: 5, side_a: "CT" }] });
    expect((await sql<{ maps: unknown }>("select maps from public.match_results where id = $1", [res]))[0].maps)
      .toEqual([{ map: decider, a: 13, b: 5, side_a: "CT" }]);
    expect(await ko(capA.db, "veto_cancel", { p_veto: veto, p_reason: "Erreur de carte." })).toMatch(/résultat est déjà déclaré/);

    // Historique inaltérable, même pour un accès direct à la base.
    await expect(sql("update public.veto_actions set map = 'Autre' where veto_id = $1", [veto])).rejects.toThrow(/ne se modifie pas/);
    await expect(sql("delete from public.veto_actions where veto_id = $1", [veto])).rejects.toThrow(/ne se modifie pas/);
    await expect(sql("update public.vetoes set pool = '{}' where id = $1", [veto])).rejects.toThrow(/ne se modifie pas/);
    await expect(sql("delete from public.vetoes where id = $1", [veto])).rejects.toThrow(/ne se modifie pas/);
  }, 120_000);
});

describe("veto BO3 et BO5", () => {
  it("choix de cartes, côté choisi par l'adversaire, carte restante en dernier", async () => {
    for (const [format, picks] of [["bo3", 2], ["bo5", 4]] as const) {
      const { m, caps, capA } = await vetoEdition(format);
      const veto = await ok<string>(capA.db, "start_veto", { p_match: m.id });
      await runVeto(veto, caps);
      const acts = await actions(veto);
      const chosen = acts.filter((a) => a.kind === "pick" || a.kind === "decider");
      expect(chosen.map((a) => a.kind)).toEqual([...Array(picks).fill("pick"), "decider"]);
      expect(new Set(chosen.map((a) => a.map)).size).toBe(picks + 1); // jamais deux fois la même carte
      for (const p of acts.filter((a) => a.kind === "pick")) {
        const side = acts.find((a) => a.kind === "side" && a.map === p.map)!;
        expect(side.team_id).not.toBe(p.team_id); // l'adversaire de l'équipe qui choisit la carte choisit son côté
      }
      expect(acts.filter((a) => a.kind === "side")).toHaveLength(picks + 1);
      expect((await vetoRow(veto)).status).toBe("done");
    }
  }, 180_000);

  it("règle des côtés « couteau » : aucune étape de côté", async () => {
    const pool = await makeMaps();
    const t = await makeOpenTournament(admin, { group_format: "bo3" });
    const teams = await registerTeams(admin, t, agency, 2);
    await drawAndLaunch(admin, t);
    await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_enabled: true, map_pool: pool, veto_side_rule: "knife" } });
    const [m] = await matchesOf(t, "groups");
    const caps = new Map(teams.map((x) => [x.teamId, x.captain]));
    const veto = await ok<string>(caps.get(m.team_a_id)!.db, "start_veto", { p_match: m.id });
    expect((await vetoRow(veto)).plan.map((s) => s.action)).toEqual(["ban", "ban", "pick", "pick", "ban", "ban", "decider"]);
    await runVeto(veto, caps);
    expect((await vetoRow(veto)).status).toBe("done");
  }, 120_000);
});

describe("équipe qui commence", () => {
  it("changée par l'administration avec justification ; meilleure tête de série en phase finale", async () => {
    const { m } = await vetoEdition("bo1");
    expect(await ko(admin.db, "start_veto", { p_match: m.id, p_starter: m.team_b_id })).toMatch(/Justifiez/);
    const veto = await ok<string>(admin.db, "start_veto", { p_match: m.id, p_starter: m.team_b_id, p_note: "Tirage à pile ou face demandé." });
    expect((await vetoRow(veto)).team_a).toBe(m.team_b_id);
    const [log] = await sql<{ comment: string }>("select comment from public.audit_logs where action = 'veto.start' and match_id = $1", [m.id]);
    expect(log.comment).toBe("Tirage à pile ou face demandé.");

    // Phase finale à 4 : la tête de série n° 4 bat la n° 1 ; en finale, la n° 2 commence même si elle est l'équipe B.
    const pool = await makeMaps();
    const t = await makeOpenTournament(admin, { playoff_format: "bo1", final_format: "bo1" });
    const teams = await registerTeams(admin, t, agency, 4);
    const seeds = teams.map((x) => x.teamId);
    await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "registration_closed" });
    await ok(admin.db, "admin_create_bracket", { p_tournament: t, p_seeds: seeds });
    await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "in_progress" });
    await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_enabled: true, map_pool: pool } });
    const caps = new Map(teams.map((x) => [x.teamId, x.captain]));
    for (const semi of (await matchesOf(t, "playoffs")).filter((x) => x.team_a_id && x.team_b_id)) {
      const winner = semi.team_a_id === seeds[0] ? semi.team_b_id : semi.team_a_id; // le n° 1 perd, le n° 2 gagne
      const res = await ok<string>(caps.get(semi.team_a_id)!.db, "declare_result", {
        p_match: semi.id, p_maps: [{ map: pool[0], a: winner === semi.team_a_id ? 13 : 5, b: winner === semi.team_a_id ? 5 : 13 }],
      });
      await ok(caps.get(semi.team_b_id)!.db, "respond_result", { p_result: res, p_confirm: true });
    }
    const final = (await matchesOf(t, "playoffs")).find((x) => x.status !== "completed" && [x.team_a_id, x.team_b_id].includes(seeds[1]))!;
    expect(final.team_a_id).toBe(seeds[3]);
    expect(final.team_b_id).toBe(seeds[1]);
    const fveto = await ok<string>(caps.get(final.team_a_id)!.db, "start_veto", { p_match: final.id });
    expect((await vetoRow(fveto)).team_a).toBe(seeds[1]);
  }, 180_000);
});

describe("intervention et annulation", () => {
  it("capitaine absent : l'administration agit et valide avec justification ; annulation par les deux capitaines ou l'administration", async () => {
    const { m, caps, capA, capB } = await vetoEdition("bo1");
    const deputy = await makeUser({ admin: true });
    const veto = await ok<string>(capA.db, "start_veto", { p_match: m.id });
    const pool = (await vetoRow(veto)).pool;

    expect(await ko(deputy.db, "veto_act", { p_veto: veto, p_step: 1, p_map: pool[0] })).toMatch(/justifiez/);
    // Capitaine adverse administrateur : il ne joue jamais le tour de l'autre équipe, même avec une justification.
    await sql("update public.profiles set role = 'admin' where id = $1", [capB.id]);
    expect(await ko(capB.db, "veto_act", { p_veto: veto, p_step: 1, p_map: pool[0], p_note: "Je joue à sa place." })).toMatch(/pas votre tour/);
    await sql("update public.profiles set role = 'player' where id = $1", [capB.id]);
    await ok(deputy.db, "veto_act", { p_veto: veto, p_step: 1, p_map: pool[0], p_note: "Capitaine absent depuis 20 minutes." });
    expect((await actions(veto))[0]).toMatchObject({ team_id: m.team_a_id, by_admin: true });
    expect(await count("public.audit_logs where action = 'veto.admin_act' and match_id = $1", [m.id])).toBe(1);

    // Annulation demandée par un capitaine, acceptée par l'autre ; un nouveau veto peut être ouvert.
    expect(await ko(capA.db, "veto_cancel", { p_veto: veto })).toMatch(/motif/);
    expect(await ok(capA.db, "veto_cancel", { p_veto: veto, p_reason: "Mauvaise carte bannie." })).toBe("requested");
    expect(await ko(capA.db, "veto_cancel", { p_veto: veto, p_reason: "Relance." })).toMatch(/attend déjà/);
    expect((await vetoRow(veto)).status).toBe("in_progress");
    expect(await ok(capB.db, "veto_cancel", { p_veto: veto })).toBe("cancelled");
    expect((await vetoRow(veto)).status).toBe("cancelled");
    expect(await ko(capB.db, "veto_act", { p_veto: veto, p_step: 2, p_map: pool[1] })).toMatch(/plus en cours/);
    const [log] = await sql<{ details: { reason: string; by_admin: boolean } }>(
      "select details from public.audit_logs where action = 'veto.cancel' and match_id = $1", [m.id]);
    expect(log.details).toMatchObject({ reason: "Mauvaise carte bannie.", by_admin: false });

    // Nouveau veto : l'administration le termine et le valide à la place des capitaines absents.
    const veto2 = await ok<string>(capB.db, "start_veto", { p_match: m.id });
    expect((await vetoRow(veto2)).game_no).toBe(1);
    expect(await ko(admin.db, "veto_cancel", { p_veto: veto2, p_reason: "Non" })).toMatch(/Justifiez/);
    await runVeto(veto2, caps);
    await ok(capA.db, "veto_validate", { p_veto: veto2 });
    expect(await ko(admin.db, "veto_validate", { p_veto: veto2 })).toMatch(/justifiez/);
    await ok(admin.db, "veto_validate", { p_veto: veto2, p_note: "Capitaine B injoignable, accord par téléphone." });
    expect((await vetoRow(veto2)).status).toBe("validated");
    expect((await actions(veto2)).filter((a) => a.kind === "validate").map((a) => a.by_admin)).toEqual([false, true]);

    // Annulation par l'administration, avec justification.
    await ok(admin.db, "veto_cancel", { p_veto: veto2, p_reason: "Carte retirée de la partie privée." });
    expect((await vetoRow(veto2)).status).toBe("cancelled");

    // Compte supprimé : l'historique reste, l'auteur devient anonyme.
    await sql("delete from auth.users where id = $1", [deputy.id]);
    expect((await actions(veto))[0]).toMatchObject({ map: pool[0], by_admin: true });
  }, 120_000);
});

describe("match nul et départage", () => {
  it("nouveau veto indépendant sur tout le pool ; l'autre équipe commence, ou la même selon le réglage", async () => {
    const { t, m, caps, capA, capB } = await vetoEdition("bo1");
    const veto1 = await ok<string>(capA.db, "start_veto", { p_match: m.id });
    await runVeto(veto1, caps);
    await ok(capA.db, "veto_validate", { p_veto: veto1 });
    await ok(capB.db, "veto_validate", { p_veto: veto1 });
    const decider = (await actions(veto1)).find((a) => a.kind === "decider")!.map;
    const res = await ok<string>(capA.db, "declare_result", { p_match: m.id, p_maps: [{ map: decider, a: 15, b: 15 }] });
    await ok(capB.db, "respond_result", { p_result: res, p_confirm: true });

    const veto2 = await ok<string>(capB.db, "start_veto", { p_match: m.id });
    const v2 = await vetoRow(veto2);
    expect(v2).toMatchObject({ game_no: 2, team_a: m.team_b_id, status: "in_progress" });
    expect(await remaining(veto2)).toHaveLength(7); // tout le pool, y compris la carte du match nul

    await ok(capA.db, "veto_cancel", { p_veto: veto2, p_reason: "Test du réglage." });
    await ok(capB.db, "veto_cancel", { p_veto: veto2 });
    await ok(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_replay_starter: "same" } });
    const veto3 = await ok<string>(capA.db, "start_veto", { p_match: m.id });
    expect((await vetoRow(veto3)).team_a).toBe(m.team_a_id);
  }, 120_000);
});

describe("pool Premier", () => {
  it("une carte retirée bloque l'ouverture d'un veto, sans toucher au veto en cours ; suppression d'une édition de test", async () => {
    const { t, m, pool, caps, capA } = await vetoEdition("bo1", 3);
    const veto = await ok<string>(capA.db, "start_veto", { p_match: m.id });
    await ok(admin.db, "admin_save_map", { p_id: await mapId(pool[6]), p_name: null, p_pm_available: false, p_note: "Retirée par Valve." });

    const other = (await matchesOf(t, "groups")).find((x) => x.id !== m.id)!;
    expect(await ko(caps.get(other.team_a_id)!.db, "start_veto", { p_match: other.id })).toMatch(/hors du pool Premier.*Cartes et veto/);
    const problems = await ok<string[]>(admin.db, "admin_veto_problems", { p_tournament: t });
    expect(problems.length > 0 && problems.every((x) => x.includes(pool[6]))).toBe(true);
    expect(await ko(admin.db, "admin_update_veto_settings", { p_tournament: t, p: { veto_starter: "other" } })).toMatch(/Veto incohérent/);
    await runVeto(veto, caps); // le pool du veto en cours est figé
    expect((await vetoRow(veto)).status).toBe("done");

    await ok(admin.db, "admin_save_map", { p_id: await mapId(pool[6]), p_name: null, p_pm_available: true });
    await ok(caps.get(other.team_a_id)!.db, "start_veto", { p_match: other.id });

    const superadmin = await makeUser({ superadmin: true });
    const [{ name }] = await sql<{ name: string }>("select name from public.tournaments where id = $1", [t]);
    await ok(superadmin.db, "admin_delete_tournament", { p_tournament: t, p_confirm: name });
    expect(await count("public.vetoes where id = $1", [veto])).toBe(0);
    expect(await count("public.veto_actions where veto_id = $1", [veto])).toBe(0);
  }, 180_000);
});

describe("pool Premier : annonces de Valve", () => {
  it("annonce du pool repérée une fois, changements lus, administration prévenue ; alerte retirée après vérification ; erreurs de lecture", async () => {
    const tag = uid();
    const day = 86_400;
    const now = Math.floor(Date.now() / 1000);
    const item = (gid: string, contents: string, date: number, feedname = "steam_community_announcements") =>
      ({ gid, title: `Counter-Strike 2 Update ${tag}`, url: `https://example.test/${gid}`, contents, date, feedname });
    const body = { appnews: { newsitems: [
      item(`${tag}-1`, "[p]\\[ PREMIER ][/p][list][*][p]Added Cache to the Active Duty Map Pool[/p][/*][*][p]Removed Overpass from the Active Duty Map Pool[/p][/*][/list]", now + day),
      item(`${tag}-2`, "Minimal starter map guides have been added for all Active Duty maps.", now + day), // ne parle pas du pool
      item(`${tag}-3`, "Added Train to the Active Duty Map Pool", now - 400 * day), // trop ancienne
      item(`${tag}-4`, "Added Vertigo to the Active Duty Map Pool", now + day, "external"), // pas une annonce de Valve
    ] } };
    expect((await sql<{ n: number }>("select private.valve_news_scan($1::jsonb) n", [body]))[0].n).toBe(1);
    expect((await sql<{ n: number }>("select private.valve_news_scan($1::jsonb) n", [body]))[0].n).toBe(0); // déjà vue
    const [news] = await sql<{ changes: string[] }>("select changes from private.valve_news where gid = $1", [`${tag}-1`]);
    expect(news.changes).toEqual(["Ajoutée : Cache", "Retirée : Overpass"]);
    const notes = await sql<{ body: string; link: string }>("select body, link from public.notifications where user_id = $1 and kind = 'maps' and body like $2",
      [admin.id, `%${tag}%`]);
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toContain("Ajoutée : Cache, Retirée : Overpass");
    expect(notes[0].link).toBe("/admin/cartes");

    const player = await makeUser();
    expect(await ok(player.db, "admin_valve_news")).toBeNull();
    const shown = async () => (await ok<{ news: { url: string }[] }>(admin.db, "admin_valve_news")).news.some((n) => n.url.endsWith(`${tag}-1`));
    expect(await shown()).toBe(true);
    // Catalogue vérifié après l'annonce : l'alerte disparaît.
    const [name] = await makeMaps(1);
    await sql("update public.maps set pm_checked_at = now() + interval '2 days' where name = $1", [name]);
    expect(await shown()).toBe(false);
    await ok(admin.db, "admin_delete_map", { p_id: await mapId(name) });

    // Tâche planifiée : lit la réponse précédente puis redemande ; erreur de Steam gardée pour l'affichage.
    const resp = async (status: number, content: string) => {
      const [{ id }] = await sql<{ id: number }>("insert into net._http_response (id, status_code, content, created) values ((select coalesce(max(id), 0) + 1000 from net._http_response), $1, $2, now()) returning id", [status, content]);
      await sql("update private.valve_watch set request_id = $1", [id]);
      await sql("select private.valve_news_cron()");
      return (await sql<{ request_id: number; last_error: string | null; checked_at: string | null }>("select * from private.valve_watch"))[0];
    };
    let w = await resp(500, "");
    expect(w.last_error).toBe("Steam : HTTP 500");
    w = await resp(200, "pas du json");
    expect(w.last_error).toBe("Réponse de Steam illisible.");
    w = await resp(200, JSON.stringify({ appnews: { newsitems: [] } }));
    expect(w.last_error).toBeNull();
    expect(w.checked_at).not.toBeNull();
    expect(Number(w.request_id)).toBeGreaterThan(0); // nouvelle demande partie (bigint lu en texte)
  });
});
