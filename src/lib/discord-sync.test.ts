// Synchronisation Discord contre un faux Discord en mémoire : structure créée une fois, salons déjà là réutilisés,
// permissions privées, rôles et pseudos des joueurs, archives, idempotence ; tickets et signature des interactions.
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FakeDiscord } from "./discord-fake";
import { syncDiscord, TEAMS_PER_CATEGORY, welcomeNewcomers, type SyncState } from "./discord-sync";
import { handleInteraction, verifyInteraction } from "./discord-tickets";

const T1 = "11111111-1111-1111-1111-111111111111", T2 = "22222222-2222-2222-2222-222222222222";
const P1 = "aaaaaaaa-1111-1111-1111-111111111111", P2 = "bbbbbbbb-2222-2222-2222-222222222222";
const U1 = "100000000000000001", U2 = "100000000000000002";
function state(f: FakeDiscord, over: Partial<SyncState> = {}): SyncState {
  return {
    guild: f.guild, site_url: "https://tournoi.example.test", dirty: null, edition: "Coupe essai",
    teams: [{ id: T1, name: "Les Fennecs" }, { id: T2, name: "Rail Team" }],
    members: [
      { p: P1, d: U1, nick: "Demys [FEN]", orga: true, captain: true, teams: [T1] },
      { p: P2, d: U2, nick: "Duchill [Rail Team]", orga: false, captain: false, teams: [T2] },
    ],
    gone: [], objects: {}, rules: { version: "r1", sections: [{ title: "Format", body: "BO1 en poules." }] }, ...over,
  };
}
const byName = (f: FakeDiscord, name: string) => f.channels.find((c) => c.name === name)!;
const roleId = (f: FakeDiscord, name: string) => f.roles.find((r) => r.name === name)!.id;
const writes = (f: FakeDiscord) => f.calls.filter((c) => c.method !== "GET");

