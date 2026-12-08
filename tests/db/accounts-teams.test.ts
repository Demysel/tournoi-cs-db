import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, closeSql, ko, makeAgency, makeOpenTournament, makeTeam, makeUser, ok, sql, uid, type User } from "./helpers";

let admin: User;
let agency: string;

beforeAll(async () => {
  admin = await makeUser({ admin: true });
  agency = await makeAgency(admin);
  await makeOpenTournament(admin); // édition courante : celle des équipes créées sans édition précisée
});
afterAll(closeSql);

describe("inscription et profil", () => {
  it("crée le profil à l'inscription, exige la vérification de l'e-mail, ignore un rôle injecté", async () => {
    const db = anon();
    const email = `nouveau-${uid()}@example.test`;
    const alex = `AlexM-${uid()}`; // pseudonymes uniques (refusés s'ils existent déjà)
    const { data, error } = await db.auth.signUp({
      email,
      password: "MotDePasse-123",
      options: { data: { first_name: "Alex", last_name: "Martin", steam_name: alex, agency_id: agency, role: "admin" } },
    });
    expect(error).toBeNull();
    expect(data.session).toBeNull(); // pas de session tant que l'e-mail n'est pas confirmé
    const [p] = await sql<{ role: string; steam_name: string; agency_id: string }>(
      "select role, steam_name, agency_id from public.profiles where id = $1", [data.user!.id]);
    expect(p).toMatchObject({ role: "player", steam_name: alex, agency_id: agency });
    const { error: e2 } = await db.auth.signInWithPassword({ email, password: "MotDePasse-123" });
    expect(e2?.message).toMatch(/not confirmed/i);
  });

  it("refuse toute écriture directe et toute escalade de rôle", async () => {
    const u = await makeUser();
    const upd = await u.db.from("profiles").update({ role: "admin" }).eq("id", u.id).select();
    expect(upd.error?.message ?? (upd.data?.length === 0 ? "aucune ligne" : "")).toBeTruthy();
    const ins = await u.db.from("teams").insert({ name: "Pirates" });
    expect(ins.error).not.toBeNull();
    await u.db.auth.updateUser({ data: { role: "admin" } });
    expect(await ok<boolean>(u.db, "is_admin")).toBe(false);
    expect(await ko(u.db, "admin_set_role", { p_profile: u.id, p_role: "admin" })).toMatch(/réservée à l'administration/);
    const [p] = await sql<{ role: string }>("select role from public.profiles where id = $1", [u.id]);
    expect(p.role).toBe("player");
  });

  it("protège l'identité réelle : soi, coéquipiers et admin seulement", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const visitor = anon();
    expect((await visitor.from("profile_private").select("*")).data).toEqual([]);
    expect((await b.db.from("profile_private").select("*").eq("id", a.id)).data).toEqual([]);
    expect((await a.db.from("profile_private").select("last_name").eq("id", a.id)).data).toHaveLength(1);
    expect((await admin.db.from("profile_private").select("last_name").eq("id", a.id)).data).toHaveLength(1);
    // Une fois coéquipiers, ils se voient
    const team = await ok<string>(a.db, "create_team", { p_name: `Duo ${uid()}` });
    const { data: code } = await a.db.from("team_invite_codes").select("code").eq("team_id", team).single();
    await ok(b.db, "join_team_by_code", { p_code: code!.code });
    expect((await b.db.from("profile_private").select("last_name").eq("id", a.id)).data).toHaveLength(1);
  });

  it("met à jour le profil avec validation", async () => {
    const u = await makeUser();
    const nouveau = `Nouveau-${uid()}`;
    expect(await ko(u.db, "update_my_profile", { p_steam_name: "x", p_agency_id: null, p_first_name: "A", p_last_name: "B" }))
      .toMatch(/entre 2 et 32/);
    expect(await ko(u.db, "update_my_profile", { p_steam_name: "Bon", p_agency_id: null, p_first_name: "A", p_last_name: "B", p_steam_id64: "123" }))
      .toMatch(/SteamID64/);
    await ok(u.db, "update_my_profile", { p_steam_name: nouveau, p_agency_id: agency, p_first_name: "A", p_last_name: "B", p_steam_id64: `7656119${String(Math.floor(Math.random() * 1e10)).padStart(10, "0")}` });
    const [p] = await sql<{ steam_name: string }>("select steam_name from public.profiles where id = $1", [u.id]);
    expect(p.steam_name).toBe(nouveau);
  });

  it("supprime le compte (droit à l'effacement)", async () => {
    const u = await makeUser();
    await ok(u.db, "delete_my_account");
    expect(await sql("select 1 from auth.users where id = $1", [u.id])).toHaveLength(0);
    expect(await sql("select 1 from public.profiles where id = $1", [u.id])).toHaveLength(0);
  });

  it("un compte désactivé ne peut plus agir", async () => {
    const u = await makeUser();
    await ok(admin.db, "admin_set_player_active", { p_profile: u.id, p_active: false });
    expect(await ko(u.db, "create_team", { p_name: `Off ${uid()}` })).toMatch(/désactivé/);
    expect(await ko(admin.db, "admin_set_player_active", { p_profile: admin.id, p_active: false })).toMatch(/propre compte/);
  });

  it("réglages du site : l'administration les modifie (journalisé), un joueur non", async () => {
    const player = await makeUser();
    expect(await ko(player.db, "admin_update_site_config", { p: { keep_awake: false } })).toMatch(/administrat/i);
    const before = await ok<{ keep_awake: boolean }>(admin.db, "admin_site_config");
    await ok(admin.db, "admin_update_site_config", { p: { keep_awake: !before.keep_awake } });
    expect((await ok<{ keep_awake: boolean }>(admin.db, "admin_site_config")).keep_awake).toBe(!before.keep_awake);
    await ok(admin.db, "admin_update_site_config", { p: { keep_awake: before.keep_awake } });
    const [log] = await sql<{ n: number }>("select count(*)::int as n from public.audit_logs where action = 'site.config' and actor_id = $1", [admin.id]);
    expect(log.n).toBe(2);
  });

  it("seul le super-administrateur nomme ou retire les administrateurs", async () => {
    const boss = await makeUser({ superadmin: true });
    const u = await makeUser();
    expect(await ko(admin.db, "admin_set_role", { p_profile: u.id, p_role: "admin" })).toMatch(/super-administrateur/);
    await ok(boss.db, "admin_set_role", { p_profile: u.id, p_role: "admin" });
    expect(await ok<boolean>(u.db, "is_admin")).toBe(true);
    expect(await ko(u.db, "admin_set_player_active", { p_profile: boss.id, p_active: false })).toMatch(/super-administrateur/);
    expect(await ko(boss.db, "admin_set_role", { p_profile: u.id, p_role: "superadmin" })).toMatch(/uniquement dans la base/);
    await ok(boss.db, "admin_set_role", { p_profile: u.id, p_role: "player" });
    expect(await ok<boolean>(u.db, "is_admin")).toBe(false);
    const log = await sql<{ before: unknown; after: unknown }>(
      "select before, after from public.audit_logs where action = 'player.role' and entity_id = $1 order by created_at", [u.id]);
    expect(log.map((l) => [l.before, l.after])).toEqual([["player", "admin"], ["admin", "player"]]);
  });

  it("session d'administration limitée à 12 h", async () => {
    const a = await makeUser({ admin: true });
    expect(await ok<boolean>(a.db, "is_admin")).toBe(true);
    await sql("update auth.sessions set created_at = now() - interval '13 hours' where user_id = $1", [a.id]);
    expect(await ok<boolean>(a.db, "is_admin")).toBe(false);
    expect(await ko(a.db, "admin_upsert_agency", { p_id: null, p_name: `X ${uid()}`, p_city: "" })).toMatch(/12 h/);
  });
});

