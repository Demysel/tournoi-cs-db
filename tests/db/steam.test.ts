// Liaison du compte Steam (OpenID 2.0) : contrôles de la réponse, vérification de la signature par Steam (réponse
// simulée dans net._http_response), compte lié et vérifié, réponse rejouée refusée. SteamID fictifs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, closeSql, ko, makeUser, ok, sql } from "./helpers";

const SITE = "https://tournoi.example.test";
let siteBefore: string | null = null;
beforeAll(async () => {
  siteBefore = (await sql<{ s: string | null }>("select site_url s from private.app_config"))[0]?.s ?? null;
  await sql("update private.app_config set site_url = $1", [SITE]);
});
afterAll(async () => {
  await sql("update private.app_config set site_url = $1", [siteBefore]);
  await closeSql();
});

const fakeSid = () => `7656119${String(Math.floor(Math.random() * 1e10)).padStart(10, "0")}`;
const returnTo = new Map<string, string>(); // jeton → adresse de retour donnée à Steam
const answer = (state: string, sid: string, over: Record<string, string> = {}) => ({
  "openid.ns": "http://specs.openid.net/auth/2.0", "openid.mode": "id_res",
  "openid.op_endpoint": "https://steamcommunity.com/openid/login",
  "openid.claimed_id": `https://steamcommunity.com/openid/id/${sid}`, "openid.identity": `https://steamcommunity.com/openid/id/${sid}`,
  "openid.return_to": returnTo.get(state)!, "openid.response_nonce": "2026-12-08T10:00:00Zabc",
  "openid.assoc_handle": "1234567890", "openid.signed": "signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
  "openid.sig": "c2lnbmF0dXJl", ...over,
});
const stateOf = (r: { return_to: string }) => {
  const state = new URL(r.return_to).searchParams.get("state")!;
  returnTo.set(state, r.return_to);
  return state;
};
/** Réponse simulée de Steam à la vérification (la vraie requête ne part pas d'ici). */
async function steamSays(state: string, status: number, content: string) {
  const [{ id }] = await sql<{ id: number }>("insert into net._http_response (id, status_code, content, created) values ((select coalesce(max(id), 0) + 1000 from net._http_response), $1, $2, now()) returning id", [status, content]);
  await sql("update private.steam_links set request_id = $1 where state = $2", [id, state]);
}

describe("liaison du compte Steam", () => {
  it("connexion Steam confirmée : SteamID, lien de profil et vérification enregistrés ; journal ; réponse rejouée refusée", async () => {
    const p = await makeUser();
    const begin = await ok<{ realm: string; return_to: string }>(p.db, "steam_link_begin");
    // Adresse du site lue au début (d'autres fichiers de tests la changent en parallèle) : la réponse doit y revenir.
    expect(begin.return_to).toMatch(new RegExp(`^${begin.realm}/api/steam/retour\\?state=[0-9a-f]{64}$`));
    const state = stateOf(begin);
    const sid = fakeSid();
    expect(await ok(p.db, "steam_link_check", { p_state: state, p: answer(state, sid) })).toBeNull();
    // La base a demandé la vérification à Steam, avec les mêmes champs en mode check_authentication.
    const [q] = await sql<{ url: string }>("select url from net.http_request_queue q join private.steam_links l on l.request_id = q.id where l.state = $1", [state]);
    if (q) expect(q.url).toContain("openid.mode=check_authentication");
    expect(await ok(p.db, "steam_link_finish", { p_state: state })).toBe("attente");
    await steamSays(state, 200, "ns:http://specs.openid.net/auth/2.0\nis_valid:true\n");
    expect(await ok(p.db, "steam_link_finish", { p_state: state })).toBe("ok");
    const [pp] = await sql<{ steam_id64: string; steam_profile_url: string; v: boolean }>(
      "select steam_id64, steam_profile_url, steam_verified_at is not null v from public.profile_private where id = $1", [p.id]);
    expect(pp).toEqual({ steam_id64: sid, steam_profile_url: `https://steamcommunity.com/profiles/${sid}`, v: true });
    expect(await sql("select 1 from public.audit_logs where action = 'player.steam_link' and entity_id = $1", [p.id])).toHaveLength(1);
    // Même réponse rejouée : refusée (jeton à usage unique).
    expect(await ok(p.db, "steam_link_check", { p_state: state, p: answer(state, sid) })).toBe("expire");
  });

  it("refus : signature non confirmée, Steam muet, réponse modifiée, jeton d'un autre joueur, SteamID déjà pris, visiteur", async () => {
    const p = await makeUser();
    const other = await makeUser();
    const start = async () => stateOf(await ok<{ return_to: string }>(p.db, "steam_link_begin"));
    const before = (await sql<{ s: string }>("select steam_id64 s from public.profile_private where id = $1", [p.id]))[0].s;

    let s = await start();
    expect(await ok(p.db, "steam_link_check", { p_state: s, p: answer(s, fakeSid()) })).toBeNull();
    await steamSays(s, 200, "ns:http://specs.openid.net/auth/2.0\nis_valid:false\n");
    expect(await ok(p.db, "steam_link_finish", { p_state: s })).toBe("refuse");

    s = await start();
    expect(await ok(p.db, "steam_link_check", { p_state: s, p: answer(s, fakeSid()) })).toBeNull();
    await steamSays(s, 503, "");
    expect(await ok(p.db, "steam_link_finish", { p_state: s })).toBe("muet");

    for (const over of <Record<string, string>[]>[
      { "openid.return_to": `https://ailleurs.example.test/api/steam/retour?state=${s}` }, // réponse obtenue pour un autre site
      { "openid.op_endpoint": "https://faux-steam.example.test/openid/login" },
      { "openid.claimed_id": "https://steamcommunity.com/openid/id/123" },
      { "openid.signed": "signed,op_endpoint,claimed_id,identity" }, // adresse de retour non signée
      { "openid.mode": "cancel" },
    ]) {
      s = await start();
      expect(await ok(p.db, "steam_link_check", { p_state: s, p: answer(s, fakeSid(), over) })).toBe("invalide");
    }

    s = await start();
    expect(await ok(other.db, "steam_link_check", { p_state: s, p: answer(s, fakeSid()) })).toBe("expire");
    const taken = (await sql<{ s: string }>("select steam_id64 s from public.profile_private where id = $1", [other.id]))[0].s;
    expect(await ok(p.db, "steam_link_check", { p_state: s, p: answer(s, taken) })).toBe("pris");

    expect(await ko(anon(), "steam_link_begin")).toBeTruthy();
    // Rien n'a changé sur le profil.
    expect((await sql<{ s: string }>("select steam_id64 s from public.profile_private where id = $1", [p.id]))[0].s).toBe(before);
  });
});