describe("synchronisation Discord", () => {
  it("crée la structure, réutilise les salons existants, règle permissions, rôles et pseudos ; ne refait rien ensuite", async () => {
    const f = new FakeDiscord();
    // Salons créés par la première version (catégorie « Tournoi CS2 », #annonces…) et un joueur sur le serveur.
    const old = f.handle("POST", `/guilds/${f.guild}/channels`, { name: "Tournoi CS2", type: 4 }).body as { id: string };
    f.handle("POST", `/guilds/${f.guild}/channels`, { name: "annonces", type: 0, parent_id: old.id });
    f.handle("POST", `/guilds/${f.guild}/channels`, { name: "organisation", type: 0, parent_id: old.id });
    f.members.set(U1, { roles: ["999"], nick: null });
    f.members.set(U2, { roles: [], nick: null });

    const r = await syncDiscord(state(f), f.api);
    expect(r.error).toBeNull();
    expect(f.channels.filter((c) => c.name === "annonces")).toHaveLength(1); // réutilisé
    expect(byName(f, "🏆 Tournoi CS2").id).toBe(old.id); // renommée, pas recréée
    for (const n of ["bienvenue", "règlement", "matchs", "résultats", "général", "recherche-joueurs", "clips-et-highlights", "Salon 1",
      "stream", "Plateau cast", "aide", "les-fennecs", "Les Fennecs", "rail-team", "Rail Team", "🎫 Tickets", "Organisation"]) expect(byName(f, n), n).toBeTruthy();

    // Salon d'équipe : invisible pour @everyone, ouvert au rôle de l'équipe et à l'organisation.
    const fen = byName(f, "les-fennecs");
    const ow = fen.permission_overwrites as { id: string; allow: string; deny: string }[];
    expect(ow.find((o) => o.id === f.guild)!.deny).toBe(String(1 << 10));
    expect(Number(ow.find((o) => o.id === roleId(f, "Les Fennecs"))!.allow) & (1 << 10)).toBeTruthy();
    expect(ow.some((o) => o.id === roleId(f, "Rail Team"))).toBe(false);
    // Lecture seule : ni message ni fil de discussion pour @everyone.
    expect((byName(f, "annonces").permission_overwrites as { id: string; deny: string }[]).find((o) => o.id === f.guild)!.deny).toBe("377957124096");
    // Webhook du salon d'équipe : adresse rendue pour la base, une seule fois.
    expect(r.objects[`hook:team:${T1}`]).toEqual({ id: expect.any(String), data: { c: fen.id, url: expect.stringMatching(/^https:\/\/discord\.com\/api\/webhooks\/\d+\/jeton\d+$/) } });
    expect(f.webhooks.get(fen.id)).toHaveLength(1);
    // #organisation (existant) : l'organisation y a désormais accès.
    expect((byName(f, "organisation").permission_overwrites as { id: string }[]).some((o) => o.id === roleId(f, "Organisation"))).toBe(true);

    // Joueurs : rôles du site ajoutés, rôle posé à la main gardé, pseudo du site.
    expect(f.members.get(U1)).toEqual({ roles: expect.arrayContaining(["999", roleId(f, "Organisation"), roleId(f, "Capitaine"), roleId(f, "Joueur"), roleId(f, "Les Fennecs")]), nick: "Demys [FEN]" });
    expect(f.members.get(U2)!.roles.sort()).toEqual([roleId(f, "Joueur"), roleId(f, "Rail Team")].sort());
    expect(r.members).toHaveLength(2);

    // Messages : accueil, règlement, bouton de ticket ; aucune mention.
    const msgs = (n: string) => f.messages.get(byName(f, n).id) ?? [];
    const welcome = String(msgs("bienvenue")[0].content);
    for (const s of ["<https://tournoi.example.test>", "Lier mon compte Steam", "Lier mon compte Discord"]) expect(welcome).toContain(s);
    expect(welcome.length).toBeLessThanOrEqual(2000); // limite d'un message Discord
    expect(msgs("règlement").map((x) => x.content)).toEqual(["# Règlement — Coupe essai", "## Format\nBO1 en poules.", "Version complète et à jour : <https://tournoi.example.test/reglement>"]);
    expect(JSON.stringify(msgs("aide")[0].components)).toContain("ticket:ouvrir");

    // Deuxième passage avec l'état enregistré : aucune écriture.
    const before = writes(f).length;
    const again = await syncDiscord(state(f, { objects: r.objects }), f.api);
    expect(again.error).toBeNull();
    expect(writes(f).slice(before)).toEqual([]);

    // Règlement : nouvelle version republiée ; équipe renommée.
    const r3 = await syncDiscord(state(f, { objects: again.objects, rules: { version: "r2", sections: [{ title: "Format", body: "BO3." }] },
      teams: [{ id: T1, name: "Les Fennecs Bleus" }, { id: T2, name: "Rail Team" }] }), f.api);
    expect(msgs("règlement").map((x) => x.content)).toContain("## Format\nBO3.");
    expect(msgs("règlement")).toHaveLength(3);
    expect(byName(f, "les-fennecs-bleus").id).toBe(fen.id);

    // Équipe éliminée de l'édition : rôle supprimé, vocal supprimé, texte archivé ; joueur délié : rôles retirés.
    await syncDiscord(state(f, { objects: r3.objects, teams: [{ id: T1, name: "Les Fennecs Bleus" }],
      members: [state(f).members[0]], gone: [{ p: P2, d: U2 }] }), f.api);
    expect(f.roles.some((x) => x.name === "Rail Team")).toBe(false);
    expect(f.channels.some((c) => c.name === "Rail Team")).toBe(false);
    expect(byName(f, "rail-team").parent_id).toBe(byName(f, "🗄️ Archives").id);
    expect(f.members.get(U2)).toEqual({ roles: [], nick: null });
    expect(f.webhooks.get(fen.id)).toHaveLength(1); // jamais recréé tant que le salon reste le même
  });

  it("agences : un rôle par agence des joueurs (non regroupé, non mentionnable), renommé, retiré quand plus personne", async () => {
    const f = new FakeDiscord();
    for (const u of [U1, U2]) f.members.set(u, { roles: [], nick: null });
    const A1 = "a1a1a1a1-0000-0000-0000-000000000001", A2 = "a2a2a2a2-0000-0000-0000-000000000002";
    const base = state(f).members;
    const r = await syncDiscord(state(f, { agencies: [{ id: A1, name: "Hendaye" }, { id: A2, name: "Lille" }],
      members: [{ ...base[0], agency: A1 }, { ...base[1], agency: A2 }] }), f.api);
    const hendaye = f.roles.find((x) => x.name === "Hendaye")!;
    expect(hendaye).toMatchObject({ hoist: false, mentionable: false });
    expect(f.members.get(U1)!.roles).toContain(hendaye.id);
    expect(f.members.get(U2)!.roles).toContain(roleId(f, "Lille"));
    expect(f.members.get(U1)!.roles).not.toContain(roleId(f, "Lille"));

    // Agence renommée ; Lille n'a plus de joueur : rôle supprimé et retiré.
    await syncDiscord(state(f, { objects: r.objects, agencies: [{ id: A1, name: "Hendaye-Gare" }],
      members: [{ ...base[0], agency: A1 }, { ...base[1], agency: null }] }), f.api);
    expect(f.roles.find((x) => x.id === hendaye.id)!.name).toBe("Hendaye-Gare");
    expect(f.roles.some((x) => x.name === "Lille")).toBe(false);
    expect(f.members.get(U2)!.roles.some((x) => !f.roles.find((y) => y.id === x))).toBe(false);
  });

  it("salon supprimé à la main : recréé ; beaucoup d'équipes : plusieurs catégories", async () => {
    const f = new FakeDiscord();
    const teams = Array.from({ length: TEAMS_PER_CATEGORY + 2 }, (_, i) => ({ id: `${String(i).padStart(8, "0")}-0000-0000-0000-000000000000`, name: `Equipe ${i + 10}` }));
    const r = await syncDiscord(state(f, { teams, members: [] }), f.api);
    expect(r.error).toBeNull();
    const cat2 = byName(f, "👥 Équipes 2");
    expect(f.channels.filter((c) => c.parent_id === cat2.id)).toHaveLength(4);
    f.channels = f.channels.filter((c) => c.name !== "général");
    await syncDiscord(state(f, { teams, members: [], objects: r.objects }), f.api);
    expect(byName(f, "général")).toBeTruthy();
  });

  it("propriétaire du serveur : pseudo refusé par Discord, rôles posés quand même, pas d'erreur (même rôles déjà bons)", async () => {
    const f = new FakeDiscord();
    f.owner = U1;
    f.members.set(U1, { roles: [], nick: null });
    const r = await syncDiscord(state(f), f.api);
    expect(r.error).toBeNull();
    expect(f.members.get(U1)!.roles).toContain(roleId(f, "Organisation"));
    expect(f.members.get(U1)!.nick).toBeNull();
    const again = await syncDiscord(state(f, { objects: r.objects }), f.api);
    expect(again.error).toBeNull();
  });

  it("erreur en cours de route : objets déjà créés gardés, liste des joueurs non remplacée", async () => {
    const f = new FakeDiscord();
    const api = f.api;
    let n = 0;
    const r = await syncDiscord(state(f), (async (path: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === "POST" && path.endsWith("/channels") && ++n === 5) throw new Error("Discord indisponible");
      return api(path, init);
    }) as typeof api);
    expect(r.error).toContain("Discord indisponible");
    expect(r.members).toBeNull();
    expect(Object.keys(r.objects)).toContain("role:orga");
  });
});