describe("équipes", () => {
  it("crée une équipe : le créateur est capitaine et titulaire, nom unique", async () => {
    const u = await makeUser({ agencyId: agency });
    const name = `Les Rapides ${uid()}`;
    const team = await ok<string>(u.db, "create_team", { p_name: name, p_tag: "rap", p_agency_id: agency });
    const [t] = await sql<{ captain_id: string; tag: string }>("select captain_id, tag from public.teams where id = $1", [team]);
    expect(t).toMatchObject({ captain_id: u.id, tag: "RAP" });
    const other = await makeUser();
    expect(await ko(other.db, "create_team", { p_name: name.toUpperCase() })).toMatch(/déjà pris/);
    expect(await ko(u.db, "create_team", { p_name: `Deux ${uid()}` })).toMatch(/déjà partie/);
  });

  it("le code d'invitation n'est visible que des membres", async () => {
    const { teamId, captain } = await makeTeam(agency);
    const outsider = await makeUser();
    expect((await outsider.db.from("team_invite_codes").select("code").eq("team_id", teamId)).data).toEqual([]);
    expect((await anon().from("team_invite_codes").select("code")).data).toEqual([]);
    expect((await captain.db.from("team_invite_codes").select("code").eq("team_id", teamId)).data).toHaveLength(1);
    expect(await ko(outsider.db, "join_team_by_code", { p_code: "0000000000" })).toMatch(/invalide/);
  });

  it("limite l'effectif à 5 titulaires + 2 remplaçants", async () => {
    const { teamId, code } = await makeTeam(agency, 2);
    const members = await sql<{ role: string }>("select role from public.team_members where team_id = $1", [teamId]);
    expect(members.filter((m) => m.role === "starter")).toHaveLength(5);
    expect(members.filter((m) => m.role === "substitute")).toHaveLength(2);
    const extra = await makeUser();
    expect(await ko(extra.db, "join_team_by_code", { p_code: code })).toMatch(/complète/);
  });

  it("invitation nominative : acceptation, refus, annulation", async () => {
    const captain = await makeUser();
    const team = await ok<string>(captain.db, "create_team", { p_name: `Invit ${uid()}` });
    const p1 = await makeUser();
    const p2 = await makeUser();
    const i1 = await ok<string>(captain.db, "invite_player", { p_team: team, p_profile: p1.id });
    const i2 = await ok<string>(captain.db, "invite_player", { p_team: team, p_profile: p2.id });
    expect(await ko(captain.db, "invite_player", { p_team: team, p_profile: p1.id })).toMatch(/déjà une invitation/);
    expect(await ko(p2.db, "invite_player", { p_team: team, p_profile: p1.id })).toMatch(/capitaine/);
    await ok(p1.db, "respond_invitation", { p_invitation: i1, p_accept: true });
    await ok(p2.db, "respond_invitation", { p_invitation: i2, p_accept: false });
    expect(await sql("select 1 from public.team_members where team_id = $1", [team])).toHaveLength(2);
    expect(await ko(p2.db, "respond_invitation", { p_invitation: i2, p_accept: true })).toMatch(/plus valable/);
    const p3 = await makeUser();
    const i3 = await ok<string>(captain.db, "invite_player", { p_team: team, p_profile: p3.id });
    await ok(captain.db, "cancel_invitation", { p_invitation: i3 });
    expect(await ko(p3.db, "respond_invitation", { p_invitation: i3, p_accept: true })).toMatch(/plus valable/);
    const notif = await p1.db.from("notifications").select("kind").eq("kind", "team_invitation");
    expect(notif.data).toHaveLength(1);
  });

  it("seul le capitaine gère l'équipe ; capitanat transférable ; départ du capitaine encadré", async () => {
    const { teamId, captain, players } = await makeTeam(agency);
    const [p1, p2] = players;
    expect(await ko(p1.db, "update_team", { p_team: teamId, p_name: "Hack", p_tag: null, p_agency_id: agency })).toMatch(/capitaine/);
    expect(await ko(p1.db, "remove_member", { p_team: teamId, p_profile: p2.id })).toMatch(/capitaine/);
    expect(await ko(captain.db, "leave_team")).toMatch(/transférez/);
    await ok(captain.db, "set_member_role", { p_team: teamId, p_profile: p2.id, p_role: "substitute" });
    await ok(captain.db, "transfer_captaincy", { p_team: teamId, p_profile: p1.id });
    await ok(captain.db, "leave_team");
    const [t] = await sql<{ captain_id: string }>("select captain_id from public.teams where id = $1", [teamId]);
    expect(t.captain_id).toBe(p1.id);
    await ok(p1.db, "remove_member", { p_team: teamId, p_profile: p2.id });
    expect(await sql("select 1 from public.team_members where profile_id = $1", [p2.id])).toHaveLength(0);
  });

  it("une équipe dont le dernier membre part est dissoute", async () => {
    const u = await makeUser();
    const team = await ok<string>(u.db, "create_team", { p_name: `Solo ${uid()}` });
    await ok(u.db, "leave_team");
    expect(await sql("select 1 from public.teams where id = $1", [team])).toHaveLength(0);
  });
});