describe("avatars Steam", () => {
  const AV = (h: string) => `https://avatars.steamstatic.com/${h}_full.jpg`;
  const avatar = async (id: string) => (await sql<{ a: string | null }>("select avatar_url a from public.profiles where id = $1", [id]))[0].a;
  afterAll(async () => { await sql("delete from vault.secrets where name = 'steam_api_key'"); });

  it("clé : super-administrateur seulement, format contrôlé, jamais réaffichée ; avatars des seuls SteamID vérifiés ; oubliés au changement", async () => {
    const [p, admin, sup] = await Promise.all([makeUser(), makeUser({ admin: true }), makeUser({ superadmin: true })]);
    const key = "0123456789abcdef0123456789ABCDEF";
    expect(await ko(p.db, "admin_set_steam_key", { p_key: key })).toBeTruthy();
    expect(await ko(admin.db, "admin_set_steam_key", { p_key: key })).toBeTruthy();
    expect(await ko(sup.db, "admin_set_steam_key", { p_key: "pas-une-cle" })).toMatch(/32 caractères/);
    await ok(sup.db, "admin_set_steam_key", { p_key: key });
    const cfg = await ok<Record<string, unknown>>(admin.db, "admin_site_config");
    expect(cfg.steam_key).toBe(true);
    expect(JSON.stringify(cfg)).not.toContain(key.toUpperCase());
    expect(await sql("select 1 from public.audit_logs where action = 'site.steam_key' and actor_id = $1", [sup.id])).toHaveLength(1);

    // p vérifié, admin non vérifié (SteamID saisi à la main) : seul p est demandé à Steam.
    await sql("update public.profile_private set steam_verified_at = null where id = $1", [admin.id]);
    await sql("update public.profile_private set avatar_checked_at = now() where id <> $1 and avatar_checked_at is null and steam_verified_at is not null", [p.id]);
    const sid = (id: string) => sql<{ s: string }>("select steam_id64 s from public.profile_private where id = $1", [id]).then((r) => r[0].s);
    const [sp, sa] = await Promise.all([sid(p.id), sid(admin.id)]);
    await sql("select private.steam_avatar_cron()");
    const [q] = await sql<{ url: string }>("select url from net.http_request_queue where id = (select request_id from private.steam_avatar_watch)");
    if (q) { expect(q.url).toContain("GetPlayerSummaries/v0002"); expect(q.url).toContain(sp); expect(q.url).not.toContain(sa); }

    // Réponse simulée : avatar de p posé ; celui de l'admin non vérifié et une adresse hors Steam ignorés.
    const body = { response: { players: [{ steamid: sp, avatarfull: AV("aa11") }, { steamid: sa, avatarfull: AV("bb22") }] } };
    const [{ id }] = await sql<{ id: number }>("insert into net._http_response (id, status_code, content, created) values ((select coalesce(max(id), 0) + 1000 from net._http_response), 200, $1, now()) returning id", [JSON.stringify(body)]);
    await sql("update private.steam_avatar_watch set request_id = $1", [id]);
    await sql("select private.steam_avatar_cron()");
    expect(await avatar(p.id)).toBe(AV("aa11"));
    expect(await avatar(admin.id)).toBeNull();
    expect(await sql<{ n: number }>("select private.steam_avatar_apply($1::jsonb)::int n",
      [{ response: { players: [{ steamid: sp, avatarfull: "https://evil.example.test/x.jpg" }] } }])).toEqual([{ n: 0 }]);
    expect(await avatar(p.id)).toBe(AV("aa11"));

    // Vérification retirée : avatar oublié.
    await sql("update public.profile_private set steam_verified_at = null where id = $1", [p.id]);
    expect(await avatar(p.id)).toBeNull();
  });
});