describe("accueil des arrivants", () => {
  it("tague les nouveaux en tête du message republié, une seule fois ; premier passage et sans intention : personne", async () => {
    const f = new FakeDiscord();
    const r = await syncDiscord(state(f, { members: [] }), f.api);
    const welcome = (since: string | null, objects = r.objects) => welcomeNewcomers({ guild: f.guild, site_url: "https://tournoi.example.test", since, objects }, f.api);
    const chan = byName(f, "bienvenue").id;

    // Premier passage : repère posé, membres déjà là non tagués, rien d'écrit.
    const before = writes(f).length;
    const first = await welcome(null);
    expect(first.message).toBeUndefined();
    expect(writes(f).length).toBe(before);

    const T0 = "2026-12-10T19:00:00.000000+00:00";
    f.members.set(U1, { roles: [], nick: null }); f.joined.set(U1, "2026-12-10T18:00:00.000000+00:00"); // déjà là
    f.members.set(U2, { roles: [], nick: null }); f.joined.set(U2, "2026-12-10T19:05:00.000000+00:00"); // arrivé
    const w = await welcome(T0);
    const msgs = f.messages.get(chan)!;
    expect(msgs).toHaveLength(1); // l'ancien message est remplacé, pas empilé
    expect(String(msgs[0].content)).toMatch(new RegExp(`^👋 Bienvenue <@${U2}> !\\n\\n# 👋 Bienvenue au tournoi`));
    expect(String(msgs[0].content)).not.toContain(U1);
    expect(msgs[0].allowed_mentions).toEqual({ users: [U2] }); // le robot (bot) et les anciens ne sont pas tagués
    expect(w.since).toBe("2026-12-10T19:05:00.000000+00:00");
    expect(String(msgs[0].content).length).toBeLessThanOrEqual(2000);

    // Passage suivant : personne de nouveau, rien d'écrit ; la synchronisation garde les noms tagués.
    const objects = { ...r.objects, "msg:bienvenue": w.message! };
    const n = writes(f).length;
    expect((await welcome(w.since, objects)).message).toBeUndefined();
    await syncDiscord(state(f, { members: [], objects }), f.api);
    expect(writes(f).slice(n).filter((c) => c.path.includes(`/channels/${chan}/messages`))).toEqual([]);
    expect(String(f.messages.get(chan)![0].content)).toContain(`<@${U2}>`);

    // « Server Members Intent » désactivé : erreur expliquée, repère inchangé.
    f.appFlags = 1 << 19;
    f.joined.set(U1, "2026-12-10T20:00:00.000000+00:00");
    const off = await welcome(w.since, objects);
    expect(off.error).toContain("Server Members Intent");
    expect(off.since).toBe(w.since);
  });
});

describe("tickets d'aide", () => {
  it("ouvre un salon privé (un seul par membre) et le ferme", async () => {
    const f = new FakeDiscord();
    const r = await syncDiscord(state(f), f.api);
    const info = { guild: f.guild, tickets: r.objects["cat:tickets"].id, orga: r.objects["role:orga"].id, archives: r.objects["ch:tickets-archives"].id };
    const click = (id: string, user = U2, channel?: string, roles: string[] = []) => ({ type: 3, guild_id: f.guild, channel_id: channel,
      data: { custom_id: id }, member: { user: { id: user, username: "duchill" }, roles } });
    const open = await handleInteraction(click("ticket:ouvrir"), f.api, info);
    const ticket = f.channels.find((c) => c.parent_id === info.tickets && String(c.topic).includes("ticket:"))!;
    expect(open.response).toMatchObject({ type: 4, data: { content: `Ticket ouvert : <#${ticket.id}>`, flags: 64 } });
    expect((ticket.permission_overwrites as { id: string }[]).map((o) => o.id)).toEqual(expect.arrayContaining([f.guild, U2, info.orga]));
    expect((await handleInteraction(click("ticket:ouvrir"), f.api, info)).response).toMatchObject({ data: { content: expect.stringContaining("déjà un ticket") } });
    // Un autre membre ne peut pas fermer le ticket ; son auteur, si.
    expect((await handleInteraction(click("ticket:fermer", U1, ticket.id), f.api, info)).after).toBeUndefined();
    f.handle("POST", `/channels/${ticket.id}/messages`, { content: "Mon coéquipier ne peut pas se connecter", author: { id: U2, username: "duchill" } });
    // Sans « Message Content Intent » : fermeture refusée, rien n'est perdu.
    f.appFlags = 0;
    expect((await handleInteraction(click("ticket:fermer", U2, ticket.id), f.api, info)).after).toBeUndefined();
    f.appFlags = 1 << 19;
    // Archivage en échec : le ticket est gardé.
    const failing = (async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path.endsWith("/threads")) throw new Error("Discord indisponible");
      return f.api(path, init);
    }) as typeof f.api;
    await (await handleInteraction(click("ticket:fermer", U2, ticket.id), failing, info)).after!();
    expect(f.channels.some((c) => c.id === ticket.id)).toBe(true);
    // Fermé par son auteur : tout le ticket recopié dans un fil de #archives-tickets, puis salon supprimé.
    const close = await handleInteraction(click("ticket:fermer", U2, ticket.id), f.api, info);
    await close.after!();
    expect(f.channels.some((c) => c.id === ticket.id)).toBe(false);
    const thread = f.channels.find((c) => c.parent_id === info.archives && c.type === 11)!;
    expect(String(thread.name)).toMatch(/^ticket-duchill · \d{2}\/\d{2}\/\d{4}$/);
    const archived = (f.messages.get(thread.id) ?? []).map((x) => String(x.content)).join("\n");
    expect(archived).toMatch(/^🎫 \*\*Ticket de duchill\*\* · fermé par duchill le /);
    expect(archived.indexOf("décrivez votre demande")).toBeLessThan(archived.indexOf("Mon coéquipier ne peut pas se connecter")); // ordre conservé
    expect(archived).toContain("⚠️ Archivage impossible"); // y compris l'essai manqué
    expect(await handleInteraction({ type: 1 }, f.api, info)).toEqual({ response: { type: 1 } });
  }, 15_000);

  it("signature Ed25519 : acceptée seulement si elle correspond au corps et à l'heure", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const hex = (publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("hex");
    const body = '{"type":1}', ts = "1700000000";
    const sig = sign(null, Buffer.from(ts + body), privateKey).toString("hex");
    expect(verifyInteraction(body, sig, ts, hex)).toBe(true);
    expect(verifyInteraction('{"type":2}', sig, ts, hex)).toBe(false);
    expect(verifyInteraction(body, sig, "1700000001", hex)).toBe(false);
    expect(verifyInteraction(body, null, ts, hex)).toBe(false);
  });
});
